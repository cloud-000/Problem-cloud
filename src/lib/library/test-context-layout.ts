import type { Filters } from "./filters.js";
import { effectiveProblemSort } from "./problem-order.js";
import type { TestContextBlock } from "#lib/test-bundles.js";

export type LibraryContextBlockRow = {
    kind: "context-block";
    block: TestContextBlock;
};

export function isLibraryContextBlockRow(row: unknown): row is LibraryContextBlockRow {
    return (
        typeof row === "object" &&
        row !== null &&
        "kind" in row &&
        (row as { kind?: unknown }).kind === "context-block"
    );
}

/**
 * True when any problem-level filter is active that narrows a test's problem
 * list (so inline section headers might be orphaned or out of context).
 */
export function hasNarrowingProblemFilters(filters: Filters): boolean {
    return Boolean(
        filters.search?.trim() ||
            filters.topic?.length ||
            filters.tags?.length ||
            filters.difficulty != null ||
            filters.quality != null ||
            filters.isComputational != null ||
            filters.verified != null ||
            filters.reviewStatus?.length ||
            filters.mastery?.length ||
            filters.engagement?.length ||
            filters.problemNumbers != null,
    );
}

/**
 * Context blocks can be interleaved inline in paper order only when viewing an
 * unfiltered single test sorted by problem number (`n` ascending). Otherwise
 * the UI falls back to a top summary card so context is never lost.
 */
export function canInlineTestContext(filters: Filters): boolean {
    return (
        filters.testId != null &&
        effectiveProblemSort(filters) === "number" &&
        !hasNarrowingProblemFilters(filters)
    );
}

type InterleavableProblem = {
    n: number;
    bundle_key?: string | null;
};

function blockAppliesToProblem(block: TestContextBlock, problem: InterleavableProblem): boolean {
    if (problem.n < block.applies_from_n) return false;
    if (block.applies_to_n != null && problem.n > block.applies_to_n) return false;
    if (block.bundle_key != null) {
        const problemKey = typeof problem.bundle_key === "string" ? problem.bundle_key.trim() : "";
        if (problemKey !== block.bundle_key) return false;
    }
    return true;
}

/**
 * Interleave sorted test context blocks directly ahead of the first problem
 * each block applies to in an ascending paper-order problem list. Blocks whose
 * starting problem hasn't loaded yet (e.g. on later infinite-scroll pages) are
 * deferred until their problem arrives.
 */
export function interleaveTestContextBlocks<T extends InterleavableProblem>(
    problems: readonly T[],
    blocks: readonly TestContextBlock[],
): Array<T | LibraryContextBlockRow> {
    if (problems.length === 0) return [];
    if (blocks.length === 0) return [...problems];

    const emitted = new Set<string>();
    const out: Array<T | LibraryContextBlockRow> = [];

    for (const problem of problems) {
        for (const block of blocks) {
            if (emitted.has(block.key)) continue;
            if (blockAppliesToProblem(block, problem)) {
                emitted.add(block.key);
                out.push({ kind: "context-block", block });
            }
        }
        out.push(problem);
    }

    return out;
}
