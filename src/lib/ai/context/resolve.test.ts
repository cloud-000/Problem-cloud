import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { ContextSnapshot } from "./facts";
import type { Policy } from "./policy";
import type { NormalizedAIMessage } from "../types";
import { toProviderMessages } from "../providers/messages";
import { ELISION, FIELD, TAG } from "../prompt";
import {
    AIContextResolutionError,
    compileContextFrames,
    HISTORY_CONTEXT_MAX_CHARS,
    resolveFacts,
} from "./resolve";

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
): SupabaseClient<Database> {
    return {
        from(table: string) {
            calls.push(table);
            let id: number | undefined;
            let columns: string[];
            const chain = {
                select: (projection: string) => {
                    columns = projection.split(", ");
                    return chain;
                },
                eq: (_column: string, value: number) => {
                    id = value;
                    return chain;
                },
                maybeSingle: () => {
                    if (id !== undefined) requestedIds.push(id);
                    const row = rows.find((entry) => (entry as { id?: number }).id === id);
                    const data = row
                        ? Object.fromEntries(Object.entries(row).filter(([key]) => columns.includes(key)))
                        : null;
                    return Promise.resolve({ data });
                },
            };
            return chain;
        },
    } as unknown as SupabaseClient<Database>;
}

const snapshot = (id: number, policy: Policy = "coaching"): ContextSnapshot => ({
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
            { ...problem(1, "Proof statement", ["legacy value", "stale option"], 0), response_kind: "proof", answer_status: "known" },
            { ...problem(2, "MCQ statement", ["First option", "Second option"], 1), response_kind: "mcq", answer_status: "source_missing" },
            { ...problem(3, "Estimation statement", ["estimate key"], 0), response_kind: "estimation", answer_status: "known" },
            { ...problem(4, "Short-answer statement", ["ambiguous key", "leftover option"], 0), response_kind: "short_answer", answer_status: "known" },
            problem(5, "Legacy short answer", ["legacy key"], 0),
            { ...problem(6, "Malformed key", ["fractional index"], 0.5), response_kind: "short_answer", answer_status: "known" },
        ];
        const historical = rows.filter(({ id }) => id !== 3)
            .map(({ id }) => user(`Turn ${id}`, snapshot(id)));
        const compiled = await compileContextFrames(stubSupabase(rows), historical, snapshot(3));
        const messages = toProviderMessages(compiled.history, "Can you give me a hint?", "Coach", compiled.renderedContext);
        const text = messages.map(({ content }) => content).join("\n");

        expect(text).toContain("Proof statement");
        expect(text).toContain("A. First option");
        expect(text).toContain("B. Second option");
        expect(text).toContain("Answer: estimate key");
        expect(text).toContain("Answer: legacy key");
        for (const hidden of ["legacy value", "stale option", "Answer: B", "ambiguous key", "leftover option", "fractional index"]) {
            expect(text).not.toContain(hidden);
        }

        const locked = await compileContextFrames(stubSupabase(rows), historical, snapshot(3, "test-locked"));
        const lockedMessages = toProviderMessages(locked.history, "Can you give me a hint?", "Coach", locked.renderedContext);
        const lockedText = lockedMessages.map(({ content }) => content).join("\n");
        expect(lockedText).toContain("B. Second option");
        expect(lockedText).not.toContain("Answer:");
        expect(lockedText).not.toContain("estimate key");
        expect(lockedText).not.toContain("legacy key");
        expect(lockedMessages.at(-1)?.content).toBe("Can you give me a hint?");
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
                    maybeSingle: () =>
                        Promise.resolve({ data: null, error: { message: "database offline" } }),
                };
                return chain;
            },
        } as unknown as SupabaseClient<Database>;
        expect(resolveFacts(failing, [{ kind: "problem", id: 42 }])).rejects.toBeInstanceOf(
            AIContextResolutionError,
        );
    });

    test("pins an unchanged scope to the turn that opened it, never to the current prompt", async () => {
        const calls: string[] = [];
        const result = await compileContextFrames(
            stubSupabase([problem(42)], calls),
            [user("one", snapshot(42)), user("two", snapshot(42))],
            snapshot(42),
        );

        expect(result.history[0]?.renderedContext).toContain("Statement 42");
        expect(result.history[1]?.renderedContext).toBeUndefined();
        // The student's newest words are the last thing the model reads. A problem
        // restated just above them gets answered instead of the question.
        expect(result.renderedContext).toBe("");
        expect(occurrences(allContext(result), "Statement 42")).toBe(1);
        expect(calls).toEqual(["problems"]);
    });

    test("opens an epoch at the current prompt when the scope is new", async () => {
        const result = await compileContextFrames(
            stubSupabase([problem(42)]),
            [],
            snapshot(42),
        );

        expect(result.renderedContext).toContain("Statement 42");
    });

    test("keeps the shared prefix byte-identical as a thread grows", async () => {
        // The whole point of pinning: a frame that slid forward each turn rewrote the
        // prefix of every request, so no provider could cache it and the replayed
        // transcript stopped matching the one the model actually answered.
        const first = await compileContextFrames(stubSupabase([problem(42)]), [], snapshot(42));
        const second = await compileContextFrames(
            stubSupabase([problem(42)]),
            [user("one", snapshot(42)), answer("A1")],
            snapshot(42),
        );

        const asSent = toProviderMessages([], "one", "SYSTEM", first.renderedContext);
        const asReplayed = toProviderMessages(second.history, "two", "SYSTEM", second.renderedContext);
        expect(asReplayed[1]).toEqual(asSent[1]);
        expect(asReplayed.at(-1)?.content).toBe("two");
    });

    test("compares scope epochs by refs even when two problems render identically", async () => {
        const identical = "The visible statement is identical.";
        const result = await compileContextFrames(
            stubSupabase([
                problem(7, identical, ["Same choice"]),
                problem(42, identical, ["Same choice"]),
            ]),
            [user("older", snapshot(7)), user("current-epoch", snapshot(42))],
            snapshot(42),
        );

        // Each epoch stays where it opened: the older problem on its turn, the newer one
        // on the turn that switched to it.
        expect(result.history[0]?.renderedContext).toContain(identical);
        expect(result.history[1]?.renderedContext).toContain(identical);
        expect(result.renderedContext).toBe("");
        expect(occurrences(allContext(result), identical)).toBe(2);
    });

    test("keeps historical attachments beside their owning turns", async () => {
        const attached = withSelection(42, "The student selected choice B.");
        const result = await compileContextFrames(
            stubSupabase([problem(42)]),
            [user("plain", snapshot(42)), user("attached", attached)],
            snapshot(42),
        );

        expect(result.history[0]?.renderedContext).toContain("Statement 42");
        expect(result.history[1]?.renderedContext).toContain("The student selected choice B.");
        expect(result.history[1]?.renderedContext).not.toContain("Statement 42");
        expect(result.renderedContext).toBe("");
    });

    test("never budgets away a current-turn attachment", async () => {
        const longStatement = "A clause outside math. $x^2+y^2=z^2$. ".repeat(400);
        const current = withSelection(42, "CURRENT-SELECTION " + "work ".repeat(1_000));
        const result = await compileContextFrames(
            stubSupabase([problem(42, longStatement, ["Alpha", "Beta", "Gamma"])]),
            [user("earlier", snapshot(42))],
            current,
        );

        // The scope is pinned back at the turn that opened it; only the explicit
        // selection belongs to the current turn, and it is never budgeted away.
        expect(result.history[0]?.renderedContext).toContain(`[${TAG.problem}]`);
        expect(result.renderedContext).toContain("CURRENT-SELECTION");
        expect(result.renderedContext).toContain(`[${TAG.selection}]`);
        expect(result.renderedContext).toContain(ELISION.text);
    });

    test("three 3,990-character attachments cannot displace the active problem", async () => {
        const selection = (label: string) => `${label} ${label[0].repeat(3_989 - label.length)}`;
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

        expect(result.history[1]?.renderedContext).toContain("Statement 42");
        expect(result.renderedContext).toContain("CURRENT");
        expect(result.history[1]?.renderedContext).toContain("FIRST");
        expect(result.history[2]?.renderedContext).toContain("SECOND");
        expect(occurrences(contexts, "Statement 42")).toBe(1);
        expect(occurrences(contexts, "Statement 7")).toBe(0);
        expect(contexts.some((context) => context.includes(ELISION.text))).toBe(true);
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

        expect(result.renderedContext).toContain(ELISION.statement);
        expect(result.renderedContext).toContain("A. Alpha");
        expect(result.renderedContext).toContain("B. Beta");
        expect(result.renderedContext).toContain("C. Gamma");
        expect(result.renderedContext).toContain("D. Delta");
        expect(result.renderedContext).toContain("E. Epsilon");
        expect((result.renderedContext.match(/\$/g)?.length ?? 0) % 2).toBe(0);
    });

    test("bounds history before resolving and rebases the first retained old scope", async () => {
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
        expect(result.renderedContext).toContain("Statement 99");
        expect(requestedIds).not.toContain(7);
    });

    test("resolves the answer key into the frame", async () => {
        const result = await compileContextFrames(
            stubSupabase([problem(42, "Statement 42", ["Alpha", "Beta", "Gamma"], 1)]),
            [],
            snapshot(42),
        );

        expect(result.renderedContext).toContain(`${FIELD.answer}: B`);
    });

    test("a test lock strips the answer from every frame, not just the newest", async () => {
        // The live policy governs the whole request. A turn taken while coaching sits in
        // the transcript with its own snapshot, and replaying that turn's policy would
        // carry the answer key straight into a locked request.
        const locked = await compileContextFrames(
            stubSupabase([problem(42, "Statement 42", ["Alpha", "Beta", "Gamma"], 1)]),
            [user("before-the-lock", snapshot(42, "coaching"))],
            snapshot(42, "test-locked"),
        );

        const contexts = allContext(locked);
        expect(contexts.some((context) => context.includes("Statement 42"))).toBe(true);
        expect(contexts.some((context) => context.includes(FIELD.answer))).toBe(false);
    });
});
