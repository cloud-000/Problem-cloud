import type { AIChatQuickAction } from "#lib/components/ai-chat/index.js";

/**
 * Adaptive hint helpers for AI Coach.
 *
 * Hints are ordinary conversational requests whose wording matches what appears in
 * the student's chat bubble. Coach uses the active solving policy and conversation
 * history to calibrate how much more to reveal rather than walking a locked rubric.
 */
export const HINT_ACTION_ID = "hint";
export const FIRST_HINT_PROMPT = "Give me a small hint to get unstuck.";
export const NEXT_HINT_PROMPT = "Give me another hint, a little more specific than the last one.";

/**
 * Quick-action chip for requesting a hint in a live conversation.
 * Switches from an initial nudge to a follow-up hint once Coach has replied.
 */
export function adaptiveHintAction(hasAssistantReply: boolean): AIChatQuickAction {
    if (hasAssistantReply) {
        return {
            id: HINT_ACTION_ID,
            label: "Another hint",
            prompt: NEXT_HINT_PROMPT,
            icon: "lightbulb",
        };
    }
    return {
        id: HINT_ACTION_ID,
        label: "Give me a hint",
        prompt: FIRST_HINT_PROMPT,
        icon: "lightbulb",
    };
}

/** Recognizes the adaptive hint quick action so surfaces can route it through `takeHint()`. */
export function isHintActionId(id: string): boolean {
    return id === HINT_ACTION_ID;
}

/**
 * Historical rubric prompts from the retired 4-rung hint ladder mapped to short
 * display labels so saved conversations in Postgres still render cleanly.
 */
export const LEGACY_HINT_PROMPT_LABELS: ReadonlyArray<readonly [string, string]> = [
    [
        "Point me at the one thing in this problem I should be noticing — a structure, a constraint, a quantity worth naming. Do not tell me what to do with it, and do not name a technique yet.",
        "Give me a nudge",
    ],
    [
        "Name the technique or idea this problem is built around and say in one or two sentences why it fits here. Do not apply it or set anything up — I want to try that part myself.",
        "Give me a strategy hint",
    ],
    [
        "Work out just the first concrete step for me — set it up and carry it out — then stop and tell me what I should be doing next without doing it. Do not continue past that step.",
        "Show me the first step",
    ],
    [
        "Walk me through this problem step by step. Explain the reasoning behind each step rather than just the algebra, and pause at the points where I could have found the next step myself.",
        "Walk me through it",
    ],
];
