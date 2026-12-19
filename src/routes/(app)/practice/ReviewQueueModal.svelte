<script lang="ts">
    import { resolve } from "$app/paths";
    import { Icon } from "#lib/components/icon/index.js";
    import PracticeSheet from "./PracticeSheet.svelte";

    export type ReviewQueueItem = {
        problemId: number;
        canonicalId: number;
        sourceLabel: string;
        isDue: boolean;
        dueLabel: string;
    };

    let {
        open = $bindable(false),
        anchorEl = null,
        items,
        loading = false,
        onRetryProblem,
        onViewProblem,
    }: {
        open?: boolean;
        anchorEl?: HTMLElement | null;
        items: readonly ReviewQueueItem[];
        loading?: boolean;
        onRetryProblem: (problemId: number) => void;
        onViewProblem: (problemId: number) => void;
    } = $props();

    let dueItems = $derived(items.filter((i) => i.isDue));
    let upcomingItems = $derived(items.filter((i) => !i.isDue));
</script>

<PracticeSheet bind:open title="Review" align="right" {anchorEl} widthPx={392}>
    <div class="flex flex-col gap-3">
        <p class="text-[13px] md:text-xs leading-relaxed text-muted-foreground">
            Try again with your previous work hidden. A first-try solve without help clears the retry.
        </p>

        {#if loading && items.length === 0}
            <p class="py-6 text-center text-sm md:text-xs text-muted-foreground">
                Loading review queue…
            </p>
        {:else if items.length === 0}
            <p class="py-6 text-center text-sm md:text-xs text-muted-foreground">
                No retries scheduled.
            </p>
        {:else}
            {#if dueItems.length > 0}
                <div class="flex flex-col gap-1">
                    {#each dueItems as item (item.canonicalId)}
                        <button
                            type="button"
                            onclick={() => {
                                open = false;
                                onRetryProblem(item.problemId);
                            }}
                            class="flex min-h-13 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl md:rounded-lg px-3.5 md:px-3 py-3 md:py-2.5 text-left text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        >
                            <div class="min-w-0 flex-1">
                                <div class="truncate text-[15px] md:text-sm font-medium">{item.sourceLabel}</div>
                                <p class="text-[13px] md:text-xs text-primary-soft-foreground">{item.dueLabel}</p>
                            </div>
                            <span class="inline-flex shrink-0 items-center gap-1 text-[13px] md:text-xs font-medium text-primary-soft-foreground">
                                Retry
                                <Icon name="arrow_forward" fontsize={16} />
                            </span>
                        </button>
                    {/each}
                </div>
            {/if}

            {#if upcomingItems.length > 0}
                <div class="flex flex-col gap-1 border-t border-border/60 pt-2">
                    <h3 class="px-2 pb-1 text-xs md:text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                        Upcoming
                    </h3>
                    {#each upcomingItems as item (item.canonicalId)}
                        <button
                            type="button"
                            onclick={() => {
                                open = false;
                                onViewProblem(item.problemId);
                            }}
                            class="flex min-h-12 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl md:rounded-lg px-3.5 md:px-3 py-2.5 md:py-2 text-left text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        >
                            <div class="min-w-0 flex-1">
                                <div class="truncate text-[15px] md:text-sm font-medium">{item.sourceLabel}</div>
                                <p class="text-[13px] md:text-xs text-muted-foreground">{item.dueLabel}</p>
                            </div>
                            <span class="shrink-0 text-[13px] md:text-xs text-muted-foreground">View</span>
                        </button>
                    {/each}
                </div>
            {/if}
        {/if}

        <div class="border-t border-border/60 pt-2">
            <a
                href={resolve("progress?view=review")}
                onclick={() => {
                    open = false;
                }}
                class="flex min-h-11 md:min-h-0 items-center justify-between rounded-lg px-2.5 md:px-2 py-2.5 md:py-2 text-sm md:text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
                <span>Open full Review workspace</span>
                <Icon name="arrow_forward" fontsize={16} />
            </a>
        </div>
    </div>
</PracticeSheet>
