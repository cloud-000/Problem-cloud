/**
 * Snapshot plus overlay equals effective state (Offline v2).
 *
 * ```text
 * downloaded server snapshot (problem_progress + problem_debriefs)
 *           +
 * pending local submissions and Review v1 debrief mutations
 *           =
 * effective offline state
 * ```
 *
 * The downloaded personal state is a frozen base and is never edited in place.
 * Everything a query reads is derived by folding unacknowledged local work over
 * it in `sequence` order, so one sync response can replace the base wholesale
 * and have every overlapping package agree immediately.
 */

import type { Bottleneck, ProblemDebrief, RequeueReason } from "#lib/debrief.js";
import type { ProblemProgress } from "#lib/progress.js";
import type { DebriefOverrideAxis } from "./schema";
import type { LocalSubmission, UUID } from "./types";

export type EffectiveProgress = {
    progress: ProblemProgress | null;
    /** True once any unsynced local submission has folded into `progress`. */
    provisional: boolean;
};

export type DebriefOverride = {
    canonicalId: number;
    axis: DebriefOverrideAxis;
    sequence: number;
    updatedAt: string;
    bookmarked?: boolean;
    requeueAfter?: string | null;
    requeueReason?: RequeueReason | null;
    bottleneck?: Bottleneck | null;
    takeaway?: string | null;
    lastDebriefedAt?: string | null;
};

function blankProgress(): ProblemProgress {
    return {
        times_seen: 0,
        times_correct: 0,
        times_reviewed: 0,
        times_skipped: 0,
        last_correct: null,
        last_reviewed_at: null,
        last_submission_at: null,
        solved: false,
    };
}

/**
 * Fold one canonical's pending submissions over its frozen factual base.
 */
export function effectiveProgress(
    base: ProblemProgress | null,
    submissions: LocalSubmission[],
): EffectiveProgress {
    if (submissions.length === 0) {
        return { progress: base, provisional: false };
    }

    const progress: ProblemProgress = base ? { ...base } : blankProgress();

    for (const submission of [...submissions].sort((a, b) => a.sequence - b.sequence)) {
        progress.times_seen += 1;
        progress.last_submission_at = submission.occurredAt;
        if (submission.skipped) {
            progress.times_skipped += 1;
            continue;
        }
        if (submission.isCorrect === null) continue;
        progress.times_reviewed += 1;
        progress.last_reviewed_at = submission.occurredAt;
        progress.last_correct = submission.isCorrect;
        if (submission.isCorrect) progress.times_correct += 1;
    }

    progress.solved = progress.times_correct > 0;

    return { progress, provisional: true };
}

/**
 * Fold pending Review v1 debrief mutations (bookmark, schedule/graduate, notes)
 * over the frozen `problem_debriefs` base row in sequence order.
 */
export function effectiveDebrief(
    userId: UUID,
    canonicalId: number,
    base: ProblemDebrief | null,
    overrides: DebriefOverride[],
): ProblemDebrief | null {
    if (overrides.length === 0) return base;

    const sorted = [...overrides].sort((a, b) => a.sequence - b.sequence);
    const firstStamp = sorted[0]!.updatedAt;
    const debrief: ProblemDebrief = base
        ? { ...base }
        : {
              user_id: userId,
              problem_id: canonicalId,
              bottleneck: null,
              takeaway: null,
              requeue_after: null,
              requeue_reason: null,
              bookmarked: false,
              last_debriefed_at: null,
              created_at: firstStamp,
              updated_at: firstStamp,
          };

    for (const override of sorted) {
        if (override.axis === "bookmark" && override.bookmarked !== undefined) {
            debrief.bookmarked = override.bookmarked;
        } else if (override.axis === "schedule") {
            debrief.requeue_after = override.requeueAfter ?? null;
            debrief.requeue_reason = override.requeueAfter ? (override.requeueReason ?? "manual") : null;
        } else if (override.axis === "notes") {
            debrief.bottleneck = override.bottleneck ?? null;
            debrief.takeaway = override.takeaway?.trim() || null;
            debrief.last_debriefed_at = override.lastDebriefedAt ?? override.updatedAt;
        }
        debrief.updated_at = override.updatedAt;
    }

    return debrief;
}

/** Group items by canonical id. */
export function groupByCanonical<T extends { canonicalId: number }>(items: T[]): Map<number, T[]> {
    const map = new Map<number, T[]>();
    for (const item of items) {
        const list = map.get(item.canonicalId);
        if (list) list.push(item);
        else map.set(item.canonicalId, [item]);
    }
    return map;
}

/** Whether a canonical has any factual activity (`times_seen > 0`). */
export function hasPriorActivity(progress: ProblemProgress | null): boolean {
    return (progress?.times_seen ?? 0) > 0;
}
