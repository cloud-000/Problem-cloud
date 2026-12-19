import { describe, expect, test } from "bun:test";
import type { ProblemFact } from "./facts";
import { renderProblem } from "./render";
import { TRUNCATION_NOTE } from "../prompt";

const problem: ProblemFact = {
    kind: "problem",
    id: 42,
    statement: "What is $6\\cdot 7$?",
    answer: { kind: "multiple-choice", options: ["40", "41", "42", "43"], correctIndex: 2 },
    warnings: [],
};

const freeResponse: ProblemFact = {
    ...problem,
    statement: "Compute the remainder when $7^{100}$ is divided by 13.",
    answer: { kind: "short-value", value: "9" },
};

describe("typed context rendering", () => {
    test("problem scope contains the statement, choices, and answer key", () => {
        const rendered = renderProblem(problem);
        expect(rendered).toContain("What is $6\\cdot 7$?");
        expect(rendered).toContain("C. 42");
        expect(rendered.startsWith("## Problem")).toBe(true);
        expect(rendered).not.toContain("Problem 42");
    });

    test("a multiple-choice answer is named by its letter", () => {
        expect(renderProblem(problem)).toContain("Answer key: C");
        expect(renderProblem(problem)).not.toContain("Answer key: 42");
    });

    test("a free-response answer is the value and never a choice", () => {
        const rendered = renderProblem(freeResponse);
        expect(rendered).toContain("Compute the remainder");
        expect(rendered).toContain("Answer key: 9");
        expect(rendered).not.toContain("A. 9");
    });

    test("an active test is never sent the answer key at all", () => {
        for (const fact of [problem, freeResponse]) {
            const rendered = renderProblem(fact, "test-locked");
            expect(rendered).not.toContain("Answer key:");
        }
        expect(renderProblem(freeResponse, "test-locked")).toBe(
            `## Problem\n${freeResponse.statement}`,
        );
        expect(renderProblem(problem, "test-locked")).toContain("C. 42");
    });

    test("an unknown answer renders no answer field", () => {
        expect(
            renderProblem({
                ...problem,
                answer: { kind: "multiple-choice", options: ["40", "41"], correctIndex: null },
            }),
        ).not.toContain("Answer key:");
    });

    test("a statement-only problem renders no options or key", () => {
        expect(renderProblem({ ...problem, answer: { kind: "statement-only" } })).toBe(
            `## Problem\n${problem.statement}`,
        );
    });

    test("oversized choices stay identifiable and truncate visibly", () => {
        const detail = "detail ".repeat(300);
        const rendered = renderProblem({
            ...problem,
            answer: {
                kind: "multiple-choice",
                options: [
                    `Alpha ${detail}`,
                    `Beta ${detail}`,
                    `Gamma ${detail}`,
                    `Delta ${detail}`,
                    `Epsilon ${detail}`,
                ],
                correctIndex: null,
            },
        });

        expect(rendered).toContain("A. Alpha");
        expect(rendered).toContain("B. Beta");
        expect(rendered).toContain("C. Gamma");
        expect(rendered).toContain("D. Delta");
        expect(rendered).toContain("E. Epsilon");
        expect(rendered).toContain(TRUNCATION_NOTE);
    });

    test("degraded warnings are made explicit to the model", () => {
        const rendered = renderProblem({
            ...problem,
            warnings: [
                {
                    code: "missing",
                    message: "Some problem context is no longer available.",
                },
            ],
        });
        expect(rendered).toContain("no longer available");
    });
});
