/**
 * Contest-band target pacing and slow-solve thresholds.
 *
 * Single source of truth shared by:
 * - Milestone 1: soft pace indicator + non-blocking checkpoints in Practice,
 *   custom Timed Set time estimation, and TestResults slow-solve badges;
 * - Milestone 2: slow-solve auto-requeue and recorded `target_ms`;
 * - Milestone 3: Progress Contest Band x Pace breakdowns and score projections.
 */

import { difficultyToElo } from "#lib/difficulty-scale.js";

export type TargetPaceMode = "auto" | "custom" | "off";

export type PaceState = "on_pace" | "approaching" | "over" | "slow";

export type ContestBand = {
    /** Stable key for analytics bucketing (e.g. "1-3", "4-5"). */
    readonly key: string;
    /** Human label (e.g. "#1–3"). */
    readonly label: string;
    /** 1-based inclusive problem-number range. */
    readonly minNumber: number;
    readonly maxNumber: number;
    /** Default target solve time in seconds. */
    readonly targetSeconds: number;
};

export type ResolvedTargetPace = {
    readonly seconds: number;
    readonly origin: "override" | "band" | "rating" | "fallback";
    /** Short descriptor for UI tooltips/banners (e.g. "AIME #4–5"). */
    readonly label: string;
};

export type PaceProblemInput = {
    /** 0-based problem index within its test (`problems.n`). */
    n: number;
    tests?: {
        format?: string | null;
        series?: { name?: string | null } | null;
    } | null;
    rating?: { rating?: number | null } | null;
};

export const APPROACHING_PACE_RATIO = 0.8;
export const OVER_PACE_RATIO = 1.0;
export const SLOW_SOLVE_RATIO = 1.5;

/** Hard cap for single-problem recorded elapsed time (2 hours) to guard against unattended/sleep timers. */
export const MAX_RECORDED_ELAPSED_MS = 2 * 60 * 60 * 1000;

export function clampElapsedMs(elapsedMs: number): number {
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
    return Math.min(MAX_RECORDED_ELAPSED_MS, Math.round(elapsedMs));
}

export const CUSTOM_PACE_MIN_SECONDS = 60;
export const CUSTOM_PACE_MAX_SECONDS = 2700; // 45 min
export const CUSTOM_PACE_DEFAULT_SECONDS = 600; // 10 min

export const AIME_BANDS: readonly ContestBand[] = [
    { key: "1-3", label: "#1–3", minNumber: 1, maxNumber: 3, targetSeconds: 420 },
    { key: "4-5", label: "#4–5", minNumber: 4, maxNumber: 5, targetSeconds: 600 },
    { key: "6-8", label: "#6–8", minNumber: 6, maxNumber: 8, targetSeconds: 960 },
    { key: "9-10", label: "#9–10", minNumber: 9, maxNumber: 10, targetSeconds: 1320 },
    { key: "11-15", label: "#11–15", minNumber: 11, maxNumber: 15, targetSeconds: 1800 },
];

export const AMC_10_12_BANDS: readonly ContestBand[] = [
    { key: "1-10", label: "#1–10", minNumber: 1, maxNumber: 10, targetSeconds: 120 },
    { key: "11-15", label: "#11–15", minNumber: 11, maxNumber: 15, targetSeconds: 180 },
    { key: "16-20", label: "#16–20", minNumber: 16, maxNumber: 20, targetSeconds: 270 },
    { key: "21-25", label: "#21–25", minNumber: 21, maxNumber: 25, targetSeconds: 360 },
];

export const AMC_8_BANDS: readonly ContestBand[] = [
    { key: "1-10", label: "#1–10", minNumber: 1, maxNumber: 10, targetSeconds: 60 },
    { key: "11-20", label: "#11–20", minNumber: 11, maxNumber: 20, targetSeconds: 120 },
    { key: "21-25", label: "#21–25", minNumber: 21, maxNumber: 25, targetSeconds: 180 },
];

export const MATHCOUNTS_SPRINT_BANDS: readonly ContestBand[] = [
    { key: "1-15", label: "#1–15", minNumber: 1, maxNumber: 15, targetSeconds: 60 },
    { key: "16-25", label: "#16–25", minNumber: 16, maxNumber: 25, targetSeconds: 90 },
    { key: "26-30", label: "#26–30", minNumber: 26, maxNumber: 30, targetSeconds: 150 },
];

const FALLBACK_TARGET_SECONDS = 600;

export function contestBandsForSeries(
    seriesName: string | null | undefined,
    format?: string | null,
): readonly ContestBand[] | null {
    if (!seriesName) return null;
    const name = seriesName.trim();
    if (/\baime\b/i.test(name)) return AIME_BANDS;
    if (/\bamc\s*(10|12)\b/i.test(name)) return AMC_10_12_BANDS;
    if (/\bamc\s*8\b/i.test(name)) return AMC_8_BANDS;
    if (/\bmathcounts\b/i.test(name)) {
        const fmt = format?.trim() ?? "";
        if (/countdown/i.test(fmt)) {
            return [{ key: "all", label: "Countdown", minNumber: 1, maxNumber: 100, targetSeconds: 45 }];
        }
        if (/target/i.test(fmt)) {
            return [{ key: "all", label: "Target", minNumber: 1, maxNumber: 100, targetSeconds: 180 }];
        }
        return MATHCOUNTS_SPRINT_BANDS;
    }
    return null;
}

/** Elo thresholds aligned with the calibrated `elo = 500 + 200 * d` difficulty ladder. */
const RATING_PACE_THRESHOLDS = {
    earlyAmc: difficultyToElo(3.0), // 1100
    lateAmc: difficultyToElo(4.0), // 1300
    earlyAime: difficultyToElo(5.25), // 1550
    midAime: difficultyToElo(6.5), // 1800
} as const;

function ratingFallbackSeconds(rating: number): number {
    if (rating < RATING_PACE_THRESHOLDS.earlyAmc) return 150;
    if (rating < RATING_PACE_THRESHOLDS.lateAmc) return 300;
    if (rating < RATING_PACE_THRESHOLDS.earlyAime) return 540;
    if (rating < RATING_PACE_THRESHOLDS.midAime) return 960;
    return 1500;
}

/**
 * Resolve the target solve time for one problem.
 * An explicit positive override always wins; otherwise contest-band defaults,
 * then rating-based fallback, then a 10m default.
 */
export function resolveTargetPace(problem: PaceProblemInput, overrideSeconds?: number | null): ResolvedTargetPace {
    if (overrideSeconds != null && Number.isFinite(overrideSeconds) && overrideSeconds > 0) {
        const seconds = Math.round(overrideSeconds);
        return {
            seconds,
            origin: "override",
            label: `Custom (${formatPaceDuration(seconds)})`,
        };
    }

    const seriesName = problem.tests?.series?.name?.trim() ?? "";
    const bands = contestBandsForSeries(seriesName, problem.tests?.format);
    const problemNumber = problem.n + 1;
    if (bands) {
        const match =
            bands.find((b) => problemNumber >= b.minNumber && problemNumber <= b.maxNumber) ?? bands[bands.length - 1];
        if (match) {
            return {
                seconds: match.targetSeconds,
                origin: "band",
                label: seriesName ? `${seriesName} ${match.label}` : match.label,
            };
        }
    }

    const rating = problem.rating?.rating;
    if (rating != null && Number.isFinite(rating)) {
        return {
            seconds: ratingFallbackSeconds(rating),
            origin: "rating",
            label: `Rating ~${Math.round(rating)}`,
        };
    }

    return {
        seconds: FALLBACK_TARGET_SECONDS,
        origin: "fallback",
        label: "Default pace",
    };
}

/**
 * Resolve the effective target pace for a session's configured mode.
 * Returns `null` only when soft pacing is explicitly turned off.
 */
export function resolveSessionTargetPace(
    problem: PaceProblemInput,
    mode: TargetPaceMode | undefined,
    customSeconds?: number | null,
): ResolvedTargetPace | null {
    if (mode === "off") return null;
    if (mode === "custom") {
        return resolveTargetPace(problem, customSeconds ?? CUSTOM_PACE_DEFAULT_SECONDS);
    }
    return resolveTargetPace(problem, null);
}

/** Classify an attempt's elapsed duration against a target time in seconds. */
export function paceStatus(elapsedMs: number, targetSeconds: number): PaceState {
    if (!Number.isFinite(targetSeconds) || targetSeconds <= 0) return "on_pace";
    const ratio = Math.max(0, elapsedMs) / (targetSeconds * 1000);
    if (ratio >= SLOW_SOLVE_RATIO) return "slow";
    if (ratio >= OVER_PACE_RATIO) return "over";
    if (ratio >= APPROACHING_PACE_RATIO) return "approaching";
    return "on_pace";
}

export function isOnTarget(elapsedMs: number, targetSeconds: number): boolean {
    if (!Number.isFinite(targetSeconds) || targetSeconds <= 0) return true;
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return true;
    return elapsedMs <= targetSeconds * 1000 * OVER_PACE_RATIO;
}

export function isSlowSolve(elapsedMs: number, targetSeconds: number): boolean {
    return paceStatus(elapsedMs, targetSeconds) === "slow";
}

/** Format seconds into a compact human label (e.g. "45s", "4m 30s", "10m", "1h 15m", "9h 04m"). */
export function formatPaceDuration(seconds: number): string {
    const total = Math.max(0, Math.round(seconds));
    if (total < 60) return `${total}s`;
    const hours = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours > 0) {
        return mins > 0 ? `${hours}h ${String(mins).padStart(2, "0")}m` : `${hours}h`;
    }
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

/**
 * Estimate a sensible pooled time limit (in minutes, rounded to nearest 5m)
 * for a custom Timed Set based on its contest band and problem count.
 */
export function estimateSetMinutes(input: {
    seriesName?: string | null;
    problemNumbers?: [number, number];
    count: number;
    overridePerProblemSeconds?: number | null;
}): number {
    const count = Math.max(1, Math.round(input.count));
    if (
        input.overridePerProblemSeconds != null &&
        Number.isFinite(input.overridePerProblemSeconds) &&
        input.overridePerProblemSeconds > 0
    ) {
        return clampSetMinutes(Math.round((count * input.overridePerProblemSeconds) / 60));
    }

    const bands = contestBandsForSeries(input.seriesName);
    if (bands && bands.length > 0) {
        const range = input.problemNumbers;
        let perProblemSeconds: number;
        if (range) {
            let sum = 0;
            let n = 0;
            for (let num = range[0]; num <= range[1]; num++) {
                const band = bands.find((b) => num >= b.minNumber && num <= b.maxNumber) ?? bands[bands.length - 1];
                sum += band.targetSeconds;
                n++;
            }
            perProblemSeconds = n > 0 ? sum / n : FALLBACK_TARGET_SECONDS;
        } else {
            // Average across the series' bands.
            perProblemSeconds = bands.reduce((acc, b) => acc + b.targetSeconds, 0) / bands.length;
        }
        const rawMinutes = (count * perProblemSeconds) / 60;
        return clampSetMinutes(Math.round(rawMinutes / 5) * 5);
    }

    return clampSetMinutes(count * 10);
}

function clampSetMinutes(minutes: number): number {
    return Math.min(240, Math.max(5, minutes));
}

export type TimedSetPreset = {
    readonly id: string;
    readonly label: string;
    readonly subtitle: string;
    readonly seriesMatcher: RegExp;
    readonly problemNumbers: [number, number];
    readonly count: number;
    readonly totalMinutes: number;
};

/** One-click presets surfaced in the Timed Set builder when matching series exist. */
export const TIMED_SET_PRESETS: readonly TimedSetPreset[] = [
    {
        id: "aime-1-5-speed",
        label: "AIME #1–5 Speed",
        subtitle: "5 problems · 45m",
        seriesMatcher: /\baime\b/i,
        problemNumbers: [1, 5],
        count: 5,
        totalMinutes: 45,
    },
    {
        id: "aime-6-10-push",
        label: "AIME #6–10 Push",
        subtitle: "4 problems · 75m",
        seriesMatcher: /\baime\b/i,
        problemNumbers: [6, 10],
        count: 4,
        totalMinutes: 75,
    },
    {
        id: "aime-11-13-stretch",
        label: "AIME #11–13 Stretch",
        subtitle: "3 problems · 80m",
        seriesMatcher: /\baime\b/i,
        problemNumbers: [11, 13],
        count: 3,
        totalMinutes: 80,
    },
    {
        id: "amc10-18-25-drill",
        label: "AMC 10 #18–25 Drill",
        subtitle: "5 problems · 25m",
        seriesMatcher: /\bamc\s*10\b/i,
        problemNumbers: [18, 25],
        count: 5,
        totalMinutes: 25,
    },
    {
        id: "amc12-18-25-drill",
        label: "AMC 12 #18–25 Drill",
        subtitle: "5 problems · 25m",
        seriesMatcher: /\bamc\s*12\b/i,
        problemNumbers: [18, 25],
        count: 5,
        totalMinutes: 25,
    },
];
