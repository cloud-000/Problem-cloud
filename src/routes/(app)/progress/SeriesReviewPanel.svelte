<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import { untrack } from "svelte";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { Combobox } from "#lib/components/combobox/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import * as Page from "#lib/components/page/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import { fetchAllSeries, fetchByIds, type ProblemRow } from "#lib/library.js";
    import { fetchProgressBreakdown } from "#lib/progress-analytics.js";
    import type { ProblemDebrief } from "#lib/debrief.js";
    import {
        applySeriesProblemDebrief,
        dimensionOptions,
        fetchSeriesReview,
        type SeriesReviewTest,
    } from "#lib/series-review.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import type { Database } from "#lib/types/database.types.js";
    import { problemLabel } from "#lib/utils.js";
    import SeriesProblemModal from "./SeriesProblemModal.svelte";
    import SeriesReviewGrid from "./SeriesReviewGrid.svelte";
    import {
        CONTEXTUAL_TIP,
        acknowledgeTip,
        acknowledgeTipInState,
        contextualTipCopy,
        emptyOnboarding,
        fetchOnboarding,
        shouldShowTip,
        type OnboardingState,
    } from "#lib/onboarding/index.js";
    import ContextualTip from "../ContextualTip.svelte";

    let {
        supabase,
        routeBase = "progress",
    }: {
        supabase: SupabaseClient<Database>;
        routeBase?: "library" | "progress";
    } = $props();
    let userId = $derived(page.data.user?.id as string | undefined);

    let onboarding = $state<OnboardingState>(emptyOnboarding());

    // Read once at mount: a caller (e.g. the home page's focused-series links)
    // can request an initial series via `?series=<id>`. Once mounted, the sync
    // below takes over and keeps the param following the Select instead.
    const requestedSeriesId = (page.shallow?.url ?? page.url).searchParams.get("series");

    let seriesOptions = $state<{ value: string; label: string }[]>([]);
    let seriesId = $state("");
    let tests = $state<SeriesReviewTest[]>([]);
    let selectedDivisions = $state<string[]>([]);
    let selectedFormats = $state<string[]>([]);
    let loadingSeries = $state(true);
    let loadingGrid = $state(false);
    let openingProblemId = $state<number | null>(null);
    let errorMsg = $state<string | null>(null);
    let loadToken = 0;
    let showMatrixTip = $derived(
        shouldShowTip(onboarding.acknowledgedTips, CONTEXTUAL_TIP.firstMatrix, !loadingGrid && tests.length > 0),
    );

    const NO_DIVISION = "__no_division__";
    const NO_FORMAT = "__no_format__";
    let divisionOptions = $derived(dimensionOptions(tests, "division", { value: NO_DIVISION, label: "No division" }));
    let formatOptions = $derived(dimensionOptions(tests, "format", { value: NO_FORMAT, label: "No format" }));

    let filteredTests = $derived(
        tests.filter((test) => {
            const division = test.division?.trim() || NO_DIVISION;
            const format = test.format?.trim() || NO_FORMAT;

            return (
                (selectedDivisions.length === 0 || selectedDivisions.includes(division)) &&
                (selectedFormats.length === 0 || selectedFormats.includes(format))
            );
        }),
    );

    let hasFilters = $derived(selectedDivisions.length > 0 || selectedFormats.length > 0);
    let matrixKey = $derived(`${seriesId}:${selectedDivisions.join("|")}:${selectedFormats.join("|")}`);

    $effect(() => {
        let cancelled = false;
        // Skip the expensive `progress_breakdown` RPC when `?series=` is already in the URL.
        const activityPromise = requestedSeriesId
            ? Promise.resolve([])
            : fetchProgressBreakdown(supabase, "series").catch(() => []);
        Promise.all([fetchAllSeries(supabase), activityPromise])
            .then(([series, activity]) => {
                if (cancelled) return;

                seriesOptions = series.map((item) => ({ value: String(item.id), label: item.name }));

                const mostRecent = [...activity]
                    .filter((row) => row.bucket_key !== "none" && row.last_activity)
                    .sort((a, b) => new Date(b.last_activity!).getTime() - new Date(a.last_activity!).getTime())[0];
                const preferred = mostRecent?.bucket_key;
                seriesId = seriesOptions.some((option) => option.value === requestedSeriesId)
                    ? requestedSeriesId!
                    : seriesOptions.some((option) => option.value === preferred)
                      ? preferred
                      : (seriesOptions[0]?.value ?? "");

                errorMsg = null;
            })
            .catch((error) => {
                if (!cancelled) errorMsg = (error as Error).message || "Failed to load series";
            })
            .finally(() => {
                if (!cancelled) loadingSeries = false;
            });
        return () => {
            cancelled = true;
        };
    });

    $effect(() => {
        const id = userId;
        if (!id) return;
        let cancelled = false;
        fetchOnboarding(supabase, id)
            .then((state) => {
                if (!cancelled) onboarding = state;
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    });

    // Keeps `?series=` following the Select. Guarded on a non-empty seriesId
    // so it doesn't fire (and strip a URL-provided series) before the mount
    // fetch above has resolved. Uses replaceState, not goto — this mirrors
    // the current pick, it doesn't navigate, so it shouldn't grow history the
    // way selecting through several series in a row would with pushState.
    $effect(() => {
        if (!seriesId) return;
        const currentUrl = page.shallow?.url ?? page.url;
        const current = currentUrl.searchParams.get("series");
        if (seriesId === current) return;
        const url = new URL(currentUrl.href);
        url.searchParams.set("series", seriesId);
        if (routeBase === "library") {
            url.searchParams.set("tab", "coverage");
        } else {
            url.searchParams.set("view", "coverage");
        }
        const route = `${routeBase}${url.search}` as `${"library" | "progress"}?${string}`;
        untrack(() => goto(resolve(route), { shallow: true, replace: true, state: page.state }));
    });

    $effect(() => {
        const id = Number(seriesId);
        if (!Number.isFinite(id) || id <= 0) {
            tests = [];
            return;
        }

        const token = ++loadToken;
        selectedDivisions = [];
        selectedFormats = [];
        loadingGrid = true;
        fetchSeriesReview(supabase, id)
            .then((rows) => {
                if (token !== loadToken) return;
                tests = rows;
                errorMsg = null;
            })
            .catch((error) => {
                if (token !== loadToken) return;
                tests = [];
                errorMsg = (error as Error).message || "Failed to load coverage grid";
            })
            .finally(() => {
                if (token === loadToken) loadingGrid = false;
            });
    });

    async function openProblem(problemId: number) {
        if (openingProblemId != null) return;
        openingProblemId = problemId;
        try {
            const rows = await fetchByIds(supabase, "problems", [problemId]);
            const problem = rows[0] as ProblemRow | undefined;
            if (!problem) throw new Error("Problem not found");
            modal.show(SeriesProblemModal, { problem }, { title: problemLabel(problem), size: "xl" });
        } catch (error) {
            errorMsg = (error as Error).message || "Failed to open problem";
        } finally {
            openingProblemId = null;
        }
    }

    function clearFilters() {
        selectedDivisions = [];
        selectedFormats = [];
    }

    function dismissMatrixTip() {
        onboarding = acknowledgeTipInState(onboarding, CONTEXTUAL_TIP.firstMatrix);
        acknowledgeTip(CONTEXTUAL_TIP.firstMatrix);
    }

    function updateProblemDebrief(saved: ProblemDebrief) {
        tests = tests.map((test) => ({
            ...test,
            problems: test.problems.map((problem) => applySeriesProblemDebrief(problem, saved)),
        }));
    }
</script>

<Page.Section title="Coverage grid">
    <div class="space-y-5">
        <div class="rounded-xl border border-border bg-surface-container-lowest p-4 shadow-xs">
            <div class="grid gap-4 md:grid-cols-3">
                <label class="flex min-w-0 flex-col gap-1.5">
                    <span class="type-caption text-muted-foreground">Series</span>
                    <Select
                        options={seriesOptions}
                        bind:value={seriesId}
                        placeholder={loadingSeries ? "Loading series…" : "Choose a series"}
                        disabled={loadingSeries || seriesOptions.length === 0}
                    />
                </label>
                {#if (loadingSeries || loadingGrid) && tests.length === 0}
                    <div class="hidden min-w-0 flex-col gap-1.5 md:flex" aria-hidden="true">
                        <Skeleton class="h-3.5 w-16 rounded-sm" />
                        <Skeleton class="h-9 w-full rounded-md" />
                    </div>
                    <div class="hidden min-w-0 flex-col gap-1.5 md:flex" aria-hidden="true">
                        <Skeleton class="h-3.5 w-14 rounded-sm" />
                        <Skeleton class="h-9 w-full rounded-md" />
                    </div>
                {:else}
                    {#if divisionOptions.length > 0}
                        <div class="flex min-w-0 flex-col gap-1.5">
                            <span class="type-caption text-muted-foreground">Division</span>
                            <Combobox
                                bind:value={selectedDivisions}
                                options={divisionOptions}
                                strict
                                placeholder="All divisions"
                                inputPlaceholder="Add division…"
                                disabled={loadingGrid}
                            />
                        </div>
                    {/if}
                    {#if formatOptions.length > 0}
                        <div class="flex min-w-0 flex-col gap-1.5">
                            <span class="type-caption text-muted-foreground">Format</span>
                            <Combobox
                                bind:value={selectedFormats}
                                options={formatOptions}
                                strict
                                placeholder="All formats"
                                inputPlaceholder="Add format…"
                                disabled={loadingGrid}
                            />
                        </div>
                    {/if}
                {/if}
            </div>
            {#if hasFilters}
                <div class="mt-3 flex justify-end">
                    <Button variant="ghost" size="sm" onclick={clearFilters}>Clear series filters</Button>
                </div>
            {/if}
        </div>

        {#if errorMsg}
            <div
                class="flex items-center justify-between gap-3 rounded-lg bg-destructive/10 p-4 type-secondary text-destructive"
            >
                <span>{errorMsg}</span>

                <Button variant="ghost" size="sm" onclick={() => (errorMsg = null)}>Dismiss</Button>
            </div>
        {/if}

        {#if loadingSeries || loadingGrid}
            <div class="flex items-center justify-center gap-2 py-12 type-secondary text-muted-foreground">
                <Icon name="progress_activity" class="animate-spin" />
                Loading coverage grid…
            </div>
        {:else if !seriesId}
            <div class="py-12 text-center type-secondary text-muted-foreground">No series are available.</div>
        {:else if tests.length === 0}
            <div class="py-12 text-center type-secondary text-muted-foreground">
                This series has no reviewable problems yet.
            </div>
        {:else if filteredTests.length === 0}
            <div class="flex flex-col items-center gap-3 py-12 text-center">
                <div class="type-secondary text-muted-foreground">No tests match the selected division and format.</div>
                <Button variant="outline" size="sm" onclick={clearFilters}>Clear filters</Button>
            </div>
        {/if}
        {#if !loadingSeries && !loadingGrid}
            <div class="sr-only" aria-live="polite">
                {filteredTests.length} visible test{filteredTests.length === 1 ? "" : "s"}
            </div>
        {/if}

        {#if !loadingSeries && !loadingGrid && seriesId && tests.length > 0 && filteredTests.length > 0}
            {#if showMatrixTip}
                <ContextualTip body={contextualTipCopy(CONTEXTUAL_TIP.firstMatrix).body} ondismiss={dismissMatrixTip} />
            {/if}
            {#key matrixKey}
                <SeriesReviewGrid
                    {supabase}
                    {userId}
                    tests={filteredTests}
                    {openingProblemId}
                    onOpenProblem={openProblem}
                    onProblemDebriefChange={updateProblemDebrief}
                />
            {/key}
        {/if}
    </div>
</Page.Section>
