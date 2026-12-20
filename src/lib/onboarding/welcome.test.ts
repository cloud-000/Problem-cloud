import { describe, expect, test } from "bun:test";
import { identifyPreset } from "#lib/practice/presets.js";
import { emptyOnboarding } from "./types";
import {
    buildFocusPracticeHandoff,
    resumeTourStep,
    tourHeading,
    tourWorkflowItems,
    TOUR_FOCUS_OPTIONS,
    TOUR_STEP_COUNT,
    TOUR_STEPS,
} from "./tour";
import {
    completeTourStep,
    completeWelcome,
    decideHomePresentation,
    hasProductHistory,
    skipWelcome,
    startTour,
    tourWritesWelcomeState,
} from "./welcome";

describe("the first-run setup tour", () => {
    test("has two steps: focus setup and workflow overview", () => {
        expect(TOUR_STEPS).toHaveLength(TOUR_STEP_COUNT);
        expect(TOUR_STEPS.map((step) => step.id)).toEqual(["focus", "how_it_works"]);
        expect(tourHeading(TOUR_STEPS[0]!, "Alex")).toBe("Welcome, Alex");
        expect(tourHeading(TOUR_STEPS[0]!, "  ")).toBe("Welcome to ProblemCloud");
        expect(tourHeading(TOUR_STEPS[1]!, "Alex")).toBe("How it fits together");
    });

    test("resumes on the step after the last completed one, clamping legacy indices", () => {
        expect(resumeTourStep(null)).toBe(0);
        expect(resumeTourStep(-1)).toBe(0);
        expect(resumeTourStep(0)).toBe(1);
        expect(resumeTourStep(1)).toBe(1);
        expect(resumeTourStep(4)).toBe(1);
        expect(resumeTourStep(99)).toBe(1);
    });

    test("adapts workflow copy to Coach availability", () => {
        const withCoach = tourWorkflowItems(true);
        const withoutCoach = tourWorkflowItems(false);
        expect(withCoach.map((item) => item.id)).toEqual([
            "practice",
            "tests",
            "progress",
        ]);
        expect(withCoach[0]?.title).toBe("Practice & Coach");
        expect(withoutCoach[0]?.title).toBe("Practice");
    });

    test("builds Practice handoffs for every focus option", () => {
        const series = [
            { value: "1", label: "AMC 8" },
            { value: "2", label: "AMC 10" },
            { value: "3", label: "AMC 12" },
            { value: "4", label: "AIME" },
            { value: "5", label: "MATHCOUNTS" },
            { value: "6", label: "HMMT" },
            { value: "7", label: "PUMAC" },
            { value: "8", label: "SMT" },
        ];

        expect(TOUR_FOCUS_OPTIONS.map((o) => o.id)).toEqual([
            "mathcounts",
            "amc8",
            "amc10",
            "amc12",
            "aime",
            "college_comps",
            "all_contests",
        ]);

        const aime = buildFocusPracticeHandoff("aime", series, 2026);
        expect(aime?.kind).toBe("custom");
        if (aime?.kind === "custom") {
            expect(identifyPreset(aime.settings, series, 2026)).toBe("aime_10_plus");
        }

        const explore = buildFocusPracticeHandoff("all_contests", series, 2026);
        expect(explore?.kind).toBe("custom");
        if (explore?.kind === "custom") {
            expect(identifyPreset(explore.settings, series, 2026)).toBe(
                "other_contests",
            );
        }

        const mathcounts = buildFocusPracticeHandoff("mathcounts", series, 2026);
        expect(mathcounts).toMatchObject({
            kind: "custom",
            name: "MATHCOUNTS",
            settings: {
                adaptive: false,
                seriesIds: ["5"],
                timesSeen: [0, 0],
                targetPaceMode: "off",
            },
        });

        const college = buildFocusPracticeHandoff("college_comps", series, 2026);
        expect(college).toMatchObject({
            kind: "custom",
            name: "College Comps",
            settings: {
                adaptive: false,
                seriesIds: ["6", "7", "8"],
                timesSeen: [0, 0],
                targetPaceMode: "off",
            },
        });

        const amc10 = buildFocusPracticeHandoff("amc10", series, 2026);
        expect(amc10).toMatchObject({
            kind: "custom",
            name: "AMC 10",
            settings: {
                adaptive: false,
                seriesIds: ["2"],
                timesSeen: [0, 0],
                targetPaceMode: "off",
            },
        });

        expect(buildFocusPracticeHandoff("amc10", [], 2026)).toBeNull();
        expect(buildFocusPracticeHandoff("aime", [], 2026)).toBeNull();
        expect(buildFocusPracticeHandoff("mathcounts", [], 2026)).toBeNull();
        expect(buildFocusPracticeHandoff("college_comps", [], 2026)).toBeNull();
    });
});

describe("product history", () => {
    test("a brand-new account with only the root session is not history", () => {
        expect(
            hasProductHistory({ attempted: 0, seen: 0, sessionTimesSeen: 0 }),
        ).toBe(false);
    });

    test("a graded submission, a seen problem, or session work counts", () => {
        expect(
            hasProductHistory({ attempted: 1, seen: 0, sessionTimesSeen: 0 }),
        ).toBe(true);
        expect(
            hasProductHistory({ attempted: 0, seen: 2, sessionTimesSeen: 0 }),
        ).toBe(true);
        expect(
            hasProductHistory({ attempted: 0, seen: 0, sessionTimesSeen: 1 }),
        ).toBe(true);
    });
});

describe("Home presentation", () => {
    test("unseen with no history opens the tour", () => {
        expect(
            decideHomePresentation({ status: "unseen", hasProductHistory: false }),
        ).toBe("introduction");
    });

    test("unseen with history skips Welcome so existing accounts are not reset", () => {
        expect(
            decideHomePresentation({ status: "unseen", hasProductHistory: true }),
        ).toBe("home");
    });

    test("in_progress always resumes the tour", () => {
        expect(
            decideHomePresentation({
                status: "in_progress",
                hasProductHistory: true,
            }),
        ).toBe("introduction");
        expect(
            decideHomePresentation({
                status: "in_progress",
                hasProductHistory: false,
            }),
        ).toBe("introduction");
    });

    test("completed and dismissed both leave Welcome mode", () => {
        expect(
            decideHomePresentation({
                status: "completed",
                hasProductHistory: false,
            }),
        ).toBe("home");
        expect(
            decideHomePresentation({
                status: "dismissed",
                hasProductHistory: false,
            }),
        ).toBe("home");
    });
});

describe("Welcome status patches", () => {
    const now = "2026-08-31T12:00:00.000Z";

    test("taking the tour records in_progress without clobbering a prior start", () => {
        const started = startTour(emptyOnboarding(), now);
        expect(started.welcomeStatus).toBe("in_progress");
        expect(started.welcomeStartedAt).toBe(now);
        expect(startTour(started, "later").welcomeStartedAt).toBe(now);
    });

    test("completing a step is monotonic", () => {
        const first = completeTourStep(emptyOnboarding(), 0);
        expect(first.lastCompletedTourStep).toBe(0);
        const second = completeTourStep(first, 1);
        expect(second.lastCompletedTourStep).toBe(1);
        expect(completeTourStep(second, 0).lastCompletedTourStep).toBe(1);
    });

    test("skip and complete are terminal and keep their first timestamp", () => {
        const skipped = skipWelcome(emptyOnboarding(), now);
        expect(skipped.welcomeStatus).toBe("dismissed");
        expect(skipWelcome(skipped, "later").welcomeDismissedAt).toBe(now);

        const done = completeWelcome(emptyOnboarding(), now);
        expect(done.welcomeStatus).toBe("completed");
        expect(done.lastCompletedTourStep).toBe(TOUR_STEP_COUNT - 1);
        expect(completeWelcome(done, "later").welcomeCompletedAt).toBe(now);
    });

    test("a Help replay writes Welcome state only before the tour has finished", () => {
        expect(tourWritesWelcomeState("unseen")).toBe(true);
        expect(tourWritesWelcomeState("unseen", true)).toBe(false);
        expect(tourWritesWelcomeState("in_progress")).toBe(true);
        expect(tourWritesWelcomeState("in_progress", true)).toBe(true);
        expect(tourWritesWelcomeState("completed")).toBe(false);
        expect(tourWritesWelcomeState("dismissed")).toBe(false);
    });
});
