import { describe, expect, test } from "bun:test";
import {
    applyRemoteTagFilter,
    canonicalTag,
    expandTagAliases,
    expandTagGroups,
    formatTagCount,
    groupTagsByTopic,
    matchesProblemTags,
    mergeRawTagCounts,
    normalizeProblemTags,
    tagLabel,
    tagTopicGroup,
} from "./tags";

describe("problem tags taxonomy and matching", () => {
    test("canonicalizes duplicate DB spellings and expands aliases back for queries", () => {
        expect(canonicalTag("floor/ceiling")).toBe("floor-and-ceiling");
        expect(canonicalTag("expected value")).toBe("expected-value");
        expect(canonicalTag("modular arithmetic")).toBe("modular-arithmetic");
        expect(canonicalTag("complex numbers")).toBe("complex-numbers");
        expect(canonicalTag("graph theory")).toBe("graph-theory");
        expect(canonicalTag("prime")).toBe("primes-and-factorization");
        expect(canonicalTag("polynomial")).toBe("polynomials");
        expect(canonicalTag("sequence")).toBe("sequences-and-series");
        expect(canonicalTag("recursion")).toBe("recurrences");

        expect(expandTagAliases("floor-and-ceiling")).toEqual(["floor-and-ceiling", "floor/ceiling"]);
        expect(expandTagAliases("floor/ceiling")).toEqual(["floor-and-ceiling", "floor/ceiling"]);
        expect(expandTagAliases("angle-chasing")).toEqual(["angle-chasing"]);
    });

    test("deduplicates aliases on a single problem", () => {
        expect(normalizeProblemTags(["floor/ceiling", "divisibility", "floor-and-ceiling"])).toEqual([
            "floor-and-ceiling",
            "divisibility",
        ]);
    });

    test("formats curated and future fallback tag labels cleanly", () => {
        expect(tagLabel("vietas-formulas")).toBe("Vieta's Formulas");
        expect(tagLabel("am-gm")).toBe("AM-GM");
        expect(tagLabel("gcd-and-lcm")).toBe("GCD & LCM");
        expect(tagLabel("sfft")).toBe("SFFT");
        expect(tagLabel("floor/ceiling")).toBe("Floor & Ceiling");
        expect(tagLabel("power-of-a-point")).toBe("Power of a Point");
        expect(tagLabel("brand-new-and-cool-tag")).toBe("Brand New & Cool Tag");
    });

    test("merges duplicate DB tag counts and groups by topic", () => {
        const merged = mergeRawTagCounts([
            { tag: "floor-and-ceiling", problem_count: 590, primary_topic: "N" },
            { tag: "floor/ceiling", problem_count: 107, primary_topic: "N" },
            { tag: "vietas-formulas", problem_count: 577, primary_topic: "A" },
            { tag: "future-tag", problem_count: 12, primary_topic: "G" },
        ]);

        expect(merged).toEqual([
            { slug: "floor-and-ceiling", label: "Floor & Ceiling", topic: "N", count: 697 },
            { slug: "vietas-formulas", label: "Vieta's Formulas", topic: "A", count: 577 },
            { slug: "future-tag", label: "Future Tag", topic: "G", count: 12 },
        ]);

        const groups = groupTagsByTopic(merged);
        expect(groups.map((g) => g.topic)).toEqual(["A", "G", "N"]);
        expect(tagTopicGroup("factoring", "N")).toBe("A");
        expect(tagTopicGroup("future-tag", "G")).toBe("G");
    });

    test("matchesProblemTags supports Any and All modes with alias equivalence", () => {
        const raw = ["floor/ceiling", "divisibility"];

        expect(matchesProblemTags(raw, ["floor-and-ceiling"], "all")).toBe(true);
        expect(matchesProblemTags(raw, ["floor-and-ceiling", "divisibility"], "all")).toBe(true);
        expect(matchesProblemTags(raw, ["floor-and-ceiling", "triangles"], "all")).toBe(false);
        expect(matchesProblemTags(raw, ["floor-and-ceiling", "triangles"], "any")).toBe(true);
        expect(matchesProblemTags(raw, ["triangles", "probability"], "any")).toBe(false);
        expect(matchesProblemTags(null, ["triangles"], "any")).toBe(false);
        expect(matchesProblemTags(null, [], "all")).toBe(true);
    });

    test("applyRemoteTagFilter picks optimal PostgREST operators for any, simple all, and aliased all", () => {
        const makeRecorder = () => {
            const calls: unknown[][] = [];
            const q = {
                contains: (...args: unknown[]) => {
                    calls.push(["contains", ...args]);
                    return q;
                },
                overlaps: (...args: unknown[]) => {
                    calls.push(["overlaps", ...args]);
                    return q;
                },
            };
            return { q, calls };
        };

        const simpleAll = makeRecorder();
        applyRemoteTagFilter(simpleAll.q, ["counting", "probability"], "all");
        expect(simpleAll.calls).toEqual([["contains", "tags", ["counting", "probability"]]]);

        const aliasedAll = makeRecorder();
        applyRemoteTagFilter(aliasedAll.q, ["floor-and-ceiling", "divisibility"], "all", "problems.tags");
        expect(aliasedAll.calls).toEqual([
            ["overlaps", "problems.tags", ["floor-and-ceiling", "floor/ceiling"]],
            ["overlaps", "problems.tags", ["divisibility"]],
        ]);

        const anyMode = makeRecorder();
        applyRemoteTagFilter(anyMode.q, ["floor-and-ceiling", "counting"], "any");
        expect(anyMode.calls).toEqual([["overlaps", "tags", ["floor-and-ceiling", "floor/ceiling", "counting"]]]);

        expect(expandTagGroups(["floor/ceiling", "floor-and-ceiling"])).toEqual([
            ["floor-and-ceiling", "floor/ceiling"],
        ]);
    });

    test("formatTagCount formats compact counts cleanly", () => {
        expect(formatTagCount(42)).toBe("42");
        expect(formatTagCount(999)).toBe("999");
        expect(formatTagCount(1000)).toBe("1k");
        expect(formatTagCount(5365)).toBe("5.4k");
        expect(formatTagCount(12400)).toBe("12k");
    });
});
