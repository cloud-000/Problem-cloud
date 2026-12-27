import { ELO_SCALE_RANGE, QUALITY_SCALE_RANGE } from "#lib/difficulty-scale.js";
import type { ProblemFilterValues } from "#lib/problem-filter-spec.js";
import type { ProblemSort } from "./problem-order.js";

export type { ProblemSort } from "./problem-order.js";
export type Level = "series" | "tests" | "problems";
export const LEVELS: Level[] = ["series", "tests", "problems"];

/** Existing data-access callers share this superset; views narrow it by tab. */
export type Filters = ProblemFilterValues & {
    name?: string;
    isOfficial?: boolean | null;
    type?: string[];
    sort?: ProblemSort;
};
export type SeriesFilters = Pick<Filters, "search" | "isOfficial">;
export type TestFilters = Pick<
    Filters,
    "search" | "seriesId" | "year" | "type" | "isComputational" | "divisions" | "formats"
>;
export type ProblemFilters = ProblemFilterValues & {
    sort?: ProblemSort;
};

/** Overall problem rating bounds (Elo, aligned with the universal 0.5–10.0 difficulty scale). */
export const DIFFICULTY_RANGE: [number, number] = [ELO_SCALE_RANGE[0], ELO_SCALE_RANGE[1]];
export const QUALITY_RANGE: [number, number] = [QUALITY_SCALE_RANGE[0], QUALITY_SCALE_RANGE[1]];
export const YEAR_RANGE: [number, number] = [1950, new Date().getFullYear()];
