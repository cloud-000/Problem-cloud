import {
    ADAPTIVE_RANGE_DEFAULT,
    RATING_RANGE,
    defaultPracticeSettings,
    normalizePracticeHistory,
    type PracticeSettings,
    type Range,
} from "#lib/trainer.js";
import { normalizeTagList } from "#lib/tags.js";

export const RESERVE_MOCK_YEARS = 4;
const AIME_FIRST_YEAR = 1983;

/** Fallback rating center (d = 4.5) used for level-relative presets before a player is rated. */
export const DEFAULT_PRACTICE_CENTER_ELO = 1400;

export type BuiltInPresetId = "core_mix" | "aime_10_plus" | "warm_up" | "stretch" | "other_contests";

export type SeriesOption = { value: string; label: string };

export type PracticePresetInfo = {
    id: BuiltInPresetId;
    label: string;
    description: string;
};

export const PRACTICE_PRESETS: readonly PracticePresetInfo[] = [
    {
        id: "core_mix",
        label: "For You",
        description: "Adaptive mix around your level",
    },
    {
        id: "warm_up",
        label: "Warm up",
        description: "Easier problems to build speed and fluency",
    },
    {
        id: "stretch",
        label: "Stretch",
        description: "Harder problems above your rating",
    },
    {
        id: "other_contests",
        label: "Explore",
        description: "Invitational gems matched to your level",
    },
];

const LEGACY_PRESET_INFO: Readonly<Record<string, PracticePresetInfo>> = {
    aime_10_plus: {
        id: "aime_10_plus",
        label: "AIME 10+",
        description: "A mix centered on the middle of the exam",
    },
};

export type CoreMixSlot = "fluency" | "core" | "stretch";

export const CORE_MIX_SLOT_CONFIG: Readonly<
    Record<CoreMixSlot, { weight: number; offset: number; halfWidth: number }>
> = {
    fluency: { weight: 0.25, offset: -140, halfWidth: 80 },
    core: { weight: 0.55, offset: 10, halfWidth: 80 },
    stretch: { weight: 0.2, offset: 160, halfWidth: 80 },
};

const CORE_MIX_FALLBACK_ORDER: readonly CoreMixSlot[] = ["core", "fluency", "stretch"];

export const WARM_UP_BAND_CONFIG = {
    offset: -180,
    halfWidth: 100,
    unratedFallback: [900, 1250] as readonly [number, number],
} as const;

export const STRETCH_BAND_CONFIG = {
    offset: 190,
    halfWidth: 100,
    unratedFallback: [1650, 2000] as readonly [number, number],
} as const;

export const EXPLORE_ADAPTIVE_RANGE = 180;

export type Aime10PlusSlot = "warm_up" | "core" | "stretch";

const AIME_10_PLUS_WEIGHTS: Record<Aime10PlusSlot, number> = {
    warm_up: 0.25,
    core: 0.55,
    stretch: 0.2,
};

const AIME_10_PLUS_FALLBACK_ORDER: readonly Aime10PlusSlot[] = ["core", "warm_up", "stretch"];

const AIME_SLOT_NUMBER_BANDS: Record<Aime10PlusSlot, [number, number]> = {
    warm_up: [1, 5],
    core: [6, 10],
    stretch: [11, 13],
};

/** Preferred non-MAA invitational contests surfaced by the Explore preset. */
const INVITATIONAL_SERIES_PATTERN =
    /\b(hmmt|pumac|smt|bmt|cmimc|chmmc|omo|nimo|purple\s*comet|mandelbrot|mpfg|farml|arml|dmm|jhmt|mmt|stanford|berkeley|carnegie\s*mellon|caltech|harvard|princeton|duke)\b/i;

/** Excluded from Explore when invitational / non-MAA alternatives exist. */
const EXPLORE_EXCLUDED_PATTERN =
    /\b(amc\s*(8|10|12)|aime|ajhsme|ahsme|mathcounts|usamo|usajmo|usamts|mpfg\s+olympiad|imo|elmo|tstst|tst|rmm|egmo|apmo|putnam|olympiad|proof)\b/i;

function isAimeSeries(series: SeriesOption): boolean {
    return series.label.trim().toUpperCase() === "AIME";
}

function findAimeSeries(series: readonly SeriesOption[]): SeriesOption | null {
    return series.find(isAimeSeries) ?? null;
}

function nonAimeSeriesIds(series: readonly SeriesOption[]): string[] {
    return series.filter((s) => !isAimeSeries(s)).map((s) => s.value);
}

/**
 * Select non-MAA invitational series for the Explore preset, excluding AMC 8/10/12,
 * AIME, MATHCOUNTS, and pure proof olympiads when invitational alternatives exist,
 * and falling back cleanly to non-AIME series on minimal catalogs.
 */
export function exploreSeriesIds(series: readonly SeriesOption[]): string[] {
    const eligible = series.filter((s) => !EXPLORE_EXCLUDED_PATTERN.test(s.label.trim()));
    const invitationals = eligible.filter((s) => INVITATIONAL_SERIES_PATTERN.test(s.label.trim()));
    if (invitationals.length > 0) {
        return invitationals.map((s) => s.value);
    }
    if (eligible.length > 0) {
        return eligible.map((s) => s.value);
    }
    return nonAimeSeriesIds(series);
}

function clampShiftedRatingBand(center: number, offset: number, halfWidth: number): [number, number] {
    const targetCenter = center + offset;
    const width = Math.max(0, Math.round(halfWidth * 2));
    let lo = Math.round(targetCenter - halfWidth);
    let hi = Math.round(targetCenter + halfWidth);
    if (lo < RATING_RANGE[0]) {
        lo = RATING_RANGE[0];
        hi = Math.min(RATING_RANGE[1], lo + width);
    }
    if (hi > RATING_RANGE[1]) {
        hi = RATING_RANGE[1];
        lo = Math.max(RATING_RANGE[0], hi - width);
    }
    return lo <= hi ? [lo, hi] : [hi, lo];
}

/** Resolve the Elo band for a `core_mix` slot around `ratingCenter` (or `1400` when unrated). */
export function resolveCoreMixSlotBand(slot: CoreMixSlot, ratingCenter: number | null): [number, number] {
    const center =
        ratingCenter != null && Number.isFinite(ratingCenter) ? ratingCenter : DEFAULT_PRACTICE_CENTER_ELO;
    const cfg = CORE_MIX_SLOT_CONFIG[slot];
    return clampShiftedRatingBand(center, cfg.offset, cfg.halfWidth);
}

/** Resolve the level-relative Elo band for `warm_up` or `stretch`. */
export function resolvePresetRatingBand(
    preset: "warm_up" | "stretch",
    ratingCenter: number | null,
): [number, number] {
    const cfg = preset === "warm_up" ? WARM_UP_BAND_CONFIG : STRETCH_BAND_CONFIG;
    if (ratingCenter != null && Number.isFinite(ratingCenter)) {
        return clampShiftedRatingBand(ratingCenter, cfg.offset, cfg.halfWidth);
    }
    return [cfg.unratedFallback[0], cfg.unratedFallback[1]];
}

function pickPreferences(preferences?: Partial<PracticeSettings>): Partial<PracticeSettings> {
    if (!preferences) return {};
    const picked: Partial<PracticeSettings> = {};
    if (preferences.focusMode !== undefined) picked.focusMode = preferences.focusMode;
    if (preferences.triesPerProblem !== undefined) {
        picked.triesPerProblem = preferences.triesPerProblem;
    }
    if (preferences.perProblemSeconds !== undefined) {
        picked.perProblemSeconds = preferences.perProblemSeconds;
    }
    if (preferences.targetPaceMode !== undefined) {
        picked.targetPaceMode = preferences.targetPaceMode;
    }
    if (preferences.targetPaceSeconds !== undefined) {
        picked.targetPaceSeconds = preferences.targetPaceSeconds;
    }
    return picked;
}

function buildCoreMixSettings(preferences?: Partial<PracticeSettings>): PracticeSettings {
    return {
        ...defaultPracticeSettings(),
        targetPaceMode: "off",
        ...pickPreferences(preferences),
        adaptive: true,
        adaptiveRange: ADAPTIVE_RANGE_DEFAULT,
        difficulty: [...RATING_RANGE],
        computational: true,
        timesSeen: [0, 0],
        solutionAvailability: "with",
        answerAvailability: "with",
        seriesIds: [],
        seriesScopes: {},
    };
}

function buildWarmUpSettings(preferences?: Partial<PracticeSettings>): PracticeSettings {
    return {
        ...defaultPracticeSettings(),
        targetPaceMode: "off",
        ...pickPreferences(preferences),
        adaptive: true,
        adaptiveRange: WARM_UP_BAND_CONFIG.halfWidth,
        difficulty: [WARM_UP_BAND_CONFIG.unratedFallback[0], WARM_UP_BAND_CONFIG.unratedFallback[1]],
        computational: true,
        timesSeen: [0, 0],
        solutionAvailability: "with",
        answerAvailability: "with",
        seriesIds: [],
        seriesScopes: {},
    };
}

function buildStretchSettings(preferences?: Partial<PracticeSettings>): PracticeSettings {
    return {
        ...defaultPracticeSettings(),
        targetPaceMode: "off",
        ...pickPreferences(preferences),
        adaptive: true,
        adaptiveRange: STRETCH_BAND_CONFIG.halfWidth,
        difficulty: [STRETCH_BAND_CONFIG.unratedFallback[0], STRETCH_BAND_CONFIG.unratedFallback[1]],
        computational: true,
        timesSeen: [0, 0],
        solutionAvailability: "with",
        answerAvailability: "with",
        seriesIds: [],
        seriesScopes: {},
    };
}

function buildAimeScopedSettings(
    series: readonly SeriesOption[],
    problemNumbers: [number, number],
    preferences?: Partial<PracticeSettings>,
    year = new Date().getFullYear(),
): PracticeSettings | null {
    const aime = findAimeSeries(series);
    if (!aime) return null;
    const maxYear = Math.max(AIME_FIRST_YEAR, year - RESERVE_MOCK_YEARS);
    return {
        ...defaultPracticeSettings(),
        targetPaceMode: "off",
        ...pickPreferences(preferences),
        adaptive: false,
        timesSeen: [0, 0],
        solutionAvailability: "with",
        answerAvailability: "with",
        seriesIds: [aime.value],
        seriesScopes: {
            [aime.value]: {
                divisions: [],
                formats: [],
                problemNumbers: [problemNumbers[0], problemNumbers[1]],
                yearRange: [AIME_FIRST_YEAR, maxYear],
            },
        },
    };
}

function buildExploreSettings(
    series: readonly SeriesOption[],
    preferences?: Partial<PracticeSettings>,
): PracticeSettings | null {
    const ids = exploreSeriesIds(series);
    if (ids.length === 0) return null;
    return {
        ...defaultPracticeSettings(),
        targetPaceMode: "off",
        ...pickPreferences(preferences),
        adaptive: true,
        adaptiveRange: EXPLORE_ADAPTIVE_RANGE,
        computational: true,
        timesSeen: [0, 0],
        solutionAvailability: "with",
        answerAvailability: "with",
        seriesIds: ids,
        seriesScopes: {},
    };
}

/**
 * Choose a weighted `core_mix` slot while starting gently on draw 0 and avoiding
 * back-to-back stretch problems when alternatives exist.
 */
export function chooseCoreMixSlot(input: {
    drawIndex: number;
    recentSlots: readonly CoreMixSlot[];
    availableSlots: readonly CoreMixSlot[];
    random?: () => number;
}): CoreMixSlot | null {
    let candidates = [...new Set(input.availableSlots)];
    if (candidates.length === 0) return null;

    if (
        input.drawIndex === 0 &&
        input.recentSlots.length === 0 &&
        (candidates.includes("core") || candidates.includes("fluency"))
    ) {
        candidates = candidates.filter((slot) => slot !== "stretch");
    }

    const lastSlot = input.recentSlots[input.recentSlots.length - 1];
    if (lastSlot === "stretch" && candidates.length > 1) {
        const withoutRepeat = candidates.filter((slot) => slot !== "stretch");
        if (withoutRepeat.length > 0) candidates = withoutRepeat;
    }

    const totalWeight = candidates.reduce((sum, slot) => sum + CORE_MIX_SLOT_CONFIG[slot].weight, 0);
    if (totalWeight <= 0) return candidates[0] ?? null;

    const roll = (input.random ?? Math.random)() * totalWeight;
    let cumulative = 0;
    for (const slot of candidates) {
        cumulative += CORE_MIX_SLOT_CONFIG[slot].weight;
        if (roll < cumulative) return slot;
    }
    return candidates[candidates.length - 1] ?? null;
}

export function coreMixFallbackOrder(primary: CoreMixSlot): CoreMixSlot[] {
    return [primary, ...CORE_MIX_FALLBACK_ORDER.filter((slot) => slot !== primary)];
}

/**
 * Choose a weighted official AIME 10+ slot while starting gently on the very
 * first draw and avoiding back-to-back stretch problems when alternatives exist.
 */
export function chooseAime10PlusSlot(input: {
    drawIndex: number;
    recentSlots: readonly Aime10PlusSlot[];
    availableSlots: readonly Aime10PlusSlot[];
    random?: () => number;
}): Aime10PlusSlot | null {
    let candidates = [...new Set(input.availableSlots)];
    if (candidates.length === 0) return null;

    if (
        input.drawIndex === 0 &&
        input.recentSlots.length === 0 &&
        (candidates.includes("core") || candidates.includes("warm_up"))
    ) {
        candidates = candidates.filter((slot) => slot !== "stretch");
    }

    const lastSlot = input.recentSlots[input.recentSlots.length - 1];
    if (lastSlot === "stretch" && candidates.length > 1) {
        const withoutRepeat = candidates.filter((slot) => slot !== "stretch");
        if (withoutRepeat.length > 0) candidates = withoutRepeat;
    }

    const totalWeight = candidates.reduce((sum, slot) => sum + AIME_10_PLUS_WEIGHTS[slot], 0);
    if (totalWeight <= 0) return candidates[0] ?? null;

    const roll = (input.random ?? Math.random)() * totalWeight;
    let cumulative = 0;
    for (const slot of candidates) {
        cumulative += AIME_10_PLUS_WEIGHTS[slot];
        if (roll < cumulative) return slot;
    }
    return candidates[candidates.length - 1] ?? null;
}

export function buildAime10PlusSlotSettings(
    slot: Aime10PlusSlot,
    series: readonly SeriesOption[],
    preferences?: Partial<PracticeSettings>,
    year = new Date().getFullYear(),
): PracticeSettings | null {
    return buildAimeScopedSettings(series, AIME_SLOT_NUMBER_BANDS[slot], preferences, year);
}

export function aime10PlusFallbackOrder(primary: Aime10PlusSlot): Aime10PlusSlot[] {
    return [primary, ...AIME_10_PLUS_FALLBACK_ORDER.filter((slot) => slot !== primary)];
}

export function buildPresetSettings(
    preset: BuiltInPresetId,
    series: readonly SeriesOption[],
    options?: {
        preferences?: Partial<PracticeSettings>;
        year?: number;
    },
): PracticeSettings | null {
    const preferences = options?.preferences;
    const year = options?.year ?? new Date().getFullYear();

    switch (preset) {
        case "core_mix":
            return buildCoreMixSettings(preferences);
        case "warm_up":
            return buildWarmUpSettings(preferences);
        case "stretch":
            return buildStretchSettings(preferences);
        case "other_contests":
            return buildExploreSettings(series, preferences);
        case "aime_10_plus":
            return buildAimeScopedSettings(series, [1, 13], preferences, year);
    }
}

export function getPresetInfo(id: BuiltInPresetId): PracticePresetInfo {
    return PRACTICE_PRESETS.find((preset) => preset.id === id) ?? LEGACY_PRESET_INFO[id]!;
}

export function buildReviewSettings(
    reviewProblemIds: readonly number[],
    preferences?: Partial<PracticeSettings>,
): PracticeSettings {
    return {
        ...defaultPracticeSettings(),
        ...pickPreferences(preferences),
        problemIds: [...reviewProblemIds],
        adaptive: false,
        timesSeen: null,
        solutionAvailability: "any",
        answerAvailability: "with",
    };
}

function normalizeRange(range: Range | null | undefined): [number, number] | null {
    if (!range) return null;
    const lo = Math.min(range[0], range[1]);
    const hi = Math.max(range[0], range[1]);
    return [lo, hi];
}

/**
 * Deterministic key over problem-eligibility and draw-ordering fields only,
 * ignoring personal UI/timing preferences and test-format wrapper fields.
 */
export function selectionKey(raw: Partial<PracticeSettings> | null | undefined): string {
    const s = normalizePracticeHistory({
        ...defaultPracticeSettings(),
        ...(raw ?? {}),
    });
    const adaptive = s.adaptive ?? true;
    const seriesIds = [...new Set(s.seriesIds ?? [])].sort();
    const rawScopes = s.seriesScopes ?? {};
    const seriesScopes: Record<
        string,
        {
            divisions: string[];
            formats: string[];
            problemNumbers: [number, number] | null;
            yearRange: [number, number] | null;
        }
    > = {};

    for (const id of seriesIds) {
        const scope = rawScopes[id];
        if (!scope) continue;
        const divisions = [...new Set(scope.divisions ?? [])].sort();
        const formats = [...new Set(scope.formats ?? [])].sort();
        const problemNumbers = normalizeRange(scope.problemNumbers);
        const yearRange = normalizeRange(scope.yearRange);
        if (divisions.length || formats.length || problemNumbers || yearRange) {
            seriesScopes[id] = { divisions, formats, problemNumbers, yearRange };
        }
    }

    const diff = normalizeRange(s.difficulty) ?? [RATING_RANGE[0], RATING_RANGE[1]];
    const hasCustomDiff = diff[0] > RATING_RANGE[0] || diff[1] < RATING_RANGE[1];
    const tags = normalizeTagList(s.tags, { sort: true });
    const tagMatch = tags.length > 0 ? (s.tagMatch ?? "any") : "any";

    return JSON.stringify({
        problemIds: s.problemIds != null ? [...s.problemIds] : null,
        adaptive,
        adaptiveRange: adaptive ? (s.adaptiveRange ?? ADAPTIVE_RANGE_DEFAULT) : null,
        difficulty: adaptive ? (hasCustomDiff ? diff : null) : diff,
        seriesIds,
        seriesScopes,
        topic: [...new Set(s.topic ?? [])].sort(),
        tags,
        tagMatch,
        verifiedOnly: Boolean(s.verifiedOnly),
        computational: s.computational ?? null,
        answerAvailability: s.answerAvailability ?? "with",
        solutionAvailability: s.solutionAvailability ?? "any",
        timesSeen: normalizeRange(s.timesSeen),
        timesReviewed: normalizeRange(s.timesReviewed),
        timesCorrect: normalizeRange(s.timesCorrect),
        timesSkipped: normalizeRange(s.timesSkipped),
        lastSubmissionDays: s.lastSubmissionDays ?? null,
        lastSubmissionWindow: s.lastSubmissionDays != null ? (s.lastSubmissionWindow ?? "outside") : "outside",
        lastOutcome: s.lastOutcome ?? "any",
        historyEngagement: s.historyEngagement ?? null,
        historyOrder: s.historyOrder ?? "random",
        mastery: [...new Set(s.mastery ?? [])].sort(),
    });
}

const IDENTIFIABLE_PRESETS: readonly BuiltInPresetId[] = [
    "core_mix",
    "warm_up",
    "stretch",
    "other_contests",
    "aime_10_plus",
];

export function identifyPreset(
    settings: PracticeSettings,
    series: readonly SeriesOption[],
    year = new Date().getFullYear(),
): BuiltInPresetId | null {
    const key = selectionKey(settings);

    for (const preset of IDENTIFIABLE_PRESETS) {
        const candidate = buildPresetSettings(preset, series, { year });
        if (candidate && selectionKey(candidate) === key) {
            return preset;
        }
    }

    return null;
}

export function isBuiltInPresetId(id: string | null | undefined): id is BuiltInPresetId {
    return (
        id === "core_mix" ||
        id === "aime_10_plus" ||
        id === "warm_up" ||
        id === "stretch" ||
        id === "other_contests"
    );
}

export function isDefaultUnconfiguredSettings(settings: Partial<PracticeSettings> | null | undefined): boolean {
    return selectionKey(settings) === selectionKey(defaultPracticeSettings());
}

/**
 * Upgrade unconfigured default settings to the level-relative `core_mix` ("For You")
 * preset, disabling auto pace checkpoints by default for casual practice.
 * Configured settings are returned unchanged.
 */
export function initialPracticeSettings(
    stored: Partial<PracticeSettings> | null | undefined,
    series: readonly SeriesOption[],
    year = new Date().getFullYear(),
): PracticeSettings {
    const hydrated: PracticeSettings = {
        ...defaultPracticeSettings(),
        ...(stored ?? {}),
    };
    if (!isDefaultUnconfiguredSettings(hydrated)) {
        return (stored?.difficulty ? stored : hydrated) as PracticeSettings;
    }

    const preferences: Partial<PracticeSettings> = {
        ...hydrated,
        targetPaceMode: (hydrated.targetPaceMode ?? "auto") === "auto" ? "off" : hydrated.targetPaceMode,
    };

    return buildPresetSettings("core_mix", series, { preferences, year })!;
}
