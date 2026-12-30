import type { AIChatQuickAction } from "#lib/components/ai-chat/index.js";
import { LEGACY_HINT_PROMPT_LABELS, adaptiveHintAction } from "./hints";
import type { CoachQuickAction } from "./types";

/**
 * Non-hint pre-submission actions for a problem surface, kept separate so Practice
 * can compose them alongside `adaptiveHintAction(...)`.
 */
export const PROBLEM_SUPPORT_ACTIONS: readonly CoachQuickAction[] = [
    {
        id: "approach",
        label: "Check my approach",
        prompt: "Here is my approach so far — is this a good direction, or is there a cleaner way?\n\n",
        mode: "prefill",
        icon: "checklist",
    },
    {
        id: "explain",
        label: "Explain the problem",
        prompt: "Break down what this problem is asking and what structure stands out.",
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
        prompt: "Walk me through a clean solution from first principles and highlight the key insight.",
        icon: "book_5",
    },
    {
        id: "debug-attempt",
        label: "Where did I go wrong?",
        prompt: "Here is what I tried — where did my reasoning go wrong?\n\n",
        mode: "prefill",
        icon: "checklist",
    },
    {
        id: "takeaway",
        label: "Key takeaway",
        prompt: "What is the main pattern or idea to remember from this problem for next time?",
        icon: "lightbulb",
    },
];

/**
 * Default actions for a surface anchored to a problem before submission
 * (e.g. Library's Ask action or any surface without its own live hint state).
 */
export const PROBLEM_QUICK_ACTIONS: readonly CoachQuickAction[] = [
    adaptiveHintAction(false),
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
        prompt: "Walk me through a useful competition math technique and when to recognize it.",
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

const LEGACY_PROMPT_DISPLAY = new Map<string, string>([
    ...LEGACY_HINT_PROMPT_LABELS.map(([prompt, label]) => [prompt.trim(), label] as const),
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
 * Maps legacy stored rubric/canned prompts from older conversations back to
 * concise labels for chat bubbles and conversation titles. Current prompts are
 * already short and natural, so they pass through unchanged.
 */
export function displayPromptFor(text: string): string {
    const trimmed = text.trim();
    return LEGACY_PROMPT_DISPLAY.get(trimmed) ?? trimmed;
}
