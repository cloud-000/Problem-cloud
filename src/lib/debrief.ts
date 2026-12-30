import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import {
    CANONICAL_STATE_SELECT,
    PROGRESS_SELECT,
    RATING_SELECT,
    TESTS_EMBED,
    normalizeEmbeds,
    type ProblemRow,
} from "#lib/library.js";
import { fetchRecentSubmissions, type RecentSubmissionRow } from "#lib/progress.js";
import { isSlowSolve, resolveTargetPace, type PaceProblemInput } from "#lib/pacing.js";
export { PROBLEM_STATUS_LABELS, deriveProblemStatus, type ProblemStatus } from "#lib/problem-status.js";

type Supabase = SupabaseClient<Database>;

export type Bottleneck =
    "clean" | "slow_approach" | "missed_insight" | "missing_technique" | "algebra_slip" | "misread" | "time_out";

export type RequeueReason = "missed" | "skipped" | "slow" | "hinted" | "manual";

export type BottleneckOption = {
    readonly value: Bottleneck;
    readonly label: string;
    readonly hint: string;
};

export const BOTTLENECK_OPTIONS: readonly BottleneckOption[] = [
    { value: "slow_approach", label: "Slow approach", hint: "Solved it, but took a messy or bashy path" },
    { value: "missed_insight", label: "Missed insight", hint: "Knew the tools, didn't spot the key observation" },
    { value: "missing_technique", label: "Missing technique", hint: "Didn't know the theorem or method" },
    { value: "algebra_slip", label: "Algebra / careless", hint: "Right idea, lost to arithmetic or casework" },
    { value: "misread", label: "Misread", hint: "Missed a condition or what was asked" },
    { value: "time_out", label: "Ran out of time", hint: "Bailed or hit the clock before finishing" },
];

export const BOTTLENECK_LABELS: Record<Bottleneck, string> = {
    clean: "Clean",
    slow_approach: "Slow approach",
    missed_insight: "Missed insight",
    missing_technique: "Missing technique",
    algebra_slip: "Algebra / careless",
    misread: "Misread",
    time_out: "Ran out of time",
};

export const REQUEUE_REASON_LABELS: Record<RequeueReason, string> = {
    missed: "Missed",
    skipped: "Skipped",
    slow: "Slow solve",
    hinted: "Used hints",
    manual: "Marked",
};

export const DEFAULT_REQUEUE_DAYS = 5;
export const REQUEUE_PRESET_DAYS = [1, 3, 5, 7, 14] as const;

export type ProblemDebrief = {
    user_id: string;
    problem_id: number;
    bottleneck: Bottleneck | null;
    takeaway: string | null;
    requeue_after: string | null;
    requeue_reason: RequeueReason | null;
    bookmarked?: boolean;
    last_debriefed_at: string | null;
    created_at: string;
    updated_at: string;
};

export type DebriefAttempt = {
    isCorrect: boolean | null;
    skipped: boolean;
    elapsedMs: number | null;
    hintsUsed?: number | null;
    triesUsed?: number | null;
    targetMs?: number | null;
};

export type AttemptClassification = {
    targetSeconds: number;
    hintsUsed: number;
    triesUsed: number;
    isMissed: boolean;
    isSkipped: boolean;
    isSlow: boolean;
    isHinted: boolean;
    /** True when the attempt missed, skipped/revealed, used hints, or took multiple tries. */
    shouldAutoQueue: boolean;
    /** True when solved cold on the first try, but slower than target pace (>=1.5x). */
    shouldSuggestRequeue: boolean;
    needsAttention: boolean;
    defaultReason: RequeueReason | null;
    suggestedBottleneck: Bottleneck | null;
    suggestedRequeueDays: number | null;
    shouldAutoGraduate: boolean;
};

export function canonicalProblemId(problem: { id: number; canonical_id?: number | null }): number {
    return problem.canonical_id ?? problem.id;
}

/**
 * Classify one attempt against target pace, outcome, tries, and hint usage.
 * Drives unified auto-queue (5d), slow-solve requeue suggestions, debrief
 * defaults, and automatic graduation out of the blind Re-solve Queue.
 */
export function classifyAttempt(attempt: DebriefAttempt, problem: PaceProblemInput): AttemptClassification {
    const targetSeconds =
        attempt.targetMs != null && attempt.targetMs > 0
            ? Math.round(attempt.targetMs / 1000)
            : resolveTargetPace(problem).seconds;
    const hintsUsed = Math.max(0, Math.round(attempt.hintsUsed ?? 0));
    const triesUsed = Math.max(0, Math.round(attempt.triesUsed ?? 0));
    const isSkipped = Boolean(attempt.skipped);
    const isMissed = !isSkipped && attempt.isCorrect === false;
    const isHinted = hintsUsed > 0;
    const isMultiTry = !isSkipped && attempt.isCorrect === true && triesUsed > 0;
    const isSlow =
        !isSkipped &&
        attempt.elapsedMs != null &&
        attempt.elapsedMs > 0 &&
        isSlowSolve(attempt.elapsedMs, targetSeconds);

    const shouldAutoQueue = isMissed || isSkipped || isHinted || isMultiTry;
    const shouldSuggestRequeue = !shouldAutoQueue && attempt.isCorrect === true && isSlow;
    const needsAttention = shouldAutoQueue || shouldSuggestRequeue;

    const defaultReason: RequeueReason | null =
        isMissed || isMultiTry ? "missed" : isSkipped ? "skipped" : isHinted ? "hinted" : isSlow ? "slow" : null;

    const suggestedBottleneck: Bottleneck | null =
        isSlow && attempt.isCorrect === true && !isHinted ? "slow_approach" : null;

    const suggestedRequeueDays: number | null = needsAttention ? DEFAULT_REQUEUE_DAYS : null;

    const shouldAutoGraduate = !isSkipped && attempt.isCorrect === true && !isHinted && triesUsed === 0 && !isSlow;

    return {
        targetSeconds,
        hintsUsed,
        triesUsed,
        isMissed,
        isSkipped,
        isSlow,
        isHinted,
        shouldAutoQueue,
        shouldSuggestRequeue,
        needsAttention,
        defaultReason,
        suggestedBottleneck,
        suggestedRequeueDays,
        shouldAutoGraduate,
    };
}

export function requeueDateFromDays(days: number, now = Date.now()): string {
    return new Date(now + Math.max(0, days) * 86_400_000).toISOString();
}

export type RequeueState = "due" | "upcoming" | "none";

export function requeueStateFor(requeueAfter: string | null | undefined, now = Date.now()): RequeueState {
    if (!requeueAfter) return "none";
    const ts = new Date(requeueAfter).getTime();
    if (!Number.isFinite(ts)) return "none";
    return ts <= now ? "due" : "upcoming";
}

export function countDueReviewDebriefs(
    debriefs: readonly Pick<ProblemDebrief, "requeue_after">[],
    now = Date.now(),
): number {
    let count = 0;
    for (const debrief of debriefs) {
        if (debrief.requeue_after != null && Date.parse(debrief.requeue_after) <= now) {
            count += 1;
        }
    }
    return count;
}

export function dueReviewProblemIds(
    debriefs: readonly Pick<ProblemDebrief, "problem_id" | "requeue_after">[],
    now = Date.now(),
): number[] {
    const due = debriefs
        .filter(
            (debrief): debrief is { problem_id: number; requeue_after: string } =>
                debrief.requeue_after != null && Date.parse(debrief.requeue_after) <= now,
        )
        .sort((a, b) => Date.parse(a.requeue_after) - Date.parse(b.requeue_after) || a.problem_id - b.problem_id);
    const seen = new Set<number>();
    const ids: number[] = [];
    for (const item of due) {
        if (seen.has(item.problem_id)) continue;
        seen.add(item.problem_id);
        ids.push(item.problem_id);
    }
    return ids;
}

export type LogProblemRow = ProblemRow & {
    has_solution?: boolean;
    summaryOnly?: boolean;
};

export type SubmissionWithPace = Omit<RecentSubmissionRow, "problems"> & {
    problems: LogProblemRow | null;
    hints_used?: number | null;
    target_ms?: number | null;
};

export type ProblemLogItem = {
    canonicalId: number;
    problem: LogProblemRow;
    /** Chronological (oldest -> newest). */
    attempts: SubmissionWithPace[];
    latestSubmission: SubmissionWithPace | null;
    latestClassification: AttemptClassification | null;
    debrief: ProblemDebrief | null;
    requeueState: RequeueState;
    bestCorrectTimeMs: number | null;
    hasSlowAttempt: boolean;
    hasMissedAttempt: boolean;
    hasHintedAttempt: boolean;
};

export type ReviewQueues = {
    dueResolve: ProblemLogItem[];
    upcomingResolve: ProblemLogItem[];
};

export function groupSubmissionsByProblem(
    submissions: SubmissionWithPace[],
    debriefs: ProblemDebrief[],
    extraProblems: ReadonlyMap<number, LogProblemRow> = new Map(),
    now = Date.now(),
): ProblemLogItem[] {
    const debriefByCanonical = new Map<number, ProblemDebrief>(debriefs.map((d) => [d.problem_id, d]));

    const grouped = new Map<number, { problem: LogProblemRow; attempts: SubmissionWithPace[] }>();

    for (const sub of submissions) {
        const prob = sub.problems;
        if (!prob) continue;
        const cid = canonicalProblemId(prob);
        const existing = grouped.get(cid);
        if (existing) {
            existing.attempts.push(sub);
        } else {
            grouped.set(cid, { problem: prob, attempts: [sub] });
        }
    }

    // Ensure queued debriefs whose submissions fell outside the recent slice
    // still surface in the Review Queue when their problem row was fetched.
    for (const debrief of debriefs) {
        if (grouped.has(debrief.problem_id)) continue;
        const prob = extraProblems.get(debrief.problem_id);
        if (!prob) continue;
        grouped.set(debrief.problem_id, { problem: prob, attempts: [] });
    }

    const items: ProblemLogItem[] = [];
    for (const [canonicalId, entry] of grouped.entries()) {
        const attempts = [...entry.attempts].sort((a, b) => {
            const dt = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
            return dt !== 0 ? dt : a.id - b.id;
        });
        const latestSubmission = attempts[attempts.length - 1] ?? null;
        const latestClassification = latestSubmission
            ? classifyAttempt(
                  {
                      isCorrect: latestSubmission.is_correct,
                      skipped: latestSubmission.skipped,
                      elapsedMs: latestSubmission.elapsed_ms,
                      hintsUsed: latestSubmission.hints_used ?? 0,
                      triesUsed: latestSubmission.tries_used ?? 0,
                      targetMs: latestSubmission.target_ms ?? null,
                  },
                  entry.problem,
              )
            : null;
        const debrief = debriefByCanonical.get(canonicalId) ?? null;

        let bestCorrectTimeMs: number | null = null;
        let hasSlowAttempt = false;
        let hasMissedAttempt = false;
        let hasHintedAttempt = false;
        for (const attempt of attempts) {
            const c = classifyAttempt(
                {
                    isCorrect: attempt.is_correct,
                    skipped: attempt.skipped,
                    elapsedMs: attempt.elapsed_ms,
                    hintsUsed: attempt.hints_used ?? 0,
                    triesUsed: attempt.tries_used ?? 0,
                    targetMs: attempt.target_ms ?? null,
                },
                entry.problem,
            );
            if (c.isSlow) hasSlowAttempt = true;
            if (c.isMissed) hasMissedAttempt = true;
            if (c.isHinted) hasHintedAttempt = true;
            if (
                !attempt.skipped &&
                attempt.is_correct === true &&
                attempt.elapsed_ms != null &&
                attempt.elapsed_ms > 0
            ) {
                bestCorrectTimeMs =
                    bestCorrectTimeMs == null ? attempt.elapsed_ms : Math.min(bestCorrectTimeMs, attempt.elapsed_ms);
            }
        }

        items.push({
            canonicalId,
            problem: entry.problem,
            attempts,
            latestSubmission,
            latestClassification,
            debrief,
            requeueState: requeueStateFor(debrief?.requeue_after, now),
            bestCorrectTimeMs,
            hasSlowAttempt,
            hasMissedAttempt,
            hasHintedAttempt,
        });
    }

    // Newest activity first for default browsing.
    return items.sort((a, b) => {
        const ta = a.latestSubmission
            ? new Date(a.latestSubmission.created_at).getTime()
            : a.debrief
              ? new Date(a.debrief.updated_at).getTime()
              : 0;
        const tb = b.latestSubmission
            ? new Date(b.latestSubmission.created_at).getTime()
            : b.debrief
              ? new Date(b.debrief.updated_at).getTime()
              : 0;
        return tb - ta;
    });
}

export function deriveReviewQueues(items: ProblemLogItem[]): ReviewQueues {
    const dueResolve = items
        .filter((item) => item.requeueState === "due")
        .sort((a, b) => {
            const ta = a.debrief?.requeue_after ? new Date(a.debrief.requeue_after).getTime() : 0;
            const tb = b.debrief?.requeue_after ? new Date(b.debrief.requeue_after).getTime() : 0;
            return ta - tb;
        });

    const upcomingResolve = items
        .filter((item) => item.requeueState === "upcoming")
        .sort((a, b) => {
            const ta = a.debrief?.requeue_after ? new Date(a.debrief.requeue_after).getTime() : 0;
            const tb = b.debrief?.requeue_after ? new Date(b.debrief.requeue_after).getTime() : 0;
            return ta - tb;
        });

    return { dueResolve, upcomingResolve };
}

/* -------------------------------------------------------------------------- */
/* Persistence                                                                */
/* -------------------------------------------------------------------------- */

// Untyped table handle wrapper so this file compiles before and after typegen
// while keeping strict domain types at every public boundary.
function debriefsTable(supabase: Supabase) {
    return (supabase as unknown as { from: (t: string) => any }).from("problem_debriefs");
}

export async function fetchProblemDebrief(
    supabase: Supabase,
    userId: string,
    problemId: number,
): Promise<ProblemDebrief | null> {
    const { data, error } = await debriefsTable(supabase)
        .select("*")
        .eq("user_id", userId)
        .eq("problem_id", problemId)
        .maybeSingle();
    if (error) throw error;
    return (data as ProblemDebrief | null) ?? null;
}

export async function fetchUserDebriefs(supabase: Supabase, userId: string): Promise<ProblemDebrief[]> {
    const { data, error } = await debriefsTable(supabase)
        .select("*")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false });
    if (error) throw error;
    return (data as ProblemDebrief[] | null) ?? [];
}

export type SaveDebriefInput = {
    problemId: number;
    bottleneck: Bottleneck | null;
    takeaway: string | null;
    requeueAfter: string | null;
    requeueReason: RequeueReason | null;
    markDebriefed?: boolean;
};

export async function saveProblemDebrief(
    supabase: Supabase,
    userId: string,
    input: SaveDebriefInput,
): Promise<ProblemDebrief> {
    const now = new Date().toISOString();
    const trimmedTakeaway = input.takeaway?.trim() || null;
    const payload = {
        user_id: userId,
        problem_id: input.problemId,
        bottleneck: input.bottleneck,
        takeaway: trimmedTakeaway,
        requeue_after: input.requeueAfter,
        requeue_reason: input.requeueAfter ? (input.requeueReason ?? "manual") : null,
        ...(input.markDebriefed === false ? {} : { last_debriefed_at: now }),
        updated_at: now,
    };
    const { data, error } = await debriefsTable(supabase)
        .upsert(payload, { onConflict: "user_id,problem_id" })
        .select("*")
        .single();
    if (error) throw error;
    return data as ProblemDebrief;
}

export type SaveDebriefNotesInput = {
    problemId: number;
    bottleneck: Bottleneck | null;
    takeaway: string | null;
};

/**
 * Save only reflection notes (`bottleneck` + `takeaway`) without touching the
 * active review schedule (`requeue_after`) or `bookmarked` state.
 */
export async function saveDebriefNotes(
    supabase: Supabase,
    userId: string,
    input: SaveDebriefNotesInput,
): Promise<ProblemDebrief> {
    const now = new Date().toISOString();
    const trimmedTakeaway = input.takeaway?.trim() || null;
    const payload = {
        user_id: userId,
        problem_id: input.problemId,
        bottleneck: input.bottleneck,
        takeaway: trimmedTakeaway,
        last_debriefed_at: now,
        updated_at: now,
    };
    const { data, error } = await debriefsTable(supabase)
        .upsert(payload, { onConflict: "user_id,problem_id" })
        .select("*")
        .single();
    if (error) throw error;
    return data as ProblemDebrief;
}

/**
 * Schedule or clear a blind re-solve retry without altering existing debrief
 * reflection fields (`takeaway`, `bottleneck`, `last_debriefed_at`, `bookmarked`).
 */
export async function schedulePracticeRetry(
    supabase: Supabase,
    userId: string,
    problemId: number,
    reason: RequeueReason | null,
    days = DEFAULT_REQUEUE_DAYS,
): Promise<ProblemDebrief> {
    const payload = {
        user_id: userId,
        problem_id: problemId,
        requeue_after: reason ? requeueDateFromDays(days) : null,
        requeue_reason: reason,
    };
    const { data, error } = await debriefsTable(supabase)
        .upsert(payload, { onConflict: "user_id,problem_id" })
        .select("*")
        .single();
    if (error) throw error;
    return data as ProblemDebrief;
}

/**
 * Batch-schedule blind re-solve retries (e.g. missed/skipped problems on
 * timed test submission) without altering reflection notes or bookmarks.
 */
export async function scheduleMultipleRetries(
    supabase: Supabase,
    userId: string,
    entries: readonly { problemId: number; reason: RequeueReason }[],
    days = DEFAULT_REQUEUE_DAYS,
): Promise<ProblemDebrief[]> {
    if (entries.length === 0) return [];
    const deduped = new Map<number, RequeueReason>();
    for (const entry of entries) {
        if (!deduped.has(entry.problemId)) {
            deduped.set(entry.problemId, entry.reason);
        }
    }
    const requeueAfter = requeueDateFromDays(days);
    const payload = [...deduped.entries()].map(([problem_id, requeue_reason]) => ({
        user_id: userId,
        problem_id,
        requeue_after: requeueAfter,
        requeue_reason,
    }));
    const { data, error } = await debriefsTable(supabase)
        .upsert(payload, { onConflict: "user_id,problem_id" })
        .select("*");
    if (error) throw error;
    return (data as ProblemDebrief[] | null) ?? [];
}

/** Fetch canonical problem ids bookmarked by the user. */
export async function fetchBookmarkedProblemIds(supabase: Supabase, userId: string): Promise<number[]> {
    const { data, error } = await debriefsTable(supabase)
        .select("problem_id")
        .eq("user_id", userId)
        .eq("bookmarked", true);
    if (error) throw error;
    return ((data as { problem_id?: number }[] | null) ?? [])
        .map((row) => row.problem_id)
        .filter((id): id is number => typeof id === "number");
}

/** Toggle a problem's unscheduled bookmark without affecting review state. */
export async function setProblemBookmark(
    supabase: Supabase,
    userId: string,
    problemId: number,
    bookmarked: boolean,
): Promise<ProblemDebrief> {
    const payload = {
        user_id: userId,
        problem_id: problemId,
        bookmarked,
        updated_at: new Date().toISOString(),
    };
    const { data, error } = await debriefsTable(supabase)
        .upsert(payload, { onConflict: "user_id,problem_id" })
        .select("*")
        .single();
    if (error) throw error;
    return data as ProblemDebrief;
}

/**
 * Clear an active re-solve queue entry when the student solves the problem
 * cleanly (correct, 0 hints, under slow threshold). Returns true if a queued
 * problem actually graduated.
 */
export async function graduateRequeuedProblem(supabase: Supabase, userId: string, problemId: number): Promise<boolean> {
    const { data, error } = await debriefsTable(supabase)
        .update({
            requeue_after: null,
            requeue_reason: null,
            updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .eq("problem_id", problemId)
        .not("requeue_after", "is", null)
        .select("problem_id");
    if (error) throw error;
    return Array.isArray(data) && data.length > 0;
}

/**
 * Batch-clear active re-solve queue entries for multiple cleanly solved problems
 * (e.g. on Test submission) in 1 single UPDATE instead of N per-problem PATCHes.
 */
export async function graduateMultipleRequeuedProblems(
    supabase: Supabase,
    userId: string,
    problemIds: readonly number[],
): Promise<number> {
    const unique = [...new Set(problemIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (unique.length === 0) return 0;
    const { data, error } = await debriefsTable(supabase)
        .update({
            requeue_after: null,
            requeue_reason: null,
            updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .in("problem_id", unique)
        .not("requeue_after", "is", null)
        .select("problem_id");
    if (error) throw error;
    return Array.isArray(data) ? data.length : 0;
}

type ReviewWorkspaceSummarySubmission = {
    id: number;
    problem_id: number;
    selected_choice: number | null;
    answer: string | null;
    is_correct: boolean | null;
    skipped: boolean;
    flagged: boolean;
    elapsed_ms: number | null;
    tries_used: number;
    hints_used: number;
    target_ms: number | null;
    source: string | null;
    created_at: string;
};

type ReviewWorkspaceSummaryProblem = {
    id: number;
    canonical_id: number | null;
    test_id: number | null;
    n: number;
    topic: string | null;
    tags?: string[] | null;
    answer_status: string | null;
    response_kind: string | null;
    standalone?: boolean;
    coupling_kind?: string | null;
    bundle_key?: string | null;
    has_solution: boolean;
    tests: {
        name: string;
        series_id: number | null;
        format: string | null;
        coupling_mode?: string | null;
        series: { name: string } | null;
    } | null;
    rating: {
        rating: number;
        rd: number;
        attempts: number;
    } | null;
};

type ReviewWorkspaceSummaryPayload = {
    submissions?: ReviewWorkspaceSummarySubmission[] | null;
    debriefs?: ProblemDebrief[] | null;
    problems?: ReviewWorkspaceSummaryProblem[] | null;
};

function isMissingReviewWorkspaceRpcError(
    error: { code?: string; message?: string; status?: number } | null | undefined,
): boolean {
    if (!error) return false;
    return (
        error.code === "PGRST202" ||
        error.code === "42883" ||
        error.status === 404 ||
        /review_workspace_summary/i.test(error.message ?? "")
    );
}

function summaryToProblemRow(raw: ReviewWorkspaceSummaryProblem): LogProblemRow {
    return {
        id: raw.id,
        canonical_id: raw.canonical_id ?? null,
        test_id: raw.test_id ?? null,
        n: raw.n,
        topic: raw.topic ?? null,
        answer_status: raw.answer_status ?? null,
        response_kind: raw.response_kind ?? null,
        statement: null,
        choices: null,
        official_solutions: null,
        notes: null,
        source_links: null,
        answer_index: null,
        aops_id: null,
        built_at: "",
        is_computational: false,
        quality: null,
        standalone: raw.standalone ?? true,
        coupling_kind: raw.coupling_kind ?? null,
        bundle_key: raw.bundle_key ?? null,
        sync_key: null,
        tags: raw.tags ?? null,
        verified: false,
        tests: raw.tests
            ? {
                  name: raw.tests.name,
                  series_id: raw.tests.series_id ?? null,
                  series: raw.tests.series ? { name: raw.tests.series.name } : null,
                  aops_category_id: null,
                  division: null,
                  format: raw.tests.format ?? null,
                  coupling_mode: raw.tests.coupling_mode ?? null,
              }
            : null,
        progress: null,
        rating: raw.rating
            ? {
                  rating: raw.rating.rating,
                  rd: raw.rating.rd,
                  attempts: raw.rating.attempts,
              }
            : null,
        has_solution: Boolean(raw.has_solution),
        summaryOnly: true,
    };
}

function summaryToSubmission(
    raw: ReviewWorkspaceSummarySubmission,
    userId: string,
    problem: LogProblemRow | null,
): SubmissionWithPace {
    return {
        id: raw.id,
        user_id: userId,
        problem_id: raw.problem_id,
        selected_choice: raw.selected_choice ?? null,
        answer: raw.answer ?? null,
        is_correct: raw.is_correct ?? null,
        skipped: Boolean(raw.skipped),
        flagged: Boolean(raw.flagged),
        elapsed_ms: raw.elapsed_ms ?? null,
        tries_used: raw.tries_used ?? 0,
        hints_used: raw.hints_used ?? 0,
        assisted: Boolean((raw as { assisted?: boolean | null }).assisted ?? (raw.hints_used ?? 0) > 0),
        target_ms: raw.target_ms ?? null,
        source: raw.source ?? null,
        created_at: raw.created_at,
        attempt: null,
        client_key: null,
        encounter: null,
        encounter_ms: null,
        occurred_at: null,
        session_id: null,
        problems: problem,
    };
}

/**
 * Cursor-paginated slice of older submissions for `/history` "Load more" so
 * expanding history appends only the next page instead of re-fetching 0..N.
 */
export async function fetchReviewWorkspaceCursorPage(
    supabase: Supabase,
    userId: string,
    limit: number,
    cursor: { beforeCreatedAt: string; beforeId: number },
): Promise<SubmissionWithPace[] | null> {
    if (typeof supabase.rpc !== "function") return null;
    const { data, error } = await supabase.rpc("review_workspace_summary_page", {
        p_limit: limit,
        p_before_created_at: cursor.beforeCreatedAt,
        p_before_id: cursor.beforeId,
    });
    if (error || !data || typeof data !== "object" || Array.isArray(data)) return null;
    const payload = data as unknown as ReviewWorkspaceSummaryPayload;
    const problemById = new Map<number, LogProblemRow>();
    for (const rawProblem of payload.problems ?? []) {
        problemById.set(rawProblem.id, summaryToProblemRow(rawProblem));
    }
    return (payload.submissions ?? []).map((rawSub) =>
        summaryToSubmission(rawSub, userId, problemById.get(rawSub.problem_id) ?? null),
    );
}

async function fetchReviewWorkspaceRpc(
    supabase: Supabase,
    userId: string,
    submissionLimit: number,
): Promise<{
    submissions: SubmissionWithPace[];
    debriefs: ProblemDebrief[];
    items: ProblemLogItem[];
    queues: ReviewQueues;
} | null> {
    if (typeof supabase.rpc !== "function") return null;
    const { data, error } = await supabase.rpc("review_workspace_summary", {
        p_limit: submissionLimit,
    });
    if (error) {
        if (isMissingReviewWorkspaceRpcError(error as { code?: string; message?: string; status?: number })) {
            return null;
        }
        throw error;
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        return null;
    }

    const payload = data as unknown as ReviewWorkspaceSummaryPayload;
    const debriefs = (payload.debriefs ?? []) as ProblemDebrief[];
    const problemById = new Map<number, LogProblemRow>();
    for (const rawProblem of payload.problems ?? []) {
        problemById.set(rawProblem.id, summaryToProblemRow(rawProblem));
    }

    const submissions: SubmissionWithPace[] = (payload.submissions ?? []).map((rawSub) =>
        summaryToSubmission(rawSub, userId, problemById.get(rawSub.problem_id) ?? null),
    );

    const seenProblemIds = new Set<number>();
    for (const sub of submissions) {
        if (sub.problems) seenProblemIds.add(canonicalProblemId(sub.problems));
    }

    const extraProblems = new Map<number, LogProblemRow>();
    for (const debrief of debriefs) {
        if (debrief.requeue_after == null || seenProblemIds.has(debrief.problem_id)) continue;
        const prob = problemById.get(debrief.problem_id);
        if (prob) extraProblems.set(debrief.problem_id, prob);
    }

    const items = groupSubmissionsByProblem(submissions, debriefs, extraProblems);
    const queues = deriveReviewQueues(items);
    return {
        submissions,
        debriefs,
        items,
        queues,
    };
}

/**
 * Fetch the full `problems` row (statement, choices, solutions, notes, embeds)
 * for a single Problem Log entry when the user expands it from a slim summary.
 */
export async function fetchFullProblemForLog(supabase: Supabase, problemId: number): Promise<ProblemRow | null> {
    const { data, error } = await supabase
        .from("problems")
        .select(`*, ${TESTS_EMBED}, ${PROGRESS_SELECT}, ${RATING_SELECT}, ${CANONICAL_STATE_SELECT}`)
        .eq("id", problemId)
        .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    return normalizeEmbeds(data as unknown as ProblemRow & Parameters<typeof normalizeEmbeds>[0]);
}

/**
 * Load unified review + problem-log state: recent submissions, all user
 * debriefs, and any queued debrief problems missing from the recent window.
 */
export async function fetchReviewWorkspace(
    supabase: Supabase,
    userId: string,
    submissionLimit = 300,
): Promise<{
    submissions: SubmissionWithPace[];
    debriefs: ProblemDebrief[];
    items: ProblemLogItem[];
    queues: ReviewQueues;
}> {
    const fromRpc = await fetchReviewWorkspaceRpc(supabase, userId, submissionLimit);
    if (fromRpc) return fromRpc;

    const [submissions, debriefs] = await Promise.all([
        fetchRecentSubmissions(supabase, submissionLimit),
        fetchUserDebriefs(supabase, userId),
    ]);

    const seenProblemIds = new Set<number>();
    for (const sub of submissions) {
        if (sub.problems) seenProblemIds.add(canonicalProblemId(sub.problems));
    }
    const missingQueuedIds = debriefs
        .filter((d) => d.requeue_after != null && !seenProblemIds.has(d.problem_id))
        .map((d) => d.problem_id);

    const extraProblems = new Map<number, LogProblemRow>();
    if (missingQueuedIds.length > 0) {
        const { data, error } = await supabase
            .from("problems")
            .select(`*, ${TESTS_EMBED}, ${PROGRESS_SELECT}, ${RATING_SELECT}, ${CANONICAL_STATE_SELECT}`)
            .in("id", missingQueuedIds);
        if (!error && data) {
            for (const raw of data as unknown as (ProblemRow & Parameters<typeof normalizeEmbeds>[0])[]) {
                const normalized = normalizeEmbeds(raw);
                extraProblems.set(canonicalProblemId(normalized), normalized);
            }
        }
    }

    const items = groupSubmissionsByProblem(submissions as SubmissionWithPace[], debriefs, extraProblems);
    const queues = deriveReviewQueues(items);
    return {
        submissions: submissions as SubmissionWithPace[],
        debriefs,
        items,
        queues,
    };
}
