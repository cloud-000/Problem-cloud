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
 * The values `ai_conversations.kind` may take in the database.
 */
export type CoachThreadKind = CoachTier;

export const COACH_THREAD_KINDS = ["work", "assist"] as const satisfies readonly CoachThreadKind[];
