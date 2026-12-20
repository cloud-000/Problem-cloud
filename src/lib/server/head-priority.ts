const MODULEPRELOAD_RE = /<link\b[^>]*\brel="modulepreload"[^>]*>/g;
const IMMUTABLE_STYLESHEET_RE =
    /<link\b(?![^>]*\bdisabled\b)[^>]*\bhref="[^"]*\/_app\/immutable\/[^"]+\.css"[^>]*\brel="stylesheet"[^>]*>|<link\b(?![^>]*\bdisabled\b)[^>]*\brel="stylesheet"[^>]*\bhref="[^"]*\/_app\/immutable\/[^"]+\.css"[^>]*>/g;

function withFetchPriority(tag: string, priority: "high" | "low"): string {
    if (/\bfetchpriority=/.test(tag)) return tag;
    return tag.replace(/\s*\/?>$/, (end) => ` fetchpriority="${priority}"${end}`);
}

/**
 * Place SvelteKit's render-blocking immutable stylesheets ahead of
 * `modulepreload` scripts in `<head>` and mark priority explicitly.
 *
 * By default SvelteKit emits dozens of `<link rel="modulepreload">` tags before
 * `<link rel="stylesheet">`. Over HTTP/2 on mobile links those JS streams share
 * bandwidth with the stylesheet and push First Contentful Paint past 2.5s.
 */
export function prioritizeHeadStylesheets(html: string): string {
    const headEnd = html.indexOf("</head>");
    if (headEnd === -1) return html;

    const head = html.slice(0, headEnd);
    const firstPreloadIdx = head.search(MODULEPRELOAD_RE);
    if (firstPreloadIdx === -1) {
        const updatedHead = head.replace(IMMUTABLE_STYLESHEET_RE, (tag) =>
            withFetchPriority(tag, "high"),
        );
        return updatedHead + html.slice(headEnd);
    }

    const stylesheets: string[] = [];
    const withoutStylesheets = head.replace(IMMUTABLE_STYLESHEET_RE, (tag) => {
        stylesheets.push(withFetchPriority(tag, "high"));
        return "";
    });

    if (stylesheets.length === 0) {
        const updatedHead = head.replace(MODULEPRELOAD_RE, (tag) =>
            withFetchPriority(tag, "low"),
        );
        return updatedHead + html.slice(headEnd);
    }

    const loweredPreloads = withoutStylesheets.replace(MODULEPRELOAD_RE, (tag) =>
        withFetchPriority(tag, "low"),
    );

    const insertAt = loweredPreloads.search(MODULEPRELOAD_RE);
    if (insertAt === -1) return html;

    const reorderedHead =
        loweredPreloads.slice(0, insertAt) +
        stylesheets.join("\n\t\t") +
        "\n\t\t" +
        loweredPreloads.slice(insertAt);

    return reorderedHead + html.slice(headEnd);
}
