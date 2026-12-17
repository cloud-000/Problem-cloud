import type { ProblemRow } from "#lib/library.js";
import { RATING_RANGE, type PracticeSettings } from "#lib/trainer.js";
import { RESERVE_MOCK_YEARS, type SeriesOption } from "#lib/practice/presets.js";

const AIME_FIRST_YEAR = 1983;
const AIME_MIN_NUMBER = 1;
const AIME_MAX_NUMBER = 15;
const RATING_EDGE_MARGIN = 50;

export type SteeringDirection = "easier" | "similar" | "harder";

export const STEERING_DIRECTIONS: readonly { id: SteeringDirection; label: string }[] = [
    { id: "easier", label: "Easier" },
    { id: "similar", label: "Similar" },
    { id: "harder", label: "Harder" },
];

function findAimeSeries(series: readonly SeriesOption[]): SeriesOption | null {
    return series.find((s) => s.label.trim().toUpperCase() === "AIME") ?? null;
}

export function isAimeProblem(
    problem: Pick<ProblemRow, "tests" | "n">,
    series: readonly SeriesOption[],
): boolean {
    const aimeSeries = findAimeSeries(series);
    if (
        aimeSeries != null &&
        problem.tests?.series_id != null &&
        String(problem.tests.series_id) === aimeSeries.value
    ) {
        return true;
    }
    return Boolean(problem.tests?.name && /\bAIME\b/i.test(problem.tests.name));
}

function resolveRating(
    problem: Pick<ProblemRow, "rating">,
    problemRating?: number | null,
): number | null {
    const raw = problemRating ?? problem.rating?.rating ?? null;
    return raw != null && Number.isFinite(raw) ? raw : null;
}

export function canSteerDirection(input: {
    problem: Pick<ProblemRow, "tests" | "n" | "rating">;
    direction: SteeringDirection;
    series: readonly SeriesOption[];
    problemRating?: number | null;
}): boolean {
    if (isAimeProblem(input.problem, input.series)) {
        const n1 = input.problem.n + 1;
        if (input.direction === "easier") return n1 > AIME_MIN_NUMBER;
        if (input.direction === "harder") return n1 < AIME_MAX_NUMBER;
        return true;
    }

    const rating = resolveRating(input.problem, input.problemRating);
    if (rating == null) return false;
    if (input.direction === "easier") return rating > RATING_RANGE[0] + RATING_EDGE_MARGIN;
    if (input.direction === "harder") return rating < RATING_RANGE[1] - RATING_EDGE_MARGIN;
    return true;
}

function aimeProblemRange(
    n1: number,
    direction: SteeringDirection,
): [number, number] {
    if (direction === "easier") {
        return [
            Math.max(AIME_MIN_NUMBER, n1 - 3),
            Math.max(AIME_MIN_NUMBER, n1 - 1),
        ];
    }
    if (direction === "harder") {
        return [
            Math.min(AIME_MAX_NUMBER, n1 + 1),
            Math.min(AIME_MAX_NUMBER, n1 + 3),
        ];
    }
    return [
        Math.max(AIME_MIN_NUMBER, n1 - 1),
        Math.min(AIME_MAX_NUMBER, n1 + 1),
    ];
}

function ratingBandForDirection(
    rating: number,
    direction: SteeringDirection,
): [number, number] {
    const r = Math.round(rating);
    let lo: number;
    let hi: number;
    if (direction === "easier") {
        lo = Math.max(RATING_RANGE[0], r - 250);
        hi = Math.max(RATING_RANGE[0], r - 50);
    } else if (direction === "harder") {
        lo = Math.min(RATING_RANGE[1], r + 50);
        hi = Math.min(RATING_RANGE[1], r + 250);
    } else {
        lo = Math.max(RATING_RANGE[0], r - 100);
        hi = Math.min(RATING_RANGE[1], r + 100);
    }
    lo = Math.min(RATING_RANGE[1], Math.max(RATING_RANGE[0], lo));
    hi = Math.min(RATING_RANGE[1], Math.max(RATING_RANGE[0], hi));
    return lo <= hi ? [lo, hi] : [hi, lo];
}

export function buildSteeredSettings(input: {
    problem: Pick<ProblemRow, "tests" | "n" | "rating">;
    direction: SteeringDirection;
    baseSettings: PracticeSettings;
    series: readonly SeriesOption[];
    problemRating?: number | null;
    year?: number;
}): PracticeSettings | null {
    if (!canSteerDirection(input)) return null;

    const aimeSeries = findAimeSeries(input.series);
    if (isAimeProblem(input.problem, input.series) && aimeSeries) {
        const n1 = Math.max(AIME_MIN_NUMBER, Math.min(AIME_MAX_NUMBER, input.problem.n + 1));
        const range = aimeProblemRange(n1, input.direction);
        const year = input.year ?? new Date().getFullYear();
        const defaultYearRange: [number, number] = [
            AIME_FIRST_YEAR,
            Math.max(AIME_FIRST_YEAR, year - RESERVE_MOCK_YEARS),
        ];
        const existingScope = input.baseSettings.seriesScopes?.[aimeSeries.value];
        const yearRange: [number, number] = existingScope?.yearRange
            ? [existingScope.yearRange[0], existingScope.yearRange[1]]
            : defaultYearRange;

        return {
            ...input.baseSettings,
            problemIds: undefined,
            adaptive: false,
            timesSeen: input.baseSettings.timesSeen ?? [0, 0],
            solutionAvailability: input.baseSettings.solutionAvailability ?? "with",
            answerAvailability: "with",
            seriesIds: [aimeSeries.value],
            seriesScopes: {
                [aimeSeries.value]: {
                    divisions: existingScope?.divisions ? [...existingScope.divisions] : [],
                    formats: existingScope?.formats ? [...existingScope.formats] : [],
                    problemNumbers: range,
                    yearRange,
                },
            },
        };
    }

    const rating = resolveRating(input.problem, input.problemRating);
    if (rating == null) return null;

    const band = ratingBandForDirection(rating, input.direction);
    return {
        ...input.baseSettings,
        problemIds: undefined,
        adaptive: false,
        difficulty: band,
    };
}
