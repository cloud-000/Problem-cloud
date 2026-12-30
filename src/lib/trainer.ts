import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "#lib/types/database.types.js";
import {
    TESTS_EMBED,
    TESTS_EMBED_INNER,
    PROGRESS_SELECT,
    RATING_SELECT,
    CANONICAL_STATE_SELECT,
    PUBLIC_CANONICAL_STATE_SELECT,
    normalizeEmbeds,
    type ProblemRow,
} from "#lib/library.js";
import type { ProblemProgress } from "#lib/progress.js";
import type { Pacing } from "#lib/test-timing.js";
import type { TargetPaceMode } from "#lib/pacing.js";
import { hasComparableAnswer } from "#lib/problem-response.js";
import {
    applyRemoteTagFilter,
    expandTagFlat,
    expandTagGroups,
    type TagMatchMode,
} from "#lib/tags.js";
export type { ProblemProgress } from "#lib/progress.js";

type Supabase = SupabaseClient<Database>;

export type PracticeMode = "new" | "review" | "skipped" | "list" | "mixed";

/**
 * The session *format* — how the whole practice run behaves — as opposed to
 * `PracticeMode`, which only chooses where problems are drawn from. "practice" is
 * the free-form default; "test" pins the session to one test and defers grading.
 * (Room reserved for a future "relay" format.)
 */
export type SessionFormat = "practice" | "test";

/** Curved mock template identifier persisted on generated-mock test sessions. */
export type MockTemplateId = "mock_aime" | "mock_amc12" | "mock_amc10" | "ladder_5";

export type Range = [number, number];

/** PostgreSQL integer counter ceiling, also used as an open upper bound. */
export const MAX_HISTORY_COUNT = 2_147_483_647;

export type PracticeSettings = {
    mode: PracticeMode;
    historyVersion?: 1;
    lastSubmissionWindow?: "within" | "outside";
    historyOrder?: "random" | "oldest";
    // Session format. Defaults to "practice"; reads must tolerate older snapshots
    // that predate this field (treat a missing value as "practice").
    format: SessionFormat;
    // Test-format only: the test whose problems are worked through, in order, and
    // the total time allotment in seconds (null = unlimited / untimed).
    testId: number | null;
    // Test-format only: optional focus onto one multi-problem bundle (e.g. a
    // relay chain or cyclic Guts triplet) inside `testId`. When set, the test
    // runner filters to that bundle in solve order. Optional for older snapshots.
    bundleKey?: string | null;
    // Test-format only (untimed/focused bundle practice): allows revealing the
    // official answer of an upstream relay problem when stuck so downstream
    // problems can still be practiced. Never honored on timed tests. Optional for
    // older snapshots.
    allowUpstreamReveal?: boolean;
    // Test-format custom Timed Set: explicit ordered problem IDs drawn at creation
    // time when `testId` is null. Uses the exact same pooled test UI & results.
    problemIds?: number[] | null;
    // Test-format generated mock: identifies the curved mock template used to draw
    // `problemIds` so Past Results and official scoring can distinguish generated
    // mocks from ad-hoc custom timed sets. Optional for older snapshots.
    mockTemplateId?: MockTemplateId | null;
    timeLimitSeconds: number | null;
    // Test-format only: how the test's time is spent. `pooled` (or absent) is the
    // historical single-clock behavior; `segmented` splits the test into
    // independently-timed segments (MATHCOUNTS Target/Countdown) that lock in
    // order without carrying time over. `timeLimitSeconds` above is kept in sync
    // as the "≈ total" for display/summary. Optional so older snapshots (which
    // predate segmentation) are tolerated as pooled.
    pacing?: Pacing | null;
    // Test-format only: strict expiry (default) hard-locks a segment and
    // auto-advances at 0:00; lenient lets the segment clock run red and overrun
    // until the user submits. Only meaningful for segmented pacing. Optional so
    // older snapshots are tolerated (treated as strict).
    strictTiming?: boolean;
    // Test-format only: allow pausing the session clock (a creation-time opt-in).
    // Tests default to no-pause (a mock should run uninterrupted); flipping this on
    // restores the pause affordance the practice format always has. Optional so
    // older snapshots are tolerated (treated as false / no pause).
    allowPause?: boolean;
    // Test-format only, segmented Countdown (single-problem segments) only: grade
    // and reveal each problem's outcome the moment its segment is submitted, rather
    // than deferring every reveal to the end. Final grading/recording is unchanged
    // (still one append-only grade at submitTest); this only surfaces the outcome
    // early. Optional so older snapshots are tolerated (treated as false).
    revealPerSegment?: boolean;
    // UI-only preference for a minimal trainer surface. Stored in session
    // settings jsonb alongside the draw filters.
    focusMode: boolean;
    // Practice-format only: how many attempts the user gets per problem before it
    // is finalized as incorrect. Re-submitting an already-tried answer doesn't
    // consume a try. Optional so older snapshots are tolerated (treated as 2).
    triesPerProblem?: number;
    // Practice-format only: a per-problem answering time limit in seconds. When
    // set, the trainer runs a countdown on the current problem and, at zero,
    // auto-finishes it in place — grading the entered answer (forced final, no
    // retries), else recording a skip — and reveals it; the user advances. Editable
    // mid-problem, so the countdown window rebases rather than expiring the problem
    // retroactively (`rebaseCountdownBaseline`, `#lib/countdown`). `null`/absent =
    // untimed (count-up). Optional so older snapshots are tolerated.
    perProblemSeconds?: number | null;
    // Soft target pace: `"auto"` resolves per-problem target time from contest-band
    // defaults (`#lib/pacing`), `"custom"` uses `targetPaceSeconds`, and `"off"`
    // hides soft checkpoints. Applies to both Practice checkpoints and slow-solve
    // thresholds on Timed Sets / Mocks. Older snapshots default to `"auto"`.
    targetPaceMode?: TargetPaceMode;
    targetPaceSeconds?: number | null;
    // Adaptive difficulty. When on, every draw is constrained to problems whose
    // overall Glicko rating sits within `adaptiveRange` points of the player's
    // live rating, falling back to the nearest-rated matching problem and then
    // an unrated draw when the band is empty. History filters are never relaxed. Optional so
    // older session snapshots are tolerated (adaptive treated as on by default).
    adaptive?: boolean;
    adaptiveRange?: number;
    seriesIds?: string[]; // Optional for backward compatibility with older snapshots
    // Per-series test-level draw scope. Keyed by series id (string, matching
    // `seriesIds`); each entry narrows *that* series' draws to the chosen
    // divisions, formats, problem-number range, and/or year range (an empty
    // axis = no narrowing on that axis). `problemNumbers` is 1-based inclusive
    // (`problems.n + 1`); omit it for the full number line. `yearRange` is
    // inclusive on `tests.year`; omit it for that series' full span. Because
    // division/format vocabulary is per-series, the draw is an OR-of-ANDs
    // across series (see {@link seriesScopeFilter}), so one series' "State"
    // never leaks onto another. Entries for series not in `seriesIds` are
    // ignored. Optional so older snapshots are tolerated (no constraint).
    // NOTE: `formats` (paper type — Sprint/Target/Team) is distinct from
    // `format` (SessionFormat) above; don't conflate.
    seriesScopes?: Record<
        string,
        {
            divisions: string[];
            formats: string[];
            problemNumbers?: [number, number];
            yearRange?: [number, number];
        }
    >;
    // Problem-attribute filters — apply to every mode.
    topic: string[];
    /** Canonical tag slugs to filter by. Optional for backward compatibility with older snapshots. */
    tags?: string[];
    /** Multi-tag matching mode for Practice (`"any"` default, or `"all"`). */
    tagMatch?: TagMatchMode;
    difficulty: Range;
    verifiedOnly: boolean;
    computational: boolean | null;
    // Reference-answer coverage. "with" = a known, comparable reference answer;
    // "without" = source-missing or needs-review problems where users can help;
    // "any" = no coverage restriction. Optional so older snapshots are tolerated.
    answerAvailability?: "with" | "without" | "any";
    // Solution availability. "with" = only problems with at least one official
    // solution; "without" = only those with none; "any" = both. Optional so older
    // session snapshots without it are tolerated (treated as "any").
    solutionAvailability?: "with" | "without" | "any";
    // History filters apply to every online draw. `null` = "Any".
    timesSeen: Range | null;
    timesReviewed: Range | null;
    timesCorrect: Range | null;
    timesSkipped: Range | null;
    lastSubmissionDays: number | null; // window on last_submission_at, including skips
    lastOutcome: "any" | "correct" | "incorrect";
};

/**
 * Per-format behavior flags consumed by the practice view, so format differences
 * are declared in one place rather than scattered as `if (format === …)` checks.
 * "practice" is the historical behavior; "test" defers grading and keeps every
 * problem editable (no per-problem freeze) until a single final submission.
 */
export const FORMAT_BEHAVIOR: Record<
    SessionFormat,
    {
        /** Freeze a problem once navigated away from (practice) vs. keep editable (test). */
        freezeOnNavigate: boolean;
        /** Grade + record each answer immediately (practice) vs. all at the end (test). */
        gradeImmediately: boolean;
        /** Reveal correct/incorrect state on the answer UI as you go. */
        revealAnswerState: boolean;
        /** Show the running solved/incorrect/skipped chips, bar and status tags. */
        showLiveFeedback: boolean;
        /** Allow pausing the timer. */
        allowPause: boolean;
    }
> = {
    practice: {
        freezeOnNavigate: true,
        gradeImmediately: true,
        revealAnswerState: true,
        showLiveFeedback: true,
        allowPause: true,
    },
    test: {
        freezeOnNavigate: false,
        gradeImmediately: false,
        revealAnswerState: false,
        showLiveFeedback: false,
        allowPause: false,
    },
};

export type PracticeSource = "practice" | "review";

export type PracticeAttempt = {
    problemId: number;
    selectedChoice: number | null;
    correct: boolean | null;
    elapsedMs: number;
    skipped: boolean;
    flagged: boolean;
};

/** Cross-load state for forward progress through matching problems. */
export type PracticeSession = {
    /** Problem ids already shown this session (avoids repeats / advances queues). */
    shownIds: Set<number>;
    /** Monotonic count of successful draws. */
    drawIndex: number;
};

export type PracticeResult = {
    problem: ProblemRow | null;
    source: PracticeSource;
    progress: ProblemProgress | null;
};

const PROBLEM_SELECT = `*, ${TESTS_EMBED}`;
const FALLBACK_PAGE_SIZE = 25;

/** Adaptive difficulty: default half-width of the rating band (points ±). */
export const ADAPTIVE_RANGE_DEFAULT = 200;
/** Slider bounds for the adaptive rating-band half-width. */
export const ADAPTIVE_RANGE_BOUNDS: Range = [50, 600];

/**
 * Bounds for the manual Difficulty control, which is a Glicko-rating band on the
 * problem's overall rating (the deprecated `problems.difficulty` column is dead —
 * every row is 0 — so difficulty now targets the live rating). Only consulted when
 * Adaptive difficulty is off; adaptive centers its own band on the player instead.
 * Wide enough to cover the corpus (currently ~500–2400) with headroom.
 */
export const RATING_RANGE: Range = [500, 2500];

/**
 * Resolve the manual Difficulty range into a rating band, or `null` for "no
 * constraint". Returns null at (or beyond) full range, and — defensively —
 * whenever the stored range sits entirely below the rating floor, which is how a
 * legacy snapshot (difficulty in the old 0–100 domain) reads; those must not be
 * interpreted as a 0–100 *rating* band (which would match nothing).
 */
function manualRatingBand(range: Range | undefined): [number, number] | null {
    if (!range) return null;
    const [rawLo, rawHi] = range;
    if (rawHi < RATING_RANGE[0]) return null;
    const lo = Math.max(rawLo, RATING_RANGE[0]);
    const hi = Math.min(rawHi, RATING_RANGE[1]);
    if (lo <= RATING_RANGE[0] && hi >= RATING_RANGE[1]) return null;
    if (lo > hi) return null;
    return [lo, hi];
}

/**
 * Settings augmented with a resolved rating band for adaptive draws. The band is
 * `[center - range, center + range]` around the player's live rating, computed
 * once per draw in {@link nextPracticeProblem}; `null` disables adaptive filtering
 * for this draw (adaptive off, or no player rating yet). Never persisted — it is
 * derived at draw time and layered over the stored {@link PracticeSettings}.
 */
type ResolvedSettings = PracticeSettings & {
    ratingBand?: [number, number] | null;
    historyNow?: number;
};

export function createSession(): PracticeSession {
    return { shownIds: new Set<number>(), drawIndex: 0 };
}

/**
 * The canonical default practice settings. Used to seed the panel for root
 * (ungrouped) practice and to snapshot settings when starting a new session
 * from the hub (where there is no live panel to read from).
 */
export function defaultPracticeSettings(): PracticeSettings {
    return {
        mode: "new",
        historyVersion: 1,
        lastSubmissionWindow: "outside",
        historyOrder: "random",
        format: "practice",
        testId: null,
        problemIds: null,
        timeLimitSeconds: null,
        focusMode: false,
        triesPerProblem: 2,
        perProblemSeconds: null,
        targetPaceMode: "auto",
        targetPaceSeconds: null,
        seriesIds: [],
        seriesScopes: {},
        topic: [],
        tags: [],
        tagMatch: "any",
        difficulty: [...RATING_RANGE],
        verifiedOnly: false,
        computational: null,
        answerAvailability: "with",
        solutionAvailability: "any",
        adaptive: true,
        adaptiveRange: ADAPTIVE_RANGE_DEFAULT,
        timesSeen: null,
        timesReviewed: null,
        timesCorrect: null,
        timesSkipped: null,
        lastSubmissionDays: null,
        lastOutcome: "any",
    };
}

/**
 * Default settings for a Test-format session pinned to `testId`. The draw filters
 * are irrelevant (problems come straight from the test, in order), so this just
 * overrides format/test/time onto the practice defaults.
 */
export function defaultTestSettings(
    testId: number,
    timeLimitSeconds: number | null,
    pacing: Pacing | null = null,
    strictTiming = true,
    allowPause = false,
    revealPerSegment = false,
    targetPaceMode: TargetPaceMode = "auto",
    targetPaceSeconds: number | null = null,
    options: {
        bundleKey?: string | null;
        allowUpstreamReveal?: boolean;
    } = {},
): PracticeSettings {
    const bundleKey = options.bundleKey?.trim() || null;
    const allowUpstreamReveal = Boolean(options.allowUpstreamReveal && timeLimitSeconds == null);
    return {
        ...defaultPracticeSettings(),
        format: "test",
        testId,
        problemIds: null,
        timeLimitSeconds,
        pacing,
        strictTiming,
        allowPause,
        revealPerSegment,
        targetPaceMode,
        targetPaceSeconds,
        ...(bundleKey ? { bundleKey } : {}),
        ...(allowUpstreamReveal ? { allowUpstreamReveal: true } : {}),
    };
}

/**
 * Default settings for a focused untimed practice session on a single linked
 * bundle (relay chain, cyclic triplet, or shared-context set) within `testId`.
 */
export function defaultBundleTestSettings(
    testId: number,
    bundleKey: string,
    options: { allowUpstreamReveal?: boolean; allowPause?: boolean } = {},
): PracticeSettings {
    return defaultTestSettings(
        testId,
        null,
        { kind: "pooled", totalSeconds: null },
        true,
        options.allowPause ?? true,
        false,
        "auto",
        null,
        {
            bundleKey,
            allowUpstreamReveal: options.allowUpstreamReveal ?? true,
        },
    );
}

/**
 * Default settings for a custom Timed Set — a test-format session drawn from
 * an arbitrary scope and locked to `problemIds` in order, with a pooled clock.
 */
export function defaultTimedSetSettings(
    problemIds: number[],
    timeLimitSeconds: number | null,
    options: {
        allowPause?: boolean;
        targetPaceMode?: TargetPaceMode;
        targetPaceSeconds?: number | null;
        mockTemplateId?: MockTemplateId | null;
        scope?: Pick<PracticeSettings, "seriesIds" | "seriesScopes" | "topic" | "tags" | "tagMatch">;
    } = {},
): PracticeSettings {
    return {
        ...defaultPracticeSettings(),
        ...(options.scope ?? {}),
        format: "test",
        testId: null,
        problemIds: [...problemIds],
        ...(options.mockTemplateId ? { mockTemplateId: options.mockTemplateId } : {}),
        timeLimitSeconds,
        pacing: { kind: "pooled", totalSeconds: timeLimitSeconds },
        strictTiming: true,
        allowPause: options.allowPause ?? false,
        revealPerSegment: false,
        targetPaceMode: options.targetPaceMode ?? "auto",
        targetPaceSeconds: options.targetPaceSeconds ?? null,
    };
}

/** A stored 1-based problem-number pair that actually narrows that series. */
function storedProblemNumbers(scope: { problemNumbers?: [number, number] } | undefined): [number, number] | null {
    const range = scope?.problemNumbers;
    if (!range) return null;
    const lo = range[0];
    const hi = range[1];
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 1 || hi < lo) {
        return null;
    }
    return [lo, hi];
}

/** A stored inclusive year pair that actually narrows that series. */
function storedYearRange(scope: { yearRange?: [number, number] } | undefined): [number, number] | null {
    const range = scope?.yearRange;
    if (!range) return null;
    const lo = range[0];
    const hi = range[1];
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || hi < lo) {
        return null;
    }
    return [lo, hi];
}

/**
 * Whether any selected series carries a division/format/year narrowing.
 *
 * Exported for the goals scope-contract test: the SQL resolver owns the
 * definition of scope matching and this filter is its mirror, so the test must
 * exercise this code rather than a copy of it.
 */
export function hasSeriesScope(settings: PracticeSettings): boolean {
    const scopes = settings.seriesScopes ?? {};
    return (settings.seriesIds ?? []).some((id) => {
        const scope = scopes[id];
        return (
            (scope?.divisions?.length ?? 0) > 0 || (scope?.formats?.length ?? 0) > 0 || storedYearRange(scope) != null
        );
    });
}

/**
 * Whether any selected series carries a problem-number range. Full-range
 * sliders omit the field, so presence is the narrowing.
 */
export function hasProblemNumberScope(settings: PracticeSettings): boolean {
    const scopes = settings.seriesScopes ?? {};
    return (settings.seriesIds ?? []).some((id) => storedProblemNumbers(scopes[id]) != null);
}

/** Double-quote + escape a value for a PostgREST `in.(…)` list literal. */
function pgQuote(value: string): string {
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export type SeriesScopeFilterOptions = {
    /**
     * Build the problem-number OR body (`n` on the problems resource plus a
     * per-series empty-embed `not.is.null`). PostgREST cannot put `tests.series_id`
     * inside `and()` — after a table name the parser only accepts `not` or an
     * operator — so series/division/format/year live on `{alias}:tests()` filters
     * applied by {@link applySeriesScopeFilter}, not in this string.
     */
    qualifyForProblemNumbers?: boolean;
};

/**
 * Empty `tests` embed alias for one series. Negative ids become `sn940001`
 * (`-` is not a PostgREST identifier character).
 */
export function seriesScopeEmbedAlias(seriesId: string): string {
    return `s${seriesId.replaceAll("-", "n")}`;
}

/**
 * Extra select fragments for those aliases. Must be present on the query
 * whenever {@link hasProblemNumberScope} is true, or the alias filters are
 * silently dropped.
 */
export function seriesScopeSelectAliases(settings: PracticeSettings): string {
    if (!hasProblemNumberScope(settings)) return "";
    return (settings.seriesIds ?? []).map((id) => `, ${seriesScopeEmbedAlias(id)}:tests()`).join("");
}

/**
 * The comma-separated OR body scoping a draw to the selected series, narrowing
 * each series by its own divisions/formats and optional problem-number or year
 * range. Because vocabulary is per-series, this is an OR-of-ANDs — one branch
 * per series, each requiring that series' id and (if set) its own narrowing —
 * so a division, #21–25, or 2010–2024 chosen for one series never applies to
 * another. A series with no narrowing contributes a bare `series_id.eq.N`
 * branch.
 *
 * When {@link hasProblemNumberScope} is true (or `qualifyForProblemNumbers` is
 * passed), the body is applied on the *problems* resource: `n` lives there, not
 * on tests, and `{ referencedTable: "tests" }` would look for `tests.n`. Each
 * branch is `and(n.gte,n.lte,{alias}.not.is.null)` (or just the alias when that
 * series has no number range). Otherwise the unprefixed tests-column form is
 * consumed via `.or(body, { referencedTable })` as before.
 */
export function seriesScopeFilter(settings: PracticeSettings, options: SeriesScopeFilterOptions = {}): string {
    const qualify = options.qualifyForProblemNumbers ?? hasProblemNumberScope(settings);
    const scopes = settings.seriesScopes ?? {};
    if (qualify) {
        return (settings.seriesIds ?? [])
            .map((id) => {
                const alias = seriesScopeEmbedAlias(id);
                const numbers = storedProblemNumbers(scopes[id]);
                const terms: string[] = [`${alias}.not.is.null`];
                if (numbers) {
                    terms.unshift(`n.gte.${numbers[0] - 1}`, `n.lte.${numbers[1] - 1}`);
                }
                return terms.length === 1 ? terms[0] : `and(${terms.join(",")})`;
            })
            .join(",");
    }
    return (settings.seriesIds ?? [])
        .map((id) => {
            const scope = scopes[id];
            const terms = [`series_id.eq.${Number(id)}`];
            if (scope?.divisions?.length) {
                terms.push(`division.in.(${scope.divisions.map(pgQuote).join(",")})`);
            }
            if (scope?.formats?.length) {
                terms.push(`format.in.(${scope.formats.map(pgQuote).join(",")})`);
            }
            const years = storedYearRange(scope);
            if (years) {
                terms.push(`year.gte.${years[0]}`, `year.lte.${years[1]}`);
            }
            return terms.length === 1 ? terms[0] : `and(${terms.join(",")})`;
        })
        .join(",");
}

/**
 * Apply series / division / format / problem-number / year scope to a
 * PostgREST query. Shared with the goals scope-contract test so the two cannot
 * drift.
 */
export function applySeriesScopeFilter(query: any, settings: PracticeSettings, prefix: "" | "problems." = ""): any {
    if (!settings.seriesIds?.length) return query;
    const embed = prefix === "" ? "tests" : "problems.tests";
    if (hasProblemNumberScope(settings)) {
        let next = query;
        for (const id of settings.seriesIds) {
            const col = `${prefix}${seriesScopeEmbedAlias(id)}`;
            next = next.eq(`${col}.series_id`, Number(id));
            const scope = settings.seriesScopes?.[id];
            if (scope?.divisions?.length) {
                next = next.in(`${col}.division`, scope.divisions);
            }
            if (scope?.formats?.length) {
                next = next.in(`${col}.format`, scope.formats);
            }
            const years = storedYearRange(scope);
            if (years) {
                next = next.gte(`${col}.year`, years[0]).lte(`${col}.year`, years[1]);
            }
        }
        const body = seriesScopeFilter(settings, {
            qualifyForProblemNumbers: true,
        });
        return prefix === "problems." ? next.or(body, { referencedTable: "problems" }) : next.or(body);
    }
    if (hasSeriesScope(settings)) {
        return query.or(seriesScopeFilter(settings), {
            referencedTable: embed,
        });
    }
    return query.in(`${embed}.series_id`, settings.seriesIds.map(Number));
}

/** PostgREST `in` list literal, or null when there is nothing to exclude. */
function exclusionList(ids: Iterable<number>): string | null {
    const arr = [...ids];
    return arr.length ? `(${arr.join(",")})` : null;
}

/** Translate old mode snapshots once; new snapshots have no mode-dependent logic. */
export function normalizePracticeHistory(raw: Partial<PracticeSettings>): PracticeSettings {
    const settings = { ...defaultPracticeSettings(), ...raw };
    if (raw.historyVersion !== 1 && raw.mode) {
        if (raw.mode === "new") settings.timesReviewed ??= [0, 0];
        if (raw.mode === "review") {
            settings.timesReviewed = [
                Math.max(1, settings.timesReviewed?.[0] ?? 1),
                settings.timesReviewed?.[1] ?? MAX_HISTORY_COUNT,
            ];
            if (raw.lastSubmissionDays == null) {
                settings.lastSubmissionDays = 7;
                settings.lastSubmissionWindow = "outside";
            }
        }
        if (raw.mode === "skipped") {
            settings.timesSkipped = [
                Math.max(1, settings.timesSkipped?.[0] ?? 1),
                settings.timesSkipped?.[1] ?? MAX_HISTORY_COUNT,
            ];
            settings.timesCorrect ??= [0, 0];
        }
        if (raw.lastSubmissionDays != null) settings.lastSubmissionWindow = "within";
    }
    return { ...settings, mode: "new", historyVersion: 1 };
}

/** The Review shortcut is a preset of the same filters, never a separate queue. */
export function defaultReviewSettings(): PracticeSettings {
    return {
        ...defaultPracticeSettings(),
        timesReviewed: [1, MAX_HISTORY_COUNT],
        lastSubmissionDays: 7,
        lastSubmissionWindow: "outside",
        historyOrder: "oldest",
    };
}

/** One history contract, applied before counting, ordering or paging. */
export function applyPracticeHistoryFilters(query: any, settings: PracticeSettings, now = Date.now()): any {
    let next = query;
    for (const [column, range] of [
        ["times_seen", settings.timesSeen],
        ["times_reviewed", settings.timesReviewed],
        ["times_correct", settings.timesCorrect],
        ["times_skipped", settings.timesSkipped],
    ] as const) {
        if (range) next = next.gte(column, range[0]).lte(column, range[1]);
    }
    if (settings.lastSubmissionDays != null) {
        const cutoff = new Date(now - settings.lastSubmissionDays * 86_400_000).toISOString();
        next =
            settings.lastSubmissionWindow === "outside"
                ? next.or(`last_submission_at.is.null,last_submission_at.lt.${cutoff}`)
                : next.gte("last_submission_at", cutoff);
    }
    if (settings.lastOutcome === "correct") next = next.eq("last_correct", true);
    if (settings.lastOutcome === "incorrect") next = next.eq("last_correct", false);
    return next;
}

/** The flat index carries placement scope and canonical-owned progress together. */
function practiceIndexQuery(
    supabase: Supabase,
    settings: ResolvedSettings,
    session: PracticeSession,
    options: { count?: "exact"; head?: boolean } = {},
) {
    let query = applyPracticeHistoryFilters(
        supabase.from("user_problem_index").select("problem_id, canonical_id", options),
        settings,
        settings.historyNow ?? Date.now(),
    )
        .eq("has_statement", true)
        .eq("standalone", true);
    if (!settings.seriesIds?.length) query = query.is("canonical_id", null);
    else {
        const scopes = settings.seriesScopes ?? {};
        const clauses = settings.seriesIds.map((id) => {
            const scope = scopes[id];
            const terms = [`series_id.eq.${Number(id)}`];
            if (scope?.divisions?.length) terms.push(`division.in.(${scope.divisions.map(pgQuote).join(",")})`);
            if (scope?.formats?.length) terms.push(`format.in.(${scope.formats.map(pgQuote).join(",")})`);
            const numbers = storedProblemNumbers(scope);
            if (numbers) terms.push(`n.gte.${numbers[0] - 1}`, `n.lte.${numbers[1] - 1}`);
            const years = storedYearRange(scope);
            if (years) terms.push(`year.gte.${years[0]}`, `year.lte.${years[1]}`);
            return terms.length === 1 ? terms[0] : `and(${terms.join(",")})`;
        });
        query = query.or(clauses.join(","));
    }
    if (settings.topic.length) query = query.in("topic", settings.topic);
    if (settings.tags?.length) {
        query = applyRemoteTagFilter(query, settings.tags, settings.tagMatch ?? "any", "tags");
    }
    if (settings.verifiedOnly) query = query.eq("verified", true);
    if (settings.computational != null) query = query.eq("is_computational", settings.computational);
    if (settings.answerAvailability === "without")
        query = query.in("answer_status", ["source_missing", "needs_review"]);
    else if ((settings.answerAvailability ?? "with") === "with") {
        query = query.eq("answer_status", "known").gte("answer_index", 0).eq("has_choices", true);
    }
    if (settings.solutionAvailability === "with") query = query.eq("has_solution", true);
    if (settings.solutionAvailability === "without") query = query.eq("has_solution", false);
    if (settings.ratingBand) query = query.gte("rating", settings.ratingBand[0]).lte("rating", settings.ratingBand[1]);
    const exclude = exclusionList(session.shownIds);
    if (exclude) {
        query = query.not("problem_id", "in", exclude);
        if (settings.seriesIds?.length) {
            query = query.or(`canonical_id.is.null,canonical_id.not.in.${exclude}`);
        }
    }
    return query;
}

async function eligibleIndexRows(supabase: Supabase, ids: number[], settings: PracticeSettings) {
    if (!ids.length) return [];
    const { data, error } = await supabase
        .from("problems")
        .select(`*, ${TESTS_EMBED}, ${PROGRESS_SELECT}, ${RATING_SELECT}, ${CANONICAL_STATE_SELECT}`)
        .in("id", ids);
    if (error) throw error;
    const rows = ((data ?? []) as unknown as (ProblemRow & Parameters<typeof normalizeEmbeds>[0])[]).map(
        normalizeEmbeds,
    );
    const byId = new Map<number, ProblemRow>(rows.map((row) => [row.id, row]));
    return ids
        .map((id) => byId.get(id))
        .filter(
            (row): row is ProblemRow =>
                Boolean(row?.statement?.trim()) &&
                row!.standalone !== false &&
                ((settings.answerAvailability ?? "with") !== "with" || hasComparableAnswer(row!)),
        );
}

async function drawMatchingProblem(
    supabase: Supabase,
    settings: ResolvedSettings,
    session: PracticeSession,
): Promise<ProblemRow | null> {
    const oldest = settings.historyOrder === "oldest";
    // Oldest draws scan forward until exhausted. Only random draws need a total
    // to choose a uniform starting offset and wrap around to earlier candidates.
    let ranges: [number, number][] = [[0, Infinity]];
    if (!oldest) {
        const { count, error } = await practiceIndexQuery(supabase, settings, session, { count: "exact", head: true });
        if (error) throw error;
        if (!count) return null;
        const offset = Math.floor(Math.random() * count);
        ranges = [
            [offset, count],
            [0, offset],
        ];
    }
    // Scan beyond an invalid reference key/blank statement instead of allowing
    // one malformed candidate to hide later eligible results. Hydrate only the
    // first candidate on the happy path so a normal draw fetches 1 problem row
    // instead of FALLBACK_PAGE_SIZE (25) full rows with nested embeds.
    for (const [start, end] of ranges) {
        for (let from = start; from < end; from += FALLBACK_PAGE_SIZE) {
            let query = practiceIndexQuery(supabase, settings, session);
            if (oldest) query = query.order("last_submission_at", { ascending: true, nullsFirst: true });
            const { data, error: pageError } = await query
                .order("problem_id")
                .range(from, Math.min(end, from + FALLBACK_PAGE_SIZE) - 1);
            if (pageError) throw pageError;
            const ids = (data ?? []).map((row: { problem_id: number }) => row.problem_id);
            const first = await eligibleIndexRows(supabase, ids.slice(0, 1), settings);
            if (first.length) return first[0];
            const rest = await eligibleIndexRows(supabase, ids.slice(1), settings);
            if (rest.length) return rest[0];
            if (oldest && ids.length < FALLBACK_PAGE_SIZE) return null;
        }
    }
    return null;
}

const guestMaxProblemIdCache = new WeakMap<object, number>();
const GUEST_MAX_SCAN_PAGES = 20;

async function getGuestMaxProblemId(supabase: Supabase): Promise<number> {
    const cached = guestMaxProblemIdCache.get(supabase);
    if (cached != null) return cached;
    const { data, error } = await supabase
        .from("problems")
        .select("id")
        .order("id", { ascending: false })
        .limit(1);
    if (error) throw error;
    const maxId = Number((data as Array<{ id?: number }> | null)?.[0]?.id ?? 0);
    if (Number.isFinite(maxId) && maxId > 0) {
        guestMaxProblemIdCache.set(supabase, maxId);
        return maxId;
    }
    return 0;
}

function isEligibleGuestProblem(
    row: ProblemRow & { canonical?: { standalone?: boolean } | null },
    answerAvailability: "with" | "without" | "any",
): boolean {
    return Boolean(
        row.statement?.trim() &&
            row.standalone !== false &&
            row.canonical?.standalone !== false &&
            (answerAvailability !== "with" || hasComparableAnswer(row)),
    );
}

function stripCanonicalEmbed(
    row: ProblemRow & { canonical?: { standalone?: boolean } | null },
): ProblemRow {
    const { canonical: _canonical, ...problem } = row;
    return problem;
}

async function hydrateGuestProblemByIds(
    supabase: Supabase,
    ids: readonly number[],
    answerAvailability: "with" | "without" | "any",
): Promise<ProblemRow | null> {
    if (ids.length === 0) return null;
    const { data, error } = await supabase
        .from("problems")
        .select(`*, ${TESTS_EMBED}, ${RATING_SELECT}`)
        .in("id", [...ids]);
    if (error) throw error;
    const byId = new Map<number, ProblemRow>();
    for (const raw of (data ?? []) as unknown as Array<
        ProblemRow & Parameters<typeof normalizeEmbeds>[0]
    >) {
        byId.set(raw.id, normalizeEmbeds(raw));
    }
    for (const id of ids) {
        const row = byId.get(id);
        if (row && isEligibleGuestProblem(row, answerAvailability)) return row;
    }
    return null;
}

/**
 * Catalog-only draw for visitors without access to the per-user index.
 *
 * Uses random-pivot keyset scans (never `HEAD count=exact` or `OFFSET`) so
 * guest draws stay well under Postgres's 3s `anon` statement timeout even when
 * filtering on `official_solutions <> '{}'`.
 */
export async function nextGuestPracticeProblem(
    supabase: Supabase,
    settings: PracticeSettings,
    session: PracticeSession,
): Promise<PracticeResult> {
    const scoped = Boolean(settings.seriesIds?.length);
    const ratingBand = manualRatingBand(settings.difficulty);
    const answerAvailability = settings.answerAvailability ?? "with";
    const exclude = exclusionList(session.shownIds);

    // Fast path for rating-banded unscoped guest draws (For You, Warm up, Stretch):
    // seek directly into `problem_ratings_scope_rating_idx` at a random rating pivot.
    if (ratingBand && !scoped) {
        const [lo, hi] = ratingBand;
        const pivotRating = lo + Math.random() * Math.max(0, hi - lo);
        const buildRatingQuery = (range: { gte: number; lte?: number; lt?: number }) => {
            let q: any = supabase
                .from("problem_ratings")
                .select("problem_id, rating, problems!inner(id)")
                .eq("scope", "overall")
                .gte("rating", range.gte)
                .not("problems.statement", "is", null)
                .eq("problems.standalone", true)
                .is("problems.canonical_id", null);
            if (range.lte != null) q = q.lte("rating", range.lte);
            if (range.lt != null) q = q.lt("rating", range.lt);
            if (exclude) q = q.not("problem_id", "in", exclude);
            if (settings.topic.length) q = q.in("problems.topic", settings.topic);
            if (settings.tags?.length) {
                q = applyRemoteTagFilter(q, settings.tags, settings.tagMatch ?? "any", "problems.tags");
            }
            if (settings.verifiedOnly) q = q.eq("problems.verified", true);
            if (settings.computational != null) q = q.eq("problems.is_computational", settings.computational);
            if (answerAvailability === "with") {
                q = q
                    .eq("problems.answer_status", "known")
                    .gte("problems.answer_index", 0)
                    .not("problems.choices", "is", null);
            } else if (answerAvailability === "without") {
                q = q.in("problems.answer_status", ["source_missing", "needs_review"]);
            }
            if (settings.solutionAvailability === "with") {
                q = q.filter("problems.official_solutions", "neq", "{}");
            } else if (settings.solutionAvailability === "without") {
                q = q.or("official_solutions.is.null,official_solutions.eq.{}", { referencedTable: "problems" });
            }
            return q;
        };

        const phases: Array<{ gte: number; lte?: number; lt?: number }> = [
            { gte: pivotRating, lte: hi },
            ...(pivotRating > lo ? [{ gte: lo, lt: pivotRating }] : []),
        ];
        for (const phase of phases) {
            let cursorRating: number | null = null;
            let cursorId: number | null = null;
            for (let page = 0; page < GUEST_MAX_SCAN_PAGES; page += 1) {
                let q = buildRatingQuery(phase);
                if (cursorRating != null && cursorId != null) {
                    q = q.or(`rating.gt.${cursorRating},and(rating.eq.${cursorRating},problem_id.gt.${cursorId})`);
                }
                const { data, error } = await q
                    .order("rating", { ascending: true })
                    .order("problem_id", { ascending: true })
                    .limit(FALLBACK_PAGE_SIZE);
                if (error) throw error;
                const rows = (data ?? []) as Array<{ problem_id: number; rating: number }>;
                if (rows.length === 0) break;

                const pageIds = rows.map((r) => r.problem_id).filter((id) => !session.shownIds.has(id));
                if (pageIds.length > 0) {
                    const startIdx = Math.floor(Math.random() * pageIds.length);
                    const rotated = [...pageIds.slice(startIdx), ...pageIds.slice(0, startIdx)];
                    const first = await hydrateGuestProblemByIds(supabase, rotated.slice(0, 1), answerAvailability);
                    if (first) return { problem: first, source: "practice", progress: null };
                    const rest = await hydrateGuestProblemByIds(supabase, rotated.slice(1), answerAvailability);
                    if (rest) return { problem: rest, source: "practice", progress: null };
                }

                if (rows.length < FALLBACK_PAGE_SIZE) break;
                const last = rows[rows.length - 1]!;
                cursorRating = last.rating;
                cursorId = last.problem_id;
            }
        }
        return { problem: null, source: "practice", progress: null };
    }

    // General path (series-scoped or unbanded): random PK `id` pivot with keyset pagination.
    const testsEmbed = scoped && !hasProblemNumberScope(settings) ? TESTS_EMBED_INNER : TESTS_EMBED;
    const ratingEmbed = ratingBand ? ", problem_ratings!inner(scope, rating)" : "";
    const canonicalEmbed = scoped ? ", canonical:canonical_id(standalone)" : "";
    const select = `*, ${testsEmbed}${ratingEmbed}${canonicalEmbed}${seriesScopeSelectAliases(settings)}`;

    function candidates() {
        let query = supabase
            .from("problems")
            .select(select)
            .not("statement", "is", null)
            .eq("standalone", true);
        if (scoped) query = applySeriesScopeFilter(query, settings);
        else query = query.is("canonical_id", null);
        if (ratingBand) {
            query = query
                .eq("problem_ratings.scope", "overall")
                .gte("problem_ratings.rating", ratingBand[0])
                .lte("problem_ratings.rating", ratingBand[1]);
        }
        if (exclude) {
            query = query.not("id", "in", exclude);
            if (scoped) query = query.or(`canonical_id.is.null,canonical_id.not.in.${exclude}`);
        }
        if (settings.topic.length) query = query.in("topic", settings.topic);
        if (settings.tags?.length) {
            query = applyRemoteTagFilter(query, settings.tags, settings.tagMatch ?? "any", "tags");
        }
        if (settings.verifiedOnly) query = query.eq("verified", true);
        if (settings.computational != null) query = query.eq("is_computational", settings.computational);
        if (answerAvailability === "with") {
            query = query.eq("answer_status", "known").gte("answer_index", 0).not("choices", "is", null);
        } else if (answerAvailability === "without") {
            query = query.in("answer_status", ["source_missing", "needs_review"]);
        }
        if (settings.solutionAvailability === "with") {
            query = query.filter("official_solutions", "neq", "{}");
        } else if (settings.solutionAvailability === "without") {
            query = query.or("official_solutions.is.null,official_solutions.eq.{}");
        }
        return query;
    }

    const maxId = await getGuestMaxProblemId(supabase);
    const pivotId = maxId > 1 ? Math.floor(Math.random() * maxId) + 1 : 1;
    const phases: Array<{ minId: number; maxExclusive: number | null }> = [
        { minId: pivotId, maxExclusive: null },
        ...(pivotId > 1 ? [{ minId: 1, maxExclusive: pivotId }] : []),
    ];

    for (const phase of phases) {
        let cursorId: number | null = null;
        for (let page = 0; page < GUEST_MAX_SCAN_PAGES; page += 1) {
            let q = candidates();
            if (cursorId != null) q = q.gt("id", cursorId);
            else if (phase.minId > 1) q = q.gte("id", phase.minId);
            if (phase.maxExclusive != null) q = q.lt("id", phase.maxExclusive);

            const { data, error: pageError } = await q.order("id", { ascending: true }).limit(FALLBACK_PAGE_SIZE);
            if (pageError) throw pageError;
            const rows = (data ?? []) as unknown as Array<
                ProblemRow & { canonical?: { standalone?: boolean } | null }
            >;
            if (rows.length === 0) break;

            const eligible = rows.filter((row) => isEligibleGuestProblem(row, answerAvailability));
            if (eligible.length > 0) {
                const chosen = eligible[Math.floor(Math.random() * eligible.length)]!;
                return { problem: stripCanonicalEmbed(chosen), source: "practice", progress: null };
            }

            if (rows.length < FALLBACK_PAGE_SIZE) break;
            const lastId = rows[rows.length - 1]!.id;
            if (cursorId != null && lastId <= cursorId) break;
            cursorId = lastId;
        }
    }

    return { problem: null, source: "practice", progress: null };
}

/** Nearest-rated fallback preserves every explicit scope/history requirement. */
async function nearestMatchingProblem(
    supabase: Supabase,
    settings: ResolvedSettings,
    session: PracticeSession,
    center: number,
): Promise<ProblemRow | null> {
    const base = () => practiceIndexQuery(supabase, { ...settings, ratingBand: null }, session);
    const [above, below] = await Promise.all([
        base().gte("rating", center).order("rating").order("problem_id").limit(FALLBACK_PAGE_SIZE),
        base().lt("rating", center).order("rating", { ascending: false }).order("problem_id").limit(FALLBACK_PAGE_SIZE),
    ]);
    if (above.error) throw above.error;
    if (below.error) throw below.error;
    const ordered = [...(above.data ?? []), ...(below.data ?? [])];
    const rows = await eligibleIndexRows(
        supabase,
        ordered.map((row) => row.problem_id!),
        settings,
    );
    return (
        rows.sort(
            (a, b) =>
                Math.abs((a.rating?.rating ?? Infinity) - center) - Math.abs((b.rating?.rating ?? Infinity) - center),
        )[0] ?? null
    );
}

function resolvePracticeSettings(raw: PracticeSettings, playerRating: number | null = null): ResolvedSettings {
    const settings = normalizePracticeHistory(raw);
    const center = settings.adaptive && playerRating != null ? playerRating : null;
    const range = settings.adaptiveRange ?? ADAPTIVE_RANGE_DEFAULT;
    const ratingBand =
        center != null
            ? ([center - range, center + range] as Range)
            : settings.adaptive
              ? null
              : manualRatingBand(settings.difficulty);
    return { ...settings, ratingBand, historyNow: Date.now() };
}

/** Count matching problems using the same rating-band and index-filter contract as draws. */
export async function practicePoolSize(
    supabase: Supabase,
    raw: PracticeSettings,
    session: PracticeSession,
    playerRating: number | null = null,
): Promise<number> {
    const resolved = resolvePracticeSettings(raw, playerRating);
    const { count, error } = await practiceIndexQuery(supabase, resolved, session, {
        count: "exact",
        head: true,
    });
    if (error) throw error;
    return count ?? 0;
}

function buildDrawRpcParams(
    resolved: ResolvedSettings,
    session: PracticeSession,
    options: { limit: number; ratingCenter: number | null; adaptive: boolean },
): Json {
    const now = resolved.historyNow ?? Date.now();
    const lastSubmissionCutoff =
        resolved.lastSubmissionDays != null
            ? new Date(now - resolved.lastSubmissionDays * 86_400_000).toISOString()
            : null;
    const params: Record<string, unknown> = {
        limit: Math.max(1, Math.min(50, Math.round(options.limit))),
        historyOrder: resolved.historyOrder ?? "random",
        adaptive: options.adaptive,
        ratingBand: resolved.ratingBand ?? null,
        ratingCenter: options.ratingCenter,
        answerAvailability: resolved.answerAvailability ?? "with",
        solutionAvailability: resolved.solutionAvailability ?? "any",
        verifiedOnly: Boolean(resolved.verifiedOnly),
        computational: resolved.computational ?? null,
        topic: resolved.topic ?? [],
        tags: expandTagFlat(resolved.tags ?? []),
        tagGroups: expandTagGroups(resolved.tags ?? []),
        tagMatch: resolved.tagMatch ?? "any",
        seriesIds: resolved.seriesIds ?? [],
        seriesScopes: resolved.seriesScopes ?? {},
        timesSeen: resolved.timesSeen ?? null,
        timesReviewed: resolved.timesReviewed ?? null,
        timesCorrect: resolved.timesCorrect ?? null,
        timesSkipped: resolved.timesSkipped ?? null,
        lastSubmissionCutoff,
        lastSubmissionWindow: resolved.lastSubmissionWindow ?? "outside",
        lastOutcome: resolved.lastOutcome ?? "any",
        excludeIds: [...session.shownIds],
    };
    return params as Json;
}

function isMissingRpcError(error: { code?: string; message?: string; status?: number } | null): boolean {
    if (!error) return false;
    return (
        error.code === "PGRST202" ||
        error.code === "42883" ||
        error.status === 404 ||
        /draw_practice_problems/i.test(error.message ?? "")
    );
}

/**
 * Single-RTT practice draw via `draw_practice_problems`. Returns `null` only when
 * the RPC is absent (e.g. rolling deploy or legacy PostgREST stub) so callers can
 * transparently fall back to the multi-step `user_problem_index` path.
 */
async function drawPracticeProblemsRpc(
    supabase: Supabase,
    resolved: ResolvedSettings,
    session: PracticeSession,
    options: { limit: number; ratingCenter: number | null; adaptive: boolean },
): Promise<ProblemRow[] | null> {
    const { data, error } = await supabase.rpc("draw_practice_problems", {
        p_params: buildDrawRpcParams(resolved, session, options),
    });
    if (error) {
        if (isMissingRpcError(error as { code?: string; message?: string; status?: number })) {
            return null;
        }
        throw error;
    }
    if (!Array.isArray(data)) return [];
    const answerAvailability = resolved.answerAvailability ?? "with";
    return (data as unknown as ProblemRow[]).filter(
        (row) =>
            Boolean(row?.statement?.trim()) &&
            row.standalone !== false &&
            (answerAvailability !== "with" || hasComparableAnswer(row)),
    );
}

/**
 * Prefetch a randomized batch of eligible problems for non-adaptive draws
 * without mutating `session.shownIds`. Uses the single-RTT `draw_practice_problems`
 * RPC (no 1000-row cap) with a fallback to the legacy index path if absent.
 */
export async function drawPracticeBatch(
    supabase: Supabase,
    raw: PracticeSettings,
    session: PracticeSession,
    batchSize = 4,
): Promise<PracticeResult[]> {
    const settings = normalizePracticeHistory(raw);
    const ratingBand = settings.adaptive ? null : manualRatingBand(settings.difficulty);
    const resolved: ResolvedSettings = { ...settings, ratingBand, historyNow: Date.now() };
    const chunkSize = Math.max(1, Math.round(batchSize));

    const rpcRows = await drawPracticeProblemsRpc(supabase, resolved, session, {
        limit: chunkSize,
        ratingCenter: null,
        adaptive: false,
    });
    if (rpcRows !== null) {
        return rpcRows.map((problem) => {
            const progress = problem.progress ?? null;
            return {
                problem,
                progress,
                source: (progress?.times_reviewed ?? 0) > 0 ? "review" : "practice",
            };
        });
    }

    const { data, count, error } = await practiceIndexQuery(supabase, resolved, session, {
        count: "exact",
    })
        .order("problem_id")
        .limit(1000);
    if (error) throw error;

    const rows = (data ?? []) as { problem_id: number | null; canonical_id: number | null }[];
    if (count == null || count > rows.length) {
        const single = await nextPracticeProblem(supabase, raw, session);
        return single.problem ? [single] : [];
    }

    const seenCanonical = new Set<number>();
    const uniqueIds: number[] = [];
    for (const row of rows) {
        if (row.problem_id == null) continue;
        const canonical = row.canonical_id ?? row.problem_id;
        if (seenCanonical.has(canonical)) continue;
        seenCanonical.add(canonical);
        uniqueIds.push(row.problem_id);
    }

    shuffleInPlace(uniqueIds);
    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
        const chunk = uniqueIds.slice(i, i + chunkSize);
        const hydrated = await eligibleIndexRows(supabase, chunk, settings);
        if (hydrated.length > 0) {
            return hydrated.map((problem) => {
                const progress = problem.progress ?? null;
                return {
                    problem,
                    progress,
                    source: (progress?.times_reviewed ?? 0) > 0 ? "review" : "practice",
                };
            });
        }
    }

    return [];
}

/** All online practice uses the same filters; due dates never gate selection. */
export async function nextPracticeProblem(
    supabase: Supabase,
    raw: PracticeSettings,
    session: PracticeSession,
    playerRating: number | null = null,
): Promise<PracticeResult> {
    const resolved = resolvePracticeSettings(raw, playerRating);
    const center = resolved.adaptive && playerRating != null ? playerRating : null;

    const rpcRows = await drawPracticeProblemsRpc(supabase, resolved, session, {
        limit: 1,
        ratingCenter: center,
        adaptive: Boolean(resolved.adaptive),
    });
    if (rpcRows !== null) {
        const problem = rpcRows[0] ?? null;
        const progress = problem?.progress ?? null;
        return { problem, progress, source: (progress?.times_reviewed ?? 0) > 0 ? "review" : "practice" };
    }

    let problem = await drawMatchingProblem(supabase, resolved, session);
    if (!problem && center != null) {
        problem =
            (await nearestMatchingProblem(supabase, resolved, session, center)) ??
            (await drawMatchingProblem(supabase, { ...resolved, ratingBand: null }, session));
    }
    const progress = problem?.progress ?? null;
    return { problem, progress, source: (progress?.times_reviewed ?? 0) > 0 ? "review" : "practice" };
}

/**
 * Every usable problem belonging to a test, in problem-number order. Unlike
 * the random/review draws, Test format works through a fixed, fully-known set, so
 * this is fetched once (unpaginated) and the whole sequence becomes the session's
 * navigable history. Only blank statements are dropped: unsupported capture and
 * ungraded response kinds stay visible instead of silently shortening the test.
 */
export async function fetchTestProblems(supabase: Supabase, testId: number): Promise<ProblemRow[]> {
    const { data, error } = await supabase
        .from("problems")
        .select(`${PROBLEM_SELECT}, ${RATING_SELECT}, ${PUBLIC_CANONICAL_STATE_SELECT}`)
        .eq("test_id", testId)
        .order("n")
        .order("id");
    if (error) throw error;
    return ((data ?? []) as unknown as Array<ProblemRow & Parameters<typeof normalizeEmbeds>[0]>)
        .map((row) => normalizeEmbeds(row) as ProblemRow)
        .filter((p) => Boolean(p.statement?.trim()));
}

/**
 * Load an explicit ordered list of problems for a custom Timed Set, preserving
 * the exact sequence stored in `settings.problemIds`. Blank statements are dropped.
 */
export async function fetchProblemsByIds(supabase: Supabase, problemIds: number[]): Promise<ProblemRow[]> {
    const uniqueIds = [...new Set(problemIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (uniqueIds.length === 0) return [];
    const { data, error } = await supabase
        .from("problems")
        .select(`${PROBLEM_SELECT}, ${RATING_SELECT}, ${PUBLIC_CANONICAL_STATE_SELECT}`)
        .in("id", uniqueIds);
    if (error) throw error;
    const byId = new Map<number, ProblemRow>(
        ((data ?? []) as unknown as Array<ProblemRow & Parameters<typeof normalizeEmbeds>[0]>)
            .map((row) => normalizeEmbeds(row) as ProblemRow)
            .filter((p) => Boolean(p.statement?.trim()))
            .map((p) => [p.id, p]),
    );
    return problemIds.map((id) => byId.get(id)).filter((row): row is ProblemRow => Boolean(row));
}

function shuffleInPlace<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
}

/**
 * Draw up to `count` distinct (by canonical problem id) matching problems for
 * a custom Timed Set. Respects all scope, history, and difficulty filters.
 */
export async function drawProblemSet(
    supabase: Supabase,
    raw: PracticeSettings,
    count: number,
    playerRating: number | null = null,
): Promise<ProblemRow[]> {
    const targetCount = Math.max(1, Math.min(50, Math.round(count)));
    const baseResolved = resolvePracticeSettings(raw, playerRating);
    const settings = baseResolved;
    const center = baseResolved.adaptive && playerRating != null ? playerRating : null;

    const rpcRows = await drawPracticeProblemsRpc(supabase, baseResolved, createSession(), {
        limit: targetCount,
        ratingCenter: center,
        adaptive: Boolean(settings.adaptive),
    });
    if (rpcRows !== null) {
        return rpcRows.slice(0, targetCount);
    }

    const collected: ProblemRow[] = [];
    const seenCanonical = new Set<number>();

    async function drawFrom(resolved: ResolvedSettings) {
        const session = createSession();
        for (const id of seenCanonical) session.shownIds.add(id);

        const oldest = resolved.historyOrder === "oldest";
        const fetchLimit = Math.min(250, Math.max(targetCount * 6, 40));

        let query = practiceIndexQuery(supabase, resolved, session);
        if (oldest) {
            query = query.order("last_submission_at", { ascending: true, nullsFirst: true });
        }
        const { count: total, error: countError } = oldest
            ? { count: null, error: null }
            : await practiceIndexQuery(supabase, resolved, session, { count: "exact", head: true });
        if (countError) throw countError;
        if (!oldest && !total) return;

        let start = 0;
        if (!oldest && total && total > fetchLimit) {
            start = Math.floor(Math.random() * (total - fetchLimit + 1));
        }
        const { data, error } = await query.order("problem_id").range(start, start + fetchLimit - 1);
        if (error) throw error;

        const candidates = (data ?? []) as { problem_id: number | null; canonical_id: number | null }[];
        const ordered = oldest ? candidates : shuffleInPlace([...candidates]);
        const uniqueIds: number[] = [];
        for (const row of ordered) {
            if (row.problem_id == null) continue;
            const canonical = row.canonical_id ?? row.problem_id;
            if (seenCanonical.has(canonical)) continue;
            seenCanonical.add(canonical);
            uniqueIds.push(row.problem_id);
            if (uniqueIds.length >= (targetCount - collected.length) * 2) break;
        }

        const hydrated = await eligibleIndexRows(supabase, uniqueIds, settings);
        for (const row of hydrated) {
            collected.push(row);
            if (collected.length >= targetCount) break;
        }
    }

    await drawFrom(baseResolved);
    // Soft adaptive fallback: if the rating band had fewer than `count`, top up
    // from the same scope/history without the rating band.
    if (collected.length < targetCount && baseResolved.ratingBand != null && settings.adaptive) {
        await drawFrom({ ...baseResolved, ratingBand: null });
    }

    return collected.slice(0, targetCount);
}

/**
 * Draw up to `count` distinct (by canonical problem id) public problems for a
 * guest Timed Set or Curved Mock without calling `authenticated`-only RPCs.
 */
export async function drawGuestProblemSet(
    supabase: Supabase,
    raw: PracticeSettings,
    count: number,
): Promise<ProblemRow[]> {
    const targetCount = Math.max(1, Math.min(50, Math.round(count)));
    const settings: PracticeSettings = {
        ...raw,
        adaptive: false,
        timesSeen: null,
        timesReviewed: null,
        timesCorrect: null,
        timesSkipped: null,
        lastSubmissionDays: null,
        lastOutcome: "any",
        historyOrder: "random",
    };

    // Fast batched path for rating-banded unscoped draws (used by Curved Mock
    // Generator): fetch candidate IDs in 1 query and hydrate in 1 batch query.
    const scoped = Boolean(settings.seriesIds?.length);
    const ratingBand = manualRatingBand(settings.difficulty);
    const answerAvailability = settings.answerAvailability ?? "with";
    if (ratingBand && !scoped) {
        const [lo, hi] = ratingBand;
        const limit = Math.min(100, Math.max(targetCount * 2, 24));
        let q: any = supabase
            .from("problem_ratings")
            .select("problem_id, rating, problems!inner(id)")
            .eq("scope", "overall")
            .gte("rating", lo)
            .lte("rating", hi)
            .not("problems.statement", "is", null)
            .eq("problems.standalone", true)
            .is("problems.canonical_id", null);
        if (settings.topic.length) q = q.in("problems.topic", settings.topic);
        if (settings.tags?.length) {
            q = applyRemoteTagFilter(q, settings.tags, settings.tagMatch ?? "any", "problems.tags");
        }
        if (settings.verifiedOnly) q = q.eq("problems.verified", true);
        if (settings.computational != null) q = q.eq("problems.is_computational", settings.computational);
        if (answerAvailability === "with") {
            q = q
                .eq("problems.answer_status", "known")
                .gte("problems.answer_index", 0)
                .not("problems.choices", "is", null);
        } else if (answerAvailability === "without") {
            q = q.in("problems.answer_status", ["source_missing", "needs_review"]);
        }
        if (settings.solutionAvailability === "with") {
            q = q.filter("problems.official_solutions", "neq", "{}");
        } else if (settings.solutionAvailability === "without") {
            q = q.or("official_solutions.is.null,official_solutions.eq.{}", { referencedTable: "problems" });
        }
        const { data, error } = await q.order("rating", { ascending: true }).limit(limit);
        if (error) throw error;
        const rows = (data ?? []) as Array<{ problem_id: number; rating: number }>;
        if (rows.length === 0) return [];
        const ratingById = new Map(rows.map((r) => [r.problem_id, r.rating]));
        const ids = shuffleInPlace(rows.map((r) => r.problem_id)).slice(0, Math.min(rows.length, targetCount + 10));
        const { data: hydrated, error: hydrateErr } = await supabase
            .from("problems")
            .select(PROBLEM_SELECT)
            .in("id", ids);
        if (hydrateErr) throw hydrateErr;
        const eligible = ((hydrated ?? []) as unknown as ProblemRow[])
            .filter(
                (p) =>
                    Boolean(p.statement?.trim()) &&
                    p.standalone !== false &&
                    (answerAvailability !== "with" || hasComparableAnswer(p)),
            )
            .map((p) => {
                const r = ratingById.get(p.id);
                return r != null ? { ...p, rating: { rating: r, rd: 75, attempts: 10 } } : p;
            });
        return shuffleInPlace(eligible).slice(0, targetCount);
    }

    const session = createSession();
    const collected: ProblemRow[] = [];
    const seenCanonical = new Set<number>();

    const maxAttempts = Math.min(targetCount * 3, 45);
    let attempts = 0;
    while (collected.length < targetCount && attempts < maxAttempts) {
        const burst = Math.min(4, targetCount - collected.length, maxAttempts - attempts);
        attempts += burst;
        const results = await Promise.all(
            Array.from({ length: burst }, () => nextGuestPracticeProblem(supabase, settings, session)),
        );
        let added = 0;
        for (const res of results) {
            if (!res.problem) continue;
            const cid = res.problem.canonical_id ?? res.problem.id;
            if (seenCanonical.has(cid)) continue;
            seenCanonical.add(cid);
            session.shownIds.add(cid);
            session.shownIds.add(res.problem.id);
            collected.push(res.problem);
            added += 1;
            if (collected.length >= targetCount) break;
        }
        if (added === 0) break;
    }

    return collected.slice(0, targetCount);
}
