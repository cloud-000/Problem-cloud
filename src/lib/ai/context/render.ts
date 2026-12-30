import type { ContextDiagramImage, ProblemFact, ResolvedFact } from "./facts";
import type { Policy } from "./policy";
import { formatFact, formatProblem, formatProblemWithMedia, TRUNCATION_NOTE } from "../prompt";
import { truncate } from "./fit";
import { MAX_CONTEXT_IMAGES } from "./media";

const MAX_FACTS = 12;
export const MAX_FACT_CHARS = 6_000;
export const MAX_CONTEXT_CHARS = 14_000;
export const SECTION_SEPARATOR = "\n\n";

export interface RenderedFactSectionsWithMedia {
    sections: string[];
    images: ContextDiagramImage[];
}

export function renderFactSectionsWithMedia(facts: ResolvedFact[], policy: Policy): RenderedFactSectionsWithMedia {
    const sections: string[] = [];
    const images: ContextDiagramImage[] = [];
    let nextDiagramIndex = 1;

    for (const fact of facts.slice(0, MAX_FACTS)) {
        if (fact.kind === "problem") {
            const formatted = formatProblemWithMedia(fact, policy, nextDiagramIndex);
            nextDiagramIndex = formatted.nextIndex;
            images.push(...formatted.images);
            const section = truncate(formatted.text, MAX_FACT_CHARS, TRUNCATION_NOTE);
            if (section) sections.push(section);
        } else {
            const section = truncate(formatFact(fact, policy), MAX_FACT_CHARS, TRUNCATION_NOTE);
            if (section) sections.push(section);
        }
    }

    return {
        sections,
        images: images.slice(0, MAX_CONTEXT_IMAGES),
    };
}

export function renderFactSections(facts: ResolvedFact[], policy: Policy): string[] {
    return renderFactSectionsWithMedia(facts, policy).sections;
}

export function joinContextSections(sections: string[], maxChars = MAX_CONTEXT_CHARS): string {
    const joined = sections.filter(Boolean).join(SECTION_SEPARATOR);
    return truncate(joined, maxChars, TRUNCATION_NOTE);
}

export function renderFacts(facts: ResolvedFact[], policy: Policy): string {
    return joinContextSections(renderFactSections(facts, policy), MAX_CONTEXT_CHARS);
}

export function renderProblem(fact: ProblemFact, policy: Policy = "solving"): string {
    return truncate(formatProblem(fact, policy), MAX_FACT_CHARS, TRUNCATION_NOTE);
}
