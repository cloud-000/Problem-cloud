import type { CatalogTag } from "#lib/tags.js";

/** Topic dot classes mapped to the app's semantic subject color variables. */
export function topicDotClass(topic: string | null | undefined): string {
    switch (topic) {
        case "A":
            return "bg-algebra";
        case "C":
            return "bg-combinatorics";
        case "G":
            return "bg-geometry";
        case "N":
            return "bg-number-theory";
        case "K":
            return "bg-primary";
        default:
            return "bg-muted-foreground/60";
    }
}

/** Rank catalog tags by prefix match first, then frequency and alphabetical order. */
export function filterAndRankTags(list: readonly CatalogTag[], query: string): CatalogTag[] {
    if (!query) return [...list];
    return list
        .filter((item) => item.label.toLowerCase().includes(query) || item.slug.toLowerCase().includes(query))
        .sort((a, b) => {
            const aStarts = a.label.toLowerCase().startsWith(query) || a.slug.toLowerCase().startsWith(query);
            const bStarts = b.label.toLowerCase().startsWith(query) || b.slug.toLowerCase().startsWith(query);
            if (aStarts !== bStarts) return aStarts ? -1 : 1;
            return b.count - a.count || a.label.localeCompare(b.label);
        });
}
