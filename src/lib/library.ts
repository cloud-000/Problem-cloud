import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, Tables } from "#lib/types/database.types.js";
import type { TriState } from "#lib/components/toggle/index.js";
import type { ProblemProgress } from "#lib/progress.js";
import { catalogReadRuntime } from "#lib/offline/read-mode-runtime.js";
import { loadCatalogSeries, loadCatalogTags, peekCatalogTags } from "#lib/catalog-cache.js";
import { applyRemoteProblemFilters, parseProblemSearchIds } from "#lib/problem-filter-spec.js";
import {
    applyRemoteTagFilter,
    expandTagFlat,
    expandTagGroups,
    mergeRawTagCounts,
    type CatalogTag,
    type RawCatalogTag,
} from "#lib/tags.js";
import {
    createBrowseSeed,
    createSeededRng,
    discoverRatingBand,
    effectiveProblemSort,
    seededShuffle,
    stratifiedWindowRanges,
    type ProblemSort,
} from "#lib/library/problem-order.js";
import { compactContestTokens, escapeIlikePattern, parseProblemSearch } from "#lib/library/search.js";
import { BROWSE_INTENT, type BrowseQuery, type OfflineBrowseProblem } from "#lib/offline/types.js";
import { parseTestContextBlocks, type TestContextBlock } from "#lib/test-bundles.js";
export {
    mergeProblemAndTestSourceLinks,
    parseSourceLinks,
    primaryTestSourceLink,
    resolveProblemSourceLinks,
    resolveTestSourceLinks,
    sourceLinkIcon,
    sourceLinkShortLabel,
    type SourceLink,
    type SourceLinkKind,
} from "#lib/source-links.js";

type Supabase = SupabaseClient<Database>;
const isBrowser = () => typeof window !== "undefined";

/** Only browser transport failures prove the catalog is unreachable. HTTP/RLS
 * errors are application responses and must never flip the app into offline mode. */
export function isRemoteConnectivityError(error: unknown): boolean {
    return error instanceof TypeError && /fetch|network|load/i.test(error.message);
}

// Row shapes. Tests/problems carry their joined parent names for display.
export type SeriesRow = Tables<"series">;
export type TestRow = Omit<Tables<"tests">, "context_blocks" | "source_links"> & {
    context_blocks?: Tables<"tests">["context_blocks"];
    source_links?: Tables<"tests">["source_links"];
    series?: { name: string } | null;
};

// Explicit column projection for test list pages: deliberately omits
// `context_blocks` so `/library?tab=tests` never transfers multi-KB Power Round
// JSONB preambles. Context blocks are loaded on demand via `fetchTestContextBlocks`.
const TEST_LIST_SELECT =
    "id, series_id, name, year, aops_category_id, source_links, section, type, division, division_order, format, format_order, is_computational, response_kind, answer_status, coupling_mode, difficulty, quality, time_limit_seconds, has_all_answers, missing_answers_count, problem_count, sync_key, series(name)";
/** A problem's Glicko rating for one scope (its skill/difficulty signal). */
export interface ProblemRating {
    rating: number;
    rd: number; // rating deviation (uncertainty)
    attempts: number;
}

export type ProblemRow = Omit<Tables<"problems">, "source_links" | "has_solution"> & {
    source_links?: Tables<"problems">["source_links"];
    has_solution?: boolean;
    tests?: {
        name: string;
        series_id: number | null;
        series?: { name: string } | null;
        /** AoPS community category id, for linking to the test's thread (`/c{id}`). */
        aops_category_id: string | null;
        /** Structured external source links (PDFs, answer keys, AoPS Wiki/Forum). */
        source_links?: Tables<"tests">["source_links"];
        /** Competition stage (School / Regionals / State / …); null = unclassified. */
        division: string | null;
        /** Paper type (Sprint / Target / Team / …); null = unclassified. */
        format: string | null;
        /** Coupling structure of the paper (independent / partial_bundles / bundled / progressive). */
        coupling_mode?: string | null;
    } | null;
    /** The current user's interaction state, normalized to a single row (or null). */
    progress?: ProblemProgress | null;
    /** The problem's overall skill rating, normalized from the embed (or null). */
    rating?: ProblemRating | null;
};

/**
 * The minimal fields needed to review one answered problem (see the
 * `ProblemReview` component). A structural subset of the trainer's history
 * entry, so any "set of answered problems" — a finished test, a past session —
 * can be rendered for review without dragging along the full attempt state.
 */
export type ProblemReviewEntry = {
    problem: ProblemRow;
    /**
     * Current persisted state when the caller keeps it alongside the problem
     * (as session history does). Omit it when `problem.progress` is populated.
     */
    progress?: ProblemProgress | null;
    selectedChoice: number | null;
    answer: string;
    correct: boolean | null;
    flagged: boolean;
    /**
     * Explicit skip flag, when the source records one (e.g. a persisted
     * `submissions.skipped`). Preferred over inferring a skip from a blank
     * response — persisted submissions store no free-text answer, so inference
     * would misread graded free-response as skipped. Omit to fall back to
     * inference (the trainer's in-memory history has the typed answer).
     */
    skipped?: boolean;
};

/**
 * The test embed carried on a drawn/reviewed problem row. `aops_category_id`
 * rides down here so a problem's test can be linked to its AoPS thread without a
 * second query. Kept as one token (plain + `!inner`) and reused across every
 * select that embeds a test (trainer draws, review queue, session history) so
 * the projection can't drift out of sync with the `ProblemRow.tests` type above.
 */
export const TESTS_EMBED =
    "tests(name, series_id, series(name), aops_category_id, source_links, division, format, coupling_mode)";
export const TESTS_EMBED_INNER =
    "tests!inner(name, series_id, series(name), aops_category_id, source_links, division, format, coupling_mode)";

const AOPS_COMMUNITY = "https://artofproblemsolving.com/community";

/**
 * Link to a problem's AoPS discussion thread (`/h{aops_id}`), or `null` when the
 * problem has no valid positive AoPS id.
 */
export function aopsProblemUrl(aopsId: number | null | undefined): string | null {
    return aopsId != null && Number.isFinite(aopsId) && aopsId > 0 ? `${AOPS_COMMUNITY}/h${aopsId}` : null;
}

/**
 * Link to an AoPS community category page (`/c{id}`) — used for both tests
 * (`aops_category_id`) and series (`aops_id`). `null` when the id is missing
 * or non-positive (e.g. `-1`, `0`).
 */
export function aopsCommunityUrl(categoryId: string | number | null | undefined): string | null {
    if (categoryId == null) return null;
    const trimmed = String(categoryId).trim();
    if (!/^[1-9]\d*$/.test(trimmed)) return null;
    return `${AOPS_COMMUNITY}/c${trimmed}`;
}

// The current user's progress fields, embedded via the problem_progress FK. RLS
// scopes the embed to the signed-in user, so it returns a 0/1-element array per
// problem (always empty for anonymous users).
export const PROGRESS_SELECT =
    "problem_progress(times_seen, times_correct, times_reviewed, times_skipped, last_correct, last_reviewed_at, last_submission_at, solved)";

// The problem's ratings, embedded via the problem_ratings FK — one row per scope
// (only 'overall' today; topic scopes later). World-readable, so this is populated
// for anonymous users too. Collapsed to the 'overall' row below. Exported so other
// modules that embed problems (e.g. submissions in `progress.ts`) can nest it.
export const RATING_SELECT = "problem_ratings(scope, rating, rd, attempts)";

// Shared state for a DUPLICATE problem. When a row is an alias (canonical_id
// set), its rating and per-user progress live under the canonical, not itself —
// submissions are canonicalized on insert, so an alias never has its own rows.
// This self-referential embed (problems.canonical_id -> problems.id) nests the
// canonical's progress + rating so the app can show shared state on either
// placement. Null for a canonical/standalone row (then its own embeds are used).
export const CANONICAL_STATE_SELECT = `canonical:canonical_id(standalone, coupling_kind, ${PROGRESS_SELECT}, ${RATING_SELECT})`;

// Anonymous-safe variant of `CANONICAL_STATE_SELECT` without `problem_progress`
// (which only grants SELECT to `authenticated`/`service_role`, not `anon`).
export const PUBLIC_CANONICAL_STATE_SELECT = `canonical:canonical_id(standalone, coupling_kind, ${RATING_SELECT})`;

/** Pick the single `overall`-scope rating out of an embedded `problem_ratings` array. */
export function overallProblemRating(
    ratings: (ProblemRating & { scope: string })[] | null | undefined,
): ProblemRating | null {
    const overall = ratings?.find((r) => r.scope === "overall") ?? null;
    return overall ? { rating: overall.rating, rd: overall.rd, attempts: overall.attempts } : null;
}

/** RD at or above which a rating hasn't converged — shown as provisional. */
export const RATING_PROVISIONAL_RD = 100;

/** True while a rating is still low-confidence (unplayed or high uncertainty). */
export function ratingIsProvisional(r: ProblemRating | null | undefined): boolean {
    return !r || r.attempts < 1 || r.rd >= RATING_PROVISIONAL_RD;
}

/** The signed-in user's Glicko skill rating for one scope. */
export interface PlayerRating {
    rating: number;
    rd: number; // rating deviation (uncertainty)
    matches: number; // rated matches counted into this rating
    last_match_at: string | null;
}

/** True while a player rating is still low-confidence (unplayed / high RD). */
export function playerRatingIsProvisional(r: PlayerRating | null | undefined): boolean {
    return !r || r.matches < 1 || r.rd >= RATING_PROVISIONAL_RD;
}

/**
 * Fetch the signed-in user's overall skill rating from `player_ratings`. Returns
 * `null` when the user has no rating row yet (it appears with their first graded
 * submission — ratings update live). `player_ratings` is world-readable, but this
 * is scoped to the given user.
 */
export async function fetchPlayerRating(supabase: Supabase, userId: string): Promise<PlayerRating | null> {
    const { data, error } = await supabase
        .from("player_ratings")
        .select("rating, rd, matches, last_match_at")
        .eq("user_id", userId)
        .eq("scope", "overall")
        .maybeSingle();
    if (error) throw error;
    return data;
}

/** One point in a player's rating climb — a rated match's post-match snapshot. */
export interface PlayerRatingPoint {
    at: string; // the match's submission time (ISO)
    rating: number;
    rd: number; // rating deviation at that point
}

/**
 * Fetch the signed-in user's rating climb from `player_rating_history` — one
 * point per rated match, oldest first. Appended live by the rating trigger and
 * rewritten wholesale on a recompute, so it always matches the current rating.
 * `player_rating_history` is world-readable; this is scoped to the given user
 * and `overall` scope.
 */
export async function fetchPlayerRatingHistory(supabase: Supabase, userId: string): Promise<PlayerRatingPoint[]> {
    const { data, error } = await supabase
        .from("player_rating_history")
        .select("at, rating, rd")
        .eq("user_id", userId)
        .eq("scope", "overall")
        .order("at", { ascending: true });
    if (error) throw error;
    return data ?? [];
}

/**
 * Fetch the `overall`-scope Glicko rating for a single problem from
 * `problem_ratings`. Returns `null` when the problem has no rating row yet (it
 * appears with the first graded submission against it). `problem_ratings` is
 * world-readable, so this works for anonymous users too.
 */
export async function fetchProblemRating(supabase: Supabase, problemId: number): Promise<ProblemRating | null> {
    const { data, error } = await supabase
        .from("problem_ratings")
        .select("rating, rd, attempts")
        .eq("problem_id", problemId)
        .eq("scope", "overall")
        .maybeSingle();
    if (error) throw error;
    return data;
}

// --- Glicko match math (client-side mirror of the DB rating functions) ---------
// These reproduce `glicko_g` / `glicko_e` from the SQL rating pipeline so the
// trainer can preview a match (expected score, projected swing) before the DB
// grades it live. The authoritative match math lives in supabase/schemas/ratings.sql.

/** Glicko scaling constant: ln(10) / 400. */
const GLICKO_Q = Math.LN10 / 400;

/** Opponent-uncertainty attenuation `g(RD)` — dampens the swing vs. a hazy opponent. */
export function glickoG(rd: number): number {
    return 1 / Math.sqrt(1 + (3 * GLICKO_Q * GLICKO_Q * rd * rd) / (Math.PI * Math.PI));
}

/** Expected score `E` of a player (rating `r`) against an opponent (`oppR`, `oppRd`). */
export function glickoExpectedScore(r: number, oppR: number, oppRd: number): number {
    return 1 / (1 + Math.pow(10, (-glickoG(oppRd) * (r - oppR)) / 400));
}

/** Pre-submission Glicko preview of the player-vs-problem match. */
export interface GlickoMatchPreview {
    /** Player's expected score in [0, 1] (probability-like solve chance). */
    expected: number;
    /** Rating gap, player − problem (positive = player favored). */
    gap: number;
    /** Opponent attenuation g(problem.rd). */
    g: number;
    /** Projected player rating change on a correct answer (full-weight, effort-free). */
    deltaWin: number;
    /** Projected player rating change on an incorrect answer (full-weight). */
    deltaLoss: number;
}

/**
 * Project this match from the player's side using the same update as
 * `glicko_rate` with weight `w = 1` (a fresh, full-weight encounter and no
 * effort adjustment). The denominator is outcome-independent, so win/loss deltas
 * share it; real live deltas may be smaller once retry/effort weighting applies.
 */
export function glickoMatchPreview(player: PlayerRating, problem: ProblemRating): GlickoMatchPreview {
    const g = glickoG(problem.rd);
    const e = glickoExpectedScore(player.rating, problem.rating, problem.rd);
    const denom = 1 / (player.rd * player.rd) + GLICKO_Q * GLICKO_Q * g * g * e * (1 - e);
    const base = (GLICKO_Q / denom) * g;
    return {
        expected: e,
        gap: player.rating - problem.rating,
        g,
        deltaWin: base * (1 - e),
        deltaLoss: base * (0 - e),
    };
}

type ProblemEmbeds = {
    canonical_id?: number | null;
    standalone?: boolean;
    coupling_kind?: string | null;
    problem_progress?: ProblemProgress[] | null;
    problem_ratings?: (ProblemRating & { scope: string })[] | null;
    // The canonical's shared state, present only for alias rows (see
    // CANONICAL_STATE_SELECT). Its embeds override the row's own empty ones.
    canonical?: {
        standalone?: boolean;
        coupling_kind?: string | null;
        problem_progress?: ProblemProgress[] | null;
        problem_ratings?: (ProblemRating & { scope: string })[] | null;
    } | null;
};

/**
 * Collapse the embedded `problem_progress` (0/1 rows) into `progress` and the
 * `problem_ratings` array into the single `overall`-scope `rating`.
 */
export function normalizeEmbeds<T extends ProblemEmbeds>(
    row: T,
): Omit<T, "problem_progress" | "problem_ratings" | "canonical"> & {
    progress: ProblemProgress | null;
    rating: ProblemRating | null;
} {
    const { problem_progress, problem_ratings, canonical, ...rest } = row;
    // An alias shares the canonical's rating + progress; a canonical/standalone
    // row (canonical == null) uses its own embeds.
    const progressRows = canonical?.problem_progress ?? problem_progress;
    const ratingRows = canonical?.problem_ratings ?? problem_ratings;
    const normalized = {
        ...rest,
        progress: progressRows?.[0] ?? null,
        rating: overallProblemRating(ratingRows),
    };
    if (canonical?.standalone === false) {
        (normalized as Record<string, unknown>).standalone = false;
        if ((normalized as Record<string, unknown>).coupling_kind == null && canonical.coupling_kind != null) {
            (normalized as Record<string, unknown>).coupling_kind = canonical.coupling_kind;
        }
    }
    return normalized;
}

export type { Level, Filters, ProblemSort } from "#lib/library/filters.js";
import type { Level, Filters } from "#lib/library/filters.js";
export { LEVELS, DIFFICULTY_RANGE, QUALITY_RANGE, YEAR_RANGE } from "#lib/library/filters.js";
export {
    PROBLEM_SORTS,
    PROBLEM_SORT_OPTIONS,
    createBrowseSeed,
    defaultProblemSort,
    discoverRatingBand,
    effectiveProblemSort,
} from "#lib/library/problem-order.js";

export { TOPICS, TOPIC_LABELS, topicLabel } from "#lib/library/topics.js";
export type { CatalogTag } from "#lib/tags.js";

/** Page size for the infinite-scroll result feed. */
export const PAGE_SIZE = 20;

/** Inclusive `[from, to]` row range for a zero-based page. */
function pageRange(page: number): [number, number] {
    const from = page * PAGE_SIZE;
    return [from, from + PAGE_SIZE - 1];
}

/** Tri-state switch value → filter boolean (`neutral` = "Any" = no filter). */
export function triToBool(t: TriState): boolean | null {
    if (t === "on") return true;
    if (t === "off") return false;
    return null;
}

/** Inverse of {@link triToBool}, to seed a switch from a stored filter value. */
export function boolToTri(b: boolean | null | undefined): TriState {
    if (b === true) return "on";
    if (b === false) return "off";
    return "neutral";
}

export async function fetchSeries(supabase: Supabase, f: Filters = {}, page = 0): Promise<SeriesRow[]> {
    if (isBrowser() && catalogReadRuntime.effective === "local") throw new LocalCatalogUnavailable("not-downloaded");
    let q = supabase.from("series").select("*");
    const search = f.search?.trim();
    const searchIds = search ? parseLibrarySearchIds(search) : null;
    if (searchIds?.length) q = q.in("id", searchIds);
    else if (search) q = q.ilike("name", `%${search}%`);
    if (f.name?.trim()) q = q.ilike("name", `%${f.name.trim()}%`);
    if (f.isOfficial != null) q = q.eq("is_official", f.isOfficial);
    const { data, error } = await q
        .order("name")
        .order("id")
        .range(...pageRange(page));
    if (error) throw error;
    return data ?? [];
}

export async function fetchTests(supabase: Supabase, f: Filters = {}, page = 0): Promise<TestRow[]> {
    if (isBrowser() && catalogReadRuntime.effective === "local") throw new LocalCatalogUnavailable("not-downloaded");
    let q = supabase.from("tests").select(TEST_LIST_SELECT);
    const search = f.search?.trim();
    const searchIds = search ? parseLibrarySearchIds(search) : null;
    if (searchIds?.length) q = q.in("id", searchIds);
    else if (search) q = q.ilike("name", `%${search}%`);
    if (f.seriesId != null) q = q.eq("series_id", f.seriesId);
    if (f.seriesId != null && f.divisions?.length) q = q.in("division", f.divisions);
    if (f.seriesId != null && f.formats?.length) q = q.in("format", f.formats);
    if (f.name?.trim()) q = q.ilike("name", `%${f.name.trim()}%`);
    if (f.year) q = q.gte("year", f.year[0]).lte("year", f.year[1]);
    if (f.type?.length) q = q.in("type", f.type);
    if (f.isComputational != null) q = q.eq("is_computational", f.isComputational);
    const prioritizeComplete = !search && !f.name?.trim() && f.seriesId == null;
    if (prioritizeComplete) q = q.order("has_all_answers", { ascending: false });
    const { data, error } = await q
        .order("year", { ascending: false, nullsFirst: false })
        .order("name")
        .order("id")
        .range(...pageRange(page));
    if (error) throw error;
    return (data ?? []) as unknown as TestRow[];
}

export type ProblemFetchOptions = {
    /** Deterministic seed for `discover` shuffling; keeps pagination stable. */
    seed?: number;
    /** Signed-in player's overall Glicko rating for personalized `discover` feeds. */
    playerRating?: number | null;
    /** Lazy rating resolver invoked only if the single-RTT Discover RPC falls back. */
    resolvePlayerRating?: () => Promise<number | null>;
};

type PublicNewestCacheEntry = {
    ids: number[];
    nextTestOffset: number;
    exhausted: boolean;
};

const MAX_ORDER_CACHE_ENTRIES = 8;
const PUBLIC_NEWEST_TEST_BATCH = 100;
const discoverIdCache = new WeakMap<object, Map<string, number[]>>();
const publicNewestCache = new WeakMap<object, Map<string, PublicNewestCacheEntry>>();

function getClientCache<V>(store: WeakMap<object, Map<string, V>>, supabase: Supabase): Map<string, V> {
    let map = store.get(supabase);
    if (!map) {
        map = new Map();
        store.set(supabase, map);
    }
    return map;
}

function rememberCacheEntry<V>(map: Map<string, V>, key: string, value: V): void {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > MAX_ORDER_CACHE_ENTRIES) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
    }
}

function normalizePublicProblemRows(
    rows: Array<ProblemRow & { problem_ratings?: (ProblemRating & { scope: string })[] | null }>,
): ProblemRow[] {
    return rows.map(({ problem_ratings, ...row }) => ({
        ...row,
        progress: null,
        rating: overallProblemRating(problem_ratings),
    }));
}

async function hydrateRemoteProblems(supabase: Supabase, ids: number[]): Promise<ProblemRow[]> {
    if (ids.length === 0) return [];
    const { data, error } = await supabase
        .from("problems")
        .select(`*, ${TESTS_EMBED}, ${PROGRESS_SELECT}, ${RATING_SELECT}, ${CANONICAL_STATE_SELECT}`)
        .in("id", ids);
    if (error) throw error;
    const order = new Map(ids.map((id, i) => [id, i]));
    return ((data ?? []) as unknown as Array<ProblemRow & ProblemEmbeds>)
        .map(normalizeEmbeds)
        .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

async function hydratePublicProblems(supabase: Supabase, ids: number[]): Promise<ProblemRow[]> {
    if (ids.length === 0) return [];
    const { data, error } = await supabase.from("problems").select(`*, ${TESTS_EMBED}, ${RATING_SELECT}`).in("id", ids);
    if (error) throw error;
    const order = new Map(ids.map((id, i) => [id, i]));
    return normalizePublicProblemRows(
        (data ?? []) as unknown as Array<
            ProblemRow & { problem_ratings?: (ProblemRating & { scope: string })[] | null }
        >,
    ).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

type ResolvedProblemSearch =
    | { kind: "none" }
    | { kind: "ids"; ids: number[] }
    | { kind: "tests"; testIds: number[]; problemNumber: number | null }
    | { kind: "problem-number"; problemNumber: number }
    | { kind: "statement"; tokens: string[] }
    | { kind: "empty" };

async function findMatchingTestIds(
    supabase: Supabase,
    f: Filters,
    tokens: readonly string[],
    year: number | null,
): Promise<number[]> {
    const runTestsQuery = async (nameTokens: readonly string[], seriesIds?: number[]) => {
        let q: any = supabase.from("tests").select("id");
        if (f.testId != null) q = q.eq("id", f.testId);
        if (f.seriesId != null && f.testId == null) q = q.eq("series_id", f.seriesId);
        if (seriesIds?.length) q = q.in("series_id", seriesIds);
        if (year != null) q = q.eq("year", year);
        for (const tok of nameTokens) {
            q = q.ilike("name", `%${escapeIlikePattern(tok)}%`);
        }
        const { data, error } = await q
            .order("year", { ascending: false, nullsFirst: false })
            .order("name")
            .order("id")
            .range(0, 199);
        if (error) throw error;
        return ((data ?? []) as Array<{ id: number }>).map((row) => row.id);
    };

    let testIds = await runTestsQuery(tokens);
    if (testIds.length === 0) {
        const compacted = compactContestTokens(tokens);
        if (compacted) testIds = await runTestsQuery(compacted);
    }
    if (testIds.length === 0 && f.seriesId == null && f.testId == null && tokens.length > 0) {
        const { data: seriesRows, error: seriesError } = await supabase
            .from("series")
            .select("id, name")
            .ilike("name", `%${escapeIlikePattern(tokens[0]!)}%`)
            .range(0, 49);
        if (!seriesError && seriesRows?.length) {
            const matchedSeries = (seriesRows as Array<{ id: number; name: string }>).filter((s) => {
                const lower = s.name.toLowerCase();
                return tokens.some((t) => lower.includes(t.toLowerCase()));
            });
            if (matchedSeries.length > 0) {
                const remainingTokens = tokens.filter(
                    (t) => !matchedSeries.every((s) => s.name.toLowerCase().includes(t.toLowerCase())),
                );
                testIds = await runTestsQuery(
                    remainingTokens,
                    matchedSeries.map((s) => s.id),
                );
            }
        }
    }
    return testIds;
}

async function resolveProblemSearch(supabase: Supabase, f: Filters): Promise<ResolvedProblemSearch> {
    const raw = f.search?.trim();
    if (!raw) return { kind: "none" };
    const parsed = parseProblemSearch(raw);
    if (!parsed) return { kind: "none" };
    if (parsed.kind === "ids") return { kind: "ids", ids: parsed.ids };

    if (parsed.year == null && parsed.tokens.length === 0 && parsed.problemNumber != null) {
        return { kind: "problem-number", problemNumber: parsed.problemNumber };
    }

    const testIds = await findMatchingTestIds(supabase, f, parsed.tokens, parsed.year);
    if (testIds.length > 0) {
        return { kind: "tests", testIds, problemNumber: parsed.problemNumber };
    }

    // Explicit contest+number query (e.g. "2023 FakeContest #15") with no matching test.
    if (parsed.problemNumber != null) {
        return { kind: "empty" };
    }

    const statementTokens = parsed.year != null ? [String(parsed.year), ...parsed.tokens] : parsed.tokens;
    if (statementTokens.length === 0) return { kind: "empty" };
    return { kind: "statement", tokens: statementTokens };
}

function applyResolvedSearchToIndex(query: any, resolved: ResolvedProblemSearch) {
    if (resolved.kind === "tests") {
        query = query.in("test_id", resolved.testIds);
        if (resolved.problemNumber != null) query = query.eq("n", resolved.problemNumber - 1);
    } else if (resolved.kind === "problem-number") {
        query = query.eq("n", resolved.problemNumber - 1);
    } else if (resolved.kind === "ids") {
        query = query.or(`problem_id.in.(${resolved.ids.join(",")}),canonical_id.in.(${resolved.ids.join(",")})`);
    }
    return query;
}

async function findStatementProblemIds(
    supabase: Supabase,
    f: Filters,
    tokens: readonly string[],
    limit = 200,
): Promise<number[]> {
    const needsTests = f.seriesId != null && f.testId == null;
    const selectStr = needsTests ? "id, tests!inner(id)" : "id";
    let q: any = supabase.from("problems").select(selectStr);
    q = applyPublicProblemPredicates(q, f, { kind: "none" }, { applyDifficulty: false });
    if (f.testId == null) q = q.is("canonical_id", null);
    for (const tok of tokens) {
        q = q.ilike("statement", `%${escapeIlikePattern(tok)}%`);
    }
    const { data, error } = await q.order("n").order("id").range(0, limit - 1);
    if (error) throw error;
    return ((data ?? []) as unknown as Array<{ id: number }>)
        .map((row) => row.id)
        .filter((id): id is number => id != null);
}

function applyPublicProblemPredicates(
    query: any,
    f: Filters,
    resolved: ResolvedProblemSearch,
    opts: { problemPrefix?: string; testPrefix?: string; ratingPrefix?: string; applyDifficulty?: boolean } = {},
) {
    const p = opts.problemPrefix ?? "";
    const t = opts.testPrefix ?? "tests.";
    const r = opts.ratingPrefix ?? "problem_ratings.";
    if (resolved.kind === "ids" && resolved.ids.length) {
        const expr = `id.in.(${resolved.ids.join(",")}),canonical_id.in.(${resolved.ids.join(",")})`;
        query = p ? query.or(expr, { referencedTable: p.slice(0, -1) }) : query.or(expr);
    } else if (resolved.kind === "tests" && resolved.testIds.length) {
        query = query.in(`${p}test_id`, resolved.testIds);
        if (resolved.problemNumber != null) query = query.eq(`${p}n`, resolved.problemNumber - 1);
    } else if (resolved.kind === "problem-number") {
        query = query.eq(`${p}n`, resolved.problemNumber - 1);
    } else if (resolved.kind === "statement") {
        if (f.testId == null) query = query.is(`${p}canonical_id`, null);
        for (const tok of resolved.tokens) {
            query = query.ilike(`${p}statement`, `%${escapeIlikePattern(tok)}%`);
        }
    }
    if (f.testId != null) query = query.eq(`${p}test_id`, f.testId);
    if (f.seriesId != null && f.testId == null) query = query.eq(`${t}series_id`, f.seriesId);
    if (f.seriesId != null && f.testId == null && f.divisions?.length) query = query.in(`${t}division`, f.divisions);
    if (f.seriesId != null && f.testId == null && f.formats?.length) query = query.in(`${t}format`, f.formats);
    if (f.seriesId != null && f.testId == null && f.year)
        query = query.gte(`${t}year`, f.year[0]).lte(`${t}year`, f.year[1]);
    if ((f.seriesId != null || f.testId != null) && f.problemNumbers)
        query = query.gte(`${p}n`, f.problemNumbers[0] - 1).lte(`${p}n`, f.problemNumbers[1] - 1);
    if (f.topic?.length) query = query.in(`${p}topic`, f.topic);
    if (f.tags?.length) query = applyRemoteTagFilter(query, f.tags, f.tagMatch ?? "all", `${p}tags`);
    if (f.quality) query = query.gte(`${p}quality`, f.quality[0]).lte(`${p}quality`, f.quality[1]);
    if (f.isComputational != null) query = query.eq(`${p}is_computational`, f.isComputational);
    if (f.verified != null) query = query.eq(`${p}verified`, f.verified);
    if (opts.applyDifficulty && f.difficulty) {
        query = query.eq(`${r}scope`, "overall").gte(`${r}rating`, f.difficulty[0]).lte(`${r}rating`, f.difficulty[1]);
    }
    return query;
}

async function sampleStratifiedIds(
    countQuery: () => Promise<{ count: number | null; error: unknown }>,
    sliceQuery: (from: number, to: number) => Promise<{ ids: number[]; error: unknown }>,
    seed: number,
): Promise<number[]> {
    const { count, error: countError } = await countQuery();
    if (countError) throw countError;
    const total = count ?? 0;
    if (total === 0) return [];
    const windows = stratifiedWindowRanges(total, seed);
    const results = await Promise.all(windows.map(({ from, to }) => sliceQuery(from, to)));
    const seen = new Set<number>();
    const ids: number[] = [];
    for (const res of results) {
        if (res.error) throw res.error;
        for (const id of res.ids) {
            if (seen.has(id)) continue;
            seen.add(id);
            ids.push(id);
        }
    }
    return seededShuffle(ids, seed);
}

async function fetchDiscoverRemoteIds(
    supabase: Supabase,
    f: Filters,
    resolved: ResolvedProblemSearch,
    seed: number,
    playerRating: number | null | undefined,
): Promise<number[]> {
    const search = f.search?.trim();
    const roundedRating = playerRating != null && Number.isFinite(playerRating) ? Math.round(playerRating) : null;
    const cacheKey = JSON.stringify({ kind: "auth", f, seed, roundedRating });
    const cache = getClientCache(discoverIdCache, supabase);
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    let effectiveResolved = resolved;
    if (resolved.kind === "statement") {
        const statementIds = await findStatementProblemIds(supabase, f, resolved.tokens);
        if (statementIds.length === 0) return [];
        effectiveResolved = { kind: "ids", ids: statementIds };
    }

    const unscoped = f.seriesId == null && f.testId == null && !search;
    const canPersonalize = unscoped && f.difficulty == null;
    const hasProgressFilter = Boolean(f.reviewStatus?.length);
    const baseFilters = search ? { ...f, search: undefined } : f;

    const buildQuery = (
        selectOpts: { count?: "exact"; head?: boolean } | undefined,
        opts: { qualityGuards: boolean; ratingBand?: [number, number]; unseenOnly?: boolean },
    ) => {
        let q = selectOpts
            ? supabase.from("user_problem_index").select("problem_id", selectOpts)
            : supabase.from("user_problem_index").select("problem_id");
        q = applyRemoteProblemFilters(q, baseFilters);
        q = applyResolvedSearchToIndex(q, effectiveResolved);
        if (opts.qualityGuards && !f.testId && !search) {
            q = q.is("canonical_id", null).eq("has_statement", true).eq("standalone", true);
            if (f.isComputational !== false) q = q.eq("answer_status", "known");
        }
        if (opts.ratingBand) {
            q = q.gte("rating", opts.ratingBand[0]).lte("rating", opts.ratingBand[1]);
        }
        if (opts.unseenOnly) {
            q = q.eq("times_seen", 0);
        }
        return q;
    };

    const runPass = (opts: { qualityGuards: boolean; ratingBand?: [number, number]; unseenOnly?: boolean }) =>
        sampleStratifiedIds(
            async () => {
                const { count, error } = await buildQuery({ count: "exact", head: true }, opts);
                return { count, error };
            },
            async (from, to) => {
                const { data, error } = await buildQuery(undefined, opts).order("problem_id").range(from, to);
                const ids = (data ?? []).map((row) => row.problem_id).filter((id): id is number => id != null);
                return { ids, error };
            },
            seed,
        );

    let ids: number[] = [];
    if (canPersonalize) {
        ids = await runPass({
            qualityGuards: true,
            ratingBand: discoverRatingBand(roundedRating),
            unseenOnly: !hasProgressFilter,
        });
    }
    if (ids.length < PAGE_SIZE) {
        const broad = await runPass({ qualityGuards: true });
        if (ids.length === 0) {
            ids = broad;
        } else {
            const seen = new Set(ids);
            for (const id of broad) {
                if (!seen.has(id)) {
                    seen.add(id);
                    ids.push(id);
                }
            }
        }
    }
    if (ids.length === 0 && !f.testId && !search) {
        ids = await runPass({ qualityGuards: false });
    }

    rememberCacheEntry(cache, cacheKey, ids);
    return ids;
}

async function fetchDiscoverPublicIds(
    supabase: Supabase,
    f: Filters,
    resolved: ResolvedProblemSearch,
    seed: number,
): Promise<number[]> {
    const search = f.search?.trim();
    const cacheKey = JSON.stringify({ kind: "public", f, seed });
    const cache = getClientCache(discoverIdCache, supabase);
    const cached = cache.get(cacheKey);
    if (cached) return cached;

    const unscoped = f.seriesId == null && f.testId == null && !search;
    const canBand = unscoped && f.difficulty == null;

    const buildQuery = (
        selectOpts: { count?: "exact"; head?: boolean } | undefined,
        opts: { qualityGuards: boolean; ratingBand?: [number, number] },
    ) => {
        const needsTests = f.seriesId != null && f.testId == null;
        const needsRatings = Boolean(f.difficulty || opts.ratingBand);
        const selectParts = ["id"];
        if (needsTests) selectParts.push("tests!inner(id)");
        if (needsRatings) selectParts.push("problem_ratings!inner(rating)");
        const selectStr = selectParts.join(", ");
        let q = selectOpts
            ? supabase.from("problems").select(selectStr, selectOpts)
            : supabase.from("problems").select(selectStr);
        q = applyPublicProblemPredicates(q, f, resolved, { applyDifficulty: Boolean(f.difficulty) });
        if (opts.qualityGuards && !f.testId && !search) {
            q = q.is("canonical_id", null).not("statement", "is", null).eq("standalone", true);
            if (f.isComputational !== false) q = q.eq("answer_status", "known");
        }
        if (opts.ratingBand) {
            q = q
                .eq("problem_ratings.scope", "overall")
                .gte("problem_ratings.rating", opts.ratingBand[0])
                .lte("problem_ratings.rating", opts.ratingBand[1]);
        }
        return q;
    };

    const runPass = (opts: { qualityGuards: boolean; ratingBand?: [number, number] }) =>
        sampleStratifiedIds(
            async () => {
                const { count, error } = await buildQuery({ count: "exact", head: true }, opts);
                return { count, error };
            },
            async (from, to) => {
                const { data, error } = await buildQuery(undefined, opts).order("id").range(from, to);
                const ids = ((data ?? []) as unknown as Array<{ id: number }>)
                    .map((row) => row.id)
                    .filter((id): id is number => id != null);
                return { ids, error };
            },
            seed,
        );

    const runRatingPivotSlices = async (band: [number, number]): Promise<number[]> => {
        const [lo, hi] = band;
        const sliceCount = 4;
        const perSliceLimit = 60;
        const span = Math.max(1, hi - lo);
        const rand = createSeededRng(seed ^ 0x9e3779b9);

        const slicePromises = Array.from({ length: sliceCount }, (_, i) => {
            const sliceLo = lo + (span * i) / sliceCount;
            const sliceHi = i === sliceCount - 1 ? hi : lo + (span * (i + 1)) / sliceCount;
            const pivot = sliceLo + rand() * Math.max(0, sliceHi - sliceLo) * 0.75;
            let q: any = supabase
                .from("problem_ratings")
                .select("problem_id, problems!inner(id)")
                .eq("scope", "overall")
                .gte("rating", pivot)
                .lte("rating", sliceHi);
            q = applyPublicProblemPredicates(q, f, resolved, {
                problemPrefix: "problems.",
                testPrefix: "problems.tests.",
                applyDifficulty: false,
            });
            q = q
                .is("problems.canonical_id", null)
                .not("problems.statement", "is", null)
                .eq("problems.standalone", true);
            if (f.isComputational !== false) q = q.eq("problems.answer_status", "known");
            return q.order("rating", { ascending: true }).order("problem_id", { ascending: true }).limit(perSliceLimit);
        });

        const responses = await Promise.all(slicePromises);
        const seen = new Set<number>();
        const picked: number[] = [];
        for (const res of responses) {
            if (res.error) throw res.error;
            for (const row of (res.data ?? []) as Array<{ problem_id?: number | null }>) {
                const id = row.problem_id;
                if (id == null || seen.has(id)) continue;
                seen.add(id);
                picked.push(id);
            }
        }
        return seededShuffle(picked, seed);
    };

    let ids: number[] = [];
    if (canBand) {
        ids = await runRatingPivotSlices(discoverRatingBand(null));
    }
    if (ids.length < PAGE_SIZE) {
        const broad = await runPass({ qualityGuards: true });
        if (ids.length === 0) {
            ids = broad;
        } else {
            const seen = new Set(ids);
            for (const id of broad) {
                if (!seen.has(id)) {
                    seen.add(id);
                    ids.push(id);
                }
            }
        }
    }
    if (ids.length === 0 && !f.testId && !search) {
        ids = await runPass({ qualityGuards: false });
    }

    rememberCacheEntry(cache, cacheKey, ids);
    return ids;
}

async function fetchPublicNewestIds(
    supabase: Supabase,
    f: Filters,
    resolved: ResolvedProblemSearch,
    neededCount: number,
): Promise<number[]> {
    const cacheKey = JSON.stringify({ f });
    const cache = getClientCache(publicNewestCache, supabase);
    let entry = cache.get(cacheKey);
    if (!entry) {
        entry = { ids: [], nextTestOffset: 0, exhausted: false };
        rememberCacheEntry(cache, cacheKey, entry);
    }

    let effectiveResolved = resolved;
    if (resolved.kind === "statement") {
        const statementIds = await findStatementProblemIds(supabase, f, resolved.tokens);
        if (statementIds.length === 0) {
            entry.exhausted = true;
            return entry.ids;
        }
        effectiveResolved = { kind: "ids", ids: statementIds };
    }

    while (entry.ids.length < neededCount && !entry.exhausted) {
        const problemSelect = f.difficulty
            ? "problems!inner(id, n, problem_ratings!inner(rating))"
            : "problems!inner(id, n)";
        let q: any = supabase.from("tests").select(`id, year, name, ${problemSelect}`);
        if (f.testId != null) q = q.eq("id", f.testId);
        if (effectiveResolved.kind === "tests") {
            q = q.in("id", effectiveResolved.testIds);
            if (effectiveResolved.problemNumber != null) {
                q = q.eq("problems.n", effectiveResolved.problemNumber - 1);
            }
        } else if (effectiveResolved.kind === "problem-number") {
            q = q.eq("problems.n", effectiveResolved.problemNumber - 1);
        } else if (effectiveResolved.kind === "ids" && effectiveResolved.ids.length) {
            q = q.or(
                `id.in.(${effectiveResolved.ids.join(",")}),canonical_id.in.(${effectiveResolved.ids.join(",")})`,
                { referencedTable: "problems" },
            );
        }
        if (f.seriesId != null && f.testId == null) q = q.eq("series_id", f.seriesId);
        if (f.seriesId != null && f.testId == null && f.divisions?.length) q = q.in("division", f.divisions);
        if (f.seriesId != null && f.testId == null && f.formats?.length) q = q.in("format", f.formats);
        if (f.seriesId != null && f.testId == null && f.year) q = q.gte("year", f.year[0]).lte("year", f.year[1]);
        if ((f.seriesId != null || f.testId != null) && f.problemNumbers) {
            q = q.gte("problems.n", f.problemNumbers[0] - 1).lte("problems.n", f.problemNumbers[1] - 1);
        }
        if (f.topic?.length) q = q.in("problems.topic", f.topic);
        if (f.tags?.length) q = applyRemoteTagFilter(q, f.tags, f.tagMatch ?? "all", "problems.tags");
        if (f.quality) q = q.gte("problems.quality", f.quality[0]).lte("problems.quality", f.quality[1]);
        if (f.isComputational != null) q = q.eq("problems.is_computational", f.isComputational);
        if (f.verified != null) q = q.eq("problems.verified", f.verified);
        if (f.difficulty) {
            q = q
                .eq("problems.problem_ratings.scope", "overall")
                .gte("problems.problem_ratings.rating", f.difficulty[0])
                .lte("problems.problem_ratings.rating", f.difficulty[1]);
        }

        const from = entry.nextTestOffset;
        const to = from + PUBLIC_NEWEST_TEST_BATCH - 1;
        const { data, error } = await q
            .order("year", { ascending: false, nullsFirst: false })
            .order("name")
            .order("id")
            .range(from, to);
        if (error) throw error;
        const testsBatch = (data ?? []) as Array<{ problems?: Array<{ id: number; n: number }> | null }>;
        for (const testRow of testsBatch) {
            const probs = [...(testRow.problems ?? [])].sort((a, b) => a.n - b.n || a.id - b.id);
            for (const p of probs) entry.ids.push(p.id);
        }
        entry.nextTestOffset += testsBatch.length;
        if (testsBatch.length < PUBLIC_NEWEST_TEST_BATCH) entry.exhausted = true;
    }

    return entry.ids;
}

export async function fetchProblems(
    supabase: Supabase,
    f: Filters = {},
    page = 0,
    options: ProblemFetchOptions = {},
): Promise<ProblemRow[]> {
    if (isBrowser() && catalogReadRuntime.effective === "local") {
        return fetchLocalProblems(f, page, options);
    }
    try {
        const rows = await fetchRemoteProblems(supabase, f, page, options);
        if (isBrowser()) catalogReadRuntime.noteRemoteSuccess();
        return rows;
    } catch (error) {
        if (!isBrowser()) throw error;
        if (isRemoteConnectivityError(error)) catalogReadRuntime.noteRemoteFailure();
        return fetchLocalProblems(f, page, options);
    }
}

/** Anonymous Library query: catalog-only fields, with no per-user embeds/RPCs. */
export async function fetchPublicProblems(
    supabase: Supabase,
    f: Filters = {},
    page = 0,
    options: ProblemFetchOptions = {},
): Promise<ProblemRow[]> {
    if (isBrowser() && catalogReadRuntime.effective === "local") {
        return fetchLocalProblems(f, page, options);
    }
    const sort = effectiveProblemSort(f);
    try {
        const resolved = await resolveProblemSearch(supabase, f);
        if (resolved.kind === "empty") return [];

        if (sort === "discover") {
            const seed = options.seed ?? createBrowseSeed();
            const shuffledIds = await fetchDiscoverPublicIds(supabase, f, resolved, seed);
            const [from, to] = pageRange(page);
            const pageIds = shuffledIds.slice(from, to + 1);
            const rows = await hydratePublicProblems(supabase, pageIds);
            if (isBrowser()) catalogReadRuntime.noteRemoteSuccess();
            return rows;
        }

        if (sort === "rating-asc" || sort === "rating-desc") {
            const needsTests = f.seriesId != null && f.testId == null;
            const problemEmbed = needsTests ? "problems!inner(id, tests!inner(id))" : "problems!inner(id)";
            let query: any = supabase
                .from("problem_ratings")
                .select(`problem_id, rating, ${problemEmbed}`)
                .eq("scope", "overall");
            if (f.difficulty) {
                query = query.gte("rating", f.difficulty[0]).lte("rating", f.difficulty[1]);
            }
            query = applyPublicProblemPredicates(query, f, resolved, {
                problemPrefix: "problems.",
                testPrefix: "problems.tests.",
            });
            const { data, error } = await query
                .order("rating", { ascending: sort === "rating-asc" })
                .order("problem_id")
                .range(...pageRange(page));
            if (error) throw error;
            const pageIds = ((data ?? []) as Array<{ problem_id: number }>)
                .map((row) => row.problem_id)
                .filter((id): id is number => id != null);
            const rows = await hydratePublicProblems(supabase, pageIds);
            if (isBrowser()) catalogReadRuntime.noteRemoteSuccess();
            return rows;
        }

        if (sort === "newest") {
            const [from, to] = pageRange(page);
            const orderedIds = await fetchPublicNewestIds(supabase, f, resolved, to + 1);
            const pageIds = orderedIds.slice(from, to + 1);
            const rows = await hydratePublicProblems(supabase, pageIds);
            if (isBrowser()) catalogReadRuntime.noteRemoteSuccess();
            return rows;
        }

        const ratingSelect = f.difficulty ? "problem_ratings!inner(scope, rating, rd, attempts)" : RATING_SELECT;
        let query = supabase.from("problems").select(`*, ${TESTS_EMBED_INNER}, ${ratingSelect}`);
        query = applyPublicProblemPredicates(query, f, resolved, { applyDifficulty: Boolean(f.difficulty) });
        const { data, error } = await query
            .order("n")
            .order("id")
            .range(...pageRange(page));
        if (error) throw error;
        const rows = normalizePublicProblemRows(
            (data ?? []) as unknown as Array<
                ProblemRow & { problem_ratings?: (ProblemRating & { scope: string })[] | null }
            >,
        );
        if (isBrowser()) catalogReadRuntime.noteRemoteSuccess();
        return rows;
    } catch (error) {
        if (!isBrowser()) throw error;
        if (isRemoteConnectivityError(error)) catalogReadRuntime.noteRemoteFailure();
        throw error;
    }
}

async function fetchRemoteProblems(
    supabase: Supabase,
    f: Filters = {},
    page = 0,
    options: ProblemFetchOptions = {},
): Promise<ProblemRow[]> {
    // Page ids through the caller-scoped flat index first. Personal-state filters
    // therefore run before pagination and null means truly unassessed/no plan,
    // including problems with no problem_progress row.
    const resolved = await resolveProblemSearch(supabase, f);
    if (resolved.kind === "empty") return [];

    const sort: ProblemSort = effectiveProblemSort(f);
    if (sort === "discover") {
        const seed = options.seed ?? createBrowseSeed();
        const isUnscopedDiscover =
            f.seriesId == null && f.testId == null && !f.search?.trim() && resolved.kind === "none";
        if (isUnscopedDiscover && typeof supabase.rpc === "function") {
            const singleReviewStatus = f.reviewStatus?.length === 1 ? f.reviewStatus[0] : null;
            // Single-RTT RPC handles all common unscoped Discover queries cleanly;
            // fall back when quality range, unverified-only, or multi-status filters are set.
            const canUseSingleRtt =
                (!f.reviewStatus || f.reviewStatus.length <= 1) &&
                f.quality == null &&
                f.verified !== false;
            if (canUseSingleRtt) {
                const rpcParams: Record<string, unknown> = {
                    seed,
                    page,
                    pageSize: PAGE_SIZE,
                };
                if (options.playerRating != null && Number.isFinite(options.playerRating)) {
                    rpcParams.playerRating = Math.round(options.playerRating);
                }
                if (f.difficulty) {
                    rpcParams.ratingMin = f.difficulty[0];
                    rpcParams.ratingMax = f.difficulty[1];
                }
                if (f.topic?.length) rpcParams.topics = f.topic;
                if (f.tags?.length) {
                    const match = f.tagMatch ?? "all";
                    rpcParams.tags = expandTagFlat(f.tags);
                    rpcParams.tagMatch = match;
                    if (match === "all") {
                        const groups = expandTagGroups(f.tags);
                        if (groups.length > 0) rpcParams.tagGroups = groups;
                    }
                }
                if (f.verified === true) rpcParams.verifiedOnly = true;
                if (typeof f.isComputational === "boolean") rpcParams.computational = f.isComputational;
                if (f.isComputational !== false) rpcParams.answerAvailability = "with";
                if (singleReviewStatus) rpcParams.reviewStatus = singleReviewStatus;

                const { data: rpcData, error: rpcError } = await supabase.rpc("library_discover_problems", {
                    p_params: rpcParams as unknown as Json,
                });
                if (!rpcError && rpcData && typeof rpcData === "object") {
                    const items = (rpcData as { items?: unknown }).items;
                    if (Array.isArray(items)) {
                        return (items as Array<ProblemRow & ProblemEmbeds>).map(normalizeEmbeds);
                    }
                }
            }
        }
        let effectiveRating = options.playerRating;
        if (effectiveRating == null && options.resolvePlayerRating) {
            effectiveRating = await options.resolvePlayerRating();
        }
        const shuffledIds = await fetchDiscoverRemoteIds(supabase, f, resolved, seed, effectiveRating);
        const [from, to] = pageRange(page);
        return hydrateRemoteProblems(supabase, shuffledIds.slice(from, to + 1));
    }

    // Fast direct statement search when no personal-state / difficulty index filters apply.
    const hasIndexOnlyFilters = Boolean(f.reviewStatus?.length || f.difficulty);
    if (resolved.kind === "statement" && sort === "number" && !hasIndexOnlyFilters) {
        let query: any = supabase
            .from("problems")
            .select(
                `*, ${TESTS_EMBED_INNER}, ${PROGRESS_SELECT}, ${RATING_SELECT}, ${CANONICAL_STATE_SELECT}`,
            );
        query = applyPublicProblemPredicates(query, f, resolved, { applyDifficulty: false });
        const { data, error } = await query
            .order("n")
            .order("id")
            .range(...pageRange(page));
        if (error) throw error;
        return ((data ?? []) as unknown as Array<ProblemRow & ProblemEmbeds>).map(normalizeEmbeds);
    }

    let effectiveResolved = resolved;
    if (resolved.kind === "statement") {
        const statementIds = await findStatementProblemIds(supabase, f, resolved.tokens);
        if (statementIds.length === 0) return [];
        effectiveResolved = { kind: "ids", ids: statementIds };
    }

    const baseFilters = f.search?.trim() ? { ...f, search: undefined } : f;
    let index = supabase.from("user_problem_index").select("problem_id");
    index = applyRemoteProblemFilters(index, baseFilters);
    index = applyResolvedSearchToIndex(index, effectiveResolved);

    if (sort === "newest") {
        index = index.order("year", { ascending: false, nullsFirst: false }).order("n").order("problem_id");
    } else if (sort === "rating-asc") {
        index = index.order("rating", { ascending: true, nullsFirst: false }).order("problem_id");
    } else if (sort === "rating-desc") {
        index = index.order("rating", { ascending: false, nullsFirst: false }).order("problem_id");
    } else {
        index = index.order("n").order("problem_id");
    }

    const { data: idRows, error: indexError } = await index.range(...pageRange(page));
    if (indexError) throw indexError;
    const ids = (idRows ?? []).map((row) => row.problem_id).filter((id): id is number => id != null);
    return hydrateRemoteProblems(supabase, ids);
}

/** Parse a toolbar query as a deduplicated list of positive integer ids. */
export function parseLibrarySearchIds(input: string): number[] | null {
    return parseProblemSearchIds(input);
}

/**
 * Look up rows by id for a given level. Used by the Find page (debugging / ad-hoc
 * lookup). Unlike {@link fetchProblems}, problems LEFT-join their test (`tests(...)`
 * not `tests!inner`) so a problem with a null `test_id` still surfaces.
 */
export async function fetchByIds(
    supabase: Supabase,
    level: Level,
    ids: number[],
): Promise<(SeriesRow | TestRow | ProblemRow)[]> {
    if (ids.length === 0) return [];
    if (level === "problems" && isBrowser() && catalogReadRuntime.effective === "local") {
        const result = await localBrowse({ search: ids.join(",") }, 0, Math.max(ids.length, PAGE_SIZE));
        return result.problems.map(localProblemRow);
    }
    if (level === "series") {
        const { data, error } = await supabase.from("series").select("*").in("id", ids);
        if (error) throw error;
        return data ?? [];
    }
    if (level === "tests") {
        const { data, error } = await supabase.from("tests").select("*, series(name)").in("id", ids);
        if (error) throw error;
        return (data ?? []) as unknown as TestRow[];
    }
    try {
        const { data, error } = await supabase
            .from("problems")
            .select(`*, ${TESTS_EMBED}, ${PROGRESS_SELECT}, ${RATING_SELECT}, ${CANONICAL_STATE_SELECT}`)
            .in("id", ids);
        if (error) throw error;
        if (isBrowser()) catalogReadRuntime.noteRemoteSuccess();
        return ((data ?? []) as unknown as Array<ProblemRow & ProblemEmbeds>).map(normalizeEmbeds);
    } catch (error) {
        if (!isBrowser()) throw error;
        if (isRemoteConnectivityError(error)) catalogReadRuntime.noteRemoteFailure();
        const result = await localBrowse({ search: ids.join(",") }, 0, Math.max(ids.length, PAGE_SIZE));
        return result.problems.map(localProblemRow);
    }
}

/**
 * Lightweight test list (id, name, year, default time limit) for pickers such as
 * the Test-session creator. Newest first; unpaginated (bounded by the API's
 * `max_rows`).
 */
/**
 * A test as needed by the new-session (Test format) picker: identity plus the
 * fields that drive the client-side timing rule ({@link import("./test-timing")}).
 * `problemCount` is the count of `problems` rows the test owns, derived from the
 * PostgREST `problems(count)` embed.
 */
export type TestSummary = Pick<
    TestRow,
    "id" | "name" | "year" | "series_id" | "division" | "format" | "time_limit_seconds" | "coupling_mode"
> & {
    problemCount: number;
};

export async function fetchAllTests(supabase: Supabase): Promise<TestSummary[]> {
    const { data, error } = await supabase
        .from("tests")
        .select("id, name, year, series_id, division, format, time_limit_seconds, coupling_mode, problem_count")
        .order("year", { ascending: false, nullsFirst: false })
        .order("name");
    if (error) throw error;
    return (data ?? []).map(({ problem_count, ...rest }) => ({
        ...rest,
        problemCount: problem_count ?? 0,
    }));
}

/** Fetch all tests belonging to a specific series, newest first. */
export async function fetchTestsForSeries(supabase: Supabase, seriesId: number | string): Promise<TestSummary[]> {
    const numId = typeof seriesId === "string" ? Number(seriesId) : seriesId;
    const { data, error } = await supabase
        .from("tests")
        .select("id, name, year, series_id, division, format, time_limit_seconds, coupling_mode, problem_count")
        .eq("series_id", numId)
        .order("year", { ascending: false, nullsFirst: false })
        .order("name");
    if (error) throw error;
    return (data ?? []).map(({ problem_count, ...rest }) => ({
        ...rest,
        problemCount: problem_count ?? 0,
    }));
}

/**
 * Single-PK lookup for a test's structured context blocks (Power Round
 * definitions, section preambles). Keeps problem & test list queries lightweight.
 */
export async function fetchTestContextBlocks(supabase: Supabase, testId: number): Promise<TestContextBlock[]> {
    if (!Number.isInteger(testId) || testId <= 0) return [];
    if (isBrowser() && catalogReadRuntime.effective === "local") return [];
    const { data, error } = await supabase.from("tests").select("context_blocks").eq("id", testId).maybeSingle();
    if (error) throw error;
    return parseTestContextBlocks(data?.context_blocks);
}

/** Lightweight `{id, name}` list to populate the series filter combobox. */
export async function fetchAllSeries(supabase: Supabase): Promise<Pick<SeriesRow, "id" | "name">[]> {
    if (isBrowser() && catalogReadRuntime.effective === "local") return fetchLocalSeriesOptions();
    try {
        const data = await loadCatalogSeries(supabase);
        if (isBrowser()) catalogReadRuntime.noteRemoteSuccess();
        return data;
    } catch (error) {
        if (!isBrowser()) throw error;
        catalogReadRuntime.noteRemoteFailure();
        return fetchLocalSeriesOptions();
    }
}

/**
 * Synchronously peeks cached online catalog tags (memory or localStorage SWR)
 * so tag pickers render immediately without a loading flash. Returns `null`
 * while in offline/local mode.
 */
export function peekAllTags(): CatalogTag[] | null {
    if (isBrowser() && catalogReadRuntime.effective === "local") return null;
    return peekCatalogTags();
}

/** Canonical, topic-grouped tag catalog with problem counts (edge-cached online, derived locally offline). */
export async function fetchAllTags(supabase: Supabase): Promise<CatalogTag[]> {
    if (isBrowser() && catalogReadRuntime.effective === "local") return fetchLocalTagCatalog();
    try {
        const data = await loadCatalogTags(supabase);
        if (isBrowser()) catalogReadRuntime.noteRemoteSuccess();
        return data;
    } catch (error) {
        if (!isBrowser()) throw error;
        if (isRemoteConnectivityError(error)) catalogReadRuntime.noteRemoteFailure();
        return fetchLocalTagCatalog().catch(() => []);
    }
}

export class LocalCatalogUnavailable extends Error {
    constructor(public readonly reason: "signed-out" | "not-downloaded" | "storage-unavailable") {
        super(
            reason === "signed-out"
                ? "Open ProblemCloud online once before using downloaded content."
                : reason === "not-downloaded"
                  ? "This view is not present in your downloaded content."
                  : "Downloaded content is unavailable in this browser profile.",
        );
        this.name = "LocalCatalogUnavailable";
    }
}

async function localBrowse(filters: Filters, page: number, limit = PAGE_SIZE, options: ProblemFetchOptions = {}) {
    try {
        const { offlineRepository } = await import("#lib/offline/browser.js");
        const repository = await offlineRepository();
        const marker = await repository.getAccountMarker();
        if (!marker) throw new LocalCatalogUnavailable("signed-out");
        const query: BrowseQuery = {
            version: 2,
            intent: BROWSE_INTENT,
            userId: marker.userId,
            packageIds: [],
            filters,
            sort: effectiveProblemSort(filters),
            seed: options.seed,
            playerRating: options.playerRating,
            offset: page * limit,
            limit,
        };
        const result = await repository.browseProblems(query);
        if (result.status === "package_unavailable") throw new LocalCatalogUnavailable("not-downloaded");
        if (result.status === "not_downloaded") throw new LocalCatalogUnavailable("not-downloaded");
        catalogReadRuntime.noteLocalRead();
        return result;
    } catch (error) {
        if (error instanceof LocalCatalogUnavailable) throw error;
        throw new LocalCatalogUnavailable("storage-unavailable");
    }
}

function localProblemRow(row: OfflineBrowseProblem): ProblemRow {
    const p = row.problem;
    const placement = row.placement;
    return {
        id: placement.placementId,
        canonical_id: placement.placementId === row.canonicalId ? null : row.canonicalId,
        sync_key: null,
        test_id: placement.testId,
        n: placement.problemNumber,
        statement: p.statement,
        topic: p.topic,
        choices: p.choices,
        answer_index: p.answerIndex,
        answer_status: p.answerStatus,
        official_solutions: p.officialSolutions,
        verified: p.verified,
        is_computational: p.isComputational,
        response_kind: p.responseKind,
        aops_id: p.aopsId,
        tags: p.tags,
        quality: p.quality,
        notes: p.notes,
        source_links: null,
        standalone: p.standalone ?? true,
        coupling_kind: p.couplingKind ?? null,
        bundle_key: p.bundleKey ?? null,
        built_at: p.builtAt,
        progress: row.progress,
        rating: row.rating
            ? {
                  rating: row.rating.rating,
                  rd: row.rating.rd,
                  attempts: row.rating.attempts,
              }
            : null,
        tests: placement.test
            ? {
                  name: placement.test.name,
                  series_id: placement.test.seriesId,
                  series: placement.series ? { name: placement.series.name } : null,
                  aops_category_id: placement.test.aopsCategoryId,
                  division: placement.test.division,
                  format: placement.test.format,
                  coupling_mode: placement.test.couplingMode ?? null,
              }
            : null,
    };
}

async function fetchLocalProblems(
    filters: Filters,
    page: number,
    options: ProblemFetchOptions = {},
): Promise<ProblemRow[]> {
    const result = await localBrowse(filters, page, PAGE_SIZE, options);
    return result.problems.map(localProblemRow);
}

async function fetchLocalSeriesOptions(): Promise<Pick<SeriesRow, "id" | "name">[]> {
    const rows = new Map<number, string>();
    for (let page = 0; ; page += 1) {
        const result = await localBrowse({}, page, 10_000);
        for (const problem of result.problems) {
            if (problem.placement.series) rows.set(problem.placement.series.id, problem.placement.series.name);
        }
        if (result.problems.length < 10_000) break;
    }
    return [...rows].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

async function fetchLocalTagCatalog(): Promise<CatalogTag[]> {
    const { offlineRepository } = await import("#lib/offline/browser.js");
    const repository = await offlineRepository();
    const marker = await repository.getAccountMarker();
    if (!marker) throw new LocalCatalogUnavailable("signed-out");
    const rawRows: RawCatalogTag[] = await repository.getTagCounts(marker.userId);
    catalogReadRuntime.noteLocalRead();
    return mergeRawTagCounts(rawRows);
}
