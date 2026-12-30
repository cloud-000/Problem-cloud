import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { ProblemRow } from "#lib/library.js";
import {
    DIFFICULTY_SCALE_MAX,
    DIFFICULTY_SCALE_MIN,
    difficultyToElo,
    eloToDifficulty,
} from "#lib/difficulty-scale.js";
import {
    DEFAULT_PRACTICE_CENTER_ELO,
    RESERVE_MOCK_YEARS,
} from "#lib/practice/presets.js";
import { extractProblemYear, isOfficialAmcOrAimeProblem } from "#lib/practice/queue.js";
import {
    MAX_HISTORY_COUNT,
    RATING_RANGE,
    defaultPracticeSettings,
    drawGuestProblemSet,
    drawProblemSet,
    type MockTemplateId,
    type PracticeSettings,
} from "#lib/trainer.js";

type Supabase = SupabaseClient<Database>;

export type { MockTemplateId };

export type CoreTopic = "A" | "C" | "G" | "N";
export const CORE_TOPICS: readonly CoreTopic[] = ["A", "C", "G", "N"];

export type CurvedSlotSpec = {
    /** 1-based slot number in the generated test. */
    index: number;
    /** Target difficulty on the 1–10 scale. */
    targetDifficulty: number;
    /** Target Glicko Elo (`difficultyToElo(targetDifficulty)`). */
    targetElo: number;
    /** Preferred half-width around `targetElo` in Elo points. */
    toleranceElo: number;
};

export type MockGeneratorTemplate = {
    id: MockTemplateId;
    label: string;
    shortLabel: string;
    description: string;
    problemCount: number;
    timeLimitMinutes: number;
    /** Fixed 1–10 difficulty curve, or relative offsets when `relativeToPlayer` is true. */
    curve: readonly number[];
    /** When true, `curve` entries are offsets added to the player's current difficulty level. */
    relativeToPlayer?: boolean;
    /** Preferred tolerance around each slot's target Elo. */
    toleranceElo: number;
    /** Target per-topic quotas for balanced A/C/G/N coverage. */
    topicQuotas: Readonly<Record<CoreTopic, number>>;
    /** Strongly prefer distinct topics before repeating any topic (e.g. 5-problem ladder). */
    preferDistinctTopics?: boolean;
    /** Require computational gradeable problems. */
    computational: boolean;
    /** Avoid the most recent `RESERVE_MOCK_YEARS` official AMC/AIME papers when alternatives exist. */
    excludeReservedMockYears: boolean;
};

function buildConvexCurve(start: number, end: number, count: number, exponent = 1.35): number[] {
    if (count <= 1) return [Number(start.toFixed(1))];
    const curve: number[] = [];
    for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const value = start + (end - start) * Math.pow(t, exponent);
        curve.push(Number(value.toFixed(1)));
    }
    return curve;
}

export const MOCK_GENERATOR_TEMPLATES: readonly MockGeneratorTemplate[] = [
    {
        id: "mock_aime",
        label: "Generated Mock AIME",
        shortLabel: "Mock AIME",
        description: "15 ascending problems · 3h · balanced A/C/G/N",
        problemCount: 15,
        timeLimitMinutes: 180,
        curve: [4.0, 4.3, 4.6, 4.9, 5.2, 5.5, 5.8, 6.1, 6.4, 6.8, 7.1, 7.4, 7.8, 8.1, 8.5],
        toleranceElo: 120,
        topicQuotas: { A: 4, C: 4, G: 4, N: 3 },
        computational: true,
        excludeReservedMockYears: true,
    },
    {
        id: "mock_amc12",
        label: "Generated Mock AMC 12",
        shortLabel: "Mock AMC 12",
        description: "25 curved problems · 75m · balanced A/C/G/N",
        problemCount: 25,
        timeLimitMinutes: 75,
        curve: buildConvexCurve(1.8, 5.8, 25),
        toleranceElo: 100,
        topicQuotas: { A: 7, C: 6, G: 6, N: 6 },
        computational: true,
        excludeReservedMockYears: true,
    },
    {
        id: "mock_amc10",
        label: "Generated Mock AMC 10",
        shortLabel: "Mock AMC 10",
        description: "25 curved problems · 75m · balanced A/C/G/N",
        problemCount: 25,
        timeLimitMinutes: 75,
        curve: buildConvexCurve(1.5, 5.3, 25),
        toleranceElo: 100,
        topicQuotas: { A: 7, C: 6, G: 6, N: 6 },
        computational: true,
        excludeReservedMockYears: true,
    },
    {
        id: "ladder_5",
        label: "5-Problem Ladder",
        shortLabel: "5-Problem Ladder",
        description: "5 ascending steps around your rating · 45m",
        problemCount: 5,
        timeLimitMinutes: 45,
        curve: [-0.8, -0.3, 0.1, 0.5, 1.0],
        relativeToPlayer: true,
        toleranceElo: 120,
        topicQuotas: { A: 2, C: 1, G: 1, N: 1 },
        preferDistinctTopics: true,
        computational: true,
        excludeReservedMockYears: true,
    },
];

export function getMockGeneratorTemplate(id: MockTemplateId): MockGeneratorTemplate {
    return MOCK_GENERATOR_TEMPLATES.find((t) => t.id === id)!;
}

function clampDifficulty(level: number): number {
    return Math.max(DIFFICULTY_SCALE_MIN, Math.min(DIFFICULTY_SCALE_MAX, Number(level.toFixed(1))));
}

function clampEloBand(lo: number, hi: number): [number, number] {
    const a = Math.max(RATING_RANGE[0], Math.min(RATING_RANGE[1], Math.round(Math.min(lo, hi))));
    const b = Math.max(RATING_RANGE[0], Math.min(RATING_RANGE[1], Math.round(Math.max(lo, hi))));
    return [a, b];
}

function canonicalIdOf(problem: Pick<ProblemRow, "id" | "canonical_id">): number {
    return problem.canonical_id ?? problem.id;
}

function normalizeCoreTopic(topic: string | null | undefined): CoreTopic | null {
    const trimmed = topic?.trim().toUpperCase();
    if (trimmed === "A" || trimmed === "C" || trimmed === "G" || trimmed === "N") {
        return trimmed;
    }
    return null;
}

/** Expand a template into concrete per-slot difficulty & Elo targets. */
export function buildCurvedSlots(
    template: MockGeneratorTemplate,
    playerRating: number | null = null,
): CurvedSlotSpec[] {
    const baseLevel =
        playerRating != null && Number.isFinite(playerRating)
            ? eloToDifficulty(playerRating)
            : eloToDifficulty(DEFAULT_PRACTICE_CENTER_ELO);

    return template.curve.map((raw, idx) => {
        const targetDifficulty = template.relativeToPlayer ? clampDifficulty(baseLevel + raw) : clampDifficulty(raw);
        return {
            index: idx + 1,
            targetDifficulty,
            targetElo: difficultyToElo(targetDifficulty),
            toleranceElo: template.toleranceElo,
        };
    });
}

export type RatingFetchBand = {
    slotIndices: number[];
    eloRange: [number, number];
    fetchCount: number;
};

/**
 * Group adjacent curved slots into 3–5 contiguous Elo bands so candidate
 * fetching takes only a handful of parallel DB round-trips instead of one
 * query per problem slot.
 */
export function groupSlotsIntoBands(slots: readonly CurvedSlotSpec[], maxBands = 5): RatingFetchBand[] {
    if (slots.length === 0) return [];
    const desiredBands =
        slots.length <= 3 ? slots.length : slots.length <= 6 ? 3 : slots.length <= 16 ? 4 : Math.min(maxBands, 5);
    const bandCount = Math.max(1, Math.min(desiredBands, slots.length));

    const bands: RatingFetchBand[] = [];
    for (let b = 0; b < bandCount; b++) {
        const start = Math.floor((b * slots.length) / bandCount);
        const end = Math.floor(((b + 1) * slots.length) / bandCount);
        const slice = slots.slice(start, end);
        if (slice.length === 0) continue;

        let minElo = Number.POSITIVE_INFINITY;
        let maxElo = Number.NEGATIVE_INFINITY;
        for (const s of slice) {
            minElo = Math.min(minElo, s.targetElo - s.toleranceElo);
            maxElo = Math.max(maxElo, s.targetElo + s.toleranceElo);
        }
        const slotIndices: number[] = [];
        for (let i = start; i < end; i++) slotIndices.push(i);

        bands.push({
            slotIndices,
            eloRange: clampEloBand(minElo, maxElo),
            fetchCount: Math.min(50, Math.max(18, slice.length * 6)),
        });
    }
    return bands;
}

export type CurvedSelectionOptions = {
    topicQuotas?: Partial<Record<CoreTopic, number>>;
    preferDistinctTopics?: boolean;
    excludeReservedMockYears?: boolean;
    currentYear?: number;
    random?: () => number;
};

export type CurvedSelectionResult = {
    problems: ProblemRow[];
    slotTargets: CurvedSlotSpec[];
    shortfall: number;
};

function dedupeByCanonical(problems: readonly ProblemRow[]): ProblemRow[] {
    const seen = new Set<number>();
    const out: ProblemRow[] = [];
    for (const p of problems) {
        const cid = canonicalIdOf(p);
        if (seen.has(cid)) continue;
        seen.add(cid);
        out.push(p);
    }
    return out;
}

function defaultTopicQuotas(count: number): Record<CoreTopic, number> {
    const base = Math.floor(count / 4);
    const rem = count % 4;
    return {
        A: base + (rem > 0 ? 1 : 0),
        C: base + (rem > 1 ? 1 : 0),
        G: base + (rem > 2 ? 1 : 0),
        N: base,
    };
}

function scoreCandidateForSlot(input: {
    problem: ProblemRow;
    slot: CurvedSlotSpec;
    slotIdx: number;
    assigned: readonly (ProblemRow | null)[];
    topicCounts: Record<CoreTopic, number>;
    quotas: Record<CoreTopic, number>;
    preferDistinctTopics: boolean;
    excludeReservedMockYears: boolean;
    currentYear: number;
    random: () => number;
}): number {
    const { problem, slot, slotIdx, assigned, topicCounts, quotas } = input;
    let score = 0;

    // 1. Elo proximity to slot target (unrated candidates are softly penalized).
    const rating = problem.rating?.rating;
    if (rating != null && Number.isFinite(rating)) {
        const dist = Math.abs(rating - slot.targetElo);
        score -= (dist / Math.max(40, slot.toleranceElo)) * 2.2;
    } else {
        score -= 1.5;
    }

    // 2. Topic balance & adjacent topic variety.
    const topic = normalizeCoreTopic(problem.topic);
    if (topic != null) {
        const count = topicCounts[topic];
        const quota = quotas[topic];
        const need = quota - count;
        if (need > 0) {
            score += 1.8 + 0.35 * need;
        } else if (need === 0) {
            score -= 1.2;
        } else {
            score -= 2.5 + Math.abs(need);
        }

        if (input.preferDistinctTopics && count === 0) {
            score += 1.8;
        }

        const prevTopic = slotIdx > 0 ? normalizeCoreTopic(assigned[slotIdx - 1]?.topic) : null;
        const nextTopic = slotIdx + 1 < assigned.length ? normalizeCoreTopic(assigned[slotIdx + 1]?.topic) : null;
        if (prevTopic === topic || nextTopic === topic) {
            score -= 1.0;
        }
    }

    // 3. Quality preference (0 = unrated / neutral).
    const q = problem.quality ?? 0;
    if (q >= 5) score += 1.4;
    else if (q >= 4) score += 0.9;
    else if (q === 2) score -= 0.5;
    else if (q === 1) score -= 1.0;

    // 4. Era recency & avoiding reserved recent official AMC/AIME mock papers.
    const year = extractProblemYear(problem);
    if (year != null) {
        if (year >= 2010) score += 0.4;
        else if (year < 1995) score -= 0.5;

        if (
            input.excludeReservedMockYears &&
            isOfficialAmcOrAimeProblem(problem) &&
            year > input.currentYear - RESERVE_MOCK_YEARS
        ) {
            score -= 8.0;
        }
    }

    // 5. Gentle deterministic-capable tie breaker.
    score += (input.random() - 0.5) * 0.15;
    return score;
}

/**
 * Pure assignment algorithm for curved mock exams & ladders.
 *
 * Assigns distinct canonical problems to each target difficulty slot using
 * most-constrained-first greedy scoring (Elo proximity + topic quota balance +
 * quality + reserved-year avoidance), followed by bipartite augmenting-path
 * repair when tight pools conflict, and finally orders the selected problems
 * monotonically along the ascending curve.
 */
export function selectCurvedProblemSet(
    slots: readonly CurvedSlotSpec[],
    candidatesBySlot: readonly (readonly ProblemRow[])[],
    options: CurvedSelectionOptions = {},
): CurvedSelectionResult {
    const n = slots.length;
    if (n === 0) {
        return { problems: [], slotTargets: [], shortfall: 0 };
    }

    const random = options.random ?? Math.random;
    const currentYear = options.currentYear ?? new Date().getFullYear();
    const excludeReservedMockYears = options.excludeReservedMockYears ?? true;
    const preferDistinctTopics = options.preferDistinctTopics ?? false;
    const defaults = defaultTopicQuotas(n);
    const quotas: Record<CoreTopic, number> = {
        A: options.topicQuotas?.A ?? defaults.A,
        C: options.topicQuotas?.C ?? defaults.C,
        G: options.topicQuotas?.G ?? defaults.G,
        N: options.topicQuotas?.N ?? defaults.N,
    };

    const pools: ProblemRow[][] = slots.map((_, i) => dedupeByCanonical(candidatesBySlot[i] ?? []));

    const assigned: (ProblemRow | null)[] = Array.from({ length: n }, () => null);
    const usedCanonicals = new Set<number>();
    const topicCounts: Record<CoreTopic, number> = { A: 0, C: 0, G: 0, N: 0 };

    function recordAssigned(slotIdx: number, problem: ProblemRow): void {
        const previous = assigned[slotIdx];
        if (previous) {
            usedCanonicals.delete(canonicalIdOf(previous));
            const prevTopic = normalizeCoreTopic(previous.topic);
            if (prevTopic) topicCounts[prevTopic] = Math.max(0, topicCounts[prevTopic] - 1);
        }
        assigned[slotIdx] = problem;
        usedCanonicals.add(canonicalIdOf(problem));
        const nextTopic = normalizeCoreTopic(problem.topic);
        if (nextTopic) topicCounts[nextTopic] += 1;
    }

    // Pass 1: Assign most-constrained slots first (MRV heuristic).
    const slotOrder = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
        const diff = pools[a]!.length - pools[b]!.length;
        return diff !== 0 ? diff : a - b;
    });

    for (const slotIdx of slotOrder) {
        const slot = slots[slotIdx]!;
        let best: ProblemRow | null = null;
        let bestScore = Number.NEGATIVE_INFINITY;
        for (const candidate of pools[slotIdx]!) {
            if (usedCanonicals.has(canonicalIdOf(candidate))) continue;
            const s = scoreCandidateForSlot({
                problem: candidate,
                slot,
                slotIdx,
                assigned,
                topicCounts,
                quotas,
                preferDistinctTopics,
                excludeReservedMockYears,
                currentYear,
                random,
            });
            if (s > bestScore) {
                bestScore = s;
                best = candidate;
            }
        }
        if (best) {
            recordAssigned(slotIdx, best);
        }
    }

    // Pass 2: Augmenting-path repair for any unfilled slot whose candidates were
    // taken by another slot that still has an unused alternative.
    for (let unfilledIdx = 0; unfilledIdx < n; unfilledIdx++) {
        if (assigned[unfilledIdx] != null || pools[unfilledIdx]!.length === 0) continue;

        const ownerByCanonical = new Map<number, number>();
        for (let i = 0; i < n; i++) {
            const p = assigned[i];
            if (p) ownerByCanonical.set(canonicalIdOf(p), i);
        }

        const visitedSlots = new Set<number>([unfilledIdx]);
        const parentSlot = new Map<number, { fromSlot: number; problem: ProblemRow }>();
        const queue: number[] = [unfilledIdx];
        let found: { terminalSlot: number; freeProblem: ProblemRow } | null = null;

        while (queue.length > 0 && !found) {
            const curSlot = queue.shift()!;
            for (const cand of pools[curSlot]!) {
                const cid = canonicalIdOf(cand);
                if (!usedCanonicals.has(cid)) {
                    found = { terminalSlot: curSlot, freeProblem: cand };
                    break;
                }
                const owner = ownerByCanonical.get(cid);
                if (owner != null && !visitedSlots.has(owner)) {
                    visitedSlots.add(owner);
                    parentSlot.set(owner, { fromSlot: curSlot, problem: cand });
                    queue.push(owner);
                }
            }
        }

        if (found) {
            // Walk back from terminalSlot to unfilledIdx shifting assignments.
            let targetSlot = found.terminalSlot;
            let incoming = found.freeProblem;
            const moves: Array<{ slotIdx: number; problem: ProblemRow }> = [];
            while (true) {
                moves.push({ slotIdx: targetSlot, problem: incoming });
                const step = parentSlot.get(targetSlot);
                if (!step) break;
                incoming = step.problem;
                targetSlot = step.fromSlot;
            }
            // Clear displaced slots first to keep `usedCanonicals` consistent, then apply.
            for (const move of moves) {
                const prev = assigned[move.slotIdx];
                if (prev) {
                    usedCanonicals.delete(canonicalIdOf(prev));
                    const prevTopic = normalizeCoreTopic(prev.topic);
                    if (prevTopic) topicCounts[prevTopic] = Math.max(0, topicCounts[prevTopic] - 1);
                    assigned[move.slotIdx] = null;
                }
            }
            for (const move of moves) {
                recordAssigned(move.slotIdx, move.problem);
            }
        }
    }

    // Pass 3: Cross-pool graceful fallback if any slot is still empty while
    // unused candidates remain in neighboring bands.
    const anyEmpty = assigned.some((p) => p == null);
    if (anyEmpty) {
        const allUnused = dedupeByCanonical(pools.flat()).filter((p) => !usedCanonicals.has(canonicalIdOf(p)));
        for (let slotIdx = 0; slotIdx < n; slotIdx++) {
            if (assigned[slotIdx] != null) continue;
            const slot = slots[slotIdx]!;
            let best: ProblemRow | null = null;
            let bestScore = Number.NEGATIVE_INFINITY;
            for (const cand of allUnused) {
                if (usedCanonicals.has(canonicalIdOf(cand))) continue;
                const s = scoreCandidateForSlot({
                    problem: cand,
                    slot,
                    slotIdx,
                    assigned,
                    topicCounts,
                    quotas,
                    preferDistinctTopics,
                    excludeReservedMockYears,
                    currentYear,
                    random,
                });
                if (s > bestScore) {
                    bestScore = s;
                    best = cand;
                }
            }
            if (best) recordAssigned(slotIdx, best);
        }
    }

    // Keep only filled slots and polish order so ratings are monotonically non-decreasing.
    const chosenPairs: Array<{ slotIdx: number; problem: ProblemRow; sortKey: number }> = [];
    for (let i = 0; i < n; i++) {
        const p = assigned[i];
        if (!p) continue;
        const r = p.rating?.rating;
        const sortKey = r != null && Number.isFinite(r) ? r : slots[i]!.targetElo;
        chosenPairs.push({ slotIdx: i, problem: p, sortKey });
    }

    chosenPairs.sort((a, b) => {
        if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
        return a.slotIdx - b.slotIdx;
    });

    const problems = chosenPairs.map((pair) => pair.problem);
    return {
        problems,
        slotTargets: [...slots],
        shortfall: Math.max(0, n - problems.length),
    };
}

export type GenerateCurvedMockOptions = {
    playerRating?: number | null;
    pool?: "never" | "any" | "missed" | "attempted";
    /** Override whether recent official AMC/AIME papers are avoided; defaults to `template.excludeReservedMockYears`. */
    excludeReservedMockYears?: boolean;
    currentYear?: number;
    /** When true, uses public catalog draws instead of authenticated RPCs. */
    isGuest?: boolean;
    /** Injectable problem drawer for unit tests; defaults to `drawProblemSet`. */
    drawBand?: (settings: PracticeSettings, count: number) => Promise<ProblemRow[]>;
    random?: () => number;
};

function buildBandDrawSettings(
    template: MockGeneratorTemplate,
    eloRange: [number, number] | null,
    pool: "never" | "any" | "missed" | "attempted",
): PracticeSettings {
    return {
        ...defaultPracticeSettings(),
        adaptive: false,
        difficulty: eloRange ?? [...RATING_RANGE],
        computational: template.computational,
        answerAvailability: "with",
        solutionAvailability: "with",
        timesReviewed: pool === "never" ? [0, 0] : pool === "any" ? null : [1, MAX_HISTORY_COUNT],
        lastOutcome: pool === "missed" ? "incorrect" : "any",
        historyOrder: pool === "never" ? "random" : "oldest",
    };
}

/**
 * Generate a fresh curved mock exam or rating-scaled ladder in 3–5 parallel
 * band queries, then assign distinct problems maximizing difficulty fit,
 * A/C/G/N topic balance, and problem quality.
 */
export async function generateCurvedMock(
    supabase: Supabase,
    template: MockGeneratorTemplate,
    options: GenerateCurvedMockOptions = {},
): Promise<CurvedSelectionResult> {
    const slots = buildCurvedSlots(template, options.playerRating ?? null);
    const bands = groupSlotsIntoBands(slots);
    const poolMode = options.pool ?? "never";
    const drawer =
        options.drawBand ??
        (options.isGuest
            ? (settings: PracticeSettings, count: number) => drawGuestProblemSet(supabase, settings, count)
            : (settings: PracticeSettings, count: number) =>
                  drawProblemSet(supabase, settings, count, options.playerRating ?? null));

    const bandResults = await Promise.all(
        bands.map((band) => drawer(buildBandDrawSettings(template, band.eloRange, poolMode), band.fetchCount)),
    );

    const candidatesBySlot: ProblemRow[][] = slots.map(() => []);
    const allFetched = new Map<number, ProblemRow>();

    for (let b = 0; b < bands.length; b++) {
        const band = bands[b]!;
        const rows = bandResults[b] ?? [];
        for (const row of rows) {
            allFetched.set(canonicalIdOf(row), row);
        }
        for (const slotIdx of band.slotIndices) {
            candidatesBySlot[slotIdx]!.push(...rows);
        }
    }

    // Also share candidates across neighboring bands when within 1.5× slot tolerance
    // so boundary slots get smooth overlap without extra DB queries.
    const uniqueAll = [...allFetched.values()];
    for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]!;
        const maxDist = Math.round(slot.toleranceElo * 1.5);
        for (const p of uniqueAll) {
            const r = p.rating?.rating;
            if (r != null && Number.isFinite(r) && Math.abs(r - slot.targetElo) <= maxDist) {
                candidatesBySlot[i]!.push(p);
            }
        }
    }

    // If the strict unseen pool came up short overall, do one widened top-up fetch.
    if (uniqueAll.length < slots.length) {
        const fullRange = clampEloBand(
            slots[0]!.targetElo - slots[0]!.toleranceElo * 2,
            slots[slots.length - 1]!.targetElo + slots[slots.length - 1]!.toleranceElo * 2,
        );
        const topUp = await drawer(
            buildBandDrawSettings(template, fullRange, poolMode === "never" ? "any" : poolMode),
            Math.min(50, Math.max(25, slots.length * 2)),
        );
        for (const row of topUp) {
            const cid = canonicalIdOf(row);
            if (!allFetched.has(cid)) {
                allFetched.set(cid, row);
                for (let i = 0; i < slots.length; i++) {
                    candidatesBySlot[i]!.push(row);
                }
            }
        }
    }

    return selectCurvedProblemSet(slots, candidatesBySlot, {
        topicQuotas: template.topicQuotas,
        preferDistinctTopics: template.preferDistinctTopics,
        excludeReservedMockYears: options.excludeReservedMockYears ?? template.excludeReservedMockYears,
        currentYear: options.currentYear,
        random: options.random,
    });
}
