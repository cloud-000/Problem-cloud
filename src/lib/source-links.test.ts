import { describe, expect, test } from "bun:test";
import {
    mergeProblemAndTestSourceLinks,
    parseSourceLinks,
    primaryTestSourceLink,
    resolveProblemSourceLinks,
    resolveTestSourceLinks,
    sourceLinkIcon,
    sourceLinkShortLabel,
} from "./source-links.js";

describe("source-links helpers", () => {
    test("parseSourceLinks validates schemes, kinds, and deduplicates by URL", () => {
        const parsed = parseSourceLinks([
            { kind: "problems_pdf", label: "Problems PDF", url: "https://example.org/p.pdf" },
            { kind: "problems_pdf", label: "Dup", url: "https://example.org/p.pdf" },
            { kind: "problems_pdf", label: "Bad Scheme", url: "javascript:alert(1)" },
            { kind: "problems_pdf", label: "Local File", url: "/Users/cloud/p.pdf" },
            { kind: "unknown_kind", label: "Unknown", url: "https://example.org/x" },
            { kind: "aops_wiki", label: "", url: "https://artofproblemsolving.com/wiki/index.php/Test" },
        ]);

        expect(parsed).toEqual([
            { kind: "problems_pdf", label: "Problems PDF", url: "https://example.org/p.pdf" },
            { kind: "aops_wiki", label: "AoPS Wiki", url: "https://artofproblemsolving.com/wiki/index.php/Test" },
        ]);
    });

    test("resolveTestSourceLinks falls back to aops_category_id without duplicating existing forum link", () => {
        expect(resolveTestSourceLinks({ source_links: null, aops_category_id: "3415" })).toEqual([
            { kind: "aops_forum", label: "AoPS Forum", url: "https://artofproblemsolving.com/community/c3415" },
        ]);

        const withLinks = resolveTestSourceLinks({
            source_links: [
                { kind: "problems_pdf", label: "Problems PDF", url: "https://example.org/p.pdf" },
                { kind: "aops_forum", label: "AoPS Forum", url: "https://artofproblemsolving.com/community/c9999" },
            ],
            aops_category_id: "3415",
        });
        expect(withLinks).toHaveLength(2);
        expect(withLinks[1]?.url).toBe("https://artofproblemsolving.com/community/c9999");
    });

    test("resolveProblemSourceLinks combines wiki and forum links with aops_id fallback", () => {
        const links = resolveProblemSourceLinks({
            source_links: [
                {
                    kind: "aops_wiki",
                    label: "AoPS Wiki",
                    url: "https://artofproblemsolving.com/wiki/index.php/2024_AMC_10A_Problems/Problem_1",
                },
            ],
            aops_id: 123456,
        });
        expect(links).toEqual([
            {
                kind: "aops_wiki",
                label: "AoPS Wiki",
                url: "https://artofproblemsolving.com/wiki/index.php/2024_AMC_10A_Problems/Problem_1",
            },
            {
                kind: "aops_forum",
                label: "AoPS Forum",
                url: "https://artofproblemsolving.com/community/h123456",
            },
        ]);
    });

    test("primaryTestSourceLink prefers problems_pdf > combined_pdf > aops_wiki > aops_forum", () => {
        expect(
            primaryTestSourceLink({
                source_links: [
                    { kind: "solutions_pdf", label: "Solutions PDF", url: "https://example.org/s.pdf" },
                    { kind: "problems_pdf", label: "Problems PDF", url: "https://example.org/p.pdf" },
                ],
                aops_category_id: "3415",
            })?.kind,
        ).toBe("problems_pdf");

        expect(
            primaryTestSourceLink({
                source_links: [
                    { kind: "aops_forum", label: "AoPS Forum", url: "https://artofproblemsolving.com/community/c1" },
                    { kind: "aops_wiki", label: "AoPS Wiki", url: "https://artofproblemsolving.com/wiki/index.php/X" },
                ],
                aops_category_id: "1",
            })?.kind,
        ).toBe("aops_wiki");
    });

    test("icons and short labels cover all kinds", () => {
        expect(sourceLinkIcon("problems_pdf")).toBe("picture_as_pdf");
        expect(sourceLinkIcon("aops_wiki")).toBe("menu_book");
        expect(sourceLinkIcon("aops_forum")).toBe("forum");
        expect(sourceLinkIcon("answer_key")).toBe("fact_check");

        expect(
            sourceLinkShortLabel({
                kind: "problems_pdf",
                label: "Problems PDF",
                url: "https://example.org/p.pdf",
            }),
        ).toBe("Problems");
        expect(
            sourceLinkShortLabel({
                kind: "external_wiki",
                label: "RandomMath Wiki",
                url: "https://wiki.randommath.com/amc10/2026/part-a/problem-1",
            }),
        ).toBe("RandomMath");
    });

    test("mergeProblemAndTestSourceLinks prefers per-problem wiki/forum and keeps test PDFs", () => {
        // AMC problem: per-problem AoPS Wiki + Forum beat test-level AoPS Wiki + Forum, keeps Answer Key
        const amc = mergeProblemAndTestSourceLinks({
            aops_id: 1166972,
            source_links: [
                {
                    kind: "aops_wiki",
                    label: "AoPS Wiki",
                    url: "https://artofproblemsolving.com/wiki/index.php/2015_AMC_8_Problems/Problem_12",
                },
                {
                    kind: "aops_forum",
                    label: "AoPS Forum",
                    url: "https://artofproblemsolving.com/community/h1166972",
                },
            ],
            tests: {
                aops_category_id: "185369",
                source_links: [
                    {
                        kind: "answer_key",
                        label: "AoPS Answer Key",
                        url: "https://artofproblemsolving.com/wiki/index.php/2015_AMC_8_Answer_Key",
                    },
                    {
                        kind: "aops_wiki",
                        label: "AoPS Wiki",
                        url: "https://artofproblemsolving.com/wiki/index.php/2015_AMC_8_Problems",
                    },
                    {
                        kind: "aops_forum",
                        label: "AoPS Forum",
                        url: "https://artofproblemsolving.com/community/c185369",
                    },
                ],
            },
        });
        expect(amc.map((l) => l.url)).toEqual([
            "https://artofproblemsolving.com/wiki/index.php/2015_AMC_8_Problems/Problem_12",
            "https://artofproblemsolving.com/community/h1166972",
            "https://artofproblemsolving.com/wiki/index.php/2015_AMC_8_Answer_Key",
        ]);

        // HMMT problem: no problem-level links, inherits test Problems PDF + Solutions PDF
        const hmmt = mergeProblemAndTestSourceLinks({
            aops_id: null,
            source_links: null,
            tests: {
                aops_category_id: null,
                source_links: [
                    { kind: "problems_pdf", label: "Problems PDF", url: "https://hmmt.example/p.pdf" },
                    { kind: "solutions_pdf", label: "Solutions PDF", url: "https://hmmt.example/s.pdf" },
                ],
            },
        });
        expect(hmmt.map((l) => l.kind)).toEqual(["problems_pdf", "solutions_pdf"]);
    });
});
