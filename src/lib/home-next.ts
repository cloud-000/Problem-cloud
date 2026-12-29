/**
 * What Home puts in front of the student, and why.
 *
 * One decision produces the primary card's three slots — current work, the
 * commitment (lead goal or a quiet invitation), and the single next action —
 * so the heading and the button cannot disagree. Ranking lives here rather
 * than in markup for the same reason `promote.ts` does: editorial policy
 * that sits inside a component rots the first time someone adds a card.
 *
 * An active timed session takes priority so the student can pick up right
 * where they left off (with both heading and Resume CTA targeting that
 * session). Otherwise, a lead goal owns both the heading and CTA; without a
 * goal, due review wins over ordinary practice.
 */

import { formatLevelRd, formatPlayerLevel } from "#lib/difficulty-scale.js";
import { playerRatingIsProvisional, type PlayerRating } from "#lib/library.js";
import { practiceActionLabel } from "#lib/goals/practice.js";
import type { Goal } from "#lib/goals/index.js";
import type { PromotedGoal } from "#lib/goals/promote.js";
import type { ProblemStateSummary } from "#lib/progress.js";

export type NextUpSessionDraft = {
    answered: number;
    total: number;
    remainingMs: number | null;
    hasActivity: boolean;
};

export type NextUpSession = {
    id: number;
    name: string | null;
    times_seen: number;
    times_correct: number;
    last_submission_at: string | null;
    draft?: NextUpSessionDraft | null;
};

export type NextUpAction =
    | { kind: "continue_session"; label: string; sessionId: number }
    | { kind: "review_due"; label: string }
    | { kind: "start_practice"; label: string }
    | { kind: "goal_practice"; label: string; goal: Goal };

export type NextUpWork = {
    title: string;
    detail: string | null;
    lastActiveAt: string | null;
};

export type NextUpCommitment = { kind: "goal"; entry: PromotedGoal } | { kind: "invitation" } | { kind: "pending" };

export type NextUpDecision = {
    work: NextUpWork;
    commitment: NextUpCommitment;
    action: NextUpAction;
};

export type NextUpInput = {
    session: NextUpSession | null;
    reviewDue: number;
    leadGoal: PromotedGoal | null;
    goalsReady: boolean;
};

function plural(value: number, singular: string, pluralForm = `${singular}s`) {
    return value === 1 ? singular : pluralForm;
}

function sessionTitle(session: NextUpSession): string {
    const name = session.name?.trim();
    return name ? `Continue ${name}` : "Continue practice";
}

function formatDraftRemaining(remainingMs: number): string {
    if (remainingMs <= 0) return "Time up";
    if (remainingMs < 60_000) return "<1m left";
    const totalMinutes = Math.ceil(remainingMs / 60_000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0) {
        return minutes > 0 ? `${hours}h ${minutes}m left` : `${hours}h left`;
    }
    return `${totalMinutes}m left`;
}

function sessionDetail(session: NextUpSession): string {
    if (session.times_seen > 0) {
        return `${session.times_seen} ${plural(session.times_seen, "problem")} attempted · ${session.times_correct} correct`;
    }
    const draft = session.draft;
    if (draft && (draft.answered > 0 || draft.hasActivity)) {
        const remaining = draft.remainingMs != null ? formatDraftRemaining(draft.remainingMs) : null;
        const progress =
            draft.answered > 0 && draft.total > 0 ? `${draft.answered} of ${draft.total} answered` : "In progress";
        return remaining ? `${progress} · ${remaining}` : progress;
    }
    return "No problems attempted yet";
}

function workFromSession(session: NextUpSession | null): NextUpWork {
    if (session) {
        return {
            title: sessionTitle(session),
            detail: sessionDetail(session),
            lastActiveAt: session.last_submission_at,
        };
    }
    return { title: "Start practicing", detail: null, lastActiveAt: null };
}

function workFromGoal(entry: PromotedGoal): NextUpWork {
    const hasProgress = (entry.result?.currentValue ?? 0) > 0;
    return {
        title: hasProgress ? "Continue toward your goal" : "Work toward your goal",
        detail: null,
        lastActiveAt: null,
    };
}

function reviewWork(reviewDue: number): NextUpWork {
    return {
        title: `Review due (${reviewDue})`,
        detail: null,
        lastActiveAt: null,
    };
}

function reviewAction(): NextUpAction {
    return {
        kind: "review_due",
        label: "Open Review",
    };
}

function generalAction(reviewDue: number): NextUpAction {
    if (reviewDue > 0) return reviewAction();
    return { kind: "start_practice", label: "Start practice" };
}

function generalWork(reviewDue: number): NextUpWork {
    if (reviewDue > 0) return reviewWork(reviewDue);
    return workFromSession(null);
}

/**
 * The one Next up decision Home may render. `leadGoal` is the stable
 * destination from `primaryGoal` — urgency belongs on Needs attention, not here.
 */
export function decideNextUp(input: NextUpInput): NextUpDecision {
    const { session, reviewDue, leadGoal, goalsReady } = input;
    const commitment: NextUpCommitment = !goalsReady
        ? { kind: "pending" }
        : leadGoal
          ? { kind: "goal", entry: leadGoal }
          : { kind: "invitation" };

    if (session) {
        return {
            work: workFromSession(session),
            commitment,
            action: { kind: "continue_session", label: "Resume", sessionId: session.id },
        };
    }

    if (goalsReady && leadGoal) {
        return {
            work: workFromGoal(leadGoal),
            commitment,
            action: {
                kind: "goal_practice",
                label: practiceActionLabel(leadGoal.goal),
                goal: leadGoal.goal,
            },
        };
    }

    return {
        work: generalWork(reviewDue),
        commitment,
        action: generalAction(reviewDue),
    };
}

export type HomeProgressMetric = {
    key: "rating";
    label: string;
    value: string;
    caption: string | null;
};

export type HomeProgressInput = {
    summary: ProblemStateSummary | null;
    rating: PlayerRating | null;
};

/**
 * Compact Progress facts rendered alongside the Home training pulse.
 * Empty until the first graded submission; provisional ratings are omitted
 * rather than rendered as placeholders.
 */
export function homeProgressMetrics(input: HomeProgressInput): HomeProgressMetric[] {
    const attempted = input.summary?.attempted ?? 0;
    if (attempted <= 0) return [];

    const rating = input.rating;
    if (!rating || playerRatingIsProvisional(rating)) return [];

    return [
        {
            key: "rating",
            label: "Level",
            value: formatPlayerLevel(rating.rating),
            caption: `±${formatLevelRd(rating.rd)}`,
        },
    ];
}
