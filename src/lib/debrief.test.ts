import { describe, expect, test } from "bun:test";
import type { ProblemRow } from "#lib/library.js";
import {
    classifyAttempt,
    deriveReviewQueues,
    earnedMasteryFromAttempt,
    groupSubmissionsByProblem,
    masteryFromBottleneck,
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

describe("attempt classification for debrief & graduation", () => {
    const p4 = aimeProblem(40, 4); // AIME #4 -> 600s (10m) target, 900s (15m) slow

    test("fast cold solve needs no debrief and auto-graduates", () => {
        const c = classifyAttempt(
            { isCorrect: true, skipped: false, elapsedMs: 420_000, hintsUsed: 0 },
            p4,
        );
        expect(c.targetSeconds).toBe(600);
        expect(c.isSlow).toBe(false);
        expect(c.needsAttention).toBe(false);
        expect(c.suggestedBottleneck).toBeNull();
        expect(c.suggestedRequeueDays).toBeNull();
        expect(c.shouldAutoGraduate).toBe(true);
        expect(earnedMasteryFromAttempt(c)).toBe("confident");
        expect(earnedMasteryFromAttempt(c, 1)).toBe("learning");
    });

    test("slow correct solve flags slow_approach, requests debrief, and does not graduate", () => {
        const c = classifyAttempt(
            { isCorrect: true, skipped: false, elapsedMs: 1_200_000, hintsUsed: 0 },
            p4,
        );
        expect(c.isSlow).toBe(true);
        expect(c.needsAttention).toBe(true);
        expect(c.defaultReason).toBe("slow");
        expect(c.suggestedBottleneck).toBe("slow_approach");
        expect(c.suggestedRequeueDays).toBe(7);
        expect(c.shouldAutoGraduate).toBe(false);
        expect(earnedMasteryFromAttempt(c)).toBe("learning");
    });

    test("hinted fast solve still requires debrief and blocks graduation", () => {
        const c = classifyAttempt(
            { isCorrect: true, skipped: false, elapsedMs: 240_000, hintsUsed: 2 },
            p4,
        );
        expect(c.isHinted).toBe(true);
        expect(c.needsAttention).toBe(true);
        expect(c.defaultReason).toBe("hinted");
        expect(c.suggestedRequeueDays).toBe(5);
        expect(c.shouldAutoGraduate).toBe(false);
    });

    test("recorded target_ms overrides default contest-band target", () => {
        const c = classifyAttempt(
            { isCorrect: true, skipped: false, elapsedMs: 600_000, targetMs: 300_000 },
            p4,
        );
        expect(c.targetSeconds).toBe(300);
        expect(c.isSlow).toBe(true);
    });
});

describe("problem log grouping and review queues", () => {
    const now = new Date("2026-11-28T12:00:00Z").getTime();
    const p1 = aimeProblem(101, 4);
    const p2 = aimeProblem(102, 7);
    const p3 = aimeProblem(103, 2);

    test("groups multiple attempts chronologically and derives Needs Debrief vs Due vs Upcoming", () => {
        const subs: SubmissionWithPace[] = [
            submission({ id: 1, problem: p1, is_correct: false, elapsed_ms: 1_500_000, created_at: "2026-11-20T10:00:00Z" }),
            submission({ id: 2, problem: p1, is_correct: true, elapsed_ms: 1_100_000, created_at: "2026-11-27T10:00:00Z" }),
            submission({ id: 3, problem: p2, is_correct: false, elapsed_ms: 900_000, created_at: "2026-11-21T10:00:00Z" }),
            submission({ id: 4, problem: p3, is_correct: true, elapsed_ms: 200_000, created_at: "2026-11-28T09:00:00Z" }),
        ];

        const debriefs: ProblemDebrief[] = [
            {
                user_id: "u1",
                problem_id: 101,
                bottleneck: "missed_insight",
                takeaway: "Try symmetry",
                requeue_after: "2026-12-02T10:00:00Z", // upcoming
                requeue_reason: "missed",
                last_debriefed_at: "2026-11-20T10:05:00Z", // BEFORE attempt #2 (slow!)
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
                last_debriefed_at: "2026-11-21T10:10:00Z", // AFTER attempt #3
                created_at: "2026-11-21T10:10:00Z",
                updated_at: "2026-11-21T10:10:00Z",
            },
        ];

        const items = groupSubmissionsByProblem(subs, debriefs, new Map(), now);
        expect(items).toHaveLength(3);

        const item1 = items.find((i) => i.canonicalId === 101)!;
        expect(item1.attempts.map((a) => a.id)).toEqual([1, 2]);
        expect(item1.needsDebrief).toBe(true); // attempt #2 was slow after old debrief
        expect(item1.requeueState).toBe("upcoming");
        expect(item1.bestCorrectTimeMs).toBe(1_100_000);

        const queues = deriveReviewQueues(items);
        expect(queues.needsDebrief.map((i) => i.canonicalId)).toEqual([101]);
        expect(queues.dueResolve.map((i) => i.canonicalId)).toEqual([102]);
        expect(queues.upcomingResolve.map((i) => i.canonicalId)).toEqual([101]);
        expect(requeueStateFor(null, now)).toBe("none");
        expect(masteryFromBottleneck("clean")).toBe("confident");
        expect(masteryFromBottleneck("missed_insight")).toBe("needs_work");
        expect(masteryFromBottleneck("slow_approach")).toBe("learning");
        expect(masteryFromBottleneck(null)).toBeNull();
    });
});
