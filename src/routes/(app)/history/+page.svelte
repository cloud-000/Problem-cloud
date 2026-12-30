<script lang="ts">
    import { SvelteMap, SvelteSet } from "svelte/reactivity";
    import type { PageData } from "./$types";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { StatusTag } from "#lib/components/status-tag/index.js";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import { Combobox } from "#lib/components/combobox/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { DatePicker } from "#lib/components/date-picker/index.js";
    import { ProblemReview } from "#lib/components/problem/index.js";
    import { ProblemDebriefCard } from "#lib/components/debrief/index.js";
    import * as Page from "#lib/components/page/index.js";
    import { RangeSlider } from "#lib/components/range-slider/index.js";
    import { Subtabs } from "#lib/components/subtabs/index.js";
    import { TriStateSwitch, type TriState } from "#lib/components/toggle/index.js";
    import { fetchAllSeries, topicLabel, type ProblemRow } from "#lib/library.js";
    import { reviewEntryFromSubmission } from "#lib/progress.js";
    import { submissionOutcome } from "#lib/problem-response.js";
    import { formatPaceDuration, resolveTargetPace } from "#lib/pacing.js";
    import {
        DIFFICULTY_SCALE_MAX,
        DIFFICULTY_SCALE_MIN,
        DIFFICULTY_SCALE_STEP,
        ELO_SCALE_RANGE,
        difficultyAnchorFromElo,
        difficultyRangeToElo,
        formatDifficultyBadgeFromElo,
        formatDifficultyFromElo,
        formatDifficultyLevel,
        formatDifficultyRange,
    } from "#lib/difficulty-scale.js";
    import { matchesProblemTags, normalizeProblemTags, tagLabel } from "#lib/tags.js";
    import { writePracticeHandoff } from "#lib/practice/handoff.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { cn, problemLabel } from "#lib/utils.js";
    import {
        BOTTLENECK_LABELS,
        BOTTLENECK_OPTIONS,
        canonicalProblemId,
        classifyAttempt,
        fetchFullProblemForLog,
        fetchReviewWorkspace,
        fetchReviewWorkspaceCursorPage,
        groupSubmissionsByProblem,
        type LogProblemRow,
        type ProblemDebrief,
        type ProblemLogItem,
        type SubmissionWithPace,
    } from "#lib/debrief.js";
    import ProgressNav from "../progress/ProgressNav.svelte";

    let { data }: { data: PageData } = $props();
    let { supabase, user } = $derived(data);

    const MAX_ATTEMPT_SUMMARY_MS = 2 * 60 * 60 * 1000;

    // View mode: grouped by problem (default) or raw chronological attempts.
    let viewMode = $state<"problems" | "attempts">("problems");

    // Shared + problem-log filters
    let searchQuery = $state("");
    let seriesOptions = $state<{ value: string; label: string }[]>([]);
    let selectedSeriesIds = $state<string[]>([]);
    let selectedTags = $state<string[]>([]);
    let selectedOutcomes = $state<string[]>([]);
    let selectedFlags = $state<string[]>([]);
    let selectedBottlenecks = $state<string[]>([]);
    let takeawayFilter = $state<TriState>("neutral");
    let timeRange = $state("all");
    let startDate = $state("");
    let endDate = $state("");
    let difficultyRange = $state<[number, number]>([DIFFICULTY_SCALE_MIN, DIFFICULTY_SCALE_MAX]);
    let hasSolutionsFilter = $state<TriState>("neutral");
    const PAGE_SIZE = 200;
    let hasMoreHistory = $state(false);
    let loadingMoreHistory = $state(false);

    // Data state
    let submissions = $state.raw<SubmissionWithPace[]>([]);
    let debriefs = $state.raw<ProblemDebrief[]>([]);
    let extraProblems = $state<Map<number, ProblemLogItem["problem"]>>(new Map());
    let loading = $state(true);
    let errorMsg = $state<string | null>(null);
    let startingResolve = $state(false);

    // Expanded ids (canonical problem id in "problems" mode, submission id in "attempts" mode)
    let expandedIds = $state(new Set<number>());
    const hydratedProblems = new SvelteMap<number, ProblemRow>();
    const hydratingProblemIds = new SvelteSet<number>();

    async function hydrateProblem(problem: LogProblemRow | null | undefined) {
        if (!problem) return;
        const needsHydration = problem.summaryOnly === true || problem.statement == null;
        if (!needsHydration) return;
        if (hydratedProblems.has(problem.id) || hydratingProblemIds.has(problem.id)) return;
        hydratingProblemIds.add(problem.id);
        try {
            const full = await fetchFullProblemForLog(supabase, problem.id);
            if (full) hydratedProblems.set(problem.id, full);
        } catch (e) {
            toasts.error((e as Error).message || "Failed to load problem details.");
        } finally {
            hydratingProblemIds.delete(problem.id);
        }
    }

    function toggleExpand(id: number, problem?: LogProblemRow | null) {
        const next = new Set(expandedIds);
        if (next.has(id)) {
            next.delete(id);
        } else {
            next.add(id);
            void hydrateProblem(problem);
        }
        expandedIds = next;
    }

    $effect(() => {
        let cancelled = false;
        fetchAllSeries(supabase)
            .then((rows) => {
                if (cancelled) return;
                seriesOptions = rows.map((s) => ({ value: String(s.id), label: s.name }));
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    });

    async function loadData() {
        if (!user) {
            loading = false;
            return;
        }
        loading = true;
        try {
            const ws = await fetchReviewWorkspace(supabase, user.id, PAGE_SIZE);
            submissions = ws.submissions;
            hasMoreHistory = ws.submissions.length >= PAGE_SIZE;
            debriefs = ws.debriefs;
            const extras = new Map<number, ProblemLogItem["problem"]>();
            for (const item of ws.items) {
                if (item.attempts.length === 0) extras.set(item.canonicalId, item.problem);
            }
            extraProblems = extras;
            errorMsg = null;
        } catch (e) {
            errorMsg = (e as Error).message || "Failed to load problem log";
        } finally {
            loading = false;
        }
    }

    async function loadMoreHistory() {
        if (!user || loadingMoreHistory || !hasMoreHistory) return;
        const last = submissions[submissions.length - 1];
        if (!last) return;
        loadingMoreHistory = true;
        try {
            const nextPage = await fetchReviewWorkspaceCursorPage(supabase, user.id, PAGE_SIZE, {
                beforeCreatedAt: last.created_at,
                beforeId: last.id,
            });
            if (nextPage) {
                const seen = new Set(submissions.map((s) => s.id));
                const appended = nextPage.filter((s) => !seen.has(s.id));
                submissions = [...submissions, ...appended];
                hasMoreHistory = nextPage.length >= PAGE_SIZE;
                return;
            }
            // Fallback when cursor RPC is unavailable.
            const nextLimit = submissions.length + PAGE_SIZE;
            const ws = await fetchReviewWorkspace(supabase, user.id, nextLimit);
            submissions = ws.submissions;
            hasMoreHistory = ws.submissions.length >= nextLimit;
        } catch (e) {
            toasts.error((e as Error).message || "Failed to load more history");
        } finally {
            loadingMoreHistory = false;
        }
    }

    $effect(() => {
        void loadData();
    });

    function mergeSavedDebrief(saved: ProblemDebrief) {
        const idx = debriefs.findIndex((d) => d.problem_id === saved.problem_id);
        if (idx >= 0) debriefs = debriefs.map((d, i) => (i === idx ? saved : d));
        else debriefs = [saved, ...debriefs];
    }

    const SOURCE_LABELS: Record<string, string> = {
        practice: "Practice",
        test: "Timed test",
        review: "Review",
        library: "Library",
    };

    function formatSource(source: string | null | undefined): string | null {
        if (!source) return null;
        return SOURCE_LABELS[source] ?? source.replaceAll("_", " ").replace(/^\w/, (c) => c.toUpperCase());
    }

    function parseLocalDateBound(isoDate: string, endOfDay: boolean): Date | null {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
        if (!match) return null;
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        return endOfDay ? new Date(year, month - 1, day, 23, 59, 59, 999) : new Date(year, month - 1, day, 0, 0, 0, 0);
    }

    let hasTimeRangeFilter = $derived(
        timeRange === "today" ||
            timeRange === "week" ||
            timeRange === "month" ||
            (timeRange === "custom" && (startDate !== "" || endDate !== "")),
    );

    function matchesTimeRange(iso: string): boolean {
        const created = new Date(iso);
        if (timeRange === "today") {
            const todayStart = new Date();
            todayStart.setHours(0, 0, 0, 0);
            return created >= todayStart;
        }
        if (timeRange === "week") {
            const cutoff = new Date();
            cutoff.setDate(cutoff.getDate() - 7);
            return created >= cutoff;
        }
        if (timeRange === "month") {
            const cutoff = new Date();
            cutoff.setDate(cutoff.getDate() - 30);
            return created >= cutoff;
        }
        if (timeRange === "custom") {
            if (startDate) {
                const start = parseLocalDateBound(startDate, false);
                if (start && created < start) return false;
            }
            if (endDate) {
                const end = parseLocalDateBound(endDate, true);
                if (end && created > end) return false;
            }
        }
        return true;
    }

    function matchesSeries(seriesId: number | null | undefined): boolean {
        if (selectedSeriesIds.length === 0) return true;
        return seriesId != null && selectedSeriesIds.includes(String(seriesId));
    }

    let hasDifficultyFilter = $derived(
        difficultyRange[0] > DIFFICULTY_SCALE_MIN || difficultyRange[1] < DIFFICULTY_SCALE_MAX,
    );

    function matchesDifficulty(rating: number | null | undefined): boolean {
        if (!hasDifficultyFilter) return true;
        if (rating == null) return false;
        const [eloLo, eloHi] = difficultyRangeToElo(difficultyRange);
        const minElo = difficultyRange[0] <= DIFFICULTY_SCALE_MIN ? ELO_SCALE_RANGE[0] : eloLo;
        const maxElo = difficultyRange[1] >= DIFFICULTY_SCALE_MAX ? ELO_SCALE_RANGE[1] : eloHi;
        return rating >= minElo && rating <= maxElo;
    }

    function matchesTags(tags: readonly string[] | null | undefined): boolean {
        if (selectedTags.length === 0) return true;
        return matchesProblemTags(tags, selectedTags, "all");
    }

    function formatDifficultyTooltip(rating: { rating: number; rd?: number; attempts?: number }): string {
        const levelText = formatDifficultyFromElo(rating.rating);
        const anchor = difficultyAnchorFromElo(rating.rating);
        const attempts = rating.attempts;
        const suffix =
            typeof attempts === "number" && attempts > 0
                ? ` · ${attempts} rated ${attempts === 1 ? "attempt" : "attempts"}`
                : "";
        return `Difficulty ${levelText}/10${anchor ? ` (${anchor})` : ""}${suffix}`;
    }

    function matchesHasSolutions(problem: LogProblemRow | null | undefined): boolean {
        if (hasSolutionsFilter === "neutral") return true;
        if (!problem) return hasSolutionsFilter === "off";
        const has =
            typeof (problem as { has_solution?: boolean }).has_solution === "boolean"
                ? (problem as { has_solution?: boolean }).has_solution!
                : (problem.official_solutions?.length ?? 0) > 0;
        return hasSolutionsFilter === "on" ? has : !has;
    }

    let normalizedSearch = $derived(searchQuery.trim().toLowerCase());
    let debriefByCanonical = $derived(new Map(debriefs.map((d) => [d.problem_id, d])));

    function matchesSearch(
        problem: LogProblemRow | null | undefined,
        debrief: ProblemDebrief | null | undefined,
        extraFields: readonly (string | null | undefined)[] = [],
    ): boolean {
        if (!normalizedSearch) return true;
        const haystack: string[] = [];
        if (problem) {
            haystack.push(
                problemLabel(problem),
                String(problem.id),
                problem.canonical_id != null ? String(problem.canonical_id) : "",
                problem.tests?.name ?? "",
                problem.tests?.series?.name ?? "",
                (problem.topic ? topicLabel(problem.topic) : "") ?? "",
            );
            for (const slug of normalizeProblemTags(problem.tags)) {
                haystack.push(slug, tagLabel(slug));
            }
        }
        if (debrief?.takeaway) haystack.push(debrief.takeaway);
        if (debrief?.bottleneck) haystack.push(BOTTLENECK_LABELS[debrief.bottleneck]);
        for (const extra of extraFields) {
            if (extra) haystack.push(extra);
        }
        return haystack.some((field) => field.toLowerCase().includes(normalizedSearch));
    }

    // Grouped problem log items
    let allProblemItems = $derived(groupSubmissionsByProblem(submissions, debriefs, extraProblems));

    let tagOptions = $derived.by(() => {
        const counts = new Map<string, number>();
        for (const item of allProblemItems) {
            for (const slug of normalizeProblemTags(item.problem.tags)) {
                counts.set(slug, (counts.get(slug) ?? 0) + 1);
            }
        }
        return [...counts.entries()]
            .sort((a, b) => b[1] - a[1] || tagLabel(a[0]).localeCompare(tagLabel(b[0])))
            .map(([slug]) => ({ value: slug, label: tagLabel(slug) }));
    });

    let filteredProblemItems = $derived.by(() =>
        allProblemItems.filter((item) => {
            if (!matchesSearch(item.problem, item.debrief)) return false;
            if (!matchesSeries(item.problem.tests?.series_id)) return false;
            if (!matchesTags(item.problem.tags)) return false;
            if (!matchesDifficulty(item.problem.rating?.rating)) return false;
            if (!matchesHasSolutions(item.problem)) return false;
            if (hasTimeRangeFilter) {
                if (!item.latestSubmission || !matchesTimeRange(item.latestSubmission.created_at)) {
                    return false;
                }
            }
            if (selectedOutcomes.length > 0) {
                if (!item.latestSubmission || !selectedOutcomes.includes(submissionOutcome(item.latestSubmission))) {
                    return false;
                }
            }
            if (selectedFlags.length > 0) {
                const hits = selectedFlags.some((flag) => {
                    if (flag === "slow") return item.hasSlowAttempt;
                    if (flag === "missed") return item.hasMissedAttempt;
                    if (flag === "hinted") return item.hasHintedAttempt;
                    if (flag === "queued") return item.requeueState !== "none";
                    if (flag === "bookmarked") return Boolean(item.debrief?.bookmarked);
                    return false;
                });
                if (!hits) return false;
            }
            if (selectedBottlenecks.length > 0) {
                if (!item.debrief?.bottleneck || !selectedBottlenecks.includes(item.debrief.bottleneck)) {
                    return false;
                }
            }
            if (takeawayFilter !== "neutral") {
                const hasNote = Boolean(item.debrief?.takeaway?.trim());
                if (takeawayFilter === "on" ? !hasNote : hasNote) return false;
            }
            return true;
        }),
    );

    // Raw attempts view
    let filteredSubmissions = $derived.by(() =>
        submissions.filter((sub) => {
            const debrief = sub.problems ? debriefByCanonical.get(canonicalProblemId(sub.problems)) : null;
            if (!matchesSearch(sub.problems, debrief, [sub.answer, formatSource(sub.source)])) return false;
            if (selectedOutcomes.length > 0) {
                if (!selectedOutcomes.includes(submissionOutcome(sub))) return false;
            }
            if (!matchesTimeRange(sub.created_at)) return false;
            if (!matchesSeries(sub.problems?.tests?.series_id)) return false;
            if (!matchesTags(sub.problems?.tags)) return false;
            if (!matchesDifficulty(sub.problems?.rating?.rating)) return false;
            if (!matchesHasSolutions(sub.problems)) return false;
            return true;
        }),
    );

    // Summary stats over active filtered set
    let stats = $derived.by(() => {
        const subs = viewMode === "problems" ? filteredProblemItems.flatMap((i) => i.attempts) : filteredSubmissions;
        const graded = subs.filter((s) => !s.skipped && s.is_correct !== null);
        const correct = graded.filter((s) => s.is_correct === true).length;
        const accuracy = graded.length === 0 ? "—" : `${Math.round((correct / graded.length) * 100)}%`;
        const distinctCount =
            viewMode === "problems"
                ? filteredProblemItems.length
                : new Set(subs.map((s) => (s.problems ? canonicalProblemId(s.problems) : s.problem_id))).size;
        let slowProblems: number;
        if (viewMode === "problems") {
            slowProblems = filteredProblemItems.filter((i) => i.hasSlowAttempt).length;
        } else {
            const slowIds = new Set<number>();
            for (const sub of filteredSubmissions) {
                if (!sub.problems) continue;
                const classification = classifyAttempt(
                    {
                        isCorrect: sub.is_correct,
                        skipped: sub.skipped,
                        elapsedMs: sub.elapsed_ms,
                        hintsUsed: sub.hints_used ?? 0,
                        triesUsed: sub.tries_used ?? 0,
                        targetMs: sub.target_ms ?? null,
                    },
                    sub.problems,
                );
                if (classification.isSlow) slowIds.add(canonicalProblemId(sub.problems));
            }
            slowProblems = slowIds.size;
        }
        let totalMs = 0;
        let cappedOutlierCount = 0;
        for (const s of subs) {
            const rawMs = s.elapsed_ms ?? 0;
            if (rawMs <= 0) continue;
            if (rawMs > MAX_ATTEMPT_SUMMARY_MS) {
                cappedOutlierCount += 1;
                totalMs += MAX_ATTEMPT_SUMMARY_MS;
            } else {
                totalMs += rawMs;
            }
        }
        const totalSec = Math.floor(totalMs / 1000);
        const hrs = Math.floor(totalSec / 3600);
        const mins = Math.floor((totalSec % 3600) / 60);
        const secs = totalSec % 60;
        const timeSpent = hrs > 0 ? `${hrs}h ${mins}m` : mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
        return {
            distinctCount,
            attempts: subs.length,
            accuracy,
            slowProblems,
            timeSpent,
            cappedOutlierCount,
        };
    });

    function getDayLabel(dateStr: string): string {
        const date = new Date(dateStr);
        const today = new Date();
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        if (date.toDateString() === today.toDateString()) return "Today";
        if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
        return date.toLocaleDateString("en-US", {
            weekday: "long",
            year: "numeric",
            month: "long",
            day: "numeric",
        });
    }

    let groupedSubmissions = $derived.by(() => {
        const groupsMap: Record<string, SubmissionWithPace[]> = {};
        for (const sub of filteredSubmissions) {
            const label = getDayLabel(sub.created_at);
            (groupsMap[label] ??= []).push(sub);
        }
        return Object.entries(groupsMap).map(([dayLabel, items]) => ({ dayLabel, items }));
    });

    let hasActiveFilters = $derived(
        normalizedSearch !== "" ||
            selectedSeriesIds.length > 0 ||
            selectedTags.length > 0 ||
            selectedOutcomes.length > 0 ||
            (viewMode === "problems" &&
                (selectedFlags.length > 0 || selectedBottlenecks.length > 0 || takeawayFilter !== "neutral")) ||
            timeRange !== "all" ||
            startDate !== "" ||
            endDate !== "" ||
            hasDifficultyFilter ||
            hasSolutionsFilter !== "neutral",
    );

    function resetFilters() {
        searchQuery = "";
        selectedSeriesIds = [];
        selectedTags = [];
        selectedOutcomes = [];
        selectedFlags = [];
        selectedBottlenecks = [];
        takeawayFilter = "neutral";
        timeRange = "all";
        startDate = "";
        endDate = "";
        difficultyRange = [DIFFICULTY_SCALE_MIN, DIFFICULTY_SCALE_MAX];
        hasSolutionsFilter = "neutral";
    }

    function formatCompactElapsed(ms: number | null) {
        if (ms == null || !Number.isFinite(ms) || ms <= 0) return "0s";
        const totalSeconds = Math.floor(ms / 1000);
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
        if (minutes >= 10) return `${minutes}m`;
        return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
    }

    function formatTimeOfDay(dateStr: string): string {
        return new Date(dateStr).toLocaleTimeString("en-US", {
            hour: "numeric",
            minute: "2-digit",
        });
    }

    async function resolveProblemsBlind(targetItems: ProblemLogItem[], title?: string) {
        if (!user || startingResolve || targetItems.length === 0) return;
        startingResolve = true;
        try {
            const ids = targetItems.slice(0, 25).map((item) => item.problem.id);
            if (ids.length === 1) {
                await goto(resolve(`practice?retry=${ids[0]}`));
                return;
            }
            writePracticeHandoff({
                kind: "review-queue",
                name: title ?? `Re-solve log (${ids.length})`,
                problemIds: ids,
            });
            await goto(resolve("practice"));
        } catch (e) {
            toasts.error((e as Error).message || "Failed to start re-solve.");
        } finally {
            startingResolve = false;
        }
    }

    const selectOptions = [
        { value: "all", label: "All Time" },
        { value: "today", label: "Today" },
        { value: "week", label: "Past 7 Days" },
        { value: "month", label: "Past 30 Days" },
        { value: "custom", label: "Custom Range..." },
    ];

    const outcomeOptions = [
        { value: "correct", label: "Correct" },
        { value: "incorrect", label: "Incorrect" },
        { value: "ungraded", label: "Ungraded" },
        { value: "skipped", label: "Skipped" },
    ];

    const flagOptions = [
        { value: "slow", label: "Slow solve" },
        { value: "missed", label: "Ever missed" },
        { value: "hinted", label: "Used hints" },
        { value: "queued", label: "In re-solve queue" },
        { value: "bookmarked", label: "Bookmarked" },
    ];

    const bottleneckOptions = BOTTLENECK_OPTIONS.map((o) => ({
        value: o.value,
        label: o.label,
    }));
</script>

<svelte:head><title>Problem Log · ProblemCloud</title></svelte:head>

<Page.Root width="standard">
    <h1 class="sr-only">Problem Log</h1>

    <ProgressNav active="history" />

    {#if !user}
        <div class="flex flex-col items-center gap-4 py-16 text-center">
            <div>
                <h2 class="type-section-title text-foreground">Sign in to view your problem log</h2>
                <p class="mt-1 type-secondary text-muted-foreground">
                    Your attempt progression, pace, and takeaways are recorded automatically.
                </p>
            </div>
            <Button href="/auth/login">Log in</Button>
        </div>
    {:else}
        <Page.Section>
            <div class="flex flex-wrap items-center justify-between gap-3 pb-4">
                <Subtabs
                    variant="pill"
                    size="sm"
                    inline
                    value={viewMode}
                    onchange={(v) => {
                        viewMode = v as "problems" | "attempts";
                        expandedIds = new Set();
                    }}
                >
                    <Subtabs.List aria-label="History view mode">
                        <Subtabs.Trigger value="problems">
                            By problem ({filteredProblemItems.length})
                        </Subtabs.Trigger>
                        <Subtabs.Trigger value="attempts">
                            All attempts ({filteredSubmissions.length})
                        </Subtabs.Trigger>
                    </Subtabs.List>
                </Subtabs>

                {#if viewMode === "problems" && filteredProblemItems.length > 0}
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={startingResolve}
                        onclick={() => void resolveProblemsBlind(filteredProblemItems)}
                    >
                        {startingResolve
                            ? "Starting…"
                            : `Re-solve filtered (${Math.min(25, filteredProblemItems.length)})`}
                    </Button>
                {/if}
            </div>

            <div class="grid grid-cols-2 border-y border-border md:grid-cols-4">
                <div class="py-4 pr-4">
                    <div class="type-code text-foreground">{stats.distinctCount}</div>
                    <div class="type-caption text-muted-foreground">problems</div>
                </div>
                <div class="border-l border-border py-4 pl-4 md:px-5">
                    <div class="type-code text-foreground">{stats.accuracy}</div>
                    <div class="type-caption text-muted-foreground">accuracy</div>
                </div>
                <div class="border-t border-border py-4 pr-4 md:border-l md:border-t-0 md:px-5">
                    <div class="type-code text-foreground">{stats.slowProblems}</div>
                    <div class="type-caption text-muted-foreground">with slow solves</div>
                </div>
                <div class="border-l border-t border-border py-4 pl-4 md:border-t-0 md:pl-5">
                    <div class="type-code text-foreground">{stats.timeSpent}</div>
                    <div
                        class="type-caption text-muted-foreground"
                        title={stats.cappedOutlierCount > 0
                            ? `${stats.cappedOutlierCount} ${stats.cappedOutlierCount === 1 ? "attempt" : "attempts"} over 2h capped at 2h each in summary`
                            : undefined}
                    >
                        {stats.cappedOutlierCount > 0 ? "time spent (2h/try cap)" : "time spent"}
                    </div>
                </div>
            </div>
            {#if hasMoreHistory}
                <p class="mt-2 type-caption text-muted-foreground">
                    Showing most recent {submissions.length} attempts.
                </p>
            {/if}
        </Page.Section>

        <Page.Toolbar>
            <div class="relative w-full">
                <Icon
                    name="search"
                    fontsize={18}
                    class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                    type="text"
                    bind:value={searchQuery}
                    placeholder="Search loaded rows by problem, contest, ID, or note…"
                    aria-label="Search problem log"
                    class="pl-9 pr-9 md:pl-9 md:pr-9"
                />
                {#if searchQuery}
                    <button
                        type="button"
                        onclick={() => (searchQuery = "")}
                        aria-label="Clear search"
                        class="absolute top-1/2 right-1.5 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <Icon name="close" fontsize={16} />
                    </button>
                {/if}
            </div>
            <div class="grid w-full gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <label class="flex min-w-0 flex-col gap-1.5">
                    <span class="type-caption text-muted-foreground">Series</span>
                    <Combobox
                        options={seriesOptions}
                        strict
                        bind:value={selectedSeriesIds}
                        placeholder="All series"
                        inputPlaceholder="Add series…"
                    />
                </label>
                <label class="flex min-w-0 flex-col gap-1.5">
                    <span class="type-caption text-muted-foreground">Tags</span>
                    <Combobox
                        options={tagOptions}
                        strict
                        disabled={tagOptions.length === 0 && selectedTags.length === 0}
                        bind:value={selectedTags}
                        placeholder={tagOptions.length === 0 ? "No tags" : "All tags"}
                        inputPlaceholder="Add tag…"
                    />
                </label>
                <label class="flex min-w-0 flex-col gap-1.5">
                    <span class="type-caption text-muted-foreground">
                        {viewMode === "problems" ? "Latest outcome" : "Outcome"}
                    </span>
                    <Combobox
                        options={outcomeOptions}
                        strict
                        bind:value={selectedOutcomes}
                        placeholder="All outcomes"
                        inputPlaceholder="Add outcome…"
                    />
                </label>
                {#if viewMode === "problems"}
                    <label class="flex min-w-0 flex-col gap-1.5">
                        <span class="type-caption text-muted-foreground">Flags</span>
                        <Combobox
                            options={flagOptions}
                            strict
                            bind:value={selectedFlags}
                            placeholder="Any"
                            inputPlaceholder="Add flag…"
                        />
                    </label>
                    <label class="flex min-w-0 flex-col gap-1.5">
                        <span class="type-caption text-muted-foreground">Bottleneck</span>
                        <Combobox
                            options={bottleneckOptions}
                            strict
                            bind:value={selectedBottlenecks}
                            placeholder="Any"
                            inputPlaceholder="Add bottleneck…"
                        />
                    </label>
                {/if}
                <label class="flex min-w-0 flex-col gap-1.5">
                    <span class="type-caption text-muted-foreground">Time range</span>
                    <Select options={selectOptions} bind:value={timeRange} />
                </label>
                <div class="flex min-w-0 flex-col gap-1.5">
                    <div class="flex items-center justify-between gap-2">
                        <span class="type-caption text-muted-foreground">Difficulty</span>
                        <span
                            class={cn(
                                "font-mono text-xs tabular-nums",
                                hasDifficultyFilter ? "font-medium text-foreground" : "text-muted-foreground",
                            )}
                        >
                            {hasDifficultyFilter ? formatDifficultyRange(difficultyRange) : "Any"}
                        </span>
                    </div>
                    <div class="flex min-h-9 items-center">
                        <RangeSlider
                            bind:value={difficultyRange}
                            min={DIFFICULTY_SCALE_MIN}
                            max={DIFFICULTY_SCALE_MAX}
                            step={DIFFICULTY_SCALE_STEP}
                            showBounds={false}
                            formatValue={(v) => formatDifficultyLevel(v)}
                            label="Difficulty"
                        />
                    </div>
                </div>
                <div class="flex min-w-0 flex-col gap-1.5">
                    <span class="type-caption text-muted-foreground">Has solutions</span>
                    <div class="flex min-h-9 items-center gap-2">
                        <TriStateSwitch bind:value={hasSolutionsFilter} size="sm" />
                        <span class="type-caption text-muted-foreground">
                            {hasSolutionsFilter === "on" ? "Yes" : hasSolutionsFilter === "off" ? "No" : "Any"}
                        </span>
                    </div>
                </div>
                {#if viewMode === "problems"}
                    <div class="flex min-w-0 flex-col gap-1.5">
                        <span class="type-caption text-muted-foreground">Notes</span>
                        <div class="flex min-h-9 items-center gap-2">
                            <TriStateSwitch bind:value={takeawayFilter} size="sm" />
                            <span class="type-caption text-muted-foreground">
                                {takeawayFilter === "on" ? "With note" : takeawayFilter === "off" ? "No note" : "Any"}
                            </span>
                        </div>
                    </div>
                {/if}
                {#if timeRange === "custom"}
                    <label class="flex min-w-0 flex-col gap-1.5">
                        <span class="type-caption text-muted-foreground">Start date</span>
                        <DatePicker bind:value={startDate} placeholder="Start date" max={endDate || undefined} />
                    </label>
                    <label class="flex min-w-0 flex-col gap-1.5">
                        <span class="type-caption text-muted-foreground">End date</span>
                        <DatePicker bind:value={endDate} placeholder="End date" min={startDate || undefined} />
                    </label>
                {/if}
            </div>
            {#if hasActiveFilters}
                <Button variant="ghost" size="sm" onclick={resetFilters}>Clear filters</Button>
            {/if}
        </Page.Toolbar>

        {#if loading && submissions.length === 0}
            <div class="space-y-4" role="status" aria-label="Loading problem log">
                {#each Array(5) as _, i (i)}
                    <div class="flex items-center justify-between gap-4 border-b border-border py-4">
                        <div class="space-y-1.5">
                            <Skeleton class="h-4 w-48 rounded-sm" />
                            <Skeleton class="h-3 w-72 rounded-sm" />
                        </div>
                        <Skeleton class="h-4 w-20 rounded-sm" />
                    </div>
                {/each}
                <span class="sr-only">Loading problem log…</span>
            </div>
        {:else if errorMsg}
            <p class="rounded-lg bg-destructive/10 p-4 type-secondary text-destructive">{errorMsg}</p>
        {:else if viewMode === "problems"}
            {#if filteredProblemItems.length === 0}
                <div class="flex flex-col items-center gap-4 py-16 text-center">
                    <h2 class="type-section-title text-foreground">No matching problems</h2>
                    {#if hasActiveFilters}
                        <Button onclick={resetFilters}>Clear filters</Button>
                    {:else}
                        <Button href="/practice">Practice</Button>
                    {/if}
                </div>
            {:else}
                <div class="border-t border-border animate-fade-in">
                    {#each filteredProblemItems as item (item.canonicalId)}
                        {const isExpanded = $derived(expandedIds.has(item.canonicalId))}
                        {const latest = $derived(item.latestSubmission)}
                        {const targetSec = $derived(
                            item.latestClassification?.targetSeconds ?? resolveTargetPace(item.problem).seconds,
                        )}
                        <div class="border-b border-border">
                            <button
                                type="button"
                                onclick={() => toggleExpand(item.canonicalId, item.problem)}
                                aria-expanded={isExpanded}
                                class="grid w-full gap-3 py-4 text-left transition-colors hover:bg-muted/40 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:items-center sm:gap-4 sm:px-2"
                            >
                                {#if latest}
                                    <StatusTag class="w-fit" status={submissionOutcome(latest)} />
                                {:else}
                                    <span class="rounded bg-surface-container px-2 py-0.5 text-xs text-muted-foreground"
                                        >Queued</span
                                    >
                                {/if}
                                <div class="min-w-0 space-y-1">
                                    <div class="flex flex-wrap items-center gap-1.5">
                                        <span class="type-body font-medium text-foreground">
                                            {problemLabel(item.problem)}
                                        </span>
                                        {#if item.latestClassification?.isSlow}
                                            <span
                                                class="rounded bg-unsure-container/80 px-1.5 py-0.5 text-[11px] font-medium text-on-unsure-container"
                                            >
                                                Slow
                                            </span>
                                        {/if}
                                        {#if item.debrief?.bottleneck}
                                            <span
                                                class="rounded bg-surface-container px-1.5 py-0.5 text-[11px] text-muted-foreground"
                                            >
                                                {BOTTLENECK_LABELS[item.debrief.bottleneck]}
                                            </span>
                                        {/if}
                                        {#if item.requeueState === "due"}
                                            <span
                                                class="rounded bg-primary-soft px-1.5 py-0.5 text-[11px] font-medium text-primary-soft-foreground"
                                            >
                                                Re-solve due
                                            </span>
                                        {:else if item.requeueState === "upcoming"}
                                            <span
                                                class="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground"
                                            >
                                                In review
                                            </span>
                                        {/if}
                                    </div>
                                    {#if item.debrief?.takeaway}
                                        <p class="truncate text-xs text-foreground/85">
                                            {item.debrief.takeaway}
                                        </p>
                                    {/if}
                                    <div
                                        class="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-muted-foreground"
                                    >
                                        {#if item.problem.topic}
                                            <span class="font-sans">{topicLabel(item.problem.topic)}</span>
                                            <span>·</span>
                                        {/if}
                                        {#if item.problem.rating}
                                            <span
                                                class="tabular-nums"
                                                title={formatDifficultyTooltip(item.problem.rating)}
                                            >
                                                {formatDifficultyBadgeFromElo(item.problem.rating.rating)}
                                            </span>
                                            <span>·</span>
                                        {/if}
                                        <span>
                                            {#each item.attempts as attempt, idx (attempt.id)}
                                                {#if idx > 0}
                                                    →
                                                {/if}
                                                <span
                                                    class={attempt.skipped
                                                        ? "text-unsure"
                                                        : attempt.is_correct
                                                          ? "text-correct"
                                                          : "text-destructive"}
                                                >
                                                    {attempt.skipped ? "↷" : attempt.is_correct ? "✓" : "✗"}
                                                    {formatCompactElapsed(attempt.elapsed_ms)}
                                                </span>
                                            {/each}
                                        </span>
                                        <span>· target {formatPaceDuration(targetSec)}</span>
                                    </div>
                                </div>
                                <span class="hidden sm:inline font-mono text-xs text-muted-foreground tabular-nums">
                                    {item.attempts.length}
                                    {item.attempts.length === 1 ? "try" : "tries"}
                                </span>
                                <Icon name={isExpanded ? "expand_less" : "expand_more"} class="text-muted-foreground" />
                            </button>

                            {#if isExpanded}
                                {const resolvedProblem = $derived(
                                    hydratedProblems.get(item.problem.id) ?? item.problem,
                                )}
                                {const isHydrating = $derived(hydratingProblemIds.has(item.problem.id))}
                                <div class="space-y-4 border-t border-border bg-surface-container-low/30 px-4 py-5">
                                    <div class="flex justify-end">
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={startingResolve}
                                            onclick={() =>
                                                void resolveProblemsBlind(
                                                    [item],
                                                    `Re-solve: ${problemLabel(resolvedProblem)}`,
                                                )}
                                        >
                                            Re-solve
                                        </Button>
                                    </div>

                                    {#if latest}
                                        {#if isHydrating}
                                            <div class="space-y-2.5" role="status" aria-label="Loading problem details">
                                                <Skeleton class="h-4 w-3/4 rounded-sm" />
                                                <Skeleton class="h-4 w-full rounded-sm" />
                                                <Skeleton class="h-4 w-2/3 rounded-sm" />
                                                <span class="sr-only">Loading problem details…</span>
                                            </div>
                                        {:else}
                                            <ProblemReview
                                                entry={reviewEntryFromSubmission(latest, resolvedProblem)}
                                                showHeader={false}
                                                autoRevealSolution={false}
                                                class="border-0 bg-transparent p-0"
                                            />
                                        {/if}
                                    {/if}

                                    <ProblemDebriefCard
                                        {supabase}
                                        userId={user.id}
                                        problem={resolvedProblem}
                                        attempt={latest
                                            ? {
                                                  isCorrect: latest.is_correct,
                                                  skipped: latest.skipped,
                                                  elapsedMs: latest.elapsed_ms,
                                                  hintsUsed: latest.hints_used ?? 0,
                                                  targetMs: latest.target_ms ?? null,
                                              }
                                            : null}
                                        debrief={item.debrief}
                                        onsaved={mergeSavedDebrief}
                                    />
                                </div>
                            {/if}
                        </div>
                    {/each}
                </div>
            {/if}
        {:else if filteredSubmissions.length === 0}
            <div class="flex flex-col items-center gap-4 py-16 text-center">
                <div>
                    <h2 class="type-section-title text-foreground">No submissions found</h2>
                    <p class="mt-1 type-secondary text-muted-foreground">
                        {hasActiveFilters
                            ? "Try clearing the current filters."
                            : "Start practicing to see your attempts here."}
                    </p>
                </div>
                {#if hasActiveFilters}
                    <Button onclick={resetFilters}>Clear filters</Button>
                {:else}
                    <Button href="/practice">Start practicing</Button>
                {/if}
            </div>
        {:else}
            <div class="space-y-8 animate-fade-in">
                {#each groupedSubmissions as group (group.dayLabel)}
                    <section aria-labelledby={`history-${group.dayLabel.replaceAll(" ", "-")}`}>
                        <h2
                            id={`history-${group.dayLabel.replaceAll(" ", "-")}`}
                            class="type-section-title text-foreground"
                        >
                            {group.dayLabel}
                        </h2>
                        <div class="mt-3 border-t border-border">
                            {#each group.items as sub (sub.id)}
                                {const isExpanded = $derived(expandedIds.has(sub.id))}
                                <div class="border-b border-border">
                                    <button
                                        type="button"
                                        onclick={() => toggleExpand(sub.id, sub.problems)}
                                        aria-expanded={isExpanded}
                                        class="grid min-h-16 w-full gap-3 py-4 text-left transition-colors hover:bg-muted/40 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:items-center sm:gap-5 sm:px-2"
                                    >
                                        <StatusTag class="w-fit" status={submissionOutcome(sub)} />
                                        <div class="min-w-0">
                                            <span class="type-body text-foreground">
                                                {sub.problems?.tests?.name ?? "Practice problem"}
                                                <span class="text-muted-foreground">
                                                    · Problem {(sub.problems?.n ?? 0) + 1}
                                                </span>
                                            </span>
                                            <span
                                                class="mt-0.5 flex flex-wrap gap-x-2 type-caption text-muted-foreground"
                                            >
                                                <span>{formatTimeOfDay(sub.created_at)}</span>
                                                {#if formatSource(sub.source)}
                                                    <span>· {formatSource(sub.source)}</span>
                                                {/if}
                                                {#if sub.problems?.rating}
                                                    <span
                                                        class="font-mono tabular-nums"
                                                        title={formatDifficultyTooltip(sub.problems.rating)}
                                                    >
                                                        · {formatDifficultyBadgeFromElo(sub.problems.rating.rating)}
                                                    </span>
                                                {/if}
                                                {#if (sub.hints_used ?? 0) > 0}
                                                    <span
                                                        >· {sub.hints_used}
                                                        {sub.hints_used === 1 ? "hint" : "hints"}</span
                                                    >
                                                {/if}
                                            </span>
                                        </div>
                                        <span class="type-code text-muted-foreground">
                                            {formatCompactElapsed(sub.elapsed_ms)}
                                        </span>
                                        <Icon
                                            name={isExpanded ? "expand_less" : "expand_more"}
                                            class="text-muted-foreground"
                                        />
                                    </button>

                                    {#if isExpanded}
                                        <div class="border-t border-border bg-surface-container-low/30 px-4 py-5">
                                            {#if sub.problems}
                                                {const resolvedProblem = $derived(
                                                    hydratedProblems.get(sub.problems.id) ?? sub.problems,
                                                )}
                                                {#if hydratingProblemIds.has(sub.problems.id)}
                                                    <div
                                                        class="space-y-2.5"
                                                        role="status"
                                                        aria-label="Loading problem details"
                                                    >
                                                        <Skeleton class="h-4 w-3/4 rounded-sm" />
                                                        <Skeleton class="h-4 w-full rounded-sm" />
                                                        <Skeleton class="h-4 w-2/3 rounded-sm" />
                                                        <span class="sr-only">Loading problem details…</span>
                                                    </div>
                                                {:else}
                                                    <ProblemReview
                                                        entry={reviewEntryFromSubmission(sub, resolvedProblem)}
                                                        showHeader={false}
                                                        autoRevealSolution={false}
                                                        class="border-0 bg-transparent p-0"
                                                    />
                                                {/if}
                                            {:else}
                                                <p class="type-secondary text-muted-foreground">
                                                    Problem details could not be loaded.
                                                </p>
                                            {/if}
                                        </div>
                                    {/if}
                                </div>
                            {/each}
                        </div>
                    </section>
                {/each}
            </div>
        {/if}

        {#if hasMoreHistory}
            <div class="mt-6 flex flex-col items-center gap-2">
                <p class="type-caption text-muted-foreground">Showing most recent {submissions.length} attempts</p>
                <Button variant="outline" disabled={loadingMoreHistory} onclick={() => void loadMoreHistory()}>
                    {loadingMoreHistory ? "Loading…" : "Load more history"}
                </Button>
            </div>
        {/if}
    {/if}
</Page.Root>
