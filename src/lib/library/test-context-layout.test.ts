import { describe, expect, test } from "bun:test";
import type { TestContextBlock } from "#lib/test-bundles.js";
import {
    canInlineTestContext,
    hasNarrowingProblemFilters,
    interleaveTestContextBlocks,
    isLibraryContextBlockRow,
} from "./test-context-layout";

function block(overrides: Partial<TestContextBlock> & { key: string; applies_from_n: number }): TestContextBlock {
    return {
        title: overrides.key,
        body: `Body for ${overrides.key}`,
        applies_to_n: null,
        bundle_key: null,
        ...overrides,
    };
}

describe("canInlineTestContext / hasNarrowingProblemFilters", () => {
    test("allows inline layout for an unfiltered single test in default paper order", () => {
        expect(canInlineTestContext({ testId: 2511 })).toBe(true);
        expect(canInlineTestContext({ seriesId: 6, testId: 2511 })).toBe(true);
        expect(canInlineTestContext({ seriesId: 6, testId: 2511, sort: "number" })).toBe(true);
        expect(hasNarrowingProblemFilters({ seriesId: 6, testId: 2511 })).toBe(false);
    });

    test("disables inline layout when not scoped to a test or when re-sorted", () => {
        expect(canInlineTestContext({})).toBe(false);
        expect(canInlineTestContext({ seriesId: 6 })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, sort: "rating-desc" })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, sort: "rating-asc" })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, sort: "discover" })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, sort: "newest" })).toBe(false);
    });

    test("disables inline layout when any narrowing problem filter is active", () => {
        expect(canInlineTestContext({ testId: 2511, search: "trefoil" })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, topic: ["algebra"] })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, tags: ["combinatorics"] })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, difficulty: [1200, 1800] })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, quality: [3, 5] })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, isComputational: true })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, verified: true })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, reviewStatus: ["unseen"] })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, mastery: ["learning"] })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, engagement: ["revisit"] })).toBe(false);
        expect(canInlineTestContext({ testId: 2511, problemNumbers: [5, 10] })).toBe(false);
    });

    test("treats whitespace-only search as non-narrowing", () => {
        expect(canInlineTestContext({ testId: 2511, search: "   " })).toBe(true);
    });
});

describe("interleaveTestContextBlocks", () => {
    const problems = [0, 1, 2, 3, 4, 5].map((n) => ({ id: 100 + n, n, bundle_key: null as string | null }));

    test("places each block immediately before the first problem it applies to", () => {
        const blocks = [
            block({ key: "intro", applies_from_n: 0 }),
            block({ key: "sec2", applies_from_n: 3, applies_to_n: 5 }),
        ];

        const rows = interleaveTestContextBlocks(problems, blocks);
        expect(rows.map((r) => (isLibraryContextBlockRow(r) ? `ctx:${r.block.key}` : `p:${r.n}`))).toEqual([
            "ctx:intro",
            "p:0",
            "p:1",
            "p:2",
            "ctx:sec2",
            "p:3",
            "p:4",
            "p:5",
        ]);
    });

    test("defers blocks whose starting problem is on a later unloaded page", () => {
        const blocks = [
            block({ key: "intro", applies_from_n: 0 }),
            block({ key: "later", applies_from_n: 20 }),
        ];

        const rows = interleaveTestContextBlocks(problems, blocks);
        expect(rows.map((r) => (isLibraryContextBlockRow(r) ? `ctx:${r.block.key}` : `p:${r.n}`))).toEqual([
            "ctx:intro",
            "p:0",
            "p:1",
            "p:2",
            "p:3",
            "p:4",
            "p:5",
        ]);
    });

    test("preserves order when multiple blocks start at the same problem", () => {
        const blocks = [
            block({ key: "instructions", applies_from_n: 0 }),
            block({ key: "sec1", applies_from_n: 0 }),
        ];

        const rows = interleaveTestContextBlocks(problems.slice(0, 2), blocks);
        expect(rows.map((r) => (isLibraryContextBlockRow(r) ? `ctx:${r.block.key}` : `p:${r.n}`))).toEqual([
            "ctx:instructions",
            "ctx:sec1",
            "p:0",
            "p:1",
        ]);
    });

    test("attaches bundle-scoped blocks only to matching bundle_key problems", () => {
        const bundled = [
            { id: 1, n: 0, bundle_key: null },
            { id: 2, n: 1, bundle_key: "other" },
            { id: 3, n: 2, bundle_key: "set-a" },
            { id: 4, n: 3, bundle_key: "set-a" },
        ];
        const blocks = [block({ key: "set-a-intro", applies_from_n: 1, applies_to_n: 3, bundle_key: "set-a" })];

        const rows = interleaveTestContextBlocks(bundled, blocks);
        expect(rows.map((r) => (isLibraryContextBlockRow(r) ? `ctx:${r.block.key}` : `p:${r.n}`))).toEqual([
            "p:0",
            "p:1",
            "ctx:set-a-intro",
            "p:2",
            "p:3",
        ]);
    });

    test("returns empty array when problem list is empty", () => {
        expect(interleaveTestContextBlocks([], [block({ key: "intro", applies_from_n: 0 })])).toEqual([]);
    });
});
