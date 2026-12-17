<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import PracticeSheet from "./PracticeSheet.svelte";
    import {
        entryDetailSubtitle,
        entryStatusLabel,
        getUnfinishedEntries,
        isAtLatest,
        type PracticeSessionModel,
        type SessionEntry,
    } from "#lib/practice/session-model.js";
    import { cn, formatElapsed } from "#lib/utils.js";

    export type BookmarkedProblemSummary = {
        problemId: number;
        canonicalId: number;
        sourceLabel: string;
        subtitle: string;
    };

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
                            <button
                                type="button"
                                onclick={() => openEntry(entry.position)}
                                class={cn(
                                    "flex min-h-13 md:min-h-0 min-w-0 flex-1 items-center justify-between gap-3 rounded-xl md:rounded-lg px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                    isHere
                                        ? "bg-primary text-primary-foreground"
                                        : "text-foreground hover:bg-muted/70",
                                )}
                            >
                                <div class="min-w-0 flex-1">
                                    <div class="flex items-center gap-2">
                                        <span
                                            class={cn(
                                                "shrink-0 font-mono text-xs tabular-nums",
                                                isHere
                                                    ? "text-primary-foreground/85"
                                                    : "text-muted-foreground",
                                            )}
                                        >
                                            #{pos}
                                        </span>
                                        <span class="truncate text-[15px] md:text-sm font-medium">
                                            {entry.sourceLabel}
                                        </span>
                                    </div>
                                    <p
                                        class={cn(
                                            "truncate text-[13px] md:text-xs",
                                            isHere
                                                ? "text-primary-foreground/80"
                                                : "text-muted-foreground",
                                        )}
                                    >
                                        {formatEntryMeta(entry)}
                                    </p>
                                </div>
                                {#if isHere}
                                    <span class="shrink-0 text-xs font-medium text-primary-foreground">Here</span>
                                {:else}
                                    <Icon
                                        name="chevron_right"
                                        fontsize={16}
                                        class="shrink-0 text-muted-foreground"
                                    />
                                {/if}
                            </button>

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
                <div class="flex flex-col gap-1">
                    {#each allEntries as entry, idx (entry.id)}
                        {@const isHere = session?.currentPosition === entry.position}
                        <button
                            type="button"
                            onclick={() => openEntry(entry.position)}
                            class={cn(
                                "flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                isHere
                                    ? "bg-primary text-primary-foreground"
                                    : "text-foreground hover:bg-muted/70",
                            )}
                        >
                            <div class="min-w-0 flex-1">
                                <div class="flex items-center gap-2">
                                    <span
                                        class={cn(
                                            "shrink-0 font-mono text-xs tabular-nums",
                                            isHere
                                                ? "text-primary-foreground/85"
                                                : "text-muted-foreground",
                                        )}
                                    >
                                        #{idx + 1}
                                    </span>
                                    <span class="truncate text-sm font-medium">
                                        {entry.sourceLabel}
                                    </span>
                                </div>
                                <p
                                    class={cn(
                                        "truncate text-xs",
                                        isHere
                                            ? "text-primary-foreground/80"
                                            : "text-muted-foreground",
                                    )}
                                >
                                    {formatEntryMeta(entry)}
                                </p>
                            </div>
                            {#if isHere}
                                <span class="shrink-0 text-xs font-medium text-primary-foreground">Here</span>
                            {:else}
                                <Icon
                                    name="chevron_right"
                                    fontsize={16}
                                    class="shrink-0 text-muted-foreground"
                                />
                            {/if}
                        </button>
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
                            <Icon
                                name="chevron_right"
                                fontsize={16}
                                class="shrink-0 text-muted-foreground"
                            />
                        </button>
                    {/each}
                </div>
            {/if}
        {/if}
    </div>
</PracticeSheet>
