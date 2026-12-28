import { boolToTri, triToBool } from "#lib/library.js";
import type { Pacing } from "#lib/test-timing.js";
import type { TargetPaceMode } from "#lib/pacing.js";
import type { DimensionOption } from "#lib/series-review.js";
import type { Engagement, Mastery } from "#lib/progress.js";
import { normalizeTagList, type TagMatchMode } from "#lib/tags.js";
import {
    MAX_HISTORY_COUNT,
    ADAPTIVE_RANGE_DEFAULT,
    RATING_RANGE,
    normalizePracticeHistory,
    type PracticeMode,
    type PracticeSettings,
    type Range,
    type SessionFormat,
} from "#lib/trainer.js";

export const COUNTER_RANGE: Range = [0, 25];
export const TRIES_RANGE: Range = [1, 5];

export type PracticeTriState = "on" | "off" | "neutral";
export type CounterKey = "seen" | "reviewed" | "correct" | "skipped";
export type CounterRanges = Record<CounterKey, Range>;
export type CounterEnabled = Record<CounterKey, boolean>;
/**
 * Per-series narrowing, keyed by series id (string). `problemNumbers` is a
 * 1-based inclusive range (`problems.n + 1`); omit it when the slider is the
 * full number line (no narrowing), matching the difficulty slider. `yearRange`
 * is an inclusive `[min, max]` on `tests.year`; omit it when the slider is
 * that series' full span.
 */
export type SeriesScope = {
    divisions: string[];
    formats: string[];
    problemNumbers?: [number, number];
    yearRange?: [number, number];
};
export type SeriesScopes = Record<string, SeriesScope>;

export { clampProblemNumbers, clampYearRange, problemNumberRange, yearRange } from "#lib/series-review.js";

/**
 * A settings-panel row for one selected series: its own division/format
 * vocabulary (empty when unclassified) plus a problem-number slider once the
 * number line is known. Option lists come from that series' tests.
 */
export type SeriesScopeConfig = {
    id: string;
    name: string;
    divisionOptions: DimensionOption[];
    formatOptions: DimensionOption[];
};

/**
 * Loaded per-series metadata lags the selection (async fetch), but the
 * settings form drops `seriesScopes[id]` as soon as that series is
 * deselected. Binding into a stale row then throws. Keep the visible
 * rows in lockstep with `seriesIds` even when the cache hasn't caught up.
 */
export function configsForSelectedSeries(loaded: SeriesScopeConfig[], seriesIds: string[]): SeriesScopeConfig[] {
    if (seriesIds.length === 0) return [];
    const keep = new Set(seriesIds);
    return loaded.filter((c) => keep.has(c.id));
}

/**
 * The "what is this session about" slice of {@link PracticeSettingsForm} —
 * topic + series + per-series division/format/problem-number/year narrowing.
 * Shared by the session-creation dialog (`Track.svelte` in `SessionsView`) and
 * the mid-session settings panel (`Track.svelte` in `SettingsPanel`), so a
 * full `PracticeSettingsForm` structurally satisfies it with zero conversion.
 */
export type TrackValue = Pick<PracticeSettingsForm, "topic" | "seriesIds" | "seriesScopes">;

export function createTrackValue(): TrackValue {
    return { topic: [], seriesIds: [], seriesScopes: {} };
}

function cloneInclusiveRange(range: [number, number] | undefined): [number, number] | undefined {
    return range ? [range[0], range[1]] : undefined;
}

/** Deep-clone the per-series scope map so form and snapshot never share arrays. */
function cloneScopes(raw: SeriesScopes | undefined | null): SeriesScopes {
    const out: SeriesScopes = {};
    for (const [id, scope] of Object.entries(raw ?? {})) {
        const problemNumbers = cloneInclusiveRange(scope?.problemNumbers);
        const yearRange = cloneInclusiveRange(scope?.yearRange);
        out[id] = {
            divisions: [...(scope?.divisions ?? [])],
            formats: [...(scope?.formats ?? [])],
            ...(problemNumbers ? { problemNumbers } : {}),
            ...(yearRange ? { yearRange } : {}),
        };
    }
    return out;
}

export type PracticeSettingsForm = {
    mode: PracticeMode;
    format: SessionFormat;
    testId: number | null;
    bundleKey: string | null;
    allowUpstreamReveal: boolean;
    problemIds: number[] | null;
    timeLimitSeconds: number | null;
    pacing: Pacing | null;
    strictTiming: boolean;
    allowPause: boolean;
    revealPerSegment: boolean;
    focusMode: boolean;
    topic: string[];
    tags: string[];
    tagMatch: TagMatchMode;
    difficulty: Range;
    verifiedOnly: boolean;
    computational: PracticeTriState;
    answerAvailability: PracticeTriState;
    solutionAvailability: PracticeTriState;
    triesPerProblem: number;
    perProblemSeconds: number | null;
    targetPaceMode: TargetPaceMode;
    targetPaceSeconds: number | null;
    seriesIds: string[];
    seriesScopes: SeriesScopes;
    counterRanges: CounterRanges;
    counterEnabled: CounterEnabled;
    lastSubmissionDays: number | null;
    lastSubmissionWindow: "within" | "outside";
    historyEngagement: Engagement | null;
    historyOrder: "random" | "oldest";
    lastOutcome: "any" | "correct" | "incorrect";
    includeUnscheduled: boolean;
    mastery: (Mastery | "unassessed")[];
    listEngagement: Engagement;
    adaptive: boolean;
    adaptiveRange: number;
};

const COUNTER_FIELDS: Record<CounterKey, keyof PracticeSettings> = {
    seen: "timesSeen",
    reviewed: "timesReviewed",
    correct: "timesCorrect",
    skipped: "timesSkipped",
};

function availabilityToTri(value: "with" | "without" | "any" | undefined): PracticeTriState {
    return value === "with" ? "on" : value === "without" ? "off" : "neutral";
}

function solutionToTri(value: "with" | "without" | "any" | undefined): PracticeTriState {
    return value === "with" ? "on" : value === "without" ? "off" : "neutral";
}

/**
 * Difficulty is now a Glicko-rating band (see {@link RATING_RANGE}). Legacy
 * snapshots stored it in the old 0–100 domain; those sit entirely below the
 * rating floor, so reset them to full range (no constraint) rather than letting
 * the slider clamp both handles to the minimum. Otherwise just clamp into bounds.
 */
function normalizeDifficulty(range: Range): Range {
    if (range[1] < RATING_RANGE[0]) return [...RATING_RANGE];
    return [Math.max(range[0], RATING_RANGE[0]), Math.min(range[1], RATING_RANGE[1])];
}

export function createPracticeSettingsForm(raw: Partial<PracticeSettings> = {}): PracticeSettingsForm {
    const settings = normalizePracticeHistory(raw);
    const counterRanges = {} as CounterRanges;
    const counterEnabled = {} as CounterEnabled;

    // Migrate a legacy flat divisions/formats snapshot (the single-series-gate
    // era) into the per-series map: those tags implicitly belonged to the one
    // selected series, so re-key them onto it. Newer snapshots carry
    // `seriesScopes` directly and skip this.
    let seriesScopes = cloneScopes(settings.seriesScopes);
    const legacy = raw as { divisions?: string[]; formats?: string[] };
    if (
        Object.keys(seriesScopes).length === 0 &&
        ((legacy.divisions?.length ?? 0) > 0 || (legacy.formats?.length ?? 0) > 0) &&
        (settings.seriesIds?.length ?? 0) === 1
    ) {
        seriesScopes = {
            [settings.seriesIds![0]]: {
                divisions: [...(legacy.divisions ?? [])],
                formats: [...(legacy.formats ?? [])],
            },
        };
    }

    for (const key of Object.keys(COUNTER_FIELDS) as CounterKey[]) {
        const range = settings[COUNTER_FIELDS[key]] as Range | null;
        counterEnabled[key] = range != null;
        counterRanges[key] = range ? [range[0], range[1]] : [...COUNTER_RANGE];
    }

    return {
        mode: settings.mode,
        format: settings.format ?? "practice",
        testId: settings.testId ?? null,
        bundleKey: typeof settings.bundleKey === "string" && settings.bundleKey.trim() ? settings.bundleKey.trim() : null,
        allowUpstreamReveal: settings.allowUpstreamReveal ?? false,
        problemIds: settings.problemIds ? [...settings.problemIds] : null,
        timeLimitSeconds: settings.timeLimitSeconds ?? null,
        pacing: settings.pacing ?? null,
        strictTiming: settings.strictTiming ?? true,
        allowPause: settings.allowPause ?? false,
        revealPerSegment: settings.revealPerSegment ?? false,
        focusMode: settings.focusMode ?? false,
        topic: [...settings.topic],
        tags: normalizeTagList(settings.tags),
        tagMatch: settings.tagMatch ?? "any",
        difficulty: normalizeDifficulty(settings.difficulty),
        verifiedOnly: settings.verifiedOnly,
        computational: boolToTri(settings.computational),
        answerAvailability: availabilityToTri(settings.answerAvailability),
        solutionAvailability: solutionToTri(settings.solutionAvailability),
        triesPerProblem: settings.triesPerProblem ?? 2,
        perProblemSeconds: settings.perProblemSeconds ?? null,
        targetPaceMode: settings.targetPaceMode ?? "auto",
        targetPaceSeconds: settings.targetPaceSeconds ?? null,
        seriesIds: [...(settings.seriesIds ?? [])],
        seriesScopes,
        counterRanges,
        counterEnabled,
        lastSubmissionDays: settings.lastSubmissionDays,
        lastSubmissionWindow: settings.lastSubmissionWindow ?? "outside",
        historyEngagement: settings.historyEngagement ?? null,
        historyOrder: settings.historyOrder ?? "random",
        lastOutcome: settings.lastOutcome,
        includeUnscheduled: false,
        mastery: [...(settings.mastery ?? [])],
        listEngagement: settings.listEngagement ?? "working",
        adaptive: settings.adaptive ?? true,
        adaptiveRange: settings.adaptiveRange ?? ADAPTIVE_RANGE_DEFAULT,
    };
}

export function counterFilter(form: PracticeSettingsForm, key: CounterKey): Range | null {
    return form.counterEnabled[key] ? [...form.counterRanges[key]] : null;
}

export function practiceSettingsFromForm(form: PracticeSettingsForm): PracticeSettings {
    return {
        mode: "new",
        historyVersion: 1,
        format: form.format,
        testId: form.testId,
        ...(form.bundleKey ? { bundleKey: form.bundleKey } : {}),
        ...(form.allowUpstreamReveal ? { allowUpstreamReveal: true } : {}),
        problemIds: form.problemIds ? [...form.problemIds] : null,
        timeLimitSeconds: form.timeLimitSeconds,
        pacing: form.pacing,
        strictTiming: form.strictTiming,
        allowPause: form.allowPause,
        revealPerSegment: form.revealPerSegment,
        focusMode: form.focusMode,
        triesPerProblem: form.triesPerProblem,
        perProblemSeconds: form.perProblemSeconds,
        targetPaceMode: form.targetPaceMode,
        targetPaceSeconds: form.targetPaceSeconds,
        seriesIds: [...form.seriesIds],
        seriesScopes: cloneScopes(form.seriesScopes),
        topic: [...form.topic],
        tags: normalizeTagList(form.tags),
        tagMatch: form.tagMatch,
        difficulty: [form.difficulty[0], form.difficulty[1]],
        verifiedOnly: form.verifiedOnly,
        computational: triToBool(form.computational),
        answerAvailability:
            form.answerAvailability === "on" ? "with" : form.answerAvailability === "neutral" ? "any" : "without",
        solutionAvailability:
            form.solutionAvailability === "on" ? "with" : form.solutionAvailability === "off" ? "without" : "any",
        timesSeen: counterFilter(form, "seen"),
        timesReviewed: counterFilter(form, "reviewed"),
        timesCorrect: counterFilter(form, "correct"),
        timesSkipped: counterFilter(form, "skipped"),
        lastSubmissionDays: form.lastSubmissionDays,
        lastSubmissionWindow: form.lastSubmissionWindow,
        historyEngagement: form.historyEngagement,
        historyOrder: form.historyOrder,
        lastOutcome: form.lastOutcome,
        includeUnscheduled: false,
        mastery: [...form.mastery],
        listEngagement: form.listEngagement,
        adaptive: form.adaptive,
        adaptiveRange: form.adaptiveRange,
    };
}

export function resetPracticeSettingsForm(form: PracticeSettingsForm): void {
    const defaults = createPracticeSettingsForm({ focusMode: false });
    Object.assign(form, defaults);
}

export { RATING_RANGE };

/** The shortcut and custom range are two presentations of one counter filter. */
export function attemptPreset(form: PracticeSettingsForm): "any" | "never" | "attempted" | "custom" {
    if (!form.counterEnabled.reviewed) return "any";
    const [min, max] = form.counterRanges.reviewed;
    if (min === 0 && max === 0) return "never";
    if (min === 1 && max === MAX_HISTORY_COUNT) return "attempted";
    return "custom";
}

export function setAttemptPreset(form: PracticeSettingsForm, value: string): void {
    form.counterEnabled.reviewed = value !== "any";
    if (value === "never") form.counterRanges.reviewed = [0, 0];
    if (value === "attempted") form.counterRanges.reviewed = [1, MAX_HISTORY_COUNT];
    if (value === "custom") form.counterRanges.reviewed = [1, COUNTER_RANGE[1]];
}

export function historyFilterSummary(form: PracticeSettingsForm): string {
    const parts: string[] = [];
    const preset = attemptPreset(form);
    if (preset === "never") parts.push("Never attempted");
    if (preset === "attempted") parts.push("Attempted before");
    if (preset === "custom") parts.push(`${form.counterRanges.reviewed.join("–")} attempts`);
    if (form.mastery.length)
        parts.push(
            form.mastery
                .map(
                    (v) =>
                        ({
                            needs_work: "Needs work",
                            learning: "Learning",
                            confident: "Confident",
                            unassessed: "Unassessed",
                        })[v],
                )
                .join(" or "),
        );
    if (form.lastSubmissionDays != null)
        parts.push(
            form.lastSubmissionWindow === "outside"
                ? `No submission in the last ${form.lastSubmissionDays} days`
                : `Submitted in the last ${form.lastSubmissionDays} days`,
        );
    if (form.historyEngagement)
        parts.push(
            { working: "Working on", revisit: "Revisit", later: "Later", ignored: "Ignored" }[form.historyEngagement],
        );
    if (form.lastOutcome !== "any") parts.push(`Last graded result: ${form.lastOutcome}`);
    for (const key of ["seen", "correct", "skipped"] as const) {
        if (form.counterEnabled[key])
            parts.push(`${form.counterRanges[key].join("–")} ${key === "seen" ? "logged submissions" : key}`);
    }
    return parts.join(" · ") || "Any attempt history, mastery and submission date";
}

/** Commit a count draft on blur, leaving the previous filter intact on rejection. */
export function commitAttemptBound(form: PracticeSettingsForm, index: 0 | 1, draft: string): string | null {
    const text = draft.trim();
    if (text && !/^\d+$/.test(text)) return "Enter a non-negative whole number.";
    const value = text ? Number(text) : index === 0 ? 0 : MAX_HISTORY_COUNT;
    if (!Number.isSafeInteger(value) || value > MAX_HISTORY_COUNT) return "Number is too large.";
    const range = [...form.counterRanges.reviewed] as Range;
    range[index] = value;
    if (range[0] > range[1])
        return index === 0 ? "Minimum cannot exceed maximum." : "Maximum cannot be less than minimum.";
    form.counterRanges.reviewed = range;
    return null;
}
