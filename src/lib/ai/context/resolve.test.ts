import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { ContextSnapshot, ProblemFact } from "./facts";
import type { Policy } from "./policy";
import type { NormalizedAIMessage } from "../types";
import { buildProviderMessages } from "../providers/messages";
import { TRUNCATION_NOTE } from "../prompt";
import { MAX_CONTEXT_IMAGES } from "./media";
import { AIContextResolutionError, compileContextFrames, HISTORY_CONTEXT_MAX_CHARS, resolveFacts } from "./resolve";

function problem(
    id: number,
    statement = `Statement ${id}`,
    choices = [`Choice ${id}`],
    answer_index: number | null = null,
) {
    return { id, statement, choices, answer_index };
}

function stubSupabase(
    rows: unknown[],
    calls: string[] = [],
    requestedIds: number[] = [],
    extraTables: Record<string, unknown[]> = {},
): SupabaseClient<Database> {
    return {
        from(table: string) {
            calls.push(table);
            const tableRows = extraTables[table] ?? rows;
            const eqFilters: Array<[string, unknown]> = [];
            let columns: string[] = [];
            const project = (row: unknown) => {
                const entry = row as Record<string, unknown>;
                return Object.fromEntries(
                    Object.entries(entry).filter(([key]) =>
                        columns.some((col) => col === key || col.startsWith(`${key}(`)),
                    ),
                );
            };
            const applyFilters = () =>
                tableRows
                    .filter((entry) => {
                        const rec = entry as Record<string, unknown>;
                        return eqFilters.every(([col, val]) => rec[col] === val);
                    })
                    .map(project);

            const chain = {
                select: (projection: string) => {
                    columns = projection.split(", ");
                    return chain;
                },
                eq: (column: string, value: unknown) => {
                    eqFilters.push([column, value]);
                    return chain;
                },
                in: (_column: string, values: number[]) => {
                    requestedIds.push(...values);
                    const idSet = new Set(values);
                    const data = tableRows
                        .filter((entry) => idSet.has((entry as { id?: number }).id as number))
                        .map(project);
                    return Promise.resolve({ data, error: null });
                },
                maybeSingle: () => {
                    const idFilter = eqFilters.find(([col]) => col === "id");
                    if (typeof idFilter?.[1] === "number") requestedIds.push(idFilter[1]);
                    const filtered = applyFilters();
                    return Promise.resolve({ data: filtered[0] ?? null, error: null });
                },
                // Allows awaiting `.select(...).eq(...).eq(...)` directly like PostgrestFilterBuilder.
                then: (
                    onfulfilled?: (value: { data: unknown[]; error: null }) => unknown,
                    onrejected?: (reason: unknown) => unknown,
                ) => Promise.resolve({ data: applyFilters(), error: null }).then(onfulfilled, onrejected),
            };
            return chain;
        },
    } as unknown as SupabaseClient<Database>;
}

const snapshot = (id: number, policy: Policy = "solving"): ContextSnapshot => ({
    version: 2,
    policy,
    scope: [{ kind: "problem", id }],
    attachments: [],
});

function withSelection(id: number, text: string): ContextSnapshot {
    return {
        ...snapshot(id),
        attachments: [{ kind: "selection", text }],
    };
}

const user = (id: string, contextSnapshot: ContextSnapshot): NormalizedAIMessage => ({
    id,
    role: "user",
    parts: [{ type: "text", text: id }],
    status: "complete",
    createdAt: "2026-08-06T00:00:00.000Z",
    contextSnapshot,
});

const answer = (text: string): NormalizedAIMessage => ({
    id: text,
    role: "assistant",
    parts: [{ type: "text", text }],
    status: "complete",
    createdAt: "2026-08-06T00:00:00.000Z",
});

function allContext(result: Awaited<ReturnType<typeof compileContextFrames>>): string[] {
    return [
        result.systemContext,
        ...result.history.map((message) => message.renderedContext ?? ""),
        result.renderedContext,
    ];
}

function occurrences(values: string[], needle: string): number {
    return values.reduce((total, value) => total + value.split(needle).length - 1, 0);
}

describe("context frame compiler", () => {
    test("uses the recorded response kind and key status in the provider request", async () => {
        const rows = [
            {
                ...problem(1, "Proof statement", ["legacy value", "stale option"], 0),
                response_kind: "proof",
                answer_status: "known",
            },
            {
                ...problem(2, "MCQ statement", ["First option", "Second option"], 1),
                response_kind: "mcq",
                answer_status: "source_missing",
            },
            {
                ...problem(3, "Estimation statement", ["estimate key"], 0),
                response_kind: "estimation",
                answer_status: "known",
            },
            {
                ...problem(4, "Short-answer statement", ["ambiguous key", "leftover option"], 0),
                response_kind: "short_answer",
                answer_status: "known",
            },
            problem(5, "Legacy short answer", ["legacy key"], 0),
            {
                ...problem(6, "Malformed key", ["fractional index"], 0.5),
                response_kind: "short_answer",
                answer_status: "known",
            },
        ];
        const historical = rows.filter(({ id }) => id !== 3).map(({ id }) => user(`Turn ${id}`, snapshot(id)));
        const compiled = await compileContextFrames(stubSupabase(rows), historical, snapshot(3));
        const messages = buildProviderMessages({
            requestId: "r-1",
            model: "auto",
            message: "Can you give me a hint?",
            policy: "solving",
            systemContext: compiled.systemContext,
            renderedContext: compiled.renderedContext,
            history: compiled.history,
        });
        const text = messages.map(({ content }) => content).join("\n");

        expect(text).toContain("Proof statement");
        expect(text).toContain("Format: proof (no single short answer key)");
        expect(text).toContain("A. First option");
        expect(text).toContain("B. Second option");
        expect(text).toContain("Answer key: estimate key");
        expect(text).toContain("Answer key: legacy key");
        for (const hidden of [
            "legacy value",
            "stale option",
            "Answer key: B",
            "ambiguous key",
            "leftover option",
            "fractional index",
        ]) {
            expect(text).not.toContain(hidden);
        }

        const reviewing = await compileContextFrames(stubSupabase(rows), historical, snapshot(3, "reviewing"));
        const reviewingMessages = buildProviderMessages({
            requestId: "r-2",
            model: "auto",
            message: "Walk me through the solution.",
            policy: "reviewing",
            systemContext: reviewing.systemContext,
            renderedContext: reviewing.renderedContext,
            history: reviewing.history,
        });
        expect(reviewingMessages[0]?.content).toContain("Mode: reviewing.");
        expect(reviewingMessages[0]?.content).toContain("Estimation statement");
        expect(reviewingMessages.at(-1)?.content).toEndWith("Walk me through the solution.");
    });

    test("resolves complete problem packets: round preambles, relay upstream problems, official solutions, and ordered diagrams", async () => {
        const rows = [
            {
                id: 101,
                test_id: 77,
                n: 0,
                statement: "Anchor problem with ![Anchor fig](relay/anchor.png). Compute $x$.",
                choices: ["12"],
                answer_index: 0,
                response_kind: "short_answer",
                answer_status: "known",
                bundle_key: "relay-1",
                coupling_kind: "relay",
                official_solutions: ["   "],
                tests: {
                    name: "2024 Relay Round",
                    context_blocks: [
                        {
                            key: "intro",
                            title: "Relay Rules",
                            body: "Shared diagram ![Rules fig](relay/rules.png).",
                            applies_from_n: 0,
                            applies_to_n: 2,
                            bundle_key: null,
                        },
                        {
                            key: "later",
                            title: "Not Yet Active",
                            body: "Should not appear for n=1.",
                            applies_from_n: 5,
                            applies_to_n: null,
                            bundle_key: null,
                        },
                    ],
                },
            },
            {
                id: 102,
                test_id: 77,
                n: 1,
                statement:
                    "Let $T = \\text{TNYWR}$. Using [asy=https://cdn.example.com/step2.png]draw((0,0)--(1,1));[/asy], find $2T$.",
                choices: ["24"],
                answer_index: 0,
                response_kind: "short_answer",
                answer_status: "known",
                bundle_key: "relay-1",
                coupling_kind: "relay",
                official_solutions: ["Substitute $T=12$ to get $24$."],
                tests: {
                    name: "2024 Relay Round",
                    context_blocks: [
                        {
                            key: "intro",
                            title: "Relay Rules",
                            body: "Shared diagram ![Rules fig](relay/rules.png).",
                            applies_from_n: 0,
                            applies_to_n: 2,
                            bundle_key: null,
                        },
                        {
                            key: "later",
                            title: "Not Yet Active",
                            body: "Should not appear for n=1.",
                            applies_from_n: 5,
                            applies_to_n: null,
                            bundle_key: null,
                        },
                    ],
                },
            },
        ];

        const [fact] = await resolveFacts(stubSupabase(rows), [{ kind: "problem", id: 102 }]);
        expect(fact?.kind).toBe("problem");
        const problemFact = fact as ProblemFact;
        expect(problemFact.hasOfficialSolutions).toBe(true);
        expect(problemFact.contextBlocks).toEqual([
            { title: "Relay Rules", body: "Shared diagram ![Rules fig](relay/rules.png)." },
        ]);
        expect(problemFact.upstreamProblems).toEqual([
            {
                number: 1,
                statement: "Anchor problem with ![Anchor fig](relay/anchor.png). Compute $x$.",
                answer: "12",
            },
        ]);

        const compiled = await compileContextFrames(stubSupabase(rows), [], snapshot(102, "solving"));
        expect(compiled.systemContext).toContain("Problem ID: 102");
        expect(compiled.systemContext).toContain("### Round context");
        expect(compiled.systemContext).toContain("Shared diagram [Diagram 1: Rules fig].");
        expect(compiled.systemContext).toContain("### Upstream problem #1");
        expect(compiled.systemContext).toContain("Anchor problem with [Diagram 2: Anchor fig]. Compute $x$.");
        expect(compiled.systemContext).toContain("Official answer: 12");
        expect(compiled.systemContext).toContain("Using [Diagram 3], find $2T$.");
        expect(compiled.systemContext).toContain("Official solutions available: yes");
        expect(compiled.systemContext).not.toContain("get_official_solutions");
        expect(compiled.systemContext).toContain("### Diagram source (private reference)");
        expect(compiled.systemContext).toContain("[Diagram 3]\ndraw((0,0)--(1,1));");
        expect(compiled.systemContext).not.toContain("Not Yet Active");

        // Ordered contextImages match [Diagram 1], [Diagram 2], [Diagram 3] in exact reading order.
        expect(compiled.contextImages).toEqual([
            {
                index: 1,
                url: "https://cdn.jsdelivr.net/gh/cloud-000/Math-Images@main/relay/rules.png",
                alt: "Rules fig",
            },
            {
                index: 2,
                url: "https://cdn.jsdelivr.net/gh/cloud-000/Math-Images@main/relay/anchor.png",
                alt: "Anchor fig",
            },
            {
                index: 3,
                url: "https://cdn.example.com/step2.png",
            },
        ]);
    });

    test("caps active-scope contextImages at MAX_CONTEXT_IMAGES", async () => {
        const statement = Array.from(
            { length: 6 },
            (_, i) => `![Fig ${i + 1}](https://cdn.example.com/${i + 1}.png)`,
        ).join(" ");
        const compiled = await compileContextFrames(stubSupabase([problem(55, statement)]), [], snapshot(55));
        expect(compiled.contextImages).toHaveLength(MAX_CONTEXT_IMAGES);
        expect(compiled.contextImages.map((img) => img.index)).toEqual([1, 2, 3, 4]);
    });

    test("distinguishes a missing row from a resolver failure", async () => {
        const missing = await resolveFacts(stubSupabase([]), [{ kind: "problem", id: 42 }]);
        expect(missing[0]?.kind).toBe("problem");
        expect("warnings" in missing[0] && missing[0].warnings[0]?.code).toBe("missing");

        const failing = {
            from() {
                const chain = {
                    select: () => chain,
                    eq: () => chain,
                    in: () => Promise.resolve({ data: null, error: { message: "database offline" } }),
                    maybeSingle: () => Promise.resolve({ data: null, error: { message: "database offline" } }),
                };
                return chain;
            },
        } as unknown as SupabaseClient<Database>;
        await expect(resolveFacts(failing, [{ kind: "problem", id: 42 }])).rejects.toBeInstanceOf(
            AIContextResolutionError,
        );
    });

    test("batches multiple refs into one query per table while preserving order and missing warnings", async () => {
        const calls: string[] = [];
        const requestedIds: number[] = [];
        const client = stubSupabase([problem(2, "Second"), problem(1, "First")], calls, requestedIds, {
            tests: [
                { id: 10, name: "2024 AMC 10A", series: { name: "AMC 10" } },
                { id: 11, name: "2024 AMC 12A", series: { name: "AMC 12" } },
            ],
            series: [
                { id: 20, name: "AMC 10" },
                { id: 21, name: "AIME" },
            ],
        });

        const resolved = await resolveFacts(client, [
            { kind: "problem", id: 1 },
            { kind: "selection", text: "highlighted text" },
            { kind: "test", id: 11 },
            { kind: "problem", id: 999 },
            { kind: "series", id: 21 },
            { kind: "problem", id: 2 },
            { kind: "problem", id: 1 },
            { kind: "test", id: 10 },
            { kind: "series", id: 20 },
            { kind: "test", id: 888 },
            { kind: "series", id: 777 },
        ]);

        // At most one query per table regardless of ref count.
        expect(calls.sort()).toEqual(["problems", "series", "tests"]);
        // Duplicate IDs (problem 1) are only requested once.
        expect(requestedIds.filter((id) => id === 1)).toHaveLength(1);

        expect(resolved.map((fact) => fact.kind)).toEqual([
            "problem",
            "selection",
            "test",
            "problem",
            "series",
            "problem",
            "problem",
            "test",
            "series",
            "test",
            "series",
        ]);

        expect(resolved[0]).toMatchObject({ kind: "problem", id: 1, statement: "First", warnings: [] });
        expect(resolved[1]).toEqual({ kind: "selection", text: "highlighted text" });
        expect(resolved[2]).toMatchObject({
            kind: "test",
            id: 11,
            name: "2024 AMC 12A",
            series: "AMC 12",
            warnings: [],
        });
        expect(resolved[3]).toMatchObject({ kind: "problem", id: 999, warnings: [{ code: "missing" }] });
        expect(resolved[4]).toMatchObject({ kind: "series", id: 21, name: "AIME", warnings: [] });
        expect(resolved[5]).toMatchObject({ kind: "problem", id: 2, statement: "Second", warnings: [] });
        expect(resolved[6]).toMatchObject({ kind: "problem", id: 1, statement: "First", warnings: [] });
        expect(resolved[7]).toMatchObject({
            kind: "test",
            id: 10,
            name: "2024 AMC 10A",
            series: "AMC 10",
            warnings: [],
        });
        expect(resolved[8]).toMatchObject({ kind: "series", id: 20, name: "AMC 10", warnings: [] });
        expect(resolved[9]).toMatchObject({ kind: "test", id: 888, warnings: [{ code: "missing" }] });
        expect(resolved[10]).toMatchObject({ kind: "series", id: 777, warnings: [{ code: "missing" }] });
    });

    test("places the active scope in systemContext once and keeps user turns clean", async () => {
        const calls: string[] = [];
        const result = await compileContextFrames(
            stubSupabase([problem(42)], calls),
            [user("one", snapshot(42)), user("two", snapshot(42))],
            snapshot(42),
        );

        expect(result.systemContext).toContain("Statement 42");
        expect(result.contextImages).toEqual([]);
        expect(result.history[0]?.renderedContext).toBeUndefined();
        expect(result.history[1]?.renderedContext).toBeUndefined();
        expect(result.renderedContext).toBe("");
        expect(occurrences(allContext(result), "Statement 42")).toBe(1);
        expect(calls).toEqual(["problems"]);
    });

    test("keeps the shared prefix byte-identical as a single-problem thread grows", async () => {
        const first = await compileContextFrames(stubSupabase([problem(42)]), [], snapshot(42));
        const second = await compileContextFrames(
            stubSupabase([problem(42)]),
            [user("one", snapshot(42)), answer("A1")],
            snapshot(42),
        );

        const asSent = buildProviderMessages({
            requestId: "r-1",
            model: "auto",
            message: "one",
            policy: "solving",
            systemContext: first.systemContext,
            renderedContext: first.renderedContext,
            history: first.history,
        });
        const asReplayed = buildProviderMessages({
            requestId: "r-2",
            model: "auto",
            message: "two",
            policy: "solving",
            systemContext: second.systemContext,
            renderedContext: second.renderedContext,
            history: second.history,
        });
        expect(asReplayed[0]).toEqual(asSent[0]);
        expect(asReplayed[1]).toEqual(asSent[1]);
        expect(asReplayed.at(-1)?.content).toBe("two");
    });

    test("keeps superseded scopes on their opening historical turn", async () => {
        const result = await compileContextFrames(
            stubSupabase([problem(7, "Old statement"), problem(42, "New statement")]),
            [user("older", snapshot(7)), user("current-epoch", snapshot(42))],
            snapshot(42),
        );

        expect(result.systemContext).toContain("New statement");
        expect(result.history[0]?.renderedContext).toContain("Old statement");
        expect(result.history[1]?.renderedContext).toBeUndefined();
        expect(result.renderedContext).toBe("");
    });

    test("keeps historical attachments beside their owning turns", async () => {
        const attached = withSelection(42, "The student selected choice B.");
        const result = await compileContextFrames(
            stubSupabase([problem(42)]),
            [user("plain", snapshot(42)), user("attached", attached)],
            snapshot(42),
        );

        expect(result.systemContext).toContain("Statement 42");
        expect(result.history[0]?.renderedContext).toBeUndefined();
        expect(result.history[1]?.renderedContext).toContain("The student selected choice B.");
        expect(result.history[1]?.renderedContext).not.toContain("Statement 42");
        expect(result.renderedContext).toBe("");
    });

    test("never budgets away the active problem or current selection", async () => {
        const longStatement = "A clause outside math. $x^2+y^2=z^2$. ".repeat(400);
        const current = withSelection(42, "CURRENT-SELECTION " + "work ".repeat(1_000));
        const result = await compileContextFrames(
            stubSupabase([problem(42, longStatement, ["Alpha", "Beta", "Gamma"])]),
            [user("earlier", snapshot(42))],
            current,
        );

        expect(result.systemContext).toContain("## Problem");
        expect(result.renderedContext).toContain("CURRENT-SELECTION");
        expect(result.renderedContext).toContain("Selected text:");
        expect(result.renderedContext).toContain(TRUNCATION_NOTE);
    });

    test("total compiled context stays within budget", async () => {
        const selection = (label: string) => `${label} ${label[0].repeat(3_500)}`;
        const result = await compileContextFrames(
            stubSupabase([problem(7), problem(42)]),
            [
                user("old-scope", snapshot(7)),
                user("first", withSelection(42, selection("FIRST"))),
                user("second", withSelection(42, selection("SECOND"))),
            ],
            withSelection(42, selection("CURRENT")),
        );
        const contexts = allContext(result);

        expect(result.systemContext).toContain("Statement 42");
        expect(result.renderedContext).toContain("CURRENT");
        expect(contexts.reduce((total, context) => total + context.length, 0)).toBeLessThanOrEqual(
            HISTORY_CONTEXT_MAX_CHARS,
        );
    });

    test("long statements truncate visibly without dropping choices or splitting LaTeX", async () => {
        const statement = "A long clause followed by $x^2+y^2=z^2$. ".repeat(500);
        const result = await compileContextFrames(
            stubSupabase([problem(42, statement, ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"])]),
            [],
            snapshot(42),
        );

        expect(result.systemContext).toContain(TRUNCATION_NOTE);
        expect(result.systemContext).toContain("A. Alpha");
        expect(result.systemContext).toContain("B. Beta");
        expect(result.systemContext).toContain("C. Gamma");
        expect(result.systemContext).toContain("D. Delta");
        expect(result.systemContext).toContain("E. Epsilon");
        expect((result.systemContext.match(/\$/g)?.length ?? 0) % 2).toBe(0);
    });

    test("bounds history before resolving", async () => {
        const requestedIds: number[] = [];
        const history = [
            user("discarded", snapshot(7)),
            ...Array.from({ length: 20 }, (_, index) => user(`retained-${index}`, snapshot(42))),
        ];
        const result = await compileContextFrames(
            stubSupabase([problem(7), problem(42), problem(99)], [], requestedIds),
            history,
            snapshot(99),
        );

        expect(result.history).toHaveLength(20);
        expect(result.history[0]?.id).toBe("retained-0");
        expect(result.history[0]?.renderedContext).toContain("Statement 42");
        expect(result.systemContext).toContain("Statement 99");
        expect(requestedIds).not.toContain(7);
    });
});
