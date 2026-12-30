import type { Policy } from "./context/policy";
import type { ContextDiagramImage, ProblemFact, ResolvedFact, SeriesFact, TestFact } from "./context/facts";
import { truncate } from "./context/fit";
import { extractProblemMedia } from "./context/media";

/**
 * Model-facing system prompt and context formatting.
 *
 * Kept plain and direct: active context (problem, test, series) is rendered as
 * ordinary Markdown sections inside the system message so user turns remain
 * strictly what the student typed.
 */

export const NOTICE = {
    unavailable: (what: string) => `${what} is no longer available; treat references to it as degraded context.`,
    problemUnavailable: "Problem content unavailable.",
    statementUnavailable: "Problem statement unavailable.",
    unavailableTest: "Unavailable test",
    unavailableSeries: "Unavailable series",
} as const;

export const TRUNCATION_NOTE = "... (truncated)";

const MAX_PREAMBLE_CHARS = 1_200;
const MAX_UPSTREAM_CHARS = 800;
const MAX_TOTAL_UPSTREAM_CHARS = 1_200;
const MAX_STATEMENT_CHARS = 3_200;
const MAX_CHOICE_CHARS = 300;
const MAX_ASY_CHARS = 2_400;
const MAX_SELECTION_CHARS = 2_000;

const choiceLetter = (index: number): string => String.fromCharCode(65 + index);

export interface FormattedProblemWithMedia {
    text: string;
    images: ContextDiagramImage[];
    nextIndex: number;
}

export function formatProblemWithMedia(
    fact: ProblemFact,
    _policy: Policy = "solving",
    startIndex = 1,
): FormattedProblemWithMedia {
    const media = extractProblemMedia(fact, startIndex);
    const lines: string[] = ["## Problem", `Problem ID: ${fact.id}`];

    if (media.contextBlocks.length > 0) {
        const preambleText = media.contextBlocks
            .map((block) => (block.title ? `**${block.title}**\n${block.prose}` : block.prose))
            .join("\n\n");
        lines.push("### Round context", truncate(preambleText, MAX_PREAMBLE_CHARS, TRUNCATION_NOTE));
    }

    if (media.upstreamProblems.length > 0) {
        const perUpstreamBudget = Math.max(
            300,
            Math.min(MAX_UPSTREAM_CHARS, Math.floor(MAX_TOTAL_UPSTREAM_CHARS / media.upstreamProblems.length)),
        );
        for (const upstream of media.upstreamProblems) {
            lines.push(
                `### Upstream problem #${upstream.number}`,
                truncate(upstream.prose, perUpstreamBudget, TRUNCATION_NOTE),
            );
            if (upstream.answer) {
                lines.push(`Official answer: ${upstream.answer}`);
            }
        }
    }

    lines.push(truncate(media.statementProse, MAX_STATEMENT_CHARS, TRUNCATION_NOTE));

    if (fact.answer.kind === "multiple-choice") {
        lines.push(
            ...fact.answer.options.map(
                (choice, index) => `${choiceLetter(index)}. ${truncate(choice, MAX_CHOICE_CHARS, TRUNCATION_NOTE)}`,
            ),
        );
    }

    if (fact.responseKind === "proof" || fact.responseKind === "construction") {
        lines.push(`Format: ${fact.responseKind} (no single short answer key)`);
    }

    if (fact.answer.kind === "short-value") {
        lines.push(`Answer key: ${fact.answer.value}`);
    } else if (fact.answer.kind === "multiple-choice" && fact.answer.correctIndex != null) {
        lines.push(`Answer key: ${choiceLetter(fact.answer.correctIndex)}`);
    }

    if (fact.hasOfficialSolutions) {
        lines.push("Official solutions available: yes");
    }

    for (const warning of fact.warnings) {
        lines.push(`Note: ${warning.message}`);
    }

    if (media.asyBlocks.length > 0) {
        const asySource = media.asyBlocks.map((block) => `[Diagram ${block.index}]\n${block.code}`).join("\n\n");
        lines.push("### Diagram source (private reference)", truncate(asySource, MAX_ASY_CHARS, TRUNCATION_NOTE));
    }

    return {
        text: lines.join("\n"),
        images: media.images,
        nextIndex: media.nextIndex,
    };
}

export function formatProblem(fact: ProblemFact, policy: Policy = "solving"): string {
    return formatProblemWithMedia(fact, policy, 1).text;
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

const BASE_SYSTEM_PROMPT_LINES = [
    "You are ProblemCloud Coach, a competition math tutor helping students with AMC, AIME, and Olympiad-style problems.",
    "",
    "- First principles before named theorems: explain the concrete counting, algebraic, or geometric mechanism first. Only mention a theorem name (such as Burnside's Lemma, LTE, or Power of a Point) afterward as an optional label, never as a black box.",
    '- Be direct, concise, and mathematically accurate: skip filler openers (like "Great question!") and do not restate the problem. Say when you are unsure instead of guessing.',
    "- Render math in LaTeX using `$...$` for inline math and `$$...$$` for display math only — never `\\(...\\)` or `\\[...\\]`.",
    "- Private reference discipline: if an answer key, diagram source, or problem ID is included below, use it silently to verify your own math and check the student's work. Never mention Asymptote source code, internal IDs, or private reference labels to the student.",
];

const TOOL_GUIDANCE_LINE =
    "- Reference solutions tool: when `Official solutions available: yes` appears below, you may silently call `get_official_solutions` with the problem's `Problem ID` to judge whether a student's path is bashy versus clean, verify a subtle step, craft a sharp hint, or walk through a solution. Never quote or dump the solution unasked while the student is still solving.";

const POLICY_GUIDANCE: Record<Policy, string> = {
    solving:
        "Mode: solving. The student has NOT solved this problem yet. Never reveal or compute the final answer and do not write a full solution unless they explicitly ask for the full solution. For hints, stop after giving one small, concrete nudge; if they ask for another hint, escalate one step deeper from what is already in the conversation. When they share work or an approach, directly tell them (1) whether the direction works and if there is a cleaner, less bashy angle, and (2) any specific mistake in what they wrote — then stop so they can finish.",
    reviewing:
        "Mode: reviewing. The student has already submitted or revealed this problem. Answer directly: diagnose where their reasoning went wrong, explain a clean solution from first principles, compare approaches, and highlight the key transferable insight.",
    assist: "Mode: assist. The student is asking a general math or study question without an active problem. Answer directly from first principles and rely only on problem or test details actually provided here.",
};

export interface BuildSystemMessageOptions {
    /** Include tool-calling instructions only when Coach tools are actually attached for the model. */
    toolsEnabled?: boolean;
}

export function buildSystemMessage(
    policy: Policy,
    activeContext = "",
    options: BuildSystemMessageOptions = {},
): string {
    const base = options.toolsEnabled
        ? [...BASE_SYSTEM_PROMPT_LINES, TOOL_GUIDANCE_LINE].join("\n")
        : BASE_SYSTEM_PROMPT_LINES.join("\n");
    const parts = [base];
    // Place mode/anti-spoiler guidance *after* the problem context so smaller models
    // read the hard stop rule last (recency bias) rather than ending on the answer key.
    if (activeContext.trim()) parts.push(activeContext.trim());
    parts.push(POLICY_GUIDANCE[policy]);
    return parts.join("\n\n");
}
