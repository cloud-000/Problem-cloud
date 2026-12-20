import { describe, expect, test } from "bun:test";
import { prioritizeHeadStylesheets } from "./head-priority";

describe("prioritizeHeadStylesheets", () => {
    test("moves immutable stylesheets ahead of modulepreload links with explicit fetchpriority", () => {
        const input = `<!doctype html><html><head>
        <link href="./_app/immutable/entry/start.js" rel="modulepreload">
        <link href="./_app/immutable/chunks/a.js" rel="modulepreload">
        <link href="./_app/immutable/assets/0.abc.css" rel="stylesheet">
        <noscript><link rel="stylesheet" href="/vendor/katex/katex.min.css" /></noscript>
        </head><body></body></html>`;

        const output = prioritizeHeadStylesheets(input);
        const cssIdx = output.indexOf('href="./_app/immutable/assets/0.abc.css"');
        const jsIdx = output.indexOf('href="./_app/immutable/entry/start.js"');

        expect(cssIdx).toBeGreaterThan(-1);
        expect(jsIdx).toBeGreaterThan(cssIdx);
        expect(output).toContain(
            '<link href="./_app/immutable/assets/0.abc.css" rel="stylesheet" fetchpriority="high">',
        );
        expect(output).toContain(
            '<link href="./_app/immutable/entry/start.js" rel="modulepreload" fetchpriority="low">',
        );
        expect(output).toContain(
            '<noscript><link rel="stylesheet" href="/vendor/katex/katex.min.css" /></noscript>',
        );
    });

    test("leaves chunks without </head> untouched", () => {
        const chunk = "<div>body chunk</div>";
        expect(prioritizeHeadStylesheets(chunk)).toBe(chunk);
    });
});
