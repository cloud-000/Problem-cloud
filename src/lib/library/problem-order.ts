import { ELO_SCALE_RANGE, difficultyRangeToElo } from "#lib/difficulty-scale.js";
import type { ProblemFilterValues } from "#lib/problem-filter-spec.js";

export type ProblemSort = "discover" | "newest" | "rating-asc" | "rating-desc" | "number";

export const PROBLEM_SORTS: readonly ProblemSort[] = ["discover", "newest", "rating-asc", "rating-desc", "number"];

export const PROBLEM_SORT_OPTIONS: { value: ProblemSort; label: string }[] = [
    { value: "discover", label: "Discover" },
    { value: "newest", label: "Newest" },
    { value: "rating-asc", label: "Easiest first" },
    { value: "rating-desc", label: "Hardest first" },
    { value: "number", label: "Problem #" },
];

/** Guest Discover band: d 2.5–5.0 (AMC 8 late through AIME #5) → [1000, 1500] Elo. */
export const DISCOVER_GUEST_RATING_BAND: readonly [number, number] = difficultyRangeToElo([2.5, 5.0]);
export const DISCOVER_PERSONAL_HALF_WIDTH = 200;
export const DISCOVER_MIN_RATING = ELO_SCALE_RANGE[0];
export const DISCOVER_MAX_RATING = ELO_SCALE_RANGE[1];
export const DISCOVER_SAMPLE_LIMIT = 1000;
export const DISCOVER_STRATA_COUNT = 8;

export function isProblemSort(value: unknown): value is ProblemSort {
    return typeof value === "string" && (PROBLEM_SORTS as readonly string[]).includes(value);
}

/** Contextual default sort when the user hasn't picked an explicit sort mode. */
export function defaultProblemSort(filters: Pick<ProblemFilterValues, "search" | "seriesId" | "testId">): ProblemSort {
    if (filters.testId != null || filters.search?.trim()) return "number";
    if (filters.seriesId != null) return "newest";
    return "discover";
}

/** Resolved sort mode for a problem query. */
export function effectiveProblemSort(
    filters: Pick<ProblemFilterValues, "search" | "seriesId" | "testId"> & { sort?: ProblemSort },
): ProblemSort {
    return filters.sort ?? defaultProblemSort(filters);
}

/** Target rating band for personalized / guest Discover feeds. */
export function discoverRatingBand(playerRating: number | null | undefined): [number, number] {
    if (playerRating == null || !Number.isFinite(playerRating)) {
        return [DISCOVER_GUEST_RATING_BAND[0], DISCOVER_GUEST_RATING_BAND[1]];
    }
    const lo = Math.max(DISCOVER_MIN_RATING, Math.round(playerRating - DISCOVER_PERSONAL_HALF_WIDTH));
    const hi = Math.min(DISCOVER_MAX_RATING, Math.round(playerRating + DISCOVER_PERSONAL_HALF_WIDTH));
    return [lo, Math.max(lo, hi)];
}

/** Fresh non-zero 32-bit seed for one browse session or shuffle click. */
export function createBrowseSeed(): number {
    const raw =
        typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function"
            ? crypto.getRandomValues(new Uint32Array(1))[0]!
            : Math.floor(Math.random() * 0xffffffff);
    return raw >>> 0 || 1;
}

/** Deterministic PRNG (mulberry32) for reproducible seeded shuffles and window offsets. */
export function createSeededRng(seed: number): () => number {
    let state = seed >>> 0 || 1;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Pure deterministic Fisher-Yates shuffle. */
export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
    const out = [...items];
    const rand = createSeededRng(seed);
    for (let i = out.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rand() * (i + 1));
        const tmp = out[i]!;
        out[i] = out[j]!;
        out[j] = tmp;
    }
    return out;
}

/**
 * Compute inclusive `[from, to]` index windows stratified evenly across `[0, total)`
 * so a large catalog can be sampled uniformly without clustering at low IDs.
 */
export function stratifiedWindowRanges(
    total: number,
    seed: number,
    maxTotal = DISCOVER_SAMPLE_LIMIT,
    strataCount = DISCOVER_STRATA_COUNT,
): Array<{ from: number; to: number }> {
    if (total <= 0) return [];
    if (total <= maxTotal) return [{ from: 0, to: total - 1 }];
    const k = Math.max(1, Math.min(strataCount, total));
    const perStratum = Math.max(1, Math.floor(maxTotal / k));
    const rand = createSeededRng(seed ^ 0x9e3779b9);
    const windows: Array<{ from: number; to: number }> = [];
    for (let i = 0; i < k; i += 1) {
        const start = Math.floor((i * total) / k);
        const end = Math.floor(((i + 1) * total) / k);
        const span = end - start;
        const size = Math.min(perStratum, span);
        if (size <= 0) continue;
        const slack = Math.max(0, span - size);
        const offset = slack > 0 ? Math.floor(rand() * (slack + 1)) : 0;
        windows.push({ from: start + offset, to: start + offset + size - 1 });
    }
    return windows;
}
