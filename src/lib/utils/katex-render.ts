/**
 * Safe, error-isolated KaTeX auto-renderer with bounded complexity guards and
 * per-expression LRU caching.
 *
 * Replaces KaTeX's stock `auto-render` walker so that:
 *  - Every math expression is isolated in its own try/catch (catching all
 *    errors, not just `ParseError`), falling back to raw text without breaking
 *    surrounding math or spamming `console.error`.
 *  - Both successful renders and parse failures are LRU-cached so repeated
 *    updates (e.g. AI streaming deltas) never re-parse or re-throw on the same
 *    expressions.
 *  - Complexity, macro-expansion, size, and per-pass wall-clock bounds keep
 *    malformed or pathological TeX from freezing the main thread.
 */

export interface KaTeXRenderer {
    renderToString(tex: string, options?: Record<string, unknown>): string;
}

export interface MathDelimiter {
    left: string;
    right: string;
    display: boolean;
}

export type MathSegment =
    { type: "text"; data: string } | { type: "math"; data: string; rawData: string; display: boolean };

export interface SafeRenderOptions {
    delimiters?: readonly MathDelimiter[];
    macros?: Readonly<Record<string, string>>;
    ignoredTags?: ReadonlySet<string>;
    ignoredClasses?: readonly string[];
    /** Pass `null` to disable caching for a call. Defaults to the shared cache. */
    cache?: MathRenderCache | null;
    /** Hard wall-clock cap per container pass before degrading remaining math to raw text. */
    budgetMs?: number;
    /** Clock override for deterministic tests. */
    now?: () => number;
}

// Starred environments (e.g. align*) are listed before unstarred ones so
// prefix matching selects the longer delimiter first.
export const KATEX_DELIMITERS: readonly MathDelimiter[] = [
    { left: "$$", right: "$$", display: true },
    { left: "$", right: "$", display: false },
    { left: "\\(", right: "\\)", display: false },
    { left: "\\[", right: "\\]", display: true },
    { left: "\\begin{equation*}", right: "\\end{equation*}", display: true },
    { left: "\\begin{equation}", right: "\\end{equation}", display: true },
    { left: "\\begin{align*}", right: "\\end{align*}", display: true },
    { left: "\\begin{align}", right: "\\end{align}", display: true },
    { left: "\\begin{alignat*}", right: "\\end{alignat*}", display: true },
    { left: "\\begin{alignat}", right: "\\end{alignat}", display: true },
    { left: "\\begin{gather*}", right: "\\end{gather*}", display: true },
    { left: "\\begin{gather}", right: "\\end{gather}", display: true },
    { left: "\\begin{CD}", right: "\\end{CD}", display: true },
];

export const KATEX_BASE_MACROS: Readonly<Record<string, string>> = {
    "\\sun": "\\odot",
    "\\mbox": "\\text",
    "\\bigskip": "\\space",
    // Text-mode-only symbols that scraped content uses inside math
    // (e.g. `$\textdollar 2.00$`). KaTeX defines these in text mode
    // alone, so map them to their math-mode equivalents.
    "\\textdollar": "\\$",
    "\\textunderscore": "\\_",
};

// Uppercase HTML tag names match `Element.nodeName` directly and avoid the
// Material Symbols icon-subset scanner mistaking `"script"`/`"style"` for icon names.
export const DEFAULT_IGNORED_TAGS: ReadonlySet<string> = new Set([
    "SCRIPT",
    "NOSCRIPT",
    "STYLE",
    "TEXTAREA",
    "PRE",
    "CODE",
    "OPTION",
]);

export const DEFAULT_IGNORED_CLASSES: readonly string[] = ["katex-ignore", "katex"];

export const MAX_MATH_EXPRESSION_LENGTH = 20_000;
export const MAX_MATH_BRACE_DEPTH = 80;
export const DEFAULT_MAX_EXPAND = 500;
export const DEFAULT_MAX_SIZE = 100;
export const DEFAULT_RENDER_BUDGET_MS = 250;
export const DEFAULT_CACHE_CAPACITY = 512;

const BEGIN_ENV_REGEX = /^\\begin\{/;
const MACRO_MUTATING_REGEX = /\\(?:g?def|e?x?def|let|futurelet|newcommand|renewcommand|providecommand|global)\b/;

function buildLeftDelimiterRegex(delimiters: readonly MathDelimiter[]): RegExp {
    const escaped = delimiters.map((d) => d.left.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&"));
    return new RegExp(`(${escaped.join("|")})`, "g");
}

const DEFAULT_LEFT_REGEX_SOURCE = buildLeftDelimiterRegex(KATEX_DELIMITERS).source;

/** True when the text contains TeX macro-defining commands whose effects can span expressions. */
export function hasMacroDefinition(text: string): boolean {
    return text.includes("\\") && MACRO_MUTATING_REGEX.test(text);
}

/**
 * Rejects extreme expression lengths or brace nesting depths before invoking
 * KaTeX so malformed or adversarial input cannot blow the JS call stack.
 */
export function isMathExpressionTooComplex(latex: string): boolean {
    if (latex.length > MAX_MATH_EXPRESSION_LENGTH) return true;
    let depth = 0;
    for (let i = 0; i < latex.length; i++) {
        const ch = latex[i];
        if (ch === "\\") {
            i++;
        } else if (ch === "{") {
            depth++;
            if (depth > MAX_MATH_BRACE_DEPTH) return true;
        } else if (ch === "}" && depth > 0) {
            depth--;
        }
    }
    return false;
}

function findEndOfMath(delimiter: string, text: string, startIndex: number): number {
    let index = startIndex;
    let braceLevel = 0;
    const delimLength = delimiter.length;

    while (index < text.length) {
        const ch = text[index];
        if (braceLevel <= 0 && text.slice(index, index + delimLength) === delimiter) {
            return index;
        }
        if (ch === "\\") {
            index++;
        } else if (ch === "{") {
            braceLevel++;
        } else if (ch === "}") {
            braceLevel--;
        }
        index++;
    }

    return -1;
}

/**
 * Splits a text string into alternating prose and math segments in linear time,
 * matching KaTeX `auto-render` delimiter and brace-depth semantics.
 */
export function splitAtDelimiters(
    text: string,
    delimiters: readonly MathDelimiter[] = KATEX_DELIMITERS,
): MathSegment[] {
    if (!text || delimiters.length === 0) {
        return text ? [{ type: "text", data: text }] : [];
    }

    const segments: MathSegment[] = [];
    const leftRegex =
        delimiters === KATEX_DELIMITERS
            ? new RegExp(DEFAULT_LEFT_REGEX_SOURCE, "g")
            : buildLeftDelimiterRegex(delimiters);

    let pos = 0;
    while (pos < text.length) {
        leftRegex.lastIndex = pos;
        const match = leftRegex.exec(text);
        if (!match) {
            segments.push({ type: "text", data: text.slice(pos) });
            break;
        }

        if (match.index > pos) {
            segments.push({ type: "text", data: text.slice(pos, match.index) });
        }

        const delim = delimiters.find((d) => text.startsWith(d.left, match.index));
        if (!delim) {
            segments.push({ type: "text", data: text.slice(match.index) });
            break;
        }

        const endIndex = findEndOfMath(delim.right, text, match.index + delim.left.length);
        if (endIndex === -1) {
            segments.push({ type: "text", data: text.slice(match.index) });
            break;
        }

        const rawEnd = endIndex + delim.right.length;
        const rawData = text.slice(match.index, rawEnd);
        const data = BEGIN_ENV_REGEX.test(rawData) ? rawData : text.slice(match.index + delim.left.length, endIndex);

        segments.push({
            type: "math",
            data,
            rawData,
            display: delim.display,
        });
        pos = rawEnd;
    }

    return segments;
}

/**
 * Bounded LRU cache storing rendered KaTeX HTML (`string`) and known failures
 * (`null`) so repeated passes never re-parse or re-throw on broken expressions.
 */
export class MathRenderCache {
    #entries = new Map<string, string | null>();
    readonly #capacity: number;

    constructor(capacity = DEFAULT_CACHE_CAPACITY) {
        this.#capacity = Math.max(1, capacity);
    }

    get size(): number {
        return this.#entries.size;
    }

    get(key: string): string | null | undefined {
        if (!this.#entries.has(key)) return undefined;
        const value = this.#entries.get(key)!;
        // Refresh recency for LRU ordering.
        this.#entries.delete(key);
        this.#entries.set(key, value);
        return value;
    }

    set(key: string, value: string | null): void {
        if (this.#entries.has(key)) {
            this.#entries.delete(key);
        } else if (this.#entries.size >= this.#capacity) {
            const oldest = this.#entries.keys().next().value;
            if (oldest !== undefined) this.#entries.delete(oldest);
        }
        this.#entries.set(key, value);
    }

    clear(): void {
        this.#entries.clear();
    }
}

export const sharedMathCache = new MathRenderCache();

export function renderMathExpression(
    latex: string,
    display: boolean,
    katex: KaTeXRenderer,
    macros: Record<string, unknown>,
    cache: MathRenderCache | null,
    cacheable: boolean,
): string | null {
    if (isMathExpressionTooComplex(latex)) return null;

    const cacheKey = cacheable && cache ? `${display ? "D" : "I"}:${latex}` : null;
    if (cacheKey && cache) {
        const cached = cache.get(cacheKey);
        if (cached !== undefined) return cached;
    }

    let html: string | null;
    try {
        html = katex.renderToString(latex, {
            displayMode: display,
            throwOnError: true,
            strict: false,
            maxExpand: DEFAULT_MAX_EXPAND,
            maxSize: DEFAULT_MAX_SIZE,
            macros,
        });
    } catch {
        html = null;
    }

    if (cacheKey && cache) {
        cache.set(cacheKey, html);
    }
    return html;
}

function hasIgnoredClass(element: Element, ignoredClasses: readonly string[]): boolean {
    if (element.classList) {
        for (const cls of ignoredClasses) {
            if (element.classList.contains(cls)) return true;
        }
        return false;
    }
    const rawClass = typeof element.className === "string" ? element.className : "";
    if (!rawClass) return false;
    const padded = ` ${rawClass} `;
    for (const cls of ignoredClasses) {
        if (padded.includes(` ${cls} `)) return true;
    }
    return false;
}

/**
 * Walks an element subtree and replaces delimited math spans with KaTeX HTML.
 * Never throws; any unparseable or overly complex expression falls back to raw
 * text without affecting neighboring expressions or locking up the page.
 */
export function renderMathInElementSafe(
    root: Element,
    katex: KaTeXRenderer,
    options: SafeRenderOptions = {},
): { completed: boolean } {
    const delimiters = options.delimiters ?? KATEX_DELIMITERS;
    const ignoredTags = options.ignoredTags ?? DEFAULT_IGNORED_TAGS;
    const ignoredClasses = options.ignoredClasses ?? DEFAULT_IGNORED_CLASSES;
    const cache = options.cache === undefined ? sharedMathCache : options.cache;
    const hasCustomMacros = options.macros !== undefined;
    const macros: Record<string, unknown> = { ...(options.macros ?? KATEX_BASE_MACROS) };
    const budgetMs = options.budgetMs ?? DEFAULT_RENDER_BUDGET_MS;
    const now = options.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
    const doc = root.ownerDocument;
    if (!doc) return { completed: true };

    const startTime = now();
    let macrosMutated = false;
    let budgetExceeded = budgetMs <= 0;

    const renderText = (text: string): DocumentFragment | null => {
        const segments = splitAtDelimiters(text, delimiters);
        if (segments.length === 0 || (segments.length === 1 && segments[0].type === "text")) {
            return null;
        }

        const fragment = doc.createDocumentFragment();
        for (const segment of segments) {
            if (segment.type === "text") {
                fragment.appendChild(doc.createTextNode(segment.data));
                continue;
            }

            if (budgetExceeded || now() - startTime >= budgetMs) {
                budgetExceeded = true;
                fragment.appendChild(doc.createTextNode(segment.rawData));
                continue;
            }

            const definesMacro = hasMacroDefinition(segment.data);
            const cacheable = !hasCustomMacros && !macrosMutated && !definesMacro;
            const html = renderMathExpression(segment.data, segment.display, katex, macros, cache, cacheable);
            if (definesMacro) macrosMutated = true;

            if (html !== null) {
                const span = doc.createElement("span");
                span.innerHTML = html;
                fragment.appendChild(span);
            } else {
                fragment.appendChild(doc.createTextNode(segment.rawData));
            }
        }
        return fragment;
    };

    const walk = (element: Element): void => {
        for (let i = 0; i < element.childNodes.length; i++) {
            const child = element.childNodes[i];
            if (child.nodeType === 3) {
                let text = child.textContent ?? "";
                let next = child.nextSibling;
                let extraTextNodes = 0;
                while (next && next.nodeType === 3) {
                    text += next.textContent ?? "";
                    next = next.nextSibling;
                    extraTextNodes++;
                }

                const rendered = renderText(text);
                if (rendered) {
                    for (let j = 0; j < extraTextNodes; j++) {
                        child.nextSibling?.remove();
                    }
                    i += rendered.childNodes.length - 1;
                    element.replaceChild(rendered, child);
                } else {
                    i += extraTextNodes;
                }
            } else if (child.nodeType === 1) {
                const childEl = child as Element;
                if (!ignoredTags.has(childEl.nodeName.toUpperCase()) && !hasIgnoredClass(childEl, ignoredClasses)) {
                    walk(childEl);
                }
            }
        }
    };

    walk(root);
    return { completed: !budgetExceeded };
}
