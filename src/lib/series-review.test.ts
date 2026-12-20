import { describe, expect, test } from "bun:test";
import {
    applySeriesProblemDebrief,
    normalizeReviewProblem,
    reviewRowLabel,
    seriesProblemStatus,
    summarizeSeriesTestCoverage,
    type SeriesReviewProblem,
    type SeriesReviewTest,
} from "./series-review";

describe("series review canonical progress", () => {
    const canonicalProgress = {
        times_seen: 3,
        times_correct: 2,
        times_reviewed: 3,
        times_skipped: 0,
        last_correct: true,
        last_reviewed_at: "2026-08-01T12:00:00Z",
        last_submission_at: "2026-08-01T12:00:00Z",
        next_review_at: "2026-08-05T12:00:00Z",
        solved: true,
        mastery: "confident" as const,
        engagement: "revisit" as const,
    };

    test("canonical placement uses its own progress", () => {
        const problem = normalizeReviewProblem({
            id: 39563,
            n: 11,
            canonical_id: null,
            problem_progress: [canonicalProgress],
            canonical: null,
        });

        expect(problem.stateProblemId).toBe(39563);
        expect(problem.progress).toEqual(canonicalProgress);
    });

    test("alias placement inherits canonical progress and debrief", () => {
        const canonicalDebrief = {
            requeue_after: "2026-08-06T12:00:00Z",
            requeue_reason: "missed" as const,
            bottleneck: "missed_insight" as const,
            takeaway: "Look at parity",
            bookmarked: true,
        };
        const problem = normalizeReviewProblem({
            id: 40705,
            n: 8,
            canonical_id: 39563,
            problem_progress: [{ ...canonicalProgress, times_correct: 0, solved: false }],
            problem_debriefs: [],
            canonical: {
                problem_progress: [canonicalProgress],
                problem_debriefs: [canonicalDebrief],
            },
        });

        expect(problem.id).toBe(40705);
        expect(problem.stateProblemId).toBe(39563);
        expect(problem.progress).toEqual(canonicalProgress);
        expect(problem.debrief).toEqual(canonicalDebrief);
        expect(seriesProblemStatus(problem)).toBe("in_review");
    });

    test("debrief update propagates to every shared placement", () => {
        const alias: SeriesReviewProblem = {
            id: 40705,
            n: 8,
            stateProblemId: 39563,
            progress: canonicalProgress,
            debrief: null,
        };
        const updated = applySeriesProblemDebrief(alias, {
            user_id: "u1",
            problem_id: 39563,
            bottleneck: "slow_approach",
            takeaway: "Use Vieta",
            requeue_after: "2026-08-10T00:00:00Z",
            requeue_reason: "slow",
            bookmarked: true,
            last_debriefed_at: "2026-08-05T00:00:00Z",
            created_at: "2026-08-05T00:00:00Z",
            updated_at: "2026-08-05T00:00:00Z",
        });

        expect(updated.debrief).toEqual({
            bottleneck: "slow_approach",
            takeaway: "Use Vieta",
            requeue_after: "2026-08-10T00:00:00Z",
            requeue_reason: "slow",
            bookmarked: true,
        });
        expect(seriesProblemStatus(updated)).toBe("in_review");
    });

    test("debrief update does not alter an unrelated placement", () => {
        const problem: SeriesReviewProblem = {
            id: 1,
            n: 0,
            stateProblemId: 1,
            progress: null,
            debrief: null,
        };

        expect(
            applySeriesProblemDebrief(problem, {
                user_id: "u1",
                problem_id: 2,
                bottleneck: null,
                takeaway: null,
                requeue_after: null,
                requeue_reason: null,
                bookmarked: true,
                last_debriefed_at: null,
                created_at: "2026-08-05T00:00:00Z",
                updated_at: "2026-08-05T00:00:00Z",
            }),
        ).toBe(problem);
    });

    test("reviewRowLabel formats division and format, or falls back to test name", () => {
        const amcTest: SeriesReviewTest = {
            id: 1,
            name: "2024 AMC 10A",
            year: 2024,
            division: null,
            division_order: null,
            format: "A",
            format_order: 1,
            problems: [],
        };
        expect(reviewRowLabel(amcTest)).toBe("A");

        const mathcountsTest: SeriesReviewTest = {
            id: 2,
            name: "2024 Chapter Sprint",
            year: 2024,
            division: "Chapter",
            division_order: 1,
            format: "Sprint",
            format_order: 1,
            problems: [],
        };
        expect(reviewRowLabel(mathcountsTest)).toBe("Chapter · Sprint");
    });

    test("reviewRowLabel distinguishes Fall AMC tests as Fall A / Fall B", () => {
        const springA: SeriesReviewTest = {
            id: 52,
            name: "2021 AMC 10A",
            year: 2021,
            division: null,
            division_order: null,
            format: "A",
            format_order: 10,
            problems: [],
        };
        const fallA: SeriesReviewTest = {
            id: 50,
            name: "2021 Fall AMC 10A",
            year: 2021,
            division: null,
            division_order: null,
            format: "A",
            format_order: 10,
            problems: [],
        };
        const springB: SeriesReviewTest = {
            id: 53,
            name: "2021 AMC 10B",
            year: 2021,
            division: null,
            division_order: null,
            format: "B",
            format_order: 20,
            problems: [],
        };
        const fallB: SeriesReviewTest = {
            id: 51,
            name: "2021 Fall AMC 10B",
            year: 2021,
            division: null,
            division_order: null,
            format: "B",
            format_order: 20,
            problems: [],
        };

        expect(reviewRowLabel(springA)).toBe("A");
        expect(reviewRowLabel(fallA)).toBe("Fall A");
        expect(reviewRowLabel(springB)).toBe("B");
        expect(reviewRowLabel(fallB)).toBe("Fall B");

        // Format is null fallback preserved
        const omoFall: SeriesReviewTest = {
            id: 515,
            name: "2012 OMO Fall",
            year: 2012,
            division: null,
            division_order: null,
            format: null,
            format_order: null,
            problems: [],
        };
        expect(reviewRowLabel(omoFall)).toBe("OMO Fall");
    });

    test("summarizeSeriesTestCoverage identifies clean vs partially seen mock papers", () => {
        const now = Date.parse("2026-08-07T00:00:00Z");
        const cleanTest: SeriesReviewTest = {
            id: 10,
            name: "2024 AIME II",
            year: 2024,
            division: null,
            division_order: null,
            format: "II",
            format_order: 2,
            problems: [
                { id: 1001, n: 0, stateProblemId: 1001, progress: null, debrief: null },
                { id: 1002, n: 1, stateProblemId: 1002, progress: null, debrief: null },
            ],
        };
        const partialTest: SeriesReviewTest = {
            id: 11,
            name: "2024 AIME I",
            year: 2024,
            division: null,
            division_order: null,
            format: "I",
            format_order: 1,
            problems: [
                {
                    id: 1101,
                    n: 0,
                    stateProblemId: 1101,
                    progress: canonicalProgress,
                    debrief: null,
                },
                {
                    id: 1102,
                    n: 1,
                    stateProblemId: 1102,
                    progress: canonicalProgress,
                    debrief: {
                        requeue_after: "2026-08-06T00:00:00Z",
                        requeue_reason: "slow",
                        bottleneck: "slow_approach",
                        takeaway: null,
                        bookmarked: false,
                    },
                },
                {
                    id: 1103,
                    n: 2,
                    stateProblemId: 1103,
                    progress: { ...canonicalProgress, times_correct: 0, solved: false, last_correct: false },
                    debrief: null,
                },
                { id: 1104, n: 3, stateProblemId: 1104, progress: null, debrief: null },
            ],
        };

        const map = summarizeSeriesTestCoverage([cleanTest, partialTest], now);
        const cleanCov = map.get(10)!;
        expect(cleanCov.isClean).toBe(true);
        expect(cleanCov.seen).toBe(0);
        expect(cleanCov.unseen).toBe(2);

        const partialCov = map.get(11)!;
        expect(partialCov.isClean).toBe(false);
        expect(partialCov.seen).toBe(3);
        expect(partialCov.unseen).toBe(1);
        expect(partialCov.mastered).toBe(1);
        expect(partialCov.inReview).toBe(1);
        expect(partialCov.needsWork).toBe(1);
        expect(partialCov.due).toBe(1);
        expect(partialCov.cells.map((c) => c.status)).toEqual([
            "mastered",
            "in_review",
            "needs_work",
            "unseen",
        ]);
    });
});
