/**
 * The short first-run setup: pick a starting focus, see how the core loop
 * fits together, then jump straight into Practice or Home.
 */

import type { PracticeHandoffInput } from "#lib/practice/handoff.js";
import {
    buildPresetSettings,
    type SeriesOption,
} from "#lib/practice/presets.js";
import { defaultPracticeSettings } from "#lib/trainer.js";

export const TOUR_STEP_COUNT = 2;

export type TourStepId = "focus" | "how_it_works";

export type TourStep = {
    id: TourStepId;
    title: string;
    body: string;
};

export type TourFocusId =
    | "mathcounts"
    | "amc8"
    | "amc10"
    | "amc12"
    | "aime"
    | "college_comps"
    | "all_contests";

export type TourFocusOption = {
    id: TourFocusId;
    label: string;
    badge: string;
    description: string;
    seriesLabel?: string;
};

export type TourWorkflowItem = {
    id: "practice" | "tests" | "progress";
    icon: string;
    title: string;
    description: string;
};

const COLLEGE_COMP_PATTERN =
    /^(hmmt|pumac|smt|bmt|cmimc|chmmc|dmm|jhmt|mmt|putnam)\b|\b(hmmt|pumac|stanford|berkeley|carnegie mellon|caltech|harvard|princeton|duke|putnam)\b/i;

const MATHCOUNTS_PATTERN = /\bmathcounts\b/i;

export const TOUR_STEPS: readonly TourStep[] = [
    {
        id: "focus",
        title: "Welcome to ProblemCloud",
        body: "Pick a starting track for your first session. Switch anytime.",
    },
    {
        id: "how_it_works",
        title: "How it fits together",
        body: "Three areas that feed into each other.",
    },
];

export const TOUR_FOCUS_OPTIONS: readonly TourFocusOption[] = [
    {
        id: "mathcounts",
        label: "MATHCOUNTS",
        badge: "Grades 6–8",
        description: "Sprint, Target, and Countdown.",
        seriesLabel: "MATHCOUNTS",
    },
    {
        id: "amc8",
        label: "AMC 8",
        badge: "Grades 6–8",
        description: "Middle-school fundamentals.",
        seriesLabel: "AMC 8",
    },
    {
        id: "amc10",
        label: "AMC 10",
        badge: "Grades 9–10",
        description: "Early high-school AMC.",
        seriesLabel: "AMC 10",
    },
    {
        id: "amc12",
        label: "AMC 12",
        badge: "Grades 11–12",
        description: "Full AMC syllabus.",
        seriesLabel: "AMC 12",
    },
    {
        id: "aime",
        label: "AIME",
        badge: "Short answer",
        description: "AIME 10+ mix.",
        seriesLabel: "AIME",
    },
    {
        id: "college_comps",
        label: "College Comps",
        badge: "Invitational",
        description: "HMMT, PUMaC, SMT, BMT, and more.",
    },
    {
        id: "all_contests",
        label: "Explore all contests",
        badge: "Mixed",
        description: "Mix across the full catalog.",
    },
];

export function tourWorkflowItems(aiCoachEnabled: boolean): TourWorkflowItem[] {
    return [
        {
            id: "practice",
            icon: "sprint",
            title: aiCoachEnabled ? "Practice & Coach" : "Practice",
            description: aiCoachEnabled
                ? "Scratchpad, hints, and Coach beside every problem."
                : "Scratchpad, hints, and saved unfinished work.",
        },
        {
            id: "tests",
            icon: "timer",
            title: "Timed Tests",
            description: "Full timed mocks or custom problem sets.",
        },
        {
            id: "progress",
            icon: "insights",
            title: "Review & Progress",
            description: "Auto blind re-solve queue, pacing, and coverage.",
        },
    ];
}

export function tourHeading(step: TourStep, username: string | null): string {
    if (step.id !== "focus") return step.title;
    const name = username?.trim();
    return name ? `Welcome, ${name}` : step.title;
}

export function getTourFocusOption(id: TourFocusId): TourFocusOption {
    return TOUR_FOCUS_OPTIONS.find((option) => option.id === id)!;
}

function buildSeriesScopedHandoff(
    name: string,
    seriesIds: string[],
): PracticeHandoffInput | null {
    if (seriesIds.length === 0) return null;
    return {
        kind: "custom",
        name,
        settings: {
            ...defaultPracticeSettings(),
            targetPaceMode: "off",
            adaptive: false,
            timesSeen: [0, 0],
            solutionAvailability: "with",
            answerAvailability: "with",
            seriesIds,
            seriesScopes: {},
        },
    };
}

/**
 * Convert a chosen starting focus into a Practice v2 handoff.
 * Returns `null` when the catalog series list is unavailable or does not
 * contain the chosen contest, so callers can safely fall back to default Practice.
 */
export function buildFocusPracticeHandoff(
    focusId: TourFocusId,
    series: readonly SeriesOption[],
    year = new Date().getFullYear(),
): PracticeHandoffInput | null {
    if (focusId === "aime") {
        const settings = buildPresetSettings("aime_10_plus", series, { year });
        return settings
            ? { kind: "custom", name: "AIME 10+", settings }
            : null;
    }
    if (focusId === "all_contests") {
        const settings = buildPresetSettings("other_contests", series, { year });
        return settings
            ? { kind: "custom", name: "Explore", settings }
            : null;
    }
    if (focusId === "college_comps") {
        const ids = series
            .filter((entry) => COLLEGE_COMP_PATTERN.test(entry.label.trim()))
            .map((entry) => entry.value);
        return buildSeriesScopedHandoff("College Comps", ids);
    }
    if (focusId === "mathcounts") {
        const ids = series
            .filter((entry) => MATHCOUNTS_PATTERN.test(entry.label.trim()))
            .map((entry) => entry.value);
        return buildSeriesScopedHandoff("MATHCOUNTS", ids);
    }

    const option = getTourFocusOption(focusId);
    const targetLabel = option.seriesLabel?.trim().toUpperCase();
    if (!targetLabel) return null;
    const match = series.find(
        (entry) => entry.label.trim().toUpperCase() === targetLabel,
    );
    return match ? buildSeriesScopedHandoff(option.label, [match.value]) : null;
}

/**
 * The step to show after a cross-device pause. `lastCompleted` is the
 * 0-based index of the last finished step; the next one is shown.
 */
export function resumeTourStep(
    lastCompleted: number | null,
    stepCount = TOUR_STEP_COUNT,
): number {
    if (lastCompleted == null || lastCompleted < 0) return 0;
    return Math.min(lastCompleted + 1, Math.max(stepCount - 1, 0));
}
