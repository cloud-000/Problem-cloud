<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { Combobox, type Option } from "#lib/components/combobox/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { RangeSlider } from "#lib/components/range-slider/index.js";
    import { TagPicker } from "#lib/components/tags/index.js";
    import { TriStateSwitch, type TriState } from "#lib/components/toggle/index.js";
    import {
        DIFFICULTY_SCALE_MAX,
        DIFFICULTY_SCALE_MIN,
        DIFFICULTY_SCALE_STEP,
        difficultyAnchorLabel,
        difficultyRangeToElo,
        eloRangeToDifficulty,
        formatDifficultyLevel,
        formatDifficultyRange,
    } from "#lib/difficulty-scale.js";
    import {
        boolToTri,
        triToBool,
        TOPICS,
        YEAR_RANGE,
        DIFFICULTY_RANGE,
        QUALITY_RANGE,
        type Filters,
    } from "#lib/library.js";
    import type { LibraryView, LibraryAction } from "#lib/library/view.js";
    import { PROBLEM_STATUS_LABELS, type ProblemStatus } from "#lib/debrief.js";
    import type { CatalogTag, TagMatchMode } from "#lib/tags.js";
    import { cn } from "#lib/utils.js";
    import SeriesScopeFields from "./SeriesScopeFields.svelte";

    type Supabase = SupabaseClient<Database>;

    let {
        view,
        onaction,
        seriesOptions,
        tagCatalog = [],
        tagsLoading = false,
        showProgressFilters = true,
        supabase,
        testSeriesId,
    }: {
        view: LibraryView;
        onaction: (action: LibraryAction) => void;
        seriesOptions: Option[];
        tagCatalog?: readonly CatalogTag[];
        tagsLoading?: boolean;
        showProgressFilters?: boolean;
        supabase: Supabase;
        testSeriesId?: number;
    } = $props();

    const level = $derived(view.tab);
    const f: Filters = $derived(view.filters);
    const selectedSeriesId = $derived(f.seriesId ?? testSeriesId);
    const lockedTest = $derived(f.testId);
    const isOfficial = $derived(boolToTri(f.isOfficial));
    const isComputational = $derived(boolToTri(f.isComputational));
    const verified = $derived(boolToTri(f.verified));
    const year = $derived(f.year ?? YEAR_RANGE);
    const difficultyLevels = $derived(eloRangeToDifficulty(f.difficulty ?? DIFFICULTY_RANGE));
    const difficultyAnchorHint = $derived.by(() => {
        if (!f.difficulty) return "";
        const lo = difficultyAnchorLabel(difficultyLevels[0]);
        const hi = difficultyAnchorLabel(difficultyLevels[1]);
        if (!lo && !hi) return "";
        return lo === hi ? lo : `${lo} – ${hi}`;
    });
    const quality = $derived(f.quality ?? QUALITY_RANGE);
    const selectedTopics = $derived(new Set(f.topic ?? []));
    const selectedStatuses = $derived(new Set(f.reviewStatus ?? []));
    const hasMoreFiltersActive = $derived(
        Boolean(f.quality) || f.isComputational != null || f.verified != null,
    );

    const topicItems = TOPICS.map((option) => option as { value: string; label: string });

    const statusOptions: { value: ProblemStatus; label: string }[] = [
        { value: "unseen", label: PROBLEM_STATUS_LABELS.unseen },
        { value: "needs_work", label: PROBLEM_STATUS_LABELS.needs_work },
        { value: "in_review", label: PROBLEM_STATUS_LABELS.in_review },
        { value: "mastered", label: PROBLEM_STATUS_LABELS.mastered },
    ];

    function patch(filters: Filters) {
        onaction({ type: "patch", filters });
    }

    function toggleTopic(code: string) {
        const current = f.topic ?? [];
        const next = current.includes(code) ? current.filter((item) => item !== code) : [...current, code];
        patch({ topic: next });
    }

    function toggleStatus(status: ProblemStatus) {
        const current = f.reviewStatus ?? [];
        const next = current.includes(status) ? current.filter((item) => item !== status) : [...current, status];
        patch({ reviewStatus: next });
    }

    function onDifficultyChange(range: [number, number]) {
        if (range[0] <= DIFFICULTY_SCALE_MIN && range[1] >= DIFFICULTY_SCALE_MAX) {
            patch({ difficulty: undefined });
            return;
        }
        const [eloLo, eloHi] = difficultyRangeToElo(range);
        patch({
            difficulty: [
                range[0] <= DIFFICULTY_SCALE_MIN ? DIFFICULTY_RANGE[0] : eloLo,
                range[1] >= DIFFICULTY_SCALE_MAX ? DIFFICULTY_RANGE[1] : eloHi,
            ],
        });
    }

    function onTagsChange(nextTags: string[]) {
        patch({ tags: nextTags });
    }

    function onTagMatchChange(nextMode: TagMatchMode) {
        patch({ tagMatch: nextMode });
    }

    /** Human-readable current state of a tri-state filter (neutral = "Any"). */
    function triText(v: TriState, on: string, off: string): string {
        return v === "on" ? on : v === "off" ? off : "Any";
    }
</script>

{#snippet sectionLabel(title: string)}
    <span class="text-xs font-medium text-muted-foreground">{title}</span>
{/snippet}

{#snippet seriesScope()}
    {#if selectedSeriesId != null}
        {#key selectedSeriesId}
            <SeriesScopeFields
                seriesId={selectedSeriesId}
                testId={lockedTest}
                {supabase}
                bind:divisions={() => f.divisions ?? [], (value) => patch({ divisions: value })}
                bind:formats={() => f.formats ?? [], (value) => patch({ formats: value })}
                bind:problemNumbers={() => f.problemNumbers, (value) => patch({ problemNumbers: value })}
                bind:yearRange={() => f.year, (value) => patch({ year: value })}
                clampOnLoad={false}
                showDivisionFormat={!lockedTest}
                showProblemNumbers={level === "problems"}
                showYear={!lockedTest}
            />
        {/key}
    {/if}
{/snippet}

<div class="flex flex-col gap-5">
    {#if level === "series"}
        <section class="flex flex-col gap-2.5" aria-label="Series attributes">
            <div class="flex items-center justify-between gap-4">
                {@render sectionLabel("Official")}
                <div class="flex items-center gap-2">
                    <span class="text-xs text-muted-foreground"
                        >{triText(isOfficial, "Official", "Not official")}</span
                    >
                    <TriStateSwitch
                        bind:value={() => isOfficial, (value) => patch({ isOfficial: triToBool(value) })}
                        size="sm"
                    />
                </div>
            </div>
        </section>
    {:else if level === "tests"}
        <section class="flex flex-col gap-3" aria-label="Test scope">
            {#if !lockedTest}
                <div class="flex flex-col gap-1.5">
                    {@render sectionLabel("Series")}
                    <Combobox
                        options={seriesOptions}
                        strict
                        max={1}
                        bind:value={
                            () => (selectedSeriesId != null ? [String(selectedSeriesId)] : []),
                            (value) => patch({ seriesId: value[0] ? Number(value[0]) : undefined })
                        }
                        placeholder="All series…"
                    />
                </div>
            {/if}
            {@render seriesScope()}
            <div class="flex flex-col gap-1.5">
                {@render sectionLabel("Type")}
                <Combobox
                    bind:value={() => f.type ?? [], (value) => patch({ type: value })}
                    placeholder="Any type…"
                    inputPlaceholder="Add type…"
                />
            </div>
        </section>

        {#if selectedSeriesId == null}
            <section class="flex flex-col gap-2 border-t border-border/60 pt-4" aria-label="Test year">
                <div class="flex items-center justify-between gap-2">
                    {@render sectionLabel("Year")}
                    <span class="font-mono text-xs text-foreground/90 tabular-nums">
                        {f.year ? `${year[0]}–${year[1]}` : "Any"}
                    </span>
                </div>
                <RangeSlider
                    bind:value={() => year, (value) => patch({ year: value })}
                    min={Math.min(YEAR_RANGE[0], year[0])}
                    max={Math.max(YEAR_RANGE[1], year[1])}
                    step={1}
                    showBounds={false}
                    label="Year"
                />
            </section>
        {/if}

        <section class="flex flex-col gap-2.5 border-t border-border/60 pt-4" aria-label="Test attributes">
            <div class="flex items-center justify-between gap-4">
                {@render sectionLabel("Computational")}
                <div class="flex items-center gap-2">
                    <span class="text-xs text-muted-foreground"
                        >{triText(isComputational, "Yes", "No")}</span
                    >
                    <TriStateSwitch
                        bind:value={() => isComputational, (value) => patch({ isComputational: triToBool(value) })}
                        size="sm"
                    />
                </div>
            </div>
        </section>
    {:else}
        <!-- Contest / Series -->
        <section class="flex flex-col gap-2" aria-label="Contest scope">
            {@render sectionLabel("Contest")}
            {#if !lockedTest}
                <Combobox
                    options={seriesOptions}
                    strict
                    max={1}
                    bind:value={
                        () => (selectedSeriesId != null ? [String(selectedSeriesId)] : []),
                        (value) => patch({ seriesId: value[0] ? Number(value[0]) : undefined })
                    }
                    placeholder="All series…"
                    aria-label="Filter by contest series"
                />
            {/if}
            {@render seriesScope()}
        </section>

        <!-- Subject -->
        <section class="flex flex-col gap-2 border-t border-border/60 pt-4" aria-label="Subject">
            {@render sectionLabel("Subject")}
            <div class="grid grid-cols-2 gap-1.5" role="group" aria-label="Filter by subject">
                {#each topicItems as topic (topic.value)}
                    {const active = $derived(selectedTopics.has(topic.value))}
                    <button
                        type="button"
                        aria-pressed={active}
                        onclick={() => toggleTopic(topic.value)}
                        class={cn(
                            "inline-flex h-7 items-center justify-center rounded-md border px-2 text-xs font-medium transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                            active
                                ? "border-primary/30 bg-primary-soft text-primary-soft-foreground"
                                : "border-border/70 bg-transparent text-foreground/80 hover:border-input hover:bg-surface-container-low hover:text-foreground",
                        )}
                    >
                        <span class="truncate">{topic.label}</span>
                    </button>
                {/each}
            </div>
        </section>

        <!-- Tags -->
        <section class="flex flex-col gap-2 border-t border-border/60 pt-4" aria-label="Tags">
            <div class="flex items-center justify-between gap-2">
                {@render sectionLabel("Tags")}
                {#if (f.tags?.length ?? 0) > 0}
                    <button
                        type="button"
                        onclick={() => onTagsChange([])}
                        class="text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                        Reset
                    </button>
                {/if}
            </div>
            <TagPicker
                tags={tagCatalog}
                loading={tagsLoading}
                preferredTopics={f.topic ?? []}
                value={f.tags ?? []}
                matchMode={f.tagMatch ?? "all"}
                onchange={onTagsChange}
                onMatchModeChange={onTagMatchChange}
            />
        </section>

        <!-- Difficulty -->
        <section class="flex flex-col gap-2 border-t border-border/60 pt-4" aria-label="Difficulty">
            <div class="flex items-center justify-between gap-2">
                {@render sectionLabel("Difficulty")}
                <span
                    class={cn(
                        "font-mono text-xs tabular-nums",
                        f.difficulty ? "font-medium text-foreground" : "text-muted-foreground",
                    )}
                >
                    {f.difficulty ? formatDifficultyRange(difficultyLevels) : "Any"}
                </span>
            </div>
            <RangeSlider
                bind:value={() => difficultyLevels, onDifficultyChange}
                min={DIFFICULTY_SCALE_MIN}
                max={DIFFICULTY_SCALE_MAX}
                step={DIFFICULTY_SCALE_STEP}
                showBounds={false}
                formatValue={(v) => formatDifficultyLevel(v)}
                label="Difficulty"
            />
            {#if difficultyAnchorHint}
                <p class="text-[11px] text-muted-foreground">{difficultyAnchorHint}</p>
            {/if}
        </section>

        <!-- Progress -->
        {#if showProgressFilters}
            <section class="flex flex-col gap-2 border-t border-border/60 pt-4" aria-label="Progress status">
                {@render sectionLabel("Progress")}
                <div class="grid grid-cols-2 gap-1.5" role="group" aria-label="Filter by status">
                    {#each statusOptions as opt (opt.value)}
                        {const active = $derived(selectedStatuses.has(opt.value))}
                        <button
                            type="button"
                            aria-pressed={active}
                            onclick={() => toggleStatus(opt.value)}
                            class={cn(
                                "inline-flex h-7 items-center justify-center rounded-md border px-2 text-xs font-medium transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                                active
                                    ? "border-primary/30 bg-primary-soft text-primary-soft-foreground"
                                    : "border-border/70 bg-transparent text-foreground/80 hover:border-input hover:bg-surface-container-low hover:text-foreground",
                            )}
                        >
                            <span class="truncate">{opt.label}</span>
                        </button>
                    {/each}
                </div>
            </section>
        {/if}

        <!-- More filters -->
        <details class="group border-t border-border/60 pt-3.5" open={hasMoreFiltersActive}>
            <summary
                class="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden"
            >
                <span class="inline-flex items-center gap-1.5">
                    <span>More filters</span>
                    {#if hasMoreFiltersActive}
                        <span class="size-1.5 rounded-full bg-primary" aria-hidden="true"></span>
                    {/if}
                </span>
                <Icon
                    name="keyboard_arrow_down"
                    fontsize={16}
                    class="transition-transform group-open:rotate-180"
                    aria-hidden="true"
                />
            </summary>

            <div class="mt-3.5 flex flex-col gap-4">
                <div class="flex flex-col gap-1.5">
                    <div class="flex items-center justify-between gap-2">
                        {@render sectionLabel("Quality")}
                        <span
                            class={cn(
                                "font-mono text-xs tabular-nums",
                                f.quality ? "font-medium text-foreground" : "text-muted-foreground",
                            )}
                        >
                            {f.quality ? `${quality[0]}–${quality[1]}★` : "Any"}
                        </span>
                    </div>
                    <RangeSlider
                        bind:value={() => quality, (value) => patch({ quality: value })}
                        min={QUALITY_RANGE[0]}
                        max={QUALITY_RANGE[1]}
                        step={1}
                        showBounds={false}
                        formatValue={(v) => `${v}★`}
                        label="Quality"
                    />
                </div>

                <div class="flex items-center justify-between gap-4">
                    {@render sectionLabel("Computational")}
                    <div class="flex items-center gap-2">
                        <span class="text-xs text-muted-foreground">{triText(isComputational, "Yes", "No")}</span>
                        <TriStateSwitch
                            bind:value={() => isComputational, (value) => patch({ isComputational: triToBool(value) })}
                            size="sm"
                        />
                    </div>
                </div>

                <div class="flex items-center justify-between gap-4">
                    {@render sectionLabel("Verified")}
                    <div class="flex items-center gap-2">
                        <span class="text-xs text-muted-foreground">{triText(verified, "Yes", "No")}</span>
                        <TriStateSwitch
                            bind:value={() => verified, (value) => patch({ verified: triToBool(value) })}
                            size="sm"
                        />
                    </div>
                </div>
            </div>
        </details>
    {/if}
</div>
