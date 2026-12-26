<script lang="ts">
    import type { PageData } from "./$types";
    import { onDestroy } from "svelte";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { page as pageStore } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Select } from "#lib/components/select/index.js";
    import * as Page from "#lib/components/page/index.js";
    import * as Subtabs from "#lib/components/subtabs/index.js";
    import type { Option } from "#lib/components/combobox/index.js";
    import {
        fetchSeries,
        fetchTests,
        fetchProblems,
        fetchPublicProblems,
        fetchPlayerRating,
        isRemoteConnectivityError,
        fetchAllSeries,
        fetchByIds,
        LocalCatalogUnavailable,
        topicLabel,
        PAGE_SIZE,
        PROBLEM_SORT_OPTIONS,
        createBrowseSeed,
        effectiveProblemSort,
        type Filters as FilterValues,
        type Level,
        type ProblemRow,
        type ProblemSort,
        type SeriesRow,
        type TestRow,
    } from "#lib/library.js";
    import { parseLibraryUrl } from "#lib/library/url.js";
    import { createLibraryNavigation } from "#lib/library/navigation.js";
    import { libraryViewKey, toQueryFilters, type LibraryAction, type LibraryView } from "#lib/library/view.js";
    import Filters from "./Filters.svelte";
    import ResultList from "./ResultList.svelte";
    import { ProblemSkeleton, ListRowSkeleton } from "#lib/components/skeleton/index.js";
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";

    let { data }: { data: PageData } = $props();
    let { supabase, user } = $derived(data);

    // SvelteKit 3 keeps the loaded route URL separate from shallow navigation.
    const currentUrl = $derived(pageStore.shallow?.url ?? pageStore.url);
    const view = $derived(parseLibraryUrl(currentUrl.searchParams));
    const filters: FilterValues = $derived(view.filters);
    const viewKey = $derived(libraryViewKey(view));
    const scopedTestId = $derived(filters.testId);
    const navigation = createLibraryNavigation({
        readUrl: () => new URL(currentUrl.href),
        navigate: (url, replace) => goto(url, { shallow: true, replace, state: pageStore.state }),
    });
    onDestroy(() => navigation.dispose());

    // Preserve legacy `/library?tab=coverage` links by forwarding to Progress's series grid drill-down.
    $effect(() => {
        if (currentUrl.searchParams.get("tab") !== "coverage") return;
        const series = currentUrl.searchParams.get("series");
        const target = series
            ? (`progress?view=coverage&series=${series}` as `progress?${string}`)
            : ("progress?view=coverage" as `progress?${string}`);
        void goto(resolve(target), { replaceState: true });
    });

    function dispatch(action: LibraryAction) {
        void navigation.dispatch(action).catch((error) => {
            errorMsg = (error as Error).message;
        });
    }
    const tabs: { value: Level; label: string }[] = [
        { value: "problems", label: "Problems" },
        { value: "tests", label: "Tests" },
        { value: "series", label: "Series" },
    ];
    function selectTab(value: string) {
        dispatch({ type: "tab", tab: value as Level });
    }

    let filtersOpen = $state(false);
    let pageRoot = $state<HTMLDivElement | null>(null);
    let filterAnchor = $state<HTMLDivElement | null>(null);
    let filterPanel = $state<HTMLElement | null>(null);
    let dockFilters = $state(false);
    let searchValue = $derived(filters.search ?? "");
    let searchPlaceholder = $derived(
        view.tab === "problems" ? "Search by problem ID, e.g. 42, 108, 316" : `Search ${view.tab} by name or ID`,
    );
    let searchHint = $derived(
        view.tab === "problems" && searchValue.trim()
            ? "Problem search accepts one or more exact IDs. Use Filters to browse by topic, rating, or progress."
            : null,
    );
    let activeFilterCount = $derived.by(() => {
        return Object.entries(filters).filter(([key, value]) => {
            if (key === "search" || key === "name" || key === "seriesId" || key === "testId" || key === "sort") {
                return false;
            }
            if (value === undefined || value === null) return false;
            return !Array.isArray(value) || value.length > 0;
        }).length;
    });
    const problemSort = $derived<ProblemSort>(effectiveProblemSort(filters));
    let browseSeed = $state(createBrowseSeed());
    let playerRating = $state<number | null>(null);
    let ratingLookupUserId: string | null = null;
    let ratingLookupPromise: Promise<number | null> | null = null;

    function resolvePlayerRating(): Promise<number | null> {
        const uid = user?.id ?? null;
        if (!uid || offlineMode.effective === "local") {
            ratingLookupUserId = uid;
            ratingLookupPromise = null;
            playerRating = null;
            return Promise.resolve(null);
        }
        if (ratingLookupUserId === uid && ratingLookupPromise) return ratingLookupPromise;
        ratingLookupUserId = uid;
        ratingLookupPromise = fetchPlayerRating(supabase, uid)
            .then((row) => {
                const rating = row?.rating ?? null;
                if (ratingLookupUserId === uid) playerRating = rating;
                return rating;
            })
            .catch(() => {
                if (ratingLookupUserId === uid) playerRating = null;
                return null;
            });
        return ratingLookupPromise;
    }

    const discoverHint = $derived.by(() => {
        if (view.tab !== "problems" || problemSort !== "discover") return null;
        if (filters.seriesId != null || filters.testId != null || filters.search?.trim() || filters.difficulty) {
            return null;
        }
        if (playerRating != null) {
            const rounded = Math.round(playerRating);
            const hasProgressFilter = Boolean(
                filters.reviewStatus?.length || filters.mastery?.length || filters.engagement?.length,
            );
            return hasProgressFilter ? `Near ~${rounded} rating` : `Unseen near ~${rounded} rating`;
        }
        return null;
    });

    function updateProblemSort(nextSort: string) {
        const sort = nextSort as ProblemSort;
        if (sort === "discover" && problemSort !== "discover") {
            browseSeed = createBrowseSeed();
        }
        dispatch({ type: "patch", filters: { sort } });
    }

    function reshuffleProblems() {
        browseSeed = createBrowseSeed();
    }

    type FilterChip = { key: keyof FilterValues; label: string };
    let activeFilterChips = $derived.by<FilterChip[]>(() => {
        const chips: FilterChip[] = [];
        const add = (key: keyof FilterValues, label: string, active = true) => {
            if (active) chips.push({ key, label });
        };
        const readable = (value: string) => value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());

        add(
            "topic",
            `Topics: ${filters.topic?.map((topic) => topicLabel(topic) ?? topic).join(", ")}`,
            Boolean(filters.topic?.length),
        );
        add("tags", `Tags: ${filters.tags?.join(", ")}`, Boolean(filters.tags?.length));
        add("divisions", `Division: ${filters.divisions?.join(", ")}`, Boolean(filters.divisions?.length));
        add("formats", `Format: ${filters.formats?.join(", ")}`, Boolean(filters.formats?.length));
        if (filters.problemNumbers) {
            const [lo, hi] = filters.problemNumbers;
            add("problemNumbers", lo === hi ? `Problem #${lo}` : `Problems #${lo}–${hi}`);
        }
        add("year", `Years: ${filters.year?.[0]}–${filters.year?.[1]}`, Boolean(filters.year));
        add("type", `Types: ${filters.type?.join(", ")}`, Boolean(filters.type?.length));
        add("difficulty", `Rating: ${filters.difficulty?.[0]}–${filters.difficulty?.[1]}`, Boolean(filters.difficulty));
        add("quality", `Quality: ${filters.quality?.[0]}–${filters.quality?.[1]}`, Boolean(filters.quality));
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

    // Labels are presentation metadata. Missing rows never remove an ID from the view.
    let seriesOptions = $state<Option[]>([]);
    let testMetadata = $state<TestRow | undefined>();
    const scopedTest = $derived.by(() => {
        if (testMetadata?.id === scopedTestId) return testMetadata;
        // Downloaded problem placements carry enough metadata to label test-only links.
        const row =
            resultsLevel === "problems"
                ? (results as ProblemRow[]).find((row) => row.test_id === scopedTestId)
                : undefined;
        return row?.tests ? { id: row.test_id, name: row.tests.name, series_id: row.tests.series_id } : undefined;
    });
    const seriesName = $derived.by(() => {
        const id = filters.seriesId;
        const option = seriesOptions.find((option) => typeof option !== "string" && Number(option.value) === id);
        return typeof option === "object" ? option.label : `Series ${id}`;
    });
    const testName = $derived(scopedTest?.name ?? `Test ${filters.testId}`);
    $effect(() => {
        let cancelled = false;
        fetchAllSeries(supabase)
            .then((rows) => {
                if (!cancelled) seriesOptions = rows.map((row) => ({ value: String(row.id), label: row.name }));
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    });
    $effect(() => {
        const id = scopedTestId;
        const local = offlineMode.effective === "local";
        let cancelled = false;
        testMetadata = undefined;
        if (id != null && !local) {
            fetchByIds(supabase, "tests", [id])
                .then((rows) => {
                    if (!cancelled) testMetadata = rows[0] as TestRow | undefined;
                })
                .catch(() => {});
        }
        return () => {
            cancelled = true;
        };
    });

    let results = $state<(SeriesRow | TestRow | ProblemRow)[]>([]);
    let resultsLevel = $state<Level | null>(null);
    let loading = $state(false);
    let loadingMore = $state(false);
    let hasMore = $state(false);
    let errorMsg = $state<string | null>(null);
    let errorRetryable = $state(true);
    let queryKey = $state(0);
    let retryKey = $state(0);

    // Latest-loaded page index and a token that discards stale responses.
    let page = 0;
    let token = 0;

    async function fetchPage(
        level: Level,
        filters: FilterValues,
        pageNum: number,
        seed: number,
    ): Promise<(SeriesRow | TestRow | ProblemRow)[]> {
        if (level === "series") return fetchSeries(supabase, filters, pageNum);
        if (level === "tests") return fetchTests(supabase, filters, pageNum);
        const sort = effectiveProblemSort(filters);
        const rating = user && sort === "discover" ? await resolvePlayerRating() : playerRating;
        return user
            ? fetchProblems(supabase, filters, pageNum, { seed, playerRating: rating })
            : fetchPublicProblems(supabase, filters, pageNum, { seed });
    }

    function updateSearch(event: Event) {
        dispatch({
            type: "patch",
            filters: {
                search: (event.currentTarget as HTMLInputElement).value || undefined,
            },
        });
    }

    function closeFilters() {
        filtersOpen = false;
    }

    function handleFilterPointerdown(event: PointerEvent) {
        if (filtersOpen && !dockFilters && filterAnchor && !filterAnchor.contains(event.target as Node)) {
            closeFilters();
        }
    }

    function handleFilterKeydown(event: KeyboardEvent) {
        if (filtersOpen && event.key === "Escape") {
            event.preventDefault();
            closeFilters();
        }
    }

    function removeFilter(key: keyof FilterValues) {
        dispatch({ type: "patch", filters: { [key]: undefined } as FilterValues });
    }

    function removeScope(scope: "series" | "test") {
        dispatch({ type: "clear-scope", scope });
    }

    function clearFilters() {
        dispatch({ type: "clear-filters" });
    }

    $effect(() => {
        if (!filtersOpen) return;
        queueMicrotask(() => filterPanel?.focus({ preventScroll: true }));
    });

    $effect(() => {
        const root = pageRoot;
        if (!root) return;

        const observer = new ResizeObserver(([entry]) => {
            dockFilters = (entry?.contentRect.width ?? root.clientWidth) >= 1152;
        });
        observer.observe(root);
        return () => observer.disconnect();
    });

    $effect(() => {
        // Only effective query inputs drive this effect, never resolved labels.
        const frame: LibraryView = JSON.parse(viewKey);
        const readMode = offlineMode.effective;
        retryKey;
        const level = frame.tab;
        const snapshot = toQueryFilters(frame);
        const seed = level === "problems" && effectiveProblemSort(snapshot) === "discover" ? browseSeed : 0;

        const myToken = ++token;
        queryKey = myToken;
        results = [];
        resultsLevel = null;
        page = 0;
        hasMore = false;
        loadingMore = false;
        loading = true;
        const timer = setTimeout(async () => {
            try {
                const data = await fetchPage(level, snapshot, 0, seed);
                if (myToken === token) {
                    resultsLevel = level;
                    results = data;
                    page = 0;
                    hasMore = data.length === PAGE_SIZE;
                    errorMsg = null;
                    errorRetryable = true;
                }
            } catch (error) {
                if (myToken === token) {
                    if (readMode === "online" && isRemoteConnectivityError(error)) {
                        offlineMode.noteRemoteFailure();
                    }
                    errorMsg = (error as Error).message;
                    errorRetryable = !(error instanceof LocalCatalogUnavailable);
                }
            } finally {
                if (myToken === token) loading = false;
            }
        }, 250);

        return () => clearTimeout(timer);
    });

    async function loadMore() {
        if (loading || loadingMore || !hasMore) return;
        const frame = view;
        const level = frame.tab;
        const snapshot = toQueryFilters(frame);
        const seed = browseSeed;
        const myToken = token;
        loadingMore = true;
        try {
            const next = await fetchPage(level, snapshot, page + 1, seed);
            if (myToken === token) {
                results = [...results, ...next];
                page += 1;
                hasMore = next.length === PAGE_SIZE;
            }
        } catch (error) {
            if (myToken === token) errorMsg = (error as Error).message;
        } finally {
            if (myToken === token) loadingMore = false;
        }
    }
</script>

{#snippet filterContents(showDone: boolean)}
    <div class="flex items-start justify-between gap-4 border-b border-border px-4 py-3">
        <div>
            <h2 id="library-filters-title" class="type-section-title text-foreground">Filters</h2>
        </div>
        <div class="flex items-center gap-1">
            <Button variant="ghost" size="sm" disabled={activeFilterCount === 0} onclick={clearFilters}>Clear</Button>
            <Button variant="ghost" size="icon-sm" aria-label="Close filters" onclick={closeFilters}>
                <Icon name="close" />
            </Button>
        </div>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <Filters
            {view}
            onaction={dispatch}
            {seriesOptions}
            {supabase}
            testSeriesId={scopedTest?.series_id ?? undefined}
        />
    </div>

    {#if showDone}
        <div class="border-t border-border px-4 py-3">
            <Button class="w-full" onclick={closeFilters}>Done</Button>
        </div>
    {/if}
{/snippet}

<svelte:window onpointerdown={handleFilterPointerdown} onkeydown={handleFilterKeydown} />

<svelte:head>
    <link
        rel="preload"
        href="/fonts/source-serif-4-200-900-normal-latin.woff2"
        as="font"
        type="font/woff2"
        crossorigin="anonymous"
    />
    <title>Library · ProblemCloud</title>
</svelte:head>

<Page.Root bind:ref={pageRoot} width="unbounded" class="gap-0">
    <h1 class="sr-only">Library</h1>

    {#if offlineMode.lastLocalRead || offlineMode.effective === "local"}
        <div
            class="mb-4 rounded-lg border border-border bg-surface-container-low px-4 py-3 type-secondary"
            role="status"
        >
            <span class="font-medium">Showing downloaded content.</span>
            Results, counts, rating filters, and empty states describe this device’s downloaded subset; ratings are frozen
            at download time.
        </div>
    {/if}

    <Page.Toolbar sticky class="-mx-4 items-stretch px-4 sm:-mx-6 sm:flex-nowrap sm:px-6 lg:-mx-8 lg:px-8">
        <label class="relative min-w-0 flex-1">
            <span class="sr-only">Search Library</span>
            <Icon
                name="search"
                class="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-muted-foreground"
            />
            <Input
                value={searchValue}
                oninput={updateSearch}
                placeholder={searchPlaceholder}
                class="h-11 md:h-[var(--density-control-lg-h,2.5rem)] pl-10 md:pl-10 type-body"
            />
        </label>
        <div bind:this={filterAnchor} class="relative flex shrink-0">
            <Button
                variant="outline"
                size="lg"
                class="h-11 md:h-[var(--density-control-lg-h,2.5rem)]"
                aria-haspopup={dockFilters ? undefined : "dialog"}
                aria-expanded={filtersOpen}
                aria-controls="library-filters"
                onclick={() => (filtersOpen = !filtersOpen)}
            >
                <Icon name="tune" />
                Filters{activeFilterCount ? ` (${activeFilterCount})` : ""}
            </Button>

            {#if filtersOpen && !dockFilters}
                <button
                    type="button"
                    class="fixed inset-0 z-70 bg-black/35 backdrop-blur-[2px] sm:hidden"
                    aria-label="Close filters"
                    onclick={closeFilters}
                ></button>
                <div
                    bind:this={filterPanel}
                    id="library-filters"
                    role="dialog"
                    aria-labelledby="library-filters-title"
                    tabindex="-1"
                    class="fixed right-0 bottom-[calc(3.5rem+var(--safe-area-bottom))] left-0 z-70 flex max-h-[min(78vh,46rem)] flex-col rounded-t-xl border border-border bg-surface-container-lowest shadow-xl outline-none sm:absolute sm:top-[calc(100%+0.5rem)] sm:right-0 sm:bottom-auto sm:left-auto sm:w-[min(26rem,calc(100vw-3rem))] sm:rounded-xl"
                >
                    {@render filterContents(true)}
                </div>
            {/if}
        </div>
    </Page.Toolbar>

    {#if searchHint}
        <p class="mt-2 type-caption text-muted-foreground">
            {searchHint}
        </p>
    {/if}

    <Subtabs.Root value={view.tab} onchange={(value) => selectTab(value as string)} class="mt-8 gap-0">
        <div class="flex min-w-0 items-end border-b border-border">
            <Subtabs.List
                class="min-w-0 flex-1 shrink gap-3 overflow-x-auto overflow-y-hidden border-b-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-6"
            >
                {#each tabs as tab (tab.value)}
                    <Subtabs.Trigger value={tab.value}>{tab.label}</Subtabs.Trigger>
                {/each}
            </Subtabs.List>

            <div class="flex shrink-0 items-center gap-1 pb-1.5 pl-2">
                <span class="min-w-16 text-right type-caption text-muted-foreground" aria-live="polite">
                    {#if loading}
                        Searching…
                    {:else}
                        {results.length}{hasMore ? "+" : ""} result{results.length === 1 && !hasMore ? "" : "s"}
                    {/if}
                </span>
            </div>
        </div>

        {#if view.tab === "problems"}
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border py-2.5">
                <div class="flex items-center gap-2">
                    <span class="type-caption text-muted-foreground">Sort</span>
                    <div class="w-40">
                        <Select
                            options={PROBLEM_SORT_OPTIONS}
                            value={problemSort}
                            onchange={updateProblemSort}
                            aria-label="Sort problems"
                            class="h-8 text-xs md:h-8 md:text-xs"
                        />
                    </div>
                    {#if problemSort === "discover"}
                        <Button
                            variant="ghost"
                            size="sm"
                            class="h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                            disabled={loading}
                            onclick={reshuffleProblems}
                        >
                            <Icon name="shuffle" fontsize={15} />
                            Shuffle
                        </Button>
                    {/if}
                </div>
                {#if discoverHint}
                    <span class="type-caption text-muted-foreground">{discoverHint}</span>
                {/if}
            </div>
        {/if}

        {#if filters.seriesId != null || filters.testId != null || activeFilterChips.length}
            <div class="flex flex-wrap items-center gap-1.5 border-b border-border py-3">
                {#if filters.seriesId != null}
                    <span
                        class="inline-flex items-center gap-1 rounded-full border border-primary/20 bg-primary-soft pl-2.5 pr-1 py-0.5 type-caption font-medium text-primary-soft-foreground"
                    >
                        {seriesName}
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            class="size-6 rounded-full text-primary-soft-foreground hover:bg-primary/15 hover:text-primary-soft-foreground"
                            aria-label={`Remove ${seriesName} scope`}
                            onclick={() => removeScope("series")}
                        >
                            <Icon name="close" />
                        </Button>
                    </span>
                {/if}
                {#if filters.testId != null}
                    <span
                        class="inline-flex items-center gap-1 rounded-full border border-primary/20 bg-primary-soft pl-2.5 pr-1 py-0.5 type-caption font-medium text-primary-soft-foreground"
                    >
                        {testName}
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            class="size-6 rounded-full text-primary-soft-foreground hover:bg-primary/15 hover:text-primary-soft-foreground"
                            aria-label={`Remove ${testName} scope`}
                            onclick={() => removeScope("test")}
                        >
                            <Icon name="close" />
                        </Button>
                    </span>
                {/if}
                {#each activeFilterChips as chip (chip.key)}
                    <span
                        class="inline-flex items-center gap-1 rounded-full border border-border bg-surface-container-lowest pl-2.5 pr-1 py-0.5 type-caption text-foreground shadow-xs"
                    >
                        {chip.label}
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            class="size-6 rounded-full text-muted-foreground hover:text-foreground"
                            aria-label={`Remove ${chip.label} filter`}
                            onclick={() => removeFilter(chip.key)}
                        >
                            <Icon name="close" />
                        </Button>
                    </span>
                {/each}
            </div>
        {/if}

        <div
            class={dockFilters && filtersOpen
                ? "grid min-w-0 grid-cols-[minmax(0,1fr)_26rem] items-start gap-8"
                : "min-w-0"}
        >
            <div class="min-w-0">
                {#key queryKey}
                    <ResultList
                        {view}
                        onaction={dispatch}
                        {results}
                        {resultsLevel}
                        {loading}
                        error={errorMsg}
                        isInstantFeedback
                        onEndReached={!loading && hasMore ? loadMore : undefined}
                        resetKey={queryKey}
                        onRetry={errorRetryable ? () => (retryKey += 1) : undefined}
                    />
                {/key}

                {#if loadingMore}
                    <div class="py-2" role="status" aria-label="Loading more results">
                        {#if resultsLevel === "problems"}
                            <ProblemSkeleton appearance="row" />
                        {:else}
                            <ListRowSkeleton />
                        {/if}
                        <span class="sr-only">Loading more results…</span>
                    </div>
                {:else if !loading && results.length > 0 && !hasMore}
                    <div class="flex h-12 items-center justify-center type-caption text-muted-foreground">
                        End of results
                    </div>
                {/if}
            </div>

            {#if filtersOpen && dockFilters}
                <aside
                    bind:this={filterPanel}
                    id="library-filters"
                    aria-labelledby="library-filters-title"
                    tabindex="-1"
                    class="sticky top-[4.5rem] flex max-h-[calc(100dvh-6rem)] min-w-0 flex-col rounded-xl border border-border bg-surface-container-lowest shadow-sm outline-none"
                >
                    {@render filterContents(false)}
                </aside>
            {/if}
        </div>
    </Subtabs.Root>
</Page.Root>
