<script lang="ts">
    import { resolve } from "$app/paths";
    import { Icon } from "#lib/components/icon/index.js";
    import { Subtabs } from "#lib/components/subtabs/index.js";
    import {
        entryDetailSubtitle,
        entryStatusCategory,
        entryStatusLabel,
        type SessionEntry,
    } from "#lib/practice/session-model.js";
    import { cn } from "#lib/utils.js";
    import { ENTRY_STATUS_VISUAL } from "./entry-status";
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
        title = "Review",
        initialTab = null,
        items,
        reviewEntries = [],
        currentPosition = null,
        loading = false,
        onRetryProblem,
        onJumpToPosition,
        onViewProblem,
    }: {
        open?: boolean;
        anchorEl?: HTMLElement | null;
        title?: string;
        initialTab?: ReviewTab | null;
        items: readonly ReviewQueueItem[];
        reviewEntries?: readonly SessionEntry[];
        currentPosition?: number | null;
        loading?: boolean;
        onRetryProblem: (problemId: number) => void;
        onJumpToPosition?: (position: number) => void;
        onViewProblem: (problemId: number) => void;
    } = $props();

    let hasPass = $derived(reviewEntries.length > 0 && Boolean(onJumpToPosition));
    let dueItems = $derived(items.filter((i) => i.isDue));
    let upcomingItems = $derived(items.filter((i) => !i.isDue));
    let primaryTabCount = $derived(hasPass ? reviewEntries.length : dueItems.length);
    let primaryTabLabel = $derived(hasPass ? "Current" : "Due");

    let activeTab = $state<ReviewTab>("due");

    let wasOpen = false;
    $effect(() => {
        if (open && !wasOpen) {
            if (initialTab) {
                activeTab = initialTab;
            } else {
                activeTab = primaryTabCount === 0 && upcomingItems.length > 0 ? "upcoming" : "due";
            }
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
    <Subtabs variant="pill" size="sm" bind:value={activeTab}>
        <Subtabs.List class="grid w-full grid-cols-2" aria-label="Review queue views">
            {#each [{ id: "due" as const, label: primaryTabLabel, count: primaryTabCount }, { id: "upcoming" as const, label: "Upcoming", count: upcomingItems.length }] as tab (tab.id)}
                {const selected = $derived(activeTab === tab.id)}
                <Subtabs.Trigger value={tab.id} class="min-w-0 gap-1.5 px-2">
                    <span class="truncate">{tab.label}</span>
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
                </Subtabs.Trigger>
            {/each}
        </Subtabs.List>
    </Subtabs>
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
    {title}
    align="right"
    {anchorEl}
    widthPx={368}
    bodyClass="px-2 py-2"
    subheader={sheetSubheader}
    footer={sheetFooter}
>
    {#if loading && items.length === 0 && reviewEntries.length === 0}
        <p class="py-8 text-center text-xs text-muted-foreground">Loading…</p>
    {:else if activeTab === "due"}
        {#if hasPass}
            <div class="flex flex-col gap-0.5">
                {#each reviewEntries as entry, idx (entry.id)}
                    {const isCurrent = $derived(currentPosition === entry.position)}
                    {const visual = $derived(ENTRY_STATUS_VISUAL[entryStatusCategory(entry)])}
                    {const subtitle = $derived(
                        entry.status === "open" ? entryDetailSubtitle(entry) : entryStatusLabel(entry),
                    )}
                    <button
                        type="button"
                        aria-current={isCurrent ? "true" : undefined}
                        onclick={() => {
                            open = false;
                            onJumpToPosition?.(entry.position);
                        }}
                        class={cn(
                            "group flex min-h-10 md:min-h-9 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                            isCurrent
                                ? "bg-primary-soft text-primary-soft-foreground"
                                : "text-foreground hover:bg-muted/70",
                        )}
                    >
                        <Icon
                            name={visual.icon}
                            fontsize={16}
                            fill={visual.fill}
                            class={cn("shrink-0", isCurrent ? visual.activeIconClass : visual.iconClass)}
                            aria-hidden="true"
                        />
                        <span
                            class={cn(
                                "w-5 shrink-0 font-mono text-xs tabular-nums",
                                isCurrent ? "text-primary-soft-foreground/80" : "text-muted-foreground/70",
                            )}
                        >
                            {idx + 1}
                        </span>
                        <div class="min-w-0 flex-1">
                            <div class="truncate text-sm font-medium">
                                {entry.sourceLabel}
                            </div>
                            {#if subtitle}
                                <div
                                    class={cn(
                                        "truncate text-xs",
                                        isCurrent ? "text-primary-soft-foreground/75" : "text-muted-foreground/80",
                                    )}
                                >
                                    {subtitle}
                                </div>
                            {/if}
                        </div>
                    </button>
                {/each}
            </div>
        {:else if dueItems.length === 0}
            <p class="py-8 text-center text-xs text-muted-foreground">No reviews due.</p>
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
        <p class="py-8 text-center text-xs text-muted-foreground">No upcoming reviews.</p>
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
