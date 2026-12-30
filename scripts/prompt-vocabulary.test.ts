import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildSystemMessage } from "../src/lib/ai/prompt";
import { renderFacts } from "../src/lib/ai/context/render";
import { CONTEXT_POLICIES } from "../src/lib/ai/context/policy";
import type { ResolvedFact } from "../src/lib/ai/context/facts";

describe("prompt boundaries and invariants", () => {
    test("fit.ts stays pure and does not import prompt prose", () => {
        const fitter = readFileSync("src/lib/ai/context/fit.ts", "utf8");
        expect(fitter).not.toMatch(/from\s+["'].*prompt["']/);
    });

    test("policy vocabulary is solving, reviewing, and assist with distinct guidance", () => {
        expect(CONTEXT_POLICIES).toEqual(["solving", "reviewing", "assist"]);
        const prompts = CONTEXT_POLICIES.map((policy) => buildSystemMessage(policy));
        expect(new Set(prompts).size).toBe(CONTEXT_POLICIES.length);
    });

    test("base prompt enforces first-principles pedagogy, LaTeX delimiters, and private reference discipline", () => {
        const solving = buildSystemMessage("solving");
        expect(solving).toContain("First principles before named theorems");
        expect(solving).toContain("$...$");
        expect(solving).toContain("$$...$$");
        expect(solving).not.toContain("get_official_solutions");
        expect(solving).toContain("Never mention Asymptote source code");
        expect(solving).toContain("Never reveal or compute the final answer");

        const solvingWithTools = buildSystemMessage("solving", "", { toolsEnabled: true });
        expect(solvingWithTools).toContain("get_official_solutions");

        const reviewing = buildSystemMessage("reviewing");
        expect(reviewing).toContain("already submitted or revealed");
        expect(reviewing).toContain("transferable insight");

        const assist = buildSystemMessage("assist");
        expect(assist).toContain("general math or study question");
    });

    test("system message places mode guidance after active context for recency and omits wrapper noise", () => {
        const facts: ResolvedFact[] = [
            {
                kind: "problem",
                id: 1,
                statement: "Compute $6 \\cdot 7$.",
                answer: { kind: "multiple-choice", options: ["40", "41", "42"], correctIndex: 2 },
                hasOfficialSolutions: true,
                warnings: [],
            },
        ];
        const solving = buildSystemMessage("solving", renderFacts(facts, "solving"));
        expect(solving).toContain("## Problem");
        expect(solving).toContain("Problem ID: 1");
        expect(solving).toContain("Compute $6 \\cdot 7$.");
        expect(solving).toContain("Answer key: C");
        expect(solving).toContain("Official solutions available: yes");
        expect(solving).not.toContain("get_official_solutions");
        expect(solving.indexOf("Answer key: C")).toBeLessThan(solving.indexOf("Mode: solving."));
        expect(solving).not.toContain("[Application context]");
        expect(solving).not.toContain("[Context policy]");
        expect(solving).not.toContain("[Student]");

        const reviewing = buildSystemMessage("reviewing", renderFacts(facts, "reviewing"), { toolsEnabled: true });
        expect(reviewing).toContain("## Problem");
        expect(reviewing).toContain("Answer key: C");
        expect(reviewing).toContain("get_official_solutions");
        expect(reviewing.indexOf("Answer key: C")).toBeLessThan(reviewing.indexOf("Mode: reviewing."));
    });
});
