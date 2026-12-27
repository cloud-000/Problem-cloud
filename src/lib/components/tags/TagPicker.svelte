<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Modal } from "#lib/components/modal/index.js";
    import {
        TAG_TOPIC_ORDER,
        canonicalTag,
        formatTagCount,
        groupTagsByTopic,
        normalizeTagList,
        type CatalogTag,
        type TagMatchMode,
        type TopicCode,
    } from "#lib/tags.js";
    import { cn } from "#lib/utils.js";
    import TagPill from "./TagPill.svelte";
    import { TOPIC_SHORT_LABELS, topicDotClass } from "./topic-style";

    let {
        tags = [],
        value = $bindable<string[]>([]),
        matchMode = $bindable<TagMatchMode>("all"),
        onchange,
        onMatchModeChange,
        variant = "sidebar",
        preferredTopics = [],
        loading = false,
        defaultOpen = false,
        class: className,
    }: {
        tags: readonly CatalogTag[];
        value?: string[];
        matchMode?: TagMatchMode;
        onchange?: (next: string[]) => void;
        onMatchModeChange?: (next: TagMatchMode) => void;
        variant?: "sidebar" | "compact";
        /** Topics already chosen in the parent filter (used to scope/prioritize sidebar tags). */
        preferredTopics?: readonly string[];
        loading?: boolean;
        defaultOpen?: boolean;
        class?: string;
    } = $props();

    let query = $state("");
    let modalOpen = $state(false);
    let modalQuery = $state("");
    let activeTopic = $state<"ALL" | TopicCode>("ALL");
    let pickerExpanded = $state(false);
    let expandedGroups = $state<Record<string, boolean>>({});
    let initializedOpen = false;

    $effect(() => {
        if (!initializedOpen) {
            initializedOpen = true;
            if (defaultOpen) pickerExpanded = true;
        }
    });

    const selected = $derived(normalizeTagList(value));
    const selectedSet = $derived(new Set(selected));

    const trimmedQuery = $derived(query.trim().toLowerCase());
    const trimmedModalQuery = $derived(modalQuery.trim().toLowerCase());
    const availableTopics = $derived.by(() => {
        const present = new Set(tags.map((item) => item.topic));
        return TAG_TOPIC_ORDER.filter((code) => present.has(code));
    });

    function filterAndRank(list: readonly CatalogTag[], q: string): CatalogTag[] {
        if (!q) return [...list];
        return list
            .filter((item) => item.label.toLowerCase().includes(q) || item.slug.toLowerCase().includes(q))
            .sort((a, b) => {
                const aStarts = a.label.toLowerCase().startsWith(q) || a.slug.toLowerCase().startsWith(q);
                const bStarts = b.label.toLowerCase().startsWith(q) || b.slug.toLowerCase().startsWith(q);
                if (aStarts !== bStarts) return aStarts ? -1 : 1;
                return b.count - a.count || a.label.localeCompare(b.label);
            });
    }

    /** Flat ranked tag list for the narrow sidebar rail (no nested scrollbox or duplicate subject tabs). */
    const sidebarItems = $derived.by(() => {
        if (trimmedQuery) {
            return filterAndRank(tags, trimmedQuery).slice(0, 12);
        }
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

    const modalGroups = $derived.by(() => {
        const list = filterAndRank(tags, trimmedModalQuery);
        const groups = groupTagsByTopic(list);
        if (preferredTopics.length === 0) return groups;
        const preferred = new Set(preferredTopics);
        return [...groups].sort((a, b) => {
            const aPref = preferred.has(a.topic) ? 0 : 1;
            const bPref = preferred.has(b.topic) ? 0 : 1;
            if (aPref !== bPref) return aPref - bPref;
            return TAG_TOPIC_ORDER.indexOf(a.topic) - TAG_TOPIC_ORDER.indexOf(b.topic);
        });
    });

    /** Filtered tags for compact (modal/dialog) picker. */
    const compactFilteredTags = $derived.by(() => {
        const scoped = activeTopic === "ALL" ? tags : tags.filter((item) => item.topic === activeTopic);
        return filterAndRank(scoped, trimmedQuery);
    });

    const compactGroupedTags = $derived.by(() => {
        const groups = groupTagsByTopic(compactFilteredTags);
        if (preferredTopics.length === 0 || activeTopic !== "ALL") return groups;
        const preferred = new Set(preferredTopics);
        return [...groups].sort((a, b) => {
            const aPref = preferred.has(a.topic) ? 0 : 1;
            const bPref = preferred.has(b.topic) ? 0 : 1;
            if (aPref !== bPref) return aPref - bPref;
            return TAG_TOPIC_ORDER.indexOf(a.topic) - TAG_TOPIC_ORDER.indexOf(b.topic);
        });
    });

    const compactPreviewLimit = 6;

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

    function openCatalogModal() {
        modalQuery = query;
        modalOpen = true;
    }
</script>

{#snippet matchModeControl()}
    <div class="flex items-center justify-between gap-2">
        <span class="text-xs text-muted-foreground">
            {matchMode === "all" ? "Match all selected" : "Match any selected"}
        </span>
        <div
            class="inline-flex shrink-0 items-center rounded-md border border-border/80 bg-surface-container-low p-0.5"
            role="group"
            aria-label="Tag matching mode"
        >
            <button
                type="button"
                aria-pressed={matchMode === "any"}
                onclick={() => setMatchMode("any")}
                class={cn(
                    "rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors",
                    matchMode === "any"
                        ? "bg-surface-container-lowest text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                )}
            >
                Any
            </button>
            <button
                type="button"
                aria-pressed={matchMode === "all"}
                onclick={() => setMatchMode("all")}
                class={cn(
                    "rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors",
                    matchMode === "all"
                        ? "bg-surface-container-lowest text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                )}
            >
                All
            </button>
        </div>
    </div>
{/snippet}

<div class={cn("flex flex-col gap-2", className)}>
    {#if variant === "compact" && selected.length > 0}
        <div class="flex flex-wrap items-center gap-1.5">
            {#each selected as slug (slug)}
                <TagPill tag={slug} active removable size="xs" onremove={() => removeTag(slug)} />
            {/each}
            {#if selected.length >= 2}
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
        {@render matchModeControl()}
    {/if}

    {#if variant === "sidebar"}
        <!-- Sidebar variant: crisp search + flat scannable rows (no nested scrollbox) + spacious catalog modal -->
        <div class="relative">
            <Icon
                name="search"
                fontsize={15}
                class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground/75"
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
                    class="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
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
                onclick={openCatalogModal}
                class="mt-0.5 inline-flex h-7 items-center justify-between rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
                <span>All {tags.length} tags…</span>
                <Icon name="open_in_full" fontsize={13} class="opacity-70" />
            </button>
        {/if}

        <!-- Spacious Visual Tag Browser Modal -->
        <Modal
            bind:open={modalOpen}
            title="All technique tags"
            description="Select one or more techniques to filter problems."
            size="lg"
        >
            <div class="flex flex-col gap-4">
                <div class="flex flex-wrap items-center gap-3">
                    <div class="relative min-w-[14rem] flex-1">
                        <Icon
                            name="search"
                            fontsize={16}
                            class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                        />
                        <Input
                            type="search"
                            bind:value={modalQuery}
                            placeholder={`Search ${tags.length} tags…`}
                            aria-label="Search all tags"
                            class="h-9 pr-8 pl-9 text-sm md:h-9 md:pr-8 md:pl-9 md:text-sm"
                        />
                        {#if modalQuery}
                            <button
                                type="button"
                                aria-label="Reset modal tag search"
                                onclick={() => (modalQuery = "")}
                                class="absolute top-1/2 right-2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                            >
                                <Icon name="close" fontsize={14} />
                            </button>
                        {/if}
                    </div>

                    {#if selected.length >= 2}
                        {@render matchModeControl()}
                    {/if}
                </div>

                {#if selected.length > 0}
                    <div class="flex flex-wrap items-center gap-1.5 border-b border-border/60 pb-3">
                        <span class="mr-1 text-xs text-muted-foreground">Selected:</span>
                        {#each selected as slug (slug)}
                            <TagPill tag={slug} active removable size="xs" onremove={() => removeTag(slug)} />
                        {/each}
                        <button
                            type="button"
                            onclick={resetSelected}
                            class="ml-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                        >
                            Reset
                        </button>
                    </div>
                {/if}

                {#if modalGroups.length === 0}
                    <p class="py-8 text-center text-sm text-muted-foreground">No tags match “{modalQuery}”.</p>
                {:else}
                    <div class="flex flex-col gap-5">
                        {#each modalGroups as group (group.topic)}
                            <div class="flex flex-col gap-2">
                                <div class="flex items-center gap-2">
                                    <span class={cn("size-2 rounded-full", topicDotClass(group.topic))}></span>
                                    <h3 class="text-xs font-semibold text-foreground">{group.label}</h3>
                                    <span class="font-mono text-[11px] text-muted-foreground tabular-nums">
                                        {group.tags.length}
                                    </span>
                                </div>
                                <div class="flex flex-wrap gap-1.5">
                                    {#each group.tags as item (item.slug)}
                                        <TagPill
                                            tag={item.slug}
                                            count={item.count}
                                            size="sm"
                                            active={selectedSet.has(item.slug)}
                                            onclick={() => toggleTag(item.slug)}
                                            title={`${item.label} (${item.count.toLocaleString()} problems)`}
                                        />
                                    {/each}
                                </div>
                            </div>
                        {/each}
                    </div>
                {/if}
            </div>

            {#snippet footer()}
                <div class="flex w-full items-center justify-between gap-2">
                    <span class="text-xs text-muted-foreground">
                        {selected.length === 0
                            ? "No tags selected"
                            : `${selected.length} tag${selected.length === 1 ? "" : "s"} selected`}
                    </span>
                    <Button variant="primary" size="sm" onclick={() => (modalOpen = false)}>Done</Button>
                </div>
            {/snippet}
        </Modal>
    {:else}
        <!-- Compact variant: used inside Practice Session Editor & Timed Set dialogs -->
        <button
            type="button"
            aria-expanded={pickerExpanded}
            onclick={() => (pickerExpanded = !pickerExpanded)}
            class="flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-surface-container-lowest px-2.5 text-left text-xs text-muted-foreground shadow-xs transition-colors hover:border-ring/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
            <span class="flex min-w-0 items-center gap-1.5 truncate">
                <Icon name="tag" fontsize={15} class="shrink-0 opacity-75" />
                <span class="truncate">
                    {#if selected.length === 0}
                        Choose technique tags…
                    {:else}
                        {selected.length} tag{selected.length === 1 ? "" : "s"} selected · Edit tags
                    {/if}
                </span>
            </span>
            <Icon
                name="keyboard_arrow_down"
                fontsize={16}
                class={cn("shrink-0 transition-transform duration-150", pickerExpanded && "rotate-180")}
            />
        </button>

        {#if pickerExpanded}
            <div class="flex flex-col gap-2.5 rounded-lg border border-border/80 bg-surface-container-low/45 p-2.5">
                <div class="relative">
                    <Icon
                        name="search"
                        fontsize={15}
                        class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground/80"
                    />
                    <Input
                        type="search"
                        bind:value={query}
                        placeholder={tags.length > 0 ? `Search ${tags.length} tags…` : "Search tags…"}
                        aria-label="Filter tags"
                        class="h-8 py-1 pr-7 pl-8 text-xs md:h-8 md:pr-7 md:pl-8 md:text-xs"
                    />
                    {#if query}
                        <button
                            type="button"
                            aria-label="Reset tag search"
                            onclick={() => (query = "")}
                            class="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                            <Icon name="close" fontsize={13} />
                        </button>
                    {/if}
                </div>

                {#if availableTopics.length > 1}
                    <div class="flex flex-wrap items-center gap-1" role="tablist" aria-label="Filter tags by subject">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTopic === "ALL"}
                            onclick={() => (activeTopic = "ALL")}
                            class={cn(
                                "inline-flex h-6 shrink-0 items-center rounded-md px-2 text-[11px] font-medium transition-colors",
                                activeTopic === "ALL"
                                    ? "bg-primary-soft text-primary-soft-foreground"
                                    : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
                            )}
                        >
                            All
                        </button>
                        {#each availableTopics as code (code)}
                            <button
                                type="button"
                                role="tab"
                                aria-selected={activeTopic === code}
                                onclick={() => (activeTopic = code)}
                                class={cn(
                                    "inline-flex h-6 shrink-0 items-center rounded-md px-2 text-[11px] font-medium transition-colors",
                                    activeTopic === code
                                        ? "bg-primary-soft text-primary-soft-foreground"
                                        : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
                                )}
                            >
                                {TOPIC_SHORT_LABELS[code]}
                            </button>
                        {/each}
                    </div>
                {/if}

                <div class="max-h-52 overflow-y-auto pr-0.5 [scrollbar-width:thin]">
                    {#if loading && tags.length === 0}
                        <div class="flex flex-wrap gap-1.5 py-1" role="status" aria-label="Loading tags">
                            {#each Array(8) as _, idx (idx)}
                                <span class="h-6 w-20 animate-pulse rounded-md bg-surface-container"></span>
                            {/each}
                        </div>
                    {:else if compactFilteredTags.length === 0}
                        <p class="py-3 text-center text-xs text-muted-foreground">No matching tags.</p>
                    {:else if trimmedQuery || activeTopic !== "ALL"}
                        <div class="flex flex-wrap gap-1.5 py-0.5">
                            {#each compactFilteredTags as item (item.slug)}
                                <TagPill
                                    tag={item.slug}
                                    count={item.count}
                                    size="xs"
                                    active={selectedSet.has(item.slug)}
                                    onclick={() => toggleTag(item.slug)}
                                    title={`${item.label} (${item.count.toLocaleString()} problems)`}
                                />
                            {/each}
                        </div>
                    {:else}
                        <div class="flex flex-col gap-3 py-0.5">
                            {#each compactGroupedTags as group (group.topic)}
                                {const isGroupExpanded = $derived(Boolean(expandedGroups[group.topic]))}
                                {const visibleItems = $derived(
                                    isGroupExpanded ? group.tags : group.tags.slice(0, compactPreviewLimit),
                                )}
                                {const hiddenCount = $derived(group.tags.length - visibleItems.length)}
                                <div class="flex flex-col gap-1.5">
                                    <div class="flex items-center justify-between gap-2">
                                        <span class="text-xs font-medium text-muted-foreground">
                                            {group.label}
                                        </span>
                                        <span class="font-mono text-[10px] text-muted-foreground/75 tabular-nums">
                                            {group.tags.length}
                                        </span>
                                    </div>
                                    <div class="flex flex-wrap gap-1.5">
                                        {#each visibleItems as item (item.slug)}
                                            <TagPill
                                                tag={item.slug}
                                                count={item.count}
                                                size="xs"
                                                active={selectedSet.has(item.slug)}
                                                onclick={() => toggleTag(item.slug)}
                                                title={`${item.label} (${formatTagCount(item.count)} problems)`}
                                            />
                                        {/each}
                                        {#if hiddenCount > 0}
                                            <button
                                                type="button"
                                                onclick={() => (expandedGroups[group.topic] = true)}
                                                class="inline-flex h-6 items-center rounded-md border border-dashed border-border px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:border-input hover:bg-surface-container-low hover:text-foreground"
                                            >
                                                {`+${hiddenCount} tags`}
                                            </button>
                                        {:else if isGroupExpanded && group.tags.length > compactPreviewLimit}
                                            <button
                                                type="button"
                                                onclick={() => (expandedGroups[group.topic] = false)}
                                                class="inline-flex h-6 items-center rounded-md px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                                            >
                                                Less
                                            </button>
                                        {/if}
                                    </div>
                                </div>
                            {/each}
                        </div>
                    {/if}
                </div>
            </div>
        {/if}
    {/if}
</div>
