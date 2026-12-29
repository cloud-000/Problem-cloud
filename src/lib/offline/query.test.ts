import { describe, expect, test } from "bun:test";
import {
    coverageOf,
    missingCoverage,
    orderCandidates,
    placementMatchesScope,
    practiceEligible,
    runBrowseQuery,
    runPracticeQuery,
    seededRank,
    type QueryCandidate,
} from "./query";
import { BROWSE_INTENT, type OfflinePlacement, type OfflineProblem, type PracticeQuery } from "./types";

function placement(overrides: Partial<OfflinePlacement> & { placementId: number }): OfflinePlacement {
    return {
        packageRevision: "r",
        canonicalId: 1,
        testId: 1,
        problemNumber: 0,
        topic: "G",
        test: {
            name: "2024 AMC 10A",
            seriesId: 10,
            division: "A",
            format: "Sprint",
            year: 2024,
            aopsCategoryId: null,
        },
        series: { id: 10, name: "AMC 10" },
        ...overrides,
    };
}

function problem(overrides: Partial<OfflineProblem> = {}): OfflineProblem {
    return {
        canonicalId: 1,
        contentRevision: "c",
        statement: "A statement.",
        topic: "G",
        choices: ["7"],
        answerIndex: 0,
        answerStatus: "known",
        officialSolutions: null,
        verified: true,
        isComputational: true,
        responseKind: "short_answer",
        aopsId: null,
        tags: null,
        difficulty: null,
        quality: null,
        notes: null,
        builtAt: "2026-01-01T00:00:00.000Z",
        assetKeys: [],
        ...overrides,
    };
}

function candidate(canonicalId: number, overrides: Partial<QueryCandidate> = {}): QueryCandidate {
    return {
        canonicalId,
        sourcePackageIds: ["package-a"],
        problem: problem({ canonicalId }),
        placements: [placement({ placementId: canonicalId, canonicalId })],
        rating: null,
        progress: null,
        debrief: null,
        progressIsProvisional: false,
        ...overrides,
    };
}

const filters: PracticeQuery["filters"] = {
    topic: [],
    seriesIds: [],
    seriesScopes: {},
    ratingBand: null,
    verifiedOnly: false,
    computational: null,
    answerAvailability: "with",
    solutionAvailability: "any",
    timesSeen: null,
    timesReviewed: null,
    timesCorrect: null,
    timesSkipped: null,
    lastSubmissionCutoff: null,
    lastSubmissionWindow: "outside",
    lastOutcome: "any",
};

function query(overrides: Partial<PracticeQuery> = {}): PracticeQuery {
    return {
        version: 2,
        intent: "practice",
        userId: "u",
        packageIds: [],
        filters,
        excludeCanonicalIds: [],
        order: { kind: "seeded-random", seed: "seed", ratingCenter: null },
        limit: 10,
        ...overrides,
    };
}

describe("scope matching is placement-aware", () => {
    test("a series scope narrows that series and only that series", () => {
        const amc10a = placement({ placementId: 1 });
        const amc12b = placement({
            placementId: 2,
            test: {
                name: "2024 AMC 12B",
                seriesId: 20,
                division: "B",
                format: "Sprint",
                year: 2024,
                aopsCategoryId: null,
            },
            series: { id: 20, name: "AMC 12" },
        });
        const scoped = {
            topic: [],
            seriesIds: ["10", "20"],
            seriesScopes: { "10": { divisions: ["A"], formats: [] } },
        };
        expect(placementMatchesScope(amc10a, scoped)).toBe(true);
        expect(placementMatchesScope(amc12b, scoped)).toBe(true);
    });

    test("yearRange and problemNumbers filter placements inclusively", () => {
        const p = placement({ placementId: 1, problemNumber: 9 }); // displayed #10
        expect(
            placementMatchesScope(p, {
                topic: [],
                seriesIds: ["10"],
                seriesScopes: {
                    "10": { divisions: [], formats: [], problemNumbers: [10, 15], yearRange: [2020, 2024] },
                },
            }),
        ).toBe(true);
        expect(
            placementMatchesScope(p, {
                topic: [],
                seriesIds: ["10"],
                seriesScopes: {
                    "10": { divisions: [], formats: [], problemNumbers: [11, 15], yearRange: [2020, 2024] },
                },
            }),
        ).toBe(false);
    });
});

describe("Practice v2 eligibility and history filters", () => {
    test("excludes non-standalone and blank statements", () => {
        expect(practiceEligible(candidate(1, { problem: problem({ standalone: false }) }), filters)).toBe(false);
        expect(practiceEligible(candidate(1, { problem: problem({ statement: "   " }) }), filters)).toBe(false);
        expect(practiceEligible(candidate(1), filters)).toBe(true);
    });

    test("filters by timesSeen, timesReviewed, lastOutcome, and lastSubmissionCutoff", () => {
        const seenIncorrect = candidate(1, {
            progress: {
                times_seen: 2,
                times_reviewed: 2,
                times_correct: 0,
                times_skipped: 0,
                last_correct: false,
                last_reviewed_at: "2026-08-01T00:00:00.000Z",
                last_submission_at: "2026-08-01T00:00:00.000Z",
                solved: false,
            },
        });
        const unseen = candidate(2);

        expect(
            runPracticeQuery([seenIncorrect, unseen], query({ filters: { ...filters, timesSeen: [0, 0] } })).problems.map(
                (p) => p.canonicalId,
            ),
        ).toEqual([2]);

        expect(
            runPracticeQuery(
                [seenIncorrect, unseen],
                query({ filters: { ...filters, timesReviewed: [1, 100], lastOutcome: "incorrect" } }),
            ).problems.map((p) => p.canonicalId),
        ).toEqual([1]);

        expect(
            runPracticeQuery(
                [seenIncorrect, unseen],
                query({
                    filters: {
                        ...filters,
                        lastSubmissionCutoff: "2026-08-10T00:00:00.000Z",
                        lastSubmissionWindow: "outside",
                    },
                }),
            ).problems.map((p) => p.canonicalId),
        ).toHaveLength(2);

        expect(
            runPracticeQuery(
                [seenIncorrect, unseen],
                query({
                    filters: {
                        ...filters,
                        lastSubmissionCutoff: "2026-07-15T00:00:00.000Z",
                        lastSubmissionWindow: "within",
                    },
                }),
            ).problems.map((p) => p.canonicalId),
        ).toEqual([1]);
    });

    test("supports tagGroups with any/all semantics", () => {
        const p1 = candidate(1, { problem: problem({ canonicalId: 1, tags: ["vieta", "polynomials"] }) });
        const p2 = candidate(2, { problem: problem({ canonicalId: 2, tags: ["vieta"] }) });

        expect(
            runPracticeQuery(
                [p1, p2],
                query({ filters: { ...filters, tagGroups: [["vieta"], ["polynomials"]], tagMatch: "all" } }),
            ).problems.map((p) => p.canonicalId),
        ).toEqual([1]);

        expect(
            runPracticeQuery(
                [p1, p2],
                query({ filters: { ...filters, tagGroups: [["vieta"], ["polynomials"]], tagMatch: "any" } }),
            ).problems.map((p) => p.canonicalId),
        ).toHaveLength(2);
    });
});

describe("ordering and coverage", () => {
    test("seededRank is deterministic and nearest-rating tiers in-band, rated, unrated", () => {
        expect(seededRank("s", 42)).toBe(seededRank("s", 42));
        const c1 = candidate(1, { rating: { canonicalId: 1, rating: 1210, rd: 50, attempts: 10 } });
        const c2 = candidate(2, { rating: { canonicalId: 2, rating: 1600, rd: 50, attempts: 10 } });
        const c3 = candidate(3, { rating: null });
        const ordered = orderCandidates(
            [c3, c2, c1],
            { kind: "nearest-rating", seed: "s", ratingCenter: 1200 },
            [1100, 1300],
        );
        expect(ordered.map((c) => c.canonicalId)).toEqual([1, 2, 3]);
    });

    test("oldest order sorts by last_submission_at ascending (nulls first)", () => {
        const a = candidate(1, {
            progress: {
                times_seen: 1,
                times_reviewed: 1,
                times_correct: 1,
                times_skipped: 0,
                last_correct: true,
                last_reviewed_at: "2026-08-05T00:00:00.000Z",
                last_submission_at: "2026-08-05T00:00:00.000Z",
                solved: true,
            },
        });
        const b = candidate(2, {
            progress: {
                times_seen: 1,
                times_reviewed: 1,
                times_correct: 1,
                times_skipped: 0,
                last_correct: true,
                last_reviewed_at: "2026-08-01T00:00:00.000Z",
                last_submission_at: "2026-08-01T00:00:00.000Z",
                solved: true,
            },
        });
        const c = candidate(3);
        const ordered = orderCandidates([a, b, c], { kind: "oldest", seed: "s", ratingCenter: null }, null);
        expect(ordered.map((x) => x.canonicalId)).toEqual([3, 2, 1]);
    });

    test("missingCoverage reports topics and series outside downloaded packages", () => {
        const cov = coverageOf([candidate(1)]);
        expect(missingCoverage({ topic: ["G", "A"], seriesIds: ["10", "99"] }, cov)).toEqual({
            topic: ["A"],
            seriesIds: ["99"],
        });
    });

    test("runBrowseQuery filters by Review v1 reviewStatus using candidate debrief", () => {
        const inReview = candidate(1, {
            progress: {
                times_seen: 1,
                times_reviewed: 1,
                times_correct: 1,
                times_skipped: 0,
                last_correct: true,
                last_reviewed_at: "2026-08-01T00:00:00.000Z",
                last_submission_at: "2026-08-01T00:00:00.000Z",
                solved: true,
            },
            debrief: {
                user_id: "u",
                problem_id: 1,
                bottleneck: null,
                takeaway: null,
                requeue_after: "2026-08-19T00:00:00.000Z",
                requeue_reason: "slow",
                bookmarked: false,
                last_debriefed_at: null,
                created_at: "2026-08-01T00:00:00.000Z",
                updated_at: "2026-08-01T00:00:00.000Z",
            },
        });
        const unseen = candidate(2);
        const res = runBrowseQuery([inReview, unseen], {
            version: 2,
            intent: BROWSE_INTENT,
            userId: "u",
            packageIds: [],
            filters: { reviewStatus: ["in_review"] },
            offset: 0,
            limit: 10,
        });
        expect(res.problems.map((p) => p.canonicalId)).toEqual([1]);
    });
});
