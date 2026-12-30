<script lang="ts">
    import type { PageData } from "./$types";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import LazyLoadError from "#lib/components/LazyLoadError.svelte";
    import * as Page from "#lib/components/page/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import { RatingChart } from "#lib/components/rating-chart/index.js";
    import { formatLevelDelta, formatPlayerLevel } from "#lib/difficulty-scale.js";
    import {
        fetchAllSeries,
        fetchPlayerRating,
        fetchPlayerRatingHistory,
        RATING_PROVISIONAL_RD,
        topicLabel as topicName,
        type PlayerRatingPoint,
    } from "#lib/library.js";
    import { fetchGoals, mapGoalRow, primaryGoal } from "#lib/goals/index.js";
    import { contestBandsForSeries, estimateSetMinutes, formatPaceDuration, type ContestBand } from "#lib/pacing.js";
    import { fetchUserDebriefs, type ProblemDebrief } from "#lib/debrief.js";
    import {
        computeBandBreakdown,
        computeBottleneckStats,
        computeHomeTrainingPulse,
        computeOverviewSummary,
        computeTopicPace,
        computeWeeklyTrend,
        fetchPaceSubmissions,
        projectAimeScore,
        type PaceSubmissionRow,
    } from "#lib/pace-analytics.js";
    import { startSession } from "#lib/sessions.js";
    import { writePracticeHandoff } from "#lib/practice/handoff.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { defaultPracticeSettings, defaultTimedSetSettings, drawProblemSet } from "#lib/trainer.js";
    import {
        CONTEXTUAL_TIP,
        acknowledgeTip,
        acknowledgeTipInState,
        contextualTipCopy,
        emptyOnboarding,
        fetchOnboarding,
        mapOnboardingRow,
        markOnboardingRowKnown,
        shouldShowTip,
        type OnboardingState,
    } from "#lib/onboarding/index.js";
    import { cn } from "#lib/utils.js";
    import ContextualTip from "../ContextualTip.svelte";
    import ProgressNav, { type ProgressView } from "./ProgressNav.svelte";

    let { data }: { data: PageData } = $props();
    let coverageRetry = $state(0);
    let reviewRetry = $state(0);
    let { supabase, user } = $derived(data);

    let onboarding = $state<OnboardingState>(emptyOnboarding());
    let allSubmissions = $state.raw<PaceSubmissionRow[]>([]);
    let debriefs = $state.raw<ProblemDebrief[]>([]);
    let ratingHistory = $state.raw<PlayerRatingPoint[]>([]);
    let seriesList = $state.raw<{ id: number; name: string }[]>([]);
    let overviewLoadedForUserId = $state<string | null>(null);
    let onboardingLoadedForUserId = $state<string | null>(null);
    let reviewWorkspaceDueCount = $state(0);
    let selectedSeriesId = $state<string>(""); // "" = all series
    let seriesInitialized = $state(false);
    let range = $state("all");
    let loading = $state(true);
    let errorMsg = $state<string | null>(null);
    let launchingKey = $state<string | null>(null);

    let rawView = $derived(page.url.searchParams.get("view"));
    let isCoverageView = $derived(rawView === "coverage");
    let activeView = $derived<ProgressView>(rawView === "review" ? "review" : "overview");
    let activeNav = $derived<ProgressView | null>(isCoverageView ? null : activeView);

    // Preserve legacy `/progress?view=matrix` links by forwarding to `/progress?view=coverage`.
    $effect(() => {
        if (rawView !== "matrix") return;
        const series = page.url.searchParams.get("series");
        const target = series
            ? (`progress?view=coverage&series=${series}` as `progress?${string}`)
            : ("progress?view=coverage" as `progress?${string}`);
        void goto(resolve(target), { replaceState: true });
    });

    const rangeOptions = [
        { value: "all", label: "All time" },
        { value: "month", label: "Past 30 days" },
        { value: "week", label: "Past 7 days" },
    ];

    function rangeCutoffMs(r: string): number | null {
        if (r === "week") return Date.now() - 7 * 86_400_000;
        if (r === "month") return Date.now() - 30 * 86_400_000;
        return null;
    }

    const topicLabel = (key: string) => topicName(key) ?? key;
    const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
    function fmtTime(ms: number | null): string {
        if (ms == null) return "—";
        return formatPaceDuration(ms / 1000);
    }

    let seriesOptions = $derived([
        { value: "", label: "All series" },
        ...seriesList.map((s) => ({ value: String(s.id), label: s.name })),
    ]);

    let selectedSeries = $derived(
        selectedSeriesId ? (seriesList.find((s) => String(s.id) === selectedSeriesId) ?? null) : null,
    );

    async function load() {
        if (!user) {
            loading = false;
            return;
        }
        loading = true;
        try {
            let subs: PaceSubmissionRow[];
            let userDebriefs: ProblemDebrief[];
            let ratings: PlayerRatingPoint[];
            let goals: Awaited<ReturnType<typeof fetchGoals>>;
            let ob: OnboardingState;

            const [series, rpcRes] = await Promise.all([
                fetchAllSeries(supabase),
                typeof supabase.rpc === "function"
                    ? supabase.rpc("progress_dashboard", { p_pace_limit: 1000, p_rating_limit: 500 })
                    : Promise.resolve({ data: null, error: new Error("rpc unavailable") }),
            ]);

            if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === "object") {
                const payload = rpcRes.data as {
                    paceSubmissions?: PaceSubmissionRow[];
                    debriefs?: ProblemDebrief[];
                    ratingHistory?: PlayerRatingPoint[];
                    goals?: Parameters<typeof mapGoalRow>[0][];
                    onboarding?: Parameters<typeof mapOnboardingRow>[0] | null;
                };
                subs = Array.isArray(payload.paceSubmissions) ? payload.paceSubmissions : [];
                userDebriefs = Array.isArray(payload.debriefs) ? payload.debriefs : [];
                ratings = Array.isArray(payload.ratingHistory) ? payload.ratingHistory : [];
                goals = Array.isArray(payload.goals) ? payload.goals.map(mapGoalRow) : [];
                if (payload.onboarding) {
                    markOnboardingRowKnown(user.id);
                    ob = mapOnboardingRow(payload.onboarding);
                } else {
                    ob = emptyOnboarding();
                }
            } else {
                [subs, userDebriefs, ratings, goals, ob] = await Promise.all([
                    fetchPaceSubmissions(supabase, { limit: 1000 }),
                    fetchUserDebriefs(supabase, user.id).catch(() => [] as ProblemDebrief[]),
                    fetchPlayerRatingHistory(supabase, user.id),
                    fetchGoals(supabase).catch(() => []),
                    fetchOnboarding(supabase, user.id).catch(() => emptyOnboarding()),
                ]);
            }

            const loadedUserId = user.id;
            allSubmissions = subs;
            debriefs = userDebriefs;
            ratingHistory = ratings;
            seriesList = series.map((s) => ({ id: s.id, name: s.name }));
            onboarding = ob;
            overviewLoadedForUserId = loadedUserId;
            onboardingLoadedForUserId = loadedUserId;

            // Default the series lens to the primary goal's series or the most
            // recently practiced contest series with bands (e.g. AIME / AMC).
            if (!seriesInitialized) {
                seriesInitialized = true;
                const lead = primaryGoal(goals);
                const leadSeries = lead?.scope.seriesIds?.[0];
                if (leadSeries && series.some((s) => String(s.id) === leadSeries)) {
                    selectedSeriesId = leadSeries;
                } else {
                    const recentBanded = subs.find(
                        (s) => s.series_id != null && contestBandsForSeries(s.series_name, s.test_format) != null,
                    );
                    if (recentBanded?.series_id != null) {
                        selectedSeriesId = String(recentBanded.series_id);
                    }
                }
            }
            errorMsg = null;
        } catch (e) {
            errorMsg = (e as Error).message || "Failed to load progress";
        } finally {
            loading = false;
        }
    }

    $effect(() => {
        const uid = user?.id ?? null;
        if (!uid) {
            allSubmissions = [];
            debriefs = [];
            ratingHistory = [];
            onboarding = emptyOnboarding();
            overviewLoadedForUserId = null;
            onboardingLoadedForUserId = null;
            reviewWorkspaceDueCount = 0;
            seriesInitialized = false;
            selectedSeriesId = "";
            loading = false;
            return;
        }
        // Reset prior user's overview state on in-app account switch.
        if (overviewLoadedForUserId && overviewLoadedForUserId !== uid) {
            allSubmissions = [];
            debriefs = [];
            ratingHistory = [];
            onboarding = emptyOnboarding();
            overviewLoadedForUserId = null;
            onboardingLoadedForUserId = null;
            reviewWorkspaceDueCount = 0;
            seriesInitialized = false;
            selectedSeriesId = "";
        }
        // Only load the heavy Overview analytics datasets when viewing Overview;
        // `?view=review` and `?view=coverage` load their own focused data.
        if (activeView === "overview" && !isCoverageView && overviewLoadedForUserId !== uid) {
            void load();
        } else if (activeView !== "overview" || isCoverageView) {
            loading = false;
            if (activeView === "review" && onboardingLoadedForUserId !== uid) {
                onboardingLoadedForUserId = uid;
                void fetchOnboarding(supabase, uid)
                    .then((ob) => {
                        if (user?.id === uid) onboarding = ob;
                    })
                    .catch(() => undefined);
            }
        }
    });

    // Filtered submissions for the active series + time range.
    let seriesFiltered = $derived.by(() => {
        if (!selectedSeriesId) return allSubmissions;
        const id = Number(selectedSeriesId);
        return allSubmissions.filter((s) => s.series_id === id);
    });

    let scopedSubmissions = $derived.by(() => {
        const cutoff = rangeCutoffMs(range);
        if (cutoff == null) return seriesFiltered;
        return seriesFiltered.filter((s) => new Date(s.created_at).getTime() >= cutoff);
    });

    let pulse = $derived(computeHomeTrainingPulse(allSubmissions, debriefs, selectedSeries ? selectedSeries.id : null));

    let dueReviewCount = $derived(
        overviewLoadedForUserId === user?.id ? pulse.dueResolveCount : reviewWorkspaceDueCount,
    );

    let showReviewTip = $derived(
        shouldShowTip(onboarding.acknowledgedTips, CONTEXTUAL_TIP.firstReview, !loading && dueReviewCount > 0),
    );

    function dismissReviewTip() {
        onboarding = acknowledgeTipInState(onboarding, CONTEXTUAL_TIP.firstReview);
        acknowledgeTip(CONTEXTUAL_TIP.firstReview);
    }

    // Core KPIs over the active slice (first-graded cold accuracy, outlier-safe median & <=1.0x on-target pace)
    let summaryStats = $derived(computeOverviewSummary(scopedSubmissions));

    let bandRows = $derived(selectedSeries ? computeBandBreakdown(scopedSubmissions, selectedSeries.name) : []);

    let aimeProjection = $derived(
        selectedSeries && /\baime\b/i.test(selectedSeries.name) ? projectAimeScore(bandRows) : null,
    );

    // Weekly trend uses all-time for the selected series so the 6-week curve is intact.
    let weeklyTrend = $derived(computeWeeklyTrend(seriesFiltered, 6));
    let maxWeeklyGraded = $derived(Math.max(1, ...weeklyTrend.map((w) => w.graded)));

    let topicRows = $derived(computeTopicPace(scopedSubmissions));

    let scopedCanonicalSet = $derived(
        selectedSeriesId || range !== "all" ? new Set(scopedSubmissions.map((s) => s.canonical_id)) : null,
    );
    let bottleneckStats = $derived(computeBottleneckStats(debriefs, scopedCanonicalSet));

    let visibleHistory = $derived.by(() => {
        const cutoff = rangeCutoffMs(range);
        if (cutoff == null) return ratingHistory;
        return ratingHistory.filter((p) => new Date(p.at).getTime() >= cutoff);
    });
    let ratingDelta = $derived(
        visibleHistory.length >= 2 ? visibleHistory[visibleHistory.length - 1].rating - visibleHistory[0].rating : null,
    );
    let ratingProvisional = $derived(
        visibleHistory.length > 0 && visibleHistory[visibleHistory.length - 1].rd >= RATING_PROVISIONAL_RD,
    );
    let latestRating = $derived(visibleHistory.length > 0 ? visibleHistory[visibleHistory.length - 1].rating : null);

    function paceTone(ratio: number | null): string {
        if (ratio == null) return "text-muted-foreground";
        if (ratio >= 1.5) return "text-destructive";
        if (ratio > 1.0) return "text-unsure";
        return "text-correct";
    }

    async function launchBandTimedSet(band: ContestBand) {
        if (!user || !selectedSeries || launchingKey) return;
        const key = `band:${band.key}`;
        launchingKey = key;
        try {
            const count = band.minNumber >= 11 ? 3 : band.minNumber >= 6 ? 4 : 5;
            const seriesIdStr = String(selectedSeries.id);
            const scope = {
                seriesIds: [seriesIdStr],
                seriesScopes: {
                    [seriesIdStr]: {
                        divisions: [],
                        formats: [],
                        problemNumbers: [band.minNumber, band.maxNumber] as [number, number],
                    },
                },
                topic: [] as string[],
            };
            const baseDraw = {
                ...defaultPracticeSettings(),
                ...scope,
                adaptive: false,
                timesReviewed: [0, 0] as [number, number],
            };
            const rating = await fetchPlayerRating(supabase, user.id).catch(() => null);
            let drawn = await drawProblemSet(supabase, baseDraw, count, rating?.rating ?? null);
            if (drawn.length === 0) {
                drawn = await drawProblemSet(
                    supabase,
                    { ...baseDraw, timesReviewed: null },
                    count,
                    rating?.rating ?? null,
                );
            }
            if (drawn.length === 0) {
                toasts.warning("No matching problems found for this band.");
                return;
            }
            const minutes = estimateSetMinutes({
                seriesName: selectedSeries.name,
                problemNumbers: [band.minNumber, band.maxNumber],
                count: drawn.length,
            });
            const settings = defaultTimedSetSettings(
                drawn.map((p) => p.id),
                minutes * 60,
                { allowPause: false, targetPaceMode: "auto", scope },
            );
            const session = await startSession(supabase, user.id, {
                name: `${selectedSeries.name} ${band.label} (${drawn.length})`,
                settings,
            });
            await goto(resolve(`practice?session=${session.id}`));
        } catch (e) {
            toasts.error((e as Error).message || "Failed to start timed set");
        } finally {
            launchingKey = null;
        }
    }

    async function drillTopic(topicKey: string) {
        if (!user || launchingKey) return;
        launchingKey = `topic:${topicKey}`;
        try {
            const settings = {
                ...defaultPracticeSettings(),
                topic: [topicKey],
                ...(selectedSeries ? { seriesIds: [String(selectedSeries.id)] } : {}),
            };
            const name = selectedSeries
                ? `${selectedSeries.name} · ${topicLabel(topicKey)}`
                : `Drill: ${topicLabel(topicKey)}`;
            writePracticeHandoff({ kind: "custom", name, settings });
            await goto(resolve("practice"));
        } catch (e) {
            toasts.error((e as Error).message || "Failed to start practice");
        } finally {
            launchingKey = null;
        }
    }
</script>

<svelte:head><title>Progress · ProblemCloud</title></svelte:head>

<Page.Root width="standard">
    <h1 class="sr-only">Progress</h1>

    <ProgressNav active={activeNav} />

    {#if !user}
        <div class="flex flex-col items-center gap-4 py-16 text-center">
            <h2 class="type-section-title text-foreground">Sign in to view your progress</h2>
            <Button href="/auth/login">Log in</Button>
        </div>
    {:else if isCoverageView}
        <div class="space-y-4">
            <div>
                <Button
                    href={resolve("progress")}
                    variant="ghost"
                    size="sm"
                    class="-ml-2 gap-1.5 text-muted-foreground hover:text-foreground"
                >
                    <Icon name="arrow_back" fontsize={16} />
                    Back to overview
                </Button>
            </div>
            {#key coverageRetry}
                {#await import("./SeriesReviewPanel.svelte")}
                    <div class="space-y-3 py-4">
                        <Skeleton class="h-10 w-full rounded-lg" />
                        <Skeleton class="h-64 w-full rounded-lg" />
                    </div>
                {:then { default: SeriesReviewPanel }}
                    <SeriesReviewPanel {supabase} routeBase="progress" />
                {:catch}
                    <LazyLoadError
                        title="Couldn't load coverage grid"
                        onRetry={() => (coverageRetry += 1)}
                    />
                {/await}
            {/key}
        </div>
    {:else if activeView === "review"}
        <Page.Section title="Review">
            {#if showReviewTip}
                <ContextualTip body={contextualTipCopy(CONTEXTUAL_TIP.firstReview).body} ondismiss={dismissReviewTip} />
            {/if}

            {#key reviewRetry}
                {#await import("./ReviewWorkspace.svelte")}
                    <div class="space-y-3 py-4">
                        <Skeleton class="h-16 w-full rounded-lg" />
                        <Skeleton class="h-16 w-full rounded-lg" />
                    </div>
                {:then { default: ReviewWorkspace }}
                    <ReviewWorkspace
                        {supabase}
                        userId={user.id}
                        onDueCountChange={(count) => (reviewWorkspaceDueCount = count)}
                    />
                {:catch}
                    <LazyLoadError
                        title="Couldn't load review workspace"
                        onRetry={() => (reviewRetry += 1)}
                    />
                {/await}
            {/key}
        </Page.Section>
    {:else}
        <Page.Toolbar>
            <div class="grid w-full gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto] sm:items-end">
                <label class="flex min-w-0 flex-col gap-1.5">
                    <span class="type-caption text-muted-foreground">Series</span>
                    <Select options={seriesOptions} bind:value={selectedSeriesId} placeholder="All series" />
                </label>
                <label class="flex min-w-0 flex-col gap-1.5">
                    <span class="type-caption text-muted-foreground">Range</span>
                    <Select options={rangeOptions} bind:value={range} />
                </label>
                <Button
                    variant="outline"
                    href={resolve(
                        selectedSeries
                            ? (`progress?view=coverage&series=${selectedSeries.id}` as `progress?${string}`)
                            : ("progress?view=coverage" as `progress?${string}`),
                    )}
                    class="h-10 md:h-9 gap-1.5 whitespace-nowrap"
                >
                    <Icon name="apps" fontsize={16} />
                    <span>Coverage grid</span>
                </Button>
            </div>
        </Page.Toolbar>

        {#if loading && allSubmissions.length === 0}
            <div class="space-y-8" role="status" aria-label="Loading progress">
                <div class="grid grid-cols-2 border-y border-border md:grid-cols-4">
                    <div class="space-y-2 py-4 pr-4">
                        <Skeleton class="h-3.5 w-16 rounded-sm" />
                        <Skeleton class="h-8 w-14 rounded-md" />
                    </div>
                    <div class="space-y-2 border-l border-border py-4 pl-4 md:px-5">
                        <Skeleton class="h-3.5 w-20 rounded-sm" />
                        <Skeleton class="h-8 w-16 rounded-md" />
                    </div>
                    <div class="space-y-2 border-t border-border py-4 pr-4 md:border-l md:border-t-0 md:px-5">
                        <Skeleton class="h-3.5 w-20 rounded-sm" />
                        <Skeleton class="h-8 w-16 rounded-md" />
                    </div>
                    <div class="space-y-2 border-l border-t border-border py-4 pl-4 md:border-t-0 md:pl-5">
                        <Skeleton class="h-3.5 w-16 rounded-sm" />
                        <Skeleton class="h-8 w-16 rounded-md" />
                    </div>
                </div>
                <Skeleton class="h-56 w-full rounded-xl" />
                <span class="sr-only">Loading progress…</span>
            </div>
        {:else if errorMsg}
            <p class="rounded-lg bg-destructive/10 p-4 type-secondary text-destructive">
                {errorMsg}
            </p>
        {:else if allSubmissions.length === 0}
            <div class="flex flex-col items-center gap-4 py-16 text-center">
                <h2 class="type-section-title text-foreground">No progress yet</h2>
                <Button href="/practice">Practice</Button>
            </div>
        {:else}
            <div class="space-y-8 animate-fade-in">
                {#if pulse.dueResolveCount > 0}
                    <div class="flex flex-wrap items-center gap-2">
                        <a
                            href={resolve("progress?view=review")}
                            class="inline-flex min-h-10 md:min-h-8 items-center gap-2 md:gap-1.5 rounded-md border border-border bg-surface-container-lowest px-3.5 md:px-3 py-2 md:py-1.5 text-sm md:text-xs font-medium text-foreground shadow-xs transition-colors hover:border-input hover:bg-muted/40"
                        >
                            <span>{selectedSeries ? "Re-solve due (all series)" : "Re-solve due"}</span>
                            <span
                                class="rounded-sm bg-primary-soft px-1.5 py-0.5 font-mono text-xs md:text-[11px] font-semibold text-primary-soft-foreground tabular-nums"
                            >
                                {pulse.dueResolveCount}
                            </span>
                        </a>
                    </div>
                {/if}

                <!-- Core 4-stat summary -->
                <div class="space-y-2">
                    <dl class="grid grid-cols-2 border-y border-border md:grid-cols-4">
                        <div class="py-4 pr-4">
                            <dt class="type-caption text-muted-foreground">Problems</dt>
                            <dd class="mt-1 type-display tabular-nums text-foreground">{summaryStats.distinct}</dd>
                        </div>
                        <div class="border-l border-border py-4 pl-4 md:px-5">
                            <dt
                                class="type-caption text-muted-foreground cursor-help underline decoration-dotted decoration-border underline-offset-4"
                                title="First graded attempt per problem, solved correctly on the first try without hints."
                            >
                                Cold accuracy
                            </dt>
                            <dd class="mt-1 type-display tabular-nums text-foreground">
                                {pct(summaryStats.coldAccuracy)}
                            </dd>
                        </div>
                        <div class="border-t border-border py-4 pr-4 md:border-l md:border-t-0 md:px-5">
                            <dt class="type-caption text-muted-foreground">Median time</dt>
                            <dd class="mt-1 type-display tabular-nums text-foreground">
                                {fmtTime(summaryStats.medianTimeMs)}
                            </dd>
                        </div>
                        <div class="border-l border-t border-border py-4 pl-4 md:border-t-0 md:pl-5">
                            <dt
                                class="type-caption text-muted-foreground cursor-help underline decoration-dotted decoration-border underline-offset-4"
                                title="Graded attempts solved correctly without hints at or under target pace (≤ 1.0× target)."
                            >
                                On target
                            </dt>
                            <dd class="mt-1 type-display tabular-nums text-foreground">
                                {pct(summaryStats.onPaceRate)}
                            </dd>
                        </div>
                    </dl>
                    {#if allSubmissions.length >= 1000}
                        <p class="type-caption text-muted-foreground">Based on latest 1,000 submissions.</p>
                    {/if}
                </div>

                <!-- Contest Band x Speed Table -->
                {#if bandRows.length > 0 && selectedSeries}
                    <Page.Section title={`${selectedSeries.name} by number`}>
                        {#snippet actions()}
                            <a
                                href={resolve(`progress?view=coverage&series=${selectedSeries.id}`)}
                                class="type-caption text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
                            >
                                Coverage grid
                            </a>
                        {/snippet}

                        {#if aimeProjection}
                            <div
                                class="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-border bg-surface-container-lowest px-4 py-3 text-xs shadow-xs"
                            >
                                <div>
                                    <span
                                        class="text-muted-foreground cursor-help underline decoration-dotted decoration-border underline-offset-4"
                                        title={`Estimated 180-minute AIME score from your observed median times and cold accuracy across ${aimeProjection.coveredBands} of ${bandRows.length} bands; unattempted bands use conservative fallback estimates.`}
                                    >
                                        180m projection
                                    </span>
                                    <span class="ml-2 font-mono text-sm font-semibold text-foreground tabular-nums">
                                        ~{aimeProjection.projectedScore} / 15
                                    </span>
                                </div>
                                <div>
                                    <span class="text-muted-foreground">#1–5 time</span>
                                    <span
                                        class={cn(
                                            "ml-2 font-mono font-semibold tabular-nums",
                                            aimeProjection.firstFiveMinutes >
                                                aimeProjection.firstFiveTargetMinutes * 1.4
                                                ? "text-destructive"
                                                : aimeProjection.firstFiveMinutes >
                                                    aimeProjection.firstFiveTargetMinutes
                                                  ? "text-unsure"
                                                  : "text-correct",
                                        )}
                                    >
                                        ~{aimeProjection.firstFiveMinutes}m
                                    </span>
                                    <span class="font-mono text-muted-foreground">
                                        / {aimeProjection.firstFiveTargetMinutes}m
                                    </span>
                                </div>
                                {#if aimeProjection.biggestLever}
                                    <div class="text-muted-foreground">
                                        Biggest lever:
                                        <span class="font-medium text-foreground">
                                            {aimeProjection.biggestLever.bandLabel}
                                        </span>
                                        <span class="font-mono">
                                            ({aimeProjection.biggestLever.currentMinutes}m → {aimeProjection
                                                .biggestLever.targetMinutes}m saves ~{aimeProjection.biggestLever
                                                .minutesSaved}m)
                                        </span>
                                    </div>
                                {/if}
                            </div>
                        {/if}

                        <div class="overflow-x-auto border-y border-border">
                            <table class="w-full min-w-[34rem] text-left text-xs">
                                <thead>
                                    <tr class="border-b border-border text-muted-foreground">
                                        <th class="py-2.5 pr-4 font-medium">Band</th>
                                        <th class="py-2.5 px-3 font-medium">Seen</th>
                                        <th
                                            class="py-2.5 px-3 font-medium cursor-help"
                                            title="First graded attempt per problem, solved correctly on the first try without hints."
                                        >
                                            Cold %
                                        </th>
                                        <th class="py-2.5 px-3 font-medium">Median / Target</th>
                                        <th
                                            class="py-2.5 px-3 font-medium cursor-help"
                                            title="Graded attempts solved correctly without hints at or under target pace (≤ 1.0× target)."
                                        >
                                            On target
                                        </th>
                                        <th class="py-2.5 pl-3 text-right font-medium"></th>
                                    </tr>
                                </thead>
                                <tbody class="divide-y divide-border">
                                    {#each bandRows as row (row.band.key)}
                                        <tr>
                                            <td class="py-3 pr-4 font-medium text-foreground">
                                                {row.band.label}
                                            </td>
                                            <td class="py-3 px-3 font-mono text-muted-foreground tabular-nums">
                                                {row.distinctProblems}
                                            </td>
                                            <td class="py-3 px-3 font-mono text-foreground tabular-nums">
                                                {pct(row.coldAccuracy)}
                                            </td>
                                            <td class="py-3 px-3 font-mono tabular-nums">
                                                <span class={cn("font-semibold", paceTone(row.paceRatio))}>
                                                    {fmtTime(row.medianTimeMs)}
                                                </span>
                                                <span class="text-muted-foreground">
                                                    / {formatPaceDuration(row.band.targetSeconds)}
                                                </span>
                                                {#if row.slowCount > 0}
                                                    <span
                                                        class="ml-1.5 rounded bg-unsure-container/70 px-1.5 py-0.5 text-[10px] font-medium text-on-unsure-container"
                                                    >
                                                        {row.slowCount} slow
                                                    </span>
                                                {/if}
                                            </td>
                                            <td class="py-3 px-3 font-mono text-foreground tabular-nums">
                                                {pct(row.onPaceRate)}
                                            </td>
                                            <td class="py-3 pl-3 text-right">
                                                <Button
                                                    variant="outline"
                                                    size="xs"
                                                    disabled={launchingKey != null}
                                                    onclick={() => void launchBandTimedSet(row.band)}
                                                >
                                                    {launchingKey === `band:${row.band.key}`
                                                        ? "Starting…"
                                                        : "Timed set"}
                                                </Button>
                                            </td>
                                        </tr>
                                    {/each}
                                </tbody>
                            </table>
                        </div>
                    </Page.Section>
                {/if}

                <!-- Weekly Trend + Rating -->
                <div class="grid gap-10 lg:grid-cols-[1.08fr_0.92fr]">
                    <Page.Section title="Weekly volume & median time">
                        <div
                            class="grid grid-cols-6 gap-2 rounded-xl border border-border bg-surface-container-lowest p-4 shadow-xs"
                        >
                            {#each weeklyTrend as wk (wk.weekStartIso)}
                                {const barPct = $derived(Math.round((wk.graded / maxWeeklyGraded) * 100))}
                                <div class="flex flex-col items-center gap-1.5">
                                    <span class="font-mono text-[11px] font-semibold text-foreground tabular-nums">
                                        {wk.graded}
                                    </span>
                                    <div
                                        class="flex h-24 w-full items-end justify-center rounded-sm bg-surface-container-low/80 p-1"
                                    >
                                        <div
                                            class="w-full max-w-8 rounded-xs bg-primary transition-all"
                                            style:height={`${wk.graded > 0 ? Math.max(10, barPct) : 0}%`}
                                            title={`${wk.label}: ${wk.graded} graded · ${fmtTime(wk.medianTimeMs)} median`}
                                        ></div>
                                    </div>
                                    <span class="font-mono text-[11px] text-muted-foreground tabular-nums">
                                        {fmtTime(wk.medianTimeMs)}
                                    </span>
                                    <span class="text-[10px] text-muted-foreground">
                                        {wk.label}
                                    </span>
                                </div>
                            {/each}
                        </div>
                    </Page.Section>

                    <Page.Section title={selectedSeries ? "Overall level" : "Level"}>
                        {#snippet actions()}
                            {const formattedDelta = $derived(formatLevelDelta(ratingDelta))}
                            <span class="type-code tabular-nums text-foreground">
                                {formatPlayerLevel(latestRating)}
                                {#if formattedDelta}
                                    <span class={ratingDelta != null && ratingDelta > 0 ? "text-correct" : "text-destructive"}>
                                        {formattedDelta}
                                    </span>
                                {/if}
                            </span>
                        {/snippet}
                        <div class="rounded-xl border border-border bg-surface-container-lowest p-4 shadow-xs">
                            {#if selectedSeries}
                                <p class="mb-2 type-caption text-muted-foreground">Across all series</p>
                            {/if}
                            {#if visibleHistory.length > 0}
                                <RatingChart
                                    points={visibleHistory}
                                    color="var(--color-primary)"
                                    bandColor="var(--color-primary-soft)"
                                    bandOpacity={0.5}
                                />
                                {#if ratingProvisional}
                                    <p class="mt-2 type-caption text-muted-foreground">
                                        <span
                                            class="cursor-help underline decoration-dotted decoration-border underline-offset-4"
                                            title="Your level uncertainty is still high. Complete more unassisted problems for a stabilized level."
                                        >
                                            Provisional
                                        </span>
                                    </p>
                                {/if}
                            {:else}
                                <p class="py-10 text-center type-secondary text-muted-foreground">
                                    No rated matches in this range.
                                </p>
                            {/if}
                        </div>
                    </Page.Section>
                </div>

                <!-- Bottlenecks (from debriefs) -->
                {#if bottleneckStats.length > 0}
                    <Page.Section title="Bottlenecks">
                        {#snippet actions()}
                            <a
                                href={resolve("history")}
                                class="type-caption text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
                            >
                                Problem log
                            </a>
                        {/snippet}
                        <div class="space-y-3 border-y border-border py-4">
                            {#each bottleneckStats as stat (stat.bottleneck)}
                                <div class="space-y-1">
                                    <div class="flex items-baseline justify-between text-xs">
                                        <span class="font-medium text-foreground">{stat.label}</span>
                                        <span class="font-mono text-muted-foreground tabular-nums">
                                            {stat.count} · {Math.round(stat.share * 100)}%
                                        </span>
                                    </div>
                                    <div class="h-1.5 overflow-hidden rounded-full bg-muted">
                                        <div
                                            class="h-full rounded-full bg-primary/80"
                                            style:width={`${Math.round(stat.share * 100)}%`}
                                        ></div>
                                    </div>
                                </div>
                            {/each}
                        </div>
                    </Page.Section>
                {/if}

                <!-- By topic (with median time & on-target %) -->
                {#if topicRows.length > 0}
                    <Page.Section title="By topic">
                        <div class="border-t border-border">
                            {#each topicRows as topic (topic.topic)}
                                <div
                                    class="grid gap-3 border-b border-border py-4 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] sm:items-center sm:gap-6"
                                >
                                    <div class="min-w-0">
                                        <h3 class="type-body text-foreground">
                                            {topicLabel(topic.topic)}
                                        </h3>
                                        <p class="type-caption text-muted-foreground">
                                            {topic.distinctProblems}
                                            {topic.distinctProblems === 1 ? "problem" : "problems"} · {topic.graded} graded
                                        </p>
                                    </div>
                                    <div>
                                        <div class="type-code text-foreground">{pct(topic.coldAccuracy)}</div>
                                        <div
                                            class="type-caption text-muted-foreground cursor-help"
                                            title="First graded attempt per problem, solved correctly on the first try without hints."
                                        >
                                            cold
                                        </div>
                                    </div>
                                    <div>
                                        <div class="type-code text-foreground">{fmtTime(topic.medianTimeMs)}</div>
                                        <div class="type-caption text-muted-foreground">median</div>
                                    </div>
                                    <div>
                                        <div class="type-code text-foreground">{pct(topic.onPaceRate)}</div>
                                        <div
                                            class="type-caption text-muted-foreground cursor-help"
                                            title="Graded attempts solved correctly without hints at or under target pace (≤ 1.0× target)."
                                        >
                                            on target
                                        </div>
                                    </div>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onclick={() => void drillTopic(topic.topic)}
                                        disabled={launchingKey != null}
                                    >
                                        {launchingKey === `topic:${topic.topic}` ? "Starting…" : "Practice"}
                                    </Button>
                                </div>
                            {/each}
                        </div>
                    </Page.Section>
                {/if}
            </div>
        {/if}
    {/if}
</Page.Root>
