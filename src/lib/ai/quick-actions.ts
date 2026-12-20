import type { AIChatQuickAction } from "#lib/components/ai-chat/index.js";
import { HINT_LADDER } from "./hints";
import type { CoachQuickAction } from "./types";

/**
 * The problem-surface actions that are *not* hints, kept separate because the trainer
 * composes them with a ladder rung of its own (`hintQuickAction`) rather than with the
 * flat hint below. Splitting them is what stops the trainer from growing a second
 * hand-written copy of "Check my approach".
 */
export const PROBLEM_SUPPORT_ACTIONS: readonly CoachQuickAction[] = [
    {
        id: "approach",
        label: "Check my approach",
        prompt: "Here is my approach so far — tell me whether it can work, without solving it for me:\n\n",
        mode: "prefill",
        icon: "checklist",
    },
    {
        id: "explain",
        label: "Explain this",
        prompt: "Explain what this problem is asking and which ideas may be relevant, without giving away the solution.",
        icon: "help",
    },
];

/**
 * Post-submission / test-review actions when the student has already answered or revealed
 * the solution and wants to understand it rather than receive pre-solve nudges.
 */
export const PROBLEM_REVIEW_ACTIONS: readonly CoachQuickAction[] = [
    {
        id: "explain-solution",
        label: "Explain the solution",
        prompt: "Walk me through a clear solution step by step and explain the key insight that makes it work.",
        icon: "book_5",
    },
    {
        id: "debug-attempt",
        label: "Where did I go wrong?",
        prompt: "Here is what I tried — help me see where my reasoning went wrong:\n\n",
        mode: "prefill",
        icon: "checklist",
    },
    {
        id: "takeaway",
        label: "Key takeaway",
        prompt: "What is the main technique or pattern to remember from this problem so I recognize it next time?",
        icon: "lightbulb",
    },
];

/**
 * What a surface with a problem in front of it offers — the library's ask-about-this
 * action, and any Coach presentation that is looking at a problem without tracking a
 * hint level of its own.
 *
 * Shared for the same reason as the fallback set below: these lived inline in both
 * surfaces and had already drifted apart in the wording of "Explain this", which is the
 * kind of difference nobody notices until the two are read side by side.
 */
export const PROBLEM_QUICK_ACTIONS: readonly CoachQuickAction[] = [
    // The ladder's shallowest rung, so a surface that offers one flat hint asks for
    // exactly what the trainer's first press asks for. Only the trainer tracks a
    // level, so everywhere else this is where the ladder both starts and ends.
    {
        id: "hint",
        label: HINT_LADDER[0].escalatingLabel,
        prompt: HINT_LADDER[0].prompt,
        icon: "lightbulb",
    },
    ...PROBLEM_SUPPORT_ACTIONS,
];

/**
 * What an unanchored Coach offers when the surface it is shown on registered no
 * quick actions of its own — the panel and the `/coach` page, both of which open
 * onto nothing in particular. Kept honest about what Coach actually has access to:
 * general math tutoring without pretending to read progress or search the catalog.
 */
export const COACH_FALLBACK_QUICK_ACTIONS: readonly AIChatQuickAction[] = [
    {
        id: "concept",
        label: "Explain a concept or theorem",
        prompt: "Explain this competition math concept with an example:\n\n",
        mode: "prefill",
        icon: "book_5",
    },
    {
        id: "technique",
        label: "Walk through a technique",
        prompt: "Walk me through a common competition math problem-solving technique and when to recognize it.",
        icon: "route",
    },
    {
        id: "check-proof",
        label: "Check my proof or solution",
        prompt: "Check my solution for gaps or mistakes:\n\n",
        mode: "prefill",
        icon: "checklist",
    },
];

const CANNED_PROMPT_DISPLAY = new Map<string, string>([
    ...HINT_LADDER.map((rung) => [rung.prompt.trim(), rung.displayLabel] as const),
    [
        "Explain what this problem is asking and which ideas may be relevant, without giving away the solution.",
        "Explain what this problem is asking",
    ],
    [
        "Walk me through a clear solution step by step and explain the key insight that makes it work.",
        "Explain the solution",
    ],
    [
        "What is the main technique or pattern to remember from this problem so I recognize it next time?",
        "What is the key takeaway from this problem?",
    ],
    [
        "Walk me through a common competition math problem-solving technique and when to recognize it.",
        "Walk through a competition math technique",
    ],
]);

/**
 * Maps canned quick-action / hint-ladder rubric prompts back to concise, natural
 * labels for chat bubbles and conversation titles while leaving the full instruction
 * intact on the wire to the model.
 */
export function displayPromptFor(text: string): string {
    const trimmed = text.trim();
    return CANNED_PROMPT_DISPLAY.get(trimmed) ?? trimmed;
}
