import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { coachToolsForScope, createCoachToolExecutor, GET_OFFICIAL_SOLUTIONS_TOOL } from "./tools";

interface FakeProblemRow {
    id: number;
    official_solutions: string[] | null;
    choices: string[] | null;
    answer_index: number | null;
    response_kind: string | null;
    answer_status: string | null;
}

function fakeSupabase(rows: Record<number, FakeProblemRow | null>, options?: { error?: unknown }) {
    const queriedIds: number[] = [];
    const client = {
        from(table: string) {
            if (table !== "problems") throw new Error(`unexpected table ${table}`);
            return {
                select(_columns: string) {
                    return {
                        eq(column: string, value: number) {
                            if (column !== "id") throw new Error(`unexpected column ${column}`);
                            queriedIds.push(value);
                            return {
                                async maybeSingle() {
                                    if (options?.error) return { data: null, error: options.error };
                                    return { data: rows[value] ?? null, error: null };
                                },
                            };
                        },
                    };
                },
            };
        },
    } as unknown as SupabaseClient<Database>;

    return { client, queriedIds };
}

describe("coachToolsForScope", () => {
    test("returns empty array when no problem is in scope", () => {
        expect(coachToolsForScope([])).toEqual([]);
        expect(
            coachToolsForScope([
                { kind: "test", id: 1 },
                { kind: "series", id: 2 },
            ]),
        ).toEqual([]);
    });

    test("returns get_official_solutions when a problem is in scope", () => {
        expect(coachToolsForScope([{ kind: "problem", id: 42 }])).toEqual([GET_OFFICIAL_SOLUTIONS_TOOL]);
        expect(
            coachToolsForScope([
                { kind: "test", id: 1 },
                { kind: "problem", id: 99 },
            ]),
        ).toEqual([GET_OFFICIAL_SOLUTIONS_TOOL]);
    });
});

describe("createCoachToolExecutor", () => {
    test("fetches official solutions and MCQ answer key for an in-scope problem", async () => {
        const { client, queriedIds } = fakeSupabase({
            42: {
                id: 42,
                official_solutions: [
                    "First solution: factor $x^2 - 1$.",
                    "Second solution: test values.",
                    "Third ignored.",
                ],
                choices: ["1", "2", "3", "4", "5"],
                answer_index: 2,
                response_kind: "mcq",
                answer_status: "known",
            },
        });
        const execute = createCoachToolExecutor(client, [{ kind: "problem", id: 42 }]);

        const out = await execute({
            toolName: "get_official_solutions",
            args: { problem_id: 42 },
        });

        expect(queriedIds).toEqual([42]);
        expect(out.summary).toBe("Checked reference solution");
        expect(out.result).toMatchObject({
            problem_id: 42,
            answer_key: "C (3)",
            solutions: ["First solution: factor $x^2 - 1$.", "Second solution: test values."],
        });
        expect((out.result as { note: string }).note).toContain("Private teacher reference");
    });

    test("formats short-answer key and omits non-comparable answer keys", async () => {
        const { client } = fakeSupabase({
            10: {
                id: 10,
                official_solutions: ["Compute $12 \\times 12 = 144$."],
                choices: ["144"],
                answer_index: 0,
                response_kind: "short_answer",
                answer_status: "known",
            },
            11: {
                id: 11,
                official_solutions: ["Proof by induction."],
                choices: null,
                answer_index: null,
                response_kind: "proof",
                answer_status: "not_applicable",
            },
        });
        const execute = createCoachToolExecutor(client, [
            { kind: "problem", id: 10 },
            { kind: "problem", id: 11 },
        ]);

        const shortOut = await execute({ toolName: "get_official_solutions", args: { problem_id: 10 } });
        expect((shortOut.result as { answer_key: string | null }).answer_key).toBe("144");

        const proofOut = await execute({ toolName: "get_official_solutions", args: { problem_id: 11 } });
        expect((proofOut.result as { answer_key: string | null }).answer_key).toBeNull();
    });

    test("strictly rejects out-of-scope problem IDs without querying Supabase", async () => {
        const { client, queriedIds } = fakeSupabase({
            99: {
                id: 99,
                official_solutions: ["Secret solution"],
                choices: ["42"],
                answer_index: 0,
                response_kind: "short_answer",
                answer_status: "known",
            },
        });
        const execute = createCoachToolExecutor(client, [{ kind: "problem", id: 42 }]);

        const out = await execute({
            toolName: "get_official_solutions",
            args: { problem_id: 99 },
        });

        expect(queriedIds).toEqual([]);
        expect(out.result).toEqual({ error: "Problem 99 is not in the active scope." });
    });

    test("rejects invalid problem_id values without querying Supabase", async () => {
        const { client, queriedIds } = fakeSupabase({});
        const execute = createCoachToolExecutor(client, [{ kind: "problem", id: 42 }]);

        const badFloat = await execute({ toolName: "get_official_solutions", args: { problem_id: 42.5 } });
        const badString = await execute({ toolName: "get_official_solutions", args: { problem_id: "42" } });
        const badNegative = await execute({ toolName: "get_official_solutions", args: { problem_id: -1 } });

        expect(queriedIds).toEqual([]);
        expect(badFloat.result).toEqual({ error: "problem_id must be a positive integer." });
        expect(badString.result).toEqual({ error: "problem_id must be a positive integer." });
        expect(badNegative.result).toEqual({ error: "problem_id must be a positive integer." });
    });

    test("truncates long official solutions to stay within the 4,500-char budget", async () => {
        const longA = "Step A ".repeat(600);
        const longB = "Step B ".repeat(600);
        const { client } = fakeSupabase({
            42: {
                id: 42,
                official_solutions: [longA, longB],
                choices: ["10"],
                answer_index: 0,
                response_kind: "short_answer",
                answer_status: "known",
            },
        });
        const execute = createCoachToolExecutor(client, [{ kind: "problem", id: 42 }]);

        const out = await execute({ toolName: "get_official_solutions", args: { problem_id: 42 } });
        const solutions = (out.result as { solutions: string[] }).solutions;
        const totalChars = solutions.reduce((sum, entry) => sum + entry.length, 0);

        expect(solutions).toHaveLength(2);
        expect(totalChars).toBeLessThanOrEqual(4_500);
        expect(solutions[0]).toContain("... (truncated)");
        expect(solutions[1]).toContain("... (truncated)");
    });

    test("returns empty solutions note when none are stored", async () => {
        const { client } = fakeSupabase({
            42: {
                id: 42,
                official_solutions: ["   ", ""],
                choices: null,
                answer_index: null,
                response_kind: "proof",
                answer_status: "not_applicable",
            },
        });
        const execute = createCoachToolExecutor(client, [{ kind: "problem", id: 42 }]);

        const out = await execute({ toolName: "get_official_solutions", args: { problem_id: 42 } });
        expect(out).toEqual({
            result: {
                problem_id: 42,
                solutions: [],
                note: "No official solution stored for this problem.",
            },
            summary: "Checked reference solution (none available)",
        });
    });

    test("returns empty solutions note when row is missing", async () => {
        const { client } = fakeSupabase({});
        const execute = createCoachToolExecutor(client, [{ kind: "problem", id: 42 }]);

        const out = await execute({ toolName: "get_official_solutions", args: { problem_id: 42 } });
        expect(out).toEqual({
            result: {
                problem_id: 42,
                solutions: [],
                note: "No official solution stored for this problem.",
            },
            summary: "Checked reference solution (none available)",
        });
    });

    test("rejects unknown tool names", async () => {
        const { client, queriedIds } = fakeSupabase({});
        const execute = createCoachToolExecutor(client, [{ kind: "problem", id: 42 }]);

        const out = await execute({ toolName: "drop_tables", args: { problem_id: 42 } });
        expect(queriedIds).toEqual([]);
        expect(out.result).toEqual({ error: "Unknown tool: drop_tables" });
    });
});
