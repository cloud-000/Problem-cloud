import { describe, expect, test } from "bun:test";
import type { ProblemFact } from "./facts";
import { extractProblemImages, extractProblemMedia, extractStatementMedia, MAX_CONTEXT_IMAGES } from "./media";

const CDN = "https://cdn.jsdelivr.net/gh/cloud-000/Math-Images@main";

describe("statement media extraction", () => {
    test("extracts [asy=url] with image URL and Asymptote source", () => {
        const input =
            "In triangle $ABC$, [asy=https://latex.artofproblemsolving.com/a/b/tri.png 300x200]\ndraw((0,0)--(1,0)--(0,1)--cycle);\n[/asy] find the area.";
        const result = extractStatementMedia(input);

        expect(result.prose).toBe("In triangle $ABC$, [Diagram 1] find the area.");
        expect(result.images).toEqual([{ index: 1, url: "https://latex.artofproblemsolving.com/a/b/tri.png" }]);
        expect(result.asyBlocks).toEqual([{ index: 1, code: "draw((0,0)--(1,0)--(0,1)--cycle);" }]);
        expect(result.nextIndex).toBe(2);
    });

    test("extracts bare [asy] without emitting an image entry", () => {
        const input = "Consider [ASY]size(100); dot((0,0));[/ASY] shown above.";
        const result = extractStatementMedia(input);

        expect(result.prose).toBe("Consider [Diagram 1] shown above.");
        expect(result.images).toEqual([]);
        expect(result.asyBlocks).toEqual([{ index: 1, code: "size(100); dot((0,0));" }]);
        expect(result.nextIndex).toBe(2);
    });

    test("ignores empty [asy][/asy] blocks with neither URL nor code", () => {
        const result = extractStatementMedia("Before [asy]   [/asy] after.");
        expect(result.prose).toBe("Before  after.");
        expect(result.images).toEqual([]);
        expect(result.asyBlocks).toEqual([]);
        expect(result.nextIndex).toBe(1);
    });

    test("extracts markdown images with relative CDN paths, absolute URLs, and dimension suffixes", () => {
        const input = [
            "First ![Triangle ABC|320x240](hmmt/2024_feb_guts/problem_36_image_1.png)",
            "Second ![Grid =400x400](https://cdn.example.com/grid.png)",
            "Third ![](amc/fig.svg)",
            "Fourth ![|120x80](//cdn.example.com/proto.png)",
        ].join(" ");
        const result = extractStatementMedia(input);

        expect(result.prose).toBe(
            "First [Diagram 1: Triangle ABC] Second [Diagram 2: Grid] Third [Diagram 3] Fourth [Diagram 4]",
        );
        expect(result.images).toEqual([
            { index: 1, url: `${CDN}/hmmt/2024_feb_guts/problem_36_image_1.png`, alt: "Triangle ABC" },
            { index: 2, url: "https://cdn.example.com/grid.png", alt: "Grid" },
            { index: 3, url: `${CDN}/amc/fig.svg` },
            { index: 4, url: "https://cdn.example.com/proto.png" },
        ]);
        expect(result.asyBlocks).toEqual([]);
        expect(result.nextIndex).toBe(5);
    });

    test("extracts BBCode [img] and [img=attr] case-insensitively", () => {
        const input = "See [IMG=Cube net 250x250]https://cdn.example.com/cube.png[/IMG] and [img]hmmt/p2.png[/img].";
        const result = extractStatementMedia(input);

        expect(result.prose).toBe("See [Diagram 1: Cube net] and [Diagram 2].");
        expect(result.images).toEqual([
            { index: 1, url: "https://cdn.example.com/cube.png", alt: "Cube net" },
            { index: 2, url: `${CDN}/hmmt/p2.png` },
        ]);
        expect(result.nextIndex).toBe(3);
    });

    test("skips non-HTTPS image URLs while preserving inline placeholders", () => {
        const input = "See ![insecure](http://example.com/a.png) and ![bad](data:image/png;base64,AAAA).";
        const result = extractStatementMedia(input);

        expect(result.prose).toBe("See [Diagram 1: insecure] and [Diagram 2: bad].");
        expect(result.images).toEqual([]);
    });

    test("preserves exact left-to-right interleaving order across all diagram syntaxes", () => {
        const input = [
            "A ![md-first|100x100](a/1.png)",
            "B [asy=https://cdn.example.com/2.png]draw((0,0)--(1,1));[/asy]",
            'C [asy]label("![not-an-image](fake.png)", (0,0));[/asy]',
            "D [img=Fourth]https://cdn.example.com/4.png[/img]",
            "E ![](https://cdn.example.com/5.png)",
        ].join(" ");
        const result = extractStatementMedia(input);

        expect(result.prose).toBe(
            "A [Diagram 1: md-first] B [Diagram 2] C [Diagram 3] D [Diagram 4: Fourth] E [Diagram 5]",
        );
        expect(result.images).toEqual([
            { index: 1, url: `${CDN}/a/1.png`, alt: "md-first" },
            { index: 2, url: "https://cdn.example.com/2.png" },
            { index: 4, url: "https://cdn.example.com/4.png", alt: "Fourth" },
            { index: 5, url: "https://cdn.example.com/5.png" },
        ]);
        expect(result.asyBlocks).toEqual([
            { index: 2, code: "draw((0,0)--(1,1));" },
            { index: 3, code: 'label("![not-an-image](fake.png)", (0,0));' },
        ]);
        expect(result.nextIndex).toBe(6);
    });

    test("numbers diagrams continuously across preamble -> upstream -> statement and caps images at MAX_CONTEXT_IMAGES", () => {
        const fact: ProblemFact = {
            kind: "problem",
            id: 99,
            contextBlocks: [{ title: "Setup", body: "Board ![Preamble board](p/1.png) and ![Preamble key](p/2.png)." }],
            upstreamProblems: [
                {
                    number: 4,
                    statement: "In [asy=https://cdn.example.com/up.png]draw((0,0)--(2,0));[/asy] find $x$.",
                    answer: "7",
                },
            ],
            statement: "Now look at [img=Main]https://cdn.example.com/main.png[/img] and ![Extra](p/5.png).",
            answer: { kind: "short-value", value: "12" },
            warnings: [],
        };

        const media = extractProblemMedia(fact);
        expect(media.contextBlocks[0]?.prose).toBe("Board [Diagram 1: Preamble board] and [Diagram 2: Preamble key].");
        expect(media.upstreamProblems[0]?.prose).toBe("In [Diagram 3] find $x$.");
        expect(media.statementProse).toBe("Now look at [Diagram 4: Main] and [Diagram 5: Extra].");
        expect(media.asyBlocks).toEqual([{ index: 3, code: "draw((0,0)--(2,0));" }]);

        const capped = extractProblemImages(fact);
        expect(capped).toHaveLength(MAX_CONTEXT_IMAGES);
        expect(capped.map((img) => img.index)).toEqual([1, 2, 3, 4]);
        expect(capped.map((img) => img.url)).toEqual([
            `${CDN}/p/1.png`,
            `${CDN}/p/2.png`,
            "https://cdn.example.com/up.png",
            "https://cdn.example.com/main.png",
        ]);
    });
});
