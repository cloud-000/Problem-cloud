import type { ProblemRow } from "#lib/library.js";
import { randomUUID } from "#lib/uuid.js";
import { defaultPracticeSettings, normalizePracticeHistory, type PracticeSettings } from "#lib/trainer.js";
import { buildPresetSettings, selectionKey, type BuiltInPresetId, type SeriesOption } from "#lib/practice/presets.js";

export type SessionEntryStatus = "open" | "solved" | "incorrect" | "revealed";

export type SessionEntry = {
    id: string;
    sessionId: string;
    position: number;
    problemId: number;
    canonicalId: number;
    sourceLabel: string;
    status: SessionEntryStatus;
    dismissed: boolean;
    draftAnswer: string;
    selectedChoice: number | null;
    eliminatedChoices: number[];
    wrongAnswers: string[];
    wrongLabels: string[];
    hintsUsed: number;
    assisted: boolean;
    hasInk: boolean;
    elapsedMs: number;
    submissionId: number | null;
    clientKey: string | null;
    createdAt: string;
    completedAt: string | null;
    updatedAt: string;
};

export type PracticeSessionModel = {
    id: string;
    presetKey: BuiltInPresetId | null;
    goalId: number | null;
    isEphemeral: boolean;
    name: string;
    settings: PracticeSettings;
    status: "active" | "ended";
    currentPosition: number;
    entries: SessionEntry[];
    entriesLoaded: boolean;
    entryCount: number;
    unfinishedCount: number;
    createdAt: string;
    updatedAt: string;
    lastActiveAt: string;
};

export type PracticeStoreState = {
    activeSessionId: string | null;
    sessions: PracticeSessionModel[];
};

export type SessionDraftPatch = Partial<
    Pick<
        SessionEntry,
        | "draftAnswer"
        | "selectedChoice"
        | "eliminatedChoices"
        | "wrongAnswers"
        | "wrongLabels"
        | "hintsUsed"
        | "assisted"
        | "hasInk"
        | "elapsedMs"
    >
>;

export function clonePracticeSettings(settings: PracticeSettings): PracticeSettings {
    // Plain-JSON clone safely unwraps Svelte 5 `$state` Proxies, which throw
    // DataCloneError under `structuredClone`.
    return JSON.parse(JSON.stringify(settings)) as PracticeSettings;
}

export function generateClientKey(prefix = "entry"): string {
    try {
        return `${prefix}-${randomUUID()}`;
    } catch {
        return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }
}

export function formatProblemSourceLabel(problem: Pick<ProblemRow, "tests" | "n">): string {
    return problem.tests?.name ? `${problem.tests.name} #${problem.n + 1}` : `Problem #${problem.n + 1}`;
}

export function whiteboardKeyForEntry(entry: Pick<SessionEntry, "id" | "clientKey">): string {
    return `whiteboard:attempt:${entry.clientKey ?? entry.id}`;
}

export function numericSessionId(sessionId: string | null | undefined): number | null {
    if (!sessionId || !/^[1-9]\d*$/.test(sessionId)) return null;
    const parsed = Number(sessionId);
    return Number.isSafeInteger(parsed) ? parsed : null;
}

export function createSessionEntry(input: {
    id?: string;
    sessionId: string;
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
    updatedAt?: string;
}): SessionEntry {
    const now = input.createdAt ?? new Date().toISOString();
    const clientKey = input.clientKey ?? generateClientKey("entry");
    return {
        id: input.id ?? clientKey,
        sessionId: input.sessionId,
        position: Math.max(1, Math.round(input.position)),
        problemId: input.problemId,
        canonicalId: input.canonicalId,
        sourceLabel: input.sourceLabel,
        status: input.status ?? "open",
        dismissed: Boolean(input.dismissed),
        draftAnswer: input.draftAnswer ?? "",
        selectedChoice: input.selectedChoice ?? null,
        eliminatedChoices: [...(input.eliminatedChoices ?? [])],
        wrongAnswers: [...(input.wrongAnswers ?? [])],
        wrongLabels: [...(input.wrongLabels ?? [])],
        hintsUsed: Math.max(0, Math.round(input.hintsUsed ?? 0)),
        assisted: Boolean(input.assisted),
        hasInk: Boolean(input.hasInk),
        elapsedMs: Math.max(0, Math.round(input.elapsedMs ?? 0)),
        submissionId: input.submissionId ?? null,
        clientKey,
        createdAt: now,
        completedAt: input.completedAt ?? null,
        updatedAt: input.updatedAt ?? now,
    };
}

export function getActiveSession(state: PracticeStoreState): PracticeSessionModel | null {
    if (!state.activeSessionId) return state.sessions[0] ?? null;
    return state.sessions.find((s) => s.id === state.activeSessionId) ?? state.sessions[0] ?? null;
}

export function getSessionById(
    state: PracticeStoreState,
    sessionId: string | null | undefined,
): PracticeSessionModel | null {
    if (!sessionId) return null;
    return state.sessions.find((s) => s.id === sessionId) ?? null;
}

export function findSessionForPreset(
    sessions: readonly PracticeSessionModel[],
    presetKey: BuiltInPresetId,
): PracticeSessionModel | null {
    return sessions.find((s) => s.status === "active" && s.presetKey === presetKey) ?? null;
}

export function findSessionForGoal(
    sessions: readonly PracticeSessionModel[],
    goalId: number,
): PracticeSessionModel | null {
    return sessions.find((s) => s.status === "active" && s.goalId === goalId) ?? null;
}

export function findDuplicateSession(
    sessions: readonly PracticeSessionModel[],
    settings: PracticeSettings,
    excludeSessionId: string | null = null,
): PracticeSessionModel | null {
    const target = selectionKey(settings);
    for (const session of sessions) {
        if (session.status !== "active" || session.id === excludeSessionId) continue;
        if (selectionKey(session.settings) === target) {
            return session;
        }
    }
    return null;
}

export function isPresetCustomized(
    session: Pick<PracticeSessionModel, "presetKey" | "settings">,
    series: readonly SeriesOption[],
    year?: number,
): boolean {
    if (!session.presetKey) return false;
    const base = buildPresetSettings(session.presetKey, series, { year });
    if (!base) return false;
    return selectionKey(session.settings) !== selectionKey(base);
}

export function sessionUsesDefaultAimeMix(
    session: Pick<PracticeSessionModel, "presetKey" | "settings">,
    series: readonly SeriesOption[],
    year?: number,
): boolean {
    return session.presetKey === "aime_10_plus" && !isPresetCustomized(session, series, year);
}

/** Return the built-in preset key when the session still uses that preset's uncustomized filters. */
export function activeUncustomizedPreset(
    session: Pick<PracticeSessionModel, "presetKey" | "settings">,
    series: readonly SeriesOption[],
    year?: number,
): BuiltInPresetId | null {
    if (!session.presetKey) return null;
    return isPresetCustomized(session, series, year) ? null : session.presetKey;
}

export function recomputeSessionCounts(session: PracticeSessionModel): void {
    if (!session.entriesLoaded) return;
    session.entryCount = session.entries.length;
    session.unfinishedCount = session.entries.filter((e) => e.status === "open" && !e.dismissed).length;
}

export function clampSessionPosition(session: PracticeSessionModel): number {
    if (!session.entriesLoaded) return session.currentPosition;
    if (session.entries.length === 0) {
        session.currentPosition = 0;
        return 0;
    }
    if (session.entries.some((e) => e.position === session.currentPosition)) {
        return session.currentPosition;
    }
    // Recover cleanly if the stored position does not exist in entries.
    const latest = session.entries[session.entries.length - 1]!;
    session.currentPosition = latest.position;
    return latest.position;
}

export function getCurrentEntryIndex(session: PracticeSessionModel): number {
    if (session.entries.length === 0) return -1;
    const idx = session.entries.findIndex((e) => e.position === session.currentPosition);
    return idx >= 0 ? idx : session.entries.length - 1;
}

export function getCurrentEntry(session: PracticeSessionModel): SessionEntry | null {
    const idx = getCurrentEntryIndex(session);
    return idx >= 0 ? (session.entries[idx] ?? null) : null;
}

export function getLatestEntry(session: PracticeSessionModel): SessionEntry | null {
    return session.entries.length > 0 ? (session.entries[session.entries.length - 1] ?? null) : null;
}

export function isAtLatest(session: PracticeSessionModel): boolean {
    if (session.entries.length === 0) return true;
    const idx = getCurrentEntryIndex(session);
    return idx === session.entries.length - 1;
}

export function canGoBack(session: PracticeSessionModel): boolean {
    return getCurrentEntryIndex(session) > 0;
}

export function canGoForward(session: PracticeSessionModel): boolean {
    const idx = getCurrentEntryIndex(session);
    return idx >= 0 && idx < session.entries.length - 1;
}

export function getUnfinishedEntries(session: PracticeSessionModel): SessionEntry[] {
    return session.entries.filter((e) => e.status === "open" && !e.dismissed);
}

export function getEntryDisplayPosition(
    session: PracticeSessionModel,
    entry: Pick<SessionEntry, "id" | "position">,
): { index: number; total: number } {
    const idx = session.entries.findIndex((item) => item.id === entry.id || item.position === entry.position);
    return {
        index: idx >= 0 ? idx + 1 : 1,
        total: Math.max(1, session.entries.length),
    };
}

export function findEntryByPosition(session: PracticeSessionModel, position: number): SessionEntry | null {
    return session.entries.find((e) => e.position === position) ?? null;
}

export function findOpenEntryForCanonical(session: PracticeSessionModel, canonicalId: number): SessionEntry | null {
    return session.entries.find((e) => e.canonicalId === canonicalId && e.status === "open") ?? null;
}

export function nextAppendPosition(session: PracticeSessionModel): number {
    const last = session.entries[session.entries.length - 1];
    return (last?.position ?? 0) + 1;
}

export function appendSessionEntry(session: PracticeSessionModel, entry: SessionEntry): SessionEntry {
    const existingIdx = session.entries.findIndex((item) => item.position === entry.position || item.id === entry.id);
    if (existingIdx >= 0) {
        session.entries[existingIdx] = entry;
    } else {
        session.entries.push(entry);
        session.entries.sort((a, b) => a.position - b.position);
    }
    session.entriesLoaded = true;
    session.currentPosition = entry.position;
    session.updatedAt = entry.updatedAt;
    session.lastActiveAt = entry.updatedAt;
    recomputeSessionCounts(session);
    return entry;
}

export function stepBackPosition(session: PracticeSessionModel): SessionEntry | null {
    const idx = getCurrentEntryIndex(session);
    if (idx <= 0) return null;
    const prev = session.entries[idx - 1]!;
    session.currentPosition = prev.position;
    return prev;
}

export function stepForwardPosition(session: PracticeSessionModel): SessionEntry | null {
    const idx = getCurrentEntryIndex(session);
    if (idx < 0 || idx >= session.entries.length - 1) return null;
    const next = session.entries[idx + 1]!;
    session.currentPosition = next.position;
    return next;
}

export function jumpToPosition(session: PracticeSessionModel, position: number): SessionEntry | null {
    const target = session.entries.find((e) => e.position === position) ?? null;
    if (!target) return null;
    session.currentPosition = target.position;
    return target;
}

export function jumpToLatestPosition(session: PracticeSessionModel): SessionEntry | null {
    const latest = getLatestEntry(session);
    if (!latest) return null;
    session.currentPosition = latest.position;
    return latest;
}

/**
 * Update an open entry's draft/attempt state without altering `dismissed` or
 * session ordering.
 */
export function applyDraftPatch(entry: SessionEntry, patch: SessionDraftPatch, now = new Date().toISOString()): void {
    if (entry.status !== "open") return;
    if (patch.draftAnswer !== undefined) entry.draftAnswer = patch.draftAnswer;
    if (patch.selectedChoice !== undefined) entry.selectedChoice = patch.selectedChoice;
    if (patch.eliminatedChoices !== undefined) {
        entry.eliminatedChoices = [...patch.eliminatedChoices];
    }
    if (patch.wrongAnswers !== undefined) entry.wrongAnswers = [...patch.wrongAnswers];
    if (patch.wrongLabels !== undefined) entry.wrongLabels = [...patch.wrongLabels];
    if (patch.hintsUsed !== undefined) entry.hintsUsed = Math.max(0, patch.hintsUsed);
    if (patch.assisted !== undefined) entry.assisted = patch.assisted;
    if (patch.hasInk !== undefined) entry.hasInk = patch.hasInk;
    if (patch.elapsedMs !== undefined) entry.elapsedMs = Math.max(0, patch.elapsedMs);
    entry.updatedAt = now;
}

/**
 * Mark an unfinished entry as kept/restored in Unfinished (clearing dismissal)
 * and step forward to `entries[idx + 1]` if one exists. When at the latest
 * entry, `nextEntry` is null so the caller draws and appends `N + 1`.
 */
export function skipOpenEntry(
    session: PracticeSessionModel,
    entryId: string,
    now = new Date().toISOString(),
): { entry: SessionEntry | null; nextEntry: SessionEntry | null } {
    const idx = session.entries.findIndex((e) => e.id === entryId);
    if (idx < 0) return { entry: null, nextEntry: null };
    const entry = session.entries[idx]!;
    if (entry.status !== "open") return { entry: null, nextEntry: null };

    entry.dismissed = false;
    entry.updatedAt = now;
    const nextEntry = session.entries[idx + 1] ?? null;
    if (nextEntry) {
        session.currentPosition = nextEntry.position;
    }
    session.updatedAt = now;
    session.lastActiveAt = now;
    recomputeSessionCounts(session);
    return { entry, nextEntry };
}

export function dismissOpenEntry(
    session: PracticeSessionModel,
    entryId: string,
    now = new Date().toISOString(),
): boolean {
    const entry = session.entries.find((e) => e.id === entryId);
    if (!entry || entry.status !== "open" || entry.dismissed) return false;
    entry.dismissed = true;
    entry.updatedAt = now;
    recomputeSessionCounts(session);
    return true;
}

export function clearUnfinishedInSession(session: PracticeSessionModel, now = new Date().toISOString()): string[] {
    const clearedIds: string[] = [];
    for (const entry of session.entries) {
        if (entry.status === "open" && !entry.dismissed) {
            entry.dismissed = true;
            entry.updatedAt = now;
            clearedIds.push(entry.id);
        }
    }
    if (clearedIds.length > 0) {
        recomputeSessionCounts(session);
    }
    return clearedIds;
}

export function finalizeSessionEntry(
    session: PracticeSessionModel,
    entryId: string,
    outcome: {
        status: Exclude<SessionEntryStatus, "open">;
        elapsedMs: number;
        hintsUsed: number;
        submissionId?: number | null;
        now?: string;
    },
): SessionEntry | null {
    const entry = session.entries.find((e) => e.id === entryId);
    if (!entry) return null;
    const now = outcome.now ?? new Date().toISOString();
    entry.status = outcome.status;
    entry.dismissed = false;
    entry.elapsedMs = Math.max(entry.elapsedMs, Math.round(outcome.elapsedMs));
    entry.hintsUsed = Math.max(entry.hintsUsed, outcome.hintsUsed);
    if (entry.hintsUsed > 0) entry.assisted = true;
    if (outcome.submissionId !== undefined) entry.submissionId = outcome.submissionId;
    entry.completedAt = now;
    entry.updatedAt = now;
    session.updatedAt = now;
    session.lastActiveAt = now;
    recomputeSessionCounts(session);
    return entry;
}

/**
 * Update a session's selection settings (and optionally name/ephemeral flag)
 * without altering any existing entries or the saved position.
 */
export function updateSessionFilters(
    session: PracticeSessionModel,
    settings: PracticeSettings,
    options?: {
        name?: string;
        isEphemeral?: boolean;
        now?: string;
    },
): void {
    const now = options?.now ?? new Date().toISOString();
    session.settings = clonePracticeSettings(normalizePracticeHistory(settings));
    if (options?.name !== undefined && options.name.trim()) {
        session.name = options.name.trim();
    }
    if (options?.isEphemeral !== undefined) {
        session.isEphemeral = options.isEphemeral;
    }
    session.updatedAt = now;
}

export function hasOpenDraftWork(entry: SessionEntry): boolean {
    return Boolean(
        entry.draftAnswer.trim() ||
        entry.selectedChoice != null ||
        entry.wrongAnswers.length > 0 ||
        entry.hintsUsed > 0 ||
        entry.assisted ||
        entry.hasInk,
    );
}

export type EntryStatusCategory = "solved" | "incorrect" | "revealed" | "in_progress" | "unanswered";

export type SessionEntrySummary = {
    total: number;
    solved: number;
    incorrect: number;
    revealed: number;
    inProgress: number;
    unanswered: number;
};

/** Classify an entry into one of the five visual status categories for display. */
export function entryStatusCategory(entry: SessionEntry): EntryStatusCategory {
    if (entry.status === "solved") return "solved";
    if (entry.status === "incorrect") return "incorrect";
    if (entry.status === "revealed") return "revealed";
    return hasOpenDraftWork(entry) ? "in_progress" : "unanswered";
}

/** Count session entries across the five visual status categories. */
export function summarizeSessionEntries(entries: readonly SessionEntry[]): SessionEntrySummary {
    const summary: SessionEntrySummary = {
        total: entries.length,
        solved: 0,
        incorrect: 0,
        revealed: 0,
        inProgress: 0,
        unanswered: 0,
    };
    for (const entry of entries) {
        const category = entryStatusCategory(entry);
        if (category === "solved") summary.solved++;
        else if (category === "incorrect") summary.incorrect++;
        else if (category === "revealed") summary.revealed++;
        else if (category === "in_progress") summary.inProgress++;
        else summary.unanswered++;
    }
    return summary;
}

export function entryStatusLabel(entry: SessionEntry): string {
    if (entry.status === "revealed") return "Solution viewed";
    if (entry.status === "incorrect") return "Incorrect";
    if (entry.status === "solved") {
        if (entry.hintsUsed > 0 || entry.assisted) return "Solved with help";
        if (entry.wrongAnswers.length > 0) return "Solved on retry";
        return "Solved first try";
    }
    if (hasOpenDraftWork(entry)) return "In progress";
    return "Unanswered";
}

export function entryDetailSubtitle(entry: SessionEntry): string | null {
    const parts: string[] = [];
    if (entry.status === "open") {
        if (entry.draftAnswer.trim() || entry.selectedChoice != null) {
            parts.push("Draft saved");
        }
        if (entry.wrongAnswers.length > 0) {
            parts.push(
                entry.wrongAnswers.length === 1
                    ? "1 incorrect answer"
                    : `${entry.wrongAnswers.length} incorrect answers`,
            );
        }
        if (entry.hintsUsed > 0) {
            parts.push(entry.hintsUsed === 1 ? "Used a hint" : `${entry.hintsUsed} hints`);
        }
        if (entry.hasInk) {
            parts.push("Scratchpad");
        }
        if (entry.dismissed) {
            parts.push("Dismissed");
        }
    }
    return parts.length > 0 ? parts.join(" · ") : null;
}

export function createPracticeSessionModel(input: {
    id: string;
    presetKey?: BuiltInPresetId | null;
    goalId?: number | null;
    isEphemeral?: boolean;
    name: string;
    settings: PracticeSettings;
    status?: "active" | "ended";
    currentPosition?: number;
    entries?: SessionEntry[];
    entriesLoaded?: boolean;
    entryCount?: number;
    unfinishedCount?: number;
    createdAt?: string;
    updatedAt?: string;
    lastActiveAt?: string;
}): PracticeSessionModel {
    const now = input.createdAt ?? new Date().toISOString();
    const entries = [...(input.entries ?? [])].sort((a, b) => a.position - b.position);
    const entriesLoaded = input.entriesLoaded ?? true;
    const model: PracticeSessionModel = {
        id: input.id,
        presetKey: input.presetKey ?? null,
        goalId: input.goalId ?? null,
        isEphemeral: Boolean(input.isEphemeral),
        name: input.name,
        settings: clonePracticeSettings(normalizePracticeHistory(input.settings ?? defaultPracticeSettings())),
        status: input.status ?? "active",
        currentPosition: input.currentPosition ?? 0,
        entries,
        entriesLoaded,
        entryCount: input.entryCount ?? entries.length,
        unfinishedCount: input.unfinishedCount ?? entries.filter((e) => e.status === "open" && !e.dismissed).length,
        createdAt: now,
        updatedAt: input.updatedAt ?? now,
        lastActiveAt: input.lastActiveAt ?? input.updatedAt ?? now,
    };
    if (entriesLoaded) {
        recomputeSessionCounts(model);
        clampSessionPosition(model);
    }
    return model;
}
