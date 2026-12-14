import { describe, expect, test } from "bun:test";
import { defaultPracticeSettings } from "#lib/trainer.js";
import {
    PRACTICE_TRACKS,
    RESERVE_MOCK_YEARS,
    aime10PlusFallbackOrder,
    buildAime10PlusSlotSettings,
    buildReviewSettings,
    buildTrackSettings,
    chooseAime10PlusSlot,
    identifyTrack,
    initialPracticeSettings,
    isDefaultUnconfiguredSettings,
    selectionKey,
    type Aime10PlusSlot,
    type SeriesOption,
} from "#lib/practice/tracks.js";

const SERIES: SeriesOption[] = [
    { value: "1", label: "AMC 10" },
    { value: "2", label: "AIME" },
    { value: "3", label: "AMC 12" },
];

describe("practice tracks", () => {
    test("defines the 4 recommended practice tracks without Saved or Review", () => {
        expect(PRACTICE_TRACKS.map((t) => t.id)).toEqual([
            "aime_10_plus",
            "warm_up",
            "stretch",
            "other_contests",
        ]);
        expect(RESERVE_MOCK_YEARS).toBe(4);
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

        // If only stretch is available on first draw, stretch stays eligible
        expect(
            chooseAime10PlusSlot({
                drawIndex: 0,
                recentSlots: [],
                availableSlots: ["stretch"],
                random: () => 0.1,
            }),
        ).toBe("stretch");

        // Avoids back-to-back stretch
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

        // Falls back to the single available slot even if it repeats stretch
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
            topic: ["G"], // must NOT leak from preferences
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

    test("buildTrackSettings and identifyTrack round-trip all built-in tracks", () => {
        for (const track of [
            "aime_10_plus",
            "warm_up",
            "stretch",
            "other_contests",
        ] as const) {
            const built = buildTrackSettings(track, SERIES, { year: 2026 })!;
            expect(identifyTrack(built, SERIES, 2026)).toBe(track);
        }

        const review = buildReviewSettings([11, 22], { focusMode: true });
        expect(review.problemIds).toEqual([11, 22]);
        expect(review.timesSeen).toBeNull();
        expect(review.solutionAvailability).toBe("any");
        expect(review.answerAvailability).toBe("with");
        expect(review.adaptive).toBe(false);
        expect(review.focusMode).toBe(true);
        expect(identifyTrack(review, SERIES, 2026)).toBeNull();

        const custom = {
            ...buildTrackSettings("warm_up", SERIES, { year: 2026 })!,
            topic: ["N"],
        };
        expect(identifyTrack(custom, SERIES, 2026)).toBeNull();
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

    test("initialPracticeSettings upgrades unconfigured defaults and disables auto pace checkpoints", () => {
        const defaults = defaultPracticeSettings();
        expect(isDefaultUnconfiguredSettings(defaults)).toBe(true);

        const upgraded = initialPracticeSettings(defaults, SERIES, 2026);
        expect(identifyTrack(upgraded, SERIES, 2026)).toBe("aime_10_plus");
        expect(upgraded.targetPaceMode).toBe("off");

        const customPace = initialPracticeSettings(
            { ...defaults, targetPaceMode: "custom", targetPaceSeconds: 300 },
            SERIES,
            2026,
        );
        expect(customPace.targetPaceMode).toBe("custom");
        expect(customPace.targetPaceSeconds).toBe(300);

        const nonAimeSeries = [{ value: "1", label: "AMC 10" }];
        const exploreUpgraded = initialPracticeSettings(defaults, nonAimeSeries, 2026);
        expect(identifyTrack(exploreUpgraded, nonAimeSeries, 2026)).toBe("other_contests");
        expect(exploreUpgraded.targetPaceMode).toBe("off");

        const noSeriesUpgraded = initialPracticeSettings(defaults, [], 2026);
        expect(noSeriesUpgraded.adaptive).toBe(false);
        expect(noSeriesUpgraded.timesSeen).toEqual([0, 0]);
        expect(noSeriesUpgraded.solutionAvailability).toBe("with");
        expect(noSeriesUpgraded.answerAvailability).toBe("with");
        expect(noSeriesUpgraded.targetPaceMode).toBe("off");

        expect(isDefaultUnconfiguredSettings({})).toBe(true);
        expect(isDefaultUnconfiguredSettings(null)).toBe(true);
        const fromEmpty = initialPracticeSettings({}, SERIES, 2026);
        expect(identifyTrack(fromEmpty, SERIES, 2026)).toBe("aime_10_plus");

        const configured = { ...defaults, topic: ["C"] };
        expect(isDefaultUnconfiguredSettings(configured)).toBe(false);
        expect(initialPracticeSettings(configured, SERIES, 2026)).toBe(configured);
    });
});
