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

    test("each policy produces distinct guidance without duplicating the base prompt", () => {
        const prompts = CONTEXT_POLICIES.map((policy) => buildSystemMessage(policy));
        expect(new Set(prompts).size).toBe(CONTEXT_POLICIES.length);
    });

    test("system message embeds active context cleanly without bracketed wrapper noise", () => {
        const facts: ResolvedFact[] = [
            {
                kind: "problem",
                id: 1,
                statement: "Compute $6 \\cdot 7$.",
                answer: { kind: "multiple-choice", options: ["40", "41", "42"], correctIndex: 2 },
                warnings: [],
            },
        ];
        const coaching = buildSystemMessage("coaching", renderFacts(facts, "coaching"));
        expect(coaching).toContain("## Problem");
        expect(coaching).toContain("Compute $6 \\cdot 7$.");
        expect(coaching).toContain("Answer key: C");
        expect(coaching).not.toContain("[Application context]");
        expect(coaching).not.toContain("[Context policy]");
        expect(coaching).not.toContain("[Student]");

        const locked = buildSystemMessage("test-locked", renderFacts(facts, "test-locked"));
        expect(locked).toContain("## Problem");
        expect(locked).not.toContain("Answer key:");
    });
});
