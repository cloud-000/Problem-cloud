import type { Policy } from "./context/policy";
import type { ProblemFact, ResolvedFact, SeriesFact, TestFact } from "./context/facts";
import { truncate } from "./context/fit";

/**
 * Model-facing system prompt and context formatting.
 *
 * Kept plain and direct: active context (problem, test, series) is rendered as
 * ordinary Markdown sections inside the system message so user turns remain
 * strictly what the student typed.
 */

export const NOTICE = {
    unavailable: (what: string) =>
        `${what} is no longer available; treat references to it as degraded context.`,
    problemUnavailable: "Problem content unavailable.",
    statementUnavailable: "Problem statement unavailable.",
    unavailableTest: "Unavailable test",
    unavailableSeries: "Unavailable series",
} as const;

export const TRUNCATION_NOTE = "... (truncated)";

const MAX_STATEMENT_CHARS = 3_200;
const MAX_CHOICE_CHARS = 300;
const MAX_SELECTION_CHARS = 2_000;

const choiceLetter = (index: number): string => String.fromCharCode(65 + index);

export function formatProblem(fact: ProblemFact, policy: Policy = "coaching"): string {
    const lines: string[] = [
        "## Problem",
        truncate(fact.statement, MAX_STATEMENT_CHARS, TRUNCATION_NOTE),
    ];

    if (fact.answer.kind === "multiple-choice") {
        lines.push(
            ...fact.answer.options.map(
                (choice, index) => `${choiceLetter(index)}. ${truncate(choice, MAX_CHOICE_CHARS, TRUNCATION_NOTE)}`,
            ),
        );
    }

    if (policy !== "test-locked") {
        if (fact.answer.kind === "short-value") {
            lines.push(`Answer key: ${fact.answer.value}`);
        } else if (fact.answer.kind === "multiple-choice" && fact.answer.correctIndex != null) {
            lines.push(`Answer key: ${choiceLetter(fact.answer.correctIndex)}`);
        }
    }

    for (const warning of fact.warnings) {
        lines.push(`Note: ${warning.message}`);
    }

    return lines.join("\n");
}

function formatTest(fact: TestFact): string {
    const lines = ["## Test", fact.name];
    if (fact.series) lines.push(`Series: ${fact.series}`);
    for (const warning of fact.warnings) lines.push(`Note: ${warning.message}`);
    return lines.join("\n");
}

function formatSeries(fact: SeriesFact): string {
    const lines = ["## Series", fact.name];
    for (const warning of fact.warnings) lines.push(`Note: ${warning.message}`);
    return lines.join("\n");
}

export function formatFact(fact: ResolvedFact, policy: Policy): string {
    switch (fact.kind) {
        case "problem":
            return formatProblem(fact, policy);
        case "test":
            return formatTest(fact);
        case "series":
            return formatSeries(fact);
        case "selection":
            return `Selected text:\n> ${truncate(fact.text, MAX_SELECTION_CHARS, TRUNCATION_NOTE).replace(/\n/g, "\n> ")}`;
    }
}

export function formatUserTurn(studentText: string, turnContext = ""): string {
    if (!turnContext) return studentText;
    return `${turnContext}\n\n${studentText}`;
}

const BASE_SYSTEM_PROMPT = [
    "You are ProblemCloud Coach, a competition math tutor helping students with AMC, AIME, and Olympiad-style problems.",
    "",
    "- Give concrete, genuinely helpful hints and guide the student step by step rather than dumping a full solution unasked. If they explicitly ask for a full solution or walkthrough, work through it clearly and completely.",
    "- Engage directly with whatever the student writes: if they share work or an answer, verify their reasoning clearly and help them fix mistakes or take the next step.",
    "- If an answer key is included below, use it to double-check your own math and verify the student's work. Do not give away the final answer unasked.",
    "- Render math in LaTeX ($...$ inline, $$...$$ display). Be clear, concise, and mathematically accurate; say when you are unsure instead of guessing.",
].join("\n");

const POLICY_GUIDANCE: Record<Policy, string> = {
    coaching:
        "The student is actively working on this problem. Meet them where they are and help them make real progress.",
    "test-locked":
        "The student is in an active test. Do not solve the problem, do not reveal or confirm the answer, and do not narrow down answer choices. Only clarify wording or discuss high-level strategy.",
    assist:
        "The student is planning, reviewing, or asking a general question. Answer directly and use only the problem or test details actually provided here.",
};

export function buildSystemMessage(policy: Policy, activeContext = ""): string {
    const parts = [BASE_SYSTEM_PROMPT, POLICY_GUIDANCE[policy]];
    if (activeContext.trim()) parts.push(activeContext.trim());
    return parts.join("\n\n");
}
