import { beforeEach, describe, expect, test } from "bun:test";
import {
    loadSelectedSolutionIndex,
    resetSelectedSolutionMemory,
    saveSelectedSolutionIndex,
} from "./solution-selection";

function createMemoryStorage() {
    const store = new Map<string, string>();
    return {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
            store.set(key, value);
        },
        raw: () => store,
    };
}

describe("solution-selection persistence", () => {
    beforeEach(() => {
        resetSelectedSolutionMemory();
    });

    test("defaults to 0 when nothing is stored or problemId is absent", () => {
        const storage = createMemoryStorage();
        expect(loadSelectedSolutionIndex(101, 3, storage)).toBe(0);
        expect(loadSelectedSolutionIndex(null, 3, storage)).toBe(0);
        expect(loadSelectedSolutionIndex(undefined, 3, storage)).toBe(0);
    });

    test("round-trips a non-zero selection and clears back to 0", () => {
        const storage = createMemoryStorage();
        saveSelectedSolutionIndex(42, 2, storage);
        expect(loadSelectedSolutionIndex(42, 4, storage)).toBe(2);

        // Switching back to Solution 1 clears the stored override.
        saveSelectedSolutionIndex(42, 0, storage);
        expect(loadSelectedSolutionIndex(42, 4, storage)).toBe(0);
    });

    test("falls back to 0 when stored index is out of bounds for current solution count", () => {
        const storage = createMemoryStorage();
        saveSelectedSolutionIndex(99, 3, storage);
        expect(loadSelectedSolutionIndex(99, 2, storage)).toBe(0);
        expect(loadSelectedSolutionIndex(99, 1, storage)).toBe(0);
        expect(loadSelectedSolutionIndex(99, 4, storage)).toBe(3);
    });

    test("evicts oldest entries once maxEntries is exceeded (MRU order)", () => {
        const storage = createMemoryStorage();
        saveSelectedSolutionIndex("p1", 1, storage, 2);
        saveSelectedSolutionIndex("p2", 2, storage, 2);
        // Touch p1 so p2 becomes the oldest
        saveSelectedSolutionIndex("p1", 3, storage, 2);
        saveSelectedSolutionIndex("p3", 1, storage, 2);

        expect(loadSelectedSolutionIndex("p2", 5, storage)).toBe(0);
        expect(loadSelectedSolutionIndex("p1", 5, storage)).toBe(3);
        expect(loadSelectedSolutionIndex("p3", 5, storage)).toBe(1);
    });

    test("keeps selections in memory when default storage is unavailable", () => {
        saveSelectedSolutionIndex(777, 2);
        expect(loadSelectedSolutionIndex(777, 5)).toBe(2);
    });

    test("handles malformed JSON in storage without throwing", () => {
        const storage = createMemoryStorage();
        storage.setItem("pc:solution-selection:v1", "{not valid json");
        expect(loadSelectedSolutionIndex(12, 3, storage)).toBe(0);
    });
});
