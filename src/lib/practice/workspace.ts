import type { ProblemRow } from "#lib/library.js";
import {
    RATING_RANGE,
    normalizePracticeHistory,
    type PracticeSettings,
} from "#lib/trainer.js";
import {
    PRACTICE_TRACKS,
    buildTrackSettings,
    isBuiltinTrackId,
    selectionKey,
    type BuiltinTrackId,
    type SeriesOption,
} from "#lib/practice/tracks.js";
import { loadSavedSelections } from "#lib/practice/saved-selections.js";

export const PRACTICE_WORKSPACE_STORAGE_PREFIX = "problemcloud:practice:workspace:v1:";
export const PRACTICE_HANDOFF_STORAGE_KEY = "problemcloud:practice:handoff:v1";

/** Active solving time (ms) that automatically counts as meaningful unfinished work. */
export const MEANINGFUL_WORK_MS = 90_000;
/** How long casually skipped problems remain in the quick-return Unfinished queue. */
export const CASUAL_SKIP_WINDOW_MS = 7 * 86_400_000;
/** Return gap (ms) after which a fresh visit favors a new problem over an untouched one. */
export const LONG_ABSENCE_MS = 3 * 86_400_000;
/** Maximum stored attempts per user before pruning oldest closed entries. */
const MAX_STORED_ATTEMPTS = 250;

export const CUSTOM_TRACK_ID = "custom";

export type AttemptStatus = "open" | "solved" | "incorrect" | "revealed";

export type WorkspaceAttempt = {
    id: string;
    problemId: number;
    canonicalId: number;
    sourceLabel: string;
    seriesId: string | null;
    problemNumber: number | null;
    topic?: string | null;
    year?: number | null;
    division?: string | null;
    format?: string | null;
    difficultyRating?: number | null;
    isRetry: boolean;
    status: AttemptStatus;
    draftAnswer: string;
    selectedChoice: number | null;
    eliminatedChoices: number[];
    edited: boolean;
    /** Canonical answer keys (`a:<raw>` or `c:<idx>`) already checked as wrong. */
    wrongAnswers: string[];
    /** Human-readable wrong guesses for inline feedback ("Tried 42. You can try again."). */
    wrongLabels: string[];
    hintsUsed: number;
    assisted: boolean;
    hasInk: boolean;
    elapsedMs: number;
    skippedAt: number | null;
    dismissed: boolean;
    deferredAt: number | null;
    tracks: string[];
    originTrackId: string;
    createdAt: number;
    visitedAt: number;
    completedAt: number | null;
    submissionId: number | null;
};

export type WorkspaceTrackKind = "builtin" | "custom" | "saved";

export type WorkspaceTrack = {
    id: string;
    kind: WorkspaceTrackKind;
    name: string;
    /** Null for built-in tracks (computed dynamically from seriesOptions). */
    settings: PracticeSettings | null;
    /** Last open, non-dismissed attempt in this track. */
    cursorAttemptId: string | null;
    createdAt: number;
    updatedAt: number;
};

export type UnfinishedPassState = {
    homeAttemptId: string | null;
    homeTrackId: string;
    queue: string[];
    visited: string[];
    forwardCount: number;
    total: number;
};

export type ReviewHomeState = {
    attemptId: string | null;
    trackId: string;
};

export type PracticeWorkspaceState = {
    version: 1;
    activeTrackId: string;
    currentAttemptId: string | null;
    attempts: Record<string, WorkspaceAttempt>;
    visitedOrder: string[];
    backStack: Array<{ attemptId: string; trackId: string }>;
    forwardStack: Array<{ attemptId: string; trackId: string }>;
    tracks: WorkspaceTrack[];
    pass: UnfinishedPassState | null;
    reviewHome: ReviewHomeState | null;
    skipHintShown: boolean;
    lastActiveAt: number;
};

export type PracticeHandoff = {
    name?: string;
    settings: PracticeSettings;
    /** Optional ordered list of problem IDs to run as a blind review pass. */
    reviewProblemIds?: number[];
    createdAt: number;
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
    try {
        return typeof globalThis !== "undefined" && "localStorage" in globalThis
            ? globalThis.localStorage
            : null;
    } catch {
        return null;
    }
}

export function workspaceStorageKey(userId: string | null | undefined): string {
    return `${PRACTICE_WORKSPACE_STORAGE_PREFIX}${userId?.trim() || "guest"}`;
}

function generateId(prefix: string): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return `${prefix}-${crypto.randomUUID()}`;
    }
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function formatProblemSourceLabel(problem: Pick<ProblemRow, "tests" | "n">): string {
    return problem.tests?.name
        ? `${problem.tests.name} #${problem.n + 1}`
        : `Problem #${problem.n + 1}`;
}

export function createBuiltinTracks(now = Date.now()): WorkspaceTrack[] {
    return PRACTICE_TRACKS.map((info) => ({
        id: info.id,
        kind: "builtin",
        name: info.label,
        settings: null,
        cursorAttemptId: null,
        createdAt: now,
        updatedAt: now,
    }));
}

export function createBlankWorkspace(now = Date.now()): PracticeWorkspaceState {
    return {
        version: 1,
        activeTrackId: "aime_10_plus",
        currentAttemptId: null,
        attempts: {},
        visitedOrder: [],
        backStack: [],
        forwardStack: [],
        tracks: createBuiltinTracks(now),
        pass: null,
        reviewHome: null,
        skipHintShown: false,
        lastActiveAt: now,
    };
}

export function isMeaningfulWork(attempt: WorkspaceAttempt): boolean {
    return Boolean(
        attempt.edited ||
            attempt.hintsUsed > 0 ||
            attempt.assisted ||
            attempt.wrongAnswers.length > 0 ||
            attempt.hasInk ||
            attempt.elapsedMs >= MEANINGFUL_WORK_MS,
    );
}

export function isQueuedUnfinished(
    attempt: WorkspaceAttempt,
    now = Date.now(),
): boolean {
    if (attempt.status !== "open" || attempt.dismissed) return false;
    if (isMeaningfulWork(attempt) || attempt.isRetry) return true;
    return attempt.skippedAt != null && now - attempt.skippedAt < CASUAL_SKIP_WINDOW_MS;
}

export function attemptStatusLabel(attempt: WorkspaceAttempt): string {
    if (attempt.status === "revealed") return "Solution viewed";
    if (attempt.status === "incorrect") return "Incorrect";
    if (attempt.status === "solved") {
        if (attempt.hintsUsed > 0 || attempt.assisted) return "Solved with help";
        if (attempt.wrongAnswers.length > 0) return "Solved on retry";
        return attempt.isRetry ? "Solved independently" : "Solved first try";
    }
    if (attempt.isRetry) return "Retry in progress";
    if (isMeaningfulWork(attempt)) return "In progress";
    if (attempt.skippedAt != null) return "Skipped";
    return "Viewed";
}

export function attemptDetailSubtitle(attempt: WorkspaceAttempt): string | null {
    const parts: string[] = [];
    if (attempt.status === "open") {
        if (attempt.edited && (attempt.draftAnswer.trim() || attempt.selectedChoice != null)) {
            parts.push("Draft saved");
        }
        if (attempt.wrongAnswers.length > 0) {
            parts.push(
                attempt.wrongAnswers.length === 1
                    ? "1 incorrect answer"
                    : `${attempt.wrongAnswers.length} incorrect answers`,
            );
        }
        if (attempt.hintsUsed > 0) {
            parts.push(attempt.hintsUsed === 1 ? "Used a hint" : `${attempt.hintsUsed} hints`);
        }
        if (attempt.hasInk) {
            parts.push("Scratchpad");
        }
    }
    return parts.length > 0 ? parts.join(" · ") : null;
}

export function getTrack(
    state: PracticeWorkspaceState,
    trackId: string,
): WorkspaceTrack | null {
    return state.tracks.find((t) => t.id === trackId) ?? null;
}

function cloneSettings(settings: PracticeSettings): PracticeSettings {
    // Plain-JSON clone safely unwraps Svelte 5 `$state` Proxies, which throw
    // DataCloneError under `structuredClone`.
    return JSON.parse(JSON.stringify(settings)) as PracticeSettings;
}

export function resolveTrackSettings(
    track: WorkspaceTrack,
    series: readonly SeriesOption[],
    options?: { preferences?: Partial<PracticeSettings>; year?: number },
): PracticeSettings | null {
    if (track.kind === "builtin" && isBuiltinTrackId(track.id)) {
        return buildTrackSettings(track.id, series, options);
    }
    if (!track.settings) return null;
    return cloneSettings({
        ...normalizePracticeHistory(track.settings),
        ...(options?.preferences?.focusMode !== undefined
            ? { focusMode: options.preferences.focusMode }
            : {}),
    });
}

export function trackSelectionKey(
    track: WorkspaceTrack,
    series: readonly SeriesOption[],
    year?: number,
): string | null {
    const resolved = resolveTrackSettings(track, series, { year });
    return resolved ? selectionKey(resolved) : null;
}

/**
 * Find an existing track whose effective selection rules match `settings`,
 * ignoring track name and UI/timing preferences.
 */
export function findDuplicateTrack(
    state: PracticeWorkspaceState,
    settings: PracticeSettings,
    series: readonly SeriesOption[],
    excludeTrackId: string | null = null,
    year?: number,
): WorkspaceTrack | null {
    const targetKey = selectionKey(settings);
    for (const track of state.tracks) {
        if (track.id === excludeTrackId) continue;
        const key = trackSelectionKey(track, series, year);
        if (key && key === targetKey) {
            return track;
        }
    }
    return null;
}

/**
 * Check whether an attempt's problem metadata plausibly matches a track's
 * basic series / problem-number rules (used to validate whether a track cursor
 * still fits after an edit and to resume shared open drafts).
 */
export function attemptMatchesTrackBasicScope(
    attempt: WorkspaceAttempt,
    track: WorkspaceTrack,
    series: readonly SeriesOption[],
    year?: number,
): boolean {
    const settings = resolveTrackSettings(track, series, { year });
    if (!settings) return false;
    if (settings.problemIds && settings.problemIds.length > 0) {
        if (
            !settings.problemIds.includes(attempt.problemId) &&
            !settings.problemIds.includes(attempt.canonicalId)
        ) {
            return false;
        }
    }
    if (settings.topic && settings.topic.length > 0) {
        if (attempt.topic != null && !settings.topic.includes(attempt.topic)) {
            return false;
        }
        // Only adopt un-tagged attempts if they already belong to this track;
        // never adopt an unknown-topic attempt from another track into a topic drill.
        if (attempt.topic == null && !attempt.tracks.includes(track.id)) {
            return false;
        }
    }
    if (!settings.adaptive && settings.difficulty) {
        const [minDiff, maxDiff] = settings.difficulty;
        const narrowed =
            maxDiff >= RATING_RANGE[0] &&
            (minDiff > RATING_RANGE[0] || maxDiff < RATING_RANGE[1]);
        if (narrowed) {
            if (
                attempt.difficultyRating != null &&
                (attempt.difficultyRating < minDiff || attempt.difficultyRating > maxDiff)
            ) {
                return false;
            }
            if (attempt.difficultyRating == null && !attempt.tracks.includes(track.id)) {
                return false;
            }
        }
    }
    const seriesIds = settings.seriesIds ?? [];
    if (seriesIds.length > 0) {
        if (!attempt.seriesId || !seriesIds.includes(attempt.seriesId)) {
            return false;
        }
        const scope = settings.seriesScopes?.[attempt.seriesId];
        if (scope?.problemNumbers && attempt.problemNumber != null) {
            const [lo, hi] = scope.problemNumbers;
            if (attempt.problemNumber < lo || attempt.problemNumber > hi) {
                return false;
            }
        }
        if (scope?.divisions && scope.divisions.length > 0) {
            if (attempt.division != null && !scope.divisions.includes(attempt.division)) {
                return false;
            }
        }
        if (scope?.formats && scope.formats.length > 0) {
            if (attempt.format != null && !scope.formats.includes(attempt.format)) {
                return false;
            }
        }
        if (scope?.yearRange && attempt.year != null) {
            const [loYear, hiYear] = scope.yearRange;
            if (attempt.year < loYear || attempt.year > hiYear) {
                return false;
            }
        }
    }
    return true;
}

export function validTrackCursor(
    state: PracticeWorkspaceState,
    trackId: string,
    series: readonly SeriesOption[],
    year?: number,
): WorkspaceAttempt | null {
    const track = getTrack(state, trackId);
    if (!track?.cursorAttemptId) return null;
    const attempt = state.attempts[track.cursorAttemptId];
    if (!attempt || attempt.status !== "open" || attempt.dismissed || attempt.isRetry) {
        return null;
    }
    if (series.length > 0 && !attemptMatchesTrackBasicScope(attempt, track, series, year)) {
        return null;
    }
    return attempt;
}

export function findOpenAttemptForProblem(
    state: PracticeWorkspaceState,
    canonicalId: number,
    isRetry = false,
): WorkspaceAttempt | null {
    for (const id of state.visitedOrder) {
        const attempt = state.attempts[id];
        if (
            attempt &&
            attempt.canonicalId === canonicalId &&
            attempt.status === "open" &&
            attempt.isRetry === isRetry
        ) {
            return attempt;
        }
    }
    return null;
}

export function findLatestAttemptForProblem(
    state: PracticeWorkspaceState,
    canonicalId: number,
): WorkspaceAttempt | null {
    let latest: WorkspaceAttempt | null = null;
    for (const attempt of Object.values(state.attempts)) {
        if (attempt.canonicalId !== canonicalId) continue;
        if (
            !latest ||
            attempt.createdAt > latest.createdAt ||
            (attempt.createdAt === latest.createdAt &&
                (attempt.completedAt ?? attempt.visitedAt) >
                    (latest.completedAt ?? latest.visitedAt))
        ) {
            latest = attempt;
        }
    }
    return latest;
}

export function findResumableAttemptForTrack(
    state: PracticeWorkspaceState,
    trackId: string,
    series: readonly SeriesOption[],
    year?: number,
): WorkspaceAttempt | null {
    const cursor = validTrackCursor(state, trackId, series, year);
    if (cursor) return cursor;

    const track = getTrack(state, trackId);
    if (!track || track.kind === "builtin") return null;

    // For custom/saved tracks without a cursor yet, share an existing meaningful
    // open attempt (or the currently active problem) if it fits the track's scope.
    for (const id of state.visitedOrder) {
        const attempt = state.attempts[id];
        if (!attempt || attempt.status !== "open" || attempt.dismissed || attempt.isRetry) {
            continue;
        }
        if (!isMeaningfulWork(attempt) && id !== state.currentAttemptId) continue;
        if (attemptMatchesTrackBasicScope(attempt, track, series, year)) {
            return attempt;
        }
    }
    return null;
}

export function createAttemptForProblem(
    state: PracticeWorkspaceState,
    problem: Pick<ProblemRow, "id" | "canonical_id" | "n" | "tests"> &
        Partial<Pick<ProblemRow, "topic" | "rating">>,
    options: {
        trackId: string;
        isRetry?: boolean;
        attachToTrack?: boolean;
        now?: number;
        elapsedMs?: number;
    },
): WorkspaceAttempt {
    const now = options.now ?? Date.now();
    const canonicalId = problem.canonical_id ?? problem.id;
    const isRetry = Boolean(options.isRetry);
    const testMeta = problem.tests as
        | {
              series_id?: number | null;
              name?: string | null;
              year?: number | null;
              division?: string | null;
              format?: string | null;
          }
        | null
        | undefined;
    const attempt: WorkspaceAttempt = {
        id: generateId("att"),
        problemId: problem.id,
        canonicalId,
        sourceLabel: formatProblemSourceLabel(problem),
        seriesId: testMeta?.series_id != null ? String(testMeta.series_id) : null,
        problemNumber: Number.isFinite(problem.n) ? problem.n + 1 : null,
        topic: typeof problem.topic === "string" ? problem.topic : null,
        year: typeof testMeta?.year === "number" ? testMeta.year : null,
        division: typeof testMeta?.division === "string" ? testMeta.division : null,
        format: typeof testMeta?.format === "string" ? testMeta.format : null,
        difficultyRating:
            typeof problem.rating?.rating === "number" ? problem.rating.rating : null,
        isRetry,
        status: "open",
        draftAnswer: "",
        selectedChoice: null,
        eliminatedChoices: [],
        edited: false,
        wrongAnswers: [],
        wrongLabels: [],
        hintsUsed: 0,
        assisted: false,
        hasInk: false,
        elapsedMs: Math.max(0, Math.round(options.elapsedMs ?? 0)),
        skippedAt: null,
        dismissed: false,
        deferredAt: null,
        tracks: isRetry || options.attachToTrack === false ? [] : [options.trackId],
        originTrackId: options.trackId,
        createdAt: now,
        visitedAt: now,
        completedAt: null,
        submissionId: null,
    };
    state.attempts[attempt.id] = attempt;
    return attempt;
}

export function activateAttempt(
    state: PracticeWorkspaceState,
    attemptId: string,
    options?: {
        rememberBack?: boolean;
        trackId?: string;
        attachToTrack?: boolean;
        now?: number;
    },
): WorkspaceAttempt | null {
    const target = state.attempts[attemptId];
    if (!target) return null;
    const now = options?.now ?? Date.now();
    const nextTrackId = options?.trackId ?? state.activeTrackId;
    const rememberBack = options?.rememberBack ?? true;
    const attachToTrack = options?.attachToTrack ?? true;

    // Opening an already-completed attempt while a blind retry is open for the
    // same problem counts as looking at prior work (honest retry tracking).
    if (target.status !== "open") {
        for (const a of Object.values(state.attempts)) {
            if (a.isRetry && a.status === "open" && a.canonicalId === target.canonicalId) {
                a.assisted = true;
            }
        }
    }

    if (
        rememberBack &&
        state.currentAttemptId &&
        (state.currentAttemptId !== attemptId || state.activeTrackId !== nextTrackId)
    ) {
        state.backStack.push({
            attemptId: state.currentAttemptId,
            trackId: state.activeTrackId,
        });
        if (state.backStack.length > 100) {
            state.backStack.splice(0, state.backStack.length - 100);
        }
        // Standard browser history semantics: navigating to a new destination
        // starts a fresh forward branch.
        state.forwardStack = [];
    }

    state.activeTrackId = nextTrackId;
    state.currentAttemptId = attemptId;
    target.visitedAt = now;
    state.lastActiveAt = now;
    state.visitedOrder = [attemptId, ...state.visitedOrder.filter((id) => id !== attemptId)];

    if (target.status === "open") {
        target.dismissed = false;
        if (attachToTrack && !target.isRetry) {
            if (!target.tracks.includes(nextTrackId)) {
                target.tracks.push(nextTrackId);
            }
            const track = getTrack(state, nextTrackId);
            if (track) {
                track.cursorAttemptId = attemptId;
                track.updatedAt = now;
            }
        }
    }

    return target;
}

export function stepBack(state: PracticeWorkspaceState, now = Date.now()): WorkspaceAttempt | null {
    if (state.pass) {
        if (state.pass.visited.length < 2) return null;
        const popped = state.pass.visited.pop()!;
        state.pass.queue.unshift(popped);
        state.pass.forwardCount += 1;
        const prevId = state.pass.visited[state.pass.visited.length - 1]!;
        return activateAttempt(state, prevId, {
            rememberBack: false,
            trackId: state.activeTrackId,
            attachToTrack: false,
            now,
        });
    }

    while (state.backStack.length > 0) {
        const entry = state.backStack.pop()!;
        if (!state.attempts[entry.attemptId]) continue;
        if (state.currentAttemptId && state.attempts[state.currentAttemptId]) {
            state.forwardStack.push({
                attemptId: state.currentAttemptId,
                trackId: state.activeTrackId,
            });
            if (state.forwardStack.length > 100) {
                state.forwardStack.splice(0, state.forwardStack.length - 100);
            }
        }
        const trackId = getTrack(state, entry.trackId) ? entry.trackId : state.activeTrackId;
        const target = state.attempts[entry.attemptId]!;
        return activateAttempt(state, entry.attemptId, {
            rememberBack: false,
            trackId,
            attachToTrack: target.tracks.includes(trackId),
            now,
        });
    }
    return null;
}

export function stepForward(state: PracticeWorkspaceState, now = Date.now()): WorkspaceAttempt | null {
    if (state.pass) {
        if (state.pass.forwardCount <= 0 || state.pass.queue.length === 0) return null;
        const nextId = state.pass.queue.shift()!;
        state.pass.forwardCount = Math.max(0, state.pass.forwardCount - 1);
        state.pass.visited.push(nextId);
        return activateAttempt(state, nextId, {
            rememberBack: false,
            trackId: state.activeTrackId,
            attachToTrack: false,
            now,
        });
    }

    while (state.forwardStack.length > 0) {
        const entry = state.forwardStack.pop()!;
        if (!state.attempts[entry.attemptId]) continue;
        if (state.currentAttemptId && state.attempts[state.currentAttemptId]) {
            state.backStack.push({
                attemptId: state.currentAttemptId,
                trackId: state.activeTrackId,
            });
            if (state.backStack.length > 100) {
                state.backStack.splice(0, state.backStack.length - 100);
            }
        }
        const trackId = getTrack(state, entry.trackId) ? entry.trackId : state.activeTrackId;
        const target = state.attempts[entry.attemptId]!;
        return activateAttempt(state, entry.attemptId, {
            rememberBack: false,
            trackId,
            attachToTrack: target.tracks.includes(trackId),
            now,
        });
    }
    return null;
}

export function canStepBack(state: PracticeWorkspaceState): boolean {
    if (state.pass) {
        return state.pass.visited.length >= 2;
    }
    return state.backStack.some((entry) => Boolean(state.attempts[entry.attemptId]));
}

export function canStepForward(state: PracticeWorkspaceState): boolean {
    if (state.pass) {
        return state.pass.forwardCount > 0 && state.pass.queue.length > 0;
    }
    return state.forwardStack.some((entry) => Boolean(state.attempts[entry.attemptId]));
}

export function markAttemptSkipped(
    state: PracticeWorkspaceState,
    attemptId: string,
    now = Date.now(),
): void {
    const attempt = state.attempts[attemptId];
    if (!attempt || attempt.status !== "open") return;
    attempt.skippedAt = now;
    attempt.dismissed = false;
    if (state.pass) {
        attempt.deferredAt = now;
    } else if (!attempt.isRetry) {
        const track = getTrack(state, state.activeTrackId);
        if (track && track.cursorAttemptId === attemptId) {
            track.cursorAttemptId = null;
        }
    }
}

export function finalizeAttempt(
    state: PracticeWorkspaceState,
    attemptId: string,
    outcome: {
        status: "solved" | "incorrect" | "revealed";
        elapsedMs: number;
        hintsUsed: number;
        submissionId?: number | null;
        now?: number;
    },
): void {
    const attempt = state.attempts[attemptId];
    if (!attempt) return;
    const now = outcome.now ?? Date.now();
    attempt.status = outcome.status;
    attempt.elapsedMs = Math.max(0, Math.round(outcome.elapsedMs));
    attempt.hintsUsed = Math.max(attempt.hintsUsed, outcome.hintsUsed);
    if (outcome.hintsUsed > 0) attempt.assisted = true;
    attempt.completedAt = now;
    if (outcome.submissionId !== undefined) {
        attempt.submissionId = outcome.submissionId;
    }
    for (const track of state.tracks) {
        if (track.cursorAttemptId === attemptId) {
            track.cursorAttemptId = null;
        }
    }
}

export function dismissAttemptFromQueue(
    state: PracticeWorkspaceState,
    attemptId: string,
): void {
    const attempt = state.attempts[attemptId];
    if (!attempt) return;
    attempt.dismissed = true;
    for (const track of state.tracks) {
        if (track.cursorAttemptId === attemptId) {
            track.cursorAttemptId = null;
        }
    }
}

export function getUnfinishedQueue(
    state: PracticeWorkspaceState,
    options?: { trackId?: string | null; now?: number },
): WorkspaceAttempt[] {
    const now = options?.now ?? Date.now();
    const trackId = options?.trackId ?? null;
    const list: WorkspaceAttempt[] = [];
    for (const id of state.visitedOrder) {
        const a = state.attempts[id];
        if (!a || !isQueuedUnfinished(a, now)) continue;
        if (trackId && !a.tracks.includes(trackId)) continue;
        list.push(a);
    }
    return list.sort((a, b) => {
        // 1. Meaningful work (drafts, wrong guesses, hints, scratchpad, >=90s) before casual skips
        const meaningfulDiff = Number(isMeaningfulWork(b)) - Number(isMeaningfulWork(a));
        if (meaningfulDiff !== 0) return meaningfulDiff;
        // 2. Non-deferred before deferred (items skipped during a pass move to the back)
        const deferDiff = (a.deferredAt ?? 0) - (b.deferredAt ?? 0);
        if (deferDiff !== 0) return deferDiff;
        // 3. Chronological queue order (FIFO: earliest skipped/started first)
        const orderA = a.skippedAt ?? a.createdAt;
        const orderB = b.skippedAt ?? b.createdAt;
        if (orderA !== orderB) return orderA - orderB;
        return a.createdAt - b.createdAt;
    });
}

export function clearCasualSkips(
    state: PracticeWorkspaceState,
    options?: { trackId?: string | null; now?: number },
): number {
    const queued = getUnfinishedQueue(state, options);
    let cleared = 0;
    for (const attempt of queued) {
        if (!isMeaningfulWork(attempt) && !attempt.isRetry) {
            dismissAttemptFromQueue(state, attempt.id);
            cleared += 1;
        }
    }
    return cleared;
}

export type UnfinishedPassStep = {
    done: boolean;
    attempt: WorkspaceAttempt | null;
};

export function startUnfinishedPass(
    state: PracticeWorkspaceState,
    options?: { trackId?: string | null; now?: number },
): WorkspaceAttempt | null {
    const now = options?.now ?? Date.now();
    const queued = getUnfinishedQueue(state, options);
    if (queued.length === 0) return null;
    const ids = queued.map((a) => a.id);
    state.pass = {
        homeAttemptId: state.currentAttemptId,
        homeTrackId: state.activeTrackId,
        queue: ids,
        visited: [],
        forwardCount: 0,
        total: ids.length,
    };
    return advanceUnfinishedPass(state, now).attempt;
}

export function advanceUnfinishedPass(
    state: PracticeWorkspaceState,
    now = Date.now(),
): UnfinishedPassStep {
    if (!state.pass) return { done: true, attempt: null };
    while (state.pass.queue.length > 0) {
        const nextId = state.pass.queue.shift()!;
        if (state.pass.forwardCount > 0) {
            state.pass.forwardCount -= 1;
        }
        const attempt = state.attempts[nextId];
        if (!attempt || attempt.status !== "open" || attempt.dismissed) continue;
        state.pass.visited.push(nextId);
        return {
            done: false,
            attempt: activateAttempt(state, nextId, {
                rememberBack: false,
                trackId: state.activeTrackId,
                attachToTrack: false,
                now,
            }),
        };
    }
    return {
        done: true,
        attempt: exitUnfinishedPass(state, now),
    };
}

export function exitUnfinishedPass(
    state: PracticeWorkspaceState,
    now = Date.now(),
): WorkspaceAttempt | null {
    const pass = state.pass;
    if (!pass) return null;
    state.pass = null;
    const targetTrack = getTrack(state, pass.homeTrackId) ? pass.homeTrackId : "aime_10_plus";
    state.activeTrackId = targetTrack;
    const home = pass.homeAttemptId ? state.attempts[pass.homeAttemptId] : null;
    // Restore home only if it is still open and not dismissed; if the student
    // solved or dismissed it during the pass, return null so the caller draws fresh.
    if (home && home.status === "open" && !home.dismissed) {
        return activateAttempt(state, home.id, {
            rememberBack: false,
            trackId: targetTrack,
            attachToTrack: false,
            now,
        });
    }
    return null;
}

export function saveOrPromoteTrack(
    state: PracticeWorkspaceState,
    input: {
        mode: "temporary" | "persist";
        editTrackId?: string | null;
        name?: string;
        settings: PracticeSettings;
        series: readonly SeriesOption[];
        now?: number;
        year?: number;
    },
): { track: WorkspaceTrack; matchedExisting: boolean } {
    const now = input.now ?? Date.now();
    const normalizedSettings = cloneSettings(normalizePracticeHistory(input.settings));
    const editId = input.editTrackId ?? null;
    const dup = findDuplicateTrack(state, normalizedSettings, input.series, editId, input.year);

    // Promoting the temporary custom track into a named track is allowed even if
    // its filters currently match `custom`.
    const promotingCustom =
        input.mode === "persist" &&
        (editId === CUSTOM_TRACK_ID || (dup?.id === CUSTOM_TRACK_ID && editId == null));

    if (dup && !(dup.id === CUSTOM_TRACK_ID && promotingCustom)) {
        return { track: dup, matchedExisting: true };
    }

    if (input.mode === "temporary") {
        const existingCustom = getTrack(state, CUSTOM_TRACK_ID);
        const sameScope =
            existingCustom?.settings &&
            selectionKey(existingCustom.settings) === selectionKey(normalizedSettings);
        if (existingCustom && !sameScope) {
            for (const attempt of Object.values(state.attempts)) {
                attempt.tracks = attempt.tracks.filter((id) => id !== CUSTOM_TRACK_ID);
            }
        }
        const cursorAttemptId = sameScope ? (existingCustom?.cursorAttemptId ?? null) : null;
        const nextCustom: WorkspaceTrack = {
            id: CUSTOM_TRACK_ID,
            kind: "custom",
            name: input.name?.trim() || "Custom",
            settings: normalizedSettings,
            cursorAttemptId,
            createdAt: existingCustom?.createdAt ?? now,
            updatedAt: now,
        };
        if (existingCustom) {
            state.tracks = state.tracks.map((t) => (t.id === CUSTOM_TRACK_ID ? nextCustom : t));
        } else {
            state.tracks = [...state.tracks, nextCustom];
        }
        return { track: nextCustom, matchedExisting: false };
    }

    const trimmedName = input.name?.trim() || "Custom track";
    if (editId && editId !== CUSTOM_TRACK_ID) {
        const existing = getTrack(state, editId);
        if (existing && existing.kind === "saved") {
            const updated: WorkspaceTrack = {
                ...existing,
                name: trimmedName,
                settings: normalizedSettings,
                updatedAt: now,
            };
            // Keep cursor only if the current problem still fits the edited track's basic scope.
            if (updated.cursorAttemptId) {
                const cursorAttempt = state.attempts[updated.cursorAttemptId];
                if (
                    !cursorAttempt ||
                    cursorAttempt.status !== "open" ||
                    !attemptMatchesTrackBasicScope(cursorAttempt, updated, input.series, input.year)
                ) {
                    updated.cursorAttemptId = null;
                }
            }
            state.tracks = state.tracks.map((t) => (t.id === editId ? updated : t));
            return { track: updated, matchedExisting: false };
        }
    }

    // Create a new saved track (optionally promoting temporary `custom` track).
    const customTrack = promotingCustom ? getTrack(state, CUSTOM_TRACK_ID) : null;
    const newTrack: WorkspaceTrack = {
        id: generateId("track"),
        kind: "saved",
        name: trimmedName,
        settings: normalizedSettings,
        cursorAttemptId: customTrack?.cursorAttemptId ?? null,
        createdAt: now,
        updatedAt: now,
    };

    if (customTrack) {
        state.tracks = state.tracks.filter((t) => t.id !== CUSTOM_TRACK_ID);
        for (const attempt of Object.values(state.attempts)) {
            attempt.tracks = attempt.tracks.map((id) => (id === CUSTOM_TRACK_ID ? newTrack.id : id));
            if (attempt.originTrackId === CUSTOM_TRACK_ID) {
                attempt.originTrackId = newTrack.id;
            }
        }
        if (state.activeTrackId === CUSTOM_TRACK_ID) {
            state.activeTrackId = newTrack.id;
        }
    }
    if (newTrack.cursorAttemptId) {
        const cursorAttempt = state.attempts[newTrack.cursorAttemptId];
        if (
            !cursorAttempt ||
            cursorAttempt.status !== "open" ||
            !attemptMatchesTrackBasicScope(cursorAttempt, newTrack, input.series, input.year)
        ) {
            newTrack.cursorAttemptId = null;
        }
    }

    state.tracks = [...state.tracks, newTrack];
    return { track: newTrack, matchedExisting: false };
}

export function removeTrack(state: PracticeWorkspaceState, trackId: string): boolean {
    const target = getTrack(state, trackId);
    if (!target || target.kind === "builtin") return false;
    state.tracks = state.tracks.filter((t) => t.id !== trackId);
    if (state.activeTrackId === trackId) {
        state.activeTrackId = "aime_10_plus";
    }
    return true;
}

export function pruneWorkspace(
    state: PracticeWorkspaceState,
    now = Date.now(),
): void {
    const ids = Object.keys(state.attempts);
    if (ids.length <= MAX_STORED_ATTEMPTS) return;

    const protectedIds = new Set<string>();
    if (state.currentAttemptId) protectedIds.add(state.currentAttemptId);
    for (const track of state.tracks) {
        if (track.cursorAttemptId) protectedIds.add(track.cursorAttemptId);
    }
    if (state.pass) {
        for (const id of state.pass.queue) protectedIds.add(id);
        for (const id of state.pass.visited) protectedIds.add(id);
        if (state.pass.homeAttemptId) protectedIds.add(state.pass.homeAttemptId);
    }
    if (state.reviewHome?.attemptId) {
        protectedIds.add(state.reviewHome.attemptId);
    }
    for (const a of Object.values(state.attempts)) {
        if (isQueuedUnfinished(a, now)) protectedIds.add(a.id);
    }

    const removable = ids
        .filter((id) => !protectedIds.has(id))
        .sort((x, y) => (state.attempts[x]?.visitedAt ?? 0) - (state.attempts[y]?.visitedAt ?? 0));

    const toDrop = Math.max(0, ids.length - MAX_STORED_ATTEMPTS);
    const dropped = new Set(removable.slice(0, toDrop));
    if (dropped.size === 0) return;

    for (const id of dropped) {
        delete state.attempts[id];
    }
    state.visitedOrder = state.visitedOrder.filter((id) => !dropped.has(id));
    state.backStack = state.backStack.filter((entry) => !dropped.has(entry.attemptId));
    state.forwardStack = state.forwardStack.filter((entry) => !dropped.has(entry.attemptId));
}

function normalizeWorkspaceState(raw: unknown, now = Date.now()): PracticeWorkspaceState {
    const blank = createBlankWorkspace(now);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return blank;
    const obj = raw as Record<string, unknown>;

    const rawAttempts =
        obj.attempts && typeof obj.attempts === "object" && !Array.isArray(obj.attempts)
            ? (obj.attempts as Record<string, unknown>)
            : {};
    const attempts: Record<string, WorkspaceAttempt> = {};
    for (const [id, entry] of Object.entries(rawAttempts)) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const a = entry as Record<string, unknown>;
        if (typeof a.problemId !== "number" || !Number.isInteger(a.problemId)) continue;
        const canonicalId =
            typeof a.canonicalId === "number" && Number.isInteger(a.canonicalId)
                ? a.canonicalId
                : a.problemId;
        const status: AttemptStatus =
            a.status === "solved" || a.status === "incorrect" || a.status === "revealed"
                ? a.status
                : "open";
        attempts[id] = {
            id,
            problemId: a.problemId,
            canonicalId,
            sourceLabel: typeof a.sourceLabel === "string" ? a.sourceLabel : `Problem #${a.problemId}`,
            seriesId: typeof a.seriesId === "string" ? a.seriesId : null,
            problemNumber: typeof a.problemNumber === "number" ? a.problemNumber : null,
            topic: typeof a.topic === "string" ? a.topic : null,
            year: typeof a.year === "number" ? a.year : null,
            division: typeof a.division === "string" ? a.division : null,
            format: typeof a.format === "string" ? a.format : null,
            difficultyRating: typeof a.difficultyRating === "number" ? a.difficultyRating : null,
            isRetry: Boolean(a.isRetry),
            status,
            draftAnswer: typeof a.draftAnswer === "string" ? a.draftAnswer : "",
            selectedChoice: typeof a.selectedChoice === "number" ? a.selectedChoice : null,
            eliminatedChoices: Array.isArray(a.eliminatedChoices)
                ? a.eliminatedChoices.filter((x): x is number => typeof x === "number")
                : [],
            edited: Boolean(a.edited),
            wrongAnswers: Array.isArray(a.wrongAnswers)
                ? a.wrongAnswers.filter((x): x is string => typeof x === "string")
                : [],
            wrongLabels: Array.isArray(a.wrongLabels)
                ? a.wrongLabels.filter((x): x is string => typeof x === "string")
                : [],
            hintsUsed: typeof a.hintsUsed === "number" && Number.isFinite(a.hintsUsed) ? Math.max(0, a.hintsUsed) : 0,
            assisted: Boolean(a.assisted),
            hasInk: Boolean(a.hasInk),
            elapsedMs: typeof a.elapsedMs === "number" && Number.isFinite(a.elapsedMs) ? Math.max(0, a.elapsedMs) : 0,
            skippedAt: typeof a.skippedAt === "number" ? a.skippedAt : null,
            dismissed: Boolean(a.dismissed),
            deferredAt: typeof a.deferredAt === "number" ? a.deferredAt : null,
            tracks: Array.isArray(a.tracks)
                ? a.tracks.filter((x): x is string => typeof x === "string")
                : [],
            originTrackId: typeof a.originTrackId === "string" ? a.originTrackId : "aime_10_plus",
            createdAt: typeof a.createdAt === "number" ? a.createdAt : now,
            visitedAt: typeof a.visitedAt === "number" ? a.visitedAt : now,
            completedAt: typeof a.completedAt === "number" ? a.completedAt : null,
            submissionId: typeof a.submissionId === "number" ? a.submissionId : null,
        };
    }

    // Ensure all 4 built-in tracks always exist in canonical order, preserving stored cursors.
    const rawTracks = Array.isArray(obj.tracks) ? obj.tracks : [];
    const storedById = new Map<string, Record<string, unknown>>();
    const customTracks: WorkspaceTrack[] = [];
    for (const entry of rawTracks) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const t = entry as Record<string, unknown>;
        if (typeof t.id !== "string" || !t.id.trim()) continue;
        if (isBuiltinTrackId(t.id)) {
            storedById.set(t.id, t);
            continue;
        }
        if (t.kind !== "custom" && t.kind !== "saved") continue;
        if (!t.settings || typeof t.settings !== "object" || Array.isArray(t.settings)) continue;
        const cursorAttemptId =
            typeof t.cursorAttemptId === "string" && attempts[t.cursorAttemptId]
                ? t.cursorAttemptId
                : null;
        customTracks.push({
            id: t.id,
            kind: t.kind,
            name: typeof t.name === "string" && t.name.trim() ? t.name.trim() : "Custom",
            settings: normalizePracticeHistory(t.settings as Partial<PracticeSettings>),
            cursorAttemptId,
            createdAt: typeof t.createdAt === "number" ? t.createdAt : now,
            updatedAt: typeof t.updatedAt === "number" ? t.updatedAt : now,
        });
    }

    const builtinTracks = createBuiltinTracks(now).map((bt) => {
        const stored = storedById.get(bt.id);
        const cursorAttemptId =
            stored && typeof stored.cursorAttemptId === "string" && attempts[stored.cursorAttemptId]
                ? stored.cursorAttemptId
                : null;
        return {
            ...bt,
            cursorAttemptId,
            updatedAt: stored && typeof stored.updatedAt === "number" ? stored.updatedAt : bt.updatedAt,
        };
    });

    const tracks = [...builtinTracks, ...customTracks];
    const trackIds = new Set(tracks.map((t) => t.id));

    const visitedOrder = Array.isArray(obj.visitedOrder)
        ? obj.visitedOrder.filter((id): id is string => typeof id === "string" && Boolean(attempts[id]))
        : Object.keys(attempts).sort((a, b) => attempts[b].visitedAt - attempts[a].visitedAt);

    const backStack = Array.isArray(obj.backStack)
        ? obj.backStack.filter(
              (entry): entry is { attemptId: string; trackId: string } =>
                  Boolean(
                      entry &&
                          typeof entry === "object" &&
                          typeof (entry as Record<string, unknown>).attemptId === "string" &&
                          attempts[(entry as Record<string, unknown>).attemptId as string] &&
                          typeof (entry as Record<string, unknown>).trackId === "string",
                  ),
          )
        : [];

    const forwardStack = Array.isArray(obj.forwardStack)
        ? obj.forwardStack.filter(
              (entry): entry is { attemptId: string; trackId: string } =>
                  Boolean(
                      entry &&
                          typeof entry === "object" &&
                          typeof (entry as Record<string, unknown>).attemptId === "string" &&
                          attempts[(entry as Record<string, unknown>).attemptId as string] &&
                          typeof (entry as Record<string, unknown>).trackId === "string",
                  ),
          )
        : [];

    const activeTrackId =
        typeof obj.activeTrackId === "string" && trackIds.has(obj.activeTrackId)
            ? obj.activeTrackId
            : "aime_10_plus";
    const currentAttemptId =
        typeof obj.currentAttemptId === "string" && attempts[obj.currentAttemptId]
            ? obj.currentAttemptId
            : null;

    let pass: UnfinishedPassState | null = null;
    if (obj.pass && typeof obj.pass === "object" && !Array.isArray(obj.pass)) {
        const p = obj.pass as Record<string, unknown>;
        const queue = Array.isArray(p.queue)
            ? p.queue.filter((id): id is string => typeof id === "string" && Boolean(attempts[id]))
            : [];
        const visited = Array.isArray(p.visited)
            ? p.visited.filter((id): id is string => typeof id === "string" && Boolean(attempts[id]))
            : [];
        if (queue.length > 0 || visited.length > 0) {
            pass = {
                homeAttemptId:
                    typeof p.homeAttemptId === "string" && attempts[p.homeAttemptId]
                        ? p.homeAttemptId
                        : null,
                homeTrackId:
                    typeof p.homeTrackId === "string" && trackIds.has(p.homeTrackId)
                        ? p.homeTrackId
                        : "aime_10_plus",
                queue,
                visited,
                forwardCount:
                    typeof p.forwardCount === "number" && p.forwardCount > 0
                        ? Math.min(queue.length, Math.round(p.forwardCount))
                        : 0,
                total: typeof p.total === "number" && p.total > 0 ? p.total : queue.length + visited.length,
            };
        }
    }

    let reviewHome: ReviewHomeState | null = null;
    if (obj.reviewHome && typeof obj.reviewHome === "object" && !Array.isArray(obj.reviewHome)) {
        const r = obj.reviewHome as Record<string, unknown>;
        reviewHome = {
            attemptId:
                typeof r.attemptId === "string" && attempts[r.attemptId] ? r.attemptId : null,
            trackId:
                typeof r.trackId === "string" && trackIds.has(r.trackId)
                    ? r.trackId
                    : "aime_10_plus",
        };
    }

    return {
        version: 1,
        activeTrackId,
        currentAttemptId,
        attempts,
        visitedOrder,
        backStack,
        forwardStack,
        tracks,
        pass,
        reviewHome,
        skipHintShown: Boolean(obj.skipHintShown),
        lastActiveAt: typeof obj.lastActiveAt === "number" ? obj.lastActiveAt : now,
    };
}

export function loadPracticeWorkspace(
    userId: string | null | undefined,
    storage: StorageLike | null = defaultStorage(),
    now = Date.now(),
): PracticeWorkspaceState {
    try {
        const key = workspaceStorageKey(userId);
        const raw = storage?.getItem(key);
        if (raw) {
            return normalizeWorkspaceState(JSON.parse(raw), now);
        }
        // First time loading v1 workspace: migrate any legacy saved selections cleanly.
        const fresh = createBlankWorkspace(now);
        const legacySaved = loadSavedSelections(storage);
        for (const item of legacySaved) {
            fresh.tracks.push({
                id: item.id,
                kind: "saved",
                name: item.name,
                settings: normalizePracticeHistory(item.settings),
                cursorAttemptId: null,
                createdAt: Date.parse(item.createdAt) || now,
                updatedAt: Date.parse(item.updatedAt) || now,
            });
        }
        return fresh;
    } catch {
        return createBlankWorkspace(now);
    }
}

export function savePracticeWorkspace(
    userId: string | null | undefined,
    state: PracticeWorkspaceState,
    storage: StorageLike | null = defaultStorage(),
    now = Date.now(),
): void {
    try {
        pruneWorkspace(state, now);
        storage?.setItem(workspaceStorageKey(userId), JSON.stringify(state));
    } catch {
        // Storage may be unavailable under SSR or private-browsing quota limits.
    }
}

/**
 * Hand off a one-shot custom practice selection from another destination (such
 * as Goals or Progress topic drill) directly into Practice without spawning a
 * named session row in the database.
 */
export function writePracticeHandoff(
    handoff: Omit<PracticeHandoff, "createdAt">,
    storage: StorageLike | null = defaultStorage(),
): void {
    try {
        storage?.setItem(
            PRACTICE_HANDOFF_STORAGE_KEY,
            JSON.stringify({
                ...handoff,
                settings: normalizePracticeHistory(handoff.settings),
                createdAt: Date.now(),
            } satisfies PracticeHandoff),
        );
    } catch {
        // Ignore storage failures.
    }
}

export function consumePracticeHandoff(
    storage: StorageLike | null = defaultStorage(),
    maxAgeMs = 5 * 60_000,
): PracticeHandoff | null {
    try {
        const raw = storage?.getItem(PRACTICE_HANDOFF_STORAGE_KEY);
        if (!raw) return null;
        storage?.removeItem(PRACTICE_HANDOFF_STORAGE_KEY);
        const parsed = JSON.parse(raw) as Partial<PracticeHandoff>;
        if (!parsed?.settings || typeof parsed.settings !== "object") return null;
        if (typeof parsed.createdAt === "number" && Date.now() - parsed.createdAt > maxAgeMs) {
            return null;
        }
        const reviewProblemIds = Array.isArray(parsed.reviewProblemIds)
            ? parsed.reviewProblemIds.filter(
                  (id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0,
              )
            : undefined;
        return {
            name: typeof parsed.name === "string" ? parsed.name : undefined,
            settings: normalizePracticeHistory(parsed.settings),
            reviewProblemIds: reviewProblemIds && reviewProblemIds.length > 0 ? reviewProblemIds : undefined,
            createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
        };
    } catch {
        return null;
    }
}
