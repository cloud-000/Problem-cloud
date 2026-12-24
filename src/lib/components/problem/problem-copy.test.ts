import { describe, expect, test } from "bun:test";
import { formatProblemForCopy } from "./problem-copy";

describe("formatProblemForCopy", () => {
    test("returns trimmed statement for free-response problems without leaking single-entry answer key", () => {
        expect(
            formatProblemForCopy({
                statement: "  Find $x$ such that $2x + 1 = 9$.  ",
                choices: ["4"],
                response_kind: "short_answer",
            }),
        ).toBe("Find $x$ such that $2x + 1 = 9$.");

        // Legacy row without explicit response_kind still must never leak choices[0]
        expect(
            formatProblemForCopy({
                statement: "Compute $2^{10}$.",
                choices: ["1024"],
            }),
        ).toBe("Compute $2^{10}$.");
    });

    test("does not append choices for non-mcq response_kind even if multiple choices exist", () => {
        expect(
            formatProblemForCopy({
                statement: "Prove that $\\sqrt{2}$ is irrational.",
                choices: ["not", "mcq"],
                response_kind: "proof",
            }),
        ).toBe("Prove that $\\sqrt{2}$ is irrational.");
    });

    test("appends formatted (A)-(E) choices for multiple-choice problems", () => {
        expect(
            formatProblemForCopy({
                statement: "What is $1 + 1$?",
                choices: ["1", "2", "\\frac{6}{2}", "4", "5"],
                response_kind: "mcq",
            }),
        ).toBe("What is $1 + 1$?\n\n(A) $1$\n(B) $2$\n(C) $\\frac{6}{2}$\n(D) $4$\n(E) $5$");
    });

    test("strips embedded AoPS choice block before appending choices to avoid duplication", () => {
        const spaced =
            "What is $2 + 3$?\n$\\textbf{(A) } 3 \\qquad \\textbf{(B) } 4 \\qquad \\textbf{(C) } 5 \\qquad \\textbf{(D) } 6 \\qquad \\textbf{(E) } 7$";
        expect(
            formatProblemForCopy({
                statement: spaced,
                choices: ["3", "4", "5", "6", "7"],
            }),
        ).toBe("What is $2 + 3$?\n\n(A) $3$\n(B) $4$\n(C) $5$\n(D) $6$\n(E) $7$");

        const compact =
            "What is $2 + 3$? $\\textbf{(A)} 3 \\quad \\textbf{(B)} 4 \\quad \\textbf{(C)} 5 \\quad \\textbf{(D)} 6 \\quad \\textbf{(E)} 7$";
        expect(
            formatProblemForCopy({
                statement: compact,
                choices: ["3", "4", "5", "6", "7"],
            }),
        ).toBe("What is $2 + 3$?\n\n(A) $3$\n(B) $4$\n(C) $5$\n(D) $6$\n(E) $7$");
    });

    test("does not double-wrap choices that already contain dollar delimiters", () => {
        expect(
            formatProblemForCopy({
                statement: "Pick the true statement.",
                choices: ["$x > 0$ for all $x$", "None of the above"],
            }),
        ).toBe("Pick the true statement.\n\n(A) $x > 0$ for all $x$\n(B) $None of the above$");
    });

    test("handles empty or null statements gracefully", () => {
        expect(formatProblemForCopy({ statement: null, choices: null })).toBe("");
        expect(formatProblemForCopy({ statement: "   ", choices: ["1", "2"] })).toBe("(A) $1$\n(B) $2$");
    });
});
