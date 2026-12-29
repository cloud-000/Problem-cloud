/**
 * The local practice & browse query engine (Offline v2).
 *
 * Pure predicate and ordering engine mirroring `draw_practice_problems` and
 * `user_problem_index` over downloaded packages.
 *
 * Rule: a local query may narrow downloaded membership and may never expand
 * beyond it. Requesting a topic or series absent from every downloaded package
 * yields `not_downloaded` rather than `exhausted`.
 */

import type { ProblemDebrief } from "#lib/debrief.js";
import { discoverRatingBand, seededShuffle } from "#lib/library/problem-order.js";
import { matchesLocalProblemFilters } from "#lib/problem-filter-spec.js";
import { hasComparableAnswer } from "#lib/problem-response.js";
import type { ProblemProgress } from "#lib/progress.js";
import { matchesProblemTags } from "#lib/tags.js";
import { isMultipleChoice } from "#lib/utils.js";
import type {
    BrowseQuery,
    OfflineBrowseProblem,
    OfflinePlacement,
    OfflinePracticeProblem,
    OfflineProblem,
    OfflineProblemRating,
    PracticeQuery,
} from "./types";

export type QueryCandidate = {
    canonicalId: number;
    problem: OfflineProblem;
    sourcePackageIds: string[];
    placements: OfflinePlacement[];
    rating: OfflineProblemRating | null;
    /** Effective (snapshot + overlay) factual progress. */
    progress: ProblemProgress | null;
    /** Effective (snapshot + overlay) Review v1 debrief. */
    debrief: ProblemDebrief | null;
    progressIsProvisional: boolean;
};

type Filters = PracticeQuery["filters"];

export function placementMatchesScope(
    placement: OfflinePlacement,
    filters: Pick<Filters, "topic" | "seriesIds" | "seriesScopes">,
): boolean {
    if (filters.topic.length > 0) {
        const topic = placement.topic;
        if (!topic || !filters.topic.includes(topic)) return false;
    }

    if (filters.seriesIds.length === 0) return true;

    const seriesId = placement.series?.id ?? placement.test?.seriesId ?? null;
    if (seriesId === null) return false;
    const key = String(seriesId);
    if (!filters.seriesIds.includes(key)) return false;

    const scope = filters.seriesScopes[key];
    if (!scope) return true;
    if (scope.divisions.length > 0) {
        const division = placement.test?.division;
        if (!division || !scope.divisions.includes(division)) return false;
    }
    if (scope.formats.length > 0) {
        const format = placement.test?.format;
        if (!format || !scope.formats.includes(format)) return false;
    }
    const years = scope.yearRange;
    if (years && Number.isInteger(years[0]) && Number.isInteger(years[1]) && years[1] >= years[0]) {
        const year = placement.test?.year;
        if (year == null || year < years[0] || year > years[1]) return false;
    }
    const numbers = scope.problemNumbers;
    if (
        numbers &&
        Number.isInteger(numbers[0]) &&
        Number.isInteger(numbers[1]) &&
        numbers[0] >= 1 &&
        numbers[1] >= numbers[0]
    ) {
        const displayed = placement.problemNumber + 1;
        if (displayed < numbers[0] || displayed > numbers[1]) return false;
    }
    return true;
}

export function candidateMatchesScope(
    candidate: QueryCandidate,
    filters: Pick<Filters, "topic" | "seriesIds" | "seriesScopes">,
): boolean {
    if (candidate.placements.length === 0) {
        return filters.topic.length === 0 && filters.seriesIds.length === 0;
    }
    return candidate.placements.some((placement) => placementMatchesScope(placement, filters));
}

function matchesTags(problemTags: string[] | null | undefined, filters: Filters): boolean {
    if (filters.tagGroups?.length) {
        const normalized = new Set(problemTags ?? []);
        if ((filters.tagMatch ?? "any") === "all") {
            return filters.tagGroups.every((group) => group.some((tag) => normalized.has(tag)));
        }
        return filters.tagGroups.some((group) => group.some((tag) => normalized.has(tag)));
    }
    if (filters.tags?.length) {
        return matchesProblemTags(problemTags, filters.tags, filters.tagMatch ?? "any");
    }
    return true;
}

export function matchesAttributes(candidate: QueryCandidate, filters: Filters): boolean {
    const problem = candidate.problem;

    if (!matchesTags(problem.tags, filters)) return false;
    if (filters.verifiedOnly && !problem.verified) return false;
    if (filters.computational !== null && problem.isComputational !== filters.computational) {
        return false;
    }

    const answerFields = {
        answer_status: problem.answerStatus,
        answer_index: problem.answerIndex,
        choices: problem.choices,
    };
    if (filters.answerAvailability === "with") {
        if (!hasComparableAnswer(answerFields)) return false;
    } else if (filters.answerAvailability === "without") {
        if (problem.answerStatus !== "source_missing" && problem.answerStatus !== "needs_review") {
            return false;
        }
    }

    const solutions = problem.officialSolutions ?? [];
    if (filters.solutionAvailability === "with" && solutions.length === 0) return false;
    if (filters.solutionAvailability === "without" && solutions.length > 0) return false;

    return true;
}

function inCountRange(value: number, range: [number, number] | null): boolean {
    if (!range) return true;
    return value >= range[0] && value <= range[1];
}

/**
 * Practice v2 history + usability eligibility, mirroring `draw_practice_problems`.
 */
export function practiceEligible(candidate: QueryCandidate, filters: Filters): boolean {
    const problem = candidate.problem;
    if (problem.standalone === false) return false;
    if (!problem.statement?.trim()) return false;

    const allowsAnswerless = filters.answerAvailability !== "with";
    if (
        !allowsAnswerless &&
        !hasComparableAnswer({
            answer_status: problem.answerStatus,
            answer_index: problem.answerIndex,
            choices: problem.choices,
        })
    ) {
        return false;
    }

    const p = candidate.progress;
    if (!inCountRange(p?.times_seen ?? 0, filters.timesSeen)) return false;
    if (!inCountRange(p?.times_reviewed ?? 0, filters.timesReviewed)) return false;
    if (!inCountRange(p?.times_correct ?? 0, filters.timesCorrect)) return false;
    if (!inCountRange(p?.times_skipped ?? 0, filters.timesSkipped)) return false;

    if (filters.lastSubmissionCutoff != null) {
        const cutoffMs = Date.parse(filters.lastSubmissionCutoff);
        const lastMs = p?.last_submission_at ? Date.parse(p.last_submission_at) : null;
        if (filters.lastSubmissionWindow === "within") {
            if (lastMs == null || lastMs < cutoffMs) return false;
        } else {
            if (lastMs != null && lastMs >= cutoffMs) return false;
        }
    }

    if (filters.lastOutcome === "correct" && p?.last_correct !== true) return false;
    if (filters.lastOutcome === "incorrect" && p?.last_correct !== false) return false;

    return true;
}

export function candidateIsMultipleChoice(candidate: QueryCandidate): boolean {
    return isMultipleChoice(candidate.problem.choices);
}

// --- Deterministic ordering --------------------------------------------------

export function seededRank(seed: string, canonicalId: number): number {
    let hash = 0x811c9dc5;
    const input = `${seed}:${canonicalId}`;
    for (let i = 0; i < input.length; i += 1) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
}

function bySeed(seed: string) {
    return (a: QueryCandidate, b: QueryCandidate) => {
        const rank = seededRank(seed, a.canonicalId) - seededRank(seed, b.canonicalId);
        return rank !== 0 ? rank : a.canonicalId - b.canonicalId;
    };
}

function byOldestSubmission(a: QueryCandidate, b: QueryCandidate): number {
    const ta = a.progress?.last_submission_at ? Date.parse(a.progress.last_submission_at) : Number.NEGATIVE_INFINITY;
    const tb = b.progress?.last_submission_at ? Date.parse(b.progress.last_submission_at) : Number.NEGATIVE_INFINITY;
    return ta !== tb ? ta - tb : a.canonicalId - b.canonicalId;
}

export function orderCandidates(
    candidates: QueryCandidate[],
    order: PracticeQuery["order"],
    ratingBand: [number, number] | null,
): QueryCandidate[] {
    const seeded = bySeed(order.seed);

    if (order.kind === "oldest") {
        const inBand = ratingBand ? candidates.filter((c) => withinBand(c.rating, ratingBand)) : candidates;
        return [...inBand].sort(byOldestSubmission);
    }

    if (order.kind === "seeded-random" || order.ratingCenter === null) {
        // Manual rating band is strict (mirrors online draw_practice_problems).
        const matched = ratingBand ? candidates.filter((c) => withinBand(c.rating, ratingBand)) : candidates;
        return [...matched].sort(seeded);
    }

    // Adaptive `nearest-rating`: prefer in-band (shuffled by seed), then nearest
    // rated outside the band, then unrated.
    const center = order.ratingCenter;
    const inBand = ratingBand
        ? candidates.filter((c) => withinBand(c.rating, ratingBand))
        : candidates.filter((c) => c.rating !== null);
    const rated = candidates.filter((c) => c.rating !== null && !inBand.includes(c));
    const unrated = candidates.filter((c) => c.rating === null && !inBand.includes(c));

    const byDistance = (a: QueryCandidate, b: QueryCandidate) => {
        const delta = Math.abs((a.rating?.rating ?? center) - center) - Math.abs((b.rating?.rating ?? center) - center);
        return delta !== 0 ? delta : seeded(a, b);
    };

    return [...inBand.sort(byDistance), ...rated.sort(byDistance), ...unrated.sort(seeded)];
}

function withinBand(rating: OfflineProblemRating | null, band: [number, number]): boolean {
    return rating !== null && rating.rating >= band[0] && rating.rating <= band[1];
}

// --- Coverage ----------------------------------------------------------------

export type Coverage = { topics: Set<string>; seriesIds: Set<string> };

export function coverageOf(candidates: QueryCandidate[]): Coverage {
    const topics = new Set<string>();
    const seriesIds = new Set<string>();
    for (const candidate of candidates) {
        if (candidate.problem.topic) topics.add(candidate.problem.topic);
        for (const placement of candidate.placements) {
            if (placement.topic) topics.add(placement.topic);
            const seriesId = placement.series?.id ?? placement.test?.seriesId ?? null;
            if (seriesId !== null) seriesIds.add(String(seriesId));
        }
    }
    return { topics, seriesIds };
}

export function missingCoverage(
    filters: Pick<Filters, "topic" | "seriesIds">,
    coverage: Coverage,
): { topic: string[]; seriesIds: string[] } {
    return {
        topic: filters.topic.filter((topic) => !coverage.topics.has(topic)),
        seriesIds: filters.seriesIds.filter((id) => !coverage.seriesIds.has(id)),
    };
}

// --- The draw ----------------------------------------------------------------

export function toPracticeProblem(candidate: QueryCandidate): OfflinePracticeProblem {
    return {
        canonicalId: candidate.canonicalId,
        problem: candidate.problem,
        sourcePackageIds: candidate.sourcePackageIds,
        placements: candidate.placements,
        rating: candidate.rating,
        progress: candidate.progress,
        debrief: candidate.debrief,
        progressIsProvisional: candidate.progressIsProvisional,
    };
}

export function runPracticeQuery(
    candidates: QueryCandidate[],
    query: PracticeQuery,
): { problems: OfflinePracticeProblem[]; availableCount: number } {
    const excluded = new Set(query.excludeCanonicalIds);
    const eligible = candidates.filter(
        (candidate) =>
            !excluded.has(candidate.canonicalId) &&
            candidateMatchesScope(candidate, query.filters) &&
            matchesAttributes(candidate, query.filters) &&
            practiceEligible(candidate, query.filters),
    );

    const ordered = orderCandidates(eligible, query.order, query.filters.ratingBand);
    return {
        problems: ordered.slice(0, Math.max(0, query.limit)).map(toPracticeProblem),
        availableCount: ordered.length,
    };
}

/** Browse is placement-oriented and intentionally does not call `practiceEligible`. */
export function runBrowseQuery(
    candidates: QueryCandidate[],
    query: BrowseQuery,
): { problems: OfflineBrowseProblem[]; availableCount: number } {
    const seenPlacements = new Set<number>();
    const rows = candidates.flatMap((candidate) =>
        candidate.placements.flatMap((placement) => {
            if (seenPlacements.has(placement.placementId)) return [];
            seenPlacements.add(placement.placementId);
            if (!matchesLocalProblemFilters({ ...candidate, placement }, query.filters)) return [];
            return [
                {
                    canonicalId: candidate.canonicalId,
                    problem: candidate.problem,
                    placement,
                    rating: candidate.rating,
                    progress: candidate.progress,
                    debrief: candidate.debrief,
                    progressIsProvisional: candidate.progressIsProvisional,
                } satisfies OfflineBrowseProblem,
            ];
        }),
    );
    const sort = query.sort ?? "number";
    if (sort === "discover") {
        const unscoped =
            query.filters.seriesId == null && query.filters.testId == null && !query.filters.search?.trim();
        const canonicalRows = unscoped
            ? (() => {
                  const seenCanonical = new Set<number>();
                  return rows.filter((row) => {
                      if (seenCanonical.has(row.canonicalId)) return false;
                      seenCanonical.add(row.canonicalId);
                      return true;
                  });
              })()
            : rows;
        const qualityRows = unscoped
            ? canonicalRows.filter(
                  (row) =>
                      Boolean(row.problem.statement) &&
                      row.problem.standalone !== false &&
                      (query.filters.isComputational === false || row.problem.answerStatus === "known"),
              )
            : canonicalRows;
        const pool = qualityRows.length > 0 ? qualityRows : canonicalRows;
        const seed = query.seed ?? 1;
        const canPersonalize = unscoped && query.filters.difficulty == null;
        const hasProgressFilter = Boolean(query.filters.reviewStatus?.length);
        let ordered: OfflineBrowseProblem[];
        if (canPersonalize) {
            const [lo, hi] = discoverRatingBand(query.playerRating);
            const preferred = pool.filter(
                (row) =>
                    row.rating != null &&
                    row.rating.rating >= lo &&
                    row.rating.rating <= hi &&
                    (hasProgressFilter || (row.progress?.times_seen ?? 0) === 0),
            );
            const preferredIds = new Set(preferred.map((row) => row.placement.placementId));
            const rest = pool.filter((row) => !preferredIds.has(row.placement.placementId));
            ordered = [...seededShuffle(preferred, seed), ...seededShuffle(rest, seed ^ 0x51f15e5)];
        } else {
            ordered = seededShuffle(pool, seed);
        }
        return {
            problems: ordered.slice(Math.max(0, query.offset), Math.max(0, query.offset) + Math.max(0, query.limit)),
            availableCount: ordered.length,
        };
    }

    if (sort === "newest") {
        rows.sort((a, b) => {
            const yearA = a.placement.test?.year ?? Number.NEGATIVE_INFINITY;
            const yearB = b.placement.test?.year ?? Number.NEGATIVE_INFINITY;
            return (
                yearB - yearA ||
                a.placement.problemNumber - b.placement.problemNumber ||
                a.canonicalId - b.canonicalId ||
                a.placement.placementId - b.placement.placementId
            );
        });
    } else if (sort === "rating-asc" || sort === "rating-desc") {
        const dir = sort === "rating-asc" ? 1 : -1;
        rows.sort((a, b) => {
            const ratingA = a.rating?.rating;
            const ratingB = b.rating?.rating;
            if (ratingA == null && ratingB == null) {
                return a.canonicalId - b.canonicalId || a.placement.placementId - b.placement.placementId;
            }
            if (ratingA == null) return 1;
            if (ratingB == null) return -1;
            return (
                (ratingA - ratingB) * dir ||
                a.canonicalId - b.canonicalId ||
                a.placement.placementId - b.placement.placementId
            );
        });
    } else {
        rows.sort(
            (a, b) =>
                a.placement.problemNumber - b.placement.problemNumber ||
                a.canonicalId - b.canonicalId ||
                a.placement.placementId - b.placement.placementId,
        );
    }
    return {
        problems: rows.slice(Math.max(0, query.offset), Math.max(0, query.offset) + Math.max(0, query.limit)),
        availableCount: rows.length,
    };
}
