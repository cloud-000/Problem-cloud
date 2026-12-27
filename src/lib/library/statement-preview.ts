import { formatProblemText } from "#lib/utils.js";

/**
 * Produce a clean single-line plain-text preview from a raw LaTeX/BBCode
 * problem statement for scannable compact catalog rows.
 */
export function statementPreviewText(raw: string | null | undefined, maxLength = 150): string {
    if (!raw) return "";
    let text = formatProblemText(raw, true);

    // Strip Asymptote diagrams, markdown image embeds, and code blocks cleanly.
    text = text.replace(/\[asy\][\s\S]*?\[\/asy\]/gi, " [diagram] ");
    text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " [diagram] ");
    text = text.replace(/\[code\][\s\S]*?\[\/code\]/gi, " ");
    // Strip BBCode, HTML, markdown heading markers, and bold wrappers while keeping inner text.
    text = text.replace(
        /\[\/?(?:b|i|u|s|center|url(?:=[^\]]*)?|img|color(?:=[^\]]*)?|size(?:=[^\]]*)?|quote|list|\*)\]/gi,
        " ",
    );
    text = text.replace(/<[^>]+>/g, " ");
    text = text.replace(/^\s*#{1,6}\s+/gm, "");
    text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
    // Convert common LaTeX wrappers & operators into legible plain text.
    // Note: use (?![a-zA-Z]) instead of \b because "_" is a word char in JS regex (e.g. \omega_1).
    text = text.replace(/\\(?:begin|end)\{[^}]+\}/g, " ");
    text = text.replace(
        /\\(?:textbf|textit|text|mathrm|mathbf|mathcal|mathbb|mathfrak|mathscr|operatorname|emph|overline|underline|widehat|hat|vec|bar|tilde)\{([^{}]*)\}/g,
        "$1",
    );
    text = text.replace(/\\(?:dfrac|tfrac|frac)\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)");
    text = text.replace(/\\(?:dbinom|tbinom|binom)\{([^{}]+)\}\{([^{}]+)\}/g, "C($1,$2)");
    text = text.replace(/\\sqrt\{([^{}]+)\}/g, "√($1)");
    text = text.replace(
        /\\(log|ln|sin|cos|tan|sec|csc|cot|arcsin|arccos|arctan|gcd|lcm|max|min|det|lim|mod|pmod)(?![a-zA-Z])/g,
        "$1",
    );
    text = text.replace(/\\(?:cdot|times)(?![a-zA-Z])/g, "×");
    text = text.replace(/\\pm(?![a-zA-Z])/g, "±");
    text = text.replace(/\\le(?:q)?(?![a-zA-Z])/g, "≤");
    text = text.replace(/\\ge(?:q)?(?![a-zA-Z])/g, "≥");
    text = text.replace(/\\ne(?:q)?(?![a-zA-Z])/g, "≠");
    text = text.replace(/\\infty(?![a-zA-Z])/g, "∞");
    text = text.replace(/\\ell(?![a-zA-Z])/g, "ℓ");
    text = text.replace(/\\pi(?![a-zA-Z])/g, "π");
    text = text.replace(/\\theta(?![a-zA-Z])/g, "θ");
    text = text.replace(/\\alpha(?![a-zA-Z])/g, "α");
    text = text.replace(/\\beta(?![a-zA-Z])/g, "β");
    text = text.replace(/\\gamma(?![a-zA-Z])/g, "γ");
    text = text.replace(/\\Gamma(?![a-zA-Z])/g, "Γ");
    text = text.replace(/\\delta(?![a-zA-Z])/g, "δ");
    text = text.replace(/\\Delta(?![a-zA-Z])/g, "Δ");
    text = text.replace(/\\(?:epsilon|varepsilon)(?![a-zA-Z])/g, "ε");
    text = text.replace(/\\lambda(?![a-zA-Z])/g, "λ");
    text = text.replace(/\\mu(?![a-zA-Z])/g, "μ");
    text = text.replace(/\\sigma(?![a-zA-Z])/g, "σ");
    text = text.replace(/\\(?:phi|varphi)(?![a-zA-Z])/g, "φ");
    text = text.replace(/\\psi(?![a-zA-Z])/g, "ψ");
    text = text.replace(/\\omega(?![a-zA-Z])/g, "ω");
    text = text.replace(/\\Omega(?![a-zA-Z])/g, "Ω");
    text = text.replace(/\\angle(?![a-zA-Z])/g, "∠");
    text = text.replace(/\\triangle(?![a-zA-Z])/g, "△");
    text = text.replace(/\^\s*\{\s*\\circ\s*\}|\^\s*\\circ(?![a-zA-Z])|\\circ(?![a-zA-Z])/g, "°");
    text = text.replace(/\\(?:ldots|cdots|dots)(?![a-zA-Z])/g, "…");
    text = text.replace(/\\(?:left|right|quad|qquad|hspace\{[^}]*\}|vspace\{[^}]*\}|,|;|!)/g, " ");
    text = text.replace(/\\\$/g, "\u0000DOLLAR\u0000");
    text = text.replace(/\$\$/g, " ");
    text = text.replace(/\$/g, "");
    text = text.replace(/\\([%&#_{}])/g, "$1");
    text = text.replace(/\\[a-zA-Z]+/g, " ");
    text = text.replace(/[{}]/g, "");
    text = text.replace(/\u0000DOLLAR\u0000/g, "$");
    text = text.replace(/\s+/g, " ").trim();

    if (text.length <= maxLength) return text;
    const clipped = text.slice(0, maxLength - 1).replace(/\s+\S*$/, "");
    return `${clipped || text.slice(0, maxLength - 1)}…`;
}
