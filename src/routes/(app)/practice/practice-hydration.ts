import type { SupabaseClient, User } from "@supabase/supabase-js";
import { goto } from "$app/navigation";
import { page } from "$app/state";
import { resolve } from "$app/paths";
import type { Database } from "#lib/types/database.types.js";
import type { PlayerRating, ProblemRow } from "#lib/library.js";
import type { PracticeSessionRow } from "#lib/sessions.js";
import type { PracticeSettings, ProblemProgress } from "#lib/trainer.js";
import type { TrainerDataSource } from "#lib/trainer-data-source.js";
import { canonicalProblemId, dueReviewProblemIds, type ProblemDebrief } from "#lib/debrief.js";
import { toasts } from "#lib/state/toast.svelte.js";
import {
    initialPracticeSettings,
    isDefaultUnconfiguredSettings,
    type BuiltInPresetId,
    type SeriesOption,
} from "#lib/practice/presets.js";
import {
    appendSessionEntry,
    formatProblemSourceLabel,
    getActiveSession,
    type PracticeSessionModel,
    type PracticeStoreState,
} from "#lib/practice/session-model.js";
import {
    createLocalPracticeSessionStore,
    createSupabasePracticeSessionStore,
    type PracticeBootstrapPayload,
    type PracticeSessionStore,
} from "#lib/practice/session-store.js";
import { consumePracticeHandoff } from "#lib/practice/handoff.js";
import { createSettingsAutosave } from "./settings-autosave";

function stripOneShotQueryParams(): void {
    const current = page.shallow?.url ?? page.url;
    if (
        !current.searchParams.has("problem") &&
        !current.searchParams.has("retry") &&
        !current.searchParams.has("review")
    ) {
        return;
    }
    const next = new URL(current.href);
    next.searchParams.delete("problem");
    next.searchParams.delete("retry");
    next.searchParams.delete("review");
    const qs = next.searchParams.toString();
    void goto(resolve((qs ? `practice?${qs}` : "practice") as ""), {
        shallow: true,
        replace: true,
        state: page.state,
    });
}

export async function hydratePracticeOnlineWorkspace(input: {
    supabase: SupabaseClient<Database>;
    user: User | null;
    trainerSource: TrainerDataSource;
    seriesPromise: Promise<SeriesOption[]>;
    bootstrapPromise?: Promise<PracticeBootstrapPayload | null> | null;
    requestedSessionId: number | null;
    requestedProblem: number | null;
    requestedRetryProblemId: number | null;
    startReviewQueue: boolean;
    onSessionStore: (store: PracticeSessionStore) => void;
    onSeriesOptions: (options: SeriesOption[]) => void;
    onStoreState: (state: PracticeStoreState) => void;
    getStoreState: () => PracticeStoreState;
    onSeedPlayerRating?: (rating: PlayerRating | null) => void;
    onSeedDebriefs?: (debriefs: ProblemDebrief[]) => void;
    onSeedProblemCache?: (problem: ProblemRow) => void;
    onBootstrapFallback?: () => void;
    refreshDebriefs: () => Promise<void>;
    getAllDebriefs: () => ProblemDebrief[];
    syncDrawStateToSession: (session: PracticeSessionModel) => void;
    activateSession: (session: PracticeSessionModel) => Promise<void>;
    selectPresetSession: (presetKey: BuiltInPresetId) => Promise<void>;
    openTransientProblem: (problemId: number) => Promise<void>;
    startBlindRetry: (problemId: number) => Promise<void>;
    startReviewQueuePass: (ids: readonly number[]) => Promise<void>;
    startDueReviewPass?: () => Promise<void>;
    restoreSavedReviewSession?: (allowActivate: boolean) => Promise<boolean>;
    openHandoffSession: (handoff: NonNullable<ReturnType<typeof consumePracticeHandoff>>) => Promise<void>;
    onError: (message: string) => void;
}): Promise<void> {
    const activeStore =
        input.trainerSource.createSessionStore?.() ??
        (input.user
            ? createSupabasePracticeSessionStore({
                  supabase: input.supabase,
                  userId: input.user.id,
                  resolveProblem: async (problemId) => {
                      const loaded = await input.trainerSource.getProblem(problemId);
                      return loaded?.problem ?? null;
                  },
              })
            : createLocalPracticeSessionStore({ scopeKey: "guest" }));
    input.onSessionStore(activeStore);

    try {
        const [series, bootstrap] = await Promise.all([
            input.seriesPromise,
            input.bootstrapPromise ?? Promise.resolve(null),
        ]);
        input.onSeriesOptions(series);

        if (bootstrap) {
            input.onSeedPlayerRating?.(bootstrap.playerRating);
            input.onSeedDebriefs?.(bootstrap.debriefs);
            if (bootstrap.currentProblem) {
                input.onSeedProblemCache?.(bootstrap.currentProblem);
            }
        } else {
            input.onBootstrapFallback?.();
        }

        const ws = await activeStore.loadWorkspace(series, bootstrap);
        input.onStoreState(ws);

        if (input.requestedSessionId != null && activeStore.loadLegacySessionById) {
            const state = input.getStoreState();
            const existing = state.sessions.find((s) => s.id === String(input.requestedSessionId));
            if (existing) {
                await input.activateSession(existing);
            } else {
                const loadedLegacy = await activeStore.loadLegacySessionById(input.requestedSessionId, series);
                if (loadedLegacy) {
                    state.sessions = [loadedLegacy, ...state.sessions];
                    await input.activateSession(loadedLegacy);
                }
            }
        }

        if (input.requestedProblem != null) {
            stripOneShotQueryParams();
            const current = getActiveSession(input.getStoreState());
            if (current) input.syncDrawStateToSession(current);
            await input.openTransientProblem(input.requestedProblem);
            return;
        }

        if (input.requestedRetryProblemId != null) {
            stripOneShotQueryParams();
            const current = getActiveSession(input.getStoreState());
            if (current) input.syncDrawStateToSession(current);
            await input.startBlindRetry(input.requestedRetryProblemId);
            return;
        }

        if (input.startReviewQueue && (input.user || input.trainerSource.capabilities.review)) {
            stripOneShotQueryParams();
            if (!bootstrap) {
                await input.refreshDebriefs();
            }
            const current = getActiveSession(input.getStoreState());
            if (current) input.syncDrawStateToSession(current);
            await input.restoreSavedReviewSession?.(false);
            if (input.startDueReviewPass) {
                await input.startDueReviewPass();
            } else {
                const due = dueReviewProblemIds(input.getAllDebriefs());
                await input.startReviewQueuePass(due);
            }
            return;
        }

        const handoff = consumePracticeHandoff();
        if (handoff) {
            await input.openHandoffSession(handoff);
            return;
        }

        const current = getActiveSession(input.getStoreState());
        if (input.restoreSavedReviewSession) {
            if (!bootstrap && (input.user || input.trainerSource.capabilities.review)) {
                await input.refreshDebriefs();
            }
            const resumedReview = await input.restoreSavedReviewSession(input.requestedSessionId == null);
            if (resumedReview) {
                if (current) input.syncDrawStateToSession(current);
                return;
            }
        }
        if (current) await input.activateSession(current);
        else await input.selectPresetSession("core_mix");
    } catch (e) {
        input.onError((e as Error | null)?.message || "Could not load practice session.");
    }
}

export async function hydratePracticeFallbackRoute(input: {
    sessionParam: string;
    trainerSource: TrainerDataSource;
    seriesPromise: Promise<SeriesOption[]>;
    triesPerProblem: number;
    onSessionStore: (store: PracticeSessionStore) => void;
    onSeriesOptions: (options: SeriesOption[]) => void;
    onFallbackRouteSession: (row: PracticeSessionRow) => void;
    onApplySettings: (settings: PracticeSettings, focusMode: boolean) => void;
    getCurrentSettings: () => PracticeSettings;
    getFormat: () => keyof TrainerDataSource["capabilities"]["formats"];
    onSettingsAutosave: (saver: ReturnType<typeof createSettingsAutosave<PracticeSettings>>) => void;
    onStoreState: (state: PracticeStoreState) => void;
    onSeedShownIds: (ids: readonly number[]) => void;
    fetchProblemCached: (id: number) => Promise<{ problem: ProblemRow; progress: ProblemProgress | null } | null>;
    mountSessionCurrentEntry: (session: PracticeSessionModel) => Promise<void>;
    drawAndAppendNext: () => Promise<void>;
    onError: (message: string) => void;
}): Promise<void> {
    const localFallbackStore = createLocalPracticeSessionStore({
        storage: null,
        scopeKey: `route:${input.sessionParam}`,
    });
    input.onSessionStore(localFallbackStore);

    try {
        const [loadedSeries, loaded] = await Promise.all([input.seriesPromise, input.trainerSource.loadSession()]);
        input.onSeriesOptions(loadedSeries);

        const s = loaded?.row ?? null;
        if (!s) {
            input.onError("Could not load practice session.");
            return;
        }
        input.onFallbackRouteSession(s);
        const rawSettings = s.settings as unknown as PracticeSettings;
        const effectiveSettings = isDefaultUnconfiguredSettings(rawSettings ?? ({} as PracticeSettings))
            ? initialPracticeSettings(rawSettings, loadedSeries)
            : rawSettings;

        input.onApplySettings(
            {
                ...effectiveSettings,
                triesPerProblem: input.triesPerProblem,
            },
            Boolean(effectiveSettings?.focusMode),
        );

        if (input.trainerSource.capabilities.settings) {
            input.onSettingsAutosave(
                createSettingsAutosave({
                    initial: input.getCurrentSettings(),
                    write: (snapshot) => input.trainerSource.updateSettings(snapshot),
                    onError: (e) => {
                        console.error("Failed to persist session settings:", e);
                    },
                }),
            );
        }

        if (!input.trainerSource.capabilities.formats[input.getFormat()]) {
            throw new Error("This downloaded session supports New-mode practice only.");
        }

        const localSessionModel = await localFallbackStore.createSession({
            name: s.name?.trim() || "Practice",
            settings: effectiveSettings,
        });
        input.onStoreState({
            activeSessionId: localSessionModel.id,
            sessions: [localSessionModel],
        });

        const ids = loaded?.localSubmissions.length
            ? loaded.localSubmissions.map((sub) => sub.canonicalId)
            : await input.trainerSource.getSessionProblemIds();
        input.onSeedShownIds(ids);

        if (s.current_problem_id != null) {
            const pending = await input.fetchProblemCached(s.current_problem_id);
            if (pending) {
                const entry = await localFallbackStore.appendEntry(localSessionModel.id, {
                    position: 1,
                    problemId: pending.problem.id,
                    canonicalId: canonicalProblemId(pending.problem),
                    sourceLabel: formatProblemSourceLabel(pending.problem),
                    elapsedMs: s.current_elapsed_ms ?? 0,
                });
                appendSessionEntry(localSessionModel, entry);
                await input.mountSessionCurrentEntry(localSessionModel);
                return;
            }
        }
        await input.drawAndAppendNext();
    } catch (e) {
        input.onError((e as Error | null)?.message || "Could not load practice session.");
    }
}
