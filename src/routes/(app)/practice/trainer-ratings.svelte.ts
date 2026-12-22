import type { PlayerRating, ProblemRating, ProblemRow } from "#lib/library.js";
import type { TrainerDataSource } from "#lib/trainer-data-source.js";
import { advanceShadowRating } from "#lib/offline/shadow.js";
import { invalidateCachedProblemRatings, syncProblemRating, type RatingCapableProblem } from "./trainer-ratings";

/**
 * Reactive controller for player & problem ratings shared across trainer views.
 */
export class TrainerRatingsController {
    playerRating = $state<PlayerRating | null>(null);
    problemRating = $state<ProblemRating | null>(null);
    ratingCenter = $state<number | null>(null);
    ratingDelta = $state<number | null>(null);

    #source: () => TrainerDataSource;
    #syncVersion: string | null = null;
    #offlineCenterInitialized = false;
    #playerRatingSeq = 0;

    constructor(source: () => TrainerDataSource) {
        this.#source = source;
    }

    /** Seed initial player rating from a preloaded bootstrap payload. */
    seedPlayerRating(rating: PlayerRating | null): void {
        this.#playerRatingSeq += 1;
        this.playerRating = rating;
        this.ratingCenter = rating?.rating ?? null;
    }

    /** Load initial player rating (used on mount for authenticated online sessions). */
    loadInitialPlayerRating(): void {
        const seq = ++this.#playerRatingSeq;
        this.#source()
            .getPlayerRating()
            .then((rating) => {
                if (seq !== this.#playerRatingSeq) return;
                this.playerRating = rating;
                this.ratingCenter = rating?.rating ?? null;
            })
            .catch((e) => console.error("Failed to fetch player rating:", e));
    }

    /** Re-fetch player rating after a graded online submission settles. */
    refreshPlayerRating(after: Promise<unknown>): void {
        const before = this.playerRating?.rating ?? null;
        const seq = ++this.#playerRatingSeq;
        after
            .then(() => this.#source().getPlayerRating())
            .then((rating) => {
                if (!rating || seq !== this.#playerRatingSeq) return;
                this.ratingDelta = before != null ? rating.rating - before : null;
                this.playerRating = rating;
                this.ratingCenter = rating.rating;
            })
            .catch((e) => console.error("Failed to refresh player rating:", e));
    }

    /** Reset offline shadow rating center whenever offline sync advances. */
    async resetOfflineRatingCenterAfterSync(): Promise<void> {
        const source = this.#source();
        if (source.kind !== "offline") return;
        const latest = await source.syncVersion();
        if (latest === this.#syncVersion && this.#offlineCenterInitialized) return;
        this.#syncVersion = latest;
        this.ratingCenter = (await source.getPlayerRating())?.rating ?? null;
        this.#offlineCenterInitialized = true;
    }

    /** Advance offline shadow rating center after a local graded submission. */
    advanceOfflineShadow(isCorrect: boolean): void {
        const source = this.#source();
        if (source.kind !== "offline" || this.ratingCenter === null || !this.playerRating || !this.problemRating) {
            return;
        }
        this.ratingCenter = advanceShadowRating(this.ratingCenter, this.playerRating, this.problemRating, isCorrect);
    }

    invalidate(problems: Iterable<ProblemRow | null | undefined>, canonicalIds: readonly number[]): void {
        invalidateCachedProblemRatings(problems, canonicalIds, this.#source().kind);
    }

    /** Bind inside an `$effect` to keep `problemRating` synced with the active problem. */
    syncProblem(problem: RatingCapableProblem | null | undefined): () => void {
        return syncProblemRating(
            problem,
            (id) => this.#source().getProblem(id),
            (rating) => {
                this.problemRating = rating;
            },
        );
    }
}
