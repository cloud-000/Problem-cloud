<script lang="ts">
    import { resolve } from "$app/paths";
    import { Icon } from "#lib/components/icon/index.js";
    import { cn } from "#lib/utils.js";
    import PracticeSheet from "./PracticeSheet.svelte";

    export type ReviewQueueItem = {
        problemId: number;
        canonicalId: number;
        sourceLabel: string;
        isDue: boolean;
        dueLabel: string;
    };

    type ReviewTab = "due" | "upcoming";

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

    let activeTab = $state<ReviewTab>("due");

    let wasOpen = false;
    $effect(() => {
        if (open && !wasOpen) {
            activeTab =
                dueItems.length === 0 && upcomingItems.length > 0 ? "upcoming" : "due";
        }
        wasOpen = open;
    });

    function compactTiming(dueLabel: string): string {
        const trimmed = dueLabel.replace(/^(?:Retry|Re-solve)\s+/i, "").trim();
        if (!trimmed) return dueLabel;
        return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
    }
</script>

{#snippet sheetSubheader()}
    <div
        class="grid w-full grid-cols-2 gap-0.5 rounded-lg bg-muted p-1"
        role="tablist"
        aria-label="Review queue views"
    >
        {#each [
            { id: "due" as const, label: "Due", count: dueItems.length },
            { id: "upcoming" as const, label: "Upcoming", count: upcomingItems.length },
        ] as tab (tab.id)}
            {const selected = $derived(activeTab === tab.id)}
            <button
                type="button"
                role="tab"
                aria-selected={selected}
                onclick={() => {
                    activeTab = tab.id;
                }}
                class={cn(
                    "flex min-h-9 md:min-h-0 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-sm md:text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                    selected
                        ? "bg-surface-container-lowest text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                )}
            >
                <span>{tab.label}</span>
                {#if tab.count > 0}
                    <span
                        class={cn(
                            "text-[11px] tabular-nums",
                            selected ? "text-muted-foreground" : "text-muted-foreground/70",
                        )}
                    >
                        {tab.count}
                    </span>
                {/if}
            </button>
        {/each}
    </div>
{/snippet}

{#snippet sheetFooter()}
    <a
        href={resolve("progress?view=review")}
        onclick={() => {
            open = false;
        }}
        class="flex min-h-9 md:min-h-0 items-center justify-between rounded-md px-1 py-1 text-sm md:text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
        <span>All reviews</span>
        <Icon name="arrow_forward" fontsize={16} />
    </a>
{/snippet}

<PracticeSheet
    bind:open
    title="Review"
    align="right"
    {anchorEl}
    widthPx={368}
    bodyClass="px-2 py-2"
    subheader={sheetSubheader}
    footer={sheetFooter}
>
    {#if loading && items.length === 0}
        <p class="py-8 text-center text-xs text-muted-foreground">
            Loading…
        </p>
    {:else if activeTab === "due"}
        {#if dueItems.length === 0}
            <p class="py-8 text-center text-xs text-muted-foreground">
                No reviews due.
            </p>
        {:else}
            <div class="flex flex-col gap-0.5">
                {#each dueItems as item, idx (item.canonicalId)}
                    <button
                        type="button"
                        onclick={() => {
                            open = false;
                            onRetryProblem(item.problemId);
                        }}
                        title={`Retry ${item.sourceLabel}`}
                        class="group flex min-h-10 md:min-h-9 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                        <span class="w-5 shrink-0 font-mono text-xs text-muted-foreground/70 tabular-nums">
                            {idx + 1}
                        </span>
                        <span class="min-w-0 flex-1 truncate text-sm font-medium">
                            {item.sourceLabel}
                        </span>
                        <Icon
                            name="arrow_forward"
                            fontsize={15}
                            class="shrink-0 text-muted-foreground/45 transition-colors group-hover:text-primary-soft-foreground"
                            aria-hidden="true"
                        />
                    </button>
                {/each}
            </div>
        {/if}
    {:else if upcomingItems.length === 0}
        <p class="py-8 text-center text-xs text-muted-foreground">
            No upcoming reviews.
        </p>
    {:else}
        <div class="flex flex-col gap-0.5">
            {#each upcomingItems as item, idx (item.canonicalId)}
                <button
                    type="button"
                    onclick={() => {
                        open = false;
                        onViewProblem(item.problemId);
                    }}
                    class="flex min-h-10 md:min-h-9 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                    <span class="w-5 shrink-0 font-mono text-xs text-muted-foreground/70 tabular-nums">
                        {idx + 1}
                    </span>
                    <span class="min-w-0 flex-1 truncate text-sm font-medium">
                        {item.sourceLabel}
                    </span>
                    <span class="shrink-0 text-xs text-muted-foreground/80 tabular-nums">
                        {compactTiming(item.dueLabel)}
                    </span>
                </button>
            {/each}
        </div>
    {/if}
</PracticeSheet>
