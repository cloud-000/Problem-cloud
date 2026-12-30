import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import {
    DEFAULT_REQUEUE_DAYS,
    fetchBookmarkedProblemIds,
    fetchProblemDebrief,
    fetchUserDebriefs,
    graduateRequeuedProblem,
    requeueDateFromDays,
    saveDebriefNotes,
    schedulePracticeRetry,
    setProblemBookmark,
    type Bottleneck,
    type ProblemDebrief,
    type RequeueReason,
} from "#lib/debrief.js";
import {
    fetchAllSeries,
    fetchByIds,
    fetchPlayerRating,
    fetchTestContextBlocks,
    TESTS_EMBED,
    type PlayerRating,
    type ProblemRating,
    type ProblemRow,
} from "#lib/library.js";
import { clampElapsedMs } from "#lib/pacing.js";
import { createOfflinePracticeSessionStore, type PracticeSessionStore } from "#lib/practice/session-store.js";
import {
    recordSubmission as recordOnlineSubmission,
    type ProblemProgress,
    type SubmissionInput,
} from "#lib/progress.js";
import {
    fetchSeriesDimensions,
    fetchSeriesNumberLine,
    fetchSeriesYearSpan,
    type SeriesDimensionRow,
    type SeriesYearSpan,
} from "#lib/series-review.js";
import {
    endSession,
    fetchOlderSubmission,
    fetchSession,
    fetchSessionHistory,
    fetchSessionProblemIds,
    getOrCreateRootSession,
    setCurrentProblem as setOnlineCurrentProblem,
    startSession,
    updateSessionSettings,
    type OlderSubmission,
    type PracticeSessionRow,
    type SessionHistoryEntry,
} from "#lib/sessions.js";
import { expandTagFlat, expandTagGroups } from "#lib/tags.js";
import type { TestContextBlock } from "#lib/test-bundles.js";
import {
    ADAPTIVE_RANGE_DEFAULT,
    drawPracticeBatch,
    fetchProblemsByIds,
    fetchTestProblems,
    nextGuestPracticeProblem,
    nextPracticeProblem,
    normalizePracticeHistory,
    practicePoolSize,
    RATING_RANGE,
    type PracticeMode,
    type PracticeResult,
    type PracticeSession,
    type PracticeSettings,
    type SessionFormat,
} from "#lib/trainer.js";
import { guestPracticeRepository, type GuestSession } from "#lib/guest-practice/repository.js";
import { GUEST_OFFLINE_USER_ID } from "#lib/offline/limits.js";
import type { OfflineRepository } from "#lib/offline/repository.js";
import {
    BROWSE_INTENT,
    type LocalSubmission,
    type OfflinePackageManifest,
    type OfflinePracticeProblem,
    type OfflineTestSyncState,
    type PracticeQuery,
} from "#lib/offline/types.js";

type Supabase = SupabaseClient<Database>;

export type TrainerLoadedSession = {
    row: PracticeSessionRow;
    localSubmissions: LocalSubmission[];
    draft?: { problemId: number; answer: string; selectedChoice: number | null } | null;
};

export type TrainerProblem = {
    problem: ProblemRow;
    progress: ProblemProgress | null;
    rating: ProblemRating | null;
};

export type TrainerSubmissionResult = {
    submissionId: number | null;
    operationId: string | null;
    clientKey?: string | null;
};

export type TrainerTestSubmissionInput = Omit<SubmissionInput, "source" | "sessionId">;

export type TrainerCapabilities = Readonly<{
    modes: Readonly<Record<PracticeMode, boolean>>;
    formats: Readonly<Record<SessionFormat, boolean>>;
    answer: boolean;
    skip: boolean;
    back: boolean;
    review: boolean;
    adaptive: boolean;
    settings: boolean;
    coach: boolean;
    discuss: boolean;
    sourceLinks: boolean;
    problemReports: boolean;
    serverHistory: boolean;
}>;

const ALL_MODES = Object.freeze({
    new: true,
    review: true,
    skipped: true,
    list: true,
    mixed: true,
}) satisfies Readonly<Record<PracticeMode, boolean>>;

const NEW_MODE_ONLY = Object.freeze({
    new: true,
    review: false,
    skipped: false,
    list: false,
    mixed: false,
}) satisfies Readonly<Record<PracticeMode, boolean>>;

export const ONLINE_TRAINER_CAPABILITIES: TrainerCapabilities = Object.freeze({
    modes: ALL_MODES,
    formats: Object.freeze({ practice: true, test: true }),
    answer: true,
    skip: true,
    back: true,
    review: true,
    adaptive: true,
    settings: true,
    coach: true,
    discuss: true,
    sourceLinks: true,
    problemReports: true,
    serverHistory: true,
});

export const OFFLINE_TRAINER_CAPABILITIES: TrainerCapabilities = Object.freeze({
    modes: ALL_MODES,
    formats: Object.freeze({ practice: true, test: true }),
    answer: true,
    skip: true,
    back: true,
    review: true,
    adaptive: true,
    settings: true,
    coach: false,
    discuss: false,
    sourceLinks: false,
    problemReports: false,
    serverHistory: false,
});

export const GUEST_TRAINER_CAPABILITIES: TrainerCapabilities = Object.freeze({
    modes: NEW_MODE_ONLY,
    formats: Object.freeze({ practice: true, test: true }),
    answer: true,
    skip: true,
    back: true,
    review: false,
    adaptive: false,
    settings: true,
    coach: true,
    discuss: false,
    sourceLinks: false,
    problemReports: false,
    serverHistory: false,
});

/**
 * The trainer's data boundary. Components choose one implementation once and
 * then speak only in domain operations; PostgREST never leaks into IndexedDB.
 */
export interface TrainerDataSource {
    readonly kind: "online" | "offline" | "guest";
    readonly capabilities: TrainerCapabilities;
    createSessionStore?(): PracticeSessionStore;
    queryProblems(input: {
        settings: PracticeSettings;
        session: PracticeSession;
        ratingCenter: number | null;
    }): Promise<PracticeResult>;
    drawBatch?(settings: PracticeSettings, session: PracticeSession, batchSize?: number): Promise<PracticeResult[]>;
    countMatches?(settings: PracticeSettings, session: PracticeSession, rating: number | null): Promise<number>;
    getProblem(problemId: number): Promise<TrainerProblem | null>;
    getEffectiveProgress(problemId: number): Promise<ProblemProgress | null>;
    getPlayerRating(): Promise<PlayerRating | null>;
    loadSession(): Promise<TrainerLoadedSession | null>;
    getSeriesOptions(): Promise<{ value: string; label: string }[]>;
    getSeriesDimensions(seriesId: number): Promise<SeriesDimensionRow[]>;
    getSeriesNumberLine(seriesId: number, scope?: { divisions: string[]; formats: string[] }): Promise<number>;
    getSeriesYearSpan(
        seriesId: number,
        scope?: { divisions: string[]; formats: string[] },
    ): Promise<SeriesYearSpan | null>;
    getSessionProblemIds(): Promise<number[]>;
    getOlderSubmission(beforeId: number | null): Promise<OlderSubmission | null>;
    getSessionHistory(): Promise<SessionHistoryEntry[]>;
    getTestProblems(testId: number): Promise<ProblemRow[]>;
    getTestContextBlocks?(testId: number): Promise<TestContextBlock[]>;
    getProblemsByIds(problemIds: number[]): Promise<ProblemRow[]>;
    recordTestSubmissions(inputs: TrainerTestSubmissionInput[]): Promise<void>;
    updateSettings(settings: PracticeSettings): Promise<void>;
    recordSubmission(input: SubmissionInput): Promise<TrainerSubmissionResult>;
    setCurrentProblem(problemId: number | null, elapsedMs: number): Promise<void>;
    saveAnswerDraft?(draft: { problemId: number; answer: string; selectedChoice: number | null } | null): Promise<void>;
    finishSession(): Promise<void>;
    /** Create a new test session in the active data source (online, guest, or offline). */
    createTestSession?(input: {
        name?: string | null;
        settings: PracticeSettings;
    }): Promise<{ sessionParam: string; row: PracticeSessionRow }>;
    /** Current explicit-sync state for a local offline test session. */
    getTestSyncState?(): Promise<OfflineTestSyncState | null>;
    /** Explicitly enqueue and sync this offline test session to the signed-in account. */
    syncTestSession?(): Promise<{ status: "synced" | "queued" | "auth-required" | "offline" | "failed"; message?: string }>;
    // Unified Review v1 surface (implemented for both online auth and offline v2).
    getDebriefs?(): Promise<ProblemDebrief[]>;
    getDebrief?(canonicalId: number): Promise<ProblemDebrief | null>;
    getBookmarkedProblemIds?(): Promise<number[]>;
    setBookmark?(canonicalId: number, bookmarked: boolean): Promise<ProblemDebrief>;
    scheduleRetry?(canonicalId: number, reason: RequeueReason | null, days?: number): Promise<ProblemDebrief>;
    saveDebriefNotes?(
        canonicalId: number,
        input: { bottleneck: Bottleneck | null; takeaway: string | null },
    ): Promise<ProblemDebrief>;
    graduateProblem?(canonicalId: number): Promise<boolean>;
    /** Advances only when authoritative sync state was applied locally. */
    syncVersion(): Promise<string | null>;
}

async function fetchGuestTrainerProblem(supabase: Supabase, problemId: number): Promise<TrainerProblem | null> {
    const { data, error } = await supabase
        .from("problems")
        .select(`*, ${TESTS_EMBED}`)
        .eq("id", problemId)
        .maybeSingle();
    if (error) throw error;
    const row = data as ProblemRow | null;
    return row ? { problem: row, progress: null, rating: null } : null;
}

export function createOnlineTrainerDataSource(input: {
    supabase: Supabase;
    userId: string | null;
    sessionParam: string;
}): TrainerDataSource {
    const { supabase, userId, sessionParam } = input;
    let loadedSession: PracticeSessionRow | null = null;
    let pointerWrite: Promise<void> = Promise.resolve();

    async function requireSession(): Promise<PracticeSessionRow> {
        if (loadedSession) return loadedSession;
        if (!userId) throw new Error("A signed-in user is required for a saved session");
        const row =
            sessionParam === "root"
                ? await getOrCreateRootSession(supabase, userId)
                : await fetchSession(supabase, Number(sessionParam));
        if (!row) throw new Error("Practice session not found");
        loadedSession = row;
        return row;
    }

    async function problem(problemId: number): Promise<TrainerProblem | null> {
        if (userId === null) return fetchGuestTrainerProblem(supabase, problemId);
        const rows = await fetchByIds(supabase, "problems", [problemId]);
        const row = rows[0] as ProblemRow | undefined;
        return row ? { problem: row, progress: row.progress ?? null, rating: row.rating ?? null } : null;
    }

    return {
        kind: "online",
        capabilities:
            userId === null
                ? {
                      ...ONLINE_TRAINER_CAPABILITIES,
                      review: false,
                      adaptive: false,
                      problemReports: false,
                  }
                : ONLINE_TRAINER_CAPABILITIES,
        queryProblems: ({ settings, session, ratingCenter }) =>
            userId === null
                ? nextGuestPracticeProblem(supabase, settings, session)
                : nextPracticeProblem(supabase, settings, session, ratingCenter),
        ...(userId !== null
            ? {
                  drawBatch: (settings: PracticeSettings, session: PracticeSession, batchSize?: number) =>
                      drawPracticeBatch(supabase, settings, session, batchSize),
                  countMatches: (settings: PracticeSettings, session: PracticeSession, rating: number | null) =>
                      practicePoolSize(supabase, settings, session, rating),
                  getDebriefs: () => fetchUserDebriefs(supabase, userId),
                  getDebrief: (canonicalId: number) => fetchProblemDebrief(supabase, userId, canonicalId),
                  getBookmarkedProblemIds: () => fetchBookmarkedProblemIds(supabase, userId),
                  setBookmark: (canonicalId: number, bookmarked: boolean) =>
                      setProblemBookmark(supabase, userId, canonicalId, bookmarked),
                  scheduleRetry: (canonicalId: number, reason: RequeueReason | null, days = DEFAULT_REQUEUE_DAYS) =>
                      schedulePracticeRetry(supabase, userId, canonicalId, reason, days),
                  saveDebriefNotes: (
                      canonicalId: number,
                      notes: { bottleneck: Bottleneck | null; takeaway: string | null },
                  ) =>
                      saveDebriefNotes(supabase, userId, {
                          problemId: canonicalId,
                          bottleneck: notes.bottleneck,
                          takeaway: notes.takeaway,
                      }),
                  graduateProblem: (canonicalId: number) => graduateRequeuedProblem(supabase, userId, canonicalId),
              }
            : {}),
        getProblem: problem,
        async getEffectiveProgress(problemId) {
            return (await problem(problemId))?.progress ?? null;
        },
        getPlayerRating: () => (userId ? fetchPlayerRating(supabase, userId) : Promise.resolve(null)),
        async loadSession() {
            if (!userId) return null;
            return { row: await requireSession(), localSubmissions: [] };
        },
        async getSeriesOptions() {
            return (await fetchAllSeries(supabase)).map((series) => ({
                value: String(series.id),
                label: series.name,
            }));
        },
        getSeriesDimensions: (seriesId) => fetchSeriesDimensions(supabase, seriesId),
        getSeriesNumberLine: (seriesId, scope) => fetchSeriesNumberLine(supabase, seriesId, scope),
        getSeriesYearSpan: (seriesId, scope) => fetchSeriesYearSpan(supabase, seriesId, scope),
        async getSessionProblemIds() {
            if (!userId) return [];
            return fetchSessionProblemIds(supabase, (await requireSession()).id);
        },
        async getOlderSubmission(beforeId) {
            if (!userId) return null;
            return fetchOlderSubmission(supabase, (await requireSession()).id, beforeId);
        },
        async getSessionHistory() {
            if (!userId) return [];
            return fetchSessionHistory(supabase, (await requireSession()).id);
        },
        getTestProblems: (testId) => fetchTestProblems(supabase, testId),
        getTestContextBlocks: (testId) => fetchTestContextBlocks(supabase, testId),
        getProblemsByIds: (problemIds) => fetchProblemsByIds(supabase, problemIds),
        async recordTestSubmissions(inputs) {
            if (!userId || inputs.length === 0) return;
            const session = await requireSession();
            const { error } = await supabase.from("submissions").insert(
                inputs.map((entry) => ({
                    user_id: userId,
                    problem_id: entry.problemId,
                    selected_choice: entry.selectedChoice,
                    answer: entry.answer ?? null,
                    is_correct: entry.isCorrect,
                    skipped: entry.skipped,
                    flagged: entry.flagged,
                    elapsed_ms: clampElapsedMs(entry.elapsedMs),
                    tries_used: entry.triesUsed ?? 0,
                    hints_used: entry.hintsUsed ?? 0,
                    assisted: Boolean(entry.assisted || (entry.hintsUsed ?? 0) > 0),
                    target_ms: entry.targetMs ?? null,
                    source: "test",
                    session_id: session.id,
                })),
            );
            if (error && error.code !== "23505") throw error;
        },
        async updateSettings(settings) {
            await updateSessionSettings(supabase, (await requireSession()).id, settings);
        },
        async recordSubmission(submission) {
            if (!userId) return { submissionId: null, operationId: null };
            return {
                submissionId: await recordOnlineSubmission(supabase, userId, submission),
                operationId: null,
            };
        },
        setCurrentProblem(problemId, elapsedMs) {
            const run = async () => {
                await setOnlineCurrentProblem(supabase, (await requireSession()).id, problemId, elapsedMs);
            };
            const next = pointerWrite.then(run, run);
            pointerWrite = next.catch(() => {});
            return next;
        },
        async finishSession() {
            await endSession(supabase, (await requireSession()).id);
        },
        ...(userId !== null
            ? {
                  async createTestSession(createInput: { name?: string | null; settings: PracticeSettings }) {
                      const row = await startSession(supabase, userId, createInput);
                      return { sessionParam: String(row.id), row };
                  },
              }
            : {}),
        async syncVersion() {
            return null;
        },
    };
}

function guestSessionRow(session: GuestSession): PracticeSessionRow {
    return {
        id: session.id,
        user_id: "guest",
        name: session.name,
        status: session.status,
        settings: session.settings as PracticeSessionRow["settings"],
        is_root: false,
        preset_key: null,
        goal_id: null,
        is_ephemeral: false,
        started_at: session.started_at,
        ended_at: session.ended_at,
        last_active_at: session.started_at,
        current_problem_id: session.current_problem_id,
        current_elapsed_ms: session.current_elapsed_ms,
        current_position: 0,
        times_seen: session.times_seen,
        times_reviewed: session.times_reviewed,
        times_correct: session.times_correct,
        times_skipped: session.times_skipped,
        total_time_ms: session.total_time_ms,
    } as PracticeSessionRow;
}

/** Public catalog reads with browser-local guest persistence; never writes Supabase. */
export function createGuestTrainerDataSource(input: { supabase: Supabase; sessionId: number }): TrainerDataSource {
    const repository = guestPracticeRepository();
    const { supabase, sessionId } = input;
    const session = async () => {
        const value = await (await repository).session(sessionId);
        if (!value) throw new Error("Guest practice session not found on this device.");
        return value;
    };
    return {
        kind: "guest",
        capabilities: GUEST_TRAINER_CAPABILITIES,
        queryProblems: ({ settings, session }) => nextGuestPracticeProblem(supabase, settings, session),
        getProblem: (problemId) => fetchGuestTrainerProblem(supabase, problemId),
        async getEffectiveProgress() {
            return null;
        },
        async getPlayerRating() {
            return null;
        },
        async loadSession() {
            const attempts = await (await repository).attempts(sessionId);
            const saved = await session();
            return {
                row: guestSessionRow(saved),
                localSubmissions: attempts.map((entry) => ({ canonicalId: entry.canonicalId })) as LocalSubmission[],
                draft: saved.draft,
            };
        },
        async getSeriesOptions() {
            return (await fetchAllSeries(supabase)).map((entry) => ({ value: String(entry.id), label: entry.name }));
        },
        getSeriesDimensions: (id) => fetchSeriesDimensions(supabase, id),
        getSeriesNumberLine: (id, scope) => fetchSeriesNumberLine(supabase, id, scope),
        getSeriesYearSpan: (id, scope) => fetchSeriesYearSpan(supabase, id, scope),
        async getSessionProblemIds() {
            return (await (await repository).attempts(sessionId)).map((entry) => entry.canonicalId);
        },
        async getOlderSubmission() {
            return null;
        },
        async getSessionHistory() {
            const attempts = await (await repository).attempts(sessionId);
            if (attempts.length === 0) return [];
            const problemIds = [...new Set(attempts.map((a) => a.canonicalId))];
            const problems = await fetchProblemsByIds(supabase, problemIds);
            const byId = new Map(problems.map((p) => [p.id, p]));
            const entries: SessionHistoryEntry[] = [];
            for (const attempt of attempts) {
                const prob = byId.get(attempt.canonicalId);
                if (!prob) continue;
                entries.push({
                    problem: prob,
                    progress: null,
                    source: attempt.source ?? "test",
                    selectedChoice: attempt.selectedChoice,
                    answer: attempt.answer ?? "",
                    isCorrect: attempt.isCorrect,
                    skipped: attempt.skipped,
                    flagged: attempt.flagged,
                    elapsedMs: attempt.elapsedMs,
                });
            }
            return entries;
        },
        getTestProblems: (testId) => fetchTestProblems(supabase, testId),
        getTestContextBlocks: (testId) => fetchTestContextBlocks(supabase, testId),
        getProblemsByIds: (problemIds) => fetchProblemsByIds(supabase, problemIds),
        async recordTestSubmissions(inputs) {
            if (inputs.length === 0) return;
            await (await repository).recordTestSubmissions(sessionId, inputs);
        },
        async createTestSession(createInput) {
            const created = await (await repository).create(createInput);
            return { sessionParam: `guest:${created.id}`, row: guestSessionRow(created) };
        },
        async updateSettings(settings) {
            await (await repository).update(sessionId, { settings });
        },
        async recordSubmission(input) {
            await (
                await repository
            ).record({
                sessionId,
                canonicalId: input.problemId,
                selectedChoice: input.selectedChoice,
                answer: input.answer ?? "",
                isCorrect: input.isCorrect,
                skipped: input.skipped,
                flagged: input.flagged,
                elapsedMs: clampElapsedMs(input.elapsedMs),
                triesUsed: input.triesUsed ?? 0,
                createdAt: new Date().toISOString(),
            });
            return { submissionId: null, operationId: null };
        },
        async setCurrentProblem(problemId, elapsedMs) {
            await (
                await repository
            ).update(sessionId, {
                current_problem_id: problemId,
                current_elapsed_ms: Math.max(0, Math.round(elapsedMs)),
            });
        },
        async saveAnswerDraft(draft) {
            await (await repository).update(sessionId, { draft });
        },
        async finishSession() {
            await (await repository).update(sessionId, { status: "ended", ended_at: new Date().toISOString() });
        },
        async syncVersion() {
            return null;
        },
    };
}

function manualRatingBand(difficulty: [number, number]): [number, number] | null {
    const lo = Math.max(difficulty[0], RATING_RANGE[0]);
    const hi = Math.min(difficulty[1], RATING_RANGE[1]);
    if (difficulty[1] < RATING_RANGE[0] || lo > hi) return null;
    return lo <= RATING_RANGE[0] && hi >= RATING_RANGE[1] ? null : [lo, hi];
}

/** Convert normalized downloaded data into the row shape the trainer renders. */
export function offlineProblemRow(entry: OfflinePracticeProblem): ProblemRow {
    const source = entry.problem;
    const placement = entry.placements[0] ?? null;
    return {
        id: entry.canonicalId,
        canonical_id: null,
        sync_key: null,
        test_id: placement?.testId ?? null,
        n: placement?.problemNumber ?? 0,
        statement: source.statement,
        topic: source.topic,
        choices: source.choices,
        answer_index: source.answerIndex,
        answer_status: source.answerStatus,
        official_solutions: source.officialSolutions,
        verified: source.verified,
        is_computational: source.isComputational,
        response_kind: source.responseKind,
        aops_id: source.aopsId,
        tags: source.tags,
        quality: source.quality,
        notes: source.notes,
        source_links: null,
        standalone: source.standalone ?? true,
        coupling_kind: source.couplingKind ?? null,
        bundle_key: source.bundleKey ?? null,
        built_at: source.builtAt,
        tests: placement?.test
            ? {
                  name: placement.test.name,
                  series_id: placement.test.seriesId,
                  series: placement.series ? { name: placement.series.name } : null,
                  aops_category_id: placement.test.aopsCategoryId,
                  division: placement.test.division,
                  format: placement.test.format,
                  coupling_mode: placement.test.couplingMode ?? null,
              }
            : null,
        progress: entry.progress,
        rating: entry.rating
            ? { rating: entry.rating.rating, rd: entry.rating.rd, attempts: entry.rating.attempts }
            : null,
    };
}

function buildOfflinePracticeQuery(input: {
    userId: string;
    manifests: OfflinePackageManifest[];
    settings: PracticeSettings;
    session: PracticeSession;
    ratingCenter: number | null;
    limit: number;
}): PracticeQuery {
    const normalized = normalizePracticeHistory(input.settings);
    const adaptive = normalized.adaptive ?? true;
    const range = normalized.adaptiveRange ?? ADAPTIVE_RANGE_DEFAULT;
    const lastSubmissionCutoff =
        normalized.lastSubmissionDays != null
            ? new Date(Date.now() - normalized.lastSubmissionDays * 86_400_000).toISOString()
            : null;
    const seed = `${input.manifests.map((item) => item.packageRevision).join(":")}:${input.session.drawIndex}`;
    const orderKind =
        normalized.historyOrder === "oldest"
            ? "oldest"
            : adaptive && input.ratingCenter != null
              ? "nearest-rating"
              : "seeded-random";

    return {
        version: 2,
        intent: "practice",
        userId: input.userId,
        packageIds: input.manifests.map((item) => item.packageId),
        filters: {
            topic: [...normalized.topic],
            tags: expandTagFlat(normalized.tags ?? []),
            tagGroups: expandTagGroups(normalized.tags ?? []),
            tagMatch: normalized.tagMatch ?? "any",
            seriesIds: [...(normalized.seriesIds ?? [])],
            seriesScopes: Object.fromEntries(
                Object.entries(normalized.seriesScopes ?? {}).map(([id, scope]) => [
                    id,
                    {
                        divisions: [...scope.divisions],
                        formats: [...scope.formats],
                        ...(scope.problemNumbers
                            ? {
                                  problemNumbers: [scope.problemNumbers[0], scope.problemNumbers[1]] as [number, number],
                              }
                            : {}),
                        ...(scope.yearRange
                            ? {
                                  yearRange: [scope.yearRange[0], scope.yearRange[1]] as [number, number],
                              }
                            : {}),
                    },
                ]),
            ),
            ratingBand:
                adaptive && input.ratingCenter != null
                    ? ([input.ratingCenter - range, input.ratingCenter + range] as [number, number])
                    : adaptive
                      ? null
                      : manualRatingBand(normalized.difficulty),
            verifiedOnly: normalized.verifiedOnly,
            computational: normalized.computational,
            answerAvailability: normalized.answerAvailability ?? "with",
            solutionAvailability: normalized.solutionAvailability ?? "any",
            timesSeen: normalized.timesSeen ?? null,
            timesReviewed: normalized.timesReviewed ?? null,
            timesCorrect: normalized.timesCorrect ?? null,
            timesSkipped: normalized.timesSkipped ?? null,
            lastSubmissionCutoff,
            lastSubmissionWindow: normalized.lastSubmissionWindow ?? "outside",
            lastOutcome: normalized.lastOutcome ?? "any",
        },
        excludeCanonicalIds: [...input.session.shownIds],
        order: {
            kind: orderKind,
            seed,
            ratingCenter: orderKind === "nearest-rating" ? input.ratingCenter : null,
        },
        limit: input.limit,
    };
}

/**
 * Full Offline v2 Practice + Review data source backed by IndexedDB packages
 * and the v2 outbox. Mirrors Online Practice v2 across all downloaded packages.
 */
export function createDownloadedTrainerDataSource(input: {
    repository: OfflineRepository;
    manifests: OfflinePackageManifest[];
    sessionId?: number | null;
    accountLabel?: string | null;
}): TrainerDataSource {
    const { repository, manifests } = input;
    const activeTestSessionId = input.sessionId ?? null;
    const manifest = manifests[0];
    if (!manifest) throw new Error("No downloaded practice is ready.");
    const userId = manifest.userId;
    const packageIds = manifests.map((item) => item.packageId);
    const manifestsById = new Map(manifests.map((item) => [item.packageId, item]));
    let catalogPlacements: OfflinePracticeProblem["placements"] | null = null;

    async function placements() {
        if (catalogPlacements) return catalogPlacements;
        const result = await repository.browseProblems({
            version: 2,
            intent: BROWSE_INTENT,
            userId,
            packageIds,
            filters: {},
            offset: 0,
            limit: Number.MAX_SAFE_INTEGER,
        });
        catalogPlacements = result.status === "ok" ? result.problems.map((item) => item.placement) : [];
        return catalogPlacements;
    }

    async function entry(problemId: number): Promise<OfflinePracticeProblem | null> {
        return repository.getProblem({
            userId,
            packageIds,
            canonicalId: problemId,
        });
    }

    async function resolveSourceManifest(problemId?: number): Promise<OfflinePackageManifest> {
        if (problemId != null) {
            const found = await entry(problemId);
            const sourceId = found?.sourcePackageIds[0];
            if (sourceId) return manifestsById.get(sourceId) ?? manifest;
        }
        return manifest;
    }

    return {
        kind: "offline",
        capabilities: OFFLINE_TRAINER_CAPABILITIES,
        createSessionStore: () => createOfflinePracticeSessionStore({ repository, userId }),
        async queryProblems({ settings, session, ratingCenter }) {
            if (settings.format === "test") {
                throw new Error("Mock tests are online-only.");
            }
            const query = buildOfflinePracticeQuery({
                userId,
                manifests,
                settings,
                session,
                ratingCenter,
                limit: 1,
            });
            const result = await repository.queryProblems(query);
            if (result.status !== "ok") {
                if (result.status === "not_downloaded") {
                    throw new Error("Those filters include content that was not downloaded.");
                }
                if (result.status === "package_unavailable") {
                    throw new Error("This download is not ready for offline practice.");
                }
                return { problem: null, source: "practice", progress: null };
            }
            const selected = result.problems[0]!;
            return {
                problem: offlineProblemRow(selected),
                source: "practice",
                progress: selected.progress,
            };
        },
        async drawBatch(settings, session, batchSize = 5) {
            if (settings.format === "test") return [];
            const rating = await repository.getPlayerRating(userId);
            const query = buildOfflinePracticeQuery({
                userId,
                manifests,
                settings,
                session,
                ratingCenter: rating?.rating ?? null,
                limit: batchSize,
            });
            const result = await repository.queryProblems(query);
            if (result.status !== "ok") return [];
            return result.problems.map((selected) => ({
                problem: offlineProblemRow(selected),
                source: "practice" as const,
                progress: selected.progress,
            }));
        },
        async countMatches(settings, session, ratingCenter) {
            if (settings.format === "test") return 0;
            const query = buildOfflinePracticeQuery({
                userId,
                manifests,
                settings,
                session,
                ratingCenter,
                limit: 0,
            });
            const result = await repository.queryProblems(query);
            return result.status === "ok" ? result.availableCount : 0;
        },
        async getProblem(problemId) {
            const found = await entry(problemId);
            return found
                ? {
                      problem: offlineProblemRow(found),
                      progress: found.progress,
                      rating: found.rating
                          ? {
                                rating: found.rating.rating,
                                rd: found.rating.rd,
                                attempts: found.rating.attempts,
                            }
                          : null,
                  }
                : null;
        },
        async getEffectiveProgress(problemId) {
            return (await entry(problemId))?.progress ?? null;
        },
        getPlayerRating: () => repository.getPlayerRating(userId),
        async loadSession() {
            if (activeTestSessionId == null) return null;
            const record = await repository.getSession(userId, activeTestSessionId);
            if (!record) return null;
            const localSubmissions = await repository.getTestSessionSubmissions(userId, activeTestSessionId);
            return { row: record.row, localSubmissions };
        },
        async getSeriesOptions() {
            const found = new Map<string, string>();
            for (const placement of await placements()) {
                if (placement.series) {
                    found.set(String(placement.series.id), placement.series.name);
                }
            }
            return [...found]
                .map(([value, label]) => ({ value, label }))
                .sort((a, b) => a.label.localeCompare(b.label));
        },
        async getSeriesDimensions(seriesId) {
            return (await placements())
                .filter((placement) => placement.series?.id === seriesId)
                .map((placement) => ({
                    division: placement.test?.division ?? null,
                    division_order: null,
                    format: placement.test?.format ?? null,
                    format_order: null,
                }));
        },
        async getSeriesNumberLine(seriesId, scope) {
            let max = -1;
            for (const placement of await placements()) {
                if (placement.series?.id !== seriesId) continue;
                if (
                    scope?.divisions.length &&
                    (!placement.test?.division || !scope.divisions.includes(placement.test.division))
                ) {
                    continue;
                }
                if (
                    scope?.formats.length &&
                    (!placement.test?.format || !scope.formats.includes(placement.test.format))
                ) {
                    continue;
                }
                if (placement.problemNumber > max) max = placement.problemNumber;
            }
            return max >= 0 ? max + 1 : 0;
        },
        async getSeriesYearSpan(seriesId, scope) {
            let min = Number.POSITIVE_INFINITY;
            let max = Number.NEGATIVE_INFINITY;
            for (const placement of await placements()) {
                if (placement.series?.id !== seriesId) continue;
                if (
                    scope?.divisions.length &&
                    (!placement.test?.division || !scope.divisions.includes(placement.test.division))
                ) {
                    continue;
                }
                if (
                    scope?.formats.length &&
                    (!placement.test?.format || !scope.formats.includes(placement.test.format))
                ) {
                    continue;
                }
                const year = placement.test?.year;
                if (typeof year !== "number" || !Number.isInteger(year)) continue;
                if (year < min) min = year;
                if (year > max) max = year;
            }
            if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
            return { min, max };
        },
        async getSessionProblemIds() {
            return [];
        },
        async getOlderSubmission() {
            return null;
        },
        async getSessionHistory() {
            if (activeTestSessionId == null) return [];
            const subs = await repository.getTestSessionSubmissions(userId, activeTestSessionId);
            if (subs.length === 0) return [];
            const problemIds = [...new Set(subs.map((s) => s.canonicalId))];
            const loaded = await repository.getProblemsByIds({ userId, packageIds, problemIds });
            const byId = new Map<number, ProblemRow>();
            for (const item of loaded) {
                const row = offlineProblemRow(item);
                byId.set(item.canonicalId, row);
                for (const pl of item.placements) byId.set(pl.placementId, row);
            }
            const entries: SessionHistoryEntry[] = [];
            for (const sub of subs) {
                const prob = byId.get(sub.canonicalId);
                if (!prob) continue;
                entries.push({
                    problem: prob,
                    progress: prob.progress ?? null,
                    source: sub.source,
                    selectedChoice: sub.selectedChoice,
                    answer: sub.answer ?? "",
                    isCorrect: sub.isCorrect,
                    skipped: sub.skipped,
                    flagged: sub.flagged,
                    elapsedMs: sub.elapsedMs,
                });
            }
            return entries;
        },
        async getTestProblems(testId) {
            const rows = await repository.getTestProblems({ userId, packageIds, testId });
            return rows.map((entry) => {
                const row = offlineProblemRow(entry);
                const pl = entry.placements[0];
                if (pl && pl.placementId !== entry.canonicalId) {
                    return { ...row, id: pl.placementId, canonical_id: entry.canonicalId };
                }
                return row;
            });
        },
        async getTestContextBlocks(testId) {
            const blocks = await repository.getTestContextBlocks({ userId, packageIds, testId });
            return blocks.map((b) => ({
                key: b.key,
                title: b.title,
                body: b.body,
                applies_from_n: b.appliesFromN,
                applies_to_n: b.appliesToN,
                bundle_key: b.bundleKey,
            }));
        },
        async getProblemsByIds(problemIds) {
            const rows = await repository.getProblemsByIds({ userId, packageIds, problemIds });
            return rows.map(offlineProblemRow);
        },
        async recordTestSubmissions(inputs) {
            if (activeTestSessionId == null || inputs.length === 0) return;
            const loaded = await repository.getProblemsByIds({
                userId,
                packageIds,
                problemIds: inputs.map((item) => item.problemId),
            });
            const canonicalById = new Map<number, number>();
            for (const item of loaded) {
                canonicalById.set(item.canonicalId, item.canonicalId);
                for (const pl of item.placements) canonicalById.set(pl.placementId, item.canonicalId);
            }
            await repository.recordTestSessionSubmissions(
                userId,
                activeTestSessionId,
                inputs.map((item) => ({
                    canonicalId: canonicalById.get(item.problemId) ?? item.problemId,
                    selectedChoice: item.selectedChoice,
                    answer: item.answer ?? null,
                    isCorrect: item.isCorrect,
                    skipped: item.skipped,
                    flagged: item.flagged,
                    elapsedMs: clampElapsedMs(item.elapsedMs),
                    triesUsed: item.triesUsed ?? 0,
                    hintsUsed: item.hintsUsed ?? 0,
                    assisted: Boolean(item.assisted || (item.hintsUsed ?? 0) > 0),
                    targetMs: item.targetMs ?? null,
                })),
            );
        },
        async updateSettings(nextSettings) {
            if (activeTestSessionId != null) {
                await repository.updateTestSessionSettings(userId, activeTestSessionId, nextSettings);
            }
        },
        async recordSubmission(submission) {
            const source = await resolveSourceManifest(submission.problemId);
            const sessionRef =
                submission.sessionId != null ? await repository.getSessionRef(userId, submission.sessionId) : null;
            const recorded = await repository.recordSubmission({
                userId,
                packageId: source.packageId,
                checkoutId: source.checkoutId,
                sessionId: submission.sessionId,
                sessionRef,
                canonicalId: submission.problemId,
                selectedChoice: submission.selectedChoice,
                answer: submission.answer ?? null,
                isCorrect: submission.isCorrect,
                skipped: submission.skipped,
                flagged: submission.flagged,
                elapsedMs: clampElapsedMs(submission.elapsedMs),
                triesUsed: submission.triesUsed ?? 0,
                hintsUsed: submission.hintsUsed ?? 0,
                assisted: Boolean(submission.assisted || (submission.hintsUsed ?? 0) > 0),
                targetMs: submission.targetMs ?? null,
                source: submission.source === "review" ? "review" : "practice",
            });
            return {
                submissionId: null,
                operationId: recorded.operationId,
                clientKey: recorded.clientKey,
            };
        },
        async setCurrentProblem() {},
        async finishSession() {
            if (activeTestSessionId != null) {
                await repository.finishTestSession(userId, activeTestSessionId);
            }
        },
        async createTestSession(createInput) {
            const created = await repository.createTestSession(userId, {
                name: createInput.name,
                settings: createInput.settings,
                packageId: manifest.packageId,
                checkoutId: manifest.checkoutId,
            });
            return { sessionParam: String(created.sessionId), row: created.row };
        },
        async getTestSyncState() {
            if (activeTestSessionId == null || userId === GUEST_OFFLINE_USER_ID) return null;
            const session = await repository.getSession(userId, activeTestSessionId);
            if (!session) return null;
            if (session.testSyncState) return session.testSyncState;
            return session.serverSessionId != null ? "synced" : "local";
        },
        async syncTestSession() {
            if (activeTestSessionId == null) return { status: "failed", message: "No active test session." };
            if (userId === GUEST_OFFLINE_USER_ID) {
                return { status: "auth-required", message: "Sign in to sync tests to an account." };
            }
            if (typeof navigator !== "undefined" && !navigator.onLine) {
                return { status: "offline", message: "Connect to the internet to sync this test." };
            }
            await repository.enqueueTestSessionSync(userId, activeTestSessionId);
            const { triggerOfflineSyncNow } = await import("#lib/offline/sync.js");
            const result = await triggerOfflineSyncNow({
                userId,
                label: input.accountLabel ?? null,
            });
            if (result.state === "auth-required") {
                return { status: "auth-required", message: "Sign in again to sync this test." };
            }
            if (result.state === "failed" || result.state === "retrying") {
                return { status: "failed", message: result.message };
            }
            if (result.state === "owner-mismatch") {
                return { status: "failed", message: "Offline data belongs to another account." };
            }
            const updated = await repository.getSession(userId, activeTestSessionId);
            if (updated?.testSyncState === "synced") {
                return { status: "synced" };
            }
            return { status: "queued" };
        },
        // Review v1 (offline)
        getDebriefs: () => repository.listDebriefs(userId),
        getDebrief: (canonicalId) => repository.getDebrief(userId, canonicalId),
        async getBookmarkedProblemIds() {
            const debriefs = await repository.listDebriefs(userId);
            return debriefs.filter((d) => d.bookmarked).map((d) => d.problem_id);
        },
        setBookmark: (canonicalId, bookmarked) => repository.setBookmark(userId, canonicalId, bookmarked),
        scheduleRetry: (canonicalId, reason, days = DEFAULT_REQUEUE_DAYS) =>
            repository.scheduleRetry(userId, canonicalId, reason ? requeueDateFromDays(days) : null, reason),
        saveDebriefNotes: (canonicalId, notes) => repository.saveDebriefNotes(userId, canonicalId, notes),
        graduateProblem: (canonicalId) => repository.graduateProblem(userId, canonicalId),
        async syncVersion() {
            const current = await repository.listPackages(userId);
            return (
                current
                    .filter((item) => packageIds.includes(item.packageId))
                    .map((item) => item.lastSyncedAt ?? "")
                    .sort()
                    .at(-1) || null
            );
        },
    };
}
