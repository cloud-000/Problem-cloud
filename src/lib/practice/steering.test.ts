import { describe, expect, test } from "bun:test";
import type { ProblemRow } from "#lib/library.js";
import { RATING_RANGE, defaultPracticeSettings } from "#lib/trainer.js";
import { RESERVE_MOCK_YEARS, buildReviewSettings, type SeriesOption } from "#lib/practice/presets.js";
import { STEERING_DIRECTIONS, buildSteeredSettings, canSteerDirection, isAimeProblem } from "#lib/practice/steering.js";

const SERIES: SeriesOption[] = [
    { value: "1", label: "AMC 10" },
    { value: "2", label: "AIME" },
    { value: "3", label: "AMC 12" },
];

function makeProblem(overrides: {
    n: number;
    seriesId?: number | null;
    testName?: string;
    rating?: number | null;
}): Pick<ProblemRow, "tests" | "n" | "rating"> {
    return {
        n: overrides.n,
        tests:
            overrides.testName !== undefined || overrides.seriesId !== undefined
                ? {
                      name: overrides.testName ?? "2022 AMC 10A",
                      series_id: overrides.seriesId ?? null,
                      series: null,
                      aops_category_id: null,
                      division: null,
                      format: null,
                  }
                : null,
        rating: overrides.rating != null ? { rating: overrides.rating, rd: 60, attempts: 10 } : null,
    };
}

describe("practice difficulty steering", () => {
    test("defines steering directions and identifies AIME problems", () => {
        expect(STEERING_DIRECTIONS.map((d) => d.id)).toEqual(["easier", "similar", "harder"]);

        expect(isAimeProblem(makeProblem({ n: 4, seriesId: 2, testName: "Contest" }), SERIES)).toBe(true);
        expect(isAimeProblem(makeProblem({ n: 4, seriesId: 99, testName: "2019 aime II" }), SERIES)).toBe(true);
        expect(isAimeProblem(makeProblem({ n: 4, seriesId: 1, testName: "2022 AMC 10A" }), SERIES)).toBe(false);
        expect(isAimeProblem(makeProblem({ n: 4, seriesId: 1, testName: "AIMED Cup" }), SERIES)).toBe(false);
    });

    test("canSteerDirection enforces calibrated rating bounds first, with AIME number fallback when unrated", () => {
        // Rated AIME #1 can still steer easier if its calibrated rating is well above the rating floor!
        const ratedAime1 = makeProblem({ n: 0, seriesId: 2, testName: "2020 AIME I", rating: 1300 });
        expect(canSteerDirection({ problem: ratedAime1, direction: "easier", series: SERIES })).toBe(true);
        expect(canSteerDirection({ problem: ratedAime1, direction: "similar", series: SERIES })).toBe(true);
        expect(canSteerDirection({ problem: ratedAime1, direction: "harder", series: SERIES })).toBe(true);

        // Unrated AIME falls back to problem number bounds
        const aime1 = makeProblem({ n: 0, seriesId: 2, testName: "2020 AIME I", rating: null });
        expect(canSteerDirection({ problem: aime1, direction: "easier", series: SERIES })).toBe(false);
        expect(canSteerDirection({ problem: aime1, direction: "similar", series: SERIES })).toBe(true);
        expect(canSteerDirection({ problem: aime1, direction: "harder", series: SERIES })).toBe(true);

        const aime8 = makeProblem({ n: 7, seriesId: 2, testName: "2020 AIME I", rating: null });
        expect(canSteerDirection({ problem: aime8, direction: "easier", series: SERIES })).toBe(true);
        expect(canSteerDirection({ problem: aime8, direction: "similar", series: SERIES })).toBe(true);
        expect(canSteerDirection({ problem: aime8, direction: "harder", series: SERIES })).toBe(true);

        const aime15 = makeProblem({ n: 14, seriesId: 2, testName: "2020 AIME I", rating: null });
        expect(canSteerDirection({ problem: aime15, direction: "easier", series: SERIES })).toBe(true);
        expect(canSteerDirection({ problem: aime15, direction: "similar", series: SERIES })).toBe(true);
        expect(canSteerDirection({ problem: aime15, direction: "harder", series: SERIES })).toBe(false);

        const unrated = makeProblem({ n: 5, seriesId: 1, testName: "2020 AMC 10A", rating: null });
        expect(canSteerDirection({ problem: unrated, direction: "similar", series: SERIES })).toBe(false);
        expect(
            canSteerDirection({
                problem: unrated,
                direction: "similar",
                series: SERIES,
                problemRating: 1400,
            }),
        ).toBe(true);

        const floorRated = makeProblem({
            n: 0,
            seriesId: 1,
            testName: "2020 AMC 10A",
            rating: RATING_RANGE[0] + 50,
        });
        expect(canSteerDirection({ problem: floorRated, direction: "easier", series: SERIES })).toBe(false);
        expect(canSteerDirection({ problem: floorRated, direction: "similar", series: SERIES })).toBe(true);
        expect(canSteerDirection({ problem: floorRated, direction: "harder", series: SERIES })).toBe(true);

        const ceilRated = makeProblem({
            n: 24,
            seriesId: 3,
            testName: "2020 AMC 12A",
            rating: RATING_RANGE[1] - 50,
        });
        expect(canSteerDirection({ problem: ceilRated, direction: "easier", series: SERIES })).toBe(true);
        expect(canSteerDirection({ problem: ceilRated, direction: "similar", series: SERIES })).toBe(true);
        expect(canSteerDirection({ problem: ceilRated, direction: "harder", series: SERIES })).toBe(false);
    });

    test("buildSteeredSettings steers every rated contest (including AIME) uniformly via calibrated rating bands", () => {
        const base = {
            ...defaultPracticeSettings(),
            problemIds: [123],
            adaptive: true,
        };

        // Rated AIME problem uses calibrated rating bands instead of problem-number heuristic
        const ratedAime = makeProblem({ n: 7, seriesId: 2, testName: "2021 AIME I", rating: 1700 });
        expect(
            buildSteeredSettings({
                problem: ratedAime,
                direction: "easier",
                baseSettings: base,
                series: SERIES,
            })?.difficulty,
        ).toEqual([1480, 1640]);
        expect(
            buildSteeredSettings({
                problem: ratedAime,
                direction: "similar",
                baseSettings: base,
                series: SERIES,
            })?.difficulty,
        ).toEqual([1620, 1780]);
        expect(
            buildSteeredSettings({
                problem: ratedAime,
                direction: "harder",
                baseSettings: base,
                series: SERIES,
            })?.difficulty,
        ).toEqual([1760, 1920]);

        // Rated AMC problem uses the exact same calibrated rating bands
        const amc = makeProblem({ n: 10, seriesId: 1, testName: "2022 AMC 10A", rating: 1400 });
        const easier = buildSteeredSettings({
            problem: amc,
            direction: "easier",
            baseSettings: base,
            series: SERIES,
        })!;
        expect(easier.problemIds).toBeUndefined();
        expect(easier.adaptive).toBe(false);
        expect(easier.difficulty).toEqual([1180, 1340]);

        const similar = buildSteeredSettings({
            problem: amc,
            direction: "similar",
            baseSettings: base,
            series: SERIES,
        })!;
        expect(similar.difficulty).toEqual([1320, 1480]);

        const harder = buildSteeredSettings({
            problem: amc,
            direction: "harder",
            baseSettings: base,
            series: SERIES,
        })!;
        expect(harder.difficulty).toEqual([1460, 1620]);

        // Clamped extremes guarantee band[0] <= band[1]
        const lowSimilar = buildSteeredSettings({
            problem: makeProblem({ n: 0, seriesId: 1, testName: "2022 AMC 10A", rating: 350 }),
            direction: "similar",
            baseSettings: base,
            series: SERIES,
        })!;
        expect(lowSimilar.difficulty[0]).toBeLessThanOrEqual(lowSimilar.difficulty[1]);
        expect(lowSimilar.difficulty).toEqual([500, 500]);
    });

    test("buildSteeredSettings falls back to AIME number windows only when an AIME problem has no rating", () => {
        const base = {
            ...buildReviewSettings([55, 66], { focusMode: true, triesPerProblem: 5 }),
        };
        const unratedAime9 = makeProblem({ n: 8, seriesId: 2, testName: "2021 AIME I", rating: null });

        const easier = buildSteeredSettings({
            problem: unratedAime9,
            direction: "easier",
            baseSettings: base,
            series: SERIES,
            year: 2026,
        })!;
        expect(easier.problemIds).toBeUndefined();
        expect(easier.adaptive).toBe(false);
        expect(easier.timesSeen).toEqual([0, 0]);
        expect(easier.solutionAvailability).toBe("any");
        expect(easier.answerAvailability).toBe("with");
        expect(easier.focusMode).toBe(true);
        expect(easier.triesPerProblem).toBe(5);
        expect(easier.seriesIds).toEqual(["2"]);
        expect(easier.seriesScopes).toEqual({
            "2": {
                divisions: [],
                formats: [],
                problemNumbers: [6, 8],
                yearRange: [1983, 2026 - RESERVE_MOCK_YEARS],
            },
        });

        // Preserves existing AIME yearRange, divisions, formats, and custom timesSeen
        const withCustomScope = {
            ...defaultPracticeSettings(),
            timesSeen: [0, 2] as [number, number],
            seriesIds: ["2"],
            seriesScopes: {
                "2": {
                    divisions: ["Invitational"],
                    formats: ["Standard"],
                    problemNumbers: [1, 15] as [number, number],
                    yearRange: [2005, 2018] as [number, number],
                },
            },
        };
        const harder = buildSteeredSettings({
            problem: unratedAime9,
            direction: "harder",
            baseSettings: withCustomScope,
            series: SERIES,
            year: 2026,
        })!;
        expect(harder.timesSeen).toEqual([0, 2]);
        expect(harder.seriesScopes?.["2"]).toEqual({
            divisions: ["Invitational"],
            formats: ["Standard"],
            problemNumbers: [10, 12],
            yearRange: [2005, 2018],
        });

        const similar = buildSteeredSettings({
            problem: unratedAime9,
            direction: "similar",
            baseSettings: withCustomScope,
            series: SERIES,
            year: 2026,
        })!;
        expect(similar.seriesScopes?.["2"]?.problemNumbers).toEqual([8, 10]);

        // Unrated AIME #1 / #15 boundary clamps
        const aime1 = makeProblem({ n: 0, seriesId: 2, testName: "2021 AIME I", rating: null });
        expect(
            buildSteeredSettings({
                problem: aime1,
                direction: "easier",
                baseSettings: defaultPracticeSettings(),
                series: SERIES,
            }),
        ).toBeNull();
        expect(
            buildSteeredSettings({
                problem: aime1,
                direction: "similar",
                baseSettings: defaultPracticeSettings(),
                series: SERIES,
            })?.seriesScopes?.["2"]?.problemNumbers,
        ).toEqual([1, 2]);
        expect(
            buildSteeredSettings({
                problem: aime1,
                direction: "harder",
                baseSettings: defaultPracticeSettings(),
                series: SERIES,
            })?.seriesScopes?.["2"]?.problemNumbers,
        ).toEqual([2, 4]);

        const aime15 = makeProblem({ n: 14, seriesId: 2, testName: "2021 AIME I", rating: null });
        expect(
            buildSteeredSettings({
                problem: aime15,
                direction: "harder",
                baseSettings: defaultPracticeSettings(),
                series: SERIES,
            }),
        ).toBeNull();
        expect(
            buildSteeredSettings({
                problem: aime15,
                direction: "similar",
                baseSettings: defaultPracticeSettings(),
                series: SERIES,
            })?.seriesScopes?.["2"]?.problemNumbers,
        ).toEqual([14, 15]);

        // Unrated AIME problem when AIME series is not in `series` returns null safely
        const aimeWithoutSeries = makeProblem({ n: 5, seriesId: 2, testName: "2020 AIME I", rating: null });
        expect(
            buildSteeredSettings({
                problem: aimeWithoutSeries,
                direction: "similar",
                baseSettings: defaultPracticeSettings(),
                series: [{ value: "1", label: "AMC 10" }],
            }),
        ).toBeNull();
    });
});
