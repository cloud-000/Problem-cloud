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
    import { onDestroy } from "svelte";
    import { browser } from "$app/env";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { page as pageStore } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { eloRangeToDifficulty, formatDifficultyRange } from "#lib/difficulty-scale.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { Subtabs } from "#lib/components/subtabs/index.js";
    import { TagPill } from "#lib/components/tags/index.js";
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
        fetchByIds,
        LocalCatalogUnavailable,
        topicLabel,
        PAGE_SIZE,
        PROBLEM_SORT_OPTIONS,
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
    import { practiceLaunchHref } from "#lib/practice-launch.js";
    import { writePracticeHandoff } from "#lib/practice/handoff.js";
    import { canonicalTag } from "#lib/tags.js";
    import { cn } from "#lib/utils.js";
    import Filters from "./Filters.svelte";
    import ResultList, { type LibraryDensity } from "./ResultList.svelte";
    import { ProblemSkeleton, ListRowSkeleton } from "#lib/components/skeleton/index.js";
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";

    const DENSITY_STORAGE_KEY = "pc:library:density";
    const SHOW_TAGS_STORAGE_KEY = "pc:library:show-tags";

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
    const tabs: { value: Level; label: string }[] = [
        { value: "problems", label: "Problems" },
        { value: "tests", label: "Tests" },
        { value: "series", label: "Series" },
    ];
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
    let searchPlaceholder = $derived(
        view.tab === "problems"
            ? "Search statements, contests (2023 AMC 10A #15), or IDs"
            : `Search ${view.tab} by name or ID`,
    );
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
            const hasProgressFilter = Boolean(
                filters.reviewStatus?.length || filters.mastery?.length || filters.engagement?.length,
            );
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

    type FilterChip = { key: keyof FilterValues; label: string };
    let activeFilterChips = $derived.by<FilterChip[]>(() => {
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

    const selectedTags = $derived(filters.tags ?? []);
    const hasActiveChipsBar = $derived(
        (filters.seriesId != null && filters.testId == null) ||
            selectedTags.length > 0 ||
            activeFilterChips.length > 0,
    );

    // Labels & tag catalog metadata. Missing rows never remove an ID from the view.
    let seriesOptions = $state<Option[]>([]);
    let tagCatalog = $state<CatalogTag[]>([]);
    let tagsLoading = $state(true);
    let testMetadata = $state<TestRow | undefined>();
    const scopedTest = $derived.by(() => {
        if (testMetadata?.id === scopedTestId) return testMetadata;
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
        const mode = offlineMode.effective;
        void mode;
        let cancelled = false;
        tagsLoading = true;
        fetchAllTags(supabase)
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
    const loadedProblemIds = $derived(
        resultsLevel === "problems" ? (results as ProblemRow[]).map((row) => row.id) : [],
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
        }, 200);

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

    <!-- Unified Sticky Top Workspace Bar -->
    <div
        class="sticky top-0 z-20 -mx-4 border-b border-border/70 bg-background/95 px-4 pt-3 pb-2.5 backdrop-blur-md sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8"
    >
        <div class="flex flex-wrap items-center gap-2.5">
            <!-- Left-anchored Filter Rail Toggle (stays in the exact same position open or closed) -->
            <button
                type="button"
                aria-haspopup={wideDesktop ? undefined : "dialog"}
                aria-expanded={wideDesktop ? desktopSidebarOpen : mobileFiltersOpen}
                aria-controls="library-filters"
                title={wideDesktop
                    ? desktopSidebarOpen
                        ? "Collapse filters"
                        : "Show filters"
                    : "Open filters"}
                onclick={toggleFilters}
                class={cn(
                    "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 md:h-9",
                    (wideDesktop && desktopSidebarOpen) || activeFilterCount > 0
                        ? "border-border bg-surface-container text-foreground"
                        : "border-border/80 bg-transparent text-muted-foreground hover:bg-surface-container-low hover:text-foreground",
                )}
            >
                <Icon name="tune" fontsize={16} />
                <span>Filters</span>
                {#if activeFilterCount > 0}
                    <span
                        class="rounded-full bg-primary-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-primary-soft-foreground tabular-nums"
                    >
                        {activeFilterCount}
                    </span>
                {/if}
            </button>

            <!-- Segmented Level Tabs -->
            <Subtabs variant="pill" size="sm" inline value={view.tab} onchange={(v) => selectTab(v as Level)}>
                <Subtabs.List aria-label="Library sections" class="h-10 md:h-9">
                    {#each tabs as tab (tab.value)}
                        <Subtabs.Trigger value={tab.value} class="h-full min-h-0 py-0 md:min-h-0">
                            {tab.label}
                        </Subtabs.Trigger>
                    {/each}
                </Subtabs.List>
            </Subtabs>

            <!-- Search Input -->
            <label class="relative min-w-[14rem] flex-1">
                <span class="sr-only">Search Library</span>
                <Icon
                    name="search"
                    fontsize={18}
                    class="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                    value={searchValue}
                    oninput={updateSearch}
                    placeholder={searchPlaceholder}
                    class="h-10 md:h-9 pl-9 pr-9 md:pl-9 md:pr-9 text-sm"
                />
                {#if searchValue}
                    <button
                        type="button"
                        class="absolute top-1/2 right-2 z-10 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                        aria-label="Reset search"
                        onclick={resetSearch}
                    >
                        <Icon name="close" fontsize={15} />
                    </button>
                {/if}
            </label>

            <!-- Right CTA -->
            {#if view.tab === "problems" && offlineMode.effective !== "local"}
                <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    class="h-10 shrink-0 gap-1.5 px-3.5 text-xs md:h-9"
                    disabled={practiceLaunch == null || (!loading && results.length === 0)}
                    onclick={launchPracticeFilteredSet}
                >
                    <Icon name="play_arrow" fontsize={16} />
                    <span class="hidden sm:inline">Practice set</span>
                    <span class="sm:hidden">Practice</span>
                </Button>
            {/if}
        </div>

        <!-- Secondary Breadcrumb when scoped to a single Test -->
        {#if filters.testId != null}
            <div class="mt-2 flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                <div class="flex min-w-0 items-center gap-1.5 type-caption">
                    {#if filters.seriesId != null}
                        <button
                            type="button"
                            class="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
                            onclick={() => removeScope("test")}
                        >
                            {seriesName}
                        </button>
                        <span class="text-border" aria-hidden="true">/</span>
                    {/if}
                    <span class="truncate font-semibold text-foreground">{testName}</span>
                </div>
                <div class="flex shrink-0 items-center gap-1.5">
                    {#if offlineMode.effective !== "local" && (scopedTest?.series_id ?? filters.seriesId) != null}
                        <Button
                            href={practiceLaunchHref(
                                {
                                    kind: "mock-test",
                                    testId: filters.testId,
                                    seriesId: (scopedTest?.series_id ?? filters.seriesId)!,
                                },
                                resolve("tests"),
                            )}
                            variant="outline"
                            size="xs"
                            class="h-7 gap-1 px-2 text-xs"
                        >
                            <Icon name="play_arrow" fontsize={14} />
                            Mock test
                        </Button>
                    {/if}
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        class="size-7 text-muted-foreground hover:text-foreground"
                        aria-label={`Exit ${testName}`}
                        title={`Exit ${testName}`}
                        onclick={() => removeScope("test")}
                    >
                        <Icon name="close" fontsize={15} />
                    </Button>
                </div>
            </div>
        {/if}
    </div>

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
            <!-- Compact Stream Utility Bar -->
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-2 type-caption text-muted-foreground">
                    <span class="font-medium text-foreground/85 tabular-nums" aria-live="polite">
                        {#if loading}
                            Searching…
                        {:else}
                            {results.length}{hasMore ? "+" : ""}
                            {view.tab === "problems"
                                ? results.length === 1 && !hasMore
                                    ? "problem"
                                    : "problems"
                                : view.tab === "tests"
                                  ? results.length === 1 && !hasMore
                                      ? "test"
                                      : "tests"
                                  : "series"}
                        {/if}
                    </span>
                    {#if discoverHint}
                        <span class="text-border" aria-hidden="true">·</span>
                        <span>{discoverHint}</span>
                    {/if}
                </div>

                {#if view.tab === "problems"}
                    <div class="flex flex-wrap items-center gap-1.5">
                        <!-- Sort -->
                        <div class="w-36">
                            <Select
                                options={PROBLEM_SORT_OPTIONS}
                                value={problemSort}
                                onchange={updateProblemSort}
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
                                onclick={reshuffleProblems}
                            >
                                <Icon name="shuffle" fontsize={15} />
                            </Button>
                        {/if}

                        <!-- Spoiler toggle for problem tags -->
                        <Button
                            variant={showProblemTags ? "outline" : "soft"}
                            size="sm"
                            class="h-8 gap-1.5 px-2.5 text-xs"
                            aria-pressed={showProblemTags}
                            title={showProblemTags
                                ? "Tags shown on problems (click to spoil-protect)"
                                : "Tags masked on problems (click to reveal)"}
                            onclick={toggleShowProblemTags}
                        >
                            <Icon name={showProblemTags ? "visibility" : "visibility_off"} fontsize={15} />
                            <span class="hidden sm:inline">Tags</span>
                        </Button>

                        <!-- Density Toggle: Full inline vs Compact scannable -->
                        <div
                            role="group"
                            aria-label="Problem list density"
                            class="inline-flex h-8 items-center rounded-md border border-border bg-surface-container-low p-0.5"
                        >
                            <button
                                type="button"
                                aria-pressed={density === "full"}
                                title="Full inline cards"
                                onclick={() => setDensity("full")}
                                class={cn(
                                    "inline-flex h-full items-center gap-1 rounded-sm px-2 text-xs font-medium transition-colors",
                                    density === "full"
                                        ? "bg-surface-container-lowest text-foreground shadow-xs"
                                        : "text-muted-foreground hover:text-foreground",
                                )}
                            >
                                <Icon name="stack" fontsize={15} />
                                <span class="hidden md:inline">Full</span>
                            </button>
                            <button
                                type="button"
                                aria-pressed={density === "compact"}
                                title="Compact scannable list"
                                onclick={() => setDensity("compact")}
                                class={cn(
                                    "inline-flex h-full items-center gap-1 rounded-sm px-2 text-xs font-medium transition-colors",
                                    density === "compact"
                                        ? "bg-surface-container-lowest text-foreground shadow-xs"
                                        : "text-muted-foreground hover:text-foreground",
                                )}
                            >
                                <Icon name="list" fontsize={15} />
                                <span class="hidden md:inline">Compact</span>
                            </button>
                        </div>
                    </div>
                {/if}
            </div>

            <!-- Active Filter Chips Strip -->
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
                                onclick={() => removeScope("series")}
                            >
                                <Icon name="close" fontsize={12} />
                            </button>
                        </span>
                    {/if}

                    {#each selectedTags as slug (slug)}
                        <TagPill
                            tag={slug}
                            active
                            removable
                            size="xs"
                            onremove={() => toggleTagFilter(slug)}
                        />
                    {/each}

                    {#if selectedTags.length >= 2}
                        <button
                            type="button"
                            onclick={flipTagMatchMode}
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
                                onclick={() => removeFilter(chip.key)}
                            >
                                <Icon name="close" fontsize={12} />
                            </button>
                        </span>
                    {/each}

                    <button
                        type="button"
                        onclick={resetAllFilters}
                        class="px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                        Reset all
                    </button>
                </div>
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
                        isInstantFeedback
                        onEndReached={!loading && hasMore ? loadMore : undefined}
                        resetKey={queryKey}
                        onRetry={errorRetryable ? () => (retryKey += 1) : undefined}
                    />
                {/key}

                {#if loadingMore}
                    <div class="mt-3" role="status" aria-label="Loading more results">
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
