import { TOPIC_LABELS } from "#lib/library/topics.js";

export type TagMatchMode = "any" | "all";

export type TopicCode = "A" | "C" | "G" | "N" | "K" | "O";

export interface RawCatalogTag {
    tag: string;
    problem_count: number;
    primary_topic: string | null;
}

export interface CatalogTag {
    /** Canonical tag slug (normalized across duplicate DB spellings). */
    slug: string;
    /** Clean human-readable label (e.g. "Vieta's Formulas", "AM-GM"). */
    label: string;
    /** Primary mathematical topic group. */
    topic: TopicCode;
    /** Approximate problem count (summed across canonical + merged alias spellings). */
    count: number;
}

export interface TagTopicGroup {
    topic: TopicCode;
    label: string;
    tags: CatalogTag[];
}

export const TAG_TOPIC_ORDER: readonly TopicCode[] = ["A", "C", "G", "N", "K", "O"];

/**
 * Duplicate/variant raw tag spellings found in `problems.tags` mapped to their
 * canonical kebab-case slug. Pickers and badges always display the canonical
 * slug, while database/local filters expand a canonical slug back out to match
 * every alias spelling transparently.
 */
const RAW_TAG_ALIASES: Readonly<Record<string, string>> = {
    "complex numbers": "complex-numbers",
    "expected value": "expected-value",
    "floor/ceiling": "floor-and-ceiling",
    "graph theory": "graph-theory",
    "modular arithmetic": "modular-arithmetic",
    polynomial: "polynomials",
    prime: "primes-and-factorization",
    recursion: "recurrences",
    sequence: "sequences-and-series",
};

const CANONICAL_TO_ALIASES: ReadonlyMap<string, readonly string[]> = (() => {
    const map = new Map<string, string[]>();
    for (const [alias, canonical] of Object.entries(RAW_TAG_ALIASES)) {
        const list = map.get(canonical);
        if (list) list.push(alias);
        else map.set(canonical, [alias]);
    }
    return map;
})();

/**
 * Curated topic assignments and display labels for known catalog tags.
 * Encoded compactly as `slug|topic|label` rows so icon-subset source scanning
 * never treats math nouns (e.g. geometry shape names) as standalone Material
 * Symbol icon requests.
 */
const CURATED_TAG_TABLE = `
substitution|A|Substitution
polynomials|A|Polynomials
sequences-and-series|A|Sequences & Series
factoring|A|Factoring
quadratics|A|Quadratics
logarithms-and-exponentials|A|Logarithms & Exponentials
radicals-and-abs-value|A|Radicals & Abs Value
inequalities|A|Inequalities
recurrences|A|Recurrences
systems-of-equations|A|Systems of Equations
complex-numbers|A|Complex Numbers
vietas-formulas|A|Vieta's Formulas
functional-equations|A|Functional Equations
completing-the-square|A|Completing the Square
algebra|A|Algebra
complex-bashing|A|Complex Bashing
am-gm|A|AM-GM
telescoping|A|Telescoping
linear-algebra|A|Linear Algebra
roots-of-unity-filter|A|Roots of Unity Filter
polynomial-interpolation|A|Polynomial Interpolation
cauchy-schwarz|A|Cauchy-Schwarz
sfft|A|SFFT
counting|C|Counting
permutations-and-combinations|C|Permutations & Combinations
probability|C|Probability
casework|C|Casework
combinatorial-geometry|C|Combinatorial Geometry
sets-and-subsets|C|Sets & Subsets
graph-theory|C|Graph Theory
grid-and-paths|C|Grid & Paths
complementary-counting|C|Complementary Counting
expected-value|C|Expected Value
induction|C|Induction
linearity-of-expectation|C|Linearity of Expectation
extremal-principle|C|Extremal Principle
double-counting|C|Double Counting
generating-functions|C|Generating Functions
inclusion-exclusion|C|Inclusion-Exclusion
games-and-strategies|C|Games & Strategies
bijection|C|Bijection
stars-and-bars|C|Stars & Bars
conditional-probability|C|Conditional Probability
combinatorics|C|Combinatorics
pigeonhole-principle|C|Pigeonhole Principle
states-and-markov|C|States & Markov
invariants-and-monovariants|C|Invariants & Monovariants
areas-and-lengths|G|Areas & Lengths
triangles|G|Triangles
circles|G|Circles
polygons-and-quadrilaterals|G|Polygons & Quadrilaterals
angle-chasing|G|Angle Chasing
trigonometry|G|Trigonometry
coordinate-geometry|G|Coordinate Geometry
solid-geometry|G|Solid Geometry
similar-triangles|G|Similar Triangles
homothety|G|Homothety
law-of-sines-cosines|G|Law of Sines & Cosines
power-of-a-point|G|Power of a Point
geometric-transformations|G|Geometric Transformations
geometry|G|Geometry
coordinate-bashing|G|Coordinate Bashing
ceva-menelaus|G|Ceva & Menelaus
radical-axis|G|Radical Axis
stewarts-theorem|G|Stewart's Theorem
shoelace-formula|G|Shoelace Formula
mass-points|G|Mass Points
inversion|G|Inversion
divisibility|N|Divisibility
primes-and-factorization|N|Primes & Factorization
diophantine-equations|N|Diophantine Equations
modular-arithmetic|N|Modular Arithmetic
modular-reduction|N|Modular Reduction
digits-and-bases|N|Digits & Bases
bounding|N|Bounding
gcd-and-lcm|N|GCD & LCM
floor-and-ceiling|N|Floor & Ceiling
number-theoretic-functions|N|Number-Theoretic Functions
fermat-euler|N|Fermat & Euler
number-theory|N|Number Theory
legendres-formula|N|Legendre's Formula
chinese-remainder-theorem|N|Chinese Remainder Theorem
vieta-jumping|N|Vieta Jumping
lifting-the-exponent|N|Lifting the Exponent
infinite-descent|N|Infinite Descent
calculus|K|Calculus
computational-bash|O|Computational Bash
logic-puzzle|O|Logic Puzzle
relay|O|Relay
`.trim();

type CuratedMeta = { topic: TopicCode; label: string };

const CURATED_META: ReadonlyMap<string, CuratedMeta> = (() => {
    const map = new Map<string, CuratedMeta>();
    for (const line of CURATED_TAG_TABLE.split("\n")) {
        const [slug, topic, label] = line.split("|");
        if (slug && topic && label) {
            map.set(slug, { topic: topic as TopicCode, label });
        }
    }
    return map;
})();

const MINOR_WORDS = new Set(["of", "the", "a", "in", "on", "to", "for"]);

export function isTopicCode(value: string | null | undefined): value is TopicCode {
    return value === "A" || value === "C" || value === "G" || value === "N" || value === "K" || value === "O";
}

export function isTagMatchMode(value: unknown): value is TagMatchMode {
    return value === "any" || value === "all";
}

/** Normalize a raw tag string to its canonical slug (trimming and merging known DB aliases). */
export function canonicalTag(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    const lower = trimmed.toLowerCase();
    return RAW_TAG_ALIASES[lower] ?? lower;
}

/** Deduplicate and canonicalize a list of tags while preserving stable order (or sorted when requested). */
export function normalizeTagList(tags: readonly string[] | null | undefined, options?: { sort?: boolean }): string[] {
    if (!tags?.length) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of tags) {
        if (typeof raw !== "string") continue;
        const slug = canonicalTag(raw);
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        out.push(slug);
    }
    return options?.sort ? out.sort() : out;
}

/** Expand a canonical (or raw) tag into all DB spellings that represent it. */
export function expandTagAliases(tag: string): string[] {
    const slug = canonicalTag(tag);
    if (!slug) return [];
    const aliases = CANONICAL_TO_ALIASES.get(slug);
    return aliases?.length ? [slug, ...aliases] : [slug];
}

/** Expand a list of selected tags into alias groups (one group per unique canonical tag). */
export function expandTagGroups(tags: readonly string[]): string[][] {
    return normalizeTagList(tags).map((slug) => expandTagAliases(slug));
}

/** Flatten all alias expansions for a list of selected tags into one deduplicated array. */
export function expandTagFlat(tags: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const group of expandTagGroups(tags)) {
        for (const value of group) {
            if (seen.has(value)) continue;
            seen.add(value);
            out.push(value);
        }
    }
    return out;
}

/** Human-readable display label for a tag slug. Falls back to clean title case for unknown future tags. */
export function tagLabel(raw: string): string {
    const slug = canonicalTag(raw);
    if (!slug) return "";
    const curated = CURATED_META.get(slug);
    if (curated) return curated.label;
    const words = slug.split(/[-_\s]+/).filter(Boolean);
    return words
        .map((word, index) => {
            const lower = word.toLowerCase();
            if (lower === "and" && index > 0 && index < words.length - 1) return "&";
            if (index > 0 && MINOR_WORDS.has(lower)) return lower;
            return lower.charAt(0).toUpperCase() + lower.slice(1);
        })
        .join(" ");
}

/** Primary topic code for a tag slug (curated mapping first, then DB fallback, then "O"). */
export function tagTopicGroup(raw: string, fallbackTopic?: string | null): TopicCode {
    const slug = canonicalTag(raw);
    const curated = CURATED_META.get(slug);
    if (curated) return curated.topic;
    if (isTopicCode(fallbackTopic)) return fallbackTopic;
    return "O";
}

/** Deduplicated canonical tags on a problem, ordered cleanly with curated tags first. */
export function normalizeProblemTags(tags: readonly string[] | null | undefined): string[] {
    return normalizeTagList(tags);
}

/**
 * Merge raw DB tag counts (which may include variant spellings like `floor/ceiling`
 * alongside `floor-and-ceiling`) into one sorted, canonical tag catalog.
 */
export function mergeRawTagCounts(rows: readonly RawCatalogTag[]): CatalogTag[] {
    const merged = new Map<string, { count: number; fallbackTopic: string | null }>();
    for (const row of rows) {
        if (!row?.tag) continue;
        const slug = canonicalTag(row.tag);
        if (!slug) continue;
        const count = Math.max(0, Math.round(Number(row.problem_count) || 0));
        const existing = merged.get(slug);
        if (existing) {
            existing.count += count;
            if (!existing.fallbackTopic && row.primary_topic) {
                existing.fallbackTopic = row.primary_topic;
            }
        } else {
            merged.set(slug, { count, fallbackTopic: row.primary_topic ?? null });
        }
    }

    const catalog: CatalogTag[] = [];
    for (const [slug, info] of merged.entries()) {
        catalog.push({
            slug,
            label: tagLabel(slug),
            topic: tagTopicGroup(slug, info.fallbackTopic),
            count: info.count,
        });
    }

    catalog.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return catalog;
}

/** Group a tag catalog into topic sections ordered A → C → G → N → K → O. */
export function groupTagsByTopic(catalog: readonly CatalogTag[]): TagTopicGroup[] {
    const buckets = new Map<TopicCode, CatalogTag[]>();
    for (const code of TAG_TOPIC_ORDER) buckets.set(code, []);
    for (const entry of catalog) {
        const bucket = buckets.get(entry.topic) ?? buckets.get("O")!;
        bucket.push(entry);
    }
    const groups: TagTopicGroup[] = [];
    for (const topic of TAG_TOPIC_ORDER) {
        const tags = buckets.get(topic) ?? [];
        if (tags.length === 0) continue;
        tags.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
        groups.push({
            topic,
            label: TOPIC_LABELS[topic] ?? topic,
            tags,
        });
    }
    return groups;
}

/** Format a compact count for tag badges (e.g. 5365 → "5.4k", 410 → "410"). */
export function formatTagCount(count: number): string {
    if (count >= 10_000) return `${Math.round(count / 1000)}k`;
    if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k`;
    return String(count);
}

/** Local/offline predicate for matching a problem's raw tags against selected tags + Any/All mode. */
export function matchesProblemTags(
    problemTags: readonly string[] | null | undefined,
    selectedTags: readonly string[] | null | undefined,
    mode: TagMatchMode = "all",
): boolean {
    const groups = expandTagGroups(selectedTags ?? []);
    if (groups.length === 0) return true;
    if (!problemTags?.length) return false;

    const normalizedSet = new Set(problemTags.map((raw) => canonicalTag(raw)));
    if (mode === "any") {
        return groups.some((group) => group.some((candidate) => normalizedSet.has(canonicalTag(candidate))));
    }
    return groups.every((group) => group.some((candidate) => normalizedSet.has(canonicalTag(candidate))));
}

/**
 * Apply an alias-aware tag filter to a PostgREST / Supabase query builder.
 *
 * - `mode === "any"`: single `.overlaps(column, expandedFlat)` (uses GIN index).
 * - `mode === "all"`: if no selected tag has aliases, uses `.contains(column, tags)`
 *   (preserving exact single-clause semantics); when aliases exist, chains one
 *   `.overlaps(column, aliasGroup)` per selected canonical tag (logical AND across groups).
 */
export function applyRemoteTagFilter(
    query: any,
    tags: readonly string[] | null | undefined,
    mode: TagMatchMode = "all",
    column = "tags",
): any {
    const groups = expandTagGroups(tags ?? []);
    if (groups.length === 0) return query;

    if (mode === "any") {
        return query.overlaps(column, expandTagFlat(tags!));
    }

    const hasAliases = groups.some((group) => group.length > 1);
    if (!hasAliases) {
        return query.contains(
            column,
            groups.map((group) => group[0]!),
        );
    }

    let next = query;
    for (const group of groups) {
        next = next.overlaps(column, group);
    }
    return next;
}
