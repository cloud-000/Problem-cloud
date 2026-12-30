import { describe, expect, test } from "bun:test";
import {
    countPastTestsByKind,
    curveToBarHeights,
    filterPastTests,
    formatPastTimeMeta,
    poolShortLabel,
    sessionTimeLimitSeconds,
    summarizeDrawnTopics,
    summarizeTopicQuotas,
    testSessionKindLabel,
} from "./test-setup";

describe("tests/test-setup helpers", () => {
    test("summarizes drawn problem topics in canonical A/C/G/N order without leaking order", () => {
        expect(
            summarizeDrawnTopics([
                { topic: "N" },
                { topic: "A" },
                { topic: "G" },
                { topic: "A" },
                { topic: "C" },
                { topic: "A" },
                { topic: "G" },
            ]),
        ).toBe("3A · 1C · 2G · 1N");

        expect(summarizeDrawnTopics([{ topic: null }, { topic: undefined }])).toBe("Mixed topics");
        expect(summarizeDrawnTopics([{ topic: "A" }, { topic: "Other" }])).toBe("1A · 1 other");
    });

    test("summarizes template topic quotas", () => {
        expect(summarizeTopicQuotas({ A: 4, C: 4, G: 4, N: 3 })).toBe("4A · 4C · 4G · 3N");
        expect(summarizeTopicQuotas({ A: 2, C: 0, G: 1, N: 1 })).toBe("2A · 1G · 1N");
    });

    test("normalizes difficulty curves into ascending 22–100 percentage bars", () => {
        const bars = curveToBarHeights([4.0, 6.0, 8.0]);
        expect(bars).toEqual([22, 61, 100]);
        expect(curveToBarHeights([5.0, 5.0])).toEqual([60, 60]);
        expect(curveToBarHeights([])).toEqual([]);
    });

    test("counts and filters past tests across official, generated, and custom timed sets", () => {
        const rows = [
            {
                id: 1,
                name: "2024 AMC 12A",
                settings: { format: "test", testId: 101 } as never,
            },
            {
                id: 2,
                name: "My Custom AIME Practice",
                settings: {
                    format: "test",
                    testId: null,
                    problemIds: [1, 2, 3],
                    mockTemplateId: "mock_aime",
                } as never,
            },
            {
                id: 3,
                name: "5-Problem Ladder",
                settings: { format: "test", testId: null, problemIds: [4, 5, 6, 7, 8] } as never,
            },
            {
                id: 4,
                name: "AMC 10 #18–25 Drill",
                settings: { format: "test", testId: null, problemIds: [9, 10, 11, 12, 13] } as never,
            },
        ];

        expect(countPastTestsByKind(rows)).toEqual({
            all: 4,
            official: 1,
            generated: 2,
            set: 1,
        });

        expect(filterPastTests(rows, "all").map((r) => r.id)).toEqual([1, 2, 3, 4]);
        expect(filterPastTests(rows, "official").map((r) => r.id)).toEqual([1]);
        expect(filterPastTests(rows, "generated").map((r) => r.id)).toEqual([2, 3]);
        expect(filterPastTests(rows, "set").map((r) => r.id)).toEqual([4]);
    });

    test("formats elapsed vs allotted time metadata for past result rows", () => {
        expect(formatPastTimeMeta(0, 4500)).toBeNull();
        expect(formatPastTimeMeta(4_080_000, 4500)).toBe("68:00 / 1h 15m");
        expect(formatPastTimeMeta(840_000, null)).toBe("14:00 elapsed");
    });

    test("extracts timeLimitSeconds safely from session settings", () => {
        expect(sessionTimeLimitSeconds({ settings: { timeLimitSeconds: 4500 } as never })).toBe(4500);
        expect(sessionTimeLimitSeconds({ settings: { timeLimitSeconds: null } as never })).toBeNull();
        expect(sessionTimeLimitSeconds({ settings: null as never })).toBeNull();
    });

    test("exposes human-readable labels for kinds and pools", () => {
        expect(testSessionKindLabel("official")).toBe("Official");
        expect(testSessionKindLabel("generated")).toBe("Generated");
        expect(testSessionKindLabel("set")).toBe("Timed set");
        expect(poolShortLabel("never")).toBe("Unseen only");
        expect(poolShortLabel("missed")).toBe("Previously missed");
        expect(poolShortLabel("attempted")).toBe("Attempted before");
        expect(poolShortLabel("any")).toBe("Any problem");
    });
});
