import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import {
    KATEX_BASE_MACROS,
    MAX_MATH_BRACE_DEPTH,
    MAX_MATH_EXPRESSION_LENGTH,
    MathRenderCache,
    hasMacroDefinition,
    isMathExpressionTooComplex,
    renderMathInElementSafe,
    splitAtDelimiters,
    type KaTeXRenderer,
} from "./katex-render";

const require = createRequire(import.meta.url);
const realKaTeX = require("../../../static/vendor/katex/katex.min.js") as KaTeXRenderer;

// Minimal DOM implementation for testing `renderMathInElementSafe` directly
// under Bun without needing a headless browser.
class FakeNode {
    parentNode: FakeContainer | null = null;
    readonly ownerDocument: FakeDocument;
    readonly nodeType: number;

    constructor(doc: FakeDocument, nodeType: number) {
        this.ownerDocument = doc;
        this.nodeType = nodeType;
    }

    get nextSibling(): FakeNode | null {
        if (!this.parentNode) return null;
        const idx = this.parentNode.childNodes.indexOf(this);
        return idx >= 0 && idx + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[idx + 1] : null;
    }

    remove(): void {
        if (!this.parentNode) return;
        const idx = this.parentNode.childNodes.indexOf(this);
        if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
        this.parentNode = null;
    }
}

class FakeText extends FakeNode {
    textContent: string;

    constructor(doc: FakeDocument, text: string) {
        super(doc, 3);
        this.textContent = text;
    }
}

class FakeContainer extends FakeNode {
    childNodes: FakeNode[] = [];

    appendChild<T extends FakeNode>(child: T): T {
        if (child instanceof FakeFragment) {
            for (const item of [...child.childNodes]) {
                item.remove();
                item.parentNode = this;
                this.childNodes.push(item);
            }
            return child;
        }
        child.remove();
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
    }

    replaceChild(replacement: FakeNode, target: FakeNode): FakeNode {
        const idx = this.childNodes.indexOf(target);
        if (idx === -1) throw new Error("Target node is not a child of this container");
        target.parentNode = null;
        if (replacement instanceof FakeFragment) {
            const items = [...replacement.childNodes];
            replacement.childNodes.length = 0;
            for (const item of items) item.parentNode = this;
            this.childNodes.splice(idx, 1, ...items);
        } else {
            replacement.remove();
            replacement.parentNode = this;
            this.childNodes.splice(idx, 1, replacement);
        }
        return target;
    }
}

class FakeFragment extends FakeContainer {
    constructor(doc: FakeDocument) {
        super(doc, 11);
    }
}

class FakeElement extends FakeContainer {
    readonly nodeName: string;
    className: unknown;
    classList: { contains: (cls: string) => boolean } | undefined;
    innerHTML = "";

    constructor(doc: FakeDocument, tag: string, className: unknown = "") {
        super(doc, 1);
        this.nodeName = tag.toUpperCase();
        this.className = className;
        if (typeof className === "string") {
            const classes = new Set(className.split(/\s+/).filter(Boolean));
            this.classList = { contains: (cls) => classes.has(cls) };
        }
    }
}

class FakeDocument {
    createDocumentFragment(): FakeFragment {
        return new FakeFragment(this);
    }

    createTextNode(text: string): FakeText {
        return new FakeText(this, text);
    }

    createElement(tag: string, className: unknown = ""): FakeElement {
        return new FakeElement(this, tag, className);
    }
}

function serializeTree(node: FakeNode): string {
    if (node instanceof FakeText) return node.textContent;
    if (node instanceof FakeElement) {
        if (node.innerHTML) return `<${node.nodeName.toLowerCase()}>${node.innerHTML}</${node.nodeName.toLowerCase()}>`;
        const inner = node.childNodes.map(serializeTree).join("");
        return `<${node.nodeName.toLowerCase()}>${inner}</${node.nodeName.toLowerCase()}>`;
    }
    return "";
}

describe("splitAtDelimiters", () => {
    test("matches inline, display, and starred/unstarred environments", () => {
        const input = "A $x^2$ B $$y+1$$ C \\(z\\) D \\[w\\] E \\begin{align*}a&=b\\end{align*}";
        const segments = splitAtDelimiters(input);
        const math = segments.filter((s) => s.type === "math");
        expect(math).toEqual([
            { type: "math", data: "x^2", rawData: "$x^2$", display: false },
            { type: "math", data: "y+1", rawData: "$$y+1$$", display: true },
            { type: "math", data: "z", rawData: "\\(z\\)", display: false },
            { type: "math", data: "w", rawData: "\\[w\\]", display: true },
            {
                type: "math",
                data: "\\begin{align*}a&=b\\end{align*}",
                rawData: "\\begin{align*}a&=b\\end{align*}",
                display: true,
            },
        ]);
    });

    test("respects brace depth and escaped delimiters inside math", () => {
        const segments = splitAtDelimiters("Cost $\\text{\\$5 and $a$}$ done");
        expect(segments).toEqual([
            { type: "text", data: "Cost " },
            { type: "math", data: "\\text{\\$5 and $a$}", rawData: "$\\text{\\$5 and $a$}$", display: false },
            { type: "text", data: " done" },
        ]);
    });

    test("leaves unclosed delimiters as plain text without looping", () => {
        const segments = splitAtDelimiters("Start $x + 1 and never closed");
        expect(segments).toEqual([
            { type: "text", data: "Start " },
            { type: "text", data: "$x + 1 and never closed" },
        ]);
    });
});

describe("complexity and macro guards", () => {
    test("flags overly long or deeply nested expressions", () => {
        expect(isMathExpressionTooComplex("x".repeat(MAX_MATH_EXPRESSION_LENGTH + 1))).toBe(true);
        expect(isMathExpressionTooComplex("{".repeat(MAX_MATH_BRACE_DEPTH + 1))).toBe(true);
        expect(isMathExpressionTooComplex("\\{".repeat(MAX_MATH_BRACE_DEPTH + 20))).toBe(false);
        expect(isMathExpressionTooComplex("\\frac{1}{a - \\cos(2\\pi k/n)}")).toBe(false);
    });

    test("detects macro-defining commands", () => {
        expect(hasMacroDefinition("\\gdef\\foo{1}")).toBe(true);
        expect(hasMacroDefinition("\\newcommand{\\R}{\\mathbb{R}}")).toBe(true);
        expect(hasMacroDefinition("\\frac{1}{2} + \\cos(x)")).toBe(false);
    });
});

describe("MathRenderCache", () => {
    test("caches both successes and failures and evicts LRU entries", () => {
        const cache = new MathRenderCache(2);
        cache.set("a", "<span>a</span>");
        cache.set("b", null);
        // Touch "a" so "b" becomes least-recently used.
        expect(cache.get("a")).toBe("<span>a</span>");
        cache.set("c", "<span>c</span>");
        expect(cache.get("b")).toBeUndefined();
        expect(cache.get("a")).toBe("<span>a</span>");
        expect(cache.get("c")).toBe("<span>c</span>");
    });
});

describe("renderMathInElementSafe", () => {
    test("recovers gracefully from KaTeX ParseError without throwing or spamming console.error", () => {
        const doc = new FakeDocument();
        const root = doc.createElement("div");
        const p = doc.createElement("p");
        const brokenExpr =
            "\\sum_{k=0}^{n-1} \\frac{1}{a - \\cos(2\\pi k/n)} = \\frac{n}{\\sqrt{a^2-1}}\\cdot \\frac{...}";
        p.appendChild(doc.createTextNode(`Before $x^2$ middle $$${brokenExpr}$$ after $y+1$.`));
        root.appendChild(p);

        const cache = new MathRenderCache(32);
        const errors: unknown[][] = [];
        const warnings: unknown[][] = [];
        let renderCalls = 0;
        const originalError = console.error;
        const originalWarn = console.warn;
        console.error = (...args: unknown[]) => errors.push(args);
        console.warn = (...args: unknown[]) => warnings.push(args);
        const countedKaTeX: KaTeXRenderer = {
            renderToString(tex, options) {
                renderCalls++;
                return realKaTeX.renderToString(tex, options);
            },
        };

        try {
            const result = renderMathInElementSafe(root as unknown as Element, countedKaTeX, { cache });
            expect(result.completed).toBe(true);
            const html = serializeTree(root);
            // Neighboring valid math renders normally.
            expect(html).toContain('class="katex"');
            // Broken expression falls back to readable raw source.
            expect(html).toContain(`$$${brokenExpr}$$`);
            // No console spam.
            expect(errors.length).toBe(0);
            expect(warnings.length).toBe(0);

            // A second pass over the same broken expression hits the failure cache
            // instead of re-invoking KaTeX and re-throwing ParseError.
            const callsAfterFirst = renderCalls;
            const secondRoot = doc.createElement("div");
            secondRoot.appendChild(doc.createTextNode(`$$${brokenExpr}$$`));
            renderMathInElementSafe(secondRoot as unknown as Element, countedKaTeX, { cache });
            expect(renderCalls).toBe(callsAfterFirst);
            expect(serializeTree(secondRoot)).toContain(`$$${brokenExpr}$$`);
        } finally {
            console.error = originalError;
            console.warn = originalWarn;
        }
    });

    test("isolates non-ParseError exceptions (RangeError / TypeError) per expression", () => {
        const doc = new FakeDocument();
        const root = doc.createElement("div");
        root.appendChild(doc.createTextNode("First $bad$ then $good$"));

        const flakyKaTeX: KaTeXRenderer = {
            renderToString(tex) {
                if (tex === "bad") throw new RangeError("Maximum call stack size exceeded");
                return `<span class="katex">${tex}</span>`;
            },
        };

        const result = renderMathInElementSafe(root as unknown as Element, flakyKaTeX, { cache: null });
        expect(result.completed).toBe(true);
        const html = serializeTree(root);
        expect(html).toContain("First $bad$ then ");
        expect(html).toContain('<span class="katex">good</span>');
    });

    test("does not mutate shared KATEX_BASE_MACROS when math uses \\gdef", () => {
        const doc = new FakeDocument();
        const root = doc.createElement("div");
        root.appendChild(doc.createTextNode("$\\gdef\\mytestmacro{42}\\mytestmacro$ and $\\mytestmacro$"));

        renderMathInElementSafe(root as unknown as Element, realKaTeX, { cache: new MathRenderCache(16) });
        expect(Object.hasOwn(KATEX_BASE_MACROS, "\\mytestmacro")).toBe(false);
        expect(serializeTree(root)).toContain("42");

        // Subsequent render must not inherit \\mytestmacro.
        const nextRoot = doc.createElement("div");
        nextRoot.appendChild(doc.createTextNode("$\\mytestmacro$"));
        renderMathInElementSafe(nextRoot as unknown as Element, realKaTeX, { cache: new MathRenderCache(16) });
        expect(serializeTree(nextRoot)).toContain("$\\mytestmacro$");
    });

    test("contains macro expansion bombs and extreme sizes without hanging", () => {
        const doc = new FakeDocument();
        const root = doc.createElement("div");
        root.appendChild(doc.createTextNode("$\\def\\a{\\a}\\a$ and $\\rule{100000em}{100000em}$ and $x+1$"));

        const result = renderMathInElementSafe(root as unknown as Element, realKaTeX, {
            cache: new MathRenderCache(16),
        });
        expect(result.completed).toBe(true);
        const html = serializeTree(root);
        expect(html).toContain("$\\def\\a{\\a}\\a$");
        expect(html).toContain('class="katex"');
    });

    test("skips ignored tags, ignored classes, and non-string SVG className safely", () => {
        const doc = new FakeDocument();
        const root = doc.createElement("div");

        const code = doc.createElement("code");
        code.appendChild(doc.createTextNode("$x^2$"));
        root.appendChild(code);

        const ignored = doc.createElement("span", "foo katex-ignore bar");
        ignored.appendChild(doc.createTextNode("$y^2$"));
        root.appendChild(ignored);

        const svg = doc.createElement("svg", { baseVal: "icon" });
        svg.appendChild(doc.createTextNode("$z^2$"));
        root.appendChild(svg);

        renderMathInElementSafe(root as unknown as Element, realKaTeX, { cache: new MathRenderCache(16) });
        expect(serializeTree(code)).toBe("<code>$x^2$</code>");
        expect(serializeTree(ignored)).toBe("<span>$y^2$</span>");
        expect(serializeTree(svg)).toContain('class="katex"');
    });

    test("degrades remaining expressions to raw text when wall-clock budget is exceeded", () => {
        const doc = new FakeDocument();
        const root = doc.createElement("div");
        root.appendChild(doc.createTextNode("$a$ $b$ $c$"));

        let ticks = 0;
        const fakeNow = () => {
            ticks += 100;
            return ticks;
        };

        const result = renderMathInElementSafe(root as unknown as Element, realKaTeX, {
            cache: null,
            budgetMs: 150,
            now: fakeNow,
        });
        expect(result.completed).toBe(false);
        const html = serializeTree(root);
        expect(html).toContain('class="katex"');
        expect(html).toContain("$c$");
    });

    test("merges adjacent text nodes before matching delimiters", () => {
        const doc = new FakeDocument();
        const root = doc.createElement("div");
        root.appendChild(doc.createTextNode("$"));
        root.appendChild(doc.createTextNode("x^2"));
        root.appendChild(doc.createTextNode("$"));

        renderMathInElementSafe(root as unknown as Element, realKaTeX, { cache: new MathRenderCache(16) });
        expect(serializeTree(root)).toContain('class="katex"');
    });
});
