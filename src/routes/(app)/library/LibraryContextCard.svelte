<script lang="ts">
    import { slide } from "svelte/transition";
    import { Icon } from "#lib/components/icon/index.js";
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import { formatContextBlockRange, type TestContextBlock } from "#lib/test-bundles.js";
    import { cn } from "#lib/utils.js";

    type Props =
        | {
              mode: "inline";
              block: TestContextBlock;
              expanded: boolean;
              onToggle: () => void;
              class?: string;
          }
        | {
              mode: "summary";
              blocks: readonly TestContextBlock[];
              class?: string;
          };

    let props: Props = $props();

    let summaryExpanded = $state(false);
    let summarySignature = $derived(
        props.mode === "summary" ? props.blocks.map((b) => b.key).join(",") : "",
    );

    $effect(() => {
        void summarySignature;
        summaryExpanded = false;
    });

    function safeId(key: string): string {
        return `lib-ctx-${key.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    }

    let summaryTitle = $derived.by(() => {
        if (props.mode !== "summary") return "";
        if (props.blocks.length === 1) {
            return props.blocks[0].title
                ? `Round Context · ${props.blocks[0].title}`
                : "Round Context & Instructions";
        }
        return `Round Context & Instructions · ${props.blocks.length} sections`;
    });
</script>

{#if props.mode === "inline"}
    {const block = $derived(props.block)}
    {const bodyId = $derived(`${safeId(block.key)}-body`)}
    <section
        aria-label={block.title ?? "Round context"}
        class={cn(
            "w-full overflow-hidden rounded-xl border border-border/70 bg-surface-container-low/65 text-left shadow-xs",
            props.class,
        )}
    >
        <button
            type="button"
            onclick={props.onToggle}
            aria-expanded={props.expanded}
            aria-controls={bodyId}
            class="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-container/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 sm:px-4"
        >
            <div class="flex min-w-0 items-center gap-2">
                <Icon name="book_5" fontsize={16} class="shrink-0 text-primary-soft-foreground" />
                <span class="min-w-0 truncate text-xs font-semibold text-foreground sm:text-[13px]">
                    {block.title ?? "Round Context"}
                </span>
                <span
                    class="shrink-0 rounded-md bg-surface-container px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground"
                >
                    {formatContextBlockRange(block)}
                </span>
            </div>
            <div class="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                <span class="hidden sm:inline">{props.expanded ? "Hide" : "Show"}</span>
                <Icon name={props.expanded ? "expand_less" : "expand_more"} fontsize={18} class="shrink-0" />
            </div>
        </button>

        {#if props.expanded}
            <div
                id={bodyId}
                class="flex max-h-[26rem] flex-col gap-3 overflow-y-auto border-t border-border/50 px-3.5 py-3 sm:px-4"
            >
                <MathStatement
                    text={block.body}
                    format="markdown"
                    class="min-w-0 font-serif text-sm leading-relaxed text-foreground/95"
                />
            </div>
        {/if}
    </section>
{:else if props.blocks.length > 0}
    <section
        aria-label="Round context and instructions"
        class={cn(
            "w-full shrink-0 overflow-hidden rounded-xl border border-border/70 bg-surface-container-low/65 text-left shadow-xs",
            props.class,
        )}
    >
        <button
            type="button"
            onclick={() => {
                summaryExpanded = !summaryExpanded;
            }}
            aria-expanded={summaryExpanded}
            aria-controls="lib-ctx-summary-body"
            class="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-container/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40 sm:px-4"
        >
            <div class="flex min-w-0 items-center gap-2">
                <Icon name="book_5" fontsize={16} class="shrink-0 text-primary-soft-foreground" />
                <span class="min-w-0 truncate text-xs font-semibold text-foreground sm:text-[13px]">
                    {summaryTitle}
                </span>
                {#if props.blocks.length === 1}
                    <span
                        class="hidden shrink-0 rounded-md bg-surface-container px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground sm:inline-block"
                    >
                        {formatContextBlockRange(props.blocks[0])}
                    </span>
                {/if}
            </div>
            <div class="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                <span class="hidden sm:inline">{summaryExpanded ? "Hide" : "Show"}</span>
                <Icon name={summaryExpanded ? "expand_less" : "expand_more"} fontsize={18} class="shrink-0" />
            </div>
        </button>

        {#if summaryExpanded}
            <div
                id="lib-ctx-summary-body"
                class="flex max-h-[45vh] flex-col gap-3 overflow-y-auto border-t border-border/50 px-3.5 py-3 sm:px-4"
                transition:slide={{ duration: 150 }}
            >
                {#each props.blocks as block, idx (block.key)}
                    <div class={cn("flex flex-col gap-1.5", idx > 0 && "border-t border-border/40 pt-3")}>
                        {#if props.blocks.length > 1 || block.title}
                            <div class="flex items-center justify-between gap-2">
                                <h3 class="text-xs font-semibold text-foreground/95">
                                    {block.title ?? `Section ${idx + 1}`}
                                </h3>
                                <span class="shrink-0 font-mono text-[10px] text-muted-foreground">
                                    {formatContextBlockRange(block)}
                                </span>
                            </div>
                        {/if}
                        <MathStatement
                            text={block.body}
                            format="markdown"
                            class="min-w-0 font-serif text-sm leading-relaxed text-foreground/95"
                        />
                    </div>
                {/each}
            </div>
        {/if}
    </section>
{/if}
