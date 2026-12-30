import {
    applyDraftPatch,
    clampSessionPosition,
    createPracticeSessionModel,
    createSessionEntry,
    finalizeSessionEntry,
    hasOpenDraftWork,
    nextAppendPosition,
    recomputeSessionCounts,
    type PracticeSessionModel,
    type SessionEntry,
} from "#lib/practice/session-model.js";
import { defaultPracticeSettings } from "#lib/trainer.js";
import type { PracticeSessionStore } from "#lib/practice/session-store.js";
import type { PracticeAnswerState } from "./practice-state";

export type OverlayAttemptState = {
    draftAnswer: string;
    selectedChoice: number | null;
    eliminatedChoices: number[];
    wrongAnswers: string[];
    wrongLabels: string[];
    hintsUsed: number;
    assisted: boolean;
    submitted: boolean;
    correct: boolean | null;
    gaveUp: boolean;
    elapsedMs: number;
    submissionId: number | null;
};

export type TransientOverlay =
    | {
          kind: "problem";
          problemId: number;
          canonicalId: number;
          scratchKey: string;
          backLabel: string;
          state: OverlayAttemptState;
      }
    | {
          kind: "retry";
          problemId: number;
          canonicalId: number;
          scratchKey: string;
          backLabel: string;
          state: OverlayAttemptState;
      };

export const VIRTUAL_REVIEW_SESSION_ID = "review";
const VIRTUAL_REVIEW_STORAGE_PREFIX = "problemcloud:practice:review-session:v1:";

export type VirtualReviewSnapshot = {
    active: boolean;
    completed: boolean;
    currentPosition: number;
    entries: SessionEntry[];
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultSessionStorage(): StorageLike | null {
    try {
        return typeof globalThis !== "undefined" && "sessionStorage" in globalThis ? globalThis.sessionStorage : null;
    } catch {
        return null;
    }
}

/**
 * Build an ephemeral, in-memory PracticeSessionModel for a Review pass so
 * navigation, drafts, hints, wrong tries, scratchpad keys, and problem-list
 * status all reuse the standard session machinery without DB persistence.
 */
export function createVirtualReviewSession(
    problemIds: readonly number[],
    options?: {
        startProblemId?: number;
        resolveLabel?: (problemId: number) => string;
    },
): PracticeSessionModel {
    const uniqueIds = Array.from(new Set(problemIds.filter((id) => Number.isInteger(id) && id > 0)));
    const entries = uniqueIds.map((problemId, idx) =>
        createSessionEntry({
            sessionId: VIRTUAL_REVIEW_SESSION_ID,
            position: idx + 1,
            problemId,
            canonicalId: problemId,
            sourceLabel: options?.resolveLabel?.(problemId) ?? `Problem #${problemId}`,
        }),
    );
    const startIdx = options?.startProblemId != null ? uniqueIds.indexOf(options.startProblemId) : 0;
    return createPracticeSessionModel({
        id: VIRTUAL_REVIEW_SESSION_ID,
        isEphemeral: true,
        name: "Review",
        settings: defaultPracticeSettings(),
        entries,
        entriesLoaded: true,
        currentPosition: entries.length > 0 ? (startIdx >= 0 ? startIdx + 1 : 1) : 0,
    });
}

/**
 * Reconcile a preserved virtual Review session against the latest due queue:
 * keep every completed or in-progress entry, prune untouched open entries that
 * are no longer due, and append any newly-due problems at the end.
 */
export function syncVirtualReviewSessionWithDue(
    session: PracticeSessionModel,
    dueIds: readonly number[],
    resolveLabel?: (problemId: number) => string,
): void {
    const dueSet = new Set(dueIds.filter((id) => Number.isInteger(id) && id > 0));
    session.entries = session.entries.filter((entry) => {
        if (entry.status !== "open" || hasOpenDraftWork(entry)) return true;
        return dueSet.has(entry.canonicalId) || dueSet.has(entry.problemId);
    });
    const present = new Set<number>();
    for (const entry of session.entries) {
        present.add(entry.canonicalId);
        present.add(entry.problemId);
    }
    for (const id of dueSet) {
        if (present.has(id)) continue;
        session.entries.push(
            createSessionEntry({
                sessionId: VIRTUAL_REVIEW_SESSION_ID,
                position: nextAppendPosition(session),
                problemId: id,
                canonicalId: id,
                sourceLabel: resolveLabel?.(id) ?? `Problem #${id}`,
            }),
        );
        present.add(id);
    }
    recomputeSessionCounts(session);
    clampSessionPosition(session);
}

export function saveVirtualReviewSnapshot(
    scopeKey: string,
    snapshot: VirtualReviewSnapshot | null,
    storage: StorageLike | null = defaultSessionStorage(),
): void {
    const key = `${VIRTUAL_REVIEW_STORAGE_PREFIX}${scopeKey}`;
    try {
        if (!snapshot) {
            storage?.removeItem(key);
            return;
        }
        storage?.setItem(key, JSON.stringify(snapshot));
    } catch {
        // Ignore storage errors under SSR or quota limits.
    }
}

export function loadVirtualReviewSnapshot(
    scopeKey: string,
    storage: StorageLike | null = defaultSessionStorage(),
): { session: PracticeSessionModel; active: boolean; completed: boolean } | null {
    const key = `${VIRTUAL_REVIEW_STORAGE_PREFIX}${scopeKey}`;
    try {
        const raw = storage?.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<VirtualReviewSnapshot>;
        if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.entries)) return null;
        const entries = parsed.entries
            .filter(
                (e): e is SessionEntry =>
                    Boolean(e) && typeof e === "object" && typeof e.problemId === "number" && e.problemId > 0,
            )
            .map((e, idx) =>
                createSessionEntry({
                    ...e,
                    sessionId: VIRTUAL_REVIEW_SESSION_ID,
                    position: typeof e.position === "number" && e.position > 0 ? e.position : idx + 1,
                }),
            );
        const session = createPracticeSessionModel({
            id: VIRTUAL_REVIEW_SESSION_ID,
            isEphemeral: true,
            name: "Review",
            settings: defaultPracticeSettings(),
            entries,
            entriesLoaded: true,
            currentPosition: typeof parsed.currentPosition === "number" ? parsed.currentPosition : 1,
        });
        return {
            session,
            active: Boolean(parsed.active),
            completed: Boolean(parsed.completed),
        };
    } catch {
        return null;
    }
}

export const SKIP_CONFIRM_MIN_ELAPSED_MS = 3000;

/**
 * Only ask for confirmation before skipping a practice or review problem when
 * the student has spent meaningful time (>= 3s) or entered work (answer/choice/
 * eliminations/wrong tries/hints/scratchpad ink).
 */
export function shouldConfirmPracticeSkip(input: {
    elapsedMs: number;
    hasDraftOrChoice: boolean;
    eliminatedCount: number;
    triesUsed: number;
    hintsUsed: number;
    hasScratchInk: boolean;
}): boolean {
    if (input.elapsedMs >= SKIP_CONFIRM_MIN_ELAPSED_MS) return true;
    return (
        input.hasDraftOrChoice ||
        input.eliminatedCount > 0 ||
        input.triesUsed > 0 ||
        input.hintsUsed > 0 ||
        input.hasScratchInk
    );
}

export type StageContext = {
    overlay: TransientOverlay | null;
    session: PracticeSessionModel | null;
    entry: SessionEntry | null;
    store: PracticeSessionStore | null;
};

export function stageTargetKey(
    overlay: Pick<TransientOverlay, "scratchKey"> | null,
    entry: Pick<SessionEntry, "id"> | null,
): string | null {
    if (overlay) return `overlay:${overlay.scratchKey}`;
    if (entry) return `entry:${entry.id}`;
    return null;
}

export function isStageTargetMounted(input: {
    hasProblem: boolean;
    mountedStageKey: string | null;
    overlay: Pick<TransientOverlay, "scratchKey"> | null;
    entry: Pick<SessionEntry, "id"> | null;
}): boolean {
    if (!input.hasProblem || !input.mountedStageKey) return false;
    return input.mountedStageKey === stageTargetKey(input.overlay, input.entry);
}

/**
 * Sync the live answer draft from the mounted stage back onto the matching
 * overlay or open session entry. Returns the changed draft payload when an open
 * session entry was mutated and should be persisted, or `null` when nothing
 * changed or the mounted stage does not match the active target (e.g. while an
 * async problem/session switch is in flight).
 */
export function syncStageDraft(
    ctx: StageContext,
    input: {
        hasProblem: boolean;
        mountedStageKey: string | null;
        submitted: boolean;
        draftAnswer: string;
        selectedChoice: number | null;
        eliminatedChoices: readonly number[];
    },
): {
    entryId: string;
    draftAnswer: string;
    selectedChoice: number | null;
    eliminatedChoices: number[];
    elapsedMs: number;
} | null {
    if (
        input.submitted ||
        !isStageTargetMounted({
            hasProblem: input.hasProblem,
            mountedStageKey: input.mountedStageKey,
            overlay: ctx.overlay,
            entry: ctx.entry,
        })
    ) {
        return null;
    }

    const eliminated = [...input.eliminatedChoices];
    if (ctx.overlay) {
        if (!ctx.overlay.state.submitted) {
            ctx.overlay.state.draftAnswer = input.draftAnswer;
            ctx.overlay.state.selectedChoice = input.selectedChoice;
            ctx.overlay.state.eliminatedChoices = eliminated;
        }
        return null;
    }

    const entry = ctx.entry;
    if (!entry || entry.status !== "open") return null;
    const changed =
        input.draftAnswer !== entry.draftAnswer ||
        input.selectedChoice !== entry.selectedChoice ||
        eliminated.length !== entry.eliminatedChoices.length ||
        eliminated.some((v, idx) => v !== entry.eliminatedChoices[idx]);
    if (!changed) return null;

    applyDraftPatch(entry, {
        draftAnswer: input.draftAnswer,
        selectedChoice: input.selectedChoice,
        eliminatedChoices: eliminated,
    });
    return {
        entryId: entry.id,
        draftAnswer: input.draftAnswer,
        selectedChoice: input.selectedChoice,
        eliminatedChoices: eliminated,
        elapsedMs: entry.elapsedMs,
    };
}

export function makeOverlayAttemptState(): OverlayAttemptState {
    return {
        draftAnswer: "",
        selectedChoice: null,
        eliminatedChoices: [],
        wrongAnswers: [],
        wrongLabels: [],
        hintsUsed: 0,
        assisted: false,
        submitted: false,
        correct: null,
        gaveUp: false,
        elapsedMs: 0,
        submissionId: null,
    };
}

export function formatGuessLabel(
    state: Pick<PracticeAnswerState, "selectedChoice" | "answer">,
    isMcq: boolean,
): string {
    if (isMcq && state.selectedChoice != null) {
        return `(${String.fromCharCode(65 + state.selectedChoice)})`;
    }
    return state.answer.trim();
}

export function formatDueLabel(requeueAfter: string | null | undefined): string {
    if (!requeueAfter) return "";
    const diffMs = Date.parse(requeueAfter) - Date.now();
    if (!Number.isFinite(diffMs)) return "";
    if (diffMs <= 0) return "Due now";
    const days = Math.max(1, Math.ceil(diffMs / 86_400_000));
    return days === 1 ? "Re-solve tomorrow" : `Re-solve in ${days}d`;
}

export function isStageAssisted(overlay: TransientOverlay | null, entry: SessionEntry | null): boolean {
    return Boolean(overlay ? overlay.state.assisted : entry?.assisted);
}

export function stageWrongLabels(overlay: TransientOverlay | null, entry: SessionEntry | null): readonly string[] {
    return overlay ? overlay.state.wrongLabels : (entry?.wrongLabels ?? []);
}

export function markStageAssisted(ctx: StageContext): void {
    if (ctx.overlay) {
        if (!ctx.overlay.state.submitted && !ctx.overlay.state.assisted) {
            ctx.overlay.state.assisted = true;
        }
        return;
    }
    if (ctx.entry && ctx.entry.status === "open" && !ctx.entry.assisted) {
        ctx.entry.assisted = true;
        void ctx.store?.updateEntry(ctx.entry.id, { assisted: true });
    }
}

export function recordStageHint(ctx: StageContext, hintLevel: number): void {
    if (ctx.overlay) {
        if (!ctx.overlay.state.submitted) {
            ctx.overlay.state.hintsUsed = hintLevel;
            ctx.overlay.state.assisted = true;
        }
        return;
    }
    if (ctx.entry && ctx.entry.status === "open") {
        ctx.entry.hintsUsed = hintLevel;
        ctx.entry.assisted = true;
        void ctx.store?.updateEntry(ctx.entry.id, {
            hintsUsed: hintLevel,
            assisted: true,
        });
    }
}

export function recordStageWrongTry(
    ctx: StageContext,
    input: {
        triedAnswers: readonly string[];
        guessLabel: string;
        elapsedMs: number;
    },
): void {
    const { triedAnswers, guessLabel, elapsedMs } = input;
    if (ctx.overlay) {
        if (!ctx.overlay.state.submitted) {
            ctx.overlay.state.wrongAnswers = [...triedAnswers];
            if (guessLabel && !ctx.overlay.state.wrongLabels.includes(guessLabel)) {
                ctx.overlay.state.wrongLabels = [...ctx.overlay.state.wrongLabels, guessLabel];
            }
            ctx.overlay.state.elapsedMs = elapsedMs;
        }
        return;
    }
    if (ctx.entry && ctx.entry.status === "open") {
        ctx.entry.wrongAnswers = [...triedAnswers];
        if (guessLabel && !ctx.entry.wrongLabels.includes(guessLabel)) {
            ctx.entry.wrongLabels = [...ctx.entry.wrongLabels, guessLabel];
        }
        ctx.entry.elapsedMs = elapsedMs;
        void ctx.store?.updateEntry(ctx.entry.id, {
            wrongAnswers: ctx.entry.wrongAnswers,
            wrongLabels: ctx.entry.wrongLabels,
            elapsedMs,
        });
    }
}

export function flushStageDraft(
    ctx: StageContext,
    patch: {
        draftAnswer: string;
        selectedChoice: number | null;
        eliminatedChoices: readonly number[];
        elapsedMs: number;
        hintsUsed: number;
    },
    persistNow: boolean,
): void {
    if (ctx.overlay) {
        if (!ctx.overlay.state.submitted) {
            ctx.overlay.state.draftAnswer = patch.draftAnswer;
            ctx.overlay.state.selectedChoice = patch.selectedChoice;
            ctx.overlay.state.eliminatedChoices = [...patch.eliminatedChoices];
            ctx.overlay.state.elapsedMs = patch.elapsedMs;
            ctx.overlay.state.hintsUsed = Math.max(ctx.overlay.state.hintsUsed, patch.hintsUsed);
        }
        return;
    }
    if (!ctx.entry || ctx.entry.status !== "open") return;
    applyDraftPatch(ctx.entry, {
        draftAnswer: patch.draftAnswer,
        selectedChoice: patch.selectedChoice,
        eliminatedChoices: [...patch.eliminatedChoices],
        elapsedMs: patch.elapsedMs,
        hintsUsed: Math.max(ctx.entry.hintsUsed, patch.hintsUsed),
    });
    if (persistNow && ctx.store) {
        void ctx.store.updateEntry(ctx.entry.id, {
            draftAnswer: ctx.entry.draftAnswer,
            selectedChoice: ctx.entry.selectedChoice,
            eliminatedChoices: ctx.entry.eliminatedChoices,
            elapsedMs: ctx.entry.elapsedMs,
            hintsUsed: ctx.entry.hintsUsed,
            assisted: ctx.entry.assisted,
        });
    }
}

export function finalizeStageAttempt(
    ctx: StageContext,
    input: {
        status: "solved" | "incorrect" | "revealed";
        correct: boolean | null;
        gaveUp: boolean;
        elapsedMs: number;
        hintsUsed: number;
    },
): void {
    if (ctx.overlay) {
        ctx.overlay.state.submitted = true;
        ctx.overlay.state.correct = input.correct;
        ctx.overlay.state.gaveUp = input.gaveUp;
        ctx.overlay.state.elapsedMs = input.elapsedMs;
        ctx.overlay.state.hintsUsed = input.hintsUsed;
        return;
    }
    if (!ctx.session || !ctx.entry) return;
    finalizeSessionEntry(ctx.session, ctx.entry.id, {
        status: input.status,
        elapsedMs: input.elapsedMs,
        hintsUsed: input.hintsUsed,
    });
    void ctx.store?.updateEntry(ctx.entry.id, {
        status: ctx.entry.status,
        dismissed: false,
        draftAnswer: ctx.entry.draftAnswer,
        selectedChoice: ctx.entry.selectedChoice,
        eliminatedChoices: ctx.entry.eliminatedChoices,
        wrongAnswers: ctx.entry.wrongAnswers,
        wrongLabels: ctx.entry.wrongLabels,
        hintsUsed: ctx.entry.hintsUsed,
        assisted: ctx.entry.assisted,
        elapsedMs: ctx.entry.elapsedMs,
        completedAt: ctx.entry.completedAt,
    });
}
