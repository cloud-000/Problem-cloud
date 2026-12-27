import { describe, expect, test } from "bun:test";
import { buildLibraryPracticeLaunch, requiresExplicitProblemIds } from "./practice-handoff";

describe("buildLibraryPracticeLaunch", () => {
    test("maps filter-representable Library filters into a custom Practice handoff and clean /practice URL", () => {
        const launch = buildLibraryPracticeLaunch(
            {
                seriesId: 7,
                divisions: ["A"],
                formats: ["Sprint"],
                problemNumbers: [15, 25],
                year: [2020, 2024],
                topic: ["G", "A"],
                difficulty: [1200, 1800],
                verified: true,
                isComputational: false,
                mastery: ["needs_work"],
                engagement: ["revisit"],
            },
            { seriesName: "AMC 10" },
        );

        expect(launch).not.toBeNull();
        expect(launch?.kind).toBe("custom");
        if (launch?.kind !== "custom") throw new Error("expected custom launch");

        expect(launch.href).toBe("/practice");
        expect(launch.name).toBe("AMC 10 · Geometry, Algebra · 1200–1800");
        expect(launch.settings.seriesIds).toEqual(["7"]);
        expect(launch.settings.seriesScopes).toEqual({
            "7": {
                divisions: ["A"],
                formats: ["Sprint"],
                problemNumbers: [15, 25],
                yearRange: [2020, 2024],
            },
        });
        expect(launch.settings.topic).toEqual(["G", "A"]);
        expect(launch.settings.difficulty).toEqual([1200, 1800]);
        expect(launch.settings.adaptive).toBe(false);
        expect(launch.settings.verifiedOnly).toBe(true);
        expect(launch.settings.computational).toBe(false);
        expect(launch.settings.mastery).toEqual(["needs_work"]);
        expect(launch.settings.historyEngagement).toBe("revisit");
        expect(launch.handoff).toEqual({
            kind: "custom",
            name: launch.name,
            settings: launch.settings,
        });
    });

    test("clamps Library rating bounds to Practice RATING_RANGE", () => {
        const launch = buildLibraryPracticeLaunch({ difficulty: [0, 3000] });
        expect(launch?.kind).toBe("custom");
        if (launch?.kind !== "custom") throw new Error("expected custom launch");
        expect(launch.settings.difficulty).toEqual([500, 2500]);
        expect(launch.settings.adaptive).toBe(false);
        expect(launch.href).toBe("/practice");
    });

    test("launches an explicit review-queue problem-ID handoff when testId, search, or reviewStatus is set", () => {
        const testLaunch = buildLibraryPracticeLaunch(
            { seriesId: 7, testId: 42 },
            { testName: "2024 AMC 10A", problemIds: [101, 102, 101, 103] },
        );
        expect(testLaunch).toEqual({
            kind: "review-queue",
            name: "2024 AMC 10A",
            problemIds: [101, 102, 103],
            handoff: {
                kind: "review-queue",
                name: "2024 AMC 10A",
                problemIds: [101, 102, 103],
            },
            href: "/practice",
        });

        const searchLaunch = buildLibraryPracticeLaunch(
            { search: "  triangle  ", topic: ["G"] },
            { problemIds: [55, 66] },
        );
        expect(searchLaunch?.kind).toBe("review-queue");
        if (searchLaunch?.kind !== "review-queue") throw new Error("expected review-queue launch");
        expect(searchLaunch.name).toBe("“triangle” · Geometry");
        expect(searchLaunch.problemIds).toEqual([55, 66]);
        expect(searchLaunch.href).toBe("/practice");

        const statusLaunch = buildLibraryPracticeLaunch(
            { reviewStatus: ["in_review", "needs_work"] },
            { problemIds: [7, 8] },
        );
        expect(statusLaunch?.kind).toBe("review-queue");
        if (statusLaunch?.kind !== "review-queue") throw new Error("expected review-queue launch");
        expect(statusLaunch.problemIds).toEqual([7, 8]);
    });

    test("returns null when explicit problem-ID filters have no loaded problems", () => {
        expect(buildLibraryPracticeLaunch({ testId: 42 }, { problemIds: [] })).toBeNull();
        expect(buildLibraryPracticeLaunch({ search: "circle" }, { problemIds: [] })).toBeNull();
        expect(buildLibraryPracticeLaunch({ reviewStatus: ["unseen"] })).toBeNull();
        expect(requiresExplicitProblemIds({ tags: ["vietas-formulas"] })).toBe(false);
        expect(requiresExplicitProblemIds({ quality: [60, 100] })).toBe(true);
        expect(requiresExplicitProblemIds({ verified: false })).toBe(true);
        expect(requiresExplicitProblemIds({ engagement: ["none"] })).toBe(true);
        expect(requiresExplicitProblemIds({ engagement: ["working", "revisit"] })).toBe(true);
        expect(requiresExplicitProblemIds({ seriesId: 7, topic: ["A"], verified: true })).toBe(false);
    });

    test("hands off tag filters and Any/All mode directly into a custom Practice session", () => {
        const launch = buildLibraryPracticeLaunch({
            tags: ["floor/ceiling", "divisibility"],
            tagMatch: "any",
        });
        expect(launch?.kind).toBe("custom");
        if (launch?.kind !== "custom") throw new Error("expected custom launch");
        expect(launch.name).toBe("Floor & Ceiling, Divisibility");
        expect(launch.settings.tags).toEqual(["floor-and-ceiling", "divisibility"]);
        expect(launch.settings.tagMatch).toBe("any");

        const allLaunch = buildLibraryPracticeLaunch({
            tags: ["counting", "probability", "casework"],
        });
        expect(allLaunch?.kind).toBe("custom");
        if (allLaunch?.kind !== "custom") throw new Error("expected custom launch");
        expect(allLaunch.name).toBe("Counting, Probability +1");
        expect(allLaunch.settings.tags).toEqual(["counting", "probability", "casework"]);
        expect(allLaunch.settings.tagMatch).toBe("all");
    });
});
