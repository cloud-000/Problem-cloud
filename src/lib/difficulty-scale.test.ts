import { describe, expect, test } from "bun:test";
import {
    DIFFICULTY_SCALE_RANGE,
    ELO_SCALE_RANGE,
    difficultyAnchorFromElo,
    difficultyAnchorLabel,
    difficultyRangeToElo,
    difficultyToElo,
    eloRangeToDifficulty,
    eloToClampedDifficulty,
    eloToDifficulty,
    formatDifficultyBadgeFromElo,
    formatDifficultyBadgeRange,
    formatDifficultyFromElo,
    formatDifficultyLevel,
    formatDifficultyRange,
} from "#lib/difficulty-scale.js";

describe("difficulty scale bijection", () => {
    test("maps canonical competition anchors cleanly between 1-10 and Elo", () => {
        expect(difficultyToElo(1.0)).toBe(700);
        expect(difficultyToElo(3.0)).toBe(1100);
        expect(difficultyToElo(5.0)).toBe(1500);
        expect(difficultyToElo(7.0)).toBe(1900);
        expect(difficultyToElo(10.0)).toBe(2500);

        expect(eloToDifficulty(700)).toBe(1.0);
        expect(eloToDifficulty(1500)).toBe(5.0);
        expect(eloToDifficulty(2500)).toBe(10.0);
        expect(eloToDifficulty(1620)).toBe(5.6);
    });

    test("round-trips range conversions and clamps out-of-range Elo values", () => {
        expect(DIFFICULTY_SCALE_RANGE).toEqual([0.5, 10.0]);
        expect(ELO_SCALE_RANGE).toEqual([500, 2500]);

        expect(difficultyRangeToElo([4.0, 6.5])).toEqual([1300, 1800]);
        expect(difficultyRangeToElo([6.5, 4.0])).toEqual([1300, 1800]);
        expect(eloRangeToDifficulty([1300, 1800])).toEqual([4.0, 6.5]);
        expect(eloRangeToDifficulty([400, 2700])).toEqual([0.5, 10.0]);
        expect(eloToClampedDifficulty(300)).toBe(0.5);
        expect(eloToClampedDifficulty(2900)).toBe(10.0);
    });

    test("formats difficulty numbers and human anchor labels", () => {
        expect(formatDifficultyFromElo(1500)).toBe("5.0");
        expect(formatDifficultyFromElo(1740)).toBe("6.2");
        expect(formatDifficultyFromElo(null)).toBe("—");
        expect(formatDifficultyLevel(4.5)).toBe("4.5");
        expect(formatDifficultyRange([4.0, 6.5])).toBe("4.0–6.5");
        expect(formatDifficultyBadgeFromElo(1100)).toBe("Diff 3.0");
        expect(formatDifficultyBadgeRange([4.0, 8.5])).toBe("Diff 4.0–8.5");

        expect(difficultyAnchorLabel(1.2)).toBe("AMC 8 early");
        expect(difficultyAnchorLabel(5.0)).toBe("AMC 12 late / AIME #3–5");
        expect(difficultyAnchorLabel(6.0)).toBe("AIME #6–10");
        expect(difficultyAnchorFromElo(2300)).toBe("Olympiad");
        expect(difficultyAnchorFromElo(null)).toBe("");
    });
});
