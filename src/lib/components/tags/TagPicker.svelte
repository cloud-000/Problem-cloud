<script lang="ts">
    import { Combobox, type NormalizedOption } from "#lib/components/combobox/index.js";
    import { Subtabs } from "#lib/components/subtabs/index.js";
    import {
        formatTagCount,
        normalizeTagList,
        tagLabel,
        type CatalogTag,
        type TagMatchMode,
    } from "#lib/tags.js";
    import { cn } from "#lib/utils.js";
    import { filterAndRankTags, topicDotClass } from "./topic-style";

    let {
        tags = [],
        value = $bindable<string[]>([]),
        matchMode = $bindable<TagMatchMode>("all"),
        onchange,
        onMatchModeChange,
        preferredTopics = [],
        loading = false,
        class: className,
    }: {
        tags: readonly CatalogTag[];
        value?: string[];
        matchMode?: TagMatchMode;
        onchange?: (next: string[]) => void;
        onMatchModeChange?: (next: TagMatchMode) => void;
        /** Topics already chosen in the parent filter (used to scope/prioritize tags). */
        preferredTopics?: readonly string[];
        loading?: boolean;
        class?: string;
    } = $props();

    let query = $state("");

    const selected = $derived(normalizeTagList(value));
    const trimmedQuery = $derived(query.trim().toLowerCase());
    const tagBySlug = $derived(new Map(tags.map((item) => [item.slug, item])));

    /** Ranked tag options (preferred subjects first, then popularity; prefix matches first while typing). */
    const tagOptions = $derived.by(() => {
        const preferred = new Set(preferredTopics);
        const ranked = trimmedQuery
            ? filterAndRankTags(tags, trimmedQuery)
            : [...tags].sort((a, b) => {
                  const aPref = preferred.size > 0 && preferred.has(a.topic) ? 0 : 1;
                  const bPref = preferred.size > 0 && preferred.has(b.topic) ? 0 : 1;
                  if (aPref !== bPref) return aPref - bPref;
                  return b.count - a.count || a.label.localeCompare(b.label);
              });
        const out = ranked.map((item) => ({ value: item.slug, label: item.label }));
        const seen = new Set(out.map((o) => o.value));
        // Ensure already-selected tags always resolve to readable labels even while filtering.
        for (const slug of selected) {
            if (!seen.has(slug)) {
                out.push({ value: slug, label: tagBySlug.get(slug)?.label ?? tagLabel(slug) });
            }
        }
        return out;
    });

    function matchTagOption(option: NormalizedOption, rawQuery: string): boolean {
        const q = rawQuery.trim().toLowerCase();
        if (!q) return true;
        return option.label.toLowerCase().includes(q) || option.value.toLowerCase().includes(q);
    }

    function setMatchMode(mode: TagMatchMode) {
        if (matchMode === mode) return;
        matchMode = mode;
        onMatchModeChange?.(mode);
    }
</script>

<div class={cn("flex flex-col gap-2", className)}>
    <Combobox
        bind:value={
            () => selected,
            (next) => {
                const normalized = normalizeTagList(next);
                value = normalized;
                onchange?.(normalized);
            }
        }
        bind:query
        options={tagOptions}
        matcher={matchTagOption}
        strict
        disabled={loading && tags.length === 0}
        placeholder={loading && tags.length === 0 ? "Loading tags…" : "All tags"}
        inputPlaceholder="Add tag"
        aria-label="Technique tags"
    >
        {#snippet optionItem(option)}
            {const meta = $derived(tagBySlug.get(option.value))}
            <span class="flex min-w-0 flex-1 items-center justify-between gap-2">
                <span class="flex min-w-0 items-center gap-2">
                    {#if meta}
                        <span
                            class={cn("size-1.5 shrink-0 rounded-full", topicDotClass(meta.topic))}
                            aria-hidden="true"
                        ></span>
                    {/if}
                    <span class="truncate">{option.label}</span>
                </span>
                {#if meta}
                    <span class="shrink-0 font-mono text-[11px] text-muted-foreground/75 tabular-nums">
                        {formatTagCount(meta.count)}
                    </span>
                {/if}
            </span>
        {/snippet}
    </Combobox>

    {#if selected.length >= 2}
        <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-muted-foreground">
                {matchMode === "all" ? "Match all" : "Match any"}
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
</div>
