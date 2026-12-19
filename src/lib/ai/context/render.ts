import type { ProblemFact, ResolvedFact } from "./facts";
import type { Policy } from "./policy";
import { formatFact, formatProblem, TRUNCATION_NOTE } from "../prompt";
import { truncate } from "./fit";

const MAX_FACTS = 12;
export const MAX_FACT_CHARS = 4_000;
export const MAX_CONTEXT_CHARS = 12_000;
export const SECTION_SEPARATOR = "\n\n";

export function renderFactSections(facts: ResolvedFact[], policy: Policy): string[] {
    return facts
        .slice(0, MAX_FACTS)
        .map((fact) => truncate(formatFact(fact, policy), MAX_FACT_CHARS, TRUNCATION_NOTE))
        .filter(Boolean);
}

export function joinContextSections(sections: string[], maxChars = MAX_CONTEXT_CHARS): string {
    const joined = sections.filter(Boolean).join(SECTION_SEPARATOR);
    return truncate(joined, maxChars, TRUNCATION_NOTE);
}

export function renderFacts(facts: ResolvedFact[], policy: Policy): string {
    return joinContextSections(renderFactSections(facts, policy), MAX_CONTEXT_CHARS);
}

export function renderProblem(fact: ProblemFact, policy: Policy = "coaching"): string {
    return truncate(formatProblem(fact, policy), MAX_FACT_CHARS, TRUNCATION_NOTE);
}
