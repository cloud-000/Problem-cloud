<script module lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import type { SeriesDimensionRow, SeriesYearSpan } from "#lib/series-review.js";

    const dimCacheByClient = new WeakMap<SupabaseClient<Database>, Map<number, SeriesDimensionRow[]>>();
    const numLineCacheByClient = new WeakMap<SupabaseClient<Database>, Map<string, number>>();
    const yearSpanCacheByClient = new WeakMap<SupabaseClient<Database>, Map<string, SeriesYearSpan | null>>();

    function cacheFor<K, V>(weak: WeakMap<SupabaseClient<Database>, Map<K, V>>, client: SupabaseClient<Database>) {
        let map = weak.get(client);
        if (!map) {
            map = new Map<K, V>();
            weak.set(client, map);
        }
        return map;
    }
</script>

<script lang="ts">
    import { Combobox } from "#lib/components/combobox/index.js";
    import { RangeSlider } from "#lib/components/range-slider/index.js";
    import { catalogReadRuntime } from "#lib/offline/read-mode-runtime.js";
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";
    import {
        clampProblemNumbers,
        clampYearRange,
        dimensionOptions,
        fetchSeriesDimensions,
        fetchSeriesNumberLine,
        fetchSeriesYearSpan,
        problemNumberRange,
        yearRange as storedYearRange,
        type DimensionOption,
    } from "#lib/series-review.js";
    import { untrack } from "svelte";

    type Supabase = SupabaseClient<Database>;

    let {
        seriesId,
        testId,
        supabase,
        divisions = $bindable<string[]>([]),
        formats = $bindable<string[]>([]),
        problemNumbers = $bindable<[number, number] | undefined>(undefined),
        yearRange = $bindable<[number, number] | undefined>(undefined),
        showDivisionFormat = true,
        showProblemNumbers = true,
        showYear = true,
        clampOnLoad = true,
        loadSeriesDimensions,
        loadSeriesNumberLine,
        loadSeriesYearSpan,
    }: {
        seriesId: number;
        testId?: number;
        supabase?: Supabase;
        divisions: string[];
        formats: string[];
        problemNumbers: [number, number] | undefined;
        yearRange: [number, number] | undefined;
        showDivisionFormat?: boolean;
        showProblemNumbers?: boolean;
        showYear?: boolean;
        /** Embedded legacy callers may normalize on load; URL views only change on gestures. */
        clampOnLoad?: boolean;
        loadSeriesDimensions?: (seriesId: number) => Promise<SeriesDimensionRow[]>;
        loadSeriesNumberLine?: (
            seriesId: number,
            scope?: {
                divisions: string[];
                formats: string[];
                testId?: number;
            },
        ) => Promise<number>;
        loadSeriesYearSpan?: (
            seriesId: number,
            scope?: {
                divisions: string[];
                formats: string[];
                testId?: number;
            },
        ) => Promise<SeriesYearSpan | null>;
    } = $props();

    let divisionOptions = $state<DimensionOption[]>([]);
    let formatOptions = $state<DimensionOption[]>([]);
    let numberLineLength = $state(0);
    let yearSpan = $state<SeriesYearSpan | null>(null);
    let dimensionToken = 0;
    let numberLineToken = 0;
    let yearSpanToken = 0;

    $effect(() => {
        const id = seriesId;
        const readMode = offlineMode.effective;
        const token = ++dimensionToken;
        if (!showDivisionFormat) {
            divisionOptions = [];
            formatOptions = [];
            return;
        }
        void (async () => {
            let rows: SeriesDimensionRow[] = [];
            try {
                if (loadSeriesDimensions) {
                    rows = await loadSeriesDimensions(id);
                } else if (supabase) {
                    const cache = readMode === "online" ? cacheFor(dimCacheByClient, supabase) : null;
                    const cached = cache?.get(id);
                    if (cached) {
                        rows = cached;
                    } else {
                        rows = await fetchSeriesDimensions(supabase, id);
                        if (cache && catalogReadRuntime.effective === "online") {
                            cache.set(id, rows);
                        }
                    }
                }
            } catch (e) {
                console.error("Failed to fetch series dimensions:", e);
            }
            if (token !== dimensionToken) return;
            divisionOptions = dimensionOptions(rows, "division");
            formatOptions = dimensionOptions(rows, "format");
        })();
    });

    $effect(() => {
        if (!showProblemNumbers) {
            numberLineLength = 0;
            return;
        }
        const id = seriesId;
        const lockedTest = testId;
        const readMode = offlineMode.effective;
        const selectedDivisions = [...divisions];
        const selectedFormats = [...formats];
        const token = ++numberLineToken;
        void (async () => {
            let length = 0;
            try {
                const scope = {
                    divisions: selectedDivisions,
                    formats: selectedFormats,
                    ...(lockedTest != null ? { testId: lockedTest } : {}),
                };
                if (loadSeriesNumberLine) {
                    length = await loadSeriesNumberLine(id, scope);
                } else if (supabase) {
                    const key = `${id}:${lockedTest ?? ""}:${selectedDivisions.join(",")}:${selectedFormats.join(",")}`;
                    const cache = readMode === "online" ? cacheFor(numLineCacheByClient, supabase) : null;
                    const cached = cache?.get(key);
                    if (cached !== undefined) {
                        length = cached;
                    } else {
                        length = await fetchSeriesNumberLine(supabase, id, scope);
                        if (cache && catalogReadRuntime.effective === "online") {
                            cache.set(key, length);
                        }
                    }
                }
            } catch (e) {
                console.error("Failed to fetch series number line:", e);
                return;
            }
            if (token !== numberLineToken) return;
            const current = untrack(() => problemNumbers);
            const next = clampProblemNumbers(current, length);
            const same =
                (next === undefined && current === undefined) ||
                (next != null && current != null && next[0] === current[0] && next[1] === current[1]);
            if (clampOnLoad && !same) problemNumbers = next;
            numberLineLength = length;
        })();
    });

    $effect(() => {
        if (!showYear) {
            yearSpan = null;
            return;
        }
        const id = seriesId;
        const lockedTest = testId;
        const readMode = offlineMode.effective;
        const selectedDivisions = [...divisions];
        const selectedFormats = [...formats];
        const token = ++yearSpanToken;
        void (async () => {
            let span: SeriesYearSpan | null = null;
            try {
                const scope = {
                    divisions: selectedDivisions,
                    formats: selectedFormats,
                    ...(lockedTest != null ? { testId: lockedTest } : {}),
                };
                if (loadSeriesYearSpan) {
                    span = await loadSeriesYearSpan(id, scope);
                } else if (supabase) {
                    const key = `${id}:${lockedTest ?? ""}:${selectedDivisions.join(",")}:${selectedFormats.join(",")}`;
                    const cache = readMode === "online" ? cacheFor(yearSpanCacheByClient, supabase) : null;
                    if (cache?.has(key)) {
                        span = cache.get(key) ?? null;
                    } else {
                        span = await fetchSeriesYearSpan(supabase, id, scope);
                        if (cache && catalogReadRuntime.effective === "online") {
                            cache.set(key, span);
                        }
                    }
                }
            } catch (e) {
                console.error("Failed to fetch series year span:", e);
                return;
            }
            if (token !== yearSpanToken) return;
            const current = untrack(() => yearRange);
            const next = clampYearRange(current, span);
            const same =
                (next === undefined && current === undefined) ||
                (next != null && current != null && next[0] === current[0] && next[1] === current[1]);
            if (clampOnLoad && !same) yearRange = next;
            yearSpan = span;
        })();
    });

    function seriesRange(length: number): [number, number] {
        const [lo, hi] = problemNumberRange({ problemNumbers }, length) ?? [1, length];
        return [Math.min(length, Math.max(1, lo)), Math.min(length, Math.max(1, hi))];
    }

    function rangeValue(length: number): string {
        const [lo, hi] = problemNumbers ?? seriesRange(length);
        return lo === hi ? `#${lo}` : `#${lo}–${hi}`;
    }

    function seriesYears(span: SeriesYearSpan): [number, number] {
        const [lo, hi] = storedYearRange({ yearRange }, span) ?? [span.min, span.max];
        return [Math.min(span.max, Math.max(span.min, lo)), Math.min(span.max, Math.max(span.min, hi))];
    }

    function yearValue(span: SeriesYearSpan): string {
        const [lo, hi] = yearRange ?? seriesYears(span);
        return lo === hi ? `${lo}` : `${lo}–${hi}`;
    }
</script>

{#snippet field(label: string)}
    <span class="type-caption text-muted-foreground">{label}</span>
{/snippet}

{#if (showDivisionFormat && (divisionOptions.length > 0 || formatOptions.length > 0)) || (showProblemNumbers && numberLineLength >= 1) || (showYear && yearSpan)}
    <div class="flex flex-col gap-4">
        {#if showDivisionFormat && divisionOptions.length > 0}
            <div class="flex flex-col gap-1.5">
                {@render field("Division")}
                <Combobox
                    bind:value={divisions}
                    options={divisionOptions}
                    strict
                    placeholder="Any division…"
                    inputPlaceholder="Add division…"
                />
            </div>
        {/if}
        {#if showDivisionFormat && formatOptions.length > 0}
            <div class="flex flex-col gap-1.5">
                {@render field("Format")}
                <Combobox
                    bind:value={formats}
                    options={formatOptions}
                    strict
                    placeholder="Any format…"
                    inputPlaceholder="Add format…"
                />
            </div>
        {/if}
        {#if showProblemNumbers && numberLineLength >= 1}
            <div class="flex flex-col gap-1.5">
                <div class="flex items-center justify-between gap-2">
                    {@render field("Problems")}
                    <span class="font-mono text-xs tabular-nums text-muted-foreground">
                        {rangeValue(numberLineLength)}
                    </span>
                </div>
                <RangeSlider
                    bind:value={
                        () => seriesRange(numberLineLength),
                        (next) => (problemNumbers = clampProblemNumbers(next, numberLineLength))
                    }
                    min={1}
                    max={numberLineLength}
                    step={1}
                    minGap={0}
                    showBounds={false}
                    label="Problem numbers"
                />
            </div>
        {/if}
        {#if showYear && yearSpan}
            {const span = $derived(yearSpan)}
            <div class="flex flex-col gap-1.5">
                <div class="flex items-center justify-between gap-2">
                    {@render field("Years")}
                    <span class="font-mono text-xs tabular-nums text-muted-foreground">
                        {yearValue(span)}
                    </span>
                </div>
                <RangeSlider
                    bind:value={() => seriesYears(span), (next) => (yearRange = clampYearRange(next, span))}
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
