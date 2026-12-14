import { describe, expect, test } from "bun:test";
import {
    PRACTICE_PREFERENCES_STORAGE_KEY,
    TRIES_PER_PROBLEM_OPTIONS,
    defaultPracticePreferences,
    loadPracticePreferences,
    normalizePracticePreferences,
    savePracticePreferences,
} from "#lib/practice/preferences.js";

describe("practice preferences", () => {
    test("exposes storage key, options, and defaults", () => {
        expect(PRACTICE_PREFERENCES_STORAGE_KEY).toBe("problemcloud:practice:preferences:v1");
        expect(TRIES_PER_PROBLEM_OPTIONS).toEqual([1, 2, 3, 5]);
        expect(defaultPracticePreferences()).toEqual({
            hideSourceUntilSolved: false,
            showTimer: true,
            triesPerProblem: 3,
        });
    });

    test("normalizePracticePreferences handles malformed, partial, and out-of-range inputs", () => {
        expect(normalizePracticePreferences(null)).toEqual(defaultPracticePreferences());
        expect(normalizePracticePreferences(undefined)).toEqual(defaultPracticePreferences());
        expect(normalizePracticePreferences("bad")).toEqual(defaultPracticePreferences());
        expect(normalizePracticePreferences(42)).toEqual(defaultPracticePreferences());
        expect(normalizePracticePreferences([])).toEqual(defaultPracticePreferences());

        expect(
            normalizePracticePreferences({
                hideSourceUntilSolved: true,
            }),
        ).toEqual({
            hideSourceUntilSolved: true,
            showTimer: true,
            triesPerProblem: 3,
        });

        expect(
            normalizePracticePreferences({
                hideSourceUntilSolved: "yes",
                showTimer: 0,
                triesPerProblem: Number.NaN,
            }),
        ).toEqual({
            hideSourceUntilSolved: false,
            showTimer: true,
            triesPerProblem: 3,
        });

        expect(
            normalizePracticePreferences({ triesPerProblem: Number.POSITIVE_INFINITY }).triesPerProblem,
        ).toBe(3);
        expect(normalizePracticePreferences({ triesPerProblem: 0 }).triesPerProblem).toBe(1);
        expect(normalizePracticePreferences({ triesPerProblem: -5 }).triesPerProblem).toBe(1);
        expect(normalizePracticePreferences({ triesPerProblem: 2.6 }).triesPerProblem).toBe(3);
        expect(normalizePracticePreferences({ triesPerProblem: 99 }).triesPerProblem).toBe(10);
        expect(normalizePracticePreferences({ triesPerProblem: 5, showTimer: false })).toEqual({
            hideSourceUntilSolved: false,
            showTimer: false,
            triesPerProblem: 5,
        });
    });

    test("loadPracticePreferences and savePracticePreferences handle SSR and storage errors safely", () => {
        const store = new Map<string, string>();
        const memoryStorage = {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => {
                store.set(key, value);
            },
        };

        expect(loadPracticePreferences(null)).toEqual(defaultPracticePreferences());
        expect(loadPracticePreferences(memoryStorage)).toEqual(defaultPracticePreferences());

        savePracticePreferences(
            {
                hideSourceUntilSolved: true,
                showTimer: false,
                triesPerProblem: 5,
            },
            memoryStorage,
        );
        expect(loadPracticePreferences(memoryStorage)).toEqual({
            hideSourceUntilSolved: true,
            showTimer: false,
            triesPerProblem: 5,
        });

        // Clamps out-of-range values when saving
        savePracticePreferences(
            {
                hideSourceUntilSolved: false,
                showTimer: true,
                triesPerProblem: 42,
            },
            memoryStorage,
        );
        expect(loadPracticePreferences(memoryStorage).triesPerProblem).toBe(10);

        // Corrupt JSON falls back cleanly
        store.set(PRACTICE_PREFERENCES_STORAGE_KEY, "{not-valid-json");
        expect(loadPracticePreferences(memoryStorage)).toEqual(defaultPracticePreferences());

        // Throwing storage never throws out
        const brokenStorage = {
            getItem: () => {
                throw new Error("storage blocked");
            },
            setItem: () => {
                throw new Error("quota exceeded");
            },
        };
        expect(loadPracticePreferences(brokenStorage)).toEqual(defaultPracticePreferences());
        expect(() =>
            savePracticePreferences(defaultPracticePreferences(), brokenStorage),
        ).not.toThrow();
        expect(() => savePracticePreferences(defaultPracticePreferences(), null)).not.toThrow();
    });
});
