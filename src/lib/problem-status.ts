export type ProblemStatus = "unseen" | "needs_work" | "in_review" | "mastered";

export const PROBLEM_STATUS_LABELS: Record<ProblemStatus, string> = {
    unseen: "Unseen",
    needs_work: "Needs work",
    in_review: "In review",
    mastered: "Mastered",
};

type ProgressStatusInput = {
    times_seen: number;
    times_correct: number;
    last_correct: boolean | null;
    solved?: boolean | null;
};

type ReviewStatusInput = {
    requeue_after?: string | null;
};

/**
 * Single derived problem status shared by Coverage Grid, Library, Practice,
 * and Progress. Computed solely from factual attempts + active review queue.
 */
export function deriveProblemStatus(
    progress: ProgressStatusInput | null | undefined,
    debrief?: ReviewStatusInput | null,
): ProblemStatus {
    if (!progress || progress.times_seen === 0) return "unseen";
    const solved = Boolean(progress.solved || progress.times_correct > 0);
    if (!solved || progress.last_correct === false) return "needs_work";
    if (debrief?.requeue_after != null) return "in_review";
    return "mastered";
}
