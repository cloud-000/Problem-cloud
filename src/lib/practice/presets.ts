import {
    ADAPTIVE_RANGE_DEFAULT,
    RATING_RANGE,
    defaultPracticeSettings,
    normalizePracticeHistory,
    type PracticeSettings,
    type Range,
} from "#lib/trainer.js";

export const RESERVE_MOCK_YEARS = 4;
const AIME_FIRST_YEAR = 1983;

export type BuiltInPresetId =
    | "aime_10_plus"
    | "warm_up"
    | "stretch"
    | "other_contests";

export type SeriesOption = { value: string; label: string };

export type PracticePresetInfo = {
    id: BuiltInPresetId;
    label: string;
    description: string;
};

export const PRACTICE_PRESETS: readonly PracticePresetInfo[] = [
    {
        id: "aime_10_plus",
        label: "AIME 10+",
        description: "A mix centered on the middle of the exam",
    },
    {
        id: "warm_up",
        label: "Warm up",
        description: "Shorter problems to build fluency",
    },
    {
        id: "stretch",
        label: "Stretch",
        description: "More demanding problems",
    },
    {
        id: "other_contests",
        label: "Explore",
        description: "Something outside the AIME mix",
    },
];

export type Aime10PlusSlot = "warm_up" | "core" | "stretch";

const AIME_10_PLUS_WEIGHTS: Record<Aime10PlusSlot, number> = {
    warm_up: 0.25,
    core: 0.55,
    stretch: 0.2,
};

const AIME_10_PLUS_FALLBACK_ORDER: readonly Aime10PlusSlot[] = [
    "core",
    "warm_up",
    "stretch",
];

const AIME_SLOT_NUMBER_BANDS: Record<Aime10PlusSlot, [number, number]> = {
    warm_up: [1, 5],
    core: [6, 10],
    stretch: [11, 13],
};

function isAimeSeries(series: SeriesOption): boolean {
    return series.label.trim().toUpperCase() === "AIME";
}

function findAimeSeries(series: readonly SeriesOption[]): SeriesOption | null {
    return series.find(isAimeSeries) ?? null;
}

function nonAimeSeriesIds(series: readonly SeriesOption[]): string[] {
    return series.filter((s) => !isAimeSeries(s)).map((s) => s.value);
}

function pickPreferences(
    preferences?: Partial<PracticeSettings>,
): Partial<PracticeSettings> {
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
    const ids = nonAimeSeriesIds(series);
    if (ids.length === 0) return null;
    return {
        ...defaultPracticeSettings(),
        targetPaceMode: "off",
        ...pickPreferences(preferences),
        adaptive: false,
        timesSeen: [0, 0],
        solutionAvailability: "with",
        answerAvailability: "with",
        seriesIds: ids,
        seriesScopes: {},
    };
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

    const totalWeight = candidates.reduce(
        (sum, slot) => sum + AIME_10_PLUS_WEIGHTS[slot],
        0,
    );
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
    return buildAimeScopedSettings(
        series,
        AIME_SLOT_NUMBER_BANDS[slot],
        preferences,
        year,
    );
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
        case "aime_10_plus":
            return buildAimeScopedSettings(series, [1, 13], preferences, year);
        case "warm_up":
            return buildAimeScopedSettings(series, [1, 5], preferences, year);
        case "stretch":
            return buildAimeScopedSettings(series, [11, 13], preferences, year);
        case "other_contests":
            return buildExploreSettings(series, preferences);
    }
}

export function getPresetInfo(id: BuiltInPresetId): PracticePresetInfo {
    return PRACTICE_PRESETS.find((preset) => preset.id === id)!;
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

    return JSON.stringify({
        problemIds: s.problemIds != null ? [...s.problemIds] : null,
        adaptive,
        adaptiveRange: adaptive ? (s.adaptiveRange ?? ADAPTIVE_RANGE_DEFAULT) : null,
        difficulty: adaptive ? null : diff,
        seriesIds,
        seriesScopes,
        topic: [...new Set(s.topic ?? [])].sort(),
        verifiedOnly: Boolean(s.verifiedOnly),
        computational: s.computational ?? null,
        answerAvailability: s.answerAvailability ?? "with",
        solutionAvailability: s.solutionAvailability ?? "any",
        timesSeen: normalizeRange(s.timesSeen),
        timesReviewed: normalizeRange(s.timesReviewed),
        timesCorrect: normalizeRange(s.timesCorrect),
        timesSkipped: normalizeRange(s.timesSkipped),
        lastSubmissionDays: s.lastSubmissionDays ?? null,
        lastSubmissionWindow:
            s.lastSubmissionDays != null ? (s.lastSubmissionWindow ?? "outside") : "outside",
        lastOutcome: s.lastOutcome ?? "any",
        historyEngagement: s.historyEngagement ?? null,
        historyOrder: s.historyOrder ?? "random",
        mastery: [...new Set(s.mastery ?? [])].sort(),
    });
}

export function identifyPreset(
    settings: PracticeSettings,
    series: readonly SeriesOption[],
    year = new Date().getFullYear(),
): BuiltInPresetId | null {
    const key = selectionKey(settings);

    for (const preset of [
        "aime_10_plus",
        "warm_up",
        "stretch",
        "other_contests",
    ] as const) {
        const candidate = buildPresetSettings(preset, series, { year });
        if (candidate && selectionKey(candidate) === key) {
            return preset;
        }
    }

    return null;
}

export function isBuiltInPresetId(id: string | null | undefined): id is BuiltInPresetId {
    return (
        id === "aime_10_plus" ||
        id === "warm_up" ||
        id === "stretch" ||
        id === "other_contests"
    );
}

export function isDefaultUnconfiguredSettings(
    settings: Partial<PracticeSettings> | null | undefined,
): boolean {
    return selectionKey(settings) === selectionKey(defaultPracticeSettings());
}

/**
 * Upgrade unconfigured default settings to AIME 10+ (or Explore / unseen-with-solutions
 * fallback when AIME is unavailable), disabling auto pace checkpoints by default for
 * casual practice. Configured settings are returned unchanged.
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
        targetPaceMode:
            (hydrated.targetPaceMode ?? "auto") === "auto"
                ? "off"
                : hydrated.targetPaceMode,
    };

    return (
        buildPresetSettings("aime_10_plus", series, { preferences, year }) ??
        buildPresetSettings("other_contests", series, { preferences, year }) ?? {
            ...defaultPracticeSettings(),
            ...pickPreferences(preferences),
            adaptive: false,
            timesSeen: [0, 0],
            solutionAvailability: "with",
            answerAvailability: "with",
        }
    );
}
