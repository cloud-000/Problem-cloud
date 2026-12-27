<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { Subtabs } from "#lib/components/subtabs/index.js";
    import { TagPill } from "#lib/components/tags/index.js";
    import { eloRangeToDifficulty, formatDifficultyRange } from "#lib/difficulty-scale.js";
    import {
        PROBLEM_SORT_OPTIONS,
        topicLabel,
        type Filters as FilterValues,
        type Level,
        type ProblemSort,
    } from "#lib/library.js";
    import type { LibraryDensity } from "./ResultList.svelte";

    type FilterChip = { key: keyof FilterValues; label: string };

    let {
        tab,
        filters,
        loading,
        resultCount,
        hasMore,
        discoverHint,
        problemSort,
        showProblemTags,
        density,
        seriesName,
        onSortChange,
        onShuffle,
        onToggleShowTags,
        onDensityChange,
        onRemoveScope,
        onToggleTag,
        onFlipTagMatch,
        onRemoveFilter,
        onResetAll,
    }: {
        tab: Level;
        filters: FilterValues;
        loading: boolean;
        resultCount: number;
        hasMore: boolean;
        discoverHint: string | null;
        problemSort: ProblemSort;
        showProblemTags: boolean;
        density: LibraryDensity;
        seriesName: string;
        onSortChange: (sort: string) => void;
        onShuffle: () => void;
        onToggleShowTags: () => void;
        onDensityChange: (next: LibraryDensity) => void;
        onRemoveScope: (scope: "series" | "test") => void;
        onToggleTag: (slug: string) => void;
        onFlipTagMatch: () => void;
        onRemoveFilter: (key: keyof FilterValues) => void;
        onResetAll: () => void;
    } = $props();

    const selectedTags = $derived(filters.tags ?? []);

    const activeFilterChips = $derived.by<FilterChip[]>(() => {
        const chips: FilterChip[] = [];
        const add = (key: keyof FilterValues, label: string, active = true) => {
            if (active) chips.push({ key, label });
        };
        const readable = (value: string) => value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());

        add(
            "topic",
            `Subject: ${filters.topic?.map((topic) => topicLabel(topic) ?? topic).join(", ")}`,
            Boolean(filters.topic?.length),
        );
        add("divisions", `Division: ${filters.divisions?.join(", ")}`, Boolean(filters.divisions?.length));
        add("formats", `Format: ${filters.formats?.join(", ")}`, Boolean(filters.formats?.length));
        if (filters.problemNumbers) {
            const [lo, hi] = filters.problemNumbers;
            add("problemNumbers", lo === hi ? `Problem #${lo}` : `Problems #${lo}–${hi}`);
        }
        add("year", `Years: ${filters.year?.[0]}–${filters.year?.[1]}`, Boolean(filters.year));
        add("type", `Types: ${filters.type?.join(", ")}`, Boolean(filters.type?.length));
        add(
            "difficulty",
            filters.difficulty
                ? `Difficulty: ${formatDifficultyRange(eloRangeToDifficulty(filters.difficulty))}`
                : "",
            Boolean(filters.difficulty),
        );
        add("quality", `Quality: ${filters.quality?.[0]}–${filters.quality?.[1]}★`, Boolean(filters.quality));
        add(
            "reviewStatus",
            `Status: ${filters.reviewStatus?.map(readable).join(", ")}`,
            Boolean(filters.reviewStatus?.length),
        );
        add("mastery", `Mastery: ${filters.mastery?.map(readable).join(", ")}`, Boolean(filters.mastery?.length));
        add("engagement", `Plan: ${filters.engagement?.map(readable).join(", ")}`, Boolean(filters.engagement?.length));
        if (filters.isOfficial != null) add("isOfficial", filters.isOfficial ? "Official" : "Not official");
        if (filters.isComputational != null)
            add("isComputational", filters.isComputational ? "Computational" : "Not computational");
        if (filters.verified != null) add("verified", filters.verified ? "Verified" : "Not verified");
        return chips;
    });

    const hasActiveChipsBar = $derived(
        (filters.seriesId != null && filters.testId == null) ||
            selectedTags.length > 0 ||
            activeFilterChips.length > 0,
    );

    const countUnit = $derived(
        tab === "problems"
            ? resultCount === 1 && !hasMore
                ? "problem"
                : "problems"
            : tab === "tests"
              ? resultCount === 1 && !hasMore
                  ? "test"
                  : "tests"
              : "series",
    );
</script>

<div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex flex-wrap items-center gap-2 type-caption text-muted-foreground">
        <span class="font-medium text-foreground/85 tabular-nums" aria-live="polite">
            {#if loading}
                Searching…
            {:else}
                {resultCount}{hasMore ? "+" : ""} {countUnit}
            {/if}
        </span>
        {#if discoverHint}
            <span class="text-border" aria-hidden="true">·</span>
            <span>{discoverHint}</span>
        {/if}
    </div>

    {#if tab === "problems"}
        <div class="flex flex-wrap items-center gap-1.5">
            <div class="w-36">
                <Select
                    options={PROBLEM_SORT_OPTIONS}
                    value={problemSort}
                    onchange={onSortChange}
                    aria-label="Sort problems"
                    class="[&>button]:h-8 [&>button]:py-0 [&>button]:text-xs [&>button]:md:h-8 [&>button]:md:text-xs"
                />
            </div>

            {#if problemSort === "discover"}
                <Button
                    variant="outline"
                    size="icon-sm"
                    class="size-8 text-muted-foreground hover:text-foreground"
                    disabled={loading}
                    aria-label="Shuffle discover feed"
                    title="Shuffle"
                    onclick={onShuffle}
                >
                    <Icon name="shuffle" fontsize={15} />
                </Button>
            {/if}

            <Button
                variant={showProblemTags ? "outline" : "soft"}
                size="sm"
                class="h-8 gap-1.5 px-2.5 text-xs"
                aria-pressed={showProblemTags}
                title={showProblemTags
                    ? "Tags shown on problems (click to spoil-protect)"
                    : "Tags masked on problems (click to reveal)"}
                onclick={onToggleShowTags}
            >
                <Icon name={showProblemTags ? "visibility" : "visibility_off"} fontsize={15} />
                <span class="hidden sm:inline">Tags</span>
            </Button>

            <Subtabs
                variant="pill"
                size="sm"
                inline
                value={density}
                onchange={(v) => onDensityChange(v as LibraryDensity)}
            >
                <Subtabs.List aria-label="Problem list density" class="h-8 p-0.5">
                    <Subtabs.Trigger
                        value="full"
                        title="Full inline cards"
                        class="h-full min-h-0 gap-1 px-2 py-0 md:min-h-0"
                    >
                        <Icon name="stack" fontsize={15} />
                        <span class="hidden md:inline">Full</span>
                    </Subtabs.Trigger>
                    <Subtabs.Trigger
                        value="compact"
                        title="Compact scannable list"
                        class="h-full min-h-0 gap-1 px-2 py-0 md:min-h-0"
                    >
                        <Icon name="list" fontsize={15} />
                        <span class="hidden md:inline">Compact</span>
                    </Subtabs.Trigger>
                </Subtabs.List>
            </Subtabs>
        </div>
    {/if}
</div>

{#if hasActiveChipsBar}
    <div class="flex flex-wrap items-center gap-1.5">
        {#if filters.seriesId != null && filters.testId == null}
            <span
                class="inline-flex h-6 items-center gap-1 rounded-md border border-primary/25 bg-primary-soft pl-2 pr-1 text-[11px] font-medium text-primary-soft-foreground"
            >
                {seriesName}
                <button
                    type="button"
                    class="inline-flex size-4 items-center justify-center rounded-sm text-primary-soft-foreground/80 hover:bg-primary/15 hover:text-primary-soft-foreground"
                    aria-label={`Remove ${seriesName} scope`}
                    onclick={() => onRemoveScope("series")}
                >
                    <Icon name="close" fontsize={12} />
                </button>
            </span>
        {/if}

        {#each selectedTags as slug (slug)}
            <TagPill tag={slug} active removable size="xs" onremove={() => onToggleTag(slug)} />
        {/each}

        {#if selectedTags.length >= 2}
            <button
                type="button"
                onclick={onFlipTagMatch}
                title="Switch between matching all tags vs any tag"
                class="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-surface-container-low px-2 font-mono text-[10px] font-semibold tracking-wide text-muted-foreground uppercase transition-colors hover:border-input hover:text-foreground"
            >
                {(filters.tagMatch ?? "all") === "all" ? "Match: All" : "Match: Any"}
            </button>
        {/if}

        {#each activeFilterChips as chip (chip.key)}
            <span
                class="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-surface-container-lowest pl-2 pr-1 text-[11px] font-medium text-foreground shadow-xs"
            >
                {chip.label}
                <button
                    type="button"
                    class="inline-flex size-4 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label={`Remove ${chip.label} filter`}
                    onclick={() => onRemoveFilter(chip.key)}
                >
                    <Icon name="close" fontsize={12} />
                </button>
            </span>
        {/each}

        <button
            type="button"
            onclick={onResetAll}
            class="px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
            Reset all
        </button>
    </div>
{/if}
