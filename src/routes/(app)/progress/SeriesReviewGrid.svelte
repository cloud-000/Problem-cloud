<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { ProblemOrganization } from "#lib/components/problem-organization/index.js";
    import { Select } from "#lib/components/select/index.js";
    import {
        ENGAGEMENT_LABELS,
        MASTERY_LABELS,
        reviewScheduleFor,
        type Engagement,
        type Mastery,
        type PersonalProblemState,
    } from "#lib/progress.js";
    import {
        applyPersonalProblemState,
        reviewIsDue,
        reviewRowLabel,
        statusForReview,
        summarizeSeriesReview,
        type SeriesReviewProblem,
        type SeriesReviewStatus,
        type SeriesReviewTest,
    } from "#lib/series-review.js";
    import { cn } from "#lib/utils.js";
    import { SvelteMap } from "svelte/reactivity";
    import { createVirtualizer } from "@tanstack/svelte-virtual";
    import { get } from "svelte/store";
    import {
        getAppScrollViewport,
        observeScrollOffset,
    } from "#lib/components/virtual-list/context.js";
    import SeriesReviewDetailCard from "./SeriesReviewDetailCard.svelte";

    let {
        tests,
        openingProblemId = null,
        onOpenProblem,
        onProblemStateChange,
    }: {
        tests: SeriesReviewTest[];
        openingProblemId?: number | null;
        onOpenProblem: (problemId: number) => void;
        onProblemStateChange: (state: PersonalProblemState) => void;
    } = $props();

    type Selection = { test: SeriesReviewTest; problem: SeriesReviewProblem };
    const activityMeta: Record<SeriesReviewStatus, { label: string; icon: string }> = {
        unseen: { label: "Unseen", icon: "" },
        skipped_only: { label: "Skipped only", icon: "remove" },
        attempted: { label: "Attempted", icon: "close" },
        solved: { label: "Solved", icon: "check" },
    };
    const masteryMeta: Record<Mastery | "unassessed", { label: string; class: string }> = {
        unassessed: { label: "Unassessed", class: "border-border bg-surface-container-lowest text-muted-foreground" },
        needs_work: { label: "Needs work", class: "border-destructive/25 bg-destructive/15 text-destructive" },
        learning: { label: "Learning", class: "border-unsure/25 bg-unsure/15 text-unsure" },
        confident: { label: "Confident", class: "border-correct/25 bg-correct/15 text-correct" },
    };
    const activityOptions = [
        { value: "any", label: "Any activity" },
        ...Object.entries(activityMeta).map(([value, meta]) => ({ value, label: meta.label })),
    ];
    const masteryOptions = [
        { value: "any", label: "Any mastery" },
        ...Object.entries(masteryMeta).map(([value, meta]) => ({ value, label: meta.label })),
    ];
    const planOptions = [
        { value: "any", label: "Any plan" },
        { value: "none", label: "No plan" },
        { value: "working", label: "Working on" },
        { value: "revisit", label: "Revisit" },
        { value: "later", label: "Later" },
        { value: "ignored", label: "Ignored" },
    ];
    const dueOptions = [
        { value: "any", label: "Any schedule" },
        { value: "due", label: "Review due" },
        { value: "not_due", label: "Not due" },
    ];

    let selected = $state<Selection | null>(null);
    let cardPosition = $state({ x: 0, y: 0 });
    let activityFilter = $state("any");
    let masteryFilter = $state("any");
    let planFilter = $state("any");
    let dueFilter = $state("any");
    let hasStateFilters = $derived(
        activityFilter !== "any" ||
            masteryFilter !== "any" ||
            planFilter !== "any" ||
            dueFilter !== "any",
    );

    let visibleTests = $derived.by(() =>
        tests
            .map((test) => ({
                ...test,
                problems: test.problems.filter((problem) => {
                    const progress = problem.progress;
                    const activity = statusForReview(progress);
                    const mastery = progress?.mastery ?? "unassessed";
                    const plan = progress?.engagement ?? "none";
                    const due = reviewIsDue(progress);
                    return (
                        (activityFilter === "any" || activity === activityFilter) &&
                        (masteryFilter === "any" || mastery === masteryFilter) &&
                        (planFilter === "any" || plan === planFilter) &&
                        (dueFilter === "any" || (dueFilter === "due" ? due : !due))
                    );
                }),
            }))
            .filter((test) => test.problems.length > 0),
    );
    let summary = $derived(summarizeSeriesReview(visibleTests));
    let allSummary = $derived(summarizeSeriesReview(tests));
    let maxProblemNumber = $derived(
        Math.max(0, ...tests.flatMap((test) => test.problems.map((problem) => problem.n + 1))),
    );
    let columns = $derived(Array.from({ length: maxProblemNumber }, (_, index) => index));
    let yearGroups = $derived.by(() => {
        const groups = new SvelteMap<number | null, SeriesReviewTest[]>();
        for (const test of visibleTests) {
            const year = test.year ?? null;
            groups.set(year, [...(groups.get(year) ?? []), test]);
        }
        return [...groups.entries()];
    });
    let showTestColumn = $derived(yearGroups.some(([, rows]) => rows.length > 1));

    /**
     * Compute a consistent column width for all rows in this series based on the
     * longest label across all tests in the series (e.g. compact for "A"/"B" or "I"/"II",
     * moderate for "Fall A"/"Fall B", wider when labels like "Theory", "Sprint", or "Target" appear).
     */
    let maxTestLabelLength = $derived(
        Math.max(0, ...tests.map((test) => reviewRowLabel(test).length)),
    );
    let testColumnClass = $derived(
        maxTestLabelLength <= 3
            ? { th: "w-12 text-center", cell: "max-w-12 text-center", inner: "max-w-10 text-center" }
            : maxTestLabelLength <= 6
              ? { th: "w-16 text-center", cell: "max-w-16 text-center", inner: "max-w-12 text-center" }
              : { th: "w-28 text-left", cell: "max-w-28 text-left", inner: "max-w-24 text-left" },
    );

    let yearGroupRowStarts = $derived.by(() => {
        let next = 2;
        return yearGroups.map(([, rows]) => {
            const start = next;
            next += rows.length;
            return start;
        });
    });

    const scrollViewport = getAppScrollViewport();
    let tableHead = $state<HTMLTableSectionElement | null>(null);
    let tableScrollMargin = $state(0);

    const yearGroupVirtualizer = createVirtualizer<HTMLElement, HTMLElement>({
        count: 0,
        getScrollElement: scrollViewport.getElement,
        estimateSize: () => 36,
        overscan: 2,
        useAnimationFrameWithResizeObserver: true,
    });

    $effect(() => {
        const groups = yearGroups;
        const instance = get(yearGroupVirtualizer);
        instance.setOptions({
            count: groups.length,
            estimateSize: (index) => (groups[index]?.[1].length ?? 1) * 36,
            getItemKey: (index) => groups[index]?.[0] ?? "other",
            overscan: 2,
            scrollMargin: tableScrollMargin,
            useAnimationFrameWithResizeObserver: true,
        });
        instance.measure();
    });

    $effect(() => {
        const head = tableHead;
        const viewport = scrollViewport.getElement();
        if (!head || !viewport) return;
        return observeScrollOffset(
            head,
            viewport,
            (offset) => {
                tableScrollMargin = offset;
            },
            "bottom",
        );
    });

    $effect(() => {
        if (
            selected &&
            !visibleTests.some((test) =>
                test.problems.some((problem) => problem.id === selected?.problem.id),
            )
        ) {
            selected = null;
        }
    });

    let virtualYearGroups = $derived($yearGroupVirtualizer.getVirtualItems());
    let topSpacerHeight = $derived(
        Math.max(
            0,
            (virtualYearGroups[0]?.start ?? tableScrollMargin) - tableScrollMargin,
        ),
    );
    let bottomSpacerHeight = $derived.by(() => {
        const last = virtualYearGroups.at(-1);
        if (!last) return 0;
        const renderedEnd = last.end - tableScrollMargin;
        return Math.max(0, $yearGroupVirtualizer.getTotalSize() - renderedEnd);
    });
    let matrixColumnCount = $derived(
        columns.length + (showTestColumn ? 3 : 2),
    );

    function measureYearGroup(node: HTMLElement) {
        get(yearGroupVirtualizer).measureElement(node);
        return () => {
            get(yearGroupVirtualizer).measureElement(null);
        };
    }

    function masteryKey(problem: SeriesReviewProblem): Mastery | "unassessed" {
        return problem.progress?.mastery ?? "unassessed";
    }
    function planIcon(value: Engagement | null | undefined) {
        return value === "working"
            ? "construction"
            : value === "revisit"
              ? "replay"
              : value === "later"
                ? "schedule"
                : value === "ignored"
                  ? "visibility_off"
                  : "";
    }
    function detailDate(value: string | null | undefined) {
        if (!value) return "—";
        return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(value));
    }
    function cellLabel(test: SeriesReviewTest, problem: SeriesReviewProblem) {
        const progress = problem.progress;
        const activity = activityMeta[statusForReview(progress)].label;
        const mastery = masteryMeta[masteryKey(problem)].label;
        const plan = progress?.engagement ? ENGAGEMENT_LABELS[progress.engagement] : "No plan";
        const schedule = reviewScheduleFor(progress) === "due" ? "Review due" : reviewScheduleFor(progress);
        return `${test.name}, problem ${problem.n + 1}: ${activity}; ${mastery}; ${plan}; ${schedule}`;
    }
    function clearStateFilters() {
        activityFilter = "any";
        masteryFilter = "any";
        planFilter = "any";
        dueFilter = "any";
    }
    function updateSelectedProblemState(state: PersonalProblemState) {
        onProblemStateChange(state);
        if (selected?.problem.stateProblemId !== state.problem_id) return;
        selected = {
            ...selected,
            problem: applyPersonalProblemState(selected.problem, state),
        };
    }
</script>

<div class={cn("space-y-5 transition-all duration-200", selected && "pb-36 sm:pb-28")}>
    <section
        class="rounded-xl border border-border bg-surface-container-lowest p-4 shadow-xs"
        aria-labelledby="problem-filter-heading"
    >
        <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h3 id="problem-filter-heading" class="text-sm font-semibold text-foreground">
                Problem filters
            </h3>
            {#if hasStateFilters}
                <Button variant="ghost" size="sm" onclick={clearStateFilters}>
                    Clear filters
                </Button>
            {/if}
        </div>

        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label class="flex min-w-0 flex-col gap-1.5">
                <span class="type-caption text-muted-foreground">Activity</span>
                <Select options={activityOptions} bind:value={activityFilter} />
            </label>
            <label class="flex min-w-0 flex-col gap-1.5">
                <span class="type-caption text-muted-foreground">Mastery</span>
                <Select options={masteryOptions} bind:value={masteryFilter} />
            </label>
            <label class="flex min-w-0 flex-col gap-1.5">
                <span class="type-caption text-muted-foreground">Plan</span>
                <Select options={planOptions} bind:value={planFilter} />
            </label>
            <label class="flex min-w-0 flex-col gap-1.5">
                <span class="type-caption text-muted-foreground">Schedule</span>
                <Select options={dueOptions} bind:value={dueFilter} />
            </label>
        </div>

        <dl class="mt-4 grid grid-cols-3 divide-x divide-border border-t border-border/70 pt-3">
            <div class="px-3 text-center sm:px-4">
                <dt class="type-caption text-muted-foreground">Shown</dt>
                <dd class="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                    {summary.total}<span class="type-caption font-normal text-muted-foreground"> / {allSummary.total}</span>
                </dd>
            </div>
            <div class="px-3 text-center sm:px-4">
                <dt class="type-caption text-muted-foreground">Attempted</dt>
                <dd class="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{summary.attempted}</dd>
            </div>
            <div class="px-3 text-center sm:px-4">
                <dt class="type-caption text-muted-foreground">Review due</dt>
                <dd class="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{summary.due}</dd>
            </div>
        </dl>
    </section>

    <section
        class="w-full overflow-hidden rounded-xl border border-border bg-surface-container-lowest shadow-xs"
        aria-labelledby="matrix-heading"
    >
        <div class="border-b border-border/70 px-4 py-3.5 sm:px-5">
            <div class="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h3 id="matrix-heading" class="type-section-title text-foreground">Problem matrix</h3>
                    <p class="mt-0.5 type-caption text-muted-foreground">
                        {visibleTests.length} test{visibleTests.length === 1 ? "" : "s"} · {summary.total} problem{summary.total === 1 ? "" : "s"}. Select a cell for details and review controls.
                    </p>
                </div>
                <div class="flex flex-wrap gap-x-4 gap-y-2 type-caption text-muted-foreground" aria-label="Matrix legend">
                    {#each Object.entries(masteryMeta) as [key, meta] (key)}
                        <span class="inline-flex items-center gap-1.5"><span class={cn("size-4 rounded-sm border", meta.class)}></span>{meta.label}</span>
                    {/each}
                    <span class="inline-flex items-center gap-1.5"><span class="size-4 rounded-sm border border-border bg-surface-container-lowest ring-2 ring-primary/60 ring-offset-1 ring-offset-surface-container-lowest"></span>Due</span>
                </div>
            </div>
        </div>

        {#if visibleTests.length === 0}
            <div class="flex flex-col items-center gap-3 px-4 py-14 text-center">
                <Icon name="filter_alt_off" fontsize="1.5rem" class="text-muted-foreground" />
                <div>
                    <p class="type-body text-foreground">No problems match these filters</p>
                    <p class="mt-1 type-caption text-muted-foreground">Clear the problem filters to restore the full matrix.</p>
                </div>
                <Button variant="outline" size="sm" onclick={clearStateFilters}>Clear filters</Button>
            </div>
        {:else}
            <div class="overflow-x-auto px-3 py-4 sm:px-5">
            <table
                class="w-max min-w-full border-separate border-spacing-1"
                aria-label="Series problem review matrix"
                aria-rowcount={visibleTests.length + 1}
                aria-colcount={matrixColumnCount}
            >
                <thead bind:this={tableHead}><tr>
                    <th scope="col" class="sticky left-0 z-30 w-16 bg-surface-container-lowest px-2 py-1 text-left type-caption text-muted-foreground">Year</th>
                    {#if showTestColumn}<th scope="col" class={cn("sticky left-16 z-30 bg-surface-container-lowest px-2 py-1 type-caption text-muted-foreground", testColumnClass.th)}>Test</th>{/if}
                    {#each columns as column (column)}<th scope="col" class="size-8 min-w-8 text-center type-caption font-mono text-muted-foreground">{column + 1}</th>{/each}
                    <th scope="col" class="w-auto p-0 border-none"></th>
                </tr></thead>
                {#if topSpacerHeight > 0}
                    <tbody aria-hidden="true">
                        <tr>
                            <td
                                colspan={matrixColumnCount}
                                class="border-none p-0"
                                style:height={`${topSpacerHeight}px`}
                            ></td>
                        </tr>
                    </tbody>
                {/if}
                {#each virtualYearGroups as virtualGroup (virtualGroup.key)}
                    {const [year, yearTests] = $derived(yearGroups[virtualGroup.index])}
                    <tbody
                        data-index={virtualGroup.index}
                        {@attach measureYearGroup}
                    >
                        {#each yearTests as test, rowIndex (test.id)}
                            {const byNumber = $derived(new Map(test.problems.map((problem) => [problem.n, problem])))}
                            <tr aria-rowindex={yearGroupRowStarts[virtualGroup.index] + rowIndex}>
                                {#if rowIndex === 0}<th scope="rowgroup" rowspan={yearTests.length} class="sticky left-0 z-20 w-16 bg-surface-container-lowest px-2 text-left align-top type-caption text-foreground">{year ?? "Other"}</th>{/if}
                                {#if showTestColumn}<th scope="row" class={cn("sticky left-16 z-10 bg-surface-container-lowest px-2 type-caption text-foreground", testColumnClass.cell)} title={test.name}><span class={cn("block truncate", testColumnClass.inner)}>{reviewRowLabel(test)}</span></th>{/if}
                                {#each columns as column (column)}
                                    {const problem = $derived(byNumber.get(column))}
                                    <td class="size-8 min-w-8 p-0 text-center align-middle">
                                        {#if problem}
                                            {const progress = $derived(problem.progress)}
                                            {const activity = $derived(activityMeta[statusForReview(progress)])}
                                            {const mastery = $derived(masteryMeta[masteryKey(problem)])}
                                            <button
                                                type="button"
                                                class={cn("relative mx-auto flex size-8 items-center justify-center rounded-sm border transition-[border-color,box-shadow,background-color] duration-150 hover:border-foreground/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60", mastery.class, reviewIsDue(progress) && "ring-2 ring-primary/60 ring-offset-1 ring-offset-surface-container-lowest", selected?.problem.id === problem.id && "z-10 border-foreground/60 ring-2 ring-foreground/50 ring-offset-1 ring-offset-surface-container-lowest")}
                                                aria-label={cellLabel(test, problem)}
                                                aria-pressed={selected?.problem.id === problem.id}
                                                onclick={() => (selected = selected?.problem.id === problem.id ? null : { test, problem })}
                                            >
                                                {#if activity.icon}<Icon name={activity.icon} fontsize="0.9rem" />{:else}<span class="size-1 rounded-full bg-current opacity-25"></span>{/if}
                                                {#if progress?.engagement}<Icon name={planIcon(progress.engagement)} fontsize="0.6rem" class="absolute -right-0.5 -top-0.5 rounded-full bg-surface-container-lowest" />{/if}
                                            </button>
                                        {/if}
                                    </td>
                                {/each}
                                <td class="p-0 border-none"></td>
                            </tr>
                        {/each}
                    </tbody>
                {/each}
                {#if bottomSpacerHeight > 0}
                    <tbody aria-hidden="true">
                        <tr>
                            <td
                                colspan={matrixColumnCount}
                                class="border-none p-0"
                                style:height={`${bottomSpacerHeight}px`}
                            ></td>
                        </tr>
                    </tbody>
                {/if}
            </table>
            </div>
        {/if}
    </section>

    {#if selected}
        <SeriesReviewDetailCard
            {selected}
            {openingProblemId}
            onOpenProblem={onOpenProblem}
            onProblemStateChange={updateSelectedProblemState}
            onClose={() => (selected = null)}
            bind:position={cardPosition}
        />
    {/if}
</div>
