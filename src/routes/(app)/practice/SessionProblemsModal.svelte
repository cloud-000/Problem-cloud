<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import PracticeSheet from "./PracticeSheet.svelte";
    import {
        entryDetailSubtitle,
        entryStatusCategory,
        entryStatusLabel,
        getUnfinishedEntries,
        isAtLatest,
        summarizeSessionEntries,
        type EntryStatusCategory,
        type PracticeSessionModel,
        type SessionEntry,
        type SessionEntrySummary,
    } from "#lib/practice/session-model.js";
    import { cn, formatElapsed } from "#lib/utils.js";

    export type BookmarkedProblemSummary = {
        problemId: number;
        canonicalId: number;
        sourceLabel: string;
        subtitle: string;
        statusCategory?: EntryStatusCategory;
    };

    type StatusVisual = {
        icon: string;
        fill: boolean;
        iconClass: string;
        activeIconClass: string;
    };

    const STATUS_VISUAL: Record<EntryStatusCategory, StatusVisual> = {
        solved: {
            icon: "check_circle",
            fill: true,
            iconClass: "text-correct",
            activeIconClass: "text-correct",
        },
        incorrect: {
            icon: "cancel",
            fill: true,
            iconClass: "text-destructive",
            activeIconClass: "text-destructive",
        },
        revealed: {
            icon: "book_5",
            fill: false,
            iconClass: "text-muted-foreground",
            activeIconClass: "text-primary-soft-foreground/80",
        },
        in_progress: {
            icon: "pending",
            fill: false,
            iconClass: "text-unsure",
            activeIconClass: "text-unsure",
        },
        unanswered: {
            icon: "circle",
            fill: false,
            iconClass: "text-muted-foreground/50",
            activeIconClass: "text-primary-soft-foreground/75",
        },
    };

    const SUMMARY_SPECS: ReadonlyArray<{
        field: Exclude<keyof SessionEntrySummary, "total">;
        label: string;
    }> = [
        { field: "solved", label: "solved" },
        { field: "incorrect", label: "incorrect" },
        { field: "revealed", label: "viewed" },
        { field: "inProgress", label: "open" },
        { field: "unanswered", label: "unanswered" },
    ];

    type DrawerTab = "all" | "unfinished" | "savedTab";

    let {
        open = $bindable(false),
        anchorEl = null,
        initialTab = "all",
        session,
        bookmarkedCanonicalIds,
        extraBookmarks = [],
        bookmarksLoading = false,
        onJumpToPosition,
        onJumpToLatest,
        onOpenBookmark,
        onDismissEntry,
        onClearUnfinished,
    }: {
        open?: boolean;
        anchorEl?: HTMLElement | null;
        initialTab?: DrawerTab;
        session: PracticeSessionModel | null;
        bookmarkedCanonicalIds: ReadonlySet<number>;
        extraBookmarks?: readonly BookmarkedProblemSummary[];
        bookmarksLoading?: boolean;
        onJumpToPosition: (position: number) => void;
        onJumpToLatest: () => void;
        onOpenBookmark: (problemId: number) => void;
        onDismissEntry: (entryId: string) => void;
        onClearUnfinished: () => void;
    } = $props();

    let activeTab = $state<DrawerTab>("all");

    let wasOpen = false;
    $effect(() => {
        if (open && !wasOpen) {
            activeTab = initialTab;
        }
        wasOpen = open;
    });

    let allEntries = $derived(session?.entries ?? []);
    let unfinishedEntries = $derived(session ? getUnfinishedEntries(session) : []);
    let atLatest = $derived(session ? isAtLatest(session) : true);
    let entrySummary = $derived(summarizeSessionEntries(allEntries));

    let summaryText = $derived(
        SUMMARY_SPECS.flatMap((spec) => {
            const count = entrySummary[spec.field];
            return count > 0 ? [`${count} ${spec.label}`] : [];
        }).join(" · "),
    );

    let showJumpToLatest = $derived(
        activeTab !== "savedTab" && !atLatest && allEntries.length > 0,
    );

    let showUtilityStrip = $derived(
        (activeTab === "all" && summaryText.length > 0) || showJumpToLatest,
    );

    let ordinalByEntryId = $derived.by(() => {
        const map = new Map<string, number>();
        for (let i = 0; i < allEntries.length; i++) {
            map.set(allEntries[i]!.id, i + 1);
        }
        return map;
    });

    let bookmarkItems = $derived.by((): BookmarkedProblemSummary[] => {
        const byCanonical = new Map<number, BookmarkedProblemSummary>();
        for (let i = allEntries.length - 1; i >= 0; i--) {
            const entry = allEntries[i]!;
            if (!bookmarkedCanonicalIds.has(entry.canonicalId)) continue;
            if (byCanonical.has(entry.canonicalId)) continue;
            byCanonical.set(entry.canonicalId, {
                problemId: entry.problemId,
                canonicalId: entry.canonicalId,
                sourceLabel: entry.sourceLabel,
                subtitle: `${entryStatusLabel(entry)} · ${formatElapsed(entry.elapsedMs)}`,
                statusCategory: entryStatusCategory(entry),
            });
        }
        for (const extra of extraBookmarks) {
            if (byCanonical.has(extra.canonicalId)) continue;
            byCanonical.set(extra.canonicalId, extra);
        }
        return [...byCanonical.values()];
    });

    function entryTooltip(entry: SessionEntry): string {
        const detail = entryDetailSubtitle(entry);
        const parts = [detail ?? entryStatusLabel(entry)];
        if (entry.elapsedMs > 0) parts.push(formatElapsed(entry.elapsedMs));
        if (bookmarkedCanonicalIds.has(entry.canonicalId)) parts.push("Bookmarked");
        return parts.join(" · ");
    }

    function openEntry(position: number) {
        open = false;
        onJumpToPosition(position);
    }

    function openLatest() {
        open = false;
        onJumpToLatest();
    }

    function openBookmark(item: BookmarkedProblemSummary) {
        open = false;
        onOpenBookmark(item.problemId);
    }
</script>

{#snippet sheetSubheader()}
    <div class="flex flex-col gap-2">
        <div
            class="grid w-full grid-cols-3 gap-0.5 rounded-lg bg-muted p-1"
            role="tablist"
            aria-label="Session problem views"
        >
            {#each [
                {
                    id: "all" as const,
                    label: "All",
                    count: allEntries.length,
                },
                {
                    id: "unfinished" as const,
                    label: "Unfinished",
                    count: unfinishedEntries.length,
                },
                {
                    id: "savedTab" as const,
                    label: "Bookmarks",
                    count: bookmarkItems.length,
                },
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
                </button>
            {/each}
        </div>

        {#if showUtilityStrip}
            <div class="flex items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
                <span class="min-w-0 truncate tabular-nums">
                    {activeTab === "all" ? summaryText : ""}
                </span>
                {#if showJumpToLatest}
                    <button
                        type="button"
                        onclick={openLatest}
                        class="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-primary-soft-foreground transition-colors hover:bg-primary-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                        <span>Latest #{allEntries.length}</span>
                        <Icon name="last_page" fontsize={14} />
                    </button>
                {/if}
            </div>
        {/if}
    </div>
{/snippet}

{#snippet unfinishedFooter()}
    <Button
        variant="ghost"
        size="sm"
        class="w-full text-xs text-muted-foreground hover:text-foreground"
        onclick={onClearUnfinished}
    >
        Clear unfinished
    </Button>
{/snippet}

<PracticeSheet
    bind:open
    title="Problems"
    align="right"
    {anchorEl}
    widthPx={368}
    bodyClass="px-2 py-2"
    subheader={sheetSubheader}
    footer={activeTab === "unfinished" && unfinishedEntries.length > 0 ? unfinishedFooter : undefined}
>
    {#if activeTab === "unfinished"}
        {#if unfinishedEntries.length === 0}
            <p class="py-8 text-center text-xs text-muted-foreground">
                No unfinished problems in this session.
            </p>
        {:else}
            <div class="flex flex-col gap-0.5">
                {#each unfinishedEntries as entry (entry.id)}
                    {const isHere = $derived(session?.currentPosition === entry.position)}
                    {const pos = $derived(ordinalByEntryId.get(entry.id) ?? entry.position)}
                    {@render entryRow(entry, pos, isHere, true)}
                {/each}
            </div>
        {/if}
    {:else if activeTab === "all"}
        {#if allEntries.length === 0}
            <p class="py-8 text-center text-xs text-muted-foreground">
                No problems in this session yet.
            </p>
        {:else}
            <div class="flex flex-col gap-0.5">
                {#each allEntries as entry, idx (entry.id)}
                    {const isHere = $derived(session?.currentPosition === entry.position)}
                    {@render entryRow(entry, idx + 1, isHere, false)}
                {/each}
            </div>
        {/if}
    {:else}
        {#if bookmarksLoading && bookmarkItems.length === 0}
            <p class="py-8 text-center text-xs text-muted-foreground">
                Loading bookmarks…
            </p>
        {:else if bookmarkItems.length === 0}
            <p class="py-8 text-center text-xs text-muted-foreground">
                No bookmarked problems yet.
            </p>
        {:else}
            <div class="flex flex-col gap-0.5">
                {#each bookmarkItems as item (item.canonicalId)}
                    <button
                        type="button"
                        onclick={() => openBookmark(item)}
                        title={item.subtitle}
                        class="flex min-h-10 md:min-h-9 w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                        <span class="min-w-0 flex-1 truncate text-sm font-medium">
                            {item.sourceLabel}
                        </span>
                        {#if item.statusCategory}
                            {const visual = $derived(STATUS_VISUAL[item.statusCategory])}
                            <Icon
                                name={visual.icon}
                                fill={visual.fill}
                                fontsize={16}
                                class={cn("shrink-0", visual.iconClass)}
                                aria-hidden="true"
                            />
                        {/if}
                    </button>
                {/each}
            </div>
        {/if}
    {/if}
</PracticeSheet>

{#snippet entryRow(entry: SessionEntry, pos: number, isHere: boolean, dismissible: boolean)}
    {const category = $derived(entryStatusCategory(entry))}
    {const visual = $derived(STATUS_VISUAL[category])}
    {const isBookmarked = $derived(bookmarkedCanonicalIds.has(entry.canonicalId))}
    {const tooltip = $derived(entryTooltip(entry))}
    <div
        class={cn(
            "group flex items-center rounded-lg transition-colors",
            isHere
                ? "bg-primary-soft text-primary-soft-foreground"
                : "text-foreground hover:bg-muted/70",
        )}
    >
        <button
            type="button"
            onclick={() => openEntry(entry.position)}
            aria-current={isHere ? "true" : undefined}
            title={tooltip}
            class={cn(
                "flex min-h-10 md:min-h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg py-1.5 pl-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
                dismissible ? "pr-1" : "pr-2",
            )}
        >
            <span
                class={cn(
                    "w-5 shrink-0 font-mono text-xs tabular-nums",
                    isHere ? "text-primary-soft-foreground/75" : "text-muted-foreground/70",
                )}
            >
                {pos}
            </span>

            <span class="min-w-0 flex-1 truncate text-sm font-medium">
                {entry.sourceLabel}
            </span>

            <span class="flex shrink-0 items-center gap-2">
                {#if isBookmarked}
                    <Icon
                        name="bookmark"
                        fill
                        fontsize={14}
                        class={cn(
                            "shrink-0",
                            isHere ? "text-primary-soft-foreground/80" : "text-muted-foreground/75",
                        )}
                        aria-hidden="true"
                    />
                {/if}

                {#if entry.elapsedMs > 0}
                    <span
                        class={cn(
                            "font-mono text-xs tabular-nums",
                            isHere ? "text-primary-soft-foreground/75" : "text-muted-foreground/75",
                        )}
                    >
                        {formatElapsed(entry.elapsedMs)}
                    </span>
                {/if}

                <Icon
                    name={visual.icon}
                    fill={visual.fill}
                    fontsize={16}
                    class={cn("shrink-0", isHere ? visual.activeIconClass : visual.iconClass)}
                    aria-hidden="true"
                />
            </span>
        </button>

        {#if dismissible}
            <button
                type="button"
                onclick={() => onDismissEntry(entry.id)}
                aria-label={`Dismiss ${entry.sourceLabel} from unfinished`}
                title="Dismiss from unfinished"
                class={cn(
                    "mr-1 inline-flex size-8 md:size-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                    isHere
                        ? "text-primary-soft-foreground/75 hover:bg-primary/15 hover:text-primary-soft-foreground"
                        : "text-muted-foreground/60 group-hover:text-muted-foreground hover:bg-background/70 hover:text-foreground focus-visible:text-foreground",
                )}
            >
                <Icon name="close" fontsize={15} />
            </button>
        {/if}
    </div>
{/snippet}
