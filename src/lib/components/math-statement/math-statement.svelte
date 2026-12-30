<script module lang="ts">
    import { parseMathStatement, segmentStatement, type StatementSegment } from "#lib/utils/math-parser.js";
    import { parseMarkdown } from "#lib/utils/markdown.js";

    const SEGMENT_CACHE_LIMIT = 256;
    const segmentCache = new Map<string, StatementSegment[]>();

    function getCachedSegments(text: string, format: "bbcode" | "markdown"): StatementSegment[] {
        const key = `${format}\0${text}`;
        const hit = segmentCache.get(key);
        if (hit) {
            // Refresh LRU order.
            segmentCache.delete(key);
            segmentCache.set(key, hit);
            return hit;
        }
        const parsed = segmentStatement(format === "markdown" ? parseMarkdown(text) : parseMathStatement(text));
        // Skip caching very short/mid-stream rapidly growing markdown strings only? No, LRU bounds memory at 256 entries.
        if (segmentCache.size >= SEGMENT_CACHE_LIMIT) {
            const oldest = segmentCache.keys().next().value;
            if (oldest !== undefined) segmentCache.delete(oldest);
        }
        segmentCache.set(key, parsed);
        return parsed;
    }
</script>

<script lang="ts">
    import LaTeX from "#lib/components/LaTeX.svelte";
    import { Figure } from "#lib/components/figure/index.js";
    import { cn } from "#lib/utils.js";

    let {
        text = "",
        format = "bbcode",
        class: className = "",
    }: {
        text?: string;
        /**
         * Which dialect `text` is written in. `bbcode` is the authored-statement
         * dialect and the default, so every existing call site is unaffected;
         * `markdown` is model-authored prose, which needs block structure
         * (see `#lib/utils/markdown.ts`).
         */
        format?: "bbcode" | "markdown";
        class?: string;
    } = $props();

    // Split the statement into inline-markup runs (rendered via <LaTeX>) and
    // interactive images (rendered via <Figure>) sitting between them.
    // Memoized via LRU so VirtualList recycling and problem navigation skip
    // repeated regex parsing.
    let segments = $derived(getCachedSegments(text, format));
</script>

<div class={cn("min-w-0 max-w-full", className)}>
    {#each segments as segment, i (i)}
        {#if segment.kind === "asy"}
            <Figure
                imageSrc={segment.imageSrc}
                code={segment.code}
                alt="Asymptote diagram"
                width={segment.width}
                height={segment.height}
            />
        {:else if segment.kind === "img"}
            <Figure imageSrc={segment.src} alt={segment.alt} width={segment.width} height={segment.height} />
        {:else}
            <!-- `pc-md` styles the block markup only markdown produces. Passing
                 `html` directly lets <LaTeX> skip the hidden source div,
                 double SSR markup, and MutationObserver overhead. -->
            <LaTeX class={format === "markdown" ? "pc-md" : "pc-statement"} html={segment.html} />
        {/if}
    {/each}
</div>
