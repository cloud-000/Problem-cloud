<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Modal } from "#lib/components/modal/index.js";
    import { Subtabs } from "#lib/components/subtabs/index.js";
    import {
        TAG_TOPIC_ORDER,
        groupTagsByTopic,
        type CatalogTag,
        type TagMatchMode,
    } from "#lib/tags.js";
    import { cn } from "#lib/utils.js";
    import TagPill from "./TagPill.svelte";
    import { filterAndRankTags, topicDotClass } from "./topic-style";

    let {
        open = $bindable(false),
        tags = [],
        selected = [],
        matchMode = "all",
        preferredTopics = [],
        initialQuery = "",
        onToggle,
        onRemove,
        onReset,
        onMatchModeChange,
    }: {
        open: boolean;
        tags: readonly CatalogTag[];
        selected: readonly string[];
        matchMode: TagMatchMode;
        preferredTopics?: readonly string[];
        initialQuery?: string;
        onToggle: (slug: string) => void;
        onRemove: (slug: string) => void;
        onReset: () => void;
        onMatchModeChange: (mode: TagMatchMode) => void;
    } = $props();

    let query = $state("");
    let wasOpen = false;

    $effect(() => {
        if (open && !wasOpen) query = initialQuery;
        wasOpen = open;
    });

    const selectedSet = $derived(new Set(selected));
    const trimmedQuery = $derived(query.trim().toLowerCase());

    const groups = $derived.by(() => {
        const list = filterAndRankTags(tags, trimmedQuery);
        const grouped = groupTagsByTopic(list);
        if (preferredTopics.length === 0) return grouped;
        const preferred = new Set(preferredTopics);
        return [...grouped].sort((a, b) => {
            const aPref = preferred.has(a.topic) ? 0 : 1;
            const bPref = preferred.has(b.topic) ? 0 : 1;
            if (aPref !== bPref) return aPref - bPref;
            return TAG_TOPIC_ORDER.indexOf(a.topic) - TAG_TOPIC_ORDER.indexOf(b.topic);
        });
    });
</script>

<Modal
    bind:open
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
                    class="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                    type="search"
                    bind:value={query}
                    placeholder={`Search ${tags.length} tags…`}
                    aria-label="Search all tags"
                    class="h-9 pr-8 pl-9 text-sm md:h-9 md:pr-8 md:pl-9 md:text-sm"
                />
                {#if query}
                    <button
                        type="button"
                        aria-label="Reset tag search"
                        onclick={() => (query = "")}
                        class="absolute top-1/2 right-2 z-10 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                        <Icon name="close" fontsize={14} />
                    </button>
                {/if}
            </div>

            {#if selected.length >= 2}
                <div class="flex items-center gap-2">
                    <span class="text-xs text-muted-foreground">
                        {matchMode === "all" ? "Match all" : "Match any"}
                    </span>
                    <Subtabs
                        variant="pill"
                        size="sm"
                        inline
                        value={matchMode}
                        onchange={(v) => onMatchModeChange(v as TagMatchMode)}
                    >
                        <Subtabs.List aria-label="Tag matching mode" class="h-8 p-0.5">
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
        </div>

        {#if selected.length > 0}
            <div class="flex flex-wrap items-center gap-1.5 border-b border-border/60 pb-3">
                <span class="mr-1 text-xs text-muted-foreground">Selected:</span>
                {#each selected as slug (slug)}
                    <TagPill tag={slug} active removable size="xs" onremove={() => onRemove(slug)} />
                {/each}
                <button
                    type="button"
                    onclick={onReset}
                    class="ml-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                    Reset
                </button>
            </div>
        {/if}

        {#if groups.length === 0}
            <p class="py-8 text-center text-sm text-muted-foreground">No tags match “{query}”.</p>
        {:else}
            <div class="flex flex-col gap-5">
                {#each groups as group (group.topic)}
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
                                    onclick={() => onToggle(item.slug)}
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
            <Button variant="primary" size="sm" onclick={() => (open = false)}>Done</Button>
        </div>
    {/snippet}
</Modal>
