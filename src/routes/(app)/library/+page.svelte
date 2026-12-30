<script lang="ts" module>
    import { createBrowseSeed } from "#lib/library.js";

    // Keep the Discover browse seed stable across viewport resizes or layout
    // breakpoint transitions; only explicit Shuffle or switching into Discover
    // generates a fresh seed.
    let persistedBrowseSeed: number | null = null;

    function getInitialBrowseSeed(): number {
        if (persistedBrowseSeed == null) persistedBrowseSeed = createBrowseSeed();
        return persistedBrowseSeed;
    }
</script>

<script lang="ts">
    import type { PageData } from "./$types";
    import { onDestroy, onMount, untrack } from "svelte";
    import { browser } from "$app/env";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { page as pageStore } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import type { Option } from "#lib/components/combobox/index.js";
    import {
        fetchSeries,
        fetchTests,
        fetchProblems,
        fetchPublicProblems,
        fetchPlayerRating,
        isRemoteConnectivityError,
        fetchAllSeries,
        fetchAllTags,
        peekAllTags,
        fetchByIds,
        resolveTestSourceLinks,
        LocalCatalogUnavailable,
        PAGE_SIZE,
        effectiveProblemSort,
        type CatalogTag,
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
    import { buildLibraryPracticeLaunch } from "#lib/library/practice-handoff.js";
    import { canInlineTestContext } from "#lib/library/test-context-layout.js";
    import { writePracticeHandoff } from "#lib/practice/handoff.js";
    import { canonicalTag } from "#lib/tags.js";
    import { parseTestContextBlocks, type TestContextBlock } from "#lib/test-bundles.js";
    import { cn } from "#lib/utils.js";
    import { ensureKaTeX } from "#lib/utils/katex-loader.js";
    import Filters from "./Filters.svelte";
    import LibraryContextCard from "./LibraryContextCard.svelte";
    import LibraryStreamHeader from "./LibraryStreamHeader.svelte";
    import LibraryToolbar from "./LibraryToolbar.svelte";
    import ResultList, { type LibraryDensity } from "./ResultList.svelte";
    import { ProblemSkeleton, ListRowSkeleton } from "#lib/components/skeleton/index.js";
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";

    const DENSITY_STORAGE_KEY = "pc:library:density";
    const SHOW_TAGS_STORAGE_KEY = "pc:library:show-tags";

    // Start loading KaTeX in parallel with the initial Library query so math
    // renders on first paint without a post-load layout shift.
    onMount(() => {
        void ensureKaTeX().catch(() => undefined);
    });

    function loadStoredDensity(): LibraryDensity {
        if (!browser) return "full";
        try {
            return localStorage.getItem(DENSITY_STORAGE_KEY) === "compact" ? "compact" : "full";
        } catch {
            return "full";
        }
    }

    function loadStoredShowTags(): boolean {
        if (!browser) return true;
        try {
            return localStorage.getItem(SHOW_TAGS_STORAGE_KEY) !== "0";
        } catch {
            return true;
        }
    }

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
    function selectTab(value: Level) {
        dispatch({ type: "tab", tab: value });
    }

    // Desktop left filter rail stays open by default; mobile/tablet uses a sheet.
    let desktopSidebarOpen = $state(true);
    let mobileFiltersOpen = $state(false);
    let pageRoot = $state<HTMLDivElement | null>(null);
    let mobileFilterPanel = $state<HTMLElement | null>(null);
    let wideDesktop = $state(true);
    let density = $state<LibraryDensity>(loadStoredDensity());
    let showProblemTags = $state<boolean>(loadStoredShowTags());

    function setDensity(next: LibraryDensity) {
        density = next;
        if (browser) {
            try {
                localStorage.setItem(DENSITY_STORAGE_KEY, next);
            } catch {
                // ignore storage errors
            }
        }
    }

    function toggleShowProblemTags() {
        showProblemTags = !showProblemTags;
        if (browser) {
            try {
                localStorage.setItem(SHOW_TAGS_STORAGE_KEY, showProblemTags ? "1" : "0");
            } catch {
                // ignore storage errors
            }
        }
    }

    let searchValue = $derived(filters.search ?? "");
    let activeFilterCount = $derived.by(() => {
        return Object.entries(filters).filter(([key, value]) => {
            if (key === "search" || key === "name" || key === "testId" || key === "sort" || key === "tagMatch") {
                return false;
            }
            if (key === "seriesId" && filters.testId != null) {
                return false;
            }
            if (value === undefined || value === null) return false;
            return !Array.isArray(value) || value.length > 0;
        }).length;
    });
    const problemSort = $derived<ProblemSort>(effectiveProblemSort(filters));
    let browseSeed = $state(getInitialBrowseSeed());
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
            const hasProgressFilter = Boolean(filters.reviewStatus?.length);
            return hasProgressFilter ? `Near ~${rounded}` : `Unseen near ~${rounded}`;
        }
        return null;
    });

    function updateProblemSort(nextSort: string) {
        const sort = nextSort as ProblemSort;
        if (sort === "discover" && problemSort !== "discover") {
            persistedBrowseSeed = createBrowseSeed();
            browseSeed = persistedBrowseSeed;
            lastFetchSnapshot = null;
        }
        dispatch({ type: "patch", filters: { sort } });
    }

    function reshuffleProblems() {
        persistedBrowseSeed = createBrowseSeed();
        browseSeed = persistedBrowseSeed;
        lastFetchSnapshot = null;
    }

    function toggleTagFilter(rawSlug: string) {
        const slug = canonicalTag(rawSlug);
        if (!slug) return;
        const current = filters.tags ?? [];
        const next = current.includes(slug) ? current.filter((item) => item !== slug) : [...current, slug];
        dispatch({ type: "patch", filters: { tags: next } });
    }

    function flipTagMatchMode() {
        const next = (filters.tagMatch ?? "all") === "all" ? "any" : "all";
        dispatch({ type: "patch", filters: { tagMatch: next } });
    }

    // Labels & tag catalog metadata. Missing rows never remove an ID from the view.
    let seriesOptions = $state.raw<Option[]>([]);
    const initialTags = peekAllTags();
    let tagCatalog = $state.raw<CatalogTag[]>(initialTags ?? []);
    let tagsLoading = $state(!initialTags?.length);
    let testMetadata = $state<TestRow | undefined>();
    const scopedTest = $derived.by(() => {
        if (testMetadata?.id === scopedTestId) return testMetadata;
        const row =
            resultsLevel === "problems"
                ? (results as ProblemRow[]).find((row) => row.test_id === scopedTestId)
                : undefined;
        return row?.tests
            ? {
                  id: row.test_id,
                  name: row.tests.name,
                  series_id: row.tests.series_id,
                  aops_category_id: row.tests.aops_category_id,
                  source_links: row.tests.source_links,
              }
            : undefined;
    });
    const scopedTestSourceLinks = $derived(resolveTestSourceLinks(scopedTest));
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
        const mode = offlineMode.effective;
        const client = supabase;
        let cancelled = false;
        const hasTags = untrack(() => tagCatalog.length > 0);
        if (mode === "local") {
            tagsLoading = !hasTags;
        } else {
            const cached = peekAllTags();
            if (cached?.length && !hasTags) {
                tagCatalog = cached;
            }
            tagsLoading = !(cached?.length || hasTags);
        }
        fetchAllTags(client)
            .then((rows) => {
                if (!cancelled) tagCatalog = rows;
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) tagsLoading = false;
            });
        return () => {
            cancelled = true;
        };
    });

    const testContextCache = new Map<number, TestContextBlock[]>();
    let testContextBlocks = $state<TestContextBlock[]>([]);

    $effect(() => {
        const id = scopedTestId;
        const local = offlineMode.effective === "local";
        let cancelled = false;
        testMetadata = undefined;
        if (id == null || local) {
            testContextBlocks = [];
            return;
        }
        const cachedBlocks = testContextCache.get(id);
        testContextBlocks = cachedBlocks ?? [];
        fetchByIds(supabase, "tests", [id])
            .then((rows) => {
                if (cancelled) return;
                const row = rows[0] as (TestRow & { context_blocks?: unknown }) | undefined;
                testMetadata = row;
                if (!cachedBlocks) {
                    const blocks = parseTestContextBlocks(row?.context_blocks);
                    testContextCache.set(id, blocks);
                    testContextBlocks = blocks;
                }
            })
            .catch(() => {
                if (!cancelled && !cachedBlocks) testContextBlocks = [];
            });
        return () => {
            cancelled = true;
        };
    });

    const inlineTestContext = $derived(view.tab === "problems" && canInlineTestContext(filters));
    const showSummaryTestContext = $derived(
        view.tab === "problems" && scopedTestId != null && testContextBlocks.length > 0 && !inlineTestContext,
    );

    let results = $state<(SeriesRow | TestRow | ProblemRow)[]>([]);
    let resultsLevel = $state<Level | null>(null);
    const loadedProblemIds = $derived(
        resultsLevel === "problems"
            ? (results as ProblemRow[]).filter((row) => row.standalone !== false).map((row) => row.id)
            : [],
    );
    const practiceLaunch = $derived(
        buildLibraryPracticeLaunch(filters, {
            seriesName: filters.seriesId != null ? seriesName : null,
            testName: filters.testId != null ? testName : null,
            problemIds: loadedProblemIds,
            practicePath: resolve("practice"),
        }),
    );

    function launchPracticeFilteredSet() {
        if (!practiceLaunch) return;
        writePracticeHandoff(practiceLaunch.handoff);
        void goto(practiceLaunch.href);
    }

    let loading = $state(false);
    let loadingMore = $state(false);
    let hasMore = $state(false);
    let errorMsg = $state<string | null>(null);
    let errorRetryable = $state(true);
    let queryKey = $state(0);
    let retryKey = $state(0);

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
        const canUseSingleRttDiscover =
            sort === "discover" &&
            filters.seriesId == null &&
            filters.testId == null &&
            !filters.search?.trim() &&
            filters.quality == null &&
            filters.verified !== false &&
            (!filters.reviewStatus || filters.reviewStatus.length <= 1);
        // Unscoped authenticated Discover resolves `player_ratings` inside the single-RTT
        // `library_discover_problems` RPC — skip the blocking upfront rating query!
        const rating =
            user && sort === "discover" && !canUseSingleRttDiscover ? await resolvePlayerRating() : playerRating;
        return user
            ? fetchProblems(supabase, filters, pageNum, {
                  seed,
                  playerRating: rating,
                  resolvePlayerRating,
              })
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

    function resetSearch() {
        dispatch({
            type: "patch",
            filters: {
                search: undefined,
            },
        });
    }

    function toggleFilters() {
        if (wideDesktop) desktopSidebarOpen = !desktopSidebarOpen;
        else mobileFiltersOpen = !mobileFiltersOpen;
    }

    function closeMobileFilters() {
        mobileFiltersOpen = false;
    }

    function handleWindowKeydown(event: KeyboardEvent) {
        if (mobileFiltersOpen && event.key === "Escape") {
            event.preventDefault();
            closeMobileFilters();
        }
    }

    function removeFilter(key: keyof FilterValues) {
        dispatch({ type: "patch", filters: { [key]: undefined } as FilterValues });
    }

    function removeScope(scope: "series" | "test") {
        dispatch({ type: "clear-scope", scope });
    }

    function resetAllFilters() {
        dispatch({ type: "clear-filters" });
    }

    $effect(() => {
        if (!mobileFiltersOpen) return;
        queueMicrotask(() => mobileFilterPanel?.focus({ preventScroll: true }));
    });

    $effect(() => {
        const root = pageRoot;
        if (!root) return;

        const updateWidth = () => {
            const isWide = root.clientWidth >= 900;
            wideDesktop = isWide;
            if (isWide) mobileFiltersOpen = false;
        };

        updateWidth();
        const observer = new ResizeObserver(() => {
            updateWidth();
        });
        observer.observe(root);
        return () => observer.disconnect();
    });

    // Keep the last fetch snapshot scoped to this mount only (so resizes never
    // refetch, while returning from Practice always loads fresh progress/bookmarks).
    let lastFetchSnapshot: {
        signature: string;
        level: Level;
        results: (SeriesRow | TestRow | ProblemRow)[];
        page: number;
        hasMore: boolean;
    } | null = null;
    let activeFetchSignature: string | null = null;

    $effect(() => {
        const frame: LibraryView = JSON.parse(viewKey);
        const readMode = offlineMode.effective;
        const currentRetry = retryKey;
        const level = frame.tab;
        const snapshot = toQueryFilters(frame);
        const seed = level === "problems" && effectiveProblemSort(snapshot) === "discover" ? browseSeed : 0;
        const signature = JSON.stringify({ viewKey, readMode, seed, currentRetry, userId: user?.id ?? null });

        if (activeFetchSignature === signature) return;
        activeFetchSignature = signature;

        if (lastFetchSnapshot && lastFetchSnapshot.signature === signature) {
            resultsLevel = lastFetchSnapshot.level;
            results = lastFetchSnapshot.results;
            page = lastFetchSnapshot.page;
            hasMore = lastFetchSnapshot.hasMore;
            errorMsg = null;
            errorRetryable = true;
            loading = false;
            loadingMore = false;
            return;
        }

        const myToken = ++token;
        queryKey = myToken;
        results = [];
        resultsLevel = null;
        page = 0;
        hasMore = false;
        loadingMore = false;
        loading = true;
        const delay = lastFetchSnapshot == null && !snapshot.search?.trim() ? 0 : 200;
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
                    lastFetchSnapshot = {
                        signature,
                        level,
                        results: data,
                        page: 0,
                        hasMore: data.length === PAGE_SIZE,
                    };
                }
            } catch (error) {
                if (myToken === token) {
                    activeFetchSignature = null;
                    if (readMode === "online" && isRemoteConnectivityError(error)) {
                        offlineMode.noteRemoteFailure();
                    }
                    errorMsg = (error as Error).message;
                    errorRetryable = !(error instanceof LocalCatalogUnavailable);
                }
            } finally {
                if (myToken === token) loading = false;
            }
        }, delay);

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
                const seen = new Set(results.map((r) => r.id));
                const uniqueNext = next.filter((r) => !seen.has(r.id));
                results = [...results, ...uniqueNext];
                page += 1;
                hasMore = next.length === PAGE_SIZE;
                if (lastFetchSnapshot && activeFetchSignature === lastFetchSnapshot.signature) {
                    lastFetchSnapshot = {
                        ...lastFetchSnapshot,
                        results,
                        page,
                        hasMore,
                    };
                }
            }
        } catch (error) {
            if (myToken === token) errorMsg = (error as Error).message;
        } finally {
            if (myToken === token) loadingMore = false;
        }
    }

    const showDesktopRail = $derived(wideDesktop && desktopSidebarOpen);
</script>

{#snippet mobileFilterContents()}
    <div class="flex items-center justify-between gap-3 border-b border-border/70 px-4 py-3">
        <div class="flex items-center gap-2">
            <h2 id="library-filters-title" class="text-sm font-semibold text-foreground">Filters</h2>
            {#if activeFilterCount > 0}
                <span class="font-mono text-xs text-muted-foreground tabular-nums">({activeFilterCount})</span>
            {/if}
        </div>
        <div class="flex items-center gap-1">
            {#if activeFilterCount > 0}
                <Button variant="ghost" size="xs" onclick={resetAllFilters}>Reset</Button>
            {/if}
            <Button variant="ghost" size="icon-xs" aria-label="Close filters" onclick={closeMobileFilters}>
                <Icon name="close" fontsize={16} />
            </Button>
        </div>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 [scrollbar-width:thin]">
        <Filters
            {view}
            onaction={dispatch}
            {seriesOptions}
            {tagCatalog}
            {tagsLoading}
            showProgressFilters={Boolean(user)}
            {supabase}
            testSeriesId={scopedTest?.series_id ?? undefined}
        />
    </div>

    <div class="border-t border-border/70 px-4 py-3">
        <Button class="w-full" onclick={closeMobileFilters}>
            Show {loading ? "results" : `${results.length}${hasMore ? "+" : ""} results`}
        </Button>
    </div>
{/snippet}

<svelte:window onkeydown={handleWindowKeydown} />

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

<div bind:this={pageRoot} class="mx-auto flex w-full max-w-[96rem] flex-col px-4 pb-10 sm:px-6 lg:px-8">
    <h1 class="sr-only">Library</h1>

    <LibraryToolbar
        tab={view.tab}
        {filters}
        {searchValue}
        {wideDesktop}
        {desktopSidebarOpen}
        {mobileFiltersOpen}
        {activeFilterCount}
        isLocalOffline={offlineMode.effective === "local"}
        canPractice={practiceLaunch != null && (loading || results.length > 0)}
        {seriesName}
        {testName}
        testSourceLinks={scopedTestSourceLinks}
        mockSeriesId={scopedTest?.series_id ?? filters.seriesId ?? null}
        onSelectTab={selectTab}
        onToggleFilters={toggleFilters}
        onSearchInput={updateSearch}
        onResetSearch={resetSearch}
        onLaunchPractice={launchPracticeFilteredSet}
        onExitTestScope={() => removeScope("test")}
    />

    {#if offlineMode.lastLocalRead || offlineMode.effective === "local"}
        <div
            class="mt-4 rounded-xl border border-border bg-surface-container-low px-4 py-3 type-secondary"
            role="status"
        >
            <span class="font-medium">Showing downloaded content.</span>
            Results, counts, rating filters, and empty states describe this device’s downloaded subset; ratings are frozen
            at download time.
        </div>
    {/if}

    <!-- Main 2-Column Body: Calm Integrated Left Filter Rail + Right Catalog Stream -->
    <div
        class={cn(
            "mt-4 grid min-w-0 items-start gap-6 xl:gap-7",
            showDesktopRail ? "grid-cols-[15.5rem_minmax(0,1fr)] xl:grid-cols-[16.75rem_minmax(0,1fr)]" : "grid-cols-1",
        )}
    >
        {#if showDesktopRail}
            <aside
                id="library-filters"
                aria-label="Filters"
                class="sticky top-[4.5rem] -ml-2 max-h-[calc(100dvh-5.5rem)] overflow-x-hidden overflow-y-auto overscroll-contain border-r border-border/60 pr-5 pb-6 pl-2 [scrollbar-width:thin]"
            >
                <Filters
                    {view}
                    onaction={dispatch}
                    {seriesOptions}
                    {tagCatalog}
                    {tagsLoading}
                    showProgressFilters={Boolean(user)}
                    {supabase}
                    testSeriesId={scopedTest?.series_id ?? undefined}
                />
            </aside>
        {/if}

        <div class="flex min-w-0 flex-col gap-3.5">
            <LibraryStreamHeader
                tab={view.tab}
                {filters}
                {loading}
                resultCount={results.length}
                {hasMore}
                {discoverHint}
                {problemSort}
                {showProblemTags}
                {density}
                {seriesName}
                onSortChange={updateProblemSort}
                onShuffle={reshuffleProblems}
                onToggleShowTags={toggleShowProblemTags}
                onDensityChange={setDensity}
                onRemoveScope={removeScope}
                onToggleTag={toggleTagFilter}
                onFlipTagMatch={flipTagMatchMode}
                onRemoveFilter={removeFilter}
                onResetAll={resetAllFilters}
            />

            {#if showSummaryTestContext}
                <LibraryContextCard mode="summary" blocks={testContextBlocks} />
            {/if}

            <!-- Results Stream -->
            <div class="min-w-0">
                {#key queryKey}
                    <ResultList
                        {view}
                        onaction={dispatch}
                        {results}
                        {resultsLevel}
                        {loading}
                        error={errorMsg}
                        {density}
                        {showProblemTags}
                        onToggleTag={toggleTagFilter}
                        {testContextBlocks}
                        {inlineTestContext}
                        isInstantFeedback
                        onEndReached={!loading && hasMore ? loadMore : undefined}
                        resetKey={queryKey}
                        onRetry={errorRetryable ? () => (retryKey += 1) : undefined}
                    />
                {/key}

                {#if loadingMore}
                    <div class="relative mt-3" role="status" aria-label="Loading more results">
                        {#if resultsLevel === "problems" && density === "full"}
                            <ProblemSkeleton appearance="card" />
                        {:else}
                            <div class="rounded-xl border border-border/70 bg-surface-container-lowest px-4 py-1">
                                <ListRowSkeleton />
                            </div>
                        {/if}
                        <span class="sr-only">Loading more results…</span>
                    </div>
                {:else if !loading && results.length > 0 && !hasMore}
                    <div class="flex h-12 items-center justify-center type-caption text-muted-foreground">
                        End of results
                    </div>
                {/if}
            </div>
        </div>
    </div>
</div>

<!-- Mobile / Tablet Filter Drawer -->
{#if mobileFiltersOpen && !wideDesktop}
    <button
        type="button"
        class="fixed inset-0 z-70 bg-black/35 backdrop-blur-[2px]"
        aria-label="Close filters"
        onclick={closeMobileFilters}
    ></button>
    <div
        bind:this={mobileFilterPanel}
        id="library-filters"
        role="dialog"
        aria-labelledby="library-filters-title"
        tabindex="-1"
        class="fixed right-0 bottom-[calc(3.5rem+var(--safe-area-bottom))] left-0 z-70 flex max-h-[82vh] flex-col rounded-t-2xl border border-border bg-surface-container-lowest shadow-2xl outline-none sm:top-0 sm:right-auto sm:bottom-0 sm:left-0 sm:max-h-none sm:w-[21rem] sm:rounded-none sm:border-r"
    >
        {@render mobileFilterContents()}
    </div>
{/if}
