<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Subtabs } from "#lib/components/subtabs/index.js";
    import {
        canonicalTag,
        formatTagCount,
        normalizeTagList,
        type CatalogTag,
        type TagMatchMode,
    } from "#lib/tags.js";
    import { cn } from "#lib/utils.js";
    import TagBrowserModal from "./TagBrowserModal.svelte";
    import TagPill from "./TagPill.svelte";
    import { filterAndRankTags } from "./topic-style";

    let {
        tags = [],
        value = $bindable<string[]>([]),
        matchMode = $bindable<TagMatchMode>("all"),
        onchange,
        onMatchModeChange,
        variant = "sidebar",
        showReset = true,
        preferredTopics = [],
        loading = false,
        class: className,
    }: {
        tags: readonly CatalogTag[];
        value?: string[];
        matchMode?: TagMatchMode;
        onchange?: (next: string[]) => void;
        onMatchModeChange?: (next: TagMatchMode) => void;
        variant?: "sidebar" | "compact";
        /** Whether compact mode shows an inline Reset button alongside selected pills. */
        showReset?: boolean;
        /** Topics already chosen in the parent filter (used to scope/prioritize tags). */
        preferredTopics?: readonly string[];
        loading?: boolean;
        class?: string;
    } = $props();

    let query = $state("");
    let modalOpen = $state(false);

    const selected = $derived(normalizeTagList(value));
    const selectedSet = $derived(new Set(selected));
    const trimmedQuery = $derived(query.trim().toLowerCase());

    /** Flat ranked tag list for the narrow sidebar rail (always keeps selected tags visible at top). */
    const sidebarItems = $derived.by(() => {
        if (trimmedQuery) return filterAndRankTags(tags, trimmedQuery).slice(0, 12);
        const preferred = new Set(preferredTopics);
        const scoped =
            preferred.size > 0
                ? tags.filter((item) => preferred.has(item.topic) || selectedSet.has(item.slug))
                : tags;
        const pool = scoped.length > 0 ? scoped : tags;
        return [...pool]
            .sort((a, b) => {
                const aSel = selectedSet.has(a.slug) ? 0 : 1;
                const bSel = selectedSet.has(b.slug) ? 0 : 1;
                if (aSel !== bSel) return aSel - bSel;
                return b.count - a.count || a.label.localeCompare(b.label);
            })
            .slice(0, Math.max(7, selected.length));
    });

    function toggleTag(rawSlug: string) {
        const slug = canonicalTag(rawSlug);
        if (!slug) return;
        const next = selectedSet.has(slug) ? selected.filter((item) => item !== slug) : [...selected, slug];
        value = next;
        onchange?.(next);
    }

    function removeTag(rawSlug: string) {
        const slug = canonicalTag(rawSlug);
        const next = selected.filter((item) => item !== slug);
        value = next;
        onchange?.(next);
    }

    function setMatchMode(mode: TagMatchMode) {
        if (matchMode === mode) return;
        matchMode = mode;
        onMatchModeChange?.(mode);
    }

    function resetSelected() {
        value = [];
        onchange?.([]);
    }
</script>

<div class={cn("flex flex-col gap-2", className)}>
    {#if variant === "compact" && selected.length > 0}
        <div class="flex flex-wrap items-center gap-1.5">
            {#each selected as slug (slug)}
                <TagPill tag={slug} active removable size="xs" onremove={() => removeTag(slug)} />
            {/each}
            {#if showReset && selected.length >= 2}
                <button
                    type="button"
                    onclick={resetSelected}
                    class="px-1 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                    Reset
                </button>
            {/if}
        </div>
    {/if}

    {#if selected.length >= 2}
        <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-muted-foreground">
                {matchMode === "all" ? "Match all selected" : "Match any selected"}
            </span>
            <Subtabs
                variant="pill"
                size="sm"
                inline
                value={matchMode}
                onchange={(v) => setMatchMode(v as TagMatchMode)}
            >
                <Subtabs.List aria-label="Tag matching mode" class="h-7 p-0.5">
                    <Subtabs.Trigger value="any" class="h-full min-h-0 px-2 py-0 text-[11px] md:min-h-0">
                        Any
                    </Subtabs.Trigger>
                    <Subtabs.Trigger value="all" class="h-full min-h-0 px-2 py-0 text-[11px] md:min-h-0">
                        All
                    </Subtabs.Trigger>
                </Subtabs.List>
            </Subtabs>
        </div>
    {/if}

    {#if variant === "sidebar"}
        <div class="relative">
            <Icon
                name="search"
                fontsize={15}
                class="pointer-events-none absolute top-1/2 left-2.5 z-10 -translate-y-1/2 text-muted-foreground/75"
            />
            <Input
                type="search"
                bind:value={query}
                placeholder="Search tags…"
                aria-label="Search tags"
                class="h-8 py-1 pr-7 pl-8 text-xs md:h-8 md:pr-7 md:pl-8 md:text-xs"
            />
            {#if query}
                <button
                    type="button"
                    aria-label="Reset tag search"
                    onclick={() => (query = "")}
                    class="absolute top-1/2 right-1.5 z-10 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                    <Icon name="close" fontsize={13} />
                </button>
            {/if}
        </div>

        {#if loading && tags.length === 0}
            <div class="flex flex-col gap-1 py-0.5" role="status" aria-label="Loading tags">
                {#each Array(6) as _, idx (idx)}
                    <div class="h-7 w-full animate-pulse rounded-md bg-surface-container-low"></div>
                {/each}
            </div>
        {:else if sidebarItems.length === 0}
            <p class="py-2 text-xs text-muted-foreground">No matching tags.</p>
        {:else}
            <div class="flex flex-col gap-0.5">
                {#each sidebarItems as item (item.slug)}
                    {const isSelected = $derived(selectedSet.has(item.slug))}
                    <button
                        type="button"
                        aria-pressed={isSelected}
                        onclick={() => toggleTag(item.slug)}
                        class={cn(
                            "flex h-7 w-full items-center justify-between gap-2 rounded-md px-1.5 text-left text-xs transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                            isSelected
                                ? "bg-primary-soft/80 font-medium text-primary-soft-foreground"
                                : "text-foreground/80 hover:bg-surface-container-low hover:text-foreground",
                        )}
                    >
                        <span class="flex min-w-0 items-center gap-2">
                            <span
                                class={cn(
                                    "inline-flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                                    isSelected
                                        ? "border-primary bg-primary text-primary-foreground"
                                        : "border-input/90 bg-transparent",
                                )}
                                aria-hidden="true"
                            >
                                {#if isSelected}
                                    <Icon name="check" fontsize={11} />
                                {/if}
                            </span>
                            <span class="truncate">{item.label}</span>
                        </span>
                        <span
                            class={cn(
                                "shrink-0 font-mono text-[11px] tabular-nums",
                                isSelected ? "text-primary-soft-foreground/80" : "text-muted-foreground/70",
                            )}
                        >
                            {formatTagCount(item.count)}
                        </span>
                    </button>
                {/each}
            </div>
        {/if}

        {#if tags.length > 7}
            <button
                type="button"
                onclick={() => (modalOpen = true)}
                class="mt-0.5 inline-flex h-7 items-center justify-between rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
                <span>All {tags.length} tags…</span>
                <Icon name="open_in_full" fontsize={13} class="opacity-70" />
            </button>
        {/if}
    {:else}
        <button
            type="button"
            disabled={loading && tags.length === 0}
            onclick={() => (modalOpen = true)}
            class="flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-surface-container-lowest px-2.5 text-left text-xs text-muted-foreground shadow-xs transition-colors hover:border-ring/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-60"
        >
            <span class="flex min-w-0 items-center gap-1.5 truncate">
                <Icon name="tag" fontsize={15} class="shrink-0 opacity-75" />
                <span class="truncate">
                    {#if loading && tags.length === 0}
                        Loading tags…
                    {:else if selected.length === 0}
                        Add tags…
                    {:else}
                        {selected.length} {selected.length === 1 ? "tag" : "tags"}
                    {/if}
                </span>
            </span>
            <Icon name="open_in_full" fontsize={14} class="shrink-0 opacity-70" />
        </button>
    {/if}

    <TagBrowserModal
        bind:open={modalOpen}
        {tags}
        {selected}
        {matchMode}
        {preferredTopics}
        initialQuery={query}
        onToggle={toggleTag}
        onRemove={removeTag}
        onReset={resetSelected}
        onMatchModeChange={setMatchMode}
    />
</div>
