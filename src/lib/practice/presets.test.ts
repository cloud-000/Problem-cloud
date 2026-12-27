import { describe, expect, test } from "bun:test";
import { defaultPracticeSettings } from "#lib/trainer.js";
import {
    DEFAULT_PRACTICE_CENTER_ELO,
    PRACTICE_PRESETS,
    RESERVE_MOCK_YEARS,
    aime10PlusFallbackOrder,
    buildAime10PlusSlotSettings,
    buildPresetSettings,
    buildReviewSettings,
    chooseAime10PlusSlot,
    chooseCoreMixSlot,
    coreMixFallbackOrder,
    exploreSeriesIds,
    getPresetInfo,
    identifyPreset,
    initialPracticeSettings,
    isBuiltInPresetId,
    isDefaultUnconfiguredSettings,
    resolveCoreMixSlotBand,
    resolvePresetRatingBand,
    selectionKey,
    type Aime10PlusSlot,
    type CoreMixSlot,
    type SeriesOption,
} from "#lib/practice/presets.js";

const SERIES: SeriesOption[] = [
    { value: "1", label: "AMC 10" },
    { value: "2", label: "AIME" },
    { value: "3", label: "AMC 12" },
];

const RICH_SERIES: SeriesOption[] = [
    { value: "1", label: "AMC 8" },
    { value: "2", label: "AMC 10" },
    { value: "3", label: "AMC 12" },
    { value: "4", label: "AIME" },
    { value: "5", label: "MATHCOUNTS" },
    { value: "6", label: "USAMO" },
    { value: "7", label: "MPFG Olympiad" },
    { value: "8", label: "HMMT" },
    { value: "9", label: "HMMT November" },
    { value: "10", label: "PUMaC" },
    { value: "11", label: "SMT" },
    { value: "12", label: "BMT" },
    { value: "13", label: "CMIMC" },
    { value: "14", label: "CHMMC" },
    { value: "15", label: "OMO" },
    { value: "16", label: "NIMO" },
    { value: "17", label: "Purple Comet" },
    { value: "18", label: "Mandelbrot" },
    { value: "19", label: "MPFG" },
    { value: "20", label: "FARML" },
];

describe("practice presets", () => {
    test("surfaces the 4 level-relative built-in presets while keeping legacy aime_10_plus supported", () => {
        expect(PRACTICE_PRESETS.map((p) => p.id)).toEqual(["core_mix", "warm_up", "stretch", "other_contests"]);
        expect(RESERVE_MOCK_YEARS).toBe(4);
        expect(isBuiltInPresetId("core_mix")).toBe(true);
        expect(isBuiltInPresetId("aime_10_plus")).toBe(true);
        expect(isBuiltInPresetId("warm_up")).toBe(true);
        expect(isBuiltInPresetId("stretch")).toBe(true);
        expect(isBuiltInPresetId("other_contests")).toBe(true);
        expect(isBuiltInPresetId("custom")).toBe(false);
        expect(isBuiltInPresetId(null)).toBe(false);

        expect(getPresetInfo("core_mix").label).toBe("For You");
        expect(getPresetInfo("aime_10_plus").label).toBe("AIME 10+");
    });

    test("core_mix, warm_up, and stretch are adaptive, computational, and level-relative", () => {
        const core = buildPresetSettings("core_mix", SERIES)!;
        expect(core.adaptive).toBe(true);
        expect(core.adaptiveRange).toBe(200);
        expect(core.computational).toBe(true);
        expect(core.timesSeen).toEqual([0, 0]);
        expect(core.solutionAvailability).toBe("with");
        expect(core.answerAvailability).toBe("with");
        expect(core.seriesIds).toEqual([]);

        const warm = buildPresetSettings("warm_up", SERIES)!;
        expect(warm.adaptive).toBe(true);
        expect(warm.adaptiveRange).toBe(100);
        expect(warm.difficulty).toEqual([900, 1250]);
        expect(warm.computational).toBe(true);
        expect(warm.timesSeen).toEqual([0, 0]);
        expect(warm.solutionAvailability).toBe("with");

        const stretch = buildPresetSettings("stretch", SERIES)!;
        expect(stretch.adaptive).toBe(true);
        expect(stretch.adaptiveRange).toBe(100);
        expect(stretch.difficulty).toEqual([1650, 2000]);
        expect(stretch.computational).toBe(true);
        expect(stretch.timesSeen).toEqual([0, 0]);
        expect(stretch.solutionAvailability).toBe("with");

        // All three work even if series list is empty
        expect(buildPresetSettings("core_mix", [])).not.toBeNull();
        expect(buildPresetSettings("warm_up", [])).not.toBeNull();
        expect(buildPresetSettings("stretch", [])).not.toBeNull();
    });

    test("resolveCoreMixSlotBand and resolvePresetRatingBand compute level-relative Elo bands", () => {
        // Rated center = 1600
        expect(resolveCoreMixSlotBand("fluency", 1600)).toEqual([1380, 1540]);
        expect(resolveCoreMixSlotBand("core", 1600)).toEqual([1530, 1690]);
        expect(resolveCoreMixSlotBand("stretch", 1600)).toEqual([1680, 1840]);

        // Unrated falls back to DEFAULT_PRACTICE_CENTER_ELO (1400)
        expect(DEFAULT_PRACTICE_CENTER_ELO).toBe(1400);
        expect(resolveCoreMixSlotBand("fluency", null)).toEqual([1180, 1340]);
        expect(resolveCoreMixSlotBand("core", null)).toEqual([1330, 1490]);
        expect(resolveCoreMixSlotBand("stretch", null)).toEqual([1480, 1640]);

        // Warm up & Stretch around rated user vs unrated fallback bands
        expect(resolvePresetRatingBand("warm_up", 1600)).toEqual([1320, 1520]);
        expect(resolvePresetRatingBand("stretch", 1600)).toEqual([1690, 1890]);
        expect(resolvePresetRatingBand("warm_up", null)).toEqual([900, 1250]);
        expect(resolvePresetRatingBand("stretch", null)).toEqual([1650, 2000]);

        // Clamps cleanly at Rating Range boundaries without collapsing band width
        expect(resolvePresetRatingBand("warm_up", 550)).toEqual([500, 700]);
        expect(resolvePresetRatingBand("stretch", 2450)).toEqual([2300, 2500]);
    });

    test("exploreSeriesIds picks non-MAA invitational contests and falls back cleanly on minimal catalogs", () => {
        const ids = exploreSeriesIds(RICH_SERIES);
        expect(ids).toEqual(["8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18", "19", "20"]);
        expect(ids).not.toContain("1"); // AMC 8
        expect(ids).not.toContain("2"); // AMC 10
        expect(ids).not.toContain("3"); // AMC 12
        expect(ids).not.toContain("4"); // AIME
        expect(ids).not.toContain("5"); // MATHCOUNTS
        expect(ids).not.toContain("6"); // USAMO
        expect(ids).not.toContain("7"); // MPFG Olympiad

        const explore = buildPresetSettings("other_contests", RICH_SERIES)!;
        expect(explore.adaptive).toBe(true);
        expect(explore.adaptiveRange).toBe(180);
        expect(explore.computational).toBe(true);
        expect(explore.seriesIds).toEqual(ids);

        // Minimal catalog without invitationals falls back to non-AIME series
        expect(exploreSeriesIds(SERIES)).toEqual(["1", "3"]);
        expect(buildPresetSettings("other_contests", [{ value: "2", label: "AIME" }])).toBeNull();
        expect(buildPresetSettings("other_contests", [])).toBeNull();
    });

    test("chooseCoreMixSlot starts gently on draw 0, avoids back-to-back stretch, and matches 25/55/20 weights", () => {
        const allSlots: CoreMixSlot[] = ["fluency", "core", "stretch"];
        for (const r of [0, 0.24, 0.25, 0.87, 0.999999]) {
            expect(
                chooseCoreMixSlot({
                    drawIndex: 0,
                    recentSlots: [],
                    availableSlots: allSlots,
                    random: () => r,
                }),
            ).not.toBe("stretch");
        }

        for (const r of [0, 0.5, 0.999999]) {
            expect(
                chooseCoreMixSlot({
                    drawIndex: 3,
                    recentSlots: ["core", "stretch"],
                    availableSlots: allSlots,
                    random: () => r,
                }),
            ).not.toBe("stretch");
        }

        const counts: Record<CoreMixSlot, number> = { fluency: 0, core: 0, stretch: 0 };
        for (let i = 0; i < 1000; i++) {
            const picked = chooseCoreMixSlot({
                drawIndex: 2,
                recentSlots: ["core"],
                availableSlots: allSlots,
                random: () => (i + 0.5) / 1000,
            })!;
            counts[picked] += 1;
        }
        expect(counts).toEqual({ fluency: 250, core: 550, stretch: 200 });
        expect(coreMixFallbackOrder("stretch")).toEqual(["stretch", "core", "fluency"]);
        expect(coreMixFallbackOrder("fluency")).toEqual(["fluency", "core", "stretch"]);
    });

    test("chooseAime10PlusSlot starts gently on first draw and avoids back-to-back stretch", () => {
        const allSlots: Aime10PlusSlot[] = ["warm_up", "core", "stretch"];
        expect(
            chooseAime10PlusSlot({
                drawIndex: 0,
                recentSlots: [],
                availableSlots: allSlots,
                random: () => 0.85,
            }),
        ).toBe("core");

        for (const r of [0, 0.24, 0.25, 0.87, 0.88, 0.999999]) {
            expect(
                chooseAime10PlusSlot({
                    drawIndex: 0,
                    recentSlots: [],
                    availableSlots: allSlots,
                    random: () => r,
                }),
            ).not.toBe("stretch");
        }

        expect(
            chooseAime10PlusSlot({
                drawIndex: 0,
                recentSlots: [],
                availableSlots: ["stretch"],
                random: () => 0.1,
            }),
        ).toBe("stretch");

        for (const r of [0, 0.5, 0.999999]) {
            expect(
                chooseAime10PlusSlot({
                    drawIndex: 3,
                    recentSlots: ["core", "stretch"],
                    availableSlots: allSlots,
                    random: () => r,
                }),
            ).not.toBe("stretch");
        }

        expect(
            chooseAime10PlusSlot({
                drawIndex: 2,
                recentSlots: ["stretch"],
                availableSlots: ["stretch"],
                random: () => 0,
            }),
        ).toBe("stretch");

        expect(
            chooseAime10PlusSlot({
                drawIndex: 0,
                recentSlots: [],
                availableSlots: [],
            }),
        ).toBeNull();
    });

    test("chooseAime10PlusSlot follows weighted official AIME distribution", () => {
        const counts: Record<Aime10PlusSlot, number> = {
            warm_up: 0,
            core: 0,
            stretch: 0,
        };
        const slots: Aime10PlusSlot[] = ["warm_up", "core", "stretch"];
        for (let i = 0; i < 1000; i++) {
            const picked = chooseAime10PlusSlot({
                drawIndex: 2,
                recentSlots: ["core"],
                availableSlots: slots,
                random: () => (i + 0.5) / 1000,
            })!;
            counts[picked] += 1;
        }
        expect(counts).toEqual({
            warm_up: 250,
            core: 550,
            stretch: 200,
        });
    });

    test("buildAime10PlusSlotSettings configures bands, year reservation, and personal preferences", () => {
        const prefs = {
            focusMode: true,
            triesPerProblem: 3,
            perProblemSeconds: 180,
            targetPaceMode: "custom" as const,
            targetPaceSeconds: 240,
            topic: ["G"],
        };

        const warm = buildAime10PlusSlotSettings("warm_up", SERIES, prefs, 2026)!;
        expect(warm.adaptive).toBe(false);
        expect(warm.timesSeen).toEqual([0, 0]);
        expect(warm.solutionAvailability).toBe("with");
        expect(warm.answerAvailability).toBe("with");
        expect(warm.seriesIds).toEqual(["2"]);
        expect(warm.seriesScopes).toEqual({
            "2": {
                divisions: [],
                formats: [],
                problemNumbers: [1, 5],
                yearRange: [1983, 2022],
            },
        });
        expect(warm.focusMode).toBe(true);
        expect(warm.topic).toEqual([]);

        const core = buildAime10PlusSlotSettings("core", SERIES, undefined, 2026)!;
        expect(core.seriesScopes?.["2"]?.problemNumbers).toEqual([6, 10]);

        const stretch = buildAime10PlusSlotSettings("stretch", SERIES, undefined, 2026)!;
        expect(stretch.seriesScopes?.["2"]?.problemNumbers).toEqual([11, 13]);

        expect(buildAime10PlusSlotSettings("core", [{ value: "1", label: "AMC 10" }])).toBeNull();
    });

    test("aime10PlusFallbackOrder starts with primary and deduplicates", () => {
        expect(aime10PlusFallbackOrder("core")).toEqual(["core", "warm_up", "stretch"]);
        expect(aime10PlusFallbackOrder("stretch")).toEqual(["stretch", "core", "warm_up"]);
        expect(aime10PlusFallbackOrder("warm_up")).toEqual(["warm_up", "core", "stretch"]);
    });

    test("buildPresetSettings and identifyPreset round-trip all built-in and legacy presets without collisions", () => {
        for (const preset of ["core_mix", "warm_up", "stretch", "other_contests", "aime_10_plus"] as const) {
            const built = buildPresetSettings(preset, RICH_SERIES, { year: 2026 })!;
            expect(identifyPreset(built, RICH_SERIES, 2026)).toBe(preset);
        }

        const review = buildReviewSettings([11, 22], { focusMode: true });
        expect(review.problemIds).toEqual([11, 22]);
        expect(review.timesSeen).toBeNull();
        expect(review.solutionAvailability).toBe("any");
        expect(review.answerAvailability).toBe("with");
        expect(review.adaptive).toBe(false);
        expect(review.focusMode).toBe(true);
        expect(identifyPreset(review, SERIES, 2026)).toBeNull();

        const custom = {
            ...buildPresetSettings("warm_up", SERIES, { year: 2026 })!,
            topic: ["N"],
        };
        expect(identifyPreset(custom, SERIES, 2026)).toBeNull();
    });

    test("selectionKey ignores UI/timing preferences and normalizes ordering and ranges", () => {
        const a = {
            ...defaultPracticeSettings(),
            seriesIds: ["2", "1", "2"],
            topic: ["G", "A"],
            focusMode: false,
            triesPerProblem: 2,
            targetPaceMode: "auto" as const,
            format: "practice" as const,
        };
        const b = {
            ...defaultPracticeSettings(),
            seriesIds: ["1", "2"],
            topic: ["A", "G"],
            focusMode: true,
            triesPerProblem: 5,
            perProblemSeconds: 120,
            targetPaceMode: "off" as const,
            targetPaceSeconds: 99,
            format: "test" as const,
            testId: 88,
            timeLimitSeconds: 3600,
        };
        expect(selectionKey(a)).toBe(selectionKey(b));
    });

    test("initialPracticeSettings upgrades unconfigured defaults to core_mix and disables auto pace checkpoints", () => {
        const defaults = defaultPracticeSettings();
        expect(isDefaultUnconfiguredSettings(defaults)).toBe(true);

        const upgraded = initialPracticeSettings(defaults, SERIES, 2026);
        expect(identifyPreset(upgraded, SERIES, 2026)).toBe("core_mix");
        expect(upgraded.targetPaceMode).toBe("off");
        expect(upgraded.adaptive).toBe(true);
        expect(upgraded.computational).toBe(true);

        const customPace = initialPracticeSettings(
            { ...defaults, targetPaceMode: "custom", targetPaceSeconds: 300 },
            SERIES,
            2026,
        );
        expect(customPace.targetPaceMode).toBe("custom");
        expect(customPace.targetPaceSeconds).toBe(300);

        // Works cleanly even when series catalog is empty
        const noSeriesUpgraded = initialPracticeSettings(defaults, [], 2026);
        expect(identifyPreset(noSeriesUpgraded, [], 2026)).toBe("core_mix");
        expect(noSeriesUpgraded.targetPaceMode).toBe("off");

        expect(isDefaultUnconfiguredSettings({})).toBe(true);
        expect(isDefaultUnconfiguredSettings(null)).toBe(true);
        const fromEmpty = initialPracticeSettings({}, SERIES, 2026);
        expect(identifyPreset(fromEmpty, SERIES, 2026)).toBe("core_mix");

        const configured = { ...defaults, topic: ["C"] };
        expect(isDefaultUnconfiguredSettings(configured)).toBe(false);
        expect(initialPracticeSettings(configured, SERIES, 2026)).toBe(configured);
    });
});
