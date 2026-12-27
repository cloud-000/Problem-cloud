<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { Combobox } from "#lib/components/combobox/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { RangeSlider } from "#lib/components/range-slider/index.js";
    import { TagPicker } from "#lib/components/tags/index.js";
    import { fetchAllTags, TOPICS, type CatalogTag } from "#lib/library.js";
    import type { TagMatchMode } from "#lib/tags.js";
    import {
        dimensionOptions,
        fetchSeriesDimensions,
        fetchSeriesNumberLine,
        fetchSeriesYearSpan,
        type SeriesDimensionRow,
        type SeriesYearSpan,
    } from "#lib/series-review.js";
    import { cn } from "#lib/utils.js";
    import { fly } from "svelte/transition";
    import { SvelteMap } from "svelte/reactivity";
    import {
        clampProblemNumbers,
        clampYearRange,
        configsForSelectedSeries,
        problemNumberRange,
        yearRange,
        type SeriesScopeConfig,
        type TrackValue,
    } from "./practice-settings";

    type Supabase = SupabaseClient<Database>;
    type NumberLineScope = { divisions: string[]; formats: string[] };

    let {
        value = $bindable<TrackValue>(),
        tags = $bindable<string[]>([]),
        tagMatch = $bindable<TagMatchMode>("any"),
        showTags = false,
        tagCatalog,
        seriesOptions = [],
        supabase,
        loadSeriesDimensions,
        loadSeriesNumberLine,
        loadSeriesYearSpan,
    }: {
        value: TrackValue;
        tags?: string[];
        tagMatch?: TagMatchMode;
        showTags?: boolean;
        tagCatalog?: readonly CatalogTag[];
        seriesOptions: { value: string; label: string }[];
        supabase?: Supabase;
        loadSeriesDimensions?: (seriesId: number) => Promise<SeriesDimensionRow[]>;
        loadSeriesNumberLine?: (seriesId: number, scope?: NumberLineScope) => Promise<number>;
        loadSeriesYearSpan?: (seriesId: number, scope?: NumberLineScope) => Promise<SeriesYearSpan | null>;
    } = $props();

    let fetchedTags = $state<CatalogTag[]>([]);
    let tagsLoading = $state(false);
    const effectiveTagCatalog = $derived(tagCatalog ?? fetchedTags);
    const topicItems = TOPICS.map((option) => option as { value: string; label: string });
    const selectedTopics = $derived(new Set(value.topic));

    function toggleTopic(code: string) {
        value.topic = selectedTopics.has(code)
            ? value.topic.filter((item) => item !== code)
            : [...value.topic, code];
    }

    $effect(() => {
        if (!showTags || tagCatalog != null || !supabase) return;
        const client = supabase;
        let cancelled = false;
        tagsLoading = true;
        fetchAllTags(client)
            .then((rows) => {
                if (!cancelled) fetchedTags = rows;
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) tagsLoading = false;
            });
        return () => {
            cancelled = true;
        };
    });

    // Per-series scope rows expand/collapse independently. A row defaults to open
    // when it's the only one or already carries a selection; `expandedScopes`
    // holds explicit user overrides thereafter.
    let expandedScopes = $state<Record<string, boolean>>({});

    // One metadata row per selected series — division/format when that series
    // has a vocabulary, plus a problem-number slider once its number line is
    // known. Fetched dimensions are cached across selection changes. The
    // loaded list lags the combobox (async), so the template reads a derived
    // slice keyed on the live selection — otherwise a just-removed series
    // still binds into `seriesScopes[id]` after that entry is deleted.
    let loadedScopeConfigs = $state<SeriesScopeConfig[]>([]);
    const seriesScopeConfigs = $derived(configsForSelectedSeries(loadedScopeConfigs, value.seriesIds));
    let dimensionToken = 0;
    const dimensionCache = new SvelteMap<number, SeriesDimensionRow[]>();

    // Keep `value.seriesScopes` in step with the *full* selection: drop entries
    // for deselected series and seed an empty entry for every selected one so
    // unclassified series (AMC 10) can still store a problem-number range.
    $effect(() => {
        const ids = value.seriesIds;
        const scopes = value.seriesScopes;
        const keep = new Set(ids);
        for (const key of Object.keys(scopes)) {
            if (!keep.has(key)) delete scopes[key];
        }
        for (const id of ids) {
            scopes[id] ??= { divisions: [], formats: [] };
        }
    });

    $effect(() => {
        const ids = [...value.seriesIds];
        const names = seriesOptions;
        const token = ++dimensionToken;

        void (async () => {
            const configs: SeriesScopeConfig[] = [];
            for (const idStr of ids) {
                const id = Number(idStr);
                if (!Number.isFinite(id)) continue;
                let rows = dimensionCache.get(id);
                if (!rows) {
                    try {
                        if (loadSeriesDimensions) {
                            rows = await loadSeriesDimensions(id);
                        } else if (supabase) {
                            rows = await fetchSeriesDimensions(supabase, id);
                        } else {
                            rows = [];
                        }
                    } catch (e) {
                        console.error("Failed to fetch series dimensions:", e);
                        rows = [];
                    }
                    dimensionCache.set(id, rows);
                }
                configs.push({
                    id: idStr,
                    name: names.find((o) => o.value === idStr)?.label ?? `Series ${idStr}`,
                    divisionOptions: dimensionOptions(rows, "division"),
                    formatOptions: dimensionOptions(rows, "format"),
                });
            }
            if (token !== dimensionToken) return;
            loadedScopeConfigs = configs;
        })();
    });

    function scopeOpen(cfg: SeriesScopeConfig): boolean {
        const scope = value.seriesScopes[cfg.id];
        const hasSelection =
            (scope?.divisions.length ?? 0) > 0 ||
            (scope?.formats.length ?? 0) > 0 ||
            scope?.problemNumbers != null ||
            scope?.yearRange != null;
        return expandedScopes[cfg.id] ?? (seriesScopeConfigs.length === 1 || hasSelection);
    }

    function scopeSummary(cfg: SeriesScopeConfig): string {
        const scope = value.seriesScopes[cfg.id];
        const parts = [...(scope?.divisions ?? []), ...(scope?.formats ?? [])];
        const years = yearRange(scope);
        if (years) {
            parts.push(years[0] === years[1] ? `${years[0]}` : `${years[0]}–${years[1]}`);
        }
        const numbers = problemNumberRange(scope);
        if (numbers) {
            parts.push(numbers[0] === numbers[1] ? `#${numbers[0]}` : `#${numbers[0]}–${numbers[1]}`);
        }
        return parts.length ? parts.join(" · ") : "All";
    }

    let numberLineLengths = $state<Record<string, number>>({});
    let numberLineToken = 0;
    const numberLineCache = new SvelteMap<string, number>();

    function numberLineCacheKey(id: string, divisions: string[], formats: string[]): string {
        return `${id}|${[...divisions].sort().join(",")}|${[...formats].sort().join(",")}`;
    }

    $effect(() => {
        const ids = [...value.seriesIds];
        const scopes = ids.map((id) => {
            const scope = value.seriesScopes[id];
            return {
                id,
                divisions: [...(scope?.divisions ?? [])],
                formats: [...(scope?.formats ?? [])],
            };
        });
        const token = ++numberLineToken;

        void (async () => {
            const lengths: Record<string, number> = {};
            for (const scope of scopes) {
                const id = Number(scope.id);
                if (!Number.isFinite(id)) continue;
                const key = numberLineCacheKey(scope.id, scope.divisions, scope.formats);
                let length = numberLineCache.get(key);
                if (length == null) {
                    try {
                        if (loadSeriesNumberLine) {
                            length = await loadSeriesNumberLine(id, {
                                divisions: scope.divisions,
                                formats: scope.formats,
                            });
                        } else if (supabase) {
                            length = await fetchSeriesNumberLine(supabase, id, {
                                divisions: scope.divisions,
                                formats: scope.formats,
                            });
                        } else {
                            length = 0;
                        }
                    } catch (e) {
                        console.error("Failed to fetch series number line:", e);
                        continue;
                    }
                    numberLineCache.set(key, length);
                }
                lengths[scope.id] = length;
            }
            if (token !== numberLineToken) return;
            for (const [id, length] of Object.entries(lengths)) {
                if (length < 1) continue;
                const scope = value.seriesScopes[id];
                if (!scope) continue;
                const next = clampProblemNumbers(scope.problemNumbers, length);
                const current = scope.problemNumbers;
                const same =
                    (next === undefined && current === undefined) ||
                    (next != null && current != null && next[0] === current[0] && next[1] === current[1]);
                if (same) continue;
                if (next) scope.problemNumbers = next;
                else delete scope.problemNumbers;
            }
            numberLineLengths = lengths;
        })();
    });

    let yearSpans = $state<Record<string, SeriesYearSpan | null>>({});
    let yearSpanToken = 0;
    const yearSpanCache = new SvelteMap<string, SeriesYearSpan | null>();

    $effect(() => {
        const ids = [...value.seriesIds];
        const scopes = ids.map((id) => {
            const scope = value.seriesScopes[id];
            return {
                id,
                divisions: [...(scope?.divisions ?? [])],
                formats: [...(scope?.formats ?? [])],
            };
        });
        const token = ++yearSpanToken;

        void (async () => {
            const spans: Record<string, SeriesYearSpan | null> = {};
            for (const scope of scopes) {
                const id = Number(scope.id);
                if (!Number.isFinite(id)) continue;
                const key = numberLineCacheKey(scope.id, scope.divisions, scope.formats);
                let span: SeriesYearSpan | null;
                if (yearSpanCache.has(key)) {
                    span = yearSpanCache.get(key) ?? null;
                } else {
                    try {
                        if (loadSeriesYearSpan) {
                            span = await loadSeriesYearSpan(id, {
                                divisions: scope.divisions,
                                formats: scope.formats,
                            });
                        } else if (supabase) {
                            span = await fetchSeriesYearSpan(supabase, id, {
                                divisions: scope.divisions,
                                formats: scope.formats,
                            });
                        } else {
                            span = null;
                        }
                    } catch (e) {
                        console.error("Failed to fetch series year span:", e);
                        continue;
                    }
                    yearSpanCache.set(key, span);
                }
                spans[scope.id] = span;
            }
            if (token !== yearSpanToken) return;
            for (const [id, span] of Object.entries(spans)) {
                if (!span) continue;
                const scope = value.seriesScopes[id];
                if (!scope) continue;
                const next = clampYearRange(scope.yearRange, span);
                const current = scope.yearRange;
                const same =
                    (next === undefined && current === undefined) ||
                    (next != null && current != null && next[0] === current[0] && next[1] === current[1]);
                if (same) continue;
                if (next) scope.yearRange = next;
                else delete scope.yearRange;
            }
            yearSpans = spans;
        })();
    });

    function seriesLength(id: string): number {
        return numberLineLengths[id] ?? 0;
    }

    function seriesYearSpan(id: string): SeriesYearSpan | null {
        return yearSpans[id] ?? null;
    }

    function seriesHasMeta(cfg: SeriesScopeConfig): boolean {
        return (
            cfg.divisionOptions.length > 0 ||
            cfg.formatOptions.length > 0 ||
            seriesLength(cfg.id) >= 1 ||
            seriesYearSpan(cfg.id) != null
        );
    }

    function seriesRange(id: string, length: number): [number, number] {
        const stored = problemNumberRange(value.seriesScopes[id], length);
        return stored ?? [1, length];
    }

    function setSeriesRange(id: string, length: number, next: [number, number]) {
        const stored = clampProblemNumbers(next, length);
        const scope = value.seriesScopes[id];
        if (!scope) return;
        if (stored) scope.problemNumbers = stored;
        else delete scope.problemNumbers;
    }

    const EMPTY_SCOPE_LIST: string[] = [];

    function scopeField(id: string, key: "divisions" | "formats"): string[] {
        return value.seriesScopes[id]?.[key] ?? EMPTY_SCOPE_LIST;
    }

    function setScopeField(id: string, key: "divisions" | "formats", next: string[]) {
        const scope = value.seriesScopes[id];
        if (!scope) return;
        scope[key] = next;
    }

    function rangeCaption(id: string, length: number): string {
        const [lo, hi] = seriesRange(id, length);
        return lo === hi ? `#${lo}` : `#${lo}–${hi}`;
    }

    function seriesYears(id: string, span: SeriesYearSpan): [number, number] {
        return yearRange(value.seriesScopes[id], span) ?? [span.min, span.max];
    }

    function setSeriesYears(id: string, span: SeriesYearSpan, next: [number, number]) {
        const stored = clampYearRange(next, span);
        const scope = value.seriesScopes[id];
        if (!scope) return;
        if (stored) scope.yearRange = stored;
        else delete scope.yearRange;
    }

    function yearCaption(id: string, span: SeriesYearSpan): string {
        const [lo, hi] = seriesYears(id, span);
        return lo === hi ? `${lo}` : `${lo}–${hi}`;
    }
</script>

<div class="flex flex-col gap-2 border-b border-border/40 pb-3.5">
    <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-medium text-muted-foreground">Subject</span>
        {#if value.topic.length > 0}
            <button
                type="button"
                onclick={() => (value.topic = [])}
                class="text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
                Reset
            </button>
        {/if}
    </div>
    <div class="flex flex-wrap gap-1.5" role="group" aria-label="Filter by subject">
        {#each topicItems as topic (topic.value)}
            {const active = $derived(selectedTopics.has(topic.value))}
            <button
                type="button"
                aria-pressed={active}
                onclick={() => toggleTopic(topic.value)}
                class={cn(
                    "inline-flex h-7 items-center rounded-md border px-2.5 text-xs font-medium transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                    active
                        ? "border-primary/30 bg-primary-soft text-primary-soft-foreground"
                        : "border-border/70 bg-transparent text-foreground/80 hover:border-input hover:bg-surface-container-low hover:text-foreground",
                )}
            >
                {topic.label}
            </button>
        {/each}
    </div>
</div>

{#if showTags}
    <div class="flex flex-col gap-2 border-b border-border/40 pb-3.5">
        <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-muted-foreground">Tags</span>
            {#if tags.length > 0}
                <button
                    type="button"
                    onclick={() => (tags = [])}
                    class="text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                    Reset
                </button>
            {/if}
        </div>
        <TagPicker
            tags={effectiveTagCatalog}
            loading={tagsLoading}
            variant="compact"
            preferredTopics={value.topic}
            bind:value={tags}
            bind:matchMode={tagMatch}
        />
    </div>
{/if}

<div class="flex flex-col gap-2 border-b border-border/40 pb-3.5">
    <span class="text-xs font-medium text-muted-foreground">Series</span>
    <Combobox
        bind:value={value.seriesIds}
        options={seriesOptions}
        strict
        placeholder="All series"
        inputPlaceholder="Add series"
    />
    {#if seriesScopeConfigs.some(seriesHasMeta)}
        <div class="flex flex-col gap-1.5">
            {#each seriesScopeConfigs as cfg (cfg.id)}
                {#if seriesHasMeta(cfg) && value.seriesScopes[cfg.id]}
                    {const open = $derived(scopeOpen(cfg))}
                    {const length = $derived(seriesLength(cfg.id))}
                    {const span = $derived(seriesYearSpan(cfg.id))}
                    <div class="rounded-lg border border-border/50 bg-surface-container-low/40">
                        <button
                            type="button"
                            class="flex w-full items-center gap-2 px-2.5 py-2 text-left"
                            aria-expanded={open}
                            onclick={() => (expandedScopes[cfg.id] = !open)}
                        >
                            <Icon
                                name="keyboard_arrow_down"
                                class={cn(
                                    "size-[1em] shrink-0 text-muted-foreground transition-transform",
                                    !open && "-rotate-90",
                                )}
                            />
                            <span class="min-w-0 flex-1 truncate text-xs font-medium">
                                {cfg.name}
                            </span>
                            <span class="max-w-[45%] shrink-0 truncate text-xxs text-muted-foreground">
                                {scopeSummary(cfg)}
                            </span>
                        </button>
                        {#if open}
                            <div
                                class="flex flex-col gap-3 px-2.5 pt-0.5 pb-3"
                                transition:fly={{ y: -4, duration: 120 }}
                            >
                                {#if cfg.divisionOptions.length > 0}
                                    <div class="flex flex-col gap-1.5">
                                        <span class="text-xs font-medium text-muted-foreground">Division</span>
                                        <Combobox
                                            bind:value={
                                                () => scopeField(cfg.id, "divisions"),
                                                (next) => setScopeField(cfg.id, "divisions", next)
                                            }
                                            options={cfg.divisionOptions}
                                            strict
                                            placeholder="All divisions"
                                            inputPlaceholder="Add division"
                                        />
                                    </div>
                                {/if}
                                {#if cfg.formatOptions.length > 0}
                                    <div class="flex flex-col gap-1.5">
                                        <span class="text-xs font-medium text-muted-foreground">Format</span>
                                        <Combobox
                                            bind:value={
                                                () => scopeField(cfg.id, "formats"),
                                                (next) => setScopeField(cfg.id, "formats", next)
                                            }
                                            options={cfg.formatOptions}
                                            strict
                                            placeholder="All formats"
                                            inputPlaceholder="Add format"
                                        />
                                    </div>
                                {/if}
                                {#if length >= 1}
                                    <div class="flex flex-col gap-1.5">
                                        <div class="flex items-center justify-between gap-2">
                                            <span class="text-xs font-medium text-muted-foreground">
                                                Problem numbers
                                            </span>
                                            <span class="font-mono text-xs tabular-nums text-muted-foreground">
                                                {rangeCaption(cfg.id, length)}
                                            </span>
                                        </div>
                                        <RangeSlider
                                            bind:value={
                                                () => seriesRange(cfg.id, length),
                                                (next) => setSeriesRange(cfg.id, length, next)
                                            }
                                            min={1}
                                            max={length}
                                            step={1}
                                            minGap={0}
                                            showBounds={false}
                                            label="Problem numbers"
                                        />
                                    </div>
                                {/if}
                                {#if span}
                                    <div class="flex flex-col gap-1.5">
                                        <div class="flex items-center justify-between gap-2">
                                            <span class="text-xs font-medium text-muted-foreground">Years</span>
                                            <span class="font-mono text-xs tabular-nums text-muted-foreground">
                                                {yearCaption(cfg.id, span)}
                                            </span>
                                        </div>
                                        <RangeSlider
                                            bind:value={
                                                () => seriesYears(cfg.id, span),
                                                (next) => setSeriesYears(cfg.id, span, next)
                                            }
                                            min={span.min}
                                            max={span.max}
                                            step={1}
                                            minGap={0}
                                            showBounds={false}
                                            label="Years"
                                        />
                                    </div>
                                {/if}
                            </div>
                        {/if}
                    </div>
                {/if}
            {/each}
        </div>
    {/if}
</div>
