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
    test("problem scope contains Problem ID, statement, choices, and answer key", () => {
        const rendered = renderProblem(problem);
        expect(rendered.startsWith("## Problem\nProblem ID: 42")).toBe(true);
        expect(rendered).toContain("What is $6\\cdot 7$?");
        expect(rendered).toContain("C. 42");
        expect(rendered).toContain("Answer key: C");
        expect(rendered).not.toContain("Answer key: 42");
    });

    test("a free-response answer is the value and never a choice", () => {
        const rendered = renderProblem(freeResponse);
        expect(rendered).toContain("Compute the remainder");
        expect(rendered).toContain("Answer key: 9");
        expect(rendered).not.toContain("A. 9");
    });

    test("proof and construction problems note that there is no single short answer key", () => {
        const proof = renderProblem({
            ...problem,
            answer: { kind: "statement-only" },
            responseKind: "proof",
        });
        expect(proof).toContain("Format: proof (no single short answer key)");
        expect(proof).not.toContain("Answer key:");

        const construction = renderProblem({
            ...problem,
            answer: { kind: "statement-only" },
            responseKind: "construction",
        });
        expect(construction).toContain("Format: construction (no single short answer key)");
    });

    test("advertises official solutions availability without leaking tool syntax to toolless models", () => {
        const rendered = renderProblem({
            ...problem,
            hasOfficialSolutions: true,
        });
        expect(rendered).toContain("Official solutions available: yes");
        expect(rendered).not.toContain("get_official_solutions");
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
            `## Problem\nProblem ID: 42\n${problem.statement}`,
        );
    });

    test("renders round context blocks and upstream problems with continuous diagram numbering", () => {
        const rendered = renderProblem({
            ...freeResponse,
            contextBlocks: [{ title: "Power Round Rules", body: "Refer to ![Setup](power/setup.png)." }],
            upstreamProblems: [
                {
                    number: 1,
                    statement: "Let $T$ be the area of [asy]draw((0,0)--(1,1));[/asy].",
                    answer: "5",
                },
            ],
            statement: "Using $T$ from problem 1, inspect [asy=https://cdn.example.com/p2.png]dot((0,0));[/asy].",
        });

        expect(rendered).toContain("### Round context");
        expect(rendered).toContain("**Power Round Rules**");
        expect(rendered).toContain("Refer to [Diagram 1: Setup].");
        expect(rendered).toContain("### Upstream problem #1");
        expect(rendered).toContain("Let $T$ be the area of [Diagram 2].");
        expect(rendered).toContain("Official answer: 5");
        expect(rendered).toContain("Using $T$ from problem 1, inspect [Diagram 3].");
        expect(rendered).toContain("### Diagram source (private reference)");
        expect(rendered).toContain("[Diagram 2]\ndraw((0,0)--(1,1));");
        expect(rendered).toContain("[Diagram 3]\ndot((0,0));");
    });

    test("oversized [asy] blocks never truncate statement prose or MCQ choices", () => {
        const hugeAsy = "draw((0,0)--(1,1));\n".repeat(400);
        const rendered = renderProblem({
            ...problem,
            statement: `[asy=https://cdn.example.com/big.png]\n${hugeAsy}[/asy]\nFind the area of triangle $ABC$.`,
            hasOfficialSolutions: true,
        });

        expect(rendered).toContain("[Diagram 1]\nFind the area of triangle $ABC$.");
        expect(rendered).toContain("A. 40");
        expect(rendered).toContain("D. 43");
        expect(rendered).toContain("Answer key: C");
        expect(rendered).toContain("Official solutions available: yes");
        expect(rendered).toContain("### Diagram source (private reference)");
        expect(rendered).toContain(TRUNCATION_NOTE);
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
