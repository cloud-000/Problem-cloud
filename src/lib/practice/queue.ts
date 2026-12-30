import type { ProblemRow } from "#lib/library.js";
import { RATING_RANGE, type PracticeResult, type PracticeSession, type PracticeSettings } from "#lib/trainer.js";
import type { TrainerDataSource } from "#lib/trainer-data-source.js";
import {
    DEFAULT_PRACTICE_CENTER_ELO,
    EXPLORE_ADAPTIVE_RANGE,
    RESERVE_MOCK_YEARS,
    aime10PlusFallbackOrder,
    buildAime10PlusSlotSettings,
    chooseAime10PlusSlot,
    chooseCoreMixSlot,
    coreMixFallbackOrder,
    resolveCoreMixSlotBand,
    resolvePresetRatingBand,
    selectionKey,
    type Aime10PlusSlot,
    type BuiltInPresetId,
    type CoreMixSlot,
    type SeriesOption,
} from "#lib/practice/presets.js";

export type QueuedPracticeDraw = PracticeResult & {
    slot?: CoreMixSlot | Aime10PlusSlot;
    preset?: BuiltInPresetId | null;
};

export interface PracticeQueueOptions {
    session: PracticeSession;
    source: TrainerDataSource;
    series: () => readonly SeriesOption[];
    ratingCenter?: () => number | null;
    targetBufferSize?: number;
    year?: number;
    random?: () => number;
}

export type CandidateScoringContext = {
    recentTopics?: readonly string[];
    avoidReservedMockYears?: boolean;
    hasExplicitYearRange?: boolean;
    currentYear?: number;
    random?: () => number;
};

export /** Number of candidate problems fetched per slot draw for diversity & quality ranking. */
const CANDIDATE_POOL_SIZE = 4;

const MAX_RECENT_SLOTS = 8;
const MAX_RECENT_TOPICS = 4;
const ALL_CORE_MIX_SLOTS: readonly CoreMixSlot[] = ["fluency", "core", "stretch"];
const ALL_AIME_SLOTS: readonly Aime10PlusSlot[] = ["warm_up", "core", "stretch"];

const OFFICIAL_AMC_AIME_RE = /\b(amc\s*(8|10|12)|aime)\b/i;

function cloneSettings(settings: PracticeSettings): PracticeSettings {
    // Plain-JSON clone safely unwraps Svelte 5 `$state` Proxies, which throw
    // DataCloneError under `structuredClone`.
    return JSON.parse(JSON.stringify(settings)) as PracticeSettings;
}

function canonicalIdOf(problem: { id: number; canonical_id?: number | null }): number {
    return problem.canonical_id ?? problem.id;
}

function selectionSignature(settings: PracticeSettings, preset: BuiltInPresetId | null): string {
    return `${preset ?? ""}:${selectionKey(settings)}`;
}

function hasExplicitYearRange(settings: PracticeSettings): boolean {
    const scopes = settings.seriesScopes ?? {};
    return (settings.seriesIds ?? []).some((id) => {
        const range = scopes[id]?.yearRange;
        return Array.isArray(range) && range.length === 2;
    });
}

function clampBand(lo: number, hi: number): [number, number] {
    const a = Math.max(RATING_RANGE[0], Math.min(RATING_RANGE[1], Math.round(Math.min(lo, hi))));
    const b = Math.max(RATING_RANGE[0], Math.min(RATING_RANGE[1], Math.round(Math.max(lo, hi))));
    return [a, b];
}

/** Extract the 4-digit competition year from a problem's test metadata or name. */
export function extractProblemYear(problem: Pick<ProblemRow, "tests">): number | null {
    const explicit = (problem.tests as { year?: number | null } | null | undefined)?.year;
    if (typeof explicit === "number" && Number.isInteger(explicit) && explicit >= 1900 && explicit <= 2100) {
        return explicit;
    }
    const name = problem.tests?.name;
    if (!name) return null;
    const match = name.match(/\b(19\d{2}|20\d{2})\b/);
    return match ? Number(match[1]) : null;
}

/** True when a problem comes from an official AMC 8/10/12 or AIME paper. */
export function isOfficialAmcOrAimeProblem(problem: Pick<ProblemRow, "tests">): boolean {
    const seriesName = problem.tests?.series?.name ?? "";
    const testName = problem.tests?.name ?? "";
    return OFFICIAL_AMC_AIME_RE.test(seriesName) || OFFICIAL_AMC_AIME_RE.test(testName);
}

/**
 * Soft-score a candidate problem for practice variety, quality, era recency,
 * and preserving recent official AMC/AIME papers for mock exams.
 */
export function scorePracticeCandidate(problem: ProblemRow, ctx: CandidateScoringContext = {}): number {
    let score = 0;

    // 1. Topic rotation: penalize repeats of the last 1–2 served topics.
    const topic = problem.topic?.trim();
    const recentTopics = ctx.recentTopics ?? [];
    if (topic && recentTopics.length > 0) {
        const last = recentTopics[recentTopics.length - 1];
        const prev = recentTopics.length >= 2 ? recentTopics[recentTopics.length - 2] : null;
        if (topic === last) {
            score -= 2.5;
        } else if (prev != null && topic === prev) {
            score -= 1.2;
        } else {
            score += 0.4;
        }
    }

    // 2. Quality preference (0 = unrated / neutral).
    const quality = problem.quality ?? 0;
    if (quality >= 5) score += 1.5;
    else if (quality >= 4) score += 1.0;
    else if (quality === 2) score -= 0.6;
    else if (quality === 1) score -= 1.2;

    // 3. Era recency & reserving recent official AMC/AIME years when no explicit year range is set.
    const year = extractProblemYear(problem);
    if (!ctx.hasExplicitYearRange && year != null) {
        if (year >= 2010) score += 0.6;
        else if (year < 1995) score -= 0.7;

        if (ctx.avoidReservedMockYears && isOfficialAmcOrAimeProblem(problem)) {
            const currentYear = ctx.currentYear ?? new Date().getFullYear();
            if (year > currentYear - RESERVE_MOCK_YEARS) {
                score -= 5.0;
            }
        }
    }

    // 4. Gentle tie-breaking jitter so equal candidates stay varied.
    const rand = (ctx.random ?? Math.random)();
    score += (rand - 0.5) * 0.4;

    return score;
}

/** Pick the highest-scoring non-null candidate from a candidate pool. */
export function selectBestCandidate<T extends { problem: ProblemRow | null }>(
    candidates: readonly T[],
    ctx: CandidateScoringContext = {},
): T | null {
    let best: T | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const candidate of candidates) {
        if (!candidate.problem) continue;
        const score = scorePracticeCandidate(candidate.problem, ctx);
        if (score > bestScore) {
            bestScore = score;
            best = candidate;
        }
    }
    return best;
}

export function createPracticeQueue(options: PracticeQueueOptions) {
    const targetBufferSize = Math.max(1, Math.round(options.targetBufferSize ?? 3));

    let generation = 0;
    let currentSettings: PracticeSettings | null = null;
    let currentPreset: BuiltInPresetId | null = null;
    let currentSignature: string | null = null;
    let buffer: QueuedPracticeDraw[] = [];
    let exhausted = false;
    let recentCoreMixSlots: CoreMixSlot[] = [];
    let exhaustedCoreMixSlots = new Set<CoreMixSlot>();
    let lastCoreMixCenter: number | null = null;
    let recentAimeSlots: Aime10PlusSlot[] = [];
    let exhaustedAimeSlots = new Set<Aime10PlusSlot>();
    let recentTopics: string[] = [];
    let attemptedFixedIds = new Set<number>();
    let takenIds = new Set<number>();
    let inFlight: { generation: number; promise: Promise<void> } | null = null;

    function isFixedList(settings: PracticeSettings | null): boolean {
        return settings?.problemIds != null;
    }

    function buildShadowSession(bypassSessionShown = false): PracticeSession {
        const shownIds = bypassSessionShown ? new Set<number>() : new Set(options.session.shownIds);
        for (const id of takenIds) {
            shownIds.add(id);
        }
        for (const item of buffer) {
            if (item.problem) {
                shownIds.add(canonicalIdOf(item.problem));
            }
        }
        return {
            shownIds,
            drawIndex: options.session.drawIndex + buffer.length,
        };
    }

    function recordRecentCoreMixSlot(slot: CoreMixSlot): void {
        recentCoreMixSlots.push(slot);
        if (recentCoreMixSlots.length > MAX_RECENT_SLOTS) {
            recentCoreMixSlots.splice(0, recentCoreMixSlots.length - MAX_RECENT_SLOTS);
        }
    }

    function recordRecentAimeSlot(slot: Aime10PlusSlot): void {
        recentAimeSlots.push(slot);
        if (recentAimeSlots.length > MAX_RECENT_SLOTS) {
            recentAimeSlots.splice(0, recentAimeSlots.length - MAX_RECENT_SLOTS);
        }
    }

    function recordRecentTopic(problem: ProblemRow | null | undefined): void {
        const topic = problem?.topic?.trim();
        if (!topic) return;
        recentTopics.push(topic);
        if (recentTopics.length > MAX_RECENT_TOPICS) {
            recentTopics.splice(0, recentTopics.length - MAX_RECENT_TOPICS);
        }
    }

    function scoringContext(settings: PracticeSettings, preset: BuiltInPresetId | null): CandidateScoringContext {
        return {
            recentTopics,
            avoidReservedMockYears: preset != null,
            hasExplicitYearRange: hasExplicitYearRange(settings),
            currentYear: options.year ?? new Date().getFullYear(),
            random: options.random,
        };
    }

    function dedupePool(batch: readonly PracticeResult[], shownIds: ReadonlySet<number>): PracticeResult[] {
        const seen = new Set<number>(shownIds);
        const out: PracticeResult[] = [];
        for (const item of batch) {
            if (!item.problem) continue;
            const cid = canonicalIdOf(item.problem);
            if (seen.has(cid)) continue;
            seen.add(cid);
            out.push(item);
        }
        return out;
    }

    async function drawCandidatePool(
        settings: PracticeSettings,
        shadow: PracticeSession,
        poolSize: number,
    ): Promise<PracticeResult[]> {
        if (options.source.drawBatch && !settings.adaptive) {
            const batch = await options.source.drawBatch(settings, shadow, poolSize);
            return dedupePool(batch, shadow.shownIds);
        }
        const result = await options.source.queryProblems({
            settings,
            session: shadow,
            ratingCenter: options.ratingCenter?.() ?? null,
        });
        if (result.problem && !shadow.shownIds.has(canonicalIdOf(result.problem))) {
            return [result];
        }
        return [];
    }

    function selectFromPool(
        pool: PracticeResult[],
        needed: number,
        settings: PracticeSettings,
        preset: BuiltInPresetId | null,
        slot?: CoreMixSlot | Aime10PlusSlot,
    ): number {
        const remaining = [...pool];
        let added = 0;
        while (added < needed && remaining.length > 0) {
            const best = selectBestCandidate(remaining, scoringContext(settings, preset));
            if (!best?.problem) break;
            const bestCid = canonicalIdOf(best.problem);
            buffer.push(slot ? { ...best, slot, preset } : { ...best, preset });
            recordRecentTopic(best.problem);
            added += 1;
            const idx = remaining.findIndex((item) => item.problem && canonicalIdOf(item.problem) === bestCid);
            if (idx >= 0) remaining.splice(idx, 1);
            else break;
        }
        return added;
    }

    /**
     * Explicit `problemIds` (such as a blind review pass) deliberately bypass
     * ordinary new-problem `session.shownIds` exclusions so a problem you
     * previously attempted can always be retried. Only dedupe within this pass.
     */
    async function refillFixedProblemIds(
        gen: number,
        settings: PracticeSettings,
        preset: BuiltInPresetId | null,
        desiredBufferSize: number,
    ): Promise<void> {
        const ids = settings.problemIds ?? [];
        const shadow = buildShadowSession(true);

        for (const id of ids) {
            if (gen !== generation || buffer.length >= desiredBufferSize) return;
            if (shadow.shownIds.has(id) || attemptedFixedIds.has(id)) continue;

            attemptedFixedIds.add(id);
            const loaded = await options.source.getProblem(id);
            if (gen !== generation) return;
            if (!loaded?.problem || !loaded.problem.statement?.trim()) continue;

            const canonical = canonicalIdOf(loaded.problem);
            if (shadow.shownIds.has(canonical)) continue;

            shadow.shownIds.add(canonical);
            buffer.push({
                problem: loaded.problem,
                progress: loaded.progress,
                source: "review",
                preset,
            });
            recordRecentTopic(loaded.problem);
        }

        if (gen !== generation) return;
        const remaining = ids.some((id) => !shadow.shownIds.has(id) && !attemptedFixedIds.has(id));
        if (!remaining && buffer.length < desiredBufferSize) {
            exhausted = true;
        }
    }

    async function refillCoreMix(gen: number, settings: PracticeSettings, desiredBufferSize: number): Promise<void> {
        const rawCenter = options.ratingCenter?.() ?? null;
        const effectiveCenter = rawCenter != null && Number.isFinite(rawCenter) ? rawCenter : DEFAULT_PRACTICE_CENTER_ELO;
        if (lastCoreMixCenter != null && Math.abs(effectiveCenter - lastCoreMixCenter) >= 50) {
            exhaustedCoreMixSlots.clear();
        }
        lastCoreMixCenter = effectiveCenter;

        while (gen === generation && buffer.length < desiredBufferSize) {
            const availableSlots = ALL_CORE_MIX_SLOTS.filter((slot) => !exhaustedCoreMixSlots.has(slot));
            const shadow = buildShadowSession();

            if (availableSlots.length === 0) {
                const fallback = await options.source.queryProblems({
                    settings,
                    session: shadow,
                    ratingCenter: rawCenter,
                });
                if (gen !== generation) return;
                if (fallback.problem && !shadow.shownIds.has(canonicalIdOf(fallback.problem))) {
                    buffer.push({ ...fallback, preset: "core_mix" });
                    recordRecentTopic(fallback.problem);
                    continue;
                }
                exhausted = true;
                return;
            }

            const primary = chooseCoreMixSlot({
                drawIndex: options.session.drawIndex + buffer.length,
                recentSlots: recentCoreMixSlots,
                availableSlots,
                random: options.random,
            });
            if (!primary) {
                exhausted = true;
                return;
            }

            let stepFilled = false;
            for (const candidateSlot of coreMixFallbackOrder(primary)) {
                if (gen !== generation) return;
                if (!availableSlots.includes(candidateSlot)) continue;

                const band = resolveCoreMixSlotBand(candidateSlot, rawCenter);
                const slotSettings: PracticeSettings = {
                    ...settings,
                    adaptive: false,
                    difficulty: band,
                };
                const pool = await drawCandidatePool(slotSettings, shadow, CANDIDATE_POOL_SIZE);
                if (gen !== generation) return;

                if (pool.length > 0) {
                    const added = selectFromPool(pool, 1, settings, "core_mix", candidateSlot);
                    if (added > 0) {
                        recordRecentCoreMixSlot(candidateSlot);
                        stepFilled = true;
                        break;
                    }
                }

                exhaustedCoreMixSlots.add(candidateSlot);
            }

            if (!stepFilled) {
                const fallback = await options.source.queryProblems({
                    settings,
                    session: shadow,
                    ratingCenter: rawCenter,
                });
                if (gen !== generation) return;
                if (fallback.problem && !shadow.shownIds.has(canonicalIdOf(fallback.problem))) {
                    buffer.push({ ...fallback, preset: "core_mix" });
                    recordRecentTopic(fallback.problem);
                    continue;
                }
                exhausted = true;
                return;
            }
        }
    }

    async function refillShiftedBandPreset(
        gen: number,
        settings: PracticeSettings,
        preset: "warm_up" | "stretch",
        desiredBufferSize: number,
    ): Promise<void> {
        const rawCenter = options.ratingCenter?.() ?? null;
        const band = resolvePresetRatingBand(preset, rawCenter);
        const bandedSettings: PracticeSettings = {
            ...settings,
            adaptive: false,
            difficulty: band,
        };

        if (options.source.drawBatch) {
            const shadow = buildShadowSession();
            const needed = Math.max(1, desiredBufferSize - buffer.length);
            const poolSize = Math.max(CANDIDATE_POOL_SIZE, needed * 3);
            const pool = await drawCandidatePool(bandedSettings, shadow, poolSize);
            if (gen !== generation) return;

            if (pool.length > 0) {
                const added = selectFromPool(pool, needed, settings, preset);
                if (added > 0) return;
            }

            // Fallback when the narrow shifted band has no remaining problems.
            const fallback = await options.source.queryProblems({
                settings,
                session: shadow,
                ratingCenter: rawCenter,
            });
            if (gen !== generation) return;
            if (fallback.problem && !shadow.shownIds.has(canonicalIdOf(fallback.problem))) {
                buffer.push({ ...fallback, preset });
                recordRecentTopic(fallback.problem);
                return;
            }
            exhausted = true;
            return;
        }

        while (gen === generation && buffer.length < desiredBufferSize) {
            const shadow = buildShadowSession();
            let result = await options.source.queryProblems({
                settings: bandedSettings,
                session: shadow,
                ratingCenter: rawCenter,
            });
            if (gen !== generation) return;
            if (!result.problem || shadow.shownIds.has(canonicalIdOf(result.problem))) {
                result = await options.source.queryProblems({
                    settings,
                    session: shadow,
                    ratingCenter: rawCenter,
                });
                if (gen !== generation) return;
            }
            if (!result.problem || shadow.shownIds.has(canonicalIdOf(result.problem))) {
                exhausted = true;
                return;
            }
            buffer.push({ ...result, preset });
            recordRecentTopic(result.problem);
        }
    }

    async function refillAime10Plus(gen: number, settings: PracticeSettings, desiredBufferSize: number): Promise<void> {
        const seriesList = options.series();
        const eligibleSlots = ALL_AIME_SLOTS.filter(
            (slot) =>
                !exhaustedAimeSlots.has(slot) &&
                buildAime10PlusSlotSettings(slot, seriesList, settings, options.year) != null,
        );

        while (gen === generation && buffer.length < desiredBufferSize) {
            const availableSlots = eligibleSlots.filter((slot) => !exhaustedAimeSlots.has(slot));
            if (availableSlots.length === 0) {
                exhausted = true;
                return;
            }

            const primary = chooseAime10PlusSlot({
                drawIndex: options.session.drawIndex + buffer.length,
                recentSlots: recentAimeSlots,
                availableSlots,
                random: options.random,
            });
            if (!primary) {
                exhausted = true;
                return;
            }

            const shadow = buildShadowSession();
            let stepFilled = false;

            for (const candidateSlot of aime10PlusFallbackOrder(primary)) {
                if (gen !== generation) return;
                if (!availableSlots.includes(candidateSlot)) continue;
                const slotSettings = buildAime10PlusSlotSettings(candidateSlot, seriesList, settings, options.year);
                if (!slotSettings) {
                    exhaustedAimeSlots.add(candidateSlot);
                    continue;
                }

                const pool = await drawCandidatePool(slotSettings, shadow, CANDIDATE_POOL_SIZE);
                if (gen !== generation) return;

                if (pool.length > 0) {
                    const added = selectFromPool(pool, 1, slotSettings, "aime_10_plus", candidateSlot);
                    if (added > 0) {
                        recordRecentAimeSlot(candidateSlot);
                        stepFilled = true;
                        break;
                    }
                }

                exhaustedAimeSlots.add(candidateSlot);
            }

            if (!stepFilled) {
                exhausted = true;
                return;
            }
        }
    }

    async function refillStandard(
        gen: number,
        settings: PracticeSettings,
        preset: BuiltInPresetId | null,
        desiredBufferSize: number,
    ): Promise<void> {
        const rawCenter = options.ratingCenter?.() ?? null;
        const needed = Math.max(1, desiredBufferSize - buffer.length);

        if (options.source.drawBatch) {
            let batchSettings: PracticeSettings | null = null;
            if (!settings.adaptive) {
                batchSettings = settings;
            } else if (rawCenter != null && Number.isFinite(rawCenter)) {
                const half = settings.adaptiveRange ?? EXPLORE_ADAPTIVE_RANGE;
                batchSettings = {
                    ...settings,
                    adaptive: false,
                    difficulty: clampBand(rawCenter - half, rawCenter + half),
                };
            } else if (preset === "other_contests") {
                const half = settings.adaptiveRange ?? EXPLORE_ADAPTIVE_RANGE;
                batchSettings = {
                    ...settings,
                    adaptive: false,
                    difficulty: clampBand(DEFAULT_PRACTICE_CENTER_ELO - half, DEFAULT_PRACTICE_CENTER_ELO + half),
                };
            }

            if (batchSettings) {
                const shadow = buildShadowSession();
                const poolSize = Math.max(CANDIDATE_POOL_SIZE, needed * 3);
                const pool = await drawCandidatePool(batchSettings, shadow, poolSize);
                if (gen !== generation) return;

                if (pool.length > 0) {
                    const added = selectFromPool(pool, needed, settings, preset);
                    if (added > 0) return;
                }

                // For adaptive tracks, fall back to nearest-rating / unbanded draw when narrow band is empty.
                if (settings.adaptive) {
                    const fallback = await options.source.queryProblems({
                        settings,
                        session: shadow,
                        ratingCenter: rawCenter,
                    });
                    if (gen !== generation) return;
                    if (fallback.problem && !shadow.shownIds.has(canonicalIdOf(fallback.problem))) {
                        buffer.push({ ...fallback, preset });
                        recordRecentTopic(fallback.problem);
                        return;
                    }
                }
                exhausted = true;
                return;
            }
        }

        while (gen === generation && buffer.length < desiredBufferSize) {
            const shadow = buildShadowSession();
            const result = await options.source.queryProblems({
                settings,
                session: shadow,
                ratingCenter: rawCenter,
            });
            if (gen !== generation) return;

            if (!result.problem || shadow.shownIds.has(canonicalIdOf(result.problem))) {
                exhausted = true;
                return;
            }
            buffer.push({ ...result, preset });
            recordRecentTopic(result.problem);
        }
    }

    async function runRefill(gen: number, desiredBufferSize: number): Promise<void> {
        const settings = currentSettings;
        const preset = currentPreset;
        if (!settings || gen !== generation || exhausted) return;

        if (settings.problemIds != null) {
            await refillFixedProblemIds(gen, settings, preset, desiredBufferSize);
            return;
        }
        if (preset === "core_mix") {
            await refillCoreMix(gen, settings, desiredBufferSize);
            return;
        }
        if (preset === "warm_up" || preset === "stretch") {
            await refillShiftedBandPreset(gen, settings, preset, desiredBufferSize);
            return;
        }
        if (preset === "aime_10_plus") {
            await refillAime10Plus(gen, settings, desiredBufferSize);
            return;
        }
        await refillStandard(gen, settings, preset, desiredBufferSize);
    }

    function startRefill(desiredBufferSize: number): Promise<void> {
        const gen = generation;
        if (inFlight && inFlight.generation === gen) {
            return inFlight.promise;
        }
        const promise = runRefill(gen, desiredBufferSize).finally(() => {
            if (inFlight?.promise === promise) {
                inFlight = null;
            }
        });
        inFlight = { generation: gen, promise };
        return promise;
    }

    function configure(settings: PracticeSettings, preset: BuiltInPresetId | null): void {
        const nextSignature = selectionSignature(settings, preset);
        if (currentSignature === nextSignature) {
            currentSettings = cloneSettings(settings);
            currentPreset = preset;
            return;
        }

        generation += 1;
        currentSettings = cloneSettings(settings);
        currentPreset = preset;
        currentSignature = nextSignature;
        buffer = [];
        exhausted = false;
        recentCoreMixSlots = [];
        exhaustedCoreMixSlots = new Set<CoreMixSlot>();
        lastCoreMixCenter = null;
        recentAimeSlots = [];
        exhaustedAimeSlots = new Set<Aime10PlusSlot>();
        recentTopics = [];
        attemptedFixedIds = new Set<number>();
        takenIds = new Set<number>();
        inFlight = null;
    }

    async function warm(): Promise<void> {
        const gen = generation;
        if (!currentSettings || exhausted) return;
        try {
            if (inFlight && inFlight.generation === gen) {
                await inFlight.promise;
            }
            if (gen !== generation || exhausted || buffer.length >= targetBufferSize) {
                return;
            }
            await startRefill(targetBufferSize);
        } catch {
            // Background prefetch errors stay silent so foreground take() can retry and surface them.
        }
    }

    async function take(): Promise<QueuedPracticeDraw> {
        const gen = generation;
        if (!currentSettings) {
            return { problem: null, source: "practice", progress: null, preset: currentPreset };
        }
        const bypassSessionShown = isFixedList(currentSettings);

        while (true) {
            while (buffer.length > 0) {
                const next = buffer.shift()!;
                if (next.problem) {
                    const cid = canonicalIdOf(next.problem);
                    const blocked = bypassSessionShown
                        ? takenIds.has(cid)
                        : options.session.shownIds.has(cid) || takenIds.has(cid);
                    if (!blocked) {
                        takenIds.add(cid);
                        if (!exhausted && buffer.length < Math.max(1, targetBufferSize - 1)) {
                            void warm();
                        }
                        return next;
                    }
                }
            }

            if (exhausted || gen !== generation) {
                return {
                    problem: null,
                    source: "practice",
                    progress: null,
                    preset: currentPreset,
                };
            }

            if (inFlight && inFlight.generation === gen) {
                await inFlight.promise;
            } else {
                await startRefill(1);
            }

            if (gen !== generation) {
                return {
                    problem: null,
                    source: "practice",
                    progress: null,
                    preset: currentPreset,
                };
            }
        }
    }

    function clear(): void {
        generation += 1;
        buffer = [];
        exhausted = false;
        exhaustedCoreMixSlots = new Set<CoreMixSlot>();
        lastCoreMixCenter = null;
        exhaustedAimeSlots = new Set<Aime10PlusSlot>();
        attemptedFixedIds = new Set<number>();
        takenIds = new Set<number>();
        inFlight = null;
    }

    function bufferedCount(): number {
        return buffer.length;
    }

    return {
        configure,
        take,
        warm,
        clear,
        bufferedCount,
    };
}
