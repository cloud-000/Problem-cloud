import { parseAsyAttributes, parseImageAttributes, resolveImageSrc } from "#lib/utils/math-parser.js";
import type { ContextDiagramImage, ProblemFact } from "./facts";

/** Maximum number of diagram images attached to a single model request. */
export const MAX_CONTEXT_IMAGES = 4;

export interface AsyBlock {
    index: number;
    code: string;
}

export interface ExtractedStatementMedia {
    prose: string;
    images: ContextDiagramImage[];
    asyBlocks: AsyBlock[];
    nextIndex: number;
}

export interface ExtractedProblemMedia {
    contextBlocks: Array<{ title: string | null; prose: string }>;
    upstreamProblems: Array<{ number: number; prose: string; answer: string | null }>;
    statementProse: string;
    images: ContextDiagramImage[];
    asyBlocks: AsyBlock[];
    nextIndex: number;
}

// Single left-to-right pass so `[asy]` bodies are consumed verbatim and mixed
// `[asy]`, Markdown `![alt](target)`, and BBCode `[img]` diagrams preserve exact
// document order.
const MEDIA_SCAN_RE =
    /\[asy(?:[=\s]([^\]]*))?\]([\s\S]*?)(?:\[\/asy\]|$)|!\[([^\]]*)\]\(\s*([^\s)]+)\s*\)|\[img(?:[=\s]([^\]]*))?\]([\s\S]*?)\[\/img\]/gi;

function resolveHttpsImageUrl(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const resolved = resolveImageSrc(trimmed);
    const candidate = resolved.startsWith("//") ? `https:${resolved}` : resolved;
    try {
        const parsed = new URL(candidate);
        return parsed.protocol === "https:" ? parsed.toString() : null;
    } catch {
        return null;
    }
}

function stripMarkdownAltDimensions(rawAlt: string): string | undefined {
    let label = rawAlt.trim();
    const dimMatch = label.match(/^(.*?)(?:\s*\|\s*|\s+=)(\d+)x(\d+)$/);
    if (dimMatch) {
        label = dimMatch[1].trim();
    }
    return label.length > 0 ? label : undefined;
}

/**
 * Scans statement or preamble text in exact left-to-right document order,
 * replacing `[asy]`, Markdown `![alt](target)`, and `[img]` blocks with ordered
 * `[Diagram N]` placeholders and returning extracted images and Asymptote source.
 */
export function extractStatementMedia(text: string, startIndex = 1): ExtractedStatementMedia {
    const regex = new RegExp(MEDIA_SCAN_RE.source, "gi");
    const images: ContextDiagramImage[] = [];
    const asyBlocks: AsyBlock[] = [];
    let nextIndex = startIndex;
    let prose = "";
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIndex) {
            prose += text.slice(lastIndex, match.index);
        }
        lastIndex = regex.lastIndex;

        const raw = match[0];
        if (raw.startsWith("![")) {
            const alt = stripMarkdownAltDimensions(match[3] ?? "");
            const url = resolveHttpsImageUrl(match[4] ?? "");
            const index = nextIndex;
            nextIndex += 1;
            prose += alt ? `[Diagram ${index}: ${alt}]` : `[Diagram ${index}]`;
            if (url) {
                images.push(alt ? { index, url, alt } : { index, url });
            }
            continue;
        }

        if (raw.slice(0, 4).toLowerCase() === "[img") {
            const parsed = parseImageAttributes(match[5]);
            const alt = parsed.label?.trim() || undefined;
            const url = resolveHttpsImageUrl(match[6] ?? "");
            const index = nextIndex;
            nextIndex += 1;
            prose += alt ? `[Diagram ${index}: ${alt}]` : `[Diagram ${index}]`;
            if (url) {
                images.push(alt ? { index, url, alt } : { index, url });
            }
            continue;
        }

        // [asy] / [asy=attr]
        const parsed = parseAsyAttributes(match[1]);
        const url = resolveHttpsImageUrl(parsed.imageSrc);
        const code = (match[2] ?? "").trim();
        if (!url && !code) {
            continue;
        }
        const index = nextIndex;
        nextIndex += 1;
        prose += `[Diagram ${index}]`;
        if (code) {
            asyBlocks.push({ index, code });
        }
        if (url) {
            images.push({ index, url });
        }
    }

    if (lastIndex < text.length) {
        prose += text.slice(lastIndex);
    }

    return { prose, images, asyBlocks, nextIndex };
}

/**
 * Extracts ordered media across an entire problem packet in exact reading order:
 * round context blocks -> upstream coupled problems -> active problem statement.
 */
export function extractProblemMedia(fact: ProblemFact, startIndex = 1): ExtractedProblemMedia {
    let nextIndex = startIndex;
    const images: ContextDiagramImage[] = [];
    const asyBlocks: AsyBlock[] = [];

    const contextBlocks: Array<{ title: string | null; prose: string }> = [];
    for (const block of fact.contextBlocks ?? []) {
        const extracted = extractStatementMedia(block.body, nextIndex);
        nextIndex = extracted.nextIndex;
        images.push(...extracted.images);
        asyBlocks.push(...extracted.asyBlocks);
        if (extracted.prose.trim()) {
            contextBlocks.push({ title: block.title, prose: extracted.prose.trim() });
        }
    }

    const upstreamProblems: Array<{ number: number; prose: string; answer: string | null }> = [];
    for (const up of fact.upstreamProblems ?? []) {
        const extracted = extractStatementMedia(up.statement, nextIndex);
        nextIndex = extracted.nextIndex;
        images.push(...extracted.images);
        asyBlocks.push(...extracted.asyBlocks);
        upstreamProblems.push({
            number: up.number,
            prose: extracted.prose.trim(),
            answer: up.answer,
        });
    }

    const statement = extractStatementMedia(fact.statement, nextIndex);
    nextIndex = statement.nextIndex;
    images.push(...statement.images);
    asyBlocks.push(...statement.asyBlocks);

    return {
        contextBlocks,
        upstreamProblems,
        statementProse: statement.prose,
        images,
        asyBlocks,
        nextIndex,
    };
}

/**
 * Ordered diagram images for a single problem packet (preamble -> upstream -> statement),
 * capped at `MAX_CONTEXT_IMAGES`.
 */
export function extractProblemImages(fact: ProblemFact, startIndex = 1): ContextDiagramImage[] {
    return extractProblemMedia(fact, startIndex).images.slice(0, MAX_CONTEXT_IMAGES);
}
