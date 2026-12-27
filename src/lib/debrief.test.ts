import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { ProblemRow } from "#lib/library.js";
import {
    DEFAULT_REQUEUE_DAYS,
    classifyAttempt,
    deriveProblemStatus,
    deriveReviewQueues,
    fetchFullProblemForLog,
    fetchReviewWorkspace,
    groupSubmissionsByProblem,
    requeueStateFor,
    type ProblemDebrief,
    type SubmissionWithPace,
} from "./debrief";

function aimeProblem(id: number, num: number): ProblemRow {
    return {
        id,
        canonical_id: null,
        n: num - 1,
        statement: `AIME #${num}`,
        choices: ["123"],
        answer_index: 0,
        topic: "A",
        tests: { id: 1, name: "2024 AIME I", year: 2024, series_id: 1, series: { id: 1, name: "AIME" } },
    } as unknown as ProblemRow;
}

function submission(
    overrides: Partial<SubmissionWithPace> & { id: number; problem: ProblemRow; created_at: string },
): SubmissionWithPace {
    const { problem, ...rest } = overrides;
    return {
        user_id: "u1",
        problem_id: problem.id,
        selected_choice: null,
        answer: "123",
        is_correct: true,
        skipped: false,
        flagged: false,
        elapsed_ms: 300_000,
        source: "practice",
        session_id: null,
        client_key: null,
        occurred_at: null,
        tries_used: 0,
        hints_used: 0,
        target_ms: null,
        encounter: 1,
        attempt: 1,
        encounter_ms: 300_000,
        problems: problem,
        ...rest,
    } as SubmissionWithPace;
}

describe("attempt classification for unified review", () => {
    const p4 = aimeProblem(40, 4); // AIME #4 -> 600s (10m) target, 900s (15m) slow

    test("fast cold solve needs no requeue and auto-graduates", () => {
        const c = classifyAttempt({ isCorrect: true, skipped: false, elapsedMs: 420_000, hintsUsed: 0 }, p4);
        expect(c.targetSeconds).toBe(600);
        expect(c.isSlow).toBe(false);
        expect(c.shouldAutoQueue).toBe(false);
        expect(c.shouldSuggestRequeue).toBe(false);
        expect(c.needsAttention).toBe(false);
        expect(c.suggestedBottleneck).toBeNull();
        expect(c.suggestedRequeueDays).toBeNull();
        expect(c.shouldAutoGraduate).toBe(true);
    });

    test("slow correct cold solve suggests 5d requeue without auto-queuing", () => {
        const c = classifyAttempt({ isCorrect: true, skipped: false, elapsedMs: 1_200_000, hintsUsed: 0 }, p4);
        expect(c.isSlow).toBe(true);
        expect(c.shouldAutoQueue).toBe(false);
        expect(c.shouldSuggestRequeue).toBe(true);
        expect(c.needsAttention).toBe(true);
        expect(c.defaultReason).toBe("slow");
        expect(c.suggestedBottleneck).toBe("slow_approach");
        expect(c.suggestedRequeueDays).toBe(DEFAULT_REQUEUE_DAYS);
        expect(c.shouldAutoGraduate).toBe(false);
    });

    test("hinted fast solve auto-queues for 5d and blocks graduation", () => {
        const c = classifyAttempt({ isCorrect: true, skipped: false, elapsedMs: 240_000, hintsUsed: 2 }, p4);
        expect(c.isHinted).toBe(true);
        expect(c.shouldAutoQueue).toBe(true);
        expect(c.shouldSuggestRequeue).toBe(false);
        expect(c.defaultReason).toBe("hinted");
        expect(c.suggestedRequeueDays).toBe(DEFAULT_REQUEUE_DAYS);
        expect(c.shouldAutoGraduate).toBe(false);
    });

    test("multi-try correct solve auto-queues for 5d and blocks graduation", () => {
        const c = classifyAttempt({ isCorrect: true, skipped: false, elapsedMs: 240_000, triesUsed: 1 }, p4);
        expect(c.shouldAutoQueue).toBe(true);
        expect(c.defaultReason).toBe("missed");
        expect(c.suggestedRequeueDays).toBe(DEFAULT_REQUEUE_DAYS);
        expect(c.shouldAutoGraduate).toBe(false);
    });

    test("recorded target_ms overrides default contest-band target", () => {
        const c = classifyAttempt({ isCorrect: true, skipped: false, elapsedMs: 600_000, targetMs: 300_000 }, p4);
        expect(c.targetSeconds).toBe(300);
        expect(c.isSlow).toBe(true);
        expect(c.shouldSuggestRequeue).toBe(true);
    });
});

describe("derived 4-state problem status", () => {
    test("maps unseen, needs_work, in_review, and mastered consistently", () => {
        expect(deriveProblemStatus(null, null)).toBe("unseen");
        expect(deriveProblemStatus({ times_seen: 0, times_correct: 0, last_correct: null, solved: false }, null)).toBe(
            "unseen",
        );

        // Attempted or skipped without solving -> needs_work
        expect(
            deriveProblemStatus(
                { times_seen: 1, times_correct: 0, last_correct: false, solved: false },
                { requeue_after: "2026-12-24T00:00:00Z" },
            ),
        ).toBe("needs_work");
        expect(deriveProblemStatus({ times_seen: 1, times_correct: 0, last_correct: null, solved: false }, null)).toBe(
            "needs_work",
        );

        // Previously solved, then missed later -> needs_work
        expect(
            deriveProblemStatus(
                { times_seen: 2, times_correct: 1, last_correct: false, solved: true },
                { requeue_after: "2026-12-24T00:00:00Z" },
            ),
        ).toBe("needs_work");

        // Solved, still in review queue -> in_review
        expect(
            deriveProblemStatus(
                { times_seen: 1, times_correct: 1, last_correct: true, solved: true },
                { requeue_after: "2026-12-24T00:00:00Z" },
            ),
        ).toBe("in_review");

        // Solved cleanly & not queued -> mastered
        expect(
            deriveProblemStatus(
                { times_seen: 1, times_correct: 1, last_correct: true, solved: true },
                { requeue_after: null },
            ),
        ).toBe("mastered");
        expect(deriveProblemStatus({ times_seen: 1, times_correct: 1, last_correct: true, solved: true }, null)).toBe(
            "mastered",
        );
    });
});

describe("problem log grouping and review queues", () => {
    const now = new Date("2026-11-28T12:00:00Z").getTime();
    const p1 = aimeProblem(101, 4);
    const p2 = aimeProblem(102, 7);
    const p3 = aimeProblem(103, 2);

    test("groups multiple attempts chronologically and derives Due vs Upcoming", () => {
        const subs: SubmissionWithPace[] = [
            submission({
                id: 1,
                problem: p1,
                is_correct: false,
                elapsed_ms: 1_500_000,
                created_at: "2026-11-20T10:00:00Z",
            }),
            submission({
                id: 2,
                problem: p1,
                is_correct: true,
                elapsed_ms: 1_100_000,
                created_at: "2026-11-27T10:00:00Z",
            }),
            submission({
                id: 3,
                problem: p2,
                is_correct: false,
                elapsed_ms: 900_000,
                created_at: "2026-11-21T10:00:00Z",
            }),
            submission({
                id: 4,
                problem: p3,
                is_correct: true,
                elapsed_ms: 200_000,
                created_at: "2026-11-28T09:00:00Z",
            }),
        ];

        const debriefs: ProblemDebrief[] = [
            {
                user_id: "u1",
                problem_id: 101,
                bottleneck: "missed_insight",
                takeaway: "Try symmetry",
                requeue_after: "2026-12-02T10:00:00Z", // upcoming
                requeue_reason: "missed",
                bookmarked: false,
                last_debriefed_at: "2026-11-20T10:05:00Z",
                created_at: "2026-11-20T10:05:00Z",
                updated_at: "2026-11-20T10:05:00Z",
            },
            {
                user_id: "u1",
                problem_id: 102,
                bottleneck: "missing_technique",
                takeaway: "Use LTE",
                requeue_after: "2026-11-26T10:00:00Z", // due!
                requeue_reason: "missed",
                bookmarked: true,
                last_debriefed_at: "2026-11-21T10:10:00Z",
                created_at: "2026-11-21T10:10:00Z",
                updated_at: "2026-11-21T10:10:00Z",
            },
        ];

        const items = groupSubmissionsByProblem(subs, debriefs, new Map(), now);
        expect(items).toHaveLength(3);

        const item1 = items.find((i) => i.canonicalId === 101)!;
        expect(item1.attempts.map((a) => a.id)).toEqual([1, 2]);
        expect(item1.requeueState).toBe("upcoming");
        expect(item1.bestCorrectTimeMs).toBe(1_100_000);

        const queues = deriveReviewQueues(items);
        expect(queues.dueResolve.map((i) => i.canonicalId)).toEqual([102]);
        expect(queues.upcomingResolve.map((i) => i.canonicalId)).toEqual([101]);
        expect(requeueStateFor(null, now)).toBe("none");
    });
});

describe("fetchReviewWorkspace RPC and lazy problem hydration", () => {
    test("uses review_workspace_summary in 1 RPC call, preserves has_solution, deduplicates repeat problems and queued debriefs", async () => {
        const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
        let fromCalls = 0;

        const rpcPayload = {
            submissions: [
                {
                    id: 11,
                    problem_id: 201,
                    selected_choice: 2,
                    answer: null,
                    is_correct: true,
                    skipped: false,
                    flagged: false,
                    elapsed_ms: 420_000,
                    tries_used: 0,
                    hints_used: 0,
                    target_ms: 600_000,
                    source: "practice",
                    created_at: "2026-12-20T12:00:00Z",
                },
                {
                    id: 10,
                    problem_id: 201,
                    selected_choice: 1,
                    answer: null,
                    is_correct: false,
                    skipped: false,
                    flagged: false,
                    elapsed_ms: 950_000,
                    tries_used: 0,
                    hints_used: 0,
                    target_ms: 600_000,
                    source: "practice",
                    created_at: "2026-12-18T12:00:00Z",
                },
                {
                    id: 12,
                    problem_id: 202,
                    selected_choice: null,
                    answer: "042",
                    is_correct: true,
                    skipped: false,
                    flagged: false,
                    elapsed_ms: 210_000,
                    tries_used: 0,
                    hints_used: 1,
                    target_ms: null,
                    source: "practice",
                    created_at: "2026-12-21T08:00:00Z",
                },
            ],
            debriefs: [
                {
                    user_id: "u1",
                    problem_id: 201,
                    bottleneck: "missed_insight",
                    takeaway: "Use symmetry",
                    requeue_after: "2020-01-01T00:00:00Z", // due
                    requeue_reason: "missed",
                    bookmarked: false,
                    last_debriefed_at: "2026-12-18T12:05:00Z",
                    created_at: "2026-12-18T12:05:00Z",
                    updated_at: "2026-12-18T12:05:00Z",
                },
                {
                    user_id: "u1",
                    problem_id: 303,
                    bottleneck: "missing_technique",
                    takeaway: "Review LTE",
                    requeue_after: "2020-01-02T00:00:00Z", // due, outside recent submissions
                    requeue_reason: "skipped",
                    bookmarked: true,
                    last_debriefed_at: "2026-11-01T00:00:00Z",
                    created_at: "2026-11-01T00:00:00Z",
                    updated_at: "2026-11-01T00:00:00Z",
                },
            ],
            problems: [
                {
                    id: 201,
                    canonical_id: null,
                    test_id: 10,
                    n: 3,
                    topic: "A",
                    answer_status: "verified",
                    response_kind: "multiple_choice",
                    has_solution: true,
                    tests: { name: "2024 AIME I", series_id: 1, format: null, series: { name: "AIME" } },
                    rating: { rating: 1550, rd: 65, attempts: 42 },
                },
                {
                    id: 202,
                    canonical_id: null,
                    test_id: 10,
                    n: 1,
                    topic: "N",
                    answer_status: "verified",
                    response_kind: "short_answer",
                    has_solution: false,
                    tests: { name: "2024 AIME I", series_id: 1, format: null, series: { name: "AIME" } },
                    rating: { rating: 1320, rd: 70, attempts: 30 },
                },
                {
                    id: 303,
                    canonical_id: null,
                    test_id: 11,
                    n: 8,
                    topic: "G",
                    answer_status: "verified",
                    response_kind: "short_answer",
                    standalone: false,
                    coupling_kind: "relay",
                    bundle_key: "R1",
                    has_solution: true,
                    tests: {
                        name: "2023 AIME II",
                        series_id: 1,
                        format: null,
                        coupling_mode: "bundled",
                        series: { name: "AIME" },
                    },
                    rating: null,
                },
            ],
        };

        const supabase = {
            rpc: async (fn: string, args: Record<string, unknown>) => {
                rpcCalls.push({ fn, args });
                return { data: rpcPayload, error: null };
            },
            from: () => {
                fromCalls += 1;
                throw new Error("Should not query tables directly when RPC succeeds");
            },
        } as unknown as SupabaseClient<Database>;

        const ws = await fetchReviewWorkspace(supabase, "u1", 150);

        expect(rpcCalls).toEqual([{ fn: "review_workspace_summary", args: { p_limit: 150 } }]);
        expect(fromCalls).toBe(0);

        expect(ws.submissions).toHaveLength(3);
        // Repeat submissions for problem 201 share the same deduplicated summary problem instance
        expect(ws.submissions[0]!.problems).toBe(ws.submissions[1]!.problems);
        expect(ws.submissions[0]!.problems?.summaryOnly).toBe(true);
        expect(ws.submissions[0]!.problems?.statement).toBeNull();
        expect(ws.submissions[0]!.problems?.choices).toBeNull();
        expect(ws.submissions[0]!.problems?.official_solutions).toBeNull();
        expect(ws.submissions[0]!.problems?.notes).toBeNull();
        expect(ws.submissions[0]!.problems?.has_solution).toBe(true);
        expect(ws.submissions[2]!.problems?.has_solution).toBe(false);

        expect(ws.items).toHaveLength(3);
        const item201 = ws.items.find((i) => i.canonicalId === 201)!;
        expect(item201.attempts.map((a) => a.id)).toEqual([10, 11]);
        expect(item201.problem.has_solution).toBe(true);
        expect(item201.problem.rating?.rating).toBe(1550);

        const item303 = ws.items.find((i) => i.canonicalId === 303)!;
        expect(item303.attempts).toHaveLength(0);
        expect(item303.problem.tests?.name).toBe("2023 AIME II");
        expect(item303.problem.tests?.coupling_mode).toBe("bundled");
        expect(item303.problem.standalone).toBe(false);
        expect(item303.problem.coupling_kind).toBe("relay");
        expect(item303.problem.bundle_key).toBe("R1");
        expect(item303.problem.has_solution).toBe(true);
        expect(item303.problem.summaryOnly).toBe(true);

        expect(ws.queues.dueResolve.map((i) => i.canonicalId)).toEqual([201, 303]);
    });

    test("falls back to legacy table queries on PGRST202 missing RPC error", async () => {
        const tablesQueried: string[] = [];

        const legacySubmissions = [
            {
                id: 50,
                user_id: "u1",
                problem_id: 401,
                selected_choice: 0,
                answer: null,
                is_correct: true,
                skipped: false,
                flagged: false,
                elapsed_ms: 180_000,
                tries_used: 0,
                hints_used: 0,
                target_ms: null,
                source: "practice",
                created_at: "2026-12-20T00:00:00Z",
                problems: {
                    id: 401,
                    canonical_id: null,
                    test_id: 1,
                    n: 0,
                    statement: "Full statement from fallback",
                    choices: ["A", "B"],
                    official_solutions: ["Sol 1"],
                    notes: null,
                    topic: "A",
                    tests: { name: "2024 AMC 10A", series_id: 2, series: { name: "AMC 10" }, format: null },
                    problem_progress: [],
                    problem_ratings: [{ scope: "overall", rating: 1200, rd: 80, attempts: 10 }],
                    canonical: null,
                },
            },
        ];

        const legacyDebriefs: ProblemDebrief[] = [
            {
                user_id: "u1",
                problem_id: 402,
                bottleneck: "algebra_slip",
                takeaway: "Check signs",
                requeue_after: "2020-01-05T00:00:00Z",
                requeue_reason: "missed",
                bookmarked: false,
                last_debriefed_at: "2026-12-10T00:00:00Z",
                created_at: "2026-12-10T00:00:00Z",
                updated_at: "2026-12-10T00:00:00Z",
            },
        ];

        const extraProblemRows = [
            {
                id: 402,
                canonical_id: null,
                test_id: 1,
                n: 4,
                statement: "Queued fallback problem",
                choices: ["1", "2"],
                official_solutions: [],
                notes: null,
                topic: "C",
                tests: { name: "2024 AMC 10A", series_id: 2, series: { name: "AMC 10" }, format: null },
                problem_progress: [],
                problem_ratings: [],
                canonical: null,
            },
        ];

        const supabase = {
            rpc: async () => ({
                data: null,
                error: { code: "PGRST202", message: "Could not find the function public.review_workspace_summary" },
            }),
            from: (table: string) => {
                tablesQueried.push(table);
                if (table === "submissions") {
                    return {
                        select: () => ({
                            order: () => ({
                                limit: async () => ({ data: legacySubmissions, error: null }),
                            }),
                        }),
                    };
                }
                if (table === "problem_debriefs") {
                    return {
                        select: () => ({
                            eq: () => ({
                                order: async () => ({ data: legacyDebriefs, error: null }),
                            }),
                        }),
                    };
                }
                if (table === "problems") {
                    return {
                        select: () => ({
                            in: async () => ({ data: extraProblemRows, error: null }),
                        }),
                    };
                }
                throw new Error(`Unexpected table ${table}`);
            },
        } as unknown as SupabaseClient<Database>;

        const ws = await fetchReviewWorkspace(supabase, "u1", 200);

        expect(tablesQueried).toEqual(["submissions", "problem_debriefs", "problems"]);
        expect(ws.submissions).toHaveLength(1);
        expect(ws.submissions[0]!.problems?.statement).toBe("Full statement from fallback");
        expect(ws.submissions[0]!.problems?.summaryOnly).toBeUndefined();
        expect(ws.items.map((i) => i.canonicalId).sort((a, b) => a - b)).toEqual([401, 402]);
        expect(ws.queues.dueResolve.map((i) => i.canonicalId)).toEqual([402]);
    });

    test("fetchFullProblemForLog fetches and normalizes a single full problem row", async () => {
        let queriedId: number | null = null;
        const supabase = {
            from: (table: string) => {
                expect(table).toBe("problems");
                return {
                    select: () => ({
                        eq: (_col: string, value: number) => {
                            queriedId = value;
                            return {
                                maybeSingle: async () => ({
                                    data: {
                                        id: value,
                                        canonical_id: null,
                                        n: 2,
                                        statement: "Find $x$.",
                                        choices: ["1", "2", "3"],
                                        official_solutions: ["$x = 2$."],
                                        notes: "Classic",
                                        problem_progress: [{ times_seen: 1, solved: true }],
                                        problem_ratings: [{ scope: "overall", rating: 1450, rd: 60, attempts: 25 }],
                                        canonical: null,
                                    },
                                    error: null,
                                }),
                            };
                        },
                    }),
                };
            },
        } as unknown as SupabaseClient<Database>;

        const full = await fetchFullProblemForLog(supabase, 777);
        expect(queriedId).toBe(777);
        expect(full?.statement).toBe("Find $x$.");
        expect(full?.official_solutions).toEqual(["$x = 2$."]);
        expect(full?.rating).toEqual({ rating: 1450, rd: 60, attempts: 25 });
        expect(full?.progress?.solved).toBe(true);
    });
});
