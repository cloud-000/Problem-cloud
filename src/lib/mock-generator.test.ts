import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { ProblemRow } from "#lib/library.js";
import { difficultyToElo } from "#lib/difficulty-scale.js";
import {
    CORE_TOPICS,
    MOCK_GENERATOR_TEMPLATES,
    buildCurvedSlots,
    generateCurvedMock,
    getMockGeneratorTemplate,
    groupSlotsIntoBands,
    selectCurvedProblemSet,
    type CoreTopic,
} from "#lib/mock-generator.js";

function makeProblem(
    id: number,
    options: {
        canonicalId?: number | null;
        rating?: number | null;
        topic?: string | null;
        quality?: number | null;
        testName?: string;
        seriesName?: string;
    } = {},
): ProblemRow {
    const seriesName = options.seriesName ?? "HMMT";
    return {
        id,
        canonical_id: options.canonicalId ?? null,
        n: 0,
        statement: `Problem ${id}`,
        choices: ["42"],
        answer_index: 0,
        answer_status: "known",
        topic: options.topic ?? "A",
        quality: options.quality ?? 4,
        rating: options.rating != null ? { rating: options.rating, rd: 60, attempts: 15 } : null,
        tests: {
            id: 1,
            name: options.testName ?? `2019 ${seriesName}`,
            series_id: 10,
            series: { name: seriesName },
            aops_category_id: null,
            division: null,
            format: null,
        },
    } as unknown as ProblemRow;
}

describe("curved mock generator templates & slot bands", () => {
    test("defines the 4 standard curved templates with monotonic curves and balanced quotas", () => {
        expect(MOCK_GENERATOR_TEMPLATES.map((t) => t.id)).toEqual([
            "mock_aime",
            "mock_amc12",
            "mock_amc10",
            "ladder_5",
        ]);

        const aime = getMockGeneratorTemplate("mock_aime");
        expect(aime.problemCount).toBe(15);
        expect(aime.timeLimitMinutes).toBe(180);
        expect(aime.curve).toEqual([4.0, 4.3, 4.6, 4.9, 5.2, 5.5, 5.8, 6.1, 6.4, 6.8, 7.1, 7.4, 7.8, 8.1, 8.5]);

        const amc12 = getMockGeneratorTemplate("mock_amc12");
        expect(amc12.problemCount).toBe(25);
        expect(amc12.timeLimitMinutes).toBe(75);
        expect(amc12.curve[0]).toBe(1.8);
        expect(amc12.curve[24]).toBe(5.8);
        // Convexity: second half rises faster than first half
        expect(amc12.curve[24]! - amc12.curve[12]!).toBeGreaterThan(amc12.curve[12]! - amc12.curve[0]!);

        const amc10 = getMockGeneratorTemplate("mock_amc10");
        expect(amc10.problemCount).toBe(25);
        expect(amc10.timeLimitMinutes).toBe(75);
        expect(amc10.curve[0]).toBe(1.5);
        expect(amc10.curve[24]).toBe(5.3);
        expect(amc10.curve[24]! - amc10.curve[12]!).toBeGreaterThan(amc10.curve[12]! - amc10.curve[0]!);

        // Relative 5-problem ladder scales to player rating or defaults to d = 4.5 (1400 Elo)
        const ladder = getMockGeneratorTemplate("ladder_5");
        expect(ladder.problemCount).toBe(5);
        expect(ladder.timeLimitMinutes).toBe(45);
        const ratedSlots = buildCurvedSlots(ladder, difficultyToElo(6.0));
        expect(ratedSlots.map((s) => s.targetDifficulty)).toEqual([5.2, 5.7, 6.1, 6.5, 7.0]);

        const unratedSlots = buildCurvedSlots(ladder, null);
        expect(unratedSlots.map((s) => s.targetDifficulty)).toEqual([3.7, 4.2, 4.6, 5.0, 5.5]);
    });

    test("groupSlotsIntoBands collapses 5/15/25 slots into 3–5 contiguous rating bands", () => {
        const ladderBands = groupSlotsIntoBands(buildCurvedSlots(getMockGeneratorTemplate("ladder_5"), 1500));
        expect(ladderBands.length).toBe(3);
        expect(ladderBands.flatMap((b) => b.slotIndices)).toEqual([0, 1, 2, 3, 4]);

        const aimeBands = groupSlotsIntoBands(buildCurvedSlots(getMockGeneratorTemplate("mock_aime")));
        expect(aimeBands.length).toBe(4);
        expect(aimeBands.flatMap((b) => b.slotIndices)).toHaveLength(15);

        const amcBands = groupSlotsIntoBands(buildCurvedSlots(getMockGeneratorTemplate("mock_amc12")));
        expect(amcBands.length).toBe(5);
        expect(amcBands.flatMap((b) => b.slotIndices)).toHaveLength(25);
    });
});

describe("selectCurvedProblemSet", () => {
    test("assigns distinct canonicals, balances A/C/G/N quotas, and sorts monotonically by rating", () => {
        const aime = getMockGeneratorTemplate("mock_aime");
        const slots = buildCurvedSlots(aime);

        // Provide 8 candidates per slot (2 per topic) with distinct ratings
        let id = 1;
        const candidatesBySlot = slots.map((slot) =>
            CORE_TOPICS.flatMap((topic, tIdx) => [
                makeProblem(id++, { topic, rating: slot.targetElo + (tIdx - 1) * 15, quality: 4 }),
                makeProblem(id++, { topic, rating: slot.targetElo - (tIdx - 1) * 10, quality: 5 }),
            ]),
        );

        const res = selectCurvedProblemSet(slots, candidatesBySlot, {
            topicQuotas: aime.topicQuotas,
            excludeReservedMockYears: true,
            currentYear: 2026,
            random: () => 0.5,
        });

        expect(res.shortfall).toBe(0);
        expect(res.problems).toHaveLength(15);

        // Distinct canonicals
        const canonicals = new Set(res.problems.map((p) => p.canonical_id ?? p.id));
        expect(canonicals.size).toBe(15);

        // Balanced A/C/G/N (3–4 each)
        const counts: Record<CoreTopic, number> = { A: 0, C: 0, G: 0, N: 0 };
        for (const p of res.problems) {
            counts[p.topic as CoreTopic] += 1;
        }
        expect(counts.A).toBeGreaterThanOrEqual(3);
        expect(counts.C).toBeGreaterThanOrEqual(3);
        expect(counts.G).toBeGreaterThanOrEqual(3);
        expect(counts.N).toBeGreaterThanOrEqual(3);

        // Strictly non-decreasing difficulty ratings across the mock
        for (let i = 1; i < res.problems.length; i++) {
            expect(res.problems[i]!.rating!.rating).toBeGreaterThanOrEqual(res.problems[i - 1]!.rating!.rating);
        }
    });

    test("avoids reserved recent official AMC/AIME mock years and low-quality problems when alternatives exist", () => {
        const ladder = getMockGeneratorTemplate("ladder_5");
        const slots = buildCurvedSlots(ladder, 1500);

        let id = 1;
        const candidatesBySlot = slots.map((slot, idx) => {
            const topic = CORE_TOPICS[idx % CORE_TOPICS.length]!;
            return [
                makeProblem(id++, {
                    topic,
                    rating: slot.targetElo,
                    quality: 5,
                    testName: "2025 AIME I",
                    seriesName: "AIME",
                }),
                makeProblem(id++, {
                    topic,
                    rating: slot.targetElo + 5,
                    quality: 1,
                    testName: "2018 HMMT",
                    seriesName: "HMMT",
                }),
                makeProblem(id++, {
                    topic,
                    rating: slot.targetElo + 10,
                    quality: 4,
                    testName: "2019 HMMT",
                    seriesName: "HMMT",
                }),
            ];
        });

        const res = selectCurvedProblemSet(slots, candidatesBySlot, {
            topicQuotas: ladder.topicQuotas,
            preferDistinctTopics: true,
            excludeReservedMockYears: true,
            currentYear: 2026,
            random: () => 0.5,
        });

        expect(res.problems).toHaveLength(5);
        for (const p of res.problems) {
            expect(p.tests?.name).toBe("2019 HMMT");
        }
        // 5-problem ladder covers all 4 distinct topics
        const topics = new Set(res.problems.map((p) => p.topic));
        expect(topics.size).toBe(4);
    });

    test("dedupes aliases by canonical_id and uses augmenting-path repair on overlapping pools", () => {
        const slots = buildCurvedSlots(getMockGeneratorTemplate("ladder_5"), 1500).slice(0, 3);
        const sharedA = makeProblem(10, { topic: "A", rating: slots[0]!.targetElo, quality: 5 });
        const sharedAAlias = makeProblem(11, { canonicalId: 10, topic: "A", rating: slots[0]!.targetElo, quality: 5 });
        const altForSlot0 = makeProblem(12, { topic: "C", rating: slots[0]!.targetElo + 20, quality: 3 });
        const sharedB = makeProblem(13, { topic: "G", rating: slots[1]!.targetElo, quality: 5 });
        const altForSlot1 = makeProblem(14, { topic: "N", rating: slots[1]!.targetElo + 20, quality: 3 });

        // Slot 0 prefers sharedA (alt: altForSlot0)
        // Slot 1 prefers sharedB (alt: altForSlot1)
        // Slot 2 can ONLY take sharedA (with alias sharedAAlias) or sharedB
        const res = selectCurvedProblemSet(
            slots,
            [
                [sharedA, altForSlot0],
                [sharedB, altForSlot1],
                [sharedAAlias, sharedB],
            ],
            { random: () => 0.5 },
        );

        expect(res.shortfall).toBe(0);
        expect(res.problems).toHaveLength(3);
        const canonicals = new Set(res.problems.map((p) => p.canonical_id ?? p.id));
        expect(canonicals.size).toBe(3);
    });

    test("reports shortfall gracefully when fewer distinct candidates exist than slots", () => {
        const slots = buildCurvedSlots(getMockGeneratorTemplate("ladder_5"), 1500);
        const p1 = makeProblem(1, { rating: 1350, topic: "A" });
        const p2 = makeProblem(2, { rating: 1550, topic: "G" });
        const res = selectCurvedProblemSet(slots, [[p1], [p1, p2], [], [], []], { random: () => 0.5 });

        expect(res.problems).toHaveLength(2);
        expect(res.shortfall).toBe(3);
    });
});

describe("generateCurvedMock", () => {
    test("fetches candidate pools in 3–5 parallel band calls and builds a complete curved mock", async () => {
        const aime = getMockGeneratorTemplate("mock_aime");
        const calls: Array<{ range: [number, number]; count: number; computational: boolean | null }> = [];
        let id = 100;

        const fakeSupabase = {} as SupabaseClient<Database>;
        const result = await generateCurvedMock(fakeSupabase, aime, {
            currentYear: 2026,
            random: () => 0.5,
            drawBand: async (settings, count) => {
                expect(settings.adaptive).toBe(false);
                expect(settings.answerAvailability).toBe("with");
                expect(settings.solutionAvailability).toBe("with");
                expect(settings.timesReviewed).toEqual([0, 0]);
                calls.push({
                    range: [...settings.difficulty] as [number, number],
                    count,
                    computational: settings.computational,
                });
                const [lo, hi] = settings.difficulty;
                const rows: ProblemRow[] = [];
                for (let i = 0; i < 12; i++) {
                    const rating = Math.round(lo + ((hi - lo) * i) / 11);
                    rows.push(
                        makeProblem(id++, {
                            topic: CORE_TOPICS[i % 4]!,
                            rating,
                            quality: 4,
                            testName: "2019 HMMT",
                            seriesName: "HMMT",
                        }),
                    );
                }
                return rows;
            },
        });

        expect(calls.length).toBe(4);
        expect(calls.every((c) => c.computational === true)).toBe(true);
        expect(result.shortfall).toBe(0);
        expect(result.problems).toHaveLength(15);
        for (let i = 1; i < result.problems.length; i++) {
            expect(result.problems[i]!.rating!.rating).toBeGreaterThanOrEqual(result.problems[i - 1]!.rating!.rating);
        }
    });

    test("performs a single widened top-up fetch when the strict unseen pool is sparse", async () => {
        const ladder = getMockGeneratorTemplate("ladder_5");
        let callIndex = 0;
        let id = 500;
        const fakeSupabase = {} as SupabaseClient<Database>;

        const result = await generateCurvedMock(fakeSupabase, ladder, {
            playerRating: 1500,
            random: () => 0.5,
            drawBand: async (settings) => {
                callIndex += 1;
                if (callIndex <= 3) {
                    // Initial 3 parallel bands only yield 1 problem each (3 < 5)
                    return [makeProblem(id++, { rating: settings.difficulty[0] + 50, topic: CORE_TOPICS[callIndex % 4]! })];
                }
                // Top-up fallback relaxes timesReviewed to null
                expect(settings.timesReviewed).toBeNull();
                return [
                    makeProblem(id++, { rating: 1450, topic: "A" }),
                    makeProblem(id++, { rating: 1600, topic: "N" }),
                ];
            },
        });

        expect(callIndex).toBe(4);
        expect(result.shortfall).toBe(0);
        expect(result.problems).toHaveLength(5);
    });

    test("respects excludeReservedMockYears override when disabled", async () => {
        const ladder = getMockGeneratorTemplate("ladder_5");
        const fakeSupabase = {} as SupabaseClient<Database>;
        let id = 900;

        const result = await generateCurvedMock(fakeSupabase, ladder, {
            playerRating: 1500,
            currentYear: 2026,
            excludeReservedMockYears: false,
            random: () => 0.5,
            drawBand: async (settings) => {
                const target = Math.round((settings.difficulty[0] + settings.difficulty[1]) / 2);
                return [
                    makeProblem(id++, {
                        topic: "A",
                        rating: target,
                        quality: 5,
                        seriesName: "AMC 12",
                        testName: "2025 AMC 12A",
                    }),
                    makeProblem(id++, {
                        topic: "C",
                        rating: target + 90,
                        quality: 2,
                        seriesName: "AMC 12",
                        testName: "2015 AMC 12A",
                    }),
                ];
            },
        });

        expect(result.problems.some((p) => p.tests?.name.includes("2025"))).toBe(true);
    });
});
