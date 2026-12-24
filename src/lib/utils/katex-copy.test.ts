import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import type { KaTeXRenderer } from "./katex-render";
import { formatCopiedTeX, fragmentToPlainText, replaceKaTeXWithTeX } from "./katex-copy";

const require = createRequire(import.meta.url);
const realKaTeX = require("../../../static/vendor/katex/katex.min.js") as KaTeXRenderer;

class MiniNode {
    parentNode: MiniContainer | null = null;
    readonly nodeType: number;
    readonly nodeName: string;

    constructor(nodeType: number, nodeName: string) {
        this.nodeType = nodeType;
        this.nodeName = nodeName;
    }

    get parentElement(): MiniElement | null {
        return this.parentNode instanceof MiniElement ? this.parentNode : null;
    }
}

class MiniText extends MiniNode {
    textContent: string;

    constructor(text: string) {
        super(3, "#text");
        this.textContent = text;
    }
}

class MiniContainer extends MiniNode {
    childNodes: MiniNode[] = [];

    appendChild<T extends MiniNode>(child: T): T {
        if (child.parentNode) {
            child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
    }

    removeChild<T extends MiniNode>(child: T): T {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
            this.childNodes.splice(idx, 1);
            child.parentNode = null;
        }
        return child;
    }

    replaceChild<T extends MiniNode>(replacement: MiniNode, target: T): T {
        const idx = this.childNodes.indexOf(target);
        if (idx === -1) throw new Error("Target is not a child");
        if (replacement.parentNode) {
            replacement.parentNode.removeChild(replacement);
        }
        target.parentNode = null;
        replacement.parentNode = this;
        this.childNodes.splice(idx, 1, replacement);
        return target;
    }

    get textContent(): string {
        return this.childNodes.map((n) => (n instanceof MiniText ? n.textContent : (n as MiniContainer).textContent)).join("");
    }

    querySelectorAll(selector: string): MiniElement[] {
        const out: MiniElement[] = [];
        const walk = (node: MiniContainer) => {
            for (const child of node.childNodes) {
                if (child instanceof MiniElement) {
                    if (matchesSelector(child, selector)) out.push(child);
                    walk(child);
                }
            }
        };
        walk(this);
        return out;
    }

    querySelector(selector: string): MiniElement | null {
        return this.querySelectorAll(selector)[0] ?? null;
    }
}

class MiniElement extends MiniContainer {
    readonly attributes: Map<string, string>;

    constructor(tag: string, attributes: Map<string, string> = new Map()) {
        super(1, tag.toUpperCase());
        this.attributes = attributes;
    }

    getAttribute(name: string): string | null {
        return this.attributes.get(name.toLowerCase()) ?? null;
    }

    hasClass(cls: string): boolean {
        const raw = this.attributes.get("class") ?? "";
        return raw.split(/\s+/).includes(cls);
    }

    closest(selector: string): MiniElement | null {
        let cur: MiniElement | null = this;
        while (cur) {
            if (matchesSelector(cur, selector)) return cur;
            cur = cur.parentElement;
        }
        return null;
    }
}

class MiniFragment extends MiniContainer {
    constructor() {
        super(11, "#document-fragment");
    }
}

function matchesSimple(el: MiniElement, sel: string): boolean {
    const trimmed = sel.trim();
    if (trimmed.startsWith(".")) {
        return el.hasClass(trimmed.slice(1));
    }
    const attrMatch = trimmed.match(/^([a-zA-Z0-9_-]+)\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (attrMatch) {
        const [, tag, attr, val] = attrMatch;
        return el.nodeName === tag.toUpperCase() && el.getAttribute(attr) === val;
    }
    return el.nodeName === trimmed.toUpperCase();
}

function matchesSelector(el: MiniElement, selector: string): boolean {
    return selector.split(",").some((part) => matchesSimple(el, part));
}

function decodeHtmlEntities(text: string): string {
    return text
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}

const VOID_TAGS = new Set(["BR", "HR", "IMG", "INPUT", "META", "LINK"]);

function parseHtmlToFragment(html: string): MiniFragment {
    const root = new MiniFragment();
    const stack: MiniContainer[] = [root];
    const tokenRe = /<(\/)?([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>|([^<]+)/g;
    let match: RegExpExecArray | null;

    while ((match = tokenRe.exec(html)) !== null) {
        const [, closing, tagName, attrStr, textChunk] = match;
        if (textChunk !== undefined) {
            stack[stack.length - 1]!.appendChild(new MiniText(decodeHtmlEntities(textChunk)));
            continue;
        }

        const upper = tagName!.toUpperCase();
        if (closing) {
            while (stack.length > 1) {
                const top = stack.pop()!;
                if (top.nodeName === upper) break;
            }
            continue;
        }

        const attrs = new Map<string, string>();
        const attrRe = /([a-zA-Z0-9:_-]+)(?:="([^"]*)")?/g;
        let attrMatch: RegExpExecArray | null;
        while ((attrMatch = attrRe.exec(attrStr ?? "")) !== null) {
            attrs.set(attrMatch[1]!.toLowerCase(), decodeHtmlEntities(attrMatch[2] ?? ""));
        }

        const el = new MiniElement(upper, attrs);
        stack[stack.length - 1]!.appendChild(el);
        const selfClosing = (attrStr ?? "").trimEnd().endsWith("/") || VOID_TAGS.has(upper);
        if (!selfClosing) {
            stack.push(el);
        }
    }

    return root;
}

const fakeDoc = {
    createTextNode(text: string) {
        return new MiniText(text);
    },
} as unknown as Document;

describe("formatCopiedTeX", () => {
    test("wraps inline and display math in $ and $$", () => {
        expect(formatCopiedTeX("x^2 + 1", false)).toBe("$x^2 + 1$");
        expect(formatCopiedTeX("\\frac{1}{2}", true)).toBe("$$\\frac{1}{2}$$");
    });

    test("leaves top-level \\begin{...} environments unwrapped", () => {
        expect(formatCopiedTeX("\\begin{align*}a &= b \\\\ c &= d\\end{align*}", true)).toBe(
            "\\begin{align*}a &= b \\\\ c &= d\\end{align*}",
        );
    });

    test("returns empty string for blank TeX", () => {
        expect(formatCopiedTeX("   ", false)).toBe("");
    });
});

describe("replaceKaTeXWithTeX + fragmentToPlainText", () => {
    test("replaces real KaTeX inline math with clean $...$ LaTeX", () => {
        const inline1 = realKaTeX.renderToString("x^2 + 1", { displayMode: false });
        const inline2 = realKaTeX.renderToString("x = 3", { displayMode: false });
        const frag = parseHtmlToFragment(`<div>Find <span>${inline1}</span> when <span>${inline2}</span>.</div>`);

        const replaced = replaceKaTeXWithTeX(frag as unknown as ParentNode, fakeDoc);
        expect(replaced).toBe(true);
        expect(fragmentToPlainText(frag as unknown as Node)).toBe("Find $x^2 + 1$ when $x = 3$.");
    });

    test("replaces real KaTeX display math with $$...$$", () => {
        const display = realKaTeX.renderToString("\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}", { displayMode: true });
        const frag = parseHtmlToFragment(`<p>Evaluate:</p><span>${display}</span><p>for $n = 10$.</p>`);

        const replaced = replaceKaTeXWithTeX(frag as unknown as ParentNode, fakeDoc);
        expect(replaced).toBe(true);
        expect(fragmentToPlainText(frag as unknown as Node)).toBe(
            "Evaluate:\n\n$$\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}$$\n\nfor $n = 10$.",
        );
    });

    test("preserves \\begin{align*} environments without double $$ wrapping", () => {
        const env = "\\begin{align*}a &= 1 \\\\ b &= 2\\end{align*}";
        const display = realKaTeX.renderToString(env, { displayMode: true });
        const frag = parseHtmlToFragment(`<div>${display}</div>`);

        replaceKaTeXWithTeX(frag as unknown as ParentNode, fakeDoc);
        expect(fragmentToPlainText(frag as unknown as Node)).toBe(env);
    });

    test("preserves <br>, paragraphs, and table cell tabs alongside math", () => {
        const math = realKaTeX.renderToString("n^2", { displayMode: false });
        const frag = parseHtmlToFragment(
            `<div>Line 1<br />Line 2 with <span>${math}</span></div><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>`,
        );

        replaceKaTeXWithTeX(frag as unknown as ParentNode, fakeDoc);
        expect(fragmentToPlainText(frag as unknown as Node)).toBe("Line 1\nLine 2 with $n^2$\n\nA\tB\n1\t2");
    });

    test("returns false and leaves non-KaTeX fragments untouched", () => {
        const frag = parseHtmlToFragment("<p>Just plain text.</p>");
        expect(replaceKaTeXWithTeX(frag as unknown as ParentNode, fakeDoc)).toBe(false);
        expect(fragmentToPlainText(frag as unknown as Node)).toBe("Just plain text.");
    });

    test("strips orphaned .katex-html spans if present without .katex-mathml", () => {
        const frag = parseHtmlToFragment('<div>Before <span class="katex-html">garbled</span> after</div>');
        expect(replaceKaTeXWithTeX(frag as unknown as ParentNode, fakeDoc)).toBe(true);
        expect(fragmentToPlainText(frag as unknown as Node)).toBe("Before  after");
    });
});
