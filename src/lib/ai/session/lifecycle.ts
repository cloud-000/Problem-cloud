import type { CoachResumeOffer, WorkThreadSummary } from "../types";

/**
 * Work-thread lifecycle.
 *
 * Deliberately a pure, isolated module: the rule is expected to change. Everything
 * that decides whether a thread is offered back to the user, or released from its
 * anchor, lives here and nowhere else.
 */

/** What the trainer knows about the anchor the thread was opened for. */
export interface WorkAnchorState {
    /** A graded submission or revealed-solution closeout was recorded for this sitting. */
    submitted: boolean;
    /** Legacy/timed-test skip flag when a sitting is explicitly closed as skipped (Practice v2 Skip keeps work open without submitting). */
    skipped: boolean;
    /** The student has moved off the anchor (another problem, or left the trainer). */
    leftAnchor: boolean;
    /** `now - last_active_at`, in milliseconds. */
    idleMs: number;
}

/** How long an unconcluded thread stays offerable. Tuning knob, not a rule. */
export const WORK_STALE_AFTER_MS = 12 * 60 * 60 * 1000;

/**
 * Has the work this thread was opened for concluded?
 *
 * Two things read this: when the row releases its anchor slot (`workRetirable`), and how
 * the resume prompt is worded — returning to a finished sitting is a *review* of what you
 * struggled with, not a continuation of work in progress.
 *
 * `skipped` is retained for flows where skipping closes a sitting, whereas Practice v2
 * Skip keeps the draft open without submitting (`submitted` and `skipped` stay false).
 *
 * `revealed` deliberately has no say here — showing the answer is a *solution-access*
 * gate (`get_solution`), not the end of the sitting; a student who reveals and
 * then asks "why?" is exactly who this thread is for.
 */
export function workConcluded(state: WorkAnchorState): boolean {
    return state.submitted || state.skipped;
}

/**
 * May the thread be offered back if the user returns to the anchor? Drives the prompt.
 *
 * **Conclusion deliberately has no say (revised 2026-08-06).** It used to suppress the
 * offer, on the reasoning that a finished sitting starts clean — but the chat about a
 * problem you just got wrong is the one you most want back, and "what was I struggling
 * with here?" is the whole reason the thread was worth keeping. A concluded thread is
 * offered exactly like an unconcluded one; only the prompt's wording differs, which is
 * what `workConcluded` now decides.
 *
 * Staleness is therefore the only rule left, and it is the one that matters: the root
 * practice session never ends, so without a cutoff the trainer would ask "continue or
 * start new?" over a week-old conversation the student has entirely forgotten.
 */
export function workResumable(state: WorkAnchorState): boolean {
    return state.idleMs < WORK_STALE_AFTER_MS;
}

/**
 * When the row releases its anchor slot. Retired ≠ deleted: it stays in history, and it
 * is still offered back on a return visit — retiring only means it is no longer the
 * *live* thread for this anchor, so the next sitting is free to start its own.
 *
 * Concluded ≠ retired, on purpose: submitting a wrong answer is the moment a student
 * most wants to ask "why?", so the thread stays live and writable while they remain on
 * the problem, and is retired only once they move on.
 */
export function workRetirable(state: WorkAnchorState): boolean {
    return workConcluded(state) && state.leftAnchor;
}

/**
 * How long a thread has been idle, for the staleness cutoff. An unreadable timestamp
 * counts as infinitely idle so its thread is never offered back.
 */
export function idleSince(lastActiveAt: string, now = Date.now()): number {
    const parsed = Date.parse(lastActiveAt);
    return Number.isFinite(parsed) ? Math.max(0, now - parsed) : Number.POSITIVE_INFINITY;
}

export type WorkThreadOfferDecision =
    | { action: "offer"; offer: CoachResumeOffer }
    | { action: "retire"; conversationId: string };

/**
 * Decides whether a work thread found at an anchor should be offered back to the
 * student or retired so a fresh sitting can take the anchor slot.
 */
export function evaluateWorkThreadOffer(
    existing: WorkThreadSummary,
    state: Pick<WorkAnchorState, "submitted" | "skipped">,
    now = Date.now(),
): WorkThreadOfferDecision {
    const lifecycle: WorkAnchorState = {
        ...state,
        leftAnchor: false,
        idleMs: idleSince(existing.lastActiveAt, now),
    };
    if (workResumable(lifecycle)) {
        return {
            action: "offer",
            offer: { ...existing, concluded: workConcluded(lifecycle) },
        };
    }
    return { action: "retire", conversationId: existing.id };
}
