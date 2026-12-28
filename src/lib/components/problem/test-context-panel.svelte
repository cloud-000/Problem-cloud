<script lang="ts">
    import { slide } from "svelte/transition";
    import { Icon } from "#lib/components/icon/index.js";
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import { activeContextBlocksForProblem, type TestContextBlock } from "#lib/test-bundles.js";
    import { cn } from "#lib/utils.js";

    type Props = {
        blocks: readonly TestContextBlock[];
        /** 0-based `problems.n` for the currently viewed problem. */
        problemN: number;
        /** Optional `problems.bundle_key` to prevent non-contiguous bundle preambles leaking. */
        problemBundleKey?: string | null;
        class?: string;
    };

    let { blocks, problemN, problemBundleKey = null, class: className = "" }: Props = $props();

    let active = $derived(activeContextBlocksForProblem(blocks, problemN, problemBundleKey));
    let hasNew = $derived(active.newlyIntroduced.length > 0);
    let hasEarlier = $derived(active.earlier.length > 0);
    let panelUid = $derived(
        `ctx-${problemN}-${(active.allActive[0]?.key ?? "none").replace(/[^a-zA-Z0-9_-]/g, "")}`,
    );

    let expanded = $state(false);
    let earlierExpanded = $state(false);

    let activeSignature = $derived(
        `${problemN}:${active.newlyIntroduced.map((b) => b.key).join(",")}:${active.earlier.map((b) => b.key).join(",")}`,
    );

    $effect(() => {
        void activeSignature;
        // Auto-expand when a new section starts at the current problem; start compact
        // when only earlier cumulative sections apply so the problem stays above the fold.
        expanded = active.newlyIntroduced.length > 0;
        earlierExpanded = false;
    });

    function formatRange(block: TestContextBlock): string {
        if (block.applies_to_n != null) {
            return block.applies_to_n === block.applies_from_n
                ? `#${block.applies_from_n + 1}`
                : `#${block.applies_from_n + 1}–#${block.applies_to_n + 1}`;
        }
        return `From #${block.applies_from_n + 1}`;
    }

    let primaryTitle = $derived.by(() => {
        if (hasNew) {
            const first = active.newlyIntroduced[0];
            if (active.newlyIntroduced.length === 1) {
                return first.title ?? "Round Context";
            }
            return first.title ? `${first.title} (+${active.newlyIntroduced.length - 1})` : "Round Context";
        }
        if (active.earlier.length === 1 && active.earlier[0].title) {
            return `Round Reference · ${active.earlier[0].title}`;
        }
        const n = active.earlier.length;
        return `Round Reference · ${n} ${n === 1 ? "section" : "sections"}`;
    });
</script>

{#if active.allActive.length > 0}
    <section
        aria-label="Round context"
        class={cn(
            "w-full shrink-0 overflow-hidden rounded-xl border border-border/60 bg-surface-container-low/60 text-left",
            className,
        )}
    >
        <button
            type="button"
            onclick={() => {
                expanded = !expanded;
            }}
            aria-expanded={expanded}
            aria-controls={`${panelUid}-body`}
            class="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-container/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40"
        >
            <div class="flex min-w-0 items-center gap-2">
                <Icon name="book_5" fontsize={16} class="shrink-0 text-primary-soft-foreground" />
                <span class="min-w-0 truncate text-xs font-semibold text-foreground">
                    {primaryTitle}
                </span>
                {#if hasNew && active.newlyIntroduced.length === 1}
                    <span
                        class="hidden shrink-0 rounded-md bg-surface-container px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground sm:inline-block"
                    >
                        {formatRange(active.newlyIntroduced[0])}
                    </span>
                {/if}
            </div>
            <div class="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                <span class="hidden sm:inline">{expanded ? "Hide" : "Show"}</span>
                <Icon name={expanded ? "expand_less" : "expand_more"} fontsize={18} class="shrink-0" />
            </div>
        </button>

        {#if expanded}
            <div
                id={`${panelUid}-body`}
                class="flex max-h-[45vh] flex-col gap-3 overflow-y-auto border-t border-border/50 px-3.5 py-3"
                transition:slide={{ duration: 150 }}
            >
                {#if hasNew}
                    {#each active.newlyIntroduced as block (block.key)}
                        <div class="flex flex-col gap-1.5">
                            {#if active.newlyIntroduced.length > 1 && block.title}
                                <div class="flex items-center justify-between gap-2">
                                    <h3 class="text-xs font-semibold text-foreground">{block.title}</h3>
                                    <span class="font-mono text-[10px] text-muted-foreground">
                                        {formatRange(block)}
                                    </span>
                                </div>
                            {/if}
                            <MathStatement
                                text={block.body}
                                format="markdown"
                                class="min-w-0 text-sm leading-relaxed font-serif text-foreground/95"
                            />
                        </div>
                    {/each}

                    {#if hasEarlier}
                        <div class="border-t border-border/50 pt-2.5">
                            <button
                                type="button"
                                onclick={() => {
                                    earlierExpanded = !earlierExpanded;
                                }}
                                aria-expanded={earlierExpanded}
                                aria-controls={`${panelUid}-earlier`}
                                class="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 -ml-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-surface-container hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                            >
                                <Icon
                                    name={earlierExpanded ? "expand_less" : "expand_more"}
                                    fontsize={16}
                                    class="shrink-0"
                                />
                                <span>
                                    Earlier round reference · {active.earlier.length}
                                    {active.earlier.length === 1 ? "section" : "sections"}
                                </span>
                            </button>

                            {#if earlierExpanded}
                                <div
                                    id={`${panelUid}-earlier`}
                                    class="mt-2.5 flex flex-col gap-3 border-l-2 border-border/70 pl-3"
                                    transition:slide={{ duration: 140 }}
                                >
                                    {#each active.earlier as block (block.key)}
                                        <div class="flex flex-col gap-1">
                                            <div class="flex items-center justify-between gap-2">
                                                <h4 class="text-xs font-semibold text-foreground/90">
                                                    {block.title ?? "Earlier Context"}
                                                </h4>
                                                <span class="font-mono text-[10px] text-muted-foreground">
                                                    {formatRange(block)}
                                                </span>
                                            </div>
                                            <MathStatement
                                                text={block.body}
                                                format="markdown"
                                                class="min-w-0 text-sm leading-relaxed font-serif text-foreground/90"
                                            />
                                        </div>
                                    {/each}
                                </div>
                            {/if}
                        </div>
                    {/if}
                {:else}
                    {#each active.earlier as block, idx (block.key)}
                        <div class={cn("flex flex-col gap-1.5", idx > 0 && "border-t border-border/40 pt-2.5")}>
                            {#if active.earlier.length > 1 || block.title}
                                <div class="flex items-center justify-between gap-2">
                                    <h3 class="text-xs font-semibold text-foreground/95">
                                        {block.title ?? `Section ${idx + 1}`}
                                    </h3>
                                    <span class="font-mono text-[10px] text-muted-foreground">
                                        {formatRange(block)}
                                    </span>
                                </div>
                            {/if}
                            <MathStatement
                                text={block.body}
                                format="markdown"
                                class="min-w-0 text-sm leading-relaxed font-serif text-foreground/95"
                            />
                        </div>
                    {/each}
                {/if}
            </div>
        {/if}
    </section>
{/if}
