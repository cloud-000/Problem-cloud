export type SourceLinkKind =
    | "problems_pdf"
    | "solutions_pdf"
    | "combined_pdf"
    | "answer_key"
    | "aops_wiki"
    | "aops_forum"
    | "external_wiki"
    | "official_page";

export interface SourceLink {
    kind: SourceLinkKind;
    label: string;
    url: string;
}

const VALID_KINDS = new Set<SourceLinkKind>([
    "problems_pdf",
    "solutions_pdf",
    "combined_pdf",
    "answer_key",
    "aops_wiki",
    "aops_forum",
    "external_wiki",
    "official_page",
]);

const DEFAULT_LABELS: Record<SourceLinkKind, string> = {
    problems_pdf: "Problems PDF",
    solutions_pdf: "Solutions PDF",
    combined_pdf: "Problems & Solutions PDF",
    answer_key: "Answer Key",
    aops_wiki: "AoPS Wiki",
    aops_forum: "AoPS Forum",
    external_wiki: "Wiki",
    official_page: "Official Page",
};

const AOPS_COMMUNITY = "https://artofproblemsolving.com/community";

function isSafeHttpUrl(raw: string): string | null {
    const trimmed = raw.trim();
    if (!/^https?:\/\//i.test(trimmed)) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
        return parsed.toString();
    } catch {
        return null;
    }
}

function buildFallbackAopsCommunityUrl(categoryId: string | number | null | undefined): string | null {
    if (categoryId == null) return null;
    const trimmed = String(categoryId).trim();
    if (!/^[1-9]\d*$/.test(trimmed)) return null;
    return `${AOPS_COMMUNITY}/c${trimmed}`;
}

function buildFallbackAopsProblemUrl(aopsId: number | null | undefined): string | null {
    return aopsId != null && Number.isFinite(aopsId) && aopsId > 0 ? `${AOPS_COMMUNITY}/h${aopsId}` : null;
}

/**
 * Safely parses and validates a `source_links` JSONB value from Postgres into
 * deduplicated external HTTP(S) `SourceLink` entries.
 */
export function parseSourceLinks(raw: unknown): SourceLink[] {
    if (!Array.isArray(raw)) return [];
    const seenUrls = new Set<string>();
    const out: SourceLink[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const obj = item as Record<string, unknown>;
        const kind = typeof obj.kind === "string" ? (obj.kind.trim() as SourceLinkKind) : null;
        if (!kind || !VALID_KINDS.has(kind)) continue;
        const url = typeof obj.url === "string" ? isSafeHttpUrl(obj.url) : null;
        if (!url || seenUrls.has(url)) continue;
        const label =
            typeof obj.label === "string" && obj.label.trim().length > 0
                ? obj.label.trim()
                : DEFAULT_LABELS[kind];
        seenUrls.add(url);
        out.push({ kind, label, url });
    }
    return out;
}

/**
 * Returns all external source links for a test, preserving any legacy
 * `aops_category_id` as an `aops_forum` fallback if not already present.
 */
export function resolveTestSourceLinks(
    test: { source_links?: unknown; aops_category_id?: string | null } | null | undefined,
): SourceLink[] {
    if (!test) return [];
    const links = parseSourceLinks(test.source_links);
    if (!links.some((l) => l.kind === "aops_forum")) {
        const fallback = buildFallbackAopsCommunityUrl(test.aops_category_id);
        if (fallback && !links.some((l) => l.url === fallback)) {
            links.push({ kind: "aops_forum", label: "AoPS Forum", url: fallback });
        }
    }
    return links;
}

/**
 * Returns all external source links for a specific problem, preserving
 * `aops_id` as an `aops_forum` fallback if not already present.
 */
export function resolveProblemSourceLinks(
    problem: { source_links?: unknown; aops_id?: number | null } | null | undefined,
): SourceLink[] {
    if (!problem) return [];
    const links = parseSourceLinks(problem.source_links);
    if (!links.some((l) => l.kind === "aops_forum")) {
        const fallback = buildFallbackAopsProblemUrl(problem.aops_id);
        if (fallback && !links.some((l) => l.url === fallback)) {
            links.push({ kind: "aops_forum", label: "AoPS Forum", url: fallback });
        }
    }
    return links;
}

const PRIMARY_TEST_KIND_PRIORITY: SourceLinkKind[] = [
    "problems_pdf",
    "combined_pdf",
    "aops_wiki",
    "aops_forum",
    "external_wiki",
    "solutions_pdf",
    "answer_key",
    "official_page",
];

/**
 * Picks the best single primary link when clicking a test's title (e.g.,
 * Problems PDF on PDF contests, AoPS Wiki / Forum on AoPS contests).
 */
export function primaryTestSourceLink(
    test: { source_links?: unknown; aops_category_id?: string | null } | null | undefined,
): SourceLink | null {
    const links = resolveTestSourceLinks(test);
    if (links.length === 0) return null;
    for (const kind of PRIMARY_TEST_KIND_PRIORITY) {
        const match = links.find((l) => l.kind === kind);
        if (match) return match;
    }
    return links[0] ?? null;
}

/**
 * Combines problem-specific source links (e.g. AoPS Wiki problem page, AoPS
 * Forum discussion thread, RandomMath Wiki) with non-redundant test-level links
 * (e.g. Problems PDF, Solutions PDF, Answer Key, or test AoPS links when no
 * per-problem link of that kind exists).
 */
export function mergeProblemAndTestSourceLinks(
    problem:
        | {
              source_links?: unknown;
              aops_id?: number | null;
              tests?: { source_links?: unknown; aops_category_id?: string | null } | null;
          }
        | null
        | undefined,
): SourceLink[] {
    if (!problem) return [];
    const problemLinks = resolveProblemSourceLinks(problem);
    const testLinks = resolveTestSourceLinks(problem.tests);
    const seenUrls = new Set<string>();
    const problemKinds = new Set<SourceLinkKind>();
    const out: SourceLink[] = [];

    for (const link of problemLinks) {
        if (seenUrls.has(link.url)) continue;
        seenUrls.add(link.url);
        problemKinds.add(link.kind);
        out.push(link);
    }

    for (const link of testLinks) {
        if (seenUrls.has(link.url)) continue;
        // Skip test-level wiki/forum if we already have the exact per-problem link of that kind
        if (
            (link.kind === "aops_wiki" || link.kind === "aops_forum" || link.kind === "external_wiki") &&
            problemKinds.has(link.kind)
        ) {
            continue;
        }
        seenUrls.add(link.url);
        out.push(link);
    }

    return out;
}

/** Returns the Material Symbol icon name for a source link kind. */
export function sourceLinkIcon(kind: SourceLinkKind): string {
    switch (kind) {
        case "problems_pdf":
        case "solutions_pdf":
        case "combined_pdf":
            return "picture_as_pdf";
        case "answer_key":
            return "fact_check";
        case "aops_wiki":
        case "external_wiki":
            return "menu_book";
        case "aops_forum":
            return "forum";
        case "official_page":
            return "open_in_new";
    }
}

/** Returns a concise pill label for compact toolbars and row actions. */
export function sourceLinkShortLabel(link: SourceLink): string {
    switch (link.kind) {
        case "problems_pdf":
            return link.label === "Problems PDF" ? "Problems" : link.label.replace(/\s*PDF$/i, "");
        case "solutions_pdf":
            return link.label === "Solutions PDF" ? "Solutions" : link.label.replace(/\s*PDF$/i, "");
        case "combined_pdf":
            return "PDF";
        case "answer_key":
            return "Answers";
        case "aops_wiki":
            return "Wiki";
        case "aops_forum":
            return "Forum";
        case "external_wiki":
            return link.label.toLowerCase().includes("randommath") ? "RandomMath" : "Wiki";
        case "official_page":
            return "Official";
    }
}
