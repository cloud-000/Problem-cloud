import { describe, expect, test } from "bun:test";
import type { ProblemRow } from "#lib/library.js";
import { createSession, defaultPracticeSettings, type PracticeResult } from "#lib/trainer.js";
import type { TrainerDataSource, TrainerProblem } from "#lib/trainer-data-source.js";
import { buildReviewSettings, buildPresetSettings, type SeriesOption } from "#lib/practice/presets.js";
import { createPracticeQueue } from "#lib/practice/queue.js";

const SERIES: SeriesOption[] = [
    { value: "1", label: "AMC 10" },
    { value: "2", label: "AIME" },
];

function makeProblem(id: number, canonicalId: number | null = null, label = "AIME"): ProblemRow {
    return {
        id,
        canonical_id: canonicalId,
        n: 0,
        statement: `Problem ${id}`,
        choices: ["100"],
        answer_index: 0,
        answer_status: "known",
        tests: { id: 1, name: `2020 ${label}`, series_id: label === "AIME" ? 2 : 1, series: { name: label } },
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

describe("practice prefetch queue", () => {
    test("uses drawBatch for non-adaptive tracks, does not mutate shownIds, and skips shown items on take", async () => {
        const session = createSession();
        let drawCalls = 0;
        const p1 = makeProblem(1);
        const p2 = makeProblem(2);
        const p3 = makeProblem(3);
        const p4 = makeProblem(4);

        const source = makeSource({
            drawBatch: async (_settings, shadow, batchSize) => {
                drawCalls += 1;
                expect(batchSize).toBe(3);
                const pool = [p1, p2, p3, p4].filter((p) => !shadow.shownIds.has(p.id));
                return pool.slice(0, batchSize ?? 3).map((problem): PracticeResult => ({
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

        // Simulate problem 1 and 2 becoming shown externally before take()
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
                    problem: makeProblem(id, id === 40 ? 10 : null), // 40 is alias of 10 (already in this pass)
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

    test("aime_10_plus draws only official AIME bands and falls back when a band is exhausted", async () => {
        const session = createSession();
        const drawnBands: string[] = [];
        let nextId = 1;

        const randomValues = [0.95, 0.0, 0.95];
        let randIdx = 0;

        const source = makeSource({
            drawBatch: async (settings, shadow, batchSize) => {
                expect(batchSize).toBe(1);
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
            random: () => randomValues[randIdx++ % randomValues.length],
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
        expect(drawnBands).not.toContain("other_contests");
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
