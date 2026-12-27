import { describe, expect, test } from "bun:test";
import {
    DISCOVER_GUEST_RATING_BAND,
    defaultProblemSort,
    discoverRatingBand,
    effectiveProblemSort,
    seededShuffle,
    stratifiedWindowRanges,
} from "./problem-order";

describe("problem ordering helpers", () => {
    test("contextual default sort adapts to scope", () => {
        expect(defaultProblemSort({})).toBe("discover");
        expect(defaultProblemSort({ seriesId: 5 })).toBe("newest");
        expect(defaultProblemSort({ testId: 10 })).toBe("number");
        expect(defaultProblemSort({ seriesId: 5, testId: 10 })).toBe("number");
        expect(defaultProblemSort({ search: "42" })).toBe("number");
        expect(effectiveProblemSort({ sort: "rating-desc" })).toBe("rating-desc");
        expect(effectiveProblemSort({ seriesId: 5 })).toBe("newest");
    });

    test("discoverRatingBand uses guest band when unrated and clamps personalized bands", () => {
        expect(DISCOVER_GUEST_RATING_BAND).toEqual([1000, 1500]);
        expect(discoverRatingBand(null)).toEqual([1000, 1500]);
        expect(discoverRatingBand(undefined)).toEqual([1000, 1500]);
        expect(discoverRatingBand(1450)).toEqual([1250, 1650]);
        expect(discoverRatingBand(450)).toEqual([500, 650]);
        expect(discoverRatingBand(2650)).toEqual([2450, 2500]);
    });

    test("seededShuffle is deterministic per seed and varies across seeds", () => {
        const items = Array.from({ length: 30 }, (_, i) => i + 1);
        const a1 = seededShuffle(items, 12345);
        const a2 = seededShuffle(items, 12345);
        const b = seededShuffle(items, 67890);

        expect(a1).toEqual(a2);
        expect(a1).not.toEqual(items);
        expect(a1).not.toEqual(b);
        expect([...a1].sort((x, y) => x - y)).toEqual(items);
    });

    test("stratifiedWindowRanges covers small sets in one range and spreads large sets across strata", () => {
        expect(stratifiedWindowRanges(0, 42)).toEqual([]);
        expect(stratifiedWindowRanges(250, 42, 1000, 8)).toEqual([{ from: 0, to: 249 }]);

        const windows = stratifiedWindowRanges(10_000, 42, 1000, 8);
        expect(windows).toHaveLength(8);
        let prevEnd = -1;
        let totalSampled = 0;
        for (const w of windows) {
            expect(w.from).toBeGreaterThan(prevEnd);
            expect(w.to).toBeLessThan(10_000);
            expect(w.to - w.from + 1).toBe(125);
            prevEnd = w.to;
            totalSampled += w.to - w.from + 1;
        }
        expect(totalSampled).toBe(1000);
        // First window is in the first stratum, last window is in the last stratum
        expect(windows[0]!.to).toBeLessThan(1250);
        expect(windows[7]!.from).toBeGreaterThanOrEqual(8750);
        // Same seed is reproducible
        expect(stratifiedWindowRanges(10_000, 42, 1000, 8)).toEqual(windows);
    });
});
