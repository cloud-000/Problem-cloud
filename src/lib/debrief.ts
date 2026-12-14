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
import {
    fetchRecentSubmissions,
    type Mastery,
    type RecentSubmissionRow,
} from "#lib/progress.js";
import { isSlowSolve, resolveTargetPace, type PaceProblemInput } from "#lib/pacing.js";

type Supabase = SupabaseClient<Database>;

export type Bottleneck =
    | "clean"
    | "slow_approach"
    | "missed_insight"
    | "missing_technique"
    | "algebra_slip"
    | "misread"
    | "time_out";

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

export const REQUEUE_PRESET_DAYS = [3, 5, 7, 14] as const;

/** Derive earned mastery from an attempt's objective outcome, hints, and pace. */
export function earnedMasteryFromAttempt(
    classification: AttemptClassification,
    triesUsed = 0,
): Mastery {
    if (classification.isMissed || classification.isSkipped) return "needs_work";
    if (classification.isSlow || classification.isHinted || triesUsed > 0) {
        return "learning";
    }
    return "confident";
}

/** Derive mastery from a debrief bottleneck so students aren't asked twice. */
export function masteryFromBottleneck(
    bottleneck: Bottleneck | null,
): Mastery | null {
    if (!bottleneck) return null;
    if (bottleneck === "clean") return "confident";
    if (bottleneck === "missed_insight" || bottleneck === "missing_technique") {
        return "needs_work";
    }
    return "learning";
}

export type ProblemDebrief = {
    user_id: string;
    problem_id: number;
    bottleneck: Bottleneck | null;
    takeaway: string | null;
    requeue_after: string | null;
    requeue_reason: RequeueReason | null;
    last_debriefed_at: string | null;
    created_at: string;
    updated_at: string;
};

export type DebriefAttempt = {
    isCorrect: boolean | null;
    skipped: boolean;
    elapsedMs: number | null;
    hintsUsed?: number | null;
    targetMs?: number | null;
};

export type AttemptClassification = {
    targetSeconds: number;
    hintsUsed: number;
    isMissed: boolean;
    isSkipped: boolean;
    isSlow: boolean;
    isHinted: boolean;
    needsAttention: boolean;
    defaultReason: RequeueReason | null;
    suggestedBottleneck: Bottleneck | null;
    suggestedRequeueDays: number | null;
    shouldAutoGraduate: boolean;
};

export function canonicalProblemId(
    problem: { id: number; canonical_id?: number | null },
): number {
    return problem.canonical_id ?? problem.id;
}

/**
 * Classify one attempt against target pace, outcome, and hint usage.
 * Drives debrief defaults, Needs Debrief membership, and automatic graduation
 * out of the blind Re-solve Queue.
 */
export function classifyAttempt(
    attempt: DebriefAttempt,
    problem: PaceProblemInput,
): AttemptClassification {
    const targetSeconds =
        attempt.targetMs != null && attempt.targetMs > 0
            ? Math.round(attempt.targetMs / 1000)
            : resolveTargetPace(problem).seconds;
    const hintsUsed = Math.max(0, Math.round(attempt.hintsUsed ?? 0));
    const isSkipped = Boolean(attempt.skipped);
    const isMissed = !isSkipped && attempt.isCorrect === false;
    const isHinted = hintsUsed > 0;
    const isSlow =
        !isSkipped &&
        attempt.elapsedMs != null &&
        attempt.elapsedMs > 0 &&
        isSlowSolve(attempt.elapsedMs, targetSeconds);

    const needsAttention = isMissed || isSkipped || isSlow || isHinted;
    const defaultReason: RequeueReason | null = isMissed
        ? "missed"
        : isSkipped
          ? "skipped"
          : isHinted
            ? "hinted"
            : isSlow
              ? "slow"
              : null;

    const suggestedBottleneck: Bottleneck | null =
        isSlow && attempt.isCorrect === true && !isHinted
            ? "slow_approach"
            : null;

    const suggestedRequeueDays: number | null = isMissed || isSkipped || isHinted
        ? 5
        : isSlow
          ? 7
          : null;

    const shouldAutoGraduate =
        !isSkipped && attempt.isCorrect === true && !isHinted && !isSlow;

    return {
        targetSeconds,
        hintsUsed,
        isMissed,
        isSkipped,
        isSlow,
        isHinted,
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

export function requeueStateFor(
    requeueAfter: string | null | undefined,
    now = Date.now(),
): RequeueState {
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
        .filter((debrief): debrief is { problem_id: number; requeue_after: string } =>
            debrief.requeue_after != null && Date.parse(debrief.requeue_after) <= now,
        )
        .sort(
            (a, b) =>
                Date.parse(a.requeue_after) - Date.parse(b.requeue_after) ||
                a.problem_id - b.problem_id,
        );
    const seen = new Set<number>();
    const ids: number[] = [];
    for (const item of due) {
        if (seen.has(item.problem_id)) continue;
        seen.add(item.problem_id);
        ids.push(item.problem_id);
    }
    return ids;
}

export type SubmissionWithPace = RecentSubmissionRow & {
    hints_used?: number | null;
    target_ms?: number | null;
};

export type ProblemLogItem = {
    canonicalId: number;
    problem: ProblemRow;
    /** Chronological (oldest -> newest). */
    attempts: SubmissionWithPace[];
    latestSubmission: SubmissionWithPace | null;
    latestClassification: AttemptClassification | null;
    debrief: ProblemDebrief | null;
    needsDebrief: boolean;
    requeueState: RequeueState;
    bestCorrectTimeMs: number | null;
    hasSlowAttempt: boolean;
    hasMissedAttempt: boolean;
    hasHintedAttempt: boolean;
};

export type ReviewQueues = {
    needsDebrief: ProblemLogItem[];
    dueResolve: ProblemLogItem[];
    upcomingResolve: ProblemLogItem[];
};

export function groupSubmissionsByProblem(
    submissions: SubmissionWithPace[],
    debriefs: ProblemDebrief[],
    extraProblems: Map<number, ProblemRow> = new Map(),
    now = Date.now(),
): ProblemLogItem[] {
    const debriefByCanonical = new Map<number, ProblemDebrief>(
        debriefs.map((d) => [d.problem_id, d]),
    );

    const grouped = new Map<
        number,
        { problem: ProblemRow; attempts: SubmissionWithPace[] }
    >();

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
                      targetMs: latestSubmission.target_ms ?? null,
                  },
                  entry.problem,
              )
            : null;
        const debrief = debriefByCanonical.get(canonicalId) ?? null;

        const latestAt = latestSubmission
            ? new Date(latestSubmission.created_at).getTime()
            : 0;
        const debriefedAt = debrief?.last_debriefed_at
            ? new Date(debrief.last_debriefed_at).getTime()
            : 0;
        const needsDebrief = Boolean(
            latestSubmission &&
                latestClassification?.needsAttention &&
                debriefedAt < latestAt,
        );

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
                    bestCorrectTimeMs == null
                        ? attempt.elapsed_ms
                        : Math.min(bestCorrectTimeMs, attempt.elapsed_ms);
            }
        }

        items.push({
            canonicalId,
            problem: entry.problem,
            attempts,
            latestSubmission,
            latestClassification,
            debrief,
            needsDebrief,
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
    const needsDebrief = items
        .filter((item) => item.needsDebrief)
        .sort((a, b) => {
            const ta = a.latestSubmission ? new Date(a.latestSubmission.created_at).getTime() : 0;
            const tb = b.latestSubmission ? new Date(b.latestSubmission.created_at).getTime() : 0;
            return tb - ta;
        });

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

    return { needsDebrief, dueResolve, upcomingResolve };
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

export async function fetchUserDebriefs(
    supabase: Supabase,
    userId: string,
): Promise<ProblemDebrief[]> {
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

/**
 * Schedule or clear a blind re-solve retry without altering existing debrief
 * reflection fields (`takeaway`, `bottleneck`, `last_debriefed_at`).
 */
export async function schedulePracticeRetry(
    supabase: Supabase,
    userId: string,
    problemId: number,
    reason: RequeueReason | null,
    days = 3,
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
 * Clear an active re-solve queue entry when the student solves the problem
 * cleanly (correct, 0 hints, under slow threshold). Returns true if a queued
 * problem actually graduated.
 */
export async function graduateRequeuedProblem(
    supabase: Supabase,
    userId: string,
    problemId: number,
): Promise<boolean> {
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

    const extraProblems = new Map<number, ProblemRow>();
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

    const items = groupSubmissionsByProblem(
        submissions as SubmissionWithPace[],
        debriefs,
        extraProblems,
    );
    const queues = deriveReviewQueues(items);
    return {
        submissions: submissions as SubmissionWithPace[],
        debriefs,
        items,
        queues,
    };
}
