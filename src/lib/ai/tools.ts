import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { hasComparableAnswer, resolveResponseKind } from "#lib/problem-response.js";
import type { ScopeRef } from "./context/facts";
import { truncate } from "./context/fit";

export interface AICoachToolDefinition {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
}

export interface AICoachToolExecutionResult {
    result: unknown;
    summary: string;
}

export type AICoachToolExecutor = (call: {
    toolName: string;
    args: Record<string, unknown>;
}) => Promise<AICoachToolExecutionResult>;

export const GET_OFFICIAL_SOLUTIONS_TOOL: AICoachToolDefinition = {
    name: "get_official_solutions",
    description:
        "Fetch verified official solution(s) and answer key for a problem in active scope as private teacher reference. Use to verify your math, spot student mistakes, or craft accurate hints — never dump unasked while the student is still solving.",
    inputSchema: {
        type: "object",
        properties: {
            problem_id: {
                type: "integer",
                description: "The integer ID of the active problem in scope.",
            },
        },
        required: ["problem_id"],
        additionalProperties: false,
    },
};

const MAX_OFFICIAL_SOLUTIONS = 2;
const MAX_TOTAL_SOLUTION_CHARS = 4_500;
const SOLUTION_TRUNCATION_NOTE = "... (truncated)";

type ProblemSolutionRow = Pick<
    Database["public"]["Tables"]["problems"]["Row"],
    "id" | "official_solutions" | "choices" | "answer_index" | "response_kind" | "answer_status"
>;

/** Returns read-only Coach tools enabled for the active scope (empty when no problem is in scope). */
export function coachToolsForScope(scope: readonly ScopeRef[]): AICoachToolDefinition[] {
    return scope.some((ref) => ref.kind === "problem") ? [GET_OFFICIAL_SOLUTIONS_TOOL] : [];
}

function formatAnswerKey(row: ProblemSolutionRow): string | null {
    const kind = resolveResponseKind(row);
    const comparable = hasComparableAnswer({
        ...row,
        answer_status: row.answer_status ?? "known",
    });
    if (!comparable) return null;

    const choices = row.choices ?? [];
    if (kind === "mcq" && row.answer_index != null && choices[row.answer_index] !== undefined) {
        const letter = String.fromCharCode(65 + row.answer_index);
        const text = choices[row.answer_index]?.trim();
        return text ? `${letter} (${truncate(text, 200, "…")})` : letter;
    }
    if ((kind === "short_answer" || kind === "estimation") && choices.length === 1 && choices[0]?.trim()) {
        return choices[0].trim();
    }
    if (row.answer_index != null && choices[row.answer_index]?.trim()) {
        return choices[row.answer_index].trim();
    }
    return null;
}

function formatOfficialSolutions(raw: readonly string[] | null | undefined): string[] {
    const cleaned = (raw ?? [])
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
        .slice(0, MAX_OFFICIAL_SOLUTIONS);

    if (cleaned.length === 0) return [];
    if (cleaned.length === 1) {
        return [truncate(cleaned[0], MAX_TOTAL_SOLUTION_CHARS, SOLUTION_TRUNCATION_NOTE)];
    }

    const [first, second] = cleaned;
    if (first.length + second.length <= MAX_TOTAL_SOLUTION_CHARS) {
        return [first, second];
    }

    const half = Math.floor(MAX_TOTAL_SOLUTION_CHARS / 2);
    if (first.length <= half) {
        return [first, truncate(second, MAX_TOTAL_SOLUTION_CHARS - first.length, SOLUTION_TRUNCATION_NOTE)];
    }
    if (second.length <= half) {
        return [truncate(first, MAX_TOTAL_SOLUTION_CHARS - second.length, SOLUTION_TRUNCATION_NOTE), second];
    }
    return [
        truncate(first, half, SOLUTION_TRUNCATION_NOTE),
        truncate(second, MAX_TOTAL_SOLUTION_CHARS - half, SOLUTION_TRUNCATION_NOTE),
    ];
}

/**
 * Isomorphic Supabase executor for read-only Coach tools.
 * Strictly limits queries to problem IDs present in `scope` to prevent arbitrary DB probing.
 */
export function createCoachToolExecutor(
    supabase: SupabaseClient<Database>,
    scope: readonly ScopeRef[],
): AICoachToolExecutor {
    const allowedProblemIds = new Set<number>(
        scope
            .filter((ref): ref is Extract<ScopeRef, { kind: "problem" }> => ref.kind === "problem")
            .map((ref) => ref.id),
    );

    return async ({ toolName, args }) => {
        if (toolName !== GET_OFFICIAL_SOLUTIONS_TOOL.name) {
            return {
                result: { error: `Unknown tool: ${toolName}` },
                summary: `Unknown tool: ${toolName}`,
            };
        }

        const problemId = args.problem_id;
        if (typeof problemId !== "number" || !Number.isSafeInteger(problemId) || problemId <= 0) {
            return {
                result: { error: "problem_id must be a positive integer." },
                summary: "Invalid problem id",
            };
        }

        if (!allowedProblemIds.has(problemId)) {
            return {
                result: { error: `Problem ${problemId} is not in the active scope.` },
                summary: "Requested problem is outside scope",
            };
        }

        const { data, error } = await supabase
            .from("problems")
            .select("id, official_solutions, choices, answer_index, response_kind, answer_status")
            .eq("id", problemId)
            .maybeSingle();

        if (error) {
            return {
                result: { problem_id: problemId, error: "Failed to load official solutions." },
                summary: "Could not check reference solution",
            };
        }

        if (!data) {
            return {
                result: {
                    problem_id: problemId,
                    solutions: [],
                    note: "No official solution stored for this problem.",
                },
                summary: "Checked reference solution (none available)",
            };
        }

        const row = data as ProblemSolutionRow;
        const answerKey = formatAnswerKey(row);
        const solutions = formatOfficialSolutions(row.official_solutions);

        if (solutions.length === 0) {
            return {
                result: {
                    problem_id: problemId,
                    ...(answerKey !== null ? { answer_key: answerKey } : {}),
                    solutions: [],
                    note: "No official solution stored for this problem.",
                },
                summary: "Checked reference solution (none available)",
            };
        }

        return {
            result: {
                problem_id: problemId,
                answer_key: answerKey,
                solutions,
                note: "Private teacher reference: use to verify your math and guide the student; do not dump unasked while they are still solving.",
            },
            summary: "Checked reference solution",
        };
    };
}
