import { describe, expect, test } from "bun:test";
import type { ProblemRating } from "#lib/library.js";
import { syncProblemRating, type RatingCapableProblem } from "./trainer-ratings";

describe("syncProblemRating", () => {
    test("emits embedded rating synchronously without fetching", () => {
        const rating: ProblemRating = { rating: 1520, rd: 65, attempts: 12 };
        let fetchCount = 0;
        const received: Array<ProblemRating | null> = [];

        syncProblemRating(
            { id: 10, rating },
            async () => {
                fetchCount += 1;
                return { rating };
            },
            (r) => received.push(r),
        );

        expect(fetchCount).toBe(0);
        expect(received).toEqual([rating]);
    });

    test("caches fetched rating (including null for unrated) onto problem object", async () => {
        const problem: RatingCapableProblem = { id: 11, rating: undefined };
        let fetchCount = 0;
        const received: Array<ProblemRating | null> = [];

        syncProblemRating(
            problem,
            async () => {
                fetchCount += 1;
                return { rating: null };
            },
            (r) => received.push(r),
        );
        await Promise.resolve();

        expect(fetchCount).toBe(1);
        expect(problem.rating).toBeNull();
        expect(received).toEqual([null, null]);

        // Second sync uses cached null with zero fetches.
        syncProblemRating(
            problem,
            async () => {
                fetchCount += 1;
                return { rating: { rating: 1400, rd: 90, attempts: 5 } };
            },
            (r) => received.push(r),
        );
        expect(fetchCount).toBe(1);
    });

    test("does NOT mutate problem.rating when cancelled before lookup settles", async () => {
        const problem: RatingCapableProblem = { id: 12, rating: undefined };
        let resolveFetch!: (val: { rating: ProblemRating | null } | null) => void;
        const received: Array<ProblemRating | null> = [];

        const cancel = syncProblemRating(
            problem,
            () =>
                new Promise((resolve) => {
                    resolveFetch = resolve;
                }),
            (r) => received.push(r),
        );

        // Simulate submission invalidation or problem switch before in-flight fetch returns.
        cancel();
        resolveFetch({ rating: { rating: 1300, rd: 80, attempts: 4 } });
        await Promise.resolve();
        await Promise.resolve();

        expect(problem.rating).toBeUndefined();
        expect(received).toEqual([null]);
    });

    test("does NOT cache null onto problem.rating when lookup returns null (missing row)", async () => {
        const problem: RatingCapableProblem = { id: 13, rating: undefined };
        syncProblemRating(
            problem,
            async () => null,
            () => undefined,
        );
        await Promise.resolve();
        await Promise.resolve();

        expect(problem.rating).toBeUndefined();
    });
});
