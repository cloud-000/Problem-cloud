/**
 * Conversation tiers.
 *
 * A tier is decided by *where the Coach is used* — general assistance vs. anchored
 * problem work — never by a user-facing toggle. Kept as a pure module so the rules
 * stay unit-testable on their own.
 */

/**
 * - `assist` — the side panel and `/coach` page. Persisted when saving is on, never
 *   auto-resumed: each open starts fresh and history is one click away.
 * - `work` — coaching anchored to a problem (Practice inline, Test Results review,
 *   Library "Ask"). Persisted when saving is on and resumable by anchor.
 */
export type CoachTier = "assist" | "work";

/**
 * Where the Coach is currently being shown.
 *
 * `page` is the `/coach` route — the side panel's full-screen twin. Both are
 * unanchored and join the `assist` family; `inline` is anchored to a problem (`work`).
 */
export type CoachPresentation = "panel" | "inline" | "page";

const PRESENTATION_TIER: Record<CoachPresentation, CoachTier> = {
    panel: "assist",
    inline: "work",
    page: "assist",
};

export function tierForPresentation(presentation: CoachPresentation): CoachTier {
    return PRESENTATION_TIER[presentation];
}

/** Whether a thread of this tier is eligible for database persistence (when saving is enabled). */
export function tierPersists(_tier: CoachTier): boolean {
    return true;
}

/**
 * The values `ai_conversations.kind` may take in the database.
 */
export type CoachThreadKind = CoachTier;

export const COACH_THREAD_KINDS = ["work", "assist"] as const satisfies readonly CoachThreadKind[];

/** The `kind` a tier is stored under. */
export function threadKindFor(tier: CoachTier): CoachThreadKind {
    return tier;
}

/**
 * Once a thread is anchored (`work`), it stays `work` until reset; an `assist`
 * thread stays `assist` (starting practice opens a new `work` thread rather than
 * reclassifying an existing `assist` thread).
 */
export function promoteTier(current: CoachTier, _target: CoachTier): CoachTier {
    return current;
}
