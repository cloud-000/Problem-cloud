import type { SupabaseClient } from "@supabase/supabase-js";
import type { OfflineRepository } from "#lib/offline/repository.js";
import type { Database, Tables } from "#lib/types/database.types.js";
import { TESTS_EMBED, type PlayerRating, type ProblemRow } from "#lib/library.js";
import type { ProblemDebrief } from "#lib/debrief.js";
import { defaultPracticeSettings, normalizePracticeHistory, type PracticeSettings } from "#lib/trainer.js";
import {
    buildPresetSettings,
    getPresetInfo,
    initialPracticeSettings,
    isBuiltInPresetId,
    type BuiltInPresetId,
    type SeriesOption,
} from "#lib/practice/presets.js";
import {
    clampSessionPosition,
    clonePracticeSettings,
    createPracticeSessionModel,
    createSessionEntry,
    findDuplicateSession,
    findSessionForPreset,
    formatProblemSourceLabel,
    generateClientKey,
    numericSessionId,
    recomputeSessionCounts,
    whiteboardKeyForEntry,
    type PracticeSessionModel,
    type PracticeStoreState,
    type SessionEntry,
    type SessionEntryStatus,
} from "#lib/practice/session-model.js";
import {
    backfillEntriesFromLegacySubmissions,
    extractLegacyMigrationPlan,
    markLegacyMigrationComplete,
    type LegacyMigratedEntry,
} from "#lib/practice/migration.js";

type Supabase = SupabaseClient<Database>;
type PracticeSessionDbRow = Tables<"practice_sessions">;
type PracticeSessionEntryDbRow = Tables<"practice_session_entries">;

export const ACTIVE_SESSION_NAME_CACHE_PREFIX = "problemcloud:practice:active-name:";
export const GUEST_STORE_STORAGE_PREFIX = "problemcloud:practice:v2:";

const PAGE_SIZE = 1000;
const WRITE_BATCH_SIZE = 200;

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
    try {
        return typeof globalThis !== "undefined" && "localStorage" in globalThis ? globalThis.localStorage : null;
    } catch {
        return null;
    }
}

export function activeSessionNameCacheKey(userId: string | null | undefined): string {
    return `${ACTIVE_SESSION_NAME_CACHE_PREFIX}${userId?.trim() || "guest"}`;
}

export function cacheActiveSessionName(
    userId: string | null | undefined,
    name: string | null | undefined,
    storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
    try {
        const trimmed = name?.trim();
        if (trimmed) storage?.setItem(activeSessionNameCacheKey(userId), trimmed);
    } catch {
        // Ignore storage errors under SSR or restricted environments.
    }
}

export function readCachedActiveSessionName(
    userId: string | null | undefined,
    storage: Pick<Storage, "getItem"> | null = defaultStorage(),
    fallback = "For You",
): string {
    try {
        const cached = storage?.getItem(activeSessionNameCacheKey(userId));
        return cached?.trim() || fallback;
    } catch {
        return fallback;
    }
}

function detectLocalScratchInk(
    entry: Pick<SessionEntry, "id" | "clientKey">,
    storage: Pick<Storage, "getItem"> | null,
): boolean {
    if (!storage) return false;
    try {
        const raw = storage.getItem(whiteboardKeyForEntry(entry));
        if (!raw) return false;
        const parsed = JSON.parse(raw) as { items?: unknown };
        return Array.isArray(parsed?.items) && parsed.items.length > 0;
    } catch {
        return false;
    }
}

export type CreateSessionInput = {
    presetKey?: BuiltInPresetId | null;
    goalId?: number | null;
    isEphemeral?: boolean;
    name: string;
    settings: PracticeSettings;
};

export type UpdateSessionInput = {
    name?: string;
    settings?: PracticeSettings;
    isEphemeral?: boolean;
    currentPosition?: number;
    lastActiveAt?: string;
};

export type AppendEntryInput = {
    position: number;
    problemId: number;
    canonicalId: number;
    sourceLabel: string;
    status?: SessionEntryStatus;
    dismissed?: boolean;
    draftAnswer?: string;
    selectedChoice?: number | null;
    eliminatedChoices?: readonly number[];
    wrongAnswers?: readonly string[];
    wrongLabels?: readonly string[];
    hintsUsed?: number;
    assisted?: boolean;
    hasInk?: boolean;
    elapsedMs?: number;
    submissionId?: number | null;
    clientKey?: string | null;
    createdAt?: string;
    completedAt?: string | null;
};

export type EntryUpdatePatch = Partial<
    Pick<
        SessionEntry,
        | "status"
        | "dismissed"
        | "draftAnswer"
        | "selectedChoice"
        | "eliminatedChoices"
        | "wrongAnswers"
        | "wrongLabels"
        | "hintsUsed"
        | "assisted"
        | "hasInk"
        | "elapsedMs"
        | "submissionId"
        | "completedAt"
    >
> & {
    /** Offline v2 submission link when `submissionId` is not yet assigned by server. */
    submissionClientKey?: string | null;
};

export type PracticeBootstrapPayload = {
    activeSessionId: number | null;
    resolvedSessionId: number | null;
    sessions: Tables<"practice_sessions">[];
    activeEntries: Tables<"practice_session_entries">[];
    currentProblem: ProblemRow | null;
    playerRating: PlayerRating | null;
    debriefs: ProblemDebrief[];
};

function isMissingRpcError(
    rpcName: string,
    error: { code?: string; message?: string; status?: number } | null | undefined,
): boolean {
    if (!error) return false;
    return (
        error.code === "PGRST202" ||
        error.code === "42883" ||
        error.status === 404 ||
        new RegExp(rpcName, "i").test(error.message ?? "")
    );
}

function isMissingPracticeBootstrapRpcError(
    error: { code?: string; message?: string; status?: number } | null | undefined,
): boolean {
    return isMissingRpcError("practice_bootstrap", error);
}

/**
 * Single-RTT startup bootstrap via `practice_bootstrap`. Returns `null` when
 * the RPC is absent (zero-downtime rolling deploys or legacy mocks) so callers
 * can transparently fall back to the multi-query startup path.
 */
export async function fetchPracticeBootstrap(
    supabase: Supabase,
    requestedSessionId: number | null,
): Promise<PracticeBootstrapPayload | null> {
    if (typeof supabase.rpc !== "function") return null;
    const args = requestedSessionId != null ? { p_requested_session_id: requestedSessionId } : {};
    const { data, error } = await supabase.rpc("practice_bootstrap", args);
    if (error) {
        if (isMissingPracticeBootstrapRpcError(error as { code?: string; message?: string; status?: number })) {
            return null;
        }
        throw error;
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const raw = data as Partial<PracticeBootstrapPayload>;
    return {
        activeSessionId: raw.activeSessionId ?? null,
        resolvedSessionId: raw.resolvedSessionId ?? null,
        sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
        activeEntries: Array.isArray(raw.activeEntries) ? raw.activeEntries : [],
        currentProblem: raw.currentProblem ?? null,
        playerRating: raw.playerRating ?? null,
        debriefs: Array.isArray(raw.debriefs) ? raw.debriefs : [],
    };
}

export interface PracticeSessionStore {
    readonly kind: "supabase" | "local";
    loadWorkspace(
        series: readonly SeriesOption[],
        bootstrap?: PracticeBootstrapPayload | null,
    ): Promise<PracticeStoreState>;
    loadSessionEntries(sessionId: string): Promise<SessionEntry[]>;
    loadLegacySessionById?(sessionId: number, series: readonly SeriesOption[]): Promise<PracticeSessionModel | null>;
    setActiveSession(sessionId: string): Promise<void>;
    createSession(input: CreateSessionInput): Promise<PracticeSessionModel>;
    updateSession(sessionId: string, patch: UpdateSessionInput): Promise<void>;
    archiveSession(sessionId: string): Promise<void>;
    deleteSession(sessionId: string): Promise<void>;
    appendEntry(sessionId: string, input: AppendEntryInput): Promise<SessionEntry>;
    updateEntry(entryId: string, patch: EntryUpdatePatch): Promise<void>;
    bulkDismissEntries(sessionId: string, entryIds: readonly string[]): Promise<void>;
}

function defaultSessionSeed(series: readonly SeriesOption[]): {
    presetKey: BuiltInPresetId | null;
    name: string;
    settings: PracticeSettings;
} {
    const core = buildPresetSettings("core_mix", series);
    if (core) {
        return {
            presetKey: "core_mix",
            name: getPresetInfo("core_mix").label,
            settings: core,
        };
    }
    const explore = buildPresetSettings("other_contests", series);
    if (explore) {
        return {
            presetKey: "other_contests",
            name: getPresetInfo("other_contests").label,
            settings: explore,
        };
    }
    return {
        presetKey: null,
        name: "Practice",
        settings: initialPracticeSettings(null, series),
    };
}

function isTestSessionSettings(raw: unknown): boolean {
    return Boolean(
        raw && typeof raw === "object" && !Array.isArray(raw) && (raw as Record<string, unknown>).format === "test",
    );
}

function mapDbEntry(row: PracticeSessionEntryDbRow, storage: Pick<Storage, "getItem"> | null): SessionEntry {
    const status: SessionEntryStatus =
        row.status === "solved" || row.status === "incorrect" || row.status === "revealed" ? row.status : "open";
    const entry: SessionEntry = {
        id: String(row.id),
        sessionId: String(row.session_id),
        position: row.position,
        problemId: row.problem_id,
        canonicalId: row.canonical_id,
        sourceLabel: row.source_label,
        status,
        dismissed: Boolean(row.dismissed),
        draftAnswer: row.draft_answer ?? "",
        selectedChoice: row.selected_choice ?? null,
        eliminatedChoices: Array.isArray(row.eliminated_choices) ? [...row.eliminated_choices] : [],
        wrongAnswers: Array.isArray(row.wrong_answers) ? [...row.wrong_answers] : [],
        wrongLabels: Array.isArray(row.wrong_labels) ? [...row.wrong_labels] : [],
        hintsUsed: Math.max(0, row.hints_used ?? 0),
        assisted: Boolean(row.assisted),
        hasInk: false,
        elapsedMs: Math.max(0, row.elapsed_ms ?? 0),
        submissionId: row.submission_id ?? null,
        clientKey: row.client_key ?? null,
        createdAt: row.created_at,
        completedAt: row.completed_at ?? null,
        updatedAt: row.updated_at,
    };
    entry.hasInk = detectLocalScratchInk(entry, storage);
    return entry;
}

function mapDbSession(
    row: PracticeSessionDbRow,
    counts?: { entryCount: number; unfinishedCount: number },
): PracticeSessionModel {
    const presetKey = isBuiltInPresetId(row.preset_key) ? row.preset_key : null;
    const rawSettings =
        row.settings && typeof row.settings === "object" && !Array.isArray(row.settings)
            ? normalizePracticeHistory(row.settings as unknown as Partial<PracticeSettings>)
            : defaultPracticeSettings();
    const fallbackName = presetKey ? getPresetInfo(presetKey).label : "Custom";
    return createPracticeSessionModel({
        id: String(row.id),
        presetKey,
        goalId: row.goal_id ?? null,
        isEphemeral: Boolean(row.is_ephemeral),
        name: row.name?.trim() || fallbackName,
        settings: rawSettings,
        status: row.status === "ended" ? "ended" : "active",
        currentPosition: row.current_position ?? 0,
        entries: [],
        entriesLoaded: false,
        entryCount: counts?.entryCount ?? row.entry_count ?? 0,
        unfinishedCount: counts?.unfinishedCount ?? row.unfinished_count ?? 0,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        lastActiveAt: row.last_active_at ?? row.updated_at,
    });
}

export function createSupabasePracticeSessionStore(input: {
    supabase: Supabase;
    userId: string;
    storage?: StorageLike | null;
    resolveProblem?: (problemId: number) => Promise<ProblemRow | null>;
}): PracticeSessionStore {
    const { supabase, userId } = input;
    const storage = input.storage !== undefined ? input.storage : defaultStorage();

    async function resolveProblemDefault(problemId: number): Promise<ProblemRow | null> {
        if (input.resolveProblem) return input.resolveProblem(problemId);
        const { data, error } = await supabase
            .from("problems")
            .select(`*, ${TESTS_EMBED}`)
            .eq("id", problemId)
            .maybeSingle();
        if (error) return null;
        return (data as ProblemRow | null) ?? null;
    }

    async function loadSessionEntriesFrom(sessionId: string, startOffset: number): Promise<SessionEntry[]> {
        const sid = numericSessionId(sessionId);
        if (sid == null) return [];
        const allRows: PracticeSessionEntryDbRow[] = [];
        let from = startOffset;
        while (true) {
            const { data, error } = await supabase
                .from("practice_session_entries")
                .select("*")
                .eq("session_id", sid)
                .order("position", { ascending: true })
                .range(from, from + PAGE_SIZE - 1);
            if (error) throw error;
            const page = (data ?? []) as PracticeSessionEntryDbRow[];
            allRows.push(...page);
            if (page.length < PAGE_SIZE) break;
            from += PAGE_SIZE;
        }
        return allRows.map((row) => mapDbEntry(row, storage));
    }

    async function loadSessionEntries(sessionId: string): Promise<SessionEntry[]> {
        return loadSessionEntriesFrom(sessionId, 0);
    }

    async function setActiveSession(sessionId: string): Promise<void> {
        const sid = numericSessionId(sessionId);
        if (sid == null) return;
        const now = new Date().toISOString();
        const [stateRes] = await Promise.all([
            supabase
                .from("practice_user_state")
                .upsert({ user_id: userId, active_session_id: sid, updated_at: now }, { onConflict: "user_id" }),
            supabase.from("practice_sessions").update({ last_active_at: now, updated_at: now }).eq("id", sid),
        ]);
        if (stateRes.error) throw stateRes.error;
    }

    async function insertOrReuseSession(spec: CreateSessionInput): Promise<PracticeSessionDbRow> {
        const now = new Date().toISOString();
        const settingsJson = clonePracticeSettings(
            normalizePracticeHistory(spec.settings),
        ) as unknown as PracticeSessionDbRow["settings"];
        const { data, error } = await supabase
            .from("practice_sessions")
            .insert({
                user_id: userId,
                is_root: false,
                preset_key: spec.presetKey ?? null,
                goal_id: spec.goalId ?? null,
                is_ephemeral: Boolean(spec.isEphemeral),
                name: spec.name,
                settings: settingsJson,
                current_position: 0,
                last_active_at: now,
            })
            .select("*")
            .single();

        if (!error && data) {
            return data as PracticeSessionDbRow;
        }

        // 23505 = concurrent creation on unique active preset_key / goal_id.
        if (error?.code === "23505") {
            if (spec.presetKey) {
                const { data: existing, error: selErr } = await supabase
                    .from("practice_sessions")
                    .select("*")
                    .eq("user_id", userId)
                    .eq("status", "active")
                    .eq("preset_key", spec.presetKey)
                    .maybeSingle();
                if (!selErr && existing) return existing as PracticeSessionDbRow;
            }
            if (spec.goalId != null) {
                const { data: existing, error: selErr } = await supabase
                    .from("practice_sessions")
                    .select("*")
                    .eq("user_id", userId)
                    .eq("status", "active")
                    .eq("goal_id", spec.goalId)
                    .maybeSingle();
                if (!selErr && existing) return existing as PracticeSessionDbRow;
            }
        }
        throw error;
    }

    async function insertEntriesBatch(sessionIdNum: number, entries: readonly LegacyMigratedEntry[]): Promise<void> {
        if (entries.length === 0) return;
        for (let offset = 0; offset < entries.length; offset += WRITE_BATCH_SIZE) {
            const slice = entries.slice(offset, offset + WRITE_BATCH_SIZE);
            const rows = slice.map((entry, idx) => ({
                user_id: userId,
                session_id: sessionIdNum,
                position: offset + idx + 1,
                problem_id: entry.problemId,
                canonical_id: entry.canonicalId,
                source_label: entry.sourceLabel,
                status: entry.status,
                dismissed: entry.dismissed,
                draft_answer: entry.draftAnswer,
                selected_choice: entry.selectedChoice,
                eliminated_choices: entry.eliminatedChoices,
                wrong_answers: entry.wrongAnswers,
                wrong_labels: entry.wrongLabels,
                hints_used: entry.hintsUsed,
                assisted: entry.assisted,
                elapsed_ms: entry.elapsedMs,
                submission_id: entry.submissionId,
                client_key: entry.clientKey,
                created_at: entry.createdAt,
                completed_at: entry.completedAt,
                updated_at: entry.updatedAt,
            }));
            const { error } = await supabase.from("practice_session_entries").insert(rows);
            if (error) throw error;
        }
    }

    async function createSession(input: CreateSessionInput): Promise<PracticeSessionModel> {
        const row = await insertOrReuseSession(input);
        const model = mapDbSession(row);
        // Brand-new sessions have 0 entries; skip the redundant SELECT RTT unless
        // we reused an existing active preset/goal session with entries.
        const entries = (row.entry_count ?? 0) > 0 ? await loadSessionEntries(model.id) : [];
        model.entries = entries;
        model.entriesLoaded = true;
        recomputeSessionCounts(model);
        clampSessionPosition(model);
        return model;
    }

    async function updateSession(sessionId: string, patch: UpdateSessionInput): Promise<void> {
        const sid = numericSessionId(sessionId);
        if (sid == null) return;
        const now = new Date().toISOString();
        const updates: Database["public"]["Tables"]["practice_sessions"]["Update"] = {
            updated_at: now,
        };
        if (patch.name !== undefined) updates.name = patch.name;
        if (patch.settings !== undefined) {
            updates.settings = clonePracticeSettings(
                normalizePracticeHistory(patch.settings),
            ) as unknown as PracticeSessionDbRow["settings"];
        }
        if (patch.isEphemeral !== undefined) updates.is_ephemeral = patch.isEphemeral;
        if (patch.currentPosition !== undefined) {
            updates.current_position = Math.max(0, Math.round(patch.currentPosition));
        }
        if (patch.lastActiveAt !== undefined) updates.last_active_at = patch.lastActiveAt;
        const { error } = await supabase.from("practice_sessions").update(updates).eq("id", sid);
        if (error) throw error;
    }

    async function archiveSession(sessionId: string): Promise<void> {
        const sid = numericSessionId(sessionId);
        if (sid == null) return;
        const now = new Date().toISOString();
        const { error } = await supabase
            .from("practice_sessions")
            .update({ status: "ended", ended_at: now, updated_at: now })
            .eq("id", sid);
        if (error) throw error;
    }

    async function deleteSession(sessionId: string): Promise<void> {
        const sid = numericSessionId(sessionId);
        if (sid == null) return;
        const { error } = await supabase.from("practice_sessions").delete().eq("id", sid);
        if (error) throw error;
    }

    async function appendEntry(sessionId: string, entryInput: AppendEntryInput): Promise<SessionEntry> {
        const sid = numericSessionId(sessionId);
        if (sid == null) {
            throw new Error(`Invalid server session id: ${sessionId}`);
        }
        const now = entryInput.createdAt ?? new Date().toISOString();
        const clientKey = entryInput.clientKey ?? generateClientKey("entry");

        // Fast 1-RTT atomic path for standard open entries (INSERT entry + UPDATE session in 1 RPC).
        const isPlainOpenEntry =
            (entryInput.status ?? "open") === "open" &&
            !entryInput.dismissed &&
            !entryInput.draftAnswer &&
            entryInput.selectedChoice == null &&
            !(entryInput.eliminatedChoices?.length) &&
            !(entryInput.wrongAnswers?.length) &&
            !(entryInput.wrongLabels?.length) &&
            !(entryInput.hintsUsed) &&
            !entryInput.assisted &&
            !(entryInput.elapsedMs) &&
            entryInput.submissionId == null &&
            !entryInput.createdAt &&
            !entryInput.completedAt;

        let rpcConflict = false;
        if (isPlainOpenEntry && typeof supabase.rpc === "function") {
            const rpcRes = await supabase.rpc("practice_append_entry", {
                p_session_id: sid,
                p_position: Math.max(1, Math.round(entryInput.position)),
                p_problem_id: entryInput.problemId,
                p_canonical_id: entryInput.canonicalId,
                p_source_label: entryInput.sourceLabel,
                p_client_key: clientKey,
            });
            if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === "object" && !Array.isArray(rpcRes.data)) {
                const mapped = mapDbEntry(rpcRes.data as unknown as PracticeSessionEntryDbRow, storage);
                if (entryInput.hasInk) mapped.hasInk = true;
                return mapped;
            }
            if (rpcRes.error?.code === "23505") {
                rpcConflict = true;
            } else if (
                rpcRes.error &&
                !isMissingRpcError(
                    "practice_append_entry",
                    rpcRes.error as { code?: string; message?: string; status?: number },
                )
            ) {
                throw rpcRes.error;
            }
        }

        const buildPayload = (position: number) => ({
            user_id: userId,
            session_id: sid,
            position: Math.max(1, Math.round(position)),
            problem_id: entryInput.problemId,
            canonical_id: entryInput.canonicalId,
            source_label: entryInput.sourceLabel,
            status: entryInput.status ?? "open",
            dismissed: Boolean(entryInput.dismissed),
            draft_answer: entryInput.draftAnswer ?? "",
            selected_choice: entryInput.selectedChoice ?? null,
            eliminated_choices: [...(entryInput.eliminatedChoices ?? [])],
            wrong_answers: [...(entryInput.wrongAnswers ?? [])],
            wrong_labels: [...(entryInput.wrongLabels ?? [])],
            hints_used: Math.max(0, Math.round(entryInput.hintsUsed ?? 0)),
            assisted: Boolean(entryInput.assisted),
            elapsed_ms: Math.max(0, Math.round(entryInput.elapsedMs ?? 0)),
            submission_id: entryInput.submissionId ?? null,
            client_key: clientKey,
            created_at: now,
            completed_at: entryInput.completedAt ?? null,
            updated_at: now,
        });

        let inserted: PracticeSessionEntryDbRow | null = null;
        const firstTry = rpcConflict
            ? { data: null, error: { code: "23505" } }
            : await supabase
                  .from("practice_session_entries")
                  .insert(buildPayload(entryInput.position))
                  .select("*")
                  .single();

        if (!firstTry.error && firstTry.data) {
            inserted = firstTry.data as PracticeSessionEntryDbRow;
        } else if (firstTry.error?.code === "23505") {
            const { data: existingByKey } = await supabase
                .from("practice_session_entries")
                .select("*")
                .eq("session_id", sid)
                .eq("client_key", clientKey)
                .maybeSingle();
            if (existingByKey) {
                inserted = existingByKey as PracticeSessionEntryDbRow;
            } else {
                const { data: maxRows, error: maxErr } = await supabase
                    .from("practice_session_entries")
                    .select("position")
                    .eq("session_id", sid)
                    .order("position", { ascending: false })
                    .limit(1);
                if (maxErr) throw maxErr;
                const nextPos = ((maxRows?.[0]?.position as number | undefined) ?? 0) + 1;
                const retry = await supabase
                    .from("practice_session_entries")
                    .insert(buildPayload(nextPos))
                    .select("*")
                    .single();
                if (retry.error || !retry.data) throw retry.error;
                inserted = retry.data as PracticeSessionEntryDbRow;
            }
        } else {
            throw firstTry.error;
        }

        await updateSession(sessionId, {
            currentPosition: inserted.position,
            lastActiveAt: now,
        });

        const mapped = mapDbEntry(inserted, storage);
        if (entryInput.hasInk) mapped.hasInk = true;
        return mapped;
    }

    async function updateEntry(entryId: string, patch: EntryUpdatePatch): Promise<void> {
        const eid = numericSessionId(entryId);
        if (eid == null) return;
        const updates: Database["public"]["Tables"]["practice_session_entries"]["Update"] = {};
        if (patch.status !== undefined) updates.status = patch.status;
        if (patch.dismissed !== undefined) updates.dismissed = patch.dismissed;
        if (patch.draftAnswer !== undefined) updates.draft_answer = patch.draftAnswer;
        if (patch.selectedChoice !== undefined) updates.selected_choice = patch.selectedChoice;
        if (patch.eliminatedChoices !== undefined) {
            updates.eliminated_choices = [...patch.eliminatedChoices];
        }
        if (patch.wrongAnswers !== undefined) updates.wrong_answers = [...patch.wrongAnswers];
        if (patch.wrongLabels !== undefined) updates.wrong_labels = [...patch.wrongLabels];
        if (patch.hintsUsed !== undefined) updates.hints_used = Math.max(0, patch.hintsUsed);
        if (patch.assisted !== undefined) updates.assisted = patch.assisted;
        if (patch.elapsedMs !== undefined) {
            updates.elapsed_ms = Math.max(0, Math.round(patch.elapsedMs));
        }
        if (patch.submissionId !== undefined) updates.submission_id = patch.submissionId;
        if (patch.completedAt !== undefined) updates.completed_at = patch.completedAt;

        if (Object.keys(updates).length === 0) return;
        updates.updated_at = new Date().toISOString();

        const { error } = await supabase.from("practice_session_entries").update(updates).eq("id", eid);
        if (error) throw error;
    }

    async function bulkDismissEntries(_sessionId: string, entryIds: readonly string[]): Promise<void> {
        const numericIds = entryIds.map((id) => numericSessionId(id)).filter((id): id is number => id != null);
        if (numericIds.length === 0) return;
        const now = new Date().toISOString();
        for (let i = 0; i < numericIds.length; i += WRITE_BATCH_SIZE) {
            const chunk = numericIds.slice(i, i + WRITE_BATCH_SIZE);
            const { error } = await supabase
                .from("practice_session_entries")
                .update({ dismissed: true, updated_at: now })
                .in("id", chunk);
            if (error) throw error;
        }
    }

    async function loadWorkspace(
        series: readonly SeriesOption[],
        bootstrap?: PracticeBootstrapPayload | null,
    ): Promise<PracticeStoreState> {
        let activeSessionId: string | null;
        let hasUserStateRow: boolean;
        let rawSessions: PracticeSessionDbRow[];

        if (bootstrap) {
            activeSessionId = bootstrap.activeSessionId != null ? String(bootstrap.activeSessionId) : null;
            hasUserStateRow = bootstrap.activeSessionId != null;
            rawSessions = bootstrap.sessions;
        } else {
            const [userStateRes, sessionsRes] = await Promise.all([
                supabase.from("practice_user_state").select("active_session_id").eq("user_id", userId).maybeSingle(),
                supabase
                    .from("practice_sessions")
                    .select("*")
                    .eq("user_id", userId)
                    .eq("status", "active")
                    .eq("is_root", false)
                    .order("last_active_at", { ascending: false }),
            ]);
            if (userStateRes.error) throw userStateRes.error;
            if (sessionsRes.error) throw sessionsRes.error;

            activeSessionId =
                userStateRes.data?.active_session_id != null ? String(userStateRes.data.active_session_id) : null;
            hasUserStateRow = userStateRes.data != null;
            rawSessions = (sessionsRes.data ?? []) as PracticeSessionDbRow[];
        }

        const dbRows = rawSessions.filter((row) => !isTestSessionSettings(row.settings));

        // Trigger-maintained entry_count / unfinished_count on practice_sessions
        // avoid scanning every row of practice_session_entries on startup.
        const countsMap = new Map<number, { entryCount: number; unfinishedCount: number }>(
            dbRows.map((row) => [
                row.id,
                {
                    entryCount: row.entry_count ?? 0,
                    unfinishedCount: row.unfinished_count ?? 0,
                },
            ]),
        );
        let models = dbRows.map((row) => mapDbSession(row, countsMap.get(row.id)));

        // Migrate legacy v1 browser storage once if present.
        const migratedSessionIds = new Set<string>();
        const migrationPlan = extractLegacyMigrationPlan(userId, series, storage);
        if (migrationPlan) {
            let migratedActiveId: string | null = null;
            for (const bucket of migrationPlan.sessions) {
                let targetModel = bucket.presetKey
                    ? findSessionForPreset(models, bucket.presetKey)
                    : findDuplicateSession(models, bucket.settings);
                if (!targetModel) {
                    const insertedRow = await insertOrReuseSession({
                        presetKey: bucket.presetKey,
                        isEphemeral: bucket.isEphemeral,
                        name: bucket.name,
                        settings: bucket.settings,
                    });
                    const already = models.find((m) => m.id === String(insertedRow.id));
                    if (already) {
                        targetModel = already;
                    } else {
                        targetModel = mapDbSession(insertedRow, {
                            entryCount: 0,
                            unfinishedCount: 0,
                        });
                        models.push(targetModel);
                        dbRows.push(insertedRow);
                    }
                }

                const existingCount = countsMap.get(Number(targetModel.id))?.entryCount ?? 0;
                if (existingCount === 0 && bucket.entries.length > 0) {
                    await insertEntriesBatch(Number(targetModel.id), bucket.entries);
                    migratedSessionIds.add(targetModel.id);
                    const targetPos = Math.max(
                        1,
                        Math.min(bucket.entries.length, bucket.currentPosition || bucket.entries.length),
                    );
                    await updateSession(targetModel.id, {
                        currentPosition: targetPos,
                        lastActiveAt: bucket.lastActiveAt,
                    });
                    targetModel.currentPosition = targetPos;
                    const unfinished = bucket.entries.filter((e) => e.status === "open" && !e.dismissed).length;
                    countsMap.set(Number(targetModel.id), {
                        entryCount: bucket.entries.length,
                        unfinishedCount: unfinished,
                    });
                    targetModel.entryCount = bucket.entries.length;
                    targetModel.unfinishedCount = unfinished;
                }

                if (bucket.legacyTrackId === migrationPlan.activeLegacyTrackId) {
                    migratedActiveId = targetModel.id;
                }
            }
            if (!activeSessionId && migratedActiveId) {
                activeSessionId = migratedActiveId;
            }
            markLegacyMigrationComplete(userId, storage);
        }

        // First-time setup: create default session if user has zero active practice sessions.
        if (models.length === 0) {
            const seed = defaultSessionSeed(series);
            const createdRow = await insertOrReuseSession({
                presetKey: seed.presetKey,
                isEphemeral: false,
                name: seed.name,
                settings: seed.settings,
            });
            const createdModel = mapDbSession(createdRow, { entryCount: 0, unfinishedCount: 0 });

            // Preserve any pending in-progress problem from legacy root session.
            const { data: rootRow } = await supabase
                .from("practice_sessions")
                .select("current_problem_id, current_elapsed_ms")
                .eq("user_id", userId)
                .eq("is_root", true)
                .maybeSingle();
            if (rootRow?.current_problem_id != null) {
                const problem = await resolveProblemDefault(rootRow.current_problem_id);
                if (problem) {
                    const entry = await appendEntry(createdModel.id, {
                        position: 1,
                        problemId: problem.id,
                        canonicalId: problem.canonical_id ?? problem.id,
                        sourceLabel: formatProblemSourceLabel(problem),
                        elapsedMs: rootRow.current_elapsed_ms ?? 0,
                    });
                    createdModel.entries = [entry];
                    createdModel.entriesLoaded = true;
                    createdModel.currentPosition = 1;
                    recomputeSessionCounts(createdModel);
                }
            }

            models = [createdModel];
            activeSessionId = createdModel.id;
        }

        // Resolve active session from pointer or most recently active session.
        const activeModel = (activeSessionId ? models.find((m) => m.id === activeSessionId) : null) ?? models[0]!;

        if (activeModel.id !== activeSessionId) {
            activeSessionId = activeModel.id;
            await setActiveSession(activeModel.id);
        } else if (!hasUserStateRow) {
            await setActiveSession(activeModel.id);
        }

        if (bootstrap && bootstrap.resolvedSessionId != null) {
            const resolvedId = String(bootstrap.resolvedSessionId);
            const resolvedModel = models.find((m) => m.id === resolvedId);
            if (resolvedModel && !resolvedModel.entriesLoaded && !migratedSessionIds.has(resolvedModel.id)) {
                const resolvedRow = dbRows.find((r) => r.id === bootstrap.resolvedSessionId);
                let entries = bootstrap.activeEntries.map((row) => mapDbEntry(row, storage));
                if (bootstrap.activeEntries.length === PAGE_SIZE && (resolvedRow?.entry_count ?? 0) > PAGE_SIZE) {
                    const rest = await loadSessionEntriesFrom(resolvedModel.id, PAGE_SIZE);
                    entries = [...entries, ...rest];
                }
                resolvedModel.entries = entries;
                resolvedModel.entriesLoaded = true;
                recomputeSessionCounts(resolvedModel);
                const beforePos = resolvedModel.currentPosition;
                const clamped = clampSessionPosition(resolvedModel);
                if (clamped !== beforePos) {
                    await updateSession(resolvedModel.id, { currentPosition: clamped });
                }
            }
        }

        if (!activeModel.entriesLoaded) {
            const entries = await loadSessionEntries(activeModel.id);
            activeModel.entries = entries;
            activeModel.entriesLoaded = true;
            recomputeSessionCounts(activeModel);
            const beforePos = activeModel.currentPosition;
            const clamped = clampSessionPosition(activeModel);
            if (clamped !== beforePos) {
                await updateSession(activeModel.id, { currentPosition: clamped });
            }
        }

        cacheActiveSessionName(userId, activeModel.name, storage);
        return {
            activeSessionId: activeModel.id,
            sessions: models,
        };
    }

    async function loadLegacySessionById(
        sessionId: number,
        series: readonly SeriesOption[],
    ): Promise<PracticeSessionModel | null> {
        const { data, error } = await supabase
            .from("practice_sessions")
            .select("*")
            .eq("id", sessionId)
            .eq("user_id", userId)
            .maybeSingle();
        if (error) throw error;
        const row = data as PracticeSessionDbRow | null;
        if (!row || row.is_root || isTestSessionSettings(row.settings)) return null;

        const now = new Date().toISOString();
        if (row.status === "ended") {
            await supabase
                .from("practice_sessions")
                .update({ status: "active", ended_at: null, last_active_at: now, updated_at: now })
                .eq("id", row.id);
            row.status = "active";
            row.ended_at = null;
            row.last_active_at = now;
        }

        const model = mapDbSession(row);
        let entries = await loadSessionEntries(model.id);

        if (entries.length === 0) {
            const { data: subRows } = await supabase
                .from("submissions")
                .select(
                    `id, problem_id, selected_choice, answer, is_correct, skipped, hints_used, elapsed_ms, created_at, problems!inner(*, ${TESTS_EMBED})`,
                )
                .eq("session_id", row.id)
                .in("source", ["practice", "review"])
                .order("id", { ascending: true });

            const snapshots = (subRows ?? []).map((sub) => {
                const prob = sub.problems as unknown as ProblemRow;
                return {
                    id: sub.id,
                    problemId: prob.id,
                    canonicalId: prob.canonical_id ?? prob.id,
                    sourceLabel: formatProblemSourceLabel(prob),
                    selectedChoice: sub.selected_choice,
                    answer: sub.answer,
                    isCorrect: sub.is_correct,
                    skipped: sub.skipped,
                    hintsUsed: sub.hints_used ?? 0,
                    elapsedMs: sub.elapsed_ms ?? 0,
                    createdAt: sub.created_at,
                };
            });

            let currentProblem: {
                problemId: number;
                canonicalId: number;
                sourceLabel: string;
                elapsedMs: number;
            } | null = null;
            if (row.current_problem_id != null) {
                const p = await resolveProblemDefault(row.current_problem_id);
                if (p) {
                    currentProblem = {
                        problemId: p.id,
                        canonicalId: p.canonical_id ?? p.id,
                        sourceLabel: formatProblemSourceLabel(p),
                        elapsedMs: row.current_elapsed_ms ?? 0,
                    };
                }
            }

            const backfilled = backfillEntriesFromLegacySubmissions(model.id, snapshots, currentProblem);
            if (backfilled.length > 0) {
                await insertEntriesBatch(
                    row.id,
                    backfilled.map((e) => ({
                        problemId: e.problemId,
                        canonicalId: e.canonicalId,
                        sourceLabel: e.sourceLabel,
                        status: e.status,
                        dismissed: e.dismissed,
                        draftAnswer: e.draftAnswer,
                        selectedChoice: e.selectedChoice,
                        eliminatedChoices: e.eliminatedChoices,
                        wrongAnswers: e.wrongAnswers,
                        wrongLabels: e.wrongLabels,
                        hintsUsed: e.hintsUsed,
                        assisted: e.assisted,
                        hasInk: e.hasInk,
                        elapsedMs: e.elapsedMs,
                        submissionId: e.submissionId,
                        clientKey: e.clientKey ?? generateClientKey("entry"),
                        createdAt: e.createdAt,
                        completedAt: e.completedAt,
                        updatedAt: e.updatedAt,
                    })),
                );
                entries = await loadSessionEntries(model.id);
                const pos = entries.length;
                await updateSession(model.id, { currentPosition: pos });
                model.currentPosition = pos;
            }
        }

        if (entries.length === 0 && !model.name) {
            const seed = defaultSessionSeed(series);
            model.name = seed.name;
        }

        model.entries = entries;
        model.entriesLoaded = true;
        recomputeSessionCounts(model);
        clampSessionPosition(model);
        return model;
    }

    return {
        kind: "supabase",
        loadWorkspace,
        loadSessionEntries,
        loadLegacySessionById,
        setActiveSession,
        createSession,
        updateSession,
        archiveSession,
        deleteSession,
        appendEntry,
        updateEntry,
        bulkDismissEntries,
    };
}

type PersistedLocalPayload = {
    version: 2;
    activeSessionId: string | null;
    sessions: PracticeSessionModel[];
};

export function createLocalPracticeSessionStore(options?: {
    storage?: StorageLike | null;
    scopeKey?: string;
}): PracticeSessionStore {
    const scopeKey = options?.scopeKey?.trim() || "guest";
    const storage = options?.storage !== undefined ? options.storage : defaultStorage();
    const storageKey = `${GUEST_STORE_STORAGE_PREFIX}${scopeKey}`;

    let state: PracticeStoreState = { activeSessionId: null, sessions: [] };
    let seq = 0;

    function nextId(prefix: string): string {
        seq += 1;
        return generateClientKey(`${prefix}-${seq}`);
    }

    function persist(): void {
        try {
            const payload: PersistedLocalPayload = {
                version: 2,
                activeSessionId: state.activeSessionId,
                sessions: state.sessions,
            };
            storage?.setItem(storageKey, JSON.stringify(payload));
            const active = state.sessions.find((s) => s.id === state.activeSessionId) ?? state.sessions[0];
            if (active) cacheActiveSessionName(scopeKey === "guest" ? null : scopeKey, active.name, storage);
        } catch {
            // Ignore localStorage quota/availability errors.
        }
    }

    function hydrateFromStorage(): PersistedLocalPayload | null {
        try {
            const raw = storage?.getItem(storageKey);
            if (!raw) return null;
            const parsed = JSON.parse(raw) as Partial<PersistedLocalPayload>;
            if (!parsed || parsed.version !== 2 || !Array.isArray(parsed.sessions)) return null;
            const sessions: PracticeSessionModel[] = [];
            for (const rawSession of parsed.sessions) {
                if (!rawSession || typeof rawSession !== "object") continue;
                const entries = Array.isArray(rawSession.entries)
                    ? rawSession.entries.map((rawEntry) => {
                          const entry = createSessionEntry({
                              ...rawEntry,
                              sessionId: String(rawSession.id),
                          });
                          entry.hasInk = detectLocalScratchInk(entry, storage);
                          return entry;
                      })
                    : [];
                sessions.push(
                    createPracticeSessionModel({
                        ...rawSession,
                        entries,
                        entriesLoaded: true,
                    }),
                );
            }
            return {
                version: 2,
                activeSessionId: typeof parsed.activeSessionId === "string" ? parsed.activeSessionId : null,
                sessions,
            };
        } catch {
            return null;
        }
    }

    return {
        kind: "local",
        async loadWorkspace(series: readonly SeriesOption[]): Promise<PracticeStoreState> {
            const existing = hydrateFromStorage();
            if (existing && existing.sessions.length > 0) {
                state = {
                    activeSessionId: existing.activeSessionId,
                    sessions: existing.sessions,
                };
            } else {
                const migrationPlan = extractLegacyMigrationPlan(
                    scopeKey === "guest" ? null : scopeKey,
                    series,
                    storage,
                );
                const sessions: PracticeSessionModel[] = [];
                let migratedActiveId: string | null = null;
                if (migrationPlan) {
                    for (const bucket of migrationPlan.sessions) {
                        const sid = nextId("session");
                        const entries = bucket.entries.map((e, idx) =>
                            createSessionEntry({
                                id: nextId("entry"),
                                sessionId: sid,
                                position: idx + 1,
                                problemId: e.problemId,
                                canonicalId: e.canonicalId,
                                sourceLabel: e.sourceLabel,
                                status: e.status,
                                dismissed: e.dismissed,
                                draftAnswer: e.draftAnswer,
                                selectedChoice: e.selectedChoice,
                                eliminatedChoices: e.eliminatedChoices,
                                wrongAnswers: e.wrongAnswers,
                                wrongLabels: e.wrongLabels,
                                hintsUsed: e.hintsUsed,
                                assisted: e.assisted,
                                hasInk:
                                    e.hasInk ||
                                    detectLocalScratchInk({ id: e.clientKey, clientKey: e.clientKey }, storage),
                                elapsedMs: e.elapsedMs,
                                submissionId: e.submissionId,
                                clientKey: e.clientKey,
                                createdAt: e.createdAt,
                                completedAt: e.completedAt,
                                updatedAt: e.updatedAt,
                            }),
                        );
                        const model = createPracticeSessionModel({
                            id: sid,
                            presetKey: bucket.presetKey,
                            isEphemeral: bucket.isEphemeral,
                            name: bucket.name,
                            settings: bucket.settings,
                            currentPosition: bucket.currentPosition,
                            entries,
                            entriesLoaded: true,
                            createdAt: bucket.createdAt,
                            updatedAt: bucket.updatedAt,
                            lastActiveAt: bucket.lastActiveAt,
                        });
                        sessions.push(model);
                        if (bucket.legacyTrackId === migrationPlan.activeLegacyTrackId) {
                            migratedActiveId = sid;
                        }
                    }
                    markLegacyMigrationComplete(scopeKey === "guest" ? null : scopeKey, storage);
                }

                if (sessions.length === 0) {
                    const seed = defaultSessionSeed(series);
                    const model = createPracticeSessionModel({
                        id: nextId("session"),
                        presetKey: seed.presetKey,
                        name: seed.name,
                        settings: seed.settings,
                    });
                    sessions.push(model);
                }

                state = {
                    activeSessionId: migratedActiveId ?? sessions[0]!.id,
                    sessions,
                };
                persist();
            }

            const active =
                (state.activeSessionId
                    ? state.sessions.find((s) => s.id === state.activeSessionId && s.status === "active")
                    : null) ??
                state.sessions.find((s) => s.status === "active") ??
                null;

            if (!active) {
                const seed = defaultSessionSeed(series);
                const model = createPracticeSessionModel({
                    id: nextId("session"),
                    presetKey: seed.presetKey,
                    name: seed.name,
                    settings: seed.settings,
                });
                state.sessions.push(model);
                state.activeSessionId = model.id;
                persist();
            } else if (state.activeSessionId !== active.id) {
                state.activeSessionId = active.id;
                persist();
            }

            return {
                activeSessionId: state.activeSessionId,
                sessions: state.sessions.filter((s) => s.status === "active"),
            };
        },
        async loadSessionEntries(sessionId: string): Promise<SessionEntry[]> {
            const session = state.sessions.find((s) => s.id === sessionId);
            return session ? [...session.entries] : [];
        },
        async setActiveSession(sessionId: string): Promise<void> {
            state.activeSessionId = sessionId;
            const session = state.sessions.find((s) => s.id === sessionId);
            if (session) {
                const now = new Date().toISOString();
                session.lastActiveAt = now;
                session.updatedAt = now;
            }
            persist();
        },
        async createSession(input: CreateSessionInput): Promise<PracticeSessionModel> {
            if (input.presetKey) {
                const existing = findSessionForPreset(state.sessions, input.presetKey);
                if (existing) return existing;
            }
            if (input.goalId != null) {
                const existing = state.sessions.find((s) => s.status === "active" && s.goalId === input.goalId);
                if (existing) return existing;
            }
            const model = createPracticeSessionModel({
                id: nextId("session"),
                presetKey: input.presetKey ?? null,
                goalId: input.goalId ?? null,
                isEphemeral: Boolean(input.isEphemeral),
                name: input.name,
                settings: input.settings,
            });
            state.sessions.unshift(model);
            persist();
            return model;
        },
        async updateSession(sessionId: string, patch: UpdateSessionInput): Promise<void> {
            const session = state.sessions.find((s) => s.id === sessionId);
            if (!session) return;
            if (patch.name !== undefined) session.name = patch.name;
            if (patch.settings !== undefined) {
                session.settings = clonePracticeSettings(normalizePracticeHistory(patch.settings));
            }
            if (patch.isEphemeral !== undefined) session.isEphemeral = patch.isEphemeral;
            if (patch.currentPosition !== undefined) {
                session.currentPosition = Math.max(0, Math.round(patch.currentPosition));
            }
            if (patch.lastActiveAt !== undefined) session.lastActiveAt = patch.lastActiveAt;
            session.updatedAt = new Date().toISOString();
            persist();
        },
        async archiveSession(sessionId: string): Promise<void> {
            const session = state.sessions.find((s) => s.id === sessionId);
            if (!session) return;
            session.status = "ended";
            session.updatedAt = new Date().toISOString();
            state.sessions = state.sessions.filter((s) => s.status === "active");
            if (state.activeSessionId === sessionId) {
                state.activeSessionId = state.sessions[0]?.id ?? null;
            }
            persist();
        },
        async deleteSession(sessionId: string): Promise<void> {
            state.sessions = state.sessions.filter((s) => s.id !== sessionId);
            if (state.activeSessionId === sessionId) {
                state.activeSessionId = state.sessions[0]?.id ?? null;
            }
            persist();
        },
        async appendEntry(sessionId: string, input: AppendEntryInput): Promise<SessionEntry> {
            const session = state.sessions.find((s) => s.id === sessionId);
            if (!session) throw new Error(`Session not found: ${sessionId}`);
            const entry = createSessionEntry({
                id: nextId("entry"),
                sessionId,
                position: input.position,
                problemId: input.problemId,
                canonicalId: input.canonicalId,
                sourceLabel: input.sourceLabel,
                status: input.status,
                dismissed: input.dismissed,
                draftAnswer: input.draftAnswer,
                selectedChoice: input.selectedChoice,
                eliminatedChoices: input.eliminatedChoices,
                wrongAnswers: input.wrongAnswers,
                wrongLabels: input.wrongLabels,
                hintsUsed: input.hintsUsed,
                assisted: input.assisted,
                hasInk: input.hasInk,
                elapsedMs: input.elapsedMs,
                submissionId: input.submissionId,
                clientKey: input.clientKey,
                createdAt: input.createdAt,
                completedAt: input.completedAt,
            });
            const idx = session.entries.findIndex((e) => e.id === entry.id);
            if (idx >= 0) session.entries[idx] = entry;
            else session.entries.push(entry);
            session.entries.sort((a, b) => a.position - b.position);
            session.entriesLoaded = true;
            session.currentPosition = entry.position;
            session.updatedAt = entry.updatedAt;
            session.lastActiveAt = entry.updatedAt;
            recomputeSessionCounts(session);
            persist();
            return entry;
        },
        async updateEntry(entryId: string, patch: EntryUpdatePatch): Promise<void> {
            for (const session of state.sessions) {
                const entry = session.entries.find((e) => e.id === entryId);
                if (!entry) continue;
                Object.assign(entry, patch);
                entry.updatedAt = new Date().toISOString();
                recomputeSessionCounts(session);
                persist();
                return;
            }
        },
        async bulkDismissEntries(sessionId: string, entryIds: readonly string[]): Promise<void> {
            const session = state.sessions.find((s) => s.id === sessionId);
            if (!session) return;
            const idSet = new Set(entryIds);
            const now = new Date().toISOString();
            for (const entry of session.entries) {
                if (idSet.has(entry.id) && entry.status === "open") {
                    entry.dismissed = true;
                    entry.updatedAt = now;
                }
            }
            recomputeSessionCounts(session);
            persist();
        },
    };
}

/**
 * Practice v2 session store backed by OfflineRepository (IndexedDB + v2 outbox).
 * Provides exact parity with `createSupabasePracticeSessionStore` when offline.
 */
export function createOfflinePracticeSessionStore(input: {
    repository: OfflineRepository;
    userId: string;
    storage?: StorageLike | null;
}): PracticeSessionStore {
    const { repository, userId } = input;
    const storage = input.storage !== undefined ? input.storage : defaultStorage();

    function parseNumericId(sessionId: string): number | null {
        const n = Number(sessionId);
        return Number.isSafeInteger(n) ? n : null;
    }

    async function loadSessionEntries(sessionId: string): Promise<SessionEntry[]> {
        const sid = parseNumericId(sessionId);
        if (sid == null) return [];
        const records = await repository.getSessionEntries(userId, sid);
        return records.map((rec) => {
            const mapped = mapDbEntry(rec.row, storage);
            mapped.id = rec.entryId;
            mapped.sessionId = String(rec.sessionId);
            return mapped;
        });
    }

    return {
        kind: "local",
        async loadWorkspace(series: readonly SeriesOption[]): Promise<PracticeStoreState> {
            const ws = await repository.getWorkspace(userId);
            const entriesBySession = new Map<number, SessionEntry[]>();
            for (const rec of ws.entries) {
                const mapped = mapDbEntry(rec.row, storage);
                mapped.id = rec.entryId;
                mapped.sessionId = String(rec.sessionId);
                const list = entriesBySession.get(rec.sessionId);
                if (list) list.push(mapped);
                else entriesBySession.set(rec.sessionId, [mapped]);
            }

            let models: PracticeSessionModel[] = ws.sessions
                .filter((rec) => !isTestSessionSettings(rec.row.settings))
                .map((rec) => {
                const entries = (entriesBySession.get(rec.sessionId) ?? []).sort((a, b) => a.position - b.position);
                const model = mapDbSession(rec.row, {
                    entryCount: entries.length,
                    unfinishedCount: entries.filter((e) => e.status === "open" && !e.dismissed).length,
                });
                model.entries = entries;
                model.entriesLoaded = true;
                clampSessionPosition(model);
                return model;
            });

            if (models.length === 0) {
                const seed = defaultSessionSeed(series);
                const created = await repository.createPracticeSession(userId, {
                    presetKey: seed.presetKey,
                    isEphemeral: false,
                    name: seed.name,
                    settings: seed.settings,
                });
                const model = mapDbSession(created.row, { entryCount: 0, unfinishedCount: 0 });
                model.entries = [];
                model.entriesLoaded = true;
                models = [model];
            }

            let activeId = ws.activeSessionId != null ? String(ws.activeSessionId) : null;
            if (!activeId || !models.some((m) => m.id === activeId)) {
                activeId = models[0]!.id;
                const activeNum = parseNumericId(activeId);
                if (activeNum != null) {
                    await repository.setActiveSession(userId, activeNum);
                }
            }

            const activeModel = models.find((m) => m.id === activeId) ?? models[0]!;
            cacheActiveSessionName(userId, activeModel.name, storage);
            return {
                activeSessionId: activeModel.id,
                sessions: models,
            };
        },
        loadSessionEntries,
        async setActiveSession(sessionId: string): Promise<void> {
            const sid = parseNumericId(sessionId);
            if (sid == null) return;
            await repository.setActiveSession(userId, sid);
        },
        async createSession(spec: CreateSessionInput): Promise<PracticeSessionModel> {
            const rec = await repository.createPracticeSession(userId, {
                presetKey: spec.presetKey ?? null,
                goalId: spec.goalId ?? null,
                isEphemeral: Boolean(spec.isEphemeral),
                name: spec.name,
                settings: clonePracticeSettings(normalizePracticeHistory(spec.settings)),
            });
            const model = mapDbSession(rec.row);
            const entries = await loadSessionEntries(model.id);
            model.entries = entries;
            model.entriesLoaded = true;
            recomputeSessionCounts(model);
            clampSessionPosition(model);
            return model;
        },
        async updateSession(sessionId: string, patch: UpdateSessionInput): Promise<void> {
            const sid = parseNumericId(sessionId);
            if (sid == null) return;
            await repository.updatePracticeSession(userId, sid, {
                name: patch.name,
                settings: patch.settings ? clonePracticeSettings(normalizePracticeHistory(patch.settings)) : undefined,
                isEphemeral: patch.isEphemeral,
                currentPosition: patch.currentPosition,
                lastActiveAt: patch.lastActiveAt,
            });
        },
        async archiveSession(sessionId: string): Promise<void> {
            const sid = parseNumericId(sessionId);
            if (sid == null) return;
            await repository.updatePracticeSession(userId, sid, {
                status: "ended",
                endedAt: new Date().toISOString(),
            });
        },
        async deleteSession(sessionId: string): Promise<void> {
            const sid = parseNumericId(sessionId);
            if (sid == null) return;
            await repository.deletePracticeSession(userId, sid);
        },
        async appendEntry(sessionId: string, entryInput: AppendEntryInput): Promise<SessionEntry> {
            const sid = parseNumericId(sessionId);
            if (sid == null) throw new Error(`Invalid offline session id: ${sessionId}`);
            const now = entryInput.createdAt ?? new Date().toISOString();
            const clientKey = entryInput.clientKey ?? generateClientKey("entry");
            const rec = await repository.appendSessionEntry(userId, sid, {
                position: entryInput.position,
                problemId: entryInput.problemId,
                canonicalId: entryInput.canonicalId,
                sourceLabel: entryInput.sourceLabel,
                status: entryInput.status ?? "open",
                dismissed: Boolean(entryInput.dismissed),
                draftAnswer: entryInput.draftAnswer ?? "",
                selectedChoice: entryInput.selectedChoice ?? null,
                eliminatedChoices: entryInput.eliminatedChoices ?? [],
                wrongAnswers: entryInput.wrongAnswers ?? [],
                wrongLabels: entryInput.wrongLabels ?? [],
                hintsUsed: entryInput.hintsUsed ?? 0,
                assisted: Boolean(entryInput.assisted),
                elapsedMs: entryInput.elapsedMs ?? 0,
                submissionId: entryInput.submissionId ?? null,
                clientKey,
                createdAt: now,
                completedAt: entryInput.completedAt ?? null,
            });
            const mapped = mapDbEntry(rec.row, storage);
            mapped.id = rec.entryId;
            mapped.sessionId = String(rec.sessionId);
            if (entryInput.hasInk) mapped.hasInk = true;
            return mapped;
        },
        async updateEntry(entryId: string, patch: EntryUpdatePatch): Promise<void> {
            await repository.updateSessionEntry(userId, entryId, {
                status: patch.status,
                dismissed: patch.dismissed,
                draftAnswer: patch.draftAnswer,
                selectedChoice: patch.selectedChoice,
                eliminatedChoices: patch.eliminatedChoices,
                wrongAnswers: patch.wrongAnswers,
                wrongLabels: patch.wrongLabels,
                hintsUsed: patch.hintsUsed,
                assisted: patch.assisted,
                elapsedMs: patch.elapsedMs,
                submissionId: patch.submissionId,
                submissionClientKey: patch.submissionClientKey,
                completedAt: patch.completedAt,
            });
        },
        async bulkDismissEntries(sessionId: string, entryIds: readonly string[]): Promise<void> {
            const sid = parseNumericId(sessionId);
            if (sid == null) return;
            await repository.bulkDismissEntries(userId, sid, entryIds);
        },
    };
}
