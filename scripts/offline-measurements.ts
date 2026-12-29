import { buildFixturePackage, GEOMETRY_SCOPE, geometryFixtureProblems } from "../src/lib/offline/fixtures";
import { runPracticeQuery, type QueryCandidate } from "../src/lib/offline/query";
import type { OfflinePlacement, OfflineProblem, PracticeQuery } from "../src/lib/offline/types";

const encoder = new TextEncoder();

function bytes(value: unknown): number {
    return encoder.encode(JSON.stringify(value)).byteLength;
}

const PACKAGE_ID = "00000000-0000-4000-8000-0000000000bb";

function candidate(id: number): QueryCandidate {
    const topic = ["A", "C", "G", "N"][id % 4];
    const seriesId = (id % 12) + 1;
    const problem: OfflineProblem = {
        canonicalId: id,
        contentRevision: "measurement",
        statement: `Synthetic problem ${id}: solve $x_${id} + 1 = 2$.`,
        topic,
        choices: ["1"],
        answerIndex: 0,
        answerStatus: "known",
        officialSolutions: id % 2 ? ["Subtract one."] : null,
        verified: id % 3 !== 0,
        isComputational: id % 2 === 0,
        responseKind: "short_answer",
        aopsId: null,
        tags: null,
        difficulty: null,
        quality: null,
        notes: null,
        builtAt: "2026-08-13T00:00:00.000Z",
        assetKeys: [],
    };
    const placement: OfflinePlacement = {
        packageRevision: "measurement",
        placementId: id,
        canonicalId: id,
        testId: id,
        problemNumber: id % 25,
        topic,
        test: {
            name: `Series ${seriesId} test`,
            seriesId,
            division: id % 2 ? "A" : "B",
            format: "Sprint",
            year: 2026,
            aopsCategoryId: null,
        },
        series: { id: seriesId, name: `Series ${seriesId}` },
    };
    return {
        canonicalId: id,
        problem,
        sourcePackageIds: [PACKAGE_ID],
        placements: [placement],
        rating:
            id % 10 === 0
                ? null
                : {
                      canonicalId: id,
                      rating: 700 + (id % 1600),
                      rd: 80,
                      attempts: 5,
                  },
        progress:
            id % 5 === 0
                ? {
                      times_seen: 0,
                      times_correct: 0,
                      times_reviewed: 0,
                      times_skipped: 0,
                      last_correct: null,
                      last_reviewed_at: null,
                      last_submission_at: null,
                      solved: false,
                  }
                : null,
        debrief: null,
        progressIsProvisional: false,
    };
}

const base: PracticeQuery = {
    version: 2,
    intent: "practice",
    userId: "00000000-0000-4000-8000-0000000000aa",
    packageIds: [PACKAGE_ID],
    filters: {
        topic: [],
        seriesIds: [],
        seriesScopes: {},
        ratingBand: null,
        verifiedOnly: false,
        computational: null,
        answerAvailability: "with",
        solutionAvailability: "any",
        timesSeen: [0, 0],
        timesReviewed: null,
        timesCorrect: null,
        timesSkipped: null,
        lastSubmissionCutoff: null,
        lastSubmissionWindow: "outside",
        lastOutcome: "any",
    },
    excludeCanonicalIds: [],
    order: { kind: "nearest-rating", seed: "measurement", ratingCenter: 1200 },
    limit: 20,
};

function percentile(values: number[], fraction: number): number {
    return values[Math.min(values.length - 1, Math.floor(values.length * fraction))];
}

function measure(candidates: QueryCandidate[], query: PracticeQuery) {
    for (let i = 0; i < 10; i += 1) runPracticeQuery(candidates, query);
    const samples: number[] = [];
    for (let i = 0; i < 100; i += 1) {
        const start = performance.now();
        runPracticeQuery(candidates, query);
        samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    return {
        p50Ms: Number(percentile(samples, 0.5).toFixed(3)),
        p95Ms: Number(percentile(samples, 0.95).toFixed(3)),
    };
}

const fixture = await buildFixturePackage({
    userId: base.userId,
    scope: GEOMETRY_SCOPE,
    problems: geometryFixtureProblems(),
    pageSize: 2,
});
const candidates = Array.from({ length: 10_000 }, (_, index) => candidate(index + 1));

const results = {
    measuredAt: new Date().toISOString(),
    fixturePayload: {
        canonicals: fixture.created.problemCount,
        placements: fixture.created.placementCount,
        jsonBytes: bytes(fixture.pages),
    },
    candidateQuery: {
        counts: [100, 1_000, 10_000].map((count) => ({
            count,
            unfiltered: measure(candidates.slice(0, count), base),
            compound: measure(candidates.slice(0, count), {
                ...base,
                filters: {
                    ...base.filters,
                    topic: ["G"],
                    seriesIds: ["3", "7", "11"],
                    ratingBand: [1000, 1400],
                    verifiedOnly: true,
                    computational: true,
                    solutionAvailability: "with",
                    timesSeen: null,
                    lastOutcome: "any",
                },
            }),
        })),
    },
};

console.log(JSON.stringify(results, null, 2));
