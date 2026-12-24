/**
 * Clean copy-tex support for drag-selecting rendered KaTeX math.
 *
 * Without this handler, copying a browser selection that crosses rendered KaTeX
 * elements copies both the hidden MathML tree and the visual HTML tree (producing
 * garbled duplicates like `x2x^2`). Intercepting `copy` only when the selection
 * intersects KaTeX replaces each rendered formula with its source TeX from
 * `<annotation encoding="application/x-tex">`, wrapped in `$...$` / `$$...$$`.
 */

const BEGIN_ENV_REGEX = /^\\begin\{/;

const PARAGRAPH_BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "UL", "OL", "TABLE"]);
const LINE_BLOCK_TAGS = new Set(["DIV", "LI", "TR", "SECTION", "ARTICLE", "HEADER", "FOOTER"]);
const IGNORED_TAGS = new Set(["SCRIPT", "STYLE"]);

/**
 * Formats a raw TeX annotation string with inline (`$...$`) or display (`$$...$$`)
 * delimiters. Top-level `\begin{...}` environments are left unwrapped since they
 * are already self-delimited in both LaTeX and KaTeX.
 */
export function formatCopiedTeX(tex: string, display: boolean): string {
    const trimmed = tex.trim();
    if (!trimmed) return "";
    if (BEGIN_ENV_REGEX.test(trimmed)) return trimmed;
    return display ? `$$${trimmed}$$` : `$${trimmed}$`;
}

function closestElement(node: Node | null): Element | null {
    if (!node) return null;
    if (node.nodeType === 1) return node as Element;
    return node.parentElement ?? null;
}

/**
 * Returns the outermost KaTeX container (`.katex-display` or `.katex`) enclosing
 * `node`, or `null` if `node` is outside rendered math.
 */
export function closestKatex(node: Node | null): Element | null {
    const el = closestElement(node);
    if (!el || typeof el.closest !== "function") return null;
    return el.closest(".katex-display") ?? el.closest(".katex");
}

function isDisplayMath(mathml: Element): boolean {
    if (typeof mathml.closest === "function" && mathml.closest(".katex-display")) {
        return true;
    }
    const mathEl = mathml.querySelector("math");
    return mathEl?.getAttribute("display") === "block";
}

/**
 * Mutates `root` in place, replacing every rendered KaTeX expression with a text
 * node containing its `$...$` / `$$...$$` TeX source and stripping `.katex-html`
 * visual duplicates. Returns `true` if any KaTeX node was replaced.
 */
export function replaceKaTeXWithTeX(root: ParentNode, doc: Document): boolean {
    let replaced = false;

    const mathmls = Array.from(root.querySelectorAll(".katex-mathml"));
    for (const mathml of mathmls) {
        const annotation = mathml.querySelector('annotation[encoding="application/x-tex"]');
        const rawTex = annotation?.textContent ?? "";
        const formatted = formatCopiedTeX(rawTex, isDisplayMath(mathml));
        const wrapper = closestKatex(mathml) ?? mathml;

        if (!wrapper.parentNode) continue;
        if (formatted) {
            wrapper.parentNode.replaceChild(doc.createTextNode(formatted), wrapper);
        } else {
            wrapper.parentNode.removeChild(wrapper);
        }
        replaced = true;
    }

    // Defensively strip any orphaned visual KaTeX spans if a selection fragment
    // somehow captured `.katex-html` without `.katex-mathml`.
    const leftoverHtml = Array.from(root.querySelectorAll(".katex-html"));
    for (const el of leftoverHtml) {
        el.parentNode?.removeChild(el);
        replaced = true;
    }

    return replaced;
}

function isBlockElement(node: Node): { kind: "paragraph" | "line" } | null {
    if (node.nodeType !== 1) return null;
    const tag = node.nodeName.toUpperCase();
    if (PARAGRAPH_BLOCK_TAGS.has(tag)) return { kind: "paragraph" };
    if (LINE_BLOCK_TAGS.has(tag)) return { kind: "line" };
    return null;
}

function serializeChildren(parent: Node): string {
    const pieces: Array<{ text: string; block: "paragraph" | "line" | null }> = [];

    for (const child of Array.from(parent.childNodes)) {
        const block = isBlockElement(child);
        const text = serializeNode(child);
        if (text === "") continue;
        pieces.push({ text, block: block?.kind ?? null });
    }

    let out = "";
    let prevBlock: "paragraph" | "line" | null = null;

    for (let i = 0; i < pieces.length; i++) {
        const piece = pieces[i];
        if (i > 0) {
            const sep =
                piece.block === "paragraph" || prevBlock === "paragraph"
                    ? "\n\n"
                    : piece.block === "line" || prevBlock === "line"
                      ? "\n"
                      : "";
            if (sep) {
                if (sep === "\n\n") {
                    if (!out.endsWith("\n\n")) {
                        out += out.endsWith("\n") ? "\n" : "\n\n";
                    }
                } else if (!out.endsWith("\n")) {
                    out += "\n";
                }
            }
        }
        out += piece.text;
        prevBlock = piece.block;
    }

    return out;
}

function serializeNode(node: Node): string {
    if (node.nodeType === 3) {
        return node.textContent ?? "";
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) {
        return "";
    }
    if (node.nodeType === 1) {
        const tag = node.nodeName.toUpperCase();
        if (IGNORED_TAGS.has(tag)) return "";
        if (tag === "BR") return "\n";
        if (tag === "HR") return "\n---\n";
        if (tag === "TR") {
            const cells: string[] = [];
            for (const child of Array.from(node.childNodes)) {
                if (child.nodeType === 1) {
                    const cellTag = child.nodeName.toUpperCase();
                    if (cellTag === "TD" || cellTag === "TH") {
                        cells.push(serializeChildren(child).trim());
                    }
                }
            }
            if (cells.length > 0) return cells.join("\t");
        }
    }
    return serializeChildren(node);
}

/**
 * Serializes a transformed selection fragment to plain text while preserving
 * `<br>` line breaks, paragraph spacing, and table cell tabs.
 */
export function fragmentToPlainText(fragment: Node): string {
    return serializeNode(fragment);
}

function isEditableTarget(target: EventTarget | null): boolean {
    if (!target || typeof target !== "object" || !("nodeType" in target)) return false;
    const node = target as Node;
    const el = closestElement(node);
    if (!el) return false;
    const tag = el.nodeName.toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA") return true;
    return Boolean((el as HTMLElement).isContentEditable);
}

/**
 * `copy` event handler that rewrites selections intersecting KaTeX math into
 * clean `$...$` / `$$...$$` LaTeX. Selections with no KaTeX math are left
 * untouched so native browser copying behaves normally.
 */
export function handleKaTeXCopyEvent(event: ClipboardEvent): void {
    if (!event.clipboardData) return;
    if (isEditableTarget(event.target)) return;
    if (typeof window === "undefined" || typeof document === "undefined") return;

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

    const combined = document.createDocumentFragment();
    let hasKatex = false;

    for (let i = 0; i < selection.rangeCount; i++) {
        const range = selection.getRangeAt(i);
        if (range.collapsed) continue;

        const clonedRange = range.cloneRange();
        const startKatex = closestKatex(clonedRange.startContainer);
        if (startKatex) {
            clonedRange.setStartBefore(startKatex);
        }
        const endKatex = closestKatex(clonedRange.endContainer);
        if (endKatex) {
            clonedRange.setEndAfter(endKatex);
        }

        const fragment = clonedRange.cloneContents();
        if (startKatex || endKatex || fragment.querySelector(".katex-mathml, .katex, .katex-html")) {
            hasKatex = true;
        }
        combined.appendChild(fragment);
    }

    if (!hasKatex) return;

    const didReplace = replaceKaTeXWithTeX(combined, document);
    if (!didReplace) return;

    const plainText = fragmentToPlainText(combined);
    event.clipboardData.setData("text/plain", plainText);

    const htmlContainer = document.createElement("div");
    htmlContainer.appendChild(combined.cloneNode(true));
    event.clipboardData.setData("text/html", htmlContainer.innerHTML);

    event.preventDefault();
}

let installed = false;

/**
 * Installs a single document-level `copy` listener for KaTeX selections.
 * Safe to call repeatedly across `<LaTeX>` mounts.
 */
export function installKaTeXCopyHandler(): void {
    if (installed || typeof document === "undefined") return;
    document.addEventListener("copy", handleKaTeXCopyEvent);
    installed = true;
}
