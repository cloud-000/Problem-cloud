<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import PracticeSheet from "./PracticeSheet.svelte";
    import {
        attemptDetailSubtitle,
        attemptStatusLabel,
        getTrack,
        getUnfinishedQueue,
        isMeaningfulWork,
        type PracticeWorkspaceState,
        type WorkspaceAttempt,
    } from "#lib/practice/workspace.js";
    import { cn, formatElapsed } from "#lib/utils.js";

    export type BookmarkedProblemSummary = {
        problemId: number;
        canonicalId: number;
        sourceLabel: string;
        attemptId: string | null;
        subtitle: string;
    };

    type DrawerTab = "all" | "unfinished" | "savedTab";

    let {
        open = $bindable(false),
        anchorEl = null,
        initialTab = "all",
        workspace,
        bookmarkedCanonicalIds,
        extraBookmarks = [],
        bookmarksLoading = false,
        onOpenAttempt,
        onOpenProblemId,
        onDismissAttempt,
        onClearCasualSkips,
        onStartUnfinishedPass,
    }: {
        open?: boolean;
        anchorEl?: HTMLElement | null;
        initialTab?: DrawerTab;
        workspace: PracticeWorkspaceState;
        bookmarkedCanonicalIds: ReadonlySet<number>;
        extraBookmarks?: readonly BookmarkedProblemSummary[];
        bookmarksLoading?: boolean;
        onOpenAttempt: (attemptId: string) => void;
        onOpenProblemId: (problemId: number) => void;
        onDismissAttempt: (attemptId: string) => void;
        onClearCasualSkips: (trackId: string | null) => void;
        onStartUnfinishedPass: (trackId: string | null) => void;
    } = $props();

    let activeTab = $state<DrawerTab>("all");
    // Default Unfinished to the active track so skipped/unfinished problems feel
    // naturally tied to the track you are practicing (with one-click All practice toggle).
    let localTrackOnly = $state(true);

    let wasOpen = false;
    $effect(() => {
        if (open && !wasOpen) {
            activeTab = initialTab;
            localTrackOnly = true;
        }
        wasOpen = open;
    });

    let activeTrackName = $derived(
        getTrack(workspace, workspace.activeTrackId)?.name ?? "Current track",
    );

    let scopeTrackId = $derived(localTrackOnly ? workspace.activeTrackId : null);

    let unfinishedAll = $derived(getUnfinishedQueue(workspace));
    let unfinishedScoped = $derived(
        getUnfinishedQueue(workspace, { trackId: scopeTrackId }),
    );
    let hasCasualSkips = $derived(
        unfinishedScoped.some((a) => !isMeaningfulWork(a) && !a.isRetry),
    );

    let allAttempts = $derived.by(() => {
        const list: WorkspaceAttempt[] = [];
        for (const id of workspace.visitedOrder) {
            const a = workspace.attempts[id];
            if (a) list.push(a);
        }
        return list;
    });

    let bookmarkItems = $derived.by((): BookmarkedProblemSummary[] => {
        const byCanonical = new Map<number, BookmarkedProblemSummary>();
        // Workspace attempts first (preserve latest visit order and status)
        for (const a of allAttempts) {
            if (!bookmarkedCanonicalIds.has(a.canonicalId)) continue;
            if (byCanonical.has(a.canonicalId)) continue;
            byCanonical.set(a.canonicalId, {
                problemId: a.problemId,
                canonicalId: a.canonicalId,
                sourceLabel: a.sourceLabel,
                attemptId: a.id,
                subtitle: `${attemptStatusLabel(a)} · ${formatElapsed(a.elapsedMs)}`,
            });
        }
        // Merge any server bookmarks not yet visited in this browser workspace
        for (const extra of extraBookmarks) {
            if (byCanonical.has(extra.canonicalId)) continue;
            byCanonical.set(extra.canonicalId, extra);
        }
        return [...byCanonical.values()];
    });

    function formatAttemptMeta(a: WorkspaceAttempt): string {
        const detail = attemptDetailSubtitle(a);
        const base = detail ?? attemptStatusLabel(a);
        const parts = [base, formatElapsed(a.elapsedMs)];
        if (bookmarkedCanonicalIds.has(a.canonicalId)) {
            parts.push("Saved");
        }
        return parts.join(" · ");
    }

    function openItem(attemptId: string) {
        open = false;
        onOpenAttempt(attemptId);
    }

    function openBookmark(item: BookmarkedProblemSummary) {
        open = false;
        if (item.attemptId) {
            onOpenAttempt(item.attemptId);
        } else {
            onOpenProblemId(item.problemId);
        }
    }

    function startPass() {
        if (unfinishedScoped.length === 0) return;
        open = false;
        onStartUnfinishedPass(scopeTrackId);
    }
</script>

<PracticeSheet bind:open title="Recent problems" align="right" {anchorEl} widthPx={410}>
    <div class="flex flex-col gap-3">
        <!-- Tabs -->
        <div
            class="inline-flex w-fit items-center gap-0.5 rounded-lg bg-muted p-1"
            role="tablist"
            aria-label="Recent problem views"
        >
            {#each [
                { id: "all" as const, label: "All" },
                {
                    id: "unfinished" as const,
                    label:
                        unfinishedScoped.length > 0
                            ? `Unfinished · ${unfinishedScoped.length}`
                            : unfinishedAll.length > 0
                              ? `Unfinished · ${unfinishedAll.length}`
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

        {#if activeTab === "unfinished"}
            <div class="flex items-center justify-between gap-2 pt-0.5">
                <button
                    type="button"
                    onclick={() => {
                        localTrackOnly = !localTrackOnly;
                    }}
                    class="inline-flex min-h-9 md:min-h-0 min-w-0 items-center gap-1 rounded-md px-2.5 md:px-2 py-1.5 text-sm md:text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    title="Switch unfinished queue scope"
                >
                    <span class="truncate">
                        {localTrackOnly ? activeTrackName : "All practice"}
                    </span>
                    <Icon name="keyboard_arrow_down" fontsize={15} class="shrink-0" />
                </button>

                <Button
                    variant="primary"
                    size="sm"
                    disabled={unfinishedScoped.length === 0}
                    onclick={startPass}
                >
                    Continue ({unfinishedScoped.length})
                </Button>
            </div>

            {#if unfinishedScoped.length === 0}
                <div class="flex flex-col items-center gap-2 py-6 text-center">
                    <p class="text-xs text-muted-foreground">
                        {localTrackOnly && unfinishedAll.length > 0
                            ? `No unfinished problems in ${activeTrackName}.`
                            : "Skipped problems and drafts appear here automatically."}
                    </p>
                    {#if localTrackOnly && unfinishedAll.length > 0}
                        <Button
                            variant="outline"
                            size="sm"
                            onclick={() => {
                                localTrackOnly = false;
                            }}
                        >
                            Show all practice ({unfinishedAll.length})
                        </Button>
                    {/if}
                </div>
            {:else}
                <div class="flex flex-col gap-1">
                    {#each unfinishedScoped as attempt (attempt.id)}
                        {@const isHere = workspace.currentAttemptId === attempt.id}
                        <div class="flex items-center gap-1">
                            <button
                                type="button"
                                onclick={() => openItem(attempt.id)}
                                class={cn(
                                    "flex min-h-13 md:min-h-0 min-w-0 flex-1 items-center justify-between gap-3 rounded-xl md:rounded-lg px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                    isHere
                                        ? "bg-primary text-primary-foreground"
                                        : "text-foreground hover:bg-muted/70",
                                )}
                            >
                                <div class="min-w-0 flex-1">
                                    <div class="truncate text-[15px] md:text-sm font-medium">
                                        {attempt.isRetry ? `Retry · ${attempt.sourceLabel}` : attempt.sourceLabel}
                                    </div>
                                    <p
                                        class={cn(
                                            "truncate text-[13px] md:text-xs",
                                            isHere
                                                ? "text-primary-foreground/80"
                                                : "text-muted-foreground",
                                        )}
                                    >
                                        {formatAttemptMeta(attempt)}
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
                                aria-label={`Dismiss ${attempt.sourceLabel} from unfinished`}
                                title="Dismiss from unfinished queue"
                                onclick={() => onDismissAttempt(attempt.id)}
                            >
                                <Icon name="close" fontsize={16} />
                            </Button>
                        </div>
                    {/each}
                </div>

                {#if hasCasualSkips}
                    <div class="border-t border-border/60 pt-2">
                        <Button
                            variant="ghost"
                            size="sm"
                            class="w-full text-xs text-muted-foreground hover:text-foreground"
                            onclick={() => onClearCasualSkips(scopeTrackId)}
                        >
                            Clear casual skips
                        </Button>
                    </div>
                {/if}
            {/if}
        {:else if activeTab === "all"}
            {#if allAttempts.length === 0}
                <p class="py-6 text-center text-xs text-muted-foreground">
                    Problems you view or work on appear here.
                </p>
            {:else}
                <div class="flex flex-col gap-1">
                    {#each allAttempts as attempt (attempt.id)}
                        {@const isHere = workspace.currentAttemptId === attempt.id}
                        <button
                            type="button"
                            onclick={() => openItem(attempt.id)}
                            class={cn(
                                "flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                isHere
                                    ? "bg-primary text-primary-foreground"
                                    : "text-foreground hover:bg-muted/70",
                            )}
                        >
                            <div class="min-w-0 flex-1">
                                <div class="truncate text-sm font-medium">
                                    {attempt.isRetry ? `Retry · ${attempt.sourceLabel}` : attempt.sourceLabel}
                                </div>
                                <p
                                    class={cn(
                                        "truncate text-xs",
                                        isHere
                                            ? "text-primary-foreground/80"
                                            : "text-muted-foreground",
                                    )}
                                >
                                    {formatAttemptMeta(attempt)}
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
