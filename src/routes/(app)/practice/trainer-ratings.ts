import type { ProblemRating, ProblemRow } from "#lib/library.js";
import type { TrainerDataSource } from "#lib/trainer-data-source.js";

/**
 * Clears cached `rating` snapshots on every in-memory ProblemRow whose canonical
 * ID matches a newly graded online submission, so revisiting the problem fetches
 * its updated rating. Offline and guest modes keep their local snapshots intact.
 */
export function invalidateCachedProblemRatings(
    problems: Iterable<ProblemRow | null | undefined>,
    canonicalIds: readonly number[],
    sourceKind: TrainerDataSource["kind"],
): void {
    if (sourceKind !== "online" || canonicalIds.length === 0) return;
    const ids = new Set(canonicalIds);
    for (const problem of problems) {
        if (problem && ids.has(problem.canonical_id ?? problem.id)) {
            problem.rating = undefined;
        }
    }
}

export type RatingCapableProblem = {
    id: number;
    rating?: ProblemRating | null;
};

export type ProblemRatingLookup = (id: number) => Promise<{ rating: ProblemRating | null } | null>;

/**
 * Resolves the active problem's rating without redundant fetches and with
 * stale-response cancellation:
 * - If `problem.rating` is already present (including `null` for known unrated
 *   problems), emits it synchronously and skips fetching.
 * - If `problem.rating` is `undefined`, fetches via `getProblem(id)` and ignores
 *   the result if another problem became active before it resolved.
 */
export function syncProblemRating(
    problem: RatingCapableProblem | null | undefined,
    getProblem: ProblemRatingLookup,
    onRating: (rating: ProblemRating | null) => void,
    onError: (err: unknown) => void = (e) => console.error("Failed to fetch problem rating:", e),
): () => void {
    const id = problem?.id;
    const embedded = problem?.rating;
    onRating(embedded ?? null);
    if (id == null || embedded !== undefined) {
        return () => {};
    }
    let current = true;
    getProblem(id)
        .then((result) => {
            if (!current) return;
            const resolved = result?.rating ?? null;
            // Cache back onto the problem object (including `null` for known unrated
            // problems) so navigating back and forth in TestView/Practice never
            // re-fetches the same problem row again. Skip caching when `result == null`
            // (transient missing/unloaded row).
            if (problem && result != null) problem.rating = resolved;
            onRating(resolved);
        })
        .catch((err) => {
            if (current) onError(err);
        });
    return () => {
        current = false;
    };
}
