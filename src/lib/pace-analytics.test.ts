import { describe, expect, test } from "bun:test";
import {
    computeBandBreakdown,
    computeBottleneckStats,
    computeHomeTrainingPulse,
    computeTopicPace,
    computeWeeklyTrend,
    median,
    projectAimeScore,
    type PaceSubmissionRow,
} from "./pace-analytics";
import type { ProblemDebrief } from "./debrief";

function row(overrides: Partial<PaceSubmissionRow> & { id: number }): PaceSubmissionRow {
    const pid = overrides.problem_id ?? overrides.id * 10;
    return {
        problem_id: pid,
        canonical_id: overrides.canonical_id ?? pid,
        n: 3, // AIME #4 (10m target)
        topic: "A",
        series_id: 1,
        series_name: "AIME",
        test_format: null,
        is_correct: true,
        skipped: false,
        elapsed_ms: 480_000,
        tries_used: 0,
        hints_used: 0,
        target_ms: null,
        source: "practice",
        created_at: "2026-11-26T12:00:00Z",
        ...overrides,
    };
}

describe("pace analytics", () => {
    test("computes median cleanly", () => {
        expect(median([])).toBeNull();
        expect(median([100])).toBe(100);
        expect(median([300, 100, 200])).toBe(200);
        expect(median([100, 200, 300, 400])).toBe(250);
    });

    test("computes AIME band breakdown and 180-min projection with biggest lever", () => {
        const rows: PaceSubmissionRow[] = [
            // #1-3 (target 7m): fast cold solves
            row({ id: 1, n: 0, elapsed_ms: 360_000, is_correct: true }),
            row({ id: 2, n: 1, elapsed_ms: 420_000, is_correct: true }),
            // #4-5 (target 10m): slow solves (30m & 36m)
            row({ id: 3, n: 3, elapsed_ms: 1_800_000, is_correct: true }),
            row({ id: 4, n: 4, elapsed_ms: 2_160_000, is_correct: true }),
            // #6-8 (target 16m): 1 missed, 1 hinted
            row({ id: 5, n: 5, elapsed_ms: 1_500_000, is_correct: false }),
            row({ id: 6, n: 6, elapsed_ms: 900_000, is_correct: true, hints_used: 1 }),
        ];

        const bands = computeBandBreakdown(rows, "AIME");
        expect(bands).toHaveLength(5);

        const b13 = bands[0];
        expect(b13.coldAccuracy).toBe(1);
        expect(b13.onPaceRate).toBe(1);
        expect(b13.slowCount).toBe(0);
        expect(b13.medianTimeMs).toBe(390_000);

        const b45 = bands[1];
        expect(b45.coldAccuracy).toBe(1);
        expect(b45.onPaceRate).toBe(0);
        expect(b45.slowCount).toBe(2);
        expect(b45.medianTimeMs).toBe(1_980_000); // 33m

        const b68 = bands[2];
        expect(b68.coldAccuracy).toBe(0); // 1 miss, 1 hinted -> 0/2 cold

        const proj = projectAimeScore(bands)!;
        expect(proj.coveredBands).toBe(3);
        expect(proj.firstFiveMinutes).toBeGreaterThan(80);
        expect(proj.firstFiveTargetMinutes).toBe(41); // 3*7 + 2*10
        expect(proj.biggestLever?.bandLabel).toBe("#4–5");
        expect(proj.projectedScore).toBeGreaterThan(0);
    });

    test("computes weekly trend, topic pace, and bottleneck distribution", () => {
        const now = new Date("2026-11-28T12:00:00Z").getTime();
        const rows: PaceSubmissionRow[] = [
            row({ id: 1, topic: "G", elapsed_ms: 1_200_000, created_at: "2026-11-18T12:00:00Z" }),
            row({ id: 2, topic: "G", elapsed_ms: 500_000, created_at: "2026-11-26T12:00:00Z" }),
            row({ id: 3, topic: "A", elapsed_ms: 300_000, created_at: "2026-11-27T12:00:00Z" }),
        ];

        const trend = computeWeeklyTrend(rows, 4, now);
        expect(trend).toHaveLength(4);
        expect(trend[3].graded).toBe(2);
        expect(trend[3].medianTimeMs).toBe(400_000);

        const topics = computeTopicPace(rows);
        expect(topics[0].topic).toBe("G");
        expect(topics[0].medianTimeMs).toBe(850_000);
        expect(topics[0].slowCount).toBe(1);

        const debriefs: ProblemDebrief[] = [
            {
                user_id: "u1",
                problem_id: 10,
                bottleneck: "slow_approach",
                takeaway: null,
                requeue_after: "2026-11-25T00:00:00Z",
                requeue_reason: "slow",
                last_debriefed_at: "2026-11-18T13:00:00Z",
                created_at: "2026-11-18T13:00:00Z",
                updated_at: "2026-11-18T13:00:00Z",
            },
            {
                user_id: "u1",
                problem_id: 20,
                bottleneck: "missed_insight",
                takeaway: null,
                requeue_after: null,
                requeue_reason: null,
                last_debriefed_at: "2026-11-26T13:00:00Z",
                created_at: "2026-11-26T13:00:00Z",
                updated_at: "2026-11-26T13:00:00Z",
            },
        ];

        const stats = computeBottleneckStats(debriefs);
        expect(stats).toHaveLength(2);
        expect(stats[0].share).toBe(0.5);

        const pulse = computeHomeTrainingPulse(rows, debriefs, 1, now);
        expect(pulse.weekSolved).toBe(2);
        expect(pulse.dueResolveCount).toBe(1);
        expect(pulse.focusBand?.bandLabel).toBe("#4–5");
    });
});
