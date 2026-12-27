import { describe, expect, test } from "bun:test";
import type { ProblemRow } from "#lib/library.js";
import { createSession, defaultPracticeSettings, type PracticeResult } from "#lib/trainer.js";
import type { TrainerDataSource, TrainerProblem } from "#lib/trainer-data-source.js";
import { buildReviewSettings, buildPresetSettings, type SeriesOption } from "#lib/practice/presets.js";
import {
    CANDIDATE_POOL_SIZE,
    createPracticeQueue,
    extractProblemYear,
    isOfficialAmcOrAimeProblem,
    scorePracticeCandidate,
    selectBestCandidate,
} from "#lib/practice/queue.js";

const SERIES: SeriesOption[] = [
    { value: "1", label: "AMC 10" },
    { value: "2", label: "AIME" },
    { value: "3", label: "HMMT" },
];

function makeProblem(
    id: number,
    options: {
        canonicalId?: number | null;
        label?: string;
        testName?: string;
        topic?: string | null;
        quality?: number | null;
        rating?: number | null;
    } = {},
): ProblemRow {
    const label = options.label ?? "AIME";
    return {
        id,
        canonical_id: options.canonicalId ?? null,
        n: 0,
        statement: `Problem ${id}`,
        choices: ["100"],
        answer_index: 0,
        answer_status: "known",
        topic: options.topic ?? null,
        quality: options.quality ?? 0,
        rating: options.rating != null ? { rating: options.rating, rd: 60, attempts: 10 } : null,
        tests: {
            id: 1,
            name: options.testName ?? `2020 ${label}`,
            series_id: label === "AIME" ? 2 : label === "HMMT" ? 3 : 1,
            series: { name: label },
        },
    } as unknown as ProblemRow;
}

function makeSource(overrides: Partial<TrainerDataSource>): TrainerDataSource {
    return {
        kind: "online",
        capabilities: {} as TrainerDataSource["capabilities"],
        queryProblems: async () => ({ problem: null, source: "practice", progress: null }),
        getProblem: async () => null,
        getEffectiveProgress: async () => null,
        getPlayerRating: async () => null,
        loadSession: async () => null,
        getSeriesOptions: async () => SERIES,
        getSeriesDimensions: async () => [],
        getSeriesNumberLine: async () => 0,
        getSeriesYearSpan: async () => null,
        getSessionProblemIds: async () => [],
        getOlderSubmission: async () => null,
        getSessionHistory: async () => [],
        getTestProblems: async () => [],
        getProblemsByIds: async () => [],
        recordTestSubmissions: async () => {},
        updateSettings: async () => {},
        recordSubmission: async () => ({ submissionId: null, operationId: null }),
        setMastery: async () => {},
        setEngagement: async () => {},
        setCurrentProblem: async () => {},
        finishSession: async () => {},
        syncVersion: async () => null,
        ...overrides,
    };
}

describe("practice candidate scoring", () => {
    test("extracts competition years and detects official AMC/AIME papers", () => {
        expect(extractProblemYear(makeProblem(1, { testName: "2024 AMC 10A", label: "AMC 10" }))).toBe(2024);
        expect(extractProblemYear(makeProblem(2, { testName: "1989 AIME", label: "AIME" }))).toBe(1989);
        expect(extractProblemYear(makeProblem(3, { testName: "Mock Set", label: "Custom" }))).toBeNull();

        expect(isOfficialAmcOrAimeProblem(makeProblem(1, { testName: "2024 AMC 10A", label: "AMC 10" }))).toBe(true);
        expect(isOfficialAmcOrAimeProblem(makeProblem(2, { testName: "2025 AIME I", label: "AIME" }))).toBe(true);
        expect(isOfficialAmcOrAimeProblem(makeProblem(3, { testName: "2024 HMMT Feb", label: "HMMT" }))).toBe(false);
    });

    test("rotates topics, prefers higher quality & modern era, and avoids reserved official mock years", () => {
        const recentA = makeProblem(1, { topic: "A", quality: 3, testName: "2018 HMMT", label: "HMMT" });
        const freshG = makeProblem(2, { topic: "G", quality: 3, testName: "2018 HMMT", label: "HMMT" });
        const pickedTopic = selectBestCandidate(
            [
                { problem: recentA, progress: null, source: "practice" },
                { problem: freshG, progress: null, source: "practice" },
            ],
            { recentTopics: ["C", "A"], random: () => 0.5 },
        );
        expect(pickedTopic?.problem?.id).toBe(2);

        // Quality preference: quality 4 beats quality 0 and quality 1
        const lowQ = makeProblem(10, { topic: "N", quality: 1, testName: "2018 HMMT", label: "HMMT" });
        const neutralQ = makeProblem(11, { topic: "N", quality: 0, testName: "2018 HMMT", label: "HMMT" });
        const highQ = makeProblem(12, { topic: "N", quality: 4, testName: "2018 HMMT", label: "HMMT" });
        expect(scorePracticeCandidate(highQ, { random: () => 0.5 })).toBeGreaterThan(
            scorePracticeCandidate(neutralQ, { random: () => 0.5 }),
        );
        expect(scorePracticeCandidate(neutralQ, { random: () => 0.5 })).toBeGreaterThan(
            scorePracticeCandidate(lowQ, { random: () => 0.5 }),
        );

        // Era recency: modern (>= 2010) beats vintage (< 1995) unless explicit year range is set
        const vintage = makeProblem(20, { topic: "C", quality: 3, testName: "1988 AIME", label: "AIME" });
        const modern = makeProblem(21, { topic: "C", quality: 3, testName: "2019 AIME I", label: "AIME" });
        expect(scorePracticeCandidate(modern, { random: () => 0.5 })).toBeGreaterThan(
            scorePracticeCandidate(vintage, { random: () => 0.5 }),
        );
        expect(
            scorePracticeCandidate(modern, { hasExplicitYearRange: true, random: () => 0.5 }),
        ).toBe(scorePracticeCandidate(vintage, { hasExplicitYearRange: true, random: () => 0.5 }));

        // Reserved recent official AMC/AIME mock years penalized heavily when alternatives exist
        const reservedAime = makeProblem(30, { topic: "G", quality: 5, testName: "2025 AIME I", label: "AIME" });
        const olderAime = makeProblem(31, { topic: "G", quality: 3, testName: "2018 AIME I", label: "AIME" });
        const pickedMockSafe = selectBestCandidate(
            [
                { problem: reservedAime, progress: null, source: "practice" },
                { problem: olderAime, progress: null, source: "practice" },
            ],
            { avoidReservedMockYears: true, currentYear: 2026, random: () => 0.5 },
        );
        expect(pickedMockSafe?.problem?.id).toBe(31);

        // Invitational problem from 2025 is NOT penalized as an official AMC/AIME mock paper
        const recentHmmt = makeProblem(32, { topic: "G", quality: 4, testName: "2025 HMMT", label: "HMMT" });
        const pickedHmmt = selectBestCandidate(
            [
                { problem: reservedAime, progress: null, source: "practice" },
                { problem: recentHmmt, progress: null, source: "practice" },
            ],
            { avoidReservedMockYears: true, currentYear: 2026, random: () => 0.5 },
        );
        expect(pickedHmmt?.problem?.id).toBe(32);
    });
});

describe("practice prefetch queue", () => {
    test("core_mix uses rating-relative 3-slot bands (rated & unrated) and rotates topics via candidate scoring", async () => {
        const session = createSession();
        const requestedBands: [number, number][] = [];
        let nextId = 1;
        // Each draw consumes 1 roll for slot selection + 4 rolls for the 4 candidates' tie-break jitter.
        const rolls = [
            0.9, 0.5, 0.5, 0.5, 0.5, // draw 0 -> core (stretch blocked on draw 0)
            0.0, 0.5, 0.5, 0.5, 0.5, // draw 1 -> fluency
            0.95, 0.5, 0.5, 0.5, 0.5, // draw 2 -> stretch
        ];
        let rollIdx = 0;

        const source = makeSource({
            drawBatch: async (settings, shadow, batchSize) => {
                expect(settings.adaptive).toBe(false);
                expect(batchSize).toBe(CANDIDATE_POOL_SIZE);
                requestedBands.push([...settings.difficulty] as [number, number]);
                const topics = ["A", "C", "G", "N"];
                return topics
                    .map((topic) => makeProblem(nextId++, { topic, quality: 4, testName: "2019 HMMT", label: "HMMT" }))
                    .filter((p) => !shadow.shownIds.has(p.id))
                    .map((problem): PracticeResult => ({ problem, progress: null, source: "practice" }));
            },
        });

        const queue = createPracticeQueue({
            session,
            source,
            series: () => SERIES,
            ratingCenter: () => 1600,
            targetBufferSize: 3,
            year: 2026,
            random: () => rolls[rollIdx++ % rolls.length]!,
        });

        const coreMix = buildPresetSettings("core_mix", SERIES, { year: 2026 })!;
        queue.configure(coreMix, "core_mix");
        await queue.warm();

        expect(queue.bufferedCount()).toBe(3);
        const first = await queue.take();
        const second = await queue.take();
        const third = await queue.take();

        expect(first.preset).toBe("core_mix");
        expect(first.slot).toBe("core");
        expect(second.slot).toBe("fluency");
        expect(third.slot).toBe("stretch");

        expect(requestedBands.slice(0, 3)).toEqual([
            [1530, 1690], // core: 1600 + 10 ± 80
            [1380, 1540], // fluency: 1600 - 140 ± 80
            [1680, 1840], // stretch: 1600 + 160 ± 80
        ]);

        // Topics should rotate across the 3 draws instead of repeating "A"
        expect(first.problem?.topic).not.toBe(second.problem?.topic);
        expect(second.problem?.topic).not.toBe(third.problem?.topic);
    });

    test("warm_up and stretch resolve explicit shifted rating bands around ratingCenter and unrated fallbacks", async () => {
        const session = createSession();
        const seenBands: [number, number][] = [];
        let idSeq = 1;

        const source = makeSource({
            drawBatch: async (settings, shadow) => {
                expect(settings.adaptive).toBe(false);
                seenBands.push([...settings.difficulty] as [number, number]);
                const p = makeProblem(idSeq++, { topic: "A", quality: 4, testName: "2018 HMMT", label: "HMMT" });
                return shadow.shownIds.has(p.id) ? [] : [{ problem: p, progress: null, source: "practice" }];
            },
        });

        let rating: number | null = 1600;
        const queue = createPracticeQueue({
            session,
            source,
            series: () => SERIES,
            ratingCenter: () => rating,
            targetBufferSize: 1,
            year: 2026,
            random: () => 0.5,
        });

        // Rated warm_up -> 1600 - 180 ± 100 = [1320, 1520]
        queue.configure(buildPresetSettings("warm_up", SERIES)!, "warm_up");
        await queue.take();
        expect(seenBands.at(-1)).toEqual([1320, 1520]);

        // Rated stretch -> 1600 + 190 ± 100 = [1690, 1890]
        queue.configure(buildPresetSettings("stretch", SERIES)!, "stretch");
        await queue.take();
        expect(seenBands.at(-1)).toEqual([1690, 1890]);

        // Unrated fallbacks
        rating = null;
        queue.clear();
        queue.configure(buildPresetSettings("warm_up", SERIES)!, "warm_up");
        await queue.take();
        expect(seenBands.at(-1)).toEqual([900, 1250]);

        queue.configure(buildPresetSettings("stretch", SERIES)!, "stretch");
        await queue.take();
        expect(seenBands.at(-1)).toEqual([1650, 2000]);
    });

    test("uses drawBatch candidate pool, does not mutate shownIds, and skips shown items on take", async () => {
        const session = createSession();
        let drawCalls = 0;
        const p1 = makeProblem(1, { topic: "A", quality: 5, testName: "2018 HMMT", label: "HMMT" });
        const p2 = makeProblem(2, { topic: "C", quality: 4, testName: "2018 HMMT", label: "HMMT" });
        const p3 = makeProblem(3, { topic: "G", quality: 4, testName: "2018 HMMT", label: "HMMT" });
        const p4 = makeProblem(4, { topic: "N", quality: 3, testName: "2018 HMMT", label: "HMMT" });

        const source = makeSource({
            drawBatch: async (_settings, shadow, batchSize) => {
                drawCalls += 1;
                expect(batchSize).toBeGreaterThanOrEqual(CANDIDATE_POOL_SIZE);
                const pool = [p1, p2, p3, p4].filter((p) => !shadow.shownIds.has(p.id));
                return pool.map((problem): PracticeResult => ({
                    problem,
                    progress: null,
                    source: "practice",
                }));
            },
        });

        const queue = createPracticeQueue({
            session,
            source,
            series: () => SERIES,
            targetBufferSize: 3,
            random: () => 0.5,
        });

        const warmUp = buildPresetSettings("warm_up", SERIES, { year: 2026 })!;
        queue.configure(warmUp, "warm_up");
        await queue.warm();
        expect(queue.bufferedCount()).toBe(3);
        expect(session.shownIds.size).toBe(0);
        expect(drawCalls).toBe(1);

        // Reconfiguring with equivalent selection key (different focusMode) keeps buffer!
        queue.configure({ ...warmUp, focusMode: true }, "warm_up");
        expect(queue.bufferedCount()).toBe(3);

        // Simulate problems 1 and 2 becoming shown externally before take()
        session.shownIds.add(1);
        session.shownIds.add(2);
        const drawn = await queue.take();
        expect(drawn.problem?.id).toBe(3);
        expect(drawn.preset).toBe("warm_up");
        await new Promise((r) => setTimeout(r, 10));
        expect(queue.bufferedCount()).toBe(1);
        expect(drawCalls).toBe(2);
    });

    test("configure bump discards stale buffer and ignores in-flight responses from old generation", async () => {
        const session = createSession();
        let resolveSlow!: (val: PracticeResult[]) => void;
        let call = 0;

        const source = makeSource({
            drawBatch: async () => {
                call += 1;
                if (call === 1) {
                    return await new Promise<PracticeResult[]>((resolve) => {
                        resolveSlow = resolve;
                    });
                }
                return [{ problem: makeProblem(200), progress: null, source: "practice" }];
            },
        });

        const queue = createPracticeQueue({
            session,
            source,
            series: () => SERIES,
            targetBufferSize: 2,
        });

        const warmUp = buildPresetSettings("warm_up", SERIES, { year: 2026 })!;
        const stretch = buildPresetSettings("stretch", SERIES, { year: 2026 })!;

        queue.configure(warmUp, "warm_up");
        const warmPromise = queue.warm();

        queue.configure(stretch, "stretch");
        resolveSlow([{ problem: makeProblem(100), progress: null, source: "practice" }]);
        await warmPromise;

        expect(queue.bufferedCount()).toBe(0);
        const drawn = await queue.take();
        expect(drawn.problem?.id).toBe(200);
        expect(drawn.preset).toBe("stretch");
    });

    test("fixed problemIds queue (review) bypasses session.shownIds and still dedupes canonicals within the pass", async () => {
        const session = createSession();
        session.shownIds.add(10); // previously attempted in ordinary practice — MUST still be retryable!
        const requestedIds: number[] = [];

        const source = makeSource({
            getProblem: async (id): Promise<TrainerProblem | null> => {
                requestedIds.push(id);
                if (id === 30) return null; // deleted problem skipped cleanly
                return {
                    problem: makeProblem(id, { canonicalId: id === 40 ? 10 : null }), // 40 is alias of 10
                    progress: null,
                    rating: null,
                };
            },
        });

        const queue = createPracticeQueue({
            session,
            source,
            series: () => SERIES,
            targetBufferSize: 4,
        });

        const review = buildReviewSettings([10, 20, 30, 40, 50]);
        queue.configure(review, null);

        await queue.warm();
        expect(requestedIds).toEqual([10, 20, 30, 40, 50]);
        expect(queue.bufferedCount()).toBe(3);

        const first = await queue.take();
        expect(first.problem?.id).toBe(10);
        expect(first.source).toBe("review");

        const second = await queue.take();
        expect(second.problem?.id).toBe(20);

        const third = await queue.take();
        expect(third.problem?.id).toBe(50);

        const end = await queue.take();
        expect(end.problem).toBeNull();
    });

    test("legacy aime_10_plus draws only official AIME bands and falls back when a band is exhausted", async () => {
        const session = createSession();
        const drawnBands: string[] = [];
        let nextId = 1;

        const randomValues = [0.95, 0.5, 0.0, 0.5, 0.95, 0.5];
        let randIdx = 0;

        const source = makeSource({
            drawBatch: async (settings, shadow, batchSize) => {
                expect(batchSize).toBe(CANDIDATE_POOL_SIZE);
                const aimeNums = settings.seriesScopes?.["2"]?.problemNumbers;
                expect(aimeNums).toBeDefined();
                const band = `${aimeNums![0]}-${aimeNums![1]}`;
                drawnBands.push(band);
                // Simulate stretch (11-13) being empty
                if (band === "11-13") return [];
                const id = nextId++;
                if (shadow.shownIds.has(id)) return [];
                return [{ problem: makeProblem(id), progress: null, source: "practice" }];
            },
        });

        const queue = createPracticeQueue({
            session,
            source,
            series: () => SERIES,
            targetBufferSize: 3,
            year: 2026,
            random: () => randomValues[randIdx++ % randomValues.length]!,
        });

        const aime10 = buildPresetSettings("aime_10_plus", SERIES, { year: 2026 })!;
        queue.configure(aime10, "aime_10_plus");
        await queue.warm();

        expect(queue.bufferedCount()).toBe(3);
        const first = await queue.take();
        const second = await queue.take();
        const third = await queue.take();

        expect(first.slot).toBe("core");
        expect(second.slot).toBe("warm_up");
        // Third picked stretch (0.95), which was empty, so it fell back to core
        expect(third.slot).toBe("core");
        expect(drawnBands).toContain("1-5");
        expect(drawnBands).toContain("6-10");
        expect(drawnBands).toContain("11-13");
    });

    test("warm swallows background errors while foreground take retries and surfaces them", async () => {
        const session = createSession();
        let shouldFail = true;

        const source = makeSource({
            queryProblems: async () => {
                if (shouldFail) throw new Error("Network offline");
                return { problem: makeProblem(77), progress: null, source: "practice" };
            },
        });

        const queue = createPracticeQueue({
            session,
            source,
            series: () => SERIES,
            targetBufferSize: 2,
        });

        queue.configure({ ...defaultPracticeSettings(), adaptive: true }, null);

        await expect(queue.warm()).resolves.toBeUndefined();
        expect(queue.bufferedCount()).toBe(0);

        await expect(queue.take()).rejects.toThrow("Network offline");

        shouldFail = false;
        const ok = await queue.take();
        expect(ok.problem?.id).toBe(77);
    });

    test("configure safely unwraps Proxy-wrapped settings (Svelte 5 $state regression)", async () => {
        const session = createSession();
        const source = makeSource({
            drawBatch: async () => [{ problem: makeProblem(88), progress: null, source: "practice" }],
        });
        const queue = createPracticeQueue({
            session,
            source,
            series: () => SERIES,
            targetBufferSize: 1,
        });

        const proxied = new Proxy(
            {
                ...defaultPracticeSettings(),
                adaptive: false,
                seriesIds: new Proxy(["2"], {}),
                seriesScopes: new Proxy(
                    { "2": new Proxy({ divisions: [], formats: [], problemNumbers: [6, 10] as [number, number] }, {}) },
                    {},
                ),
            },
            {},
        );

        expect(() => queue.configure(proxied, null)).not.toThrow();
        const drawn = await queue.take();
        expect(drawn.problem?.id).toBe(88);
    });
});
