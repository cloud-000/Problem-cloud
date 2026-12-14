import { describe, expect, test } from "bun:test";
import { defaultPracticeSettings } from "#lib/trainer.js";
import {
    SAVED_SELECTIONS_STORAGE_KEY,
    deleteSavedSelection,
    loadSavedSelections,
    normalizeSavedSelections,
    renameSavedSelection,
    saveSavedSelections,
    upsertSavedSelection,
} from "#lib/practice/saved-selections.js";

describe("saved selections CRUD and storage", () => {
    test("normalizeSavedSelections filters malformed entries and fills defaults", () => {
        const normalized = normalizeSavedSelections([
            null,
            "bad",
            { id: "", name: "No id", settings: defaultPracticeSettings() },
            { id: "1", name: "  ", settings: defaultPracticeSettings() },
            { id: "2", name: "Bad settings", settings: [] },
            {
                id: "valid-1",
                name: "  Geometry Sprint ",
                settings: { topic: ["G"], adaptive: false },
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-02T00:00:00.000Z",
            },
            {
                id: "valid-1",
                name: "Duplicate",
                settings: { topic: ["A"] },
            },
        ]);

        expect(normalized).toHaveLength(1);
        expect(normalized[0].id).toBe("valid-1");
        expect(normalized[0].name).toBe("Geometry Sprint");
        expect(normalized[0].settings.topic).toEqual(["G"]);
        expect(normalized[0].settings.adaptive).toBe(false);
        expect(normalized[0].settings.answerAvailability).toBe("with");
        expect(normalized[0].createdAt).toBe("2026-01-01T00:00:00.000Z");
        expect(normalized[0].updatedAt).toBe("2026-01-02T00:00:00.000Z");
    });

    test("upsert, rename, and delete operate immutably", () => {
        const s1 = { ...defaultPracticeSettings(), topic: ["N"] };
        const s2 = { ...defaultPracticeSettings(), topic: ["C"] };

        const created = upsertSavedSelection([], {
            id: "sel-1",
            name: " Number Theory ",
            settings: s1,
            now: "2026-10-01T10:00:00.000Z",
        });
        expect(created).toHaveLength(1);
        expect(created[0]).toMatchObject({
            id: "sel-1",
            name: "Number Theory",
            createdAt: "2026-10-01T10:00:00.000Z",
            updatedAt: "2026-10-01T10:00:00.000Z",
        });

        const updated = upsertSavedSelection(created, {
            id: "sel-1",
            name: "Hard NT",
            settings: s2,
            now: "2026-10-02T10:00:00.000Z",
        });
        expect(updated).toHaveLength(1);
        expect(updated[0].createdAt).toBe("2026-10-01T10:00:00.000Z");
        expect(updated[0].updatedAt).toBe("2026-10-02T10:00:00.000Z");
        expect(updated[0].settings.topic).toEqual(["C"]);

        const renamed = renameSavedSelection(updated, "sel-1", "  Combo Mix  ", "2026-10-03T10:00:00.000Z");
        expect(renamed[0].name).toBe("Combo Mix");
        expect(renamed[0].updatedAt).toBe("2026-10-03T10:00:00.000Z");

        // Blank rename is a no-op
        expect(renameSavedSelection(renamed, "sel-1", "   ")).toEqual(renamed);

        const deleted = deleteSavedSelection(renamed, "sel-1");
        expect(deleted).toEqual([]);
    });

    test("loadSavedSelections and saveSavedSelections handle missing/throwing storage safely", () => {
        const map = new Map<string, string>();
        const memoryStorage = {
            getItem: (key: string) => map.get(key) ?? null,
            setItem: (key: string, value: string) => {
                map.set(key, value);
            },
        };

        const list = upsertSavedSelection([], {
            id: "s1",
            name: "AIME Late",
            settings: { ...defaultPracticeSettings(), adaptive: false },
            now: "2026-10-01T00:00:00.000Z",
        });
        saveSavedSelections(list, memoryStorage);
        expect(map.has(SAVED_SELECTIONS_STORAGE_KEY)).toBe(true);
        expect(loadSavedSelections(memoryStorage)).toEqual(list);

        // SSR / null storage
        expect(loadSavedSelections(null)).toEqual([]);
        expect(() => saveSavedSelections(list, null)).not.toThrow();

        // Corrupt JSON or throwing storage
        memoryStorage.setItem(SAVED_SELECTIONS_STORAGE_KEY, "{not json");
        expect(loadSavedSelections(memoryStorage)).toEqual([]);

        const throwingStorage = {
            getItem: () => {
                throw new Error("SecurityError");
            },
            setItem: () => {
                throw new Error("QuotaExceededError");
            },
        };
        expect(loadSavedSelections(throwingStorage)).toEqual([]);
        expect(() => saveSavedSelections(list, throwingStorage)).not.toThrow();
    });
});
