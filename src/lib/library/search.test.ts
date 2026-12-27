import { describe, expect, test } from "bun:test";
import {
    compactContestTokens,
    escapeIlikePattern,
    formatTestSubtitleParts,
    parseProblemSearch,
} from "./search";

describe("parseProblemSearch", () => {
    test("recognizes exact numeric IDs", () => {
        expect(parseProblemSearch("42")).toEqual({ kind: "ids", ids: [42] });
        expect(parseProblemSearch("42, 108 316")).toEqual({ kind: "ids", ids: [42, 108, 316] });
        expect(parseProblemSearch("   ")).toBeNull();
    });

    test("parses contest, year, and problem number queries", () => {
        expect(parseProblemSearch("2023 AMC 10A #15")).toEqual({
            kind: "query",
            raw: "2023 AMC 10A #15",
            year: 2023,
            problemNumber: 15,
            tokens: ["AMC", "10A"],
        });

        expect(parseProblemSearch("2023 AMC 10A")).toEqual({
            kind: "query",
            raw: "2023 AMC 10A",
            year: 2023,
            problemNumber: null,
            tokens: ["AMC", "10A"],
        });

        expect(parseProblemSearch("AIME 2020")).toEqual({
            kind: "query",
            raw: "AIME 2020",
            year: 2020,
            problemNumber: null,
            tokens: ["AIME"],
        });

        expect(parseProblemSearch("2020 AIME I Problem 12")).toEqual({
            kind: "query",
            raw: "2020 AIME I Problem 12",
            year: 2020,
            problemNumber: 12,
            tokens: ["AIME", "I"],
        });

        expect(parseProblemSearch("2023 AMC 10A 15")).toEqual({
            kind: "query",
            raw: "2023 AMC 10A 15",
            year: 2023,
            problemNumber: 15,
            tokens: ["AMC", "10A"],
        });

        // Must not mistake "8" in "AMC 8" for problem #8.
        expect(parseProblemSearch("AMC 8")).toEqual({
            kind: "query",
            raw: "AMC 8",
            year: null,
            problemNumber: null,
            tokens: ["AMC", "8"],
        });

        expect(parseProblemSearch("2023 AMC 8")).toEqual({
            kind: "query",
            raw: "2023 AMC 8",
            year: 2023,
            problemNumber: null,
            tokens: ["AMC", "8"],
        });

        expect(parseProblemSearch("#15")).toEqual({
            kind: "query",
            raw: "#15",
            year: null,
            problemNumber: 15,
            tokens: [],
        });
    });

    test("parses keyword queries for statement search", () => {
        expect(parseProblemSearch("triangle")).toEqual({
            kind: "query",
            raw: "triangle",
            year: null,
            problemNumber: null,
            tokens: ["triangle"],
        });
        expect(parseProblemSearch("prime cube")).toEqual({
            kind: "query",
            raw: "prime cube",
            year: null,
            problemNumber: null,
            tokens: ["prime", "cube"],
        });
    });
});

describe("compactContestTokens & escapeIlikePattern", () => {
    test("compacts split division tokens like 10 A -> 10A", () => {
        expect(compactContestTokens(["AMC", "10", "A"])).toEqual(["AMC", "10A"]);
        expect(compactContestTokens(["AMC", "10A"])).toBeNull();
    });

    test("escapes ILIKE wildcards safely", () => {
        expect(escapeIlikePattern("50%_\\x")).toBe("50\\%\\_\\\\x");
    });
});

describe("formatTestSubtitleParts", () => {
    test("omits duplicate series/type labels case-insensitively", () => {
        expect(
            formatTestSubtitleParts(
                {
                    series: { name: "AIME" },
                    year: 2026,
                    type: "AIME",
                    is_computational: true,
                },
                null,
            ),
        ).toEqual(["AIME", "2026", "Computational"]);

        expect(
            formatTestSubtitleParts(
                {
                    series: { name: "AMC 10" },
                    year: 2023,
                    type: "amc 10",
                    is_computational: false,
                },
                "Partial answer key",
            ),
        ).toEqual(["AMC 10", "2023", "Partial answer key"]);
    });
});
