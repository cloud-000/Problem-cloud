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
        badgeClass: string;
        activeBadgeClass: string;
        summaryClass: string;
    };

    const STATUS_VISUAL: Record<EntryStatusCategory, StatusVisual> = {
        solved: {
            icon: "check_circle",
            fill: true,
            iconClass: "text-correct",
            activeIconClass: "text-correct",
            badgeClass: "border-correct/30 bg-correct/15 text-correct",
            activeBadgeClass: "border-correct/40 bg-correct/20 text-correct",
            summaryClass: "text-correct",
        },
        incorrect: {
            icon: "cancel",
            fill: true,
            iconClass: "text-destructive",
            activeIconClass: "text-destructive",
            badgeClass: "border-destructive/30 bg-destructive/15 text-destructive",
            activeBadgeClass: "border-destructive/40 bg-destructive/20 text-destructive",
            summaryClass: "text-destructive",
        },
        revealed: {
            icon: "book_5",
            fill: false,
            iconClass: "text-muted-foreground",
            activeIconClass: "text-primary-soft-foreground/80",
            badgeClass: "border-border bg-surface-container-high text-muted-foreground",
            activeBadgeClass:
                "border-primary/25 bg-surface-container-lowest/80 text-primary-soft-foreground",
            summaryClass: "text-muted-foreground",
        },
        in_progress: {
            icon: "pending",
            fill: false,
            iconClass: "text-unsure",
            activeIconClass: "text-unsure",
            badgeClass: "border-unsure/35 bg-unsure-container text-on-unsure-container",
            activeBadgeClass: "border-unsure/45 bg-unsure-container text-on-unsure-container",
            summaryClass: "text-unsure",
        },
        unanswered: {
            icon: "circle",
            fill: false,
            iconClass: "text-muted-foreground/55",
            activeIconClass: "text-primary-soft-foreground/80",
            badgeClass: "border-border/60 bg-surface-container text-muted-foreground",
            activeBadgeClass:
                "border-primary/25 bg-surface-container-lowest/80 text-primary-soft-foreground",
            summaryClass: "text-muted-foreground/60",
        },
    };

    const SUMMARY_SPECS: ReadonlyArray<{
        category: EntryStatusCategory;
        field: Exclude<keyof SessionEntrySummary, "total">;
        label: string;
    }> = [
        { category: "solved", field: "solved", label: "solved" },
        { category: "incorrect", field: "incorrect", label: "incorrect" },
        { category: "revealed", field: "revealed", label: "viewed" },
        { category: "in_progress", field: "inProgress", label: "in progress" },
        { category: "unanswered", field: "unanswered", label: "unanswered" },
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
    let summaryItems = $derived(
        SUMMARY_SPECS.flatMap((spec) => {
            const count = entrySummary[spec.field];
            if (count === 0) return [];
            return [{ ...spec, count, visual: STATUS_VISUAL[spec.category] }];
        }),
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
        // Current session entries first in reverse-most-recent position order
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

    function formatEntryMeta(entry: SessionEntry): string {
        const detail = entryDetailSubtitle(entry);
        const base = detail ?? entryStatusLabel(entry);
        const parts = [base, formatElapsed(entry.elapsedMs)];
        if (bookmarkedCanonicalIds.has(entry.canonicalId)) {
            parts.push("Saved");
        }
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

<PracticeSheet bind:open title="Problems" align="right" {anchorEl} widthPx={416}>
    <div class="flex flex-col gap-3">
        <!-- Tabs -->
        <div
            class="inline-flex w-fit items-center gap-0.5 rounded-lg bg-muted p-1"
            role="tablist"
            aria-label="Session problem views"
        >
            {#each [
                {
                    id: "all" as const,
                    label: allEntries.length > 0 ? `All · ${allEntries.length}` : "All",
                },
                {
                    id: "unfinished" as const,
                    label:
                        unfinishedEntries.length > 0
                            ? `Unfinished · ${unfinishedEntries.length}`
                            : "Unfinished",
                },
                { id: "savedTab" as const, label: "Bookmarks" },
            ] as tab (tab.id)}
                {@const selected = activeTab === tab.id}
                <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onclick={() => {
                        activeTab = tab.id;
                    }}
                    class={cn(
                        "min-h-9 md:min-h-0 rounded-lg md:rounded-md px-3.5 md:px-3 py-2 md:py-1.5 text-sm md:text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                        selected
                            ? "bg-surface-container-lowest text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                    )}
                >
                    {tab.label}
                </button>
            {/each}
        </div>

        {#if activeTab !== "savedTab" && !atLatest && allEntries.length > 0}
            <div class="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                <span class="text-xs text-muted-foreground truncate">
                    Viewing an earlier problem in {session?.name ?? "session"}
                </span>
                <Button
                    variant="outline"
                    size="xs"
                    class="shrink-0 gap-1"
                    onclick={openLatest}
                >
                    <span>Jump to latest (#{allEntries.length})</span>
                    <Icon name="last_page" fontsize={15} />
                </Button>
            </div>
        {/if}

        {#if activeTab === "unfinished"}
            {#if unfinishedEntries.length === 0}
                <p class="py-6 text-center text-xs text-muted-foreground">
                    Open problems and skipped items in this session appear here.
                </p>
            {:else}
                <div class="flex flex-col gap-1">
                    {#each unfinishedEntries as entry (entry.id)}
                        {@const isHere = session?.currentPosition === entry.position}
                        {@const pos = ordinalByEntryId.get(entry.id) ?? entry.position}
                        <div class="flex items-center gap-1">
                            {@render entryRow(entry, pos, isHere, true)}

                            <Button
                                variant="ghost"
                                size="icon-sm"
                                class="size-9 shrink-0 text-muted-foreground hover:text-foreground"
                                aria-label={`Dismiss ${entry.sourceLabel} from unfinished`}
                                title="Dismiss from unfinished"
                                onclick={() => onDismissEntry(entry.id)}
                            >
                                <Icon name="close" fontsize={16} />
                            </Button>
                        </div>
                    {/each}
                </div>

                <div class="border-t border-border/60 pt-2">
                    <Button
                        variant="ghost"
                        size="sm"
                        class="w-full text-xs text-muted-foreground hover:text-foreground"
                        onclick={onClearUnfinished}
                    >
                        Clear unfinished
                    </Button>
                </div>
            {/if}
        {:else if activeTab === "all"}
            {#if allEntries.length === 0}
                <p class="py-6 text-center text-xs text-muted-foreground">
                    Problems you view in this session appear here in order.
                </p>
            {:else}
                {#if summaryItems.length > 0}
                    <div
                        class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
                    >
                        {#each summaryItems as item (item.category)}
                            <span class="inline-flex items-center gap-1 tabular-nums">
                                <Icon
                                    name={item.visual.icon}
                                    fill={item.visual.fill}
                                    fontsize={14}
                                    class={item.visual.summaryClass}
                                    aria-hidden="true"
                                />
                                <span>{item.count} {item.label}</span>
                            </span>
                        {/each}
                    </div>
                {/if}
                <div class="flex flex-col gap-1">
                    {#each allEntries as entry, idx (entry.id)}
                        {@const isHere = session?.currentPosition === entry.position}
                        {@render entryRow(entry, idx + 1, isHere)}
                    {/each}
                </div>
            {/if}
        {:else}
            {#if bookmarksLoading && bookmarkItems.length === 0}
                <p class="py-6 text-center text-xs text-muted-foreground">
                    Loading bookmarks…
                </p>
            {:else if bookmarkItems.length === 0}
                <p class="py-6 text-center text-xs text-muted-foreground">
                    Bookmark a problem while practicing to keep it here.
                </p>
            {:else}
                <div class="flex flex-col gap-1">
                    {#each bookmarkItems as item (item.canonicalId)}
                        <button
                            type="button"
                            onclick={() => openBookmark(item)}
                            class="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        >
                            <div class="min-w-0 flex-1">
                                <div class="truncate text-sm font-medium">{item.sourceLabel}</div>
                                <p class="truncate text-xs text-muted-foreground">
                                    {item.subtitle}
                                </p>
                            </div>
                            <div class="flex shrink-0 items-center gap-1.5">
                                {#if item.statusCategory}
                                    {@const visual = STATUS_VISUAL[item.statusCategory]}
                                    <Icon
                                        name={visual.icon}
                                        fill={visual.fill}
                                        fontsize={16}
                                        class={visual.iconClass}
                                        aria-hidden="true"
                                    />
                                {/if}
                                <Icon
                                    name="chevron_right"
                                    fontsize={16}
                                    class="shrink-0 text-muted-foreground"
                                />
                            </div>
                        </button>
                    {/each}
                </div>
            {/if}
        {/if}
    </div>
</PracticeSheet>

{#snippet entryRow(entry: SessionEntry, pos: number, isHere: boolean, touchSized = false)}
    {@const category = entryStatusCategory(entry)}
    {@const visual = STATUS_VISUAL[category]}
    <button
        type="button"
        onclick={() => openEntry(entry.position)}
        class={cn(
            "flex items-center justify-between gap-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            touchSized
                ? "min-h-13 md:min-h-0 min-w-0 flex-1 rounded-xl md:rounded-lg px-3.5 md:px-3 py-3 md:py-2.5"
                : "w-full rounded-lg px-3 py-2.5",
            isHere
                ? "bg-primary-soft text-primary-soft-foreground"
                : "text-foreground hover:bg-muted/70",
        )}
    >
        <div class="flex min-w-0 flex-1 items-center gap-2.5">
            <span
                class={cn(
                    "flex h-7 min-w-7 shrink-0 items-center justify-center rounded-md border px-1 font-mono text-xs font-semibold tabular-nums",
                    isHere ? visual.activeBadgeClass : visual.badgeClass,
                )}
            >
                {pos}
            </span>
            <div class="min-w-0 flex-1">
                <div
                    class={cn(
                        "truncate font-medium",
                        touchSized ? "text-[15px] md:text-sm" : "text-sm",
                    )}
                >
                    {entry.sourceLabel}
                </div>
                <p
                    class={cn(
                        "truncate",
                        touchSized ? "text-[13px] md:text-xs" : "text-xs",
                        isHere ? "text-primary-soft-foreground/80" : "text-muted-foreground",
                    )}
                >
                    {formatEntryMeta(entry)}
                </p>
            </div>
        </div>
        <div class="flex shrink-0 items-center gap-1.5">
            <Icon
                name={visual.icon}
                fill={visual.fill}
                fontsize={16}
                class={cn("shrink-0", isHere ? visual.activeIconClass : visual.iconClass)}
                title={entryStatusLabel(entry)}
                aria-hidden="true"
            />
            {#if isHere}
                <span class="text-xs font-medium text-primary-soft-foreground">Here</span>
            {:else}
                <Icon
                    name="chevron_right"
                    fontsize={16}
                    class="text-muted-foreground"
                />
            {/if}
        </div>
    </button>
{/snippet}
