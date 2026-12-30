import { describe, expect, test } from "bun:test";
import {
    FIRST_HINT_PROMPT,
    HINT_ACTION_ID,
    LEGACY_HINT_PROMPT_LABELS,
    NEXT_HINT_PROMPT,
    adaptiveHintAction,
    isHintActionId,
} from "./hints";
import {
    COACH_FALLBACK_QUICK_ACTIONS,
    PROBLEM_QUICK_ACTIONS,
    PROBLEM_REVIEW_ACTIONS,
    PROBLEM_SUPPORT_ACTIONS,
    displayPromptFor,
} from "./quick-actions";

describe("adaptive hints", () => {
    test("adaptiveHintAction switches label and prompt once Coach has replied", () => {
        expect(adaptiveHintAction(false)).toEqual({
            id: HINT_ACTION_ID,
            label: "Give me a hint",
            prompt: FIRST_HINT_PROMPT,
            icon: "lightbulb",
        });

        expect(adaptiveHintAction(true)).toEqual({
            id: HINT_ACTION_ID,
            label: "Another hint",
            prompt: NEXT_HINT_PROMPT,
            icon: "lightbulb",
        });
    });

    test("isHintActionId matches only the adaptive hint action id", () => {
        expect(isHintActionId(HINT_ACTION_ID)).toBe(true);
        expect(isHintActionId("approach")).toBe(false);
        expect(isHintActionId("hint:nudge")).toBe(false);
        expect(isHintActionId("")).toBe(false);
    });

    test("legacy hint prompt labels preserve all 4 retired ladder prompts", () => {
        expect(LEGACY_HINT_PROMPT_LABELS).toHaveLength(4);
        for (const [prompt, label] of LEGACY_HINT_PROMPT_LABELS) {
            expect(displayPromptFor(prompt)).toBe(label);
            expect(displayPromptFor(`  ${prompt}  `)).toBe(label);
        }
    });
});

describe("shared quick actions", () => {
    test("PROBLEM_QUICK_ACTIONS composes the initial adaptive hint with support actions", () => {
        expect(PROBLEM_QUICK_ACTIONS[0]).toEqual(adaptiveHintAction(false));
        expect(PROBLEM_SUPPORT_ACTIONS.some((action) => isHintActionId(action.id))).toBe(false);
        expect(PROBLEM_QUICK_ACTIONS).toHaveLength(PROBLEM_SUPPORT_ACTIONS.length + 1);
    });

    test("Check my approach prefills the composer instead of sending an empty approach", () => {
        const approach = PROBLEM_SUPPORT_ACTIONS.find((action) => action.id === "approach");
        expect(approach?.mode).toBe("prefill");
    });

    test("review actions replace pre-solve hints after submission", () => {
        expect(PROBLEM_REVIEW_ACTIONS.some((action) => isHintActionId(action.id))).toBe(false);
        expect(PROBLEM_REVIEW_ACTIONS.find((action) => action.id === "debug-attempt")?.mode).toBe("prefill");
        expect(PROBLEM_REVIEW_ACTIONS.length).toBeGreaterThanOrEqual(3);
    });

    test("displayPromptFor maps legacy canned prompts while passing all new prompts through unchanged", () => {
        expect(
            displayPromptFor(
                "Explain what this problem is asking and which ideas may be relevant, without giving away the solution.",
            ),
        ).toBe("Explain what this problem is asking");
        expect(
            displayPromptFor(
                "Walk me through a clear solution step by step and explain the key insight that makes it work.",
            ),
        ).toBe("Explain the solution");
        expect(
            displayPromptFor(
                "What is the main technique or pattern to remember from this problem so I recognize it next time?",
            ),
        ).toBe("What is the key takeaway from this problem?");
        expect(
            displayPromptFor(
                "Walk me through a common competition math problem-solving technique and when to recognize it.",
            ),
        ).toBe("Walk through a competition math technique");

        for (const prompt of [
            FIRST_HINT_PROMPT,
            NEXT_HINT_PROMPT,
            ...PROBLEM_QUICK_ACTIONS.map((a) => a.prompt),
            ...PROBLEM_REVIEW_ACTIONS.map((a) => a.prompt),
            ...COACH_FALLBACK_QUICK_ACTIONS.map((a) => a.prompt),
            "How does Vieta jumping work?",
        ]) {
            expect(displayPromptFor(prompt)).toBe(prompt.trim());
        }
    });

    test("fallback quick actions stay within Coach capabilities", () => {
        expect(COACH_FALLBACK_QUICK_ACTIONS.length).toBeGreaterThan(0);
        for (const action of COACH_FALLBACK_QUICK_ACTIONS) {
            expect(action.label.toLowerCase()).not.toContain("progress");
            expect(action.label.toLowerCase()).not.toContain("find problems");
        }
    });
});
