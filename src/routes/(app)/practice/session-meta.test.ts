import { describe, expect, test } from "bun:test";
import { difficultyRangeToElo } from "#lib/difficulty-scale.js";
import { createPracticeSessionModel } from "#lib/practice/session-model.js";
import { MAX_HISTORY_COUNT, defaultPracticeSettings } from "#lib/trainer.js";
import { createPracticeSettingsForm } from "./practice-settings";
import {
    formatDifficultyRequirementsSummary,
    formatSessionCountBadge,
    presetShortLabel,
    summarizeSessionScope,
} from "./session-meta";

const SERIES = [
    { value: "1", label: "AMC 8" },
    { value: "2", label: "AMC 10" },
    { value: "3", label: "AIME" },
];

describe("session-meta", () => {
    test("presetShortLabel returns concise labels for built-in presets", () => {
        expect(presetShortLabel("core_mix", "fallback")).toBe("Adaptive");
        expect(presetShortLabel("warm_up", "fallback")).toBe("Easier");
        expect(presetShortLabel("stretch", "fallback")).toBe("Harder");
        expect(presetShortLabel("other_contests", "fallback")).toBe("Invitationals");
    });

    test("formatSessionCountBadge stays quiet for 0-1 entries and compact for multi-entry or mid-history", () => {
        expect(formatSessionCountBadge({ entryCount: 0, currentPosition: 0 })).toBeNull();
        expect(formatSessionCountBadge({ entryCount: 1, currentPosition: 1 })).toBeNull();
        expect(formatSessionCountBadge({ entryCount: 24, currentPosition: 24 })).toBe("24");
        expect(formatSessionCountBadge({ entryCount: 9, currentPosition: 4 })).toBe("4/9");
    });

    test("summarizeSessionScope surfaces series, topics, difficulty, and review history without duplicating title", () => {
        const multiSeries = createPracticeSessionModel({
            id: "s1",
            name: "Custom",
            isEphemeral: true,
            settings: {
                ...defaultPracticeSettings(),
                seriesIds: ["2", "1"],
                adaptive: false,
            },
        });
        expect(summarizeSessionScope(multiSeries, SERIES)).toBe("AMC 10, AMC 8");

        const sameTitleAsSeries = createPracticeSessionModel({
            id: "s2",
            name: "AMC 8",
            settings: {
                ...defaultPracticeSettings(),
                seriesIds: ["1"],
                adaptive: false,
                difficulty: difficultyRangeToElo([3, 6]),
            },
        });
        expect(summarizeSessionScope(sameTitleAsSeries, SERIES)).toBe("Diff 3.0–6.0");

        const missedHistory = createPracticeSessionModel({
            id: "s3",
            name: "Missed practice",
            settings: {
                ...defaultPracticeSettings(),
                timesSeen: null,
                timesReviewed: [1, MAX_HISTORY_COUNT],
                lastOutcome: "incorrect",
            },
        });
        expect(summarizeSessionScope(missedHistory, SERIES)).toBe("Missed");
    });

    test("formatDifficultyRequirementsSummary produces compact difficulty and option summaries", () => {
        const adaptiveForm = createPracticeSettingsForm({
            ...defaultPracticeSettings(),
            adaptive: true,
            adaptiveRange: 200,
            solutionAvailability: "with",
            verifiedOnly: true,
        });
        expect(formatDifficultyRequirementsSummary(adaptiveForm, true)).toBe("Adaptive ±1.0 · Solutions · Verified");

        const manualForm = createPracticeSettingsForm({
            ...defaultPracticeSettings(),
            adaptive: false,
            difficulty: difficultyRangeToElo([3, 6]),
            solutionAvailability: "any",
            verifiedOnly: false,
        });
        expect(formatDifficultyRequirementsSummary(manualForm, true)).toBe("3.0–6.0");

        const openManualForm = createPracticeSettingsForm({
            ...defaultPracticeSettings(),
            adaptive: false,
            solutionAvailability: "with",
            verifiedOnly: false,
        });
        expect(formatDifficultyRequirementsSummary(openManualForm, true)).toBe("Any · Solutions");
    });
});
