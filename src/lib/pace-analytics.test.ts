import { describe, expect, test } from "bun:test";
import {
    MAX_ANALYTICS_ELAPSED_MS,
    computeBandBreakdown,
    computeBottleneckStats,
    computeHomeTrainingPulse,
    computeOverviewSummary,
    computeTopicPace,
    computeWeeklyTrend,
    median,
    projectAimeScore,
    validAnalyticsElapsedMs,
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

    test("tightens on-target rate to <= 1.0x target while keeping slow solves at >= 1.5x", () => {
        // AIME #4-5 has target = 600s (10m)
        const rows: PaceSubmissionRow[] = [
            // Exact 1.0x target (600s): on target, not slow
            row({ id: 1, n: 3, elapsed_ms: 600_000, is_correct: true }),
            // 1.2x target (720s): NOT on target, NOT slow
            row({ id: 2, n: 4, elapsed_ms: 720_000, is_correct: true }),
            // 1.6x target (960s): NOT on target, IS slow
            row({ id: 3, n: 3, elapsed_ms: 960_000, is_correct: true }),
        ];

        const bands = computeBandBreakdown(rows, "AIME");
        const b45 = bands[1];
        expect(b45.onPaceCorrect).toBe(1);
        expect(b45.onPaceRate).toBeCloseTo(1 / 3);
        expect(b45.slowCount).toBe(1);

        const topics = computeTopicPace(rows);
        expect(topics[0].onPaceRate).toBeCloseTo(1 / 3);
        expect(topics[0].slowCount).toBe(1);

        const overview = computeOverviewSummary(rows);
        expect(overview.onPaceCorrect).toBe(1);
        expect(overview.onPaceRate).toBeCloseTo(1 / 3);

        const pulse = computeHomeTrainingPulse(rows, [], 1, new Date("2026-11-28T12:00:00Z").getTime());
        expect(pulse.onPaceRate30d).toBeCloseTo(1 / 3);
    });

    test("aligns overview cold accuracy to first graded attempt per canonical problem", () => {
        // Problem 100: missed on first attempt, then solved cold on retry
        // Problem 200: solved cold on first attempt
        const rows: PaceSubmissionRow[] = [
            row({
                id: 1,
                problem_id: 100,
                canonical_id: 100,
                is_correct: false,
                elapsed_ms: 300_000,
                created_at: "2026-11-20T12:00:00Z",
            }),
            row({
                id: 2,
                problem_id: 100,
                canonical_id: 100,
                is_correct: true,
                elapsed_ms: 240_000,
                created_at: "2026-11-26T12:00:00Z",
            }),
            row({
                id: 3,
                problem_id: 200,
                canonical_id: 200,
                is_correct: true,
                elapsed_ms: 300_000,
                created_at: "2026-11-26T12:05:00Z",
            }),
        ];

        const overview = computeOverviewSummary(rows);
        const bands = computeBandBreakdown(rows, "AIME");
        const topics = computeTopicPace(rows);

        // 1 of 2 canonical problems solved cold on first graded attempt (50%), NOT 2 of 3 (67%).
        expect(overview.distinct).toBe(2);
        expect(overview.coldGraded).toBe(2);
        expect(overview.coldCorrect).toBe(1);
        expect(overview.coldAccuracy).toBe(0.5);
        expect(bands[1].coldAccuracy).toBe(0.5);
        expect(topics[0].coldAccuracy).toBe(0.5);
    });

    test("excludes historical runaway timer rows (> 2h) from medians, pace, home focusBand, and AIME projection", () => {
        const twelveHours28Min = (12 * 60 + 28) * 60 * 1000;
        const nineHours4Min = (9 * 60 + 4) * 60 * 1000;
        expect(validAnalyticsElapsedMs(twelveHours28Min)).toBeNull();
        expect(validAnalyticsElapsedMs(MAX_ANALYTICS_ELAPSED_MS)).toBe(MAX_ANALYTICS_ELAPSED_MS);
        expect(validAnalyticsElapsedMs(0)).toBeNull();

        const now = new Date("2026-11-28T12:00:00Z").getTime();

        // Single corrupted 12h 28m AMC 8 #1-10 row should NOT poison Home focusBand or medians
        const amc8Rows: PaceSubmissionRow[] = [
            row({
                id: 10,
                n: 2,
                series_id: 8,
                series_name: "AMC 8",
                elapsed_ms: twelveHours28Min,
                is_correct: true,
                created_at: "2026-11-26T12:00:00Z",
            }),
        ];
        const amc8Bands = computeBandBreakdown(amc8Rows, "AMC 8");
        expect(amc8Bands[0].graded).toBe(1);
        expect(amc8Bands[0].coldAccuracy).toBe(1);
        expect(amc8Bands[0].medianTimeMs).toBeNull();
        expect(amc8Bands[0].onPaceRate).toBeNull();
        expect(amc8Bands[0].slowCount).toBe(0);

        const amc8Pulse = computeHomeTrainingPulse(amc8Rows, [], 8, now);
        expect(amc8Pulse.focusBand).toBeNull();
        expect(amc8Pulse.onPaceRate30d).toBeNull();
        expect(amc8Pulse.weekSolved).toBe(1);

        // Mixed normal + 9h 04m AIME rows: runaway row is excluded from median, onPaceRate, weekly trend, topic pace, and projection
        const aimeRows: PaceSubmissionRow[] = [
            row({ id: 1, n: 0, topic: "A", elapsed_ms: 300_000, is_correct: true, created_at: "2026-11-26T12:00:00Z" }),
            row({ id: 2, n: 1, topic: "A", elapsed_ms: 420_000, is_correct: true, created_at: "2026-11-26T13:00:00Z" }),
            row({
                id: 3,
                n: 2,
                topic: "A",
                elapsed_ms: nineHours4Min,
                is_correct: true,
                created_at: "2026-11-26T14:00:00Z",
            }),
        ];
        const aimeBands = computeBandBreakdown(aimeRows, "AIME");
        expect(aimeBands[0].medianTimeMs).toBe(360_000); // median of 300s & 420s, ignoring 9h 04m
        expect(aimeBands[0].onPaceRate).toBe(1); // 2/2 valid timed solves on target
        expect(aimeBands[0].slowCount).toBe(0);

        const overview = computeOverviewSummary(aimeRows);
        expect(overview.medianTimeMs).toBe(360_000);
        expect(overview.onPaceRate).toBe(1);
        expect(overview.excludedOutlierCount).toBe(1);

        const trend = computeWeeklyTrend(aimeRows, 4, now);
        expect(trend[3].medianTimeMs).toBe(360_000);
        expect(trend[3].onPaceCorrect).toBe(2);

        const topics = computeTopicPace(aimeRows);
        expect(topics[0].medianTimeMs).toBe(360_000);
        expect(topics[0].onPaceRate).toBe(1);

        const proj = projectAimeScore(aimeBands)!;
        expect(proj.firstFiveMinutes).toBeLessThan(60); // Not poisoned by 544m
    });
});
