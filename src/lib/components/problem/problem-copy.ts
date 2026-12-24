import { formatProblemText, isMultipleChoice } from "#lib/utils.js";
import { resolveResponseKind } from "#lib/problem-response.js";

const CHOICE_LABELS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export interface CopyableProblem {
    statement?: string | null;
    choices?: string[] | null;
    response_kind?: unknown;
}

function formatChoiceValue(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.includes("$")) return trimmed;
    return `$${trimmed}$`;
}

/**
 * Formats a problem as copy-ready text (statement + MCQ choices, no title).
 *
 * Choices are included only when the problem is actually multiple-choice:
 * single-element `choices` holds the answer key for free-response problems
 * and must never be appended. Any trailing AoPS `\textbf{(A)}...` block is
 * stripped before appending formatted choices so options are never duplicated.
 */
export function formatProblemForCopy(problem: CopyableProblem): string {
    const rawStatement = (problem.statement ?? "").trim();
    const isMcq =
        resolveResponseKind({
            response_kind: problem.response_kind,
            choices: problem.choices,
        }) === "mcq" && isMultipleChoice(problem.choices);

    if (!isMcq || !problem.choices) {
        return rawStatement;
    }

    const statement = formatProblemText(rawStatement, true).trim();
    const choiceLines = problem.choices.map((choice, index) => {
        const label = CHOICE_LABELS[index] ?? String(index + 1);
        const value = formatChoiceValue(choice);
        return value ? `(${label}) ${value}` : `(${label})`;
    });

    if (!statement) return choiceLines.join("\n");
    return `${statement}\n\n${choiceLines.join("\n")}`;
}
