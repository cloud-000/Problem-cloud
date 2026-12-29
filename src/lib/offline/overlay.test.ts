import { describe, expect, test } from "bun:test";
import type { ProblemDebrief } from "#lib/debrief.js";
import type { ProblemProgress } from "#lib/progress.js";
import { effectiveDebrief, effectiveProgress, hasPriorActivity } from "./overlay";
import type { LocalSubmission } from "./types";

const base: ProblemProgress = {
    times_seen: 3,
    times_correct: 1,
    times_reviewed: 2,
    times_skipped: 1,
    last_correct: false,
    last_reviewed_at: "2026-07-01T00:00:00.000Z",
    last_submission_at: "2026-07-01T00:00:00.000Z",
    solved: true,
};

function submission(overrides: Partial<LocalSubmission> & { sequence: number }): LocalSubmission {
    return {
        userId: "u",
        clientKey: `k${overrides.sequence}`,
        operationId: `o${overrides.sequence}`,
        sessionId: 1,
        packageId: "p",
        canonicalId: 101,
        occurredAt: `2026-08-0${overrides.sequence}T00:00:00.000Z`,
        selectedChoice: null,
        answer: null,
        isCorrect: null,
        skipped: false,
        flagged: false,
        elapsedMs: 1000,
        triesUsed: 0,
        hintsUsed: 0,
        targetMs: null,
        source: "practice",
        ...overrides,
    };
}

describe("effective progress", () => {
    test("with nothing pending, the frozen base is returned unchanged", () => {
        const result = effectiveProgress(base, []);
        expect(result.progress).toBe(base);
        expect(result.provisional).toBe(false);
    });

    test("a never-seen problem gains progress from its first local submission", () => {
        const result = effectiveProgress(null, [submission({ sequence: 1, isCorrect: true })]);
        expect(result.progress).toMatchObject({
            times_seen: 1,
            times_reviewed: 1,
            times_correct: 1,
            times_skipped: 0,
            solved: true,
            last_correct: true,
        });
        expect(result.provisional).toBe(true);
    });

    test("a skip counts as seen and skipped, never as reviewed", () => {
        const result = effectiveProgress(null, [submission({ sequence: 1, skipped: true })]);
        expect(result.progress).toMatchObject({
            times_seen: 1,
            times_skipped: 1,
            times_reviewed: 0,
            times_correct: 0,
            solved: false,
        });
    });

    test("the newest graded outcome wins, in sequence order not arrival order", () => {
        const result = effectiveProgress(null, [
            submission({ sequence: 2, isCorrect: false }),
            submission({ sequence: 1, isCorrect: true }),
        ]);
        expect(result.progress?.last_correct).toBe(false);
        expect(result.progress?.times_correct).toBe(1);
        expect(result.progress?.solved).toBe(true);
    });

    test("the frozen base object is never mutated", () => {
        effectiveProgress(base, [submission({ sequence: 1, isCorrect: true })]);
        expect(base.times_seen).toBe(3);
    });
});

describe("effective debrief", () => {
    const baseDebrief: ProblemDebrief = {
        user_id: "u",
        problem_id: 101,
        bottleneck: "missed_insight",
        takeaway: "Use Vieta",
        requeue_after: "2026-08-19T00:00:00.000Z",
        requeue_reason: "missed",
        bookmarked: false,
        last_debriefed_at: "2026-08-14T00:00:00.000Z",
        created_at: "2026-08-14T00:00:00.000Z",
        updated_at: "2026-08-14T00:00:00.000Z",
    };

    test("folds bookmark, schedule, and notes overrides independently", () => {
        const folded = effectiveDebrief("u", 101, baseDebrief, [
            {
                canonicalId: 101,
                axis: "bookmark",
                sequence: 1,
                updatedAt: "2026-08-15T00:00:00.000Z",
                bookmarked: true,
            },
            {
                canonicalId: 101,
                axis: "schedule",
                sequence: 2,
                updatedAt: "2026-08-16T00:00:00.000Z",
                requeueAfter: null,
                requeueReason: null,
            },
        ]);
        expect(folded?.bookmarked).toBe(true);
        expect(folded?.requeue_after).toBeNull();
        expect(folded?.requeue_reason).toBeNull();
        // Notes from base are preserved untouched.
        expect(folded?.bottleneck).toBe("missed_insight");
        expect(folded?.takeaway).toBe("Use Vieta");
    });

    test("creates a new debrief when base is null", () => {
        const folded = effectiveDebrief("u", 101, null, [
            {
                canonicalId: 101,
                axis: "notes",
                sequence: 3,
                updatedAt: "2026-08-16T00:00:00.000Z",
                bottleneck: "algebra_slip",
                takeaway: "Check sign",
                lastDebriefedAt: "2026-08-16T00:00:00.000Z",
            },
        ]);
        expect(folded?.bottleneck).toBe("algebra_slip");
        expect(folded?.takeaway).toBe("Check sign");
        expect(folded?.bookmarked).toBe(false);
    });
});

describe("prior activity", () => {
    test("is factual only", () => {
        expect(hasPriorActivity({ ...base, times_seen: 0 })).toBe(false);
        expect(hasPriorActivity(null)).toBe(false);
        expect(hasPriorActivity(base)).toBe(true);
    });
});
