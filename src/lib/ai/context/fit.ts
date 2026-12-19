/**
 * LaTeX-safe text truncation.
 *
 * Keeps math expressions intact by choosing a cut boundary outside supported
 * `$ ... $`, `$$ ... $$`, `\(...\)`, and `\[...\]` delimiters.
 */

function isEscaped(text: string, index: number): boolean {
    let slashes = 0;
    for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1) {
        slashes += 1;
    }
    return slashes % 2 === 1;
}

/** Finds a prefix boundary outside supported LaTeX delimiters. */
function safePrefixLength(text: string, limit: number): number {
    let math: "$" | "$$" | "\\(" | "\\[" | null = null;
    let lastOutside = 0;
    let lastNatural = 0;
    let index = 0;

    while (index < Math.min(limit, text.length)) {
        if (math === null) {
            if (text.startsWith("$$", index) && !isEscaped(text, index)) {
                math = "$$";
                index += 2;
                continue;
            }
            if (text[index] === "$" && !isEscaped(text, index)) {
                math = "$";
                index += 1;
                continue;
            }
            if (
                (text.startsWith("\\(", index) || text.startsWith("\\[", index)) &&
                !isEscaped(text, index)
            ) {
                math = text.slice(index, index + 2) as "\\(" | "\\[";
                index += 2;
                continue;
            }

            index += 1;
            lastOutside = index;
            if (/\s|[.!?;:,]/.test(text[index - 1] ?? "")) lastNatural = index;
            continue;
        }

        const closing = math === "\\(" ? "\\)" : math === "\\[" ? "\\]" : math;
        if (text.startsWith(closing, index) && !isEscaped(text, index)) {
            index += closing.length;
            math = null;
            lastOutside = index;
            lastNatural = index;
            continue;
        }
        index += 1;
    }

    const naturalEnough = lastNatural >= Math.floor(limit * 0.6);
    return naturalEnough ? lastNatural : lastOutside;
}

/** Truncates text to `maxChars` without splitting a LaTeX span, appending `marker` if shortened. */
export function truncate(text: string, maxChars: number, marker = "…"): string {
    if (text.length <= maxChars) return text;
    const suffix = `\n${marker}`;
    if (maxChars < suffix.length) return "";
    const cut = safePrefixLength(text, maxChars - suffix.length);
    const prefix = text.slice(0, cut).trimEnd();
    return prefix ? `${prefix}${suffix}` : marker;
}
