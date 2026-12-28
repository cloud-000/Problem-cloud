<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { Switch } from "#lib/components/toggle/index.js";
    import { PROBLEM_STATUS_LABELS, type ProblemDebrief, type ProblemStatus } from "#lib/debrief.js";
    import {
        applySeriesProblemDebrief,
        reviewIsDue,
        reviewRowLabel,
        seriesProblemStatus,
        statusForReview,
        summarizeSeriesReview,
        type SeriesReviewProblem,
        type SeriesReviewTest,
    } from "#lib/series-review.js";
    import { cn } from "#lib/utils.js";
    import { SvelteMap } from "svelte/reactivity";
    import { createVirtualizer } from "@tanstack/svelte-virtual";
    import { get } from "svelte/store";
    import { getAppScrollViewport, observeScrollOffset } from "#lib/components/virtual-list/context.js";
    import SeriesReviewDetailCard from "./SeriesReviewDetailCard.svelte";

    let {
        supabase,
        userId,
        tests,
        openingProblemId = null,
        onOpenProblem,
        onProblemDebriefChange,
    }: {
        supabase: SupabaseClient<Database>;
        userId?: string;
        tests: SeriesReviewTest[];
        openingProblemId?: number | null;
        onOpenProblem: (problemId: number) => void;
        onProblemDebriefChange: (saved: ProblemDebrief) => void;
    } = $props();

    type Selection = { test: SeriesReviewTest; problem: SeriesReviewProblem };

    const statusMeta: Record<ProblemStatus, { label: string; class: string }> = {
        unseen: {
            label: PROBLEM_STATUS_LABELS.unseen,
            class: "border-border/75 bg-surface-container-low/70 text-muted-foreground/60",
        },
        needs_work: {
            label: PROBLEM_STATUS_LABELS.needs_work,
            class: "border-destructive/50 bg-error-container text-on-error-container",
        },
        in_review: {
            label: PROBLEM_STATUS_LABELS.in_review,
            class: "border-unsure/55 bg-unsure-container text-on-unsure-container",
        },
        mastered: {
            label: PROBLEM_STATUS_LABELS.mastered,
            class: "border-correct/50 bg-correct-container text-on-correct-container",
        },
    };

    const statusOptions = [
        { value: "any", label: "Any status" },
        ...(Object.keys(statusMeta) as ProblemStatus[]).map((value) => ({
            value,
            label: statusMeta[value].label,
        })),
    ];

    let selected = $state<Selection | null>(null);
    let cardPosition = $state({ x: 0, y: 0 });
    let statusFilter = $state("any");
    let dueOnly = $state(false);
    let bookmarkedOnly = $state(false);
    let hasStateFilters = $derived(statusFilter !== "any" || dueOnly || bookmarkedOnly);

    let visibleTests = $derived.by(() =>
        tests
            .map((test) => ({
                ...test,
                problems: test.problems.filter((problem) => {
                    const status = seriesProblemStatus(problem);
                    if (statusFilter !== "any" && status !== statusFilter) return false;
                    if (dueOnly && !reviewIsDue(problem.debrief)) return false;
                    if (bookmarkedOnly && !problem.debrief?.bookmarked) return false;
                    return true;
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

    let maxTestLabelLength = $derived(Math.max(0, ...tests.map((test) => reviewRowLabel(test).length)));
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
    // Every row is fixed-height (`size-8` = 2rem cell + `border-spacing-1` = 0.25rem gap).
    // Reading root font-size keeps estimates exact across browser font settings without
    // per-tbody ResizeObserver measurements (which differ by `border-spacing` between
    // Blink and WebKit and cause scroll-anchor drift / top-spacer gaps on fast scroll up).
    let rowGap = $state(4);
    let rowPitch = $state(36);
    let avgYearGroupHeight = $derived(
        yearGroups.length > 0 ? Math.max(rowPitch, (visibleTests.length / yearGroups.length) * rowPitch) : rowPitch,
    );
    let virtualOverscan = $derived(Math.max(4, Math.min(20, Math.ceil(900 / avgYearGroupHeight))));

    const yearGroupVirtualizer = createVirtualizer<HTMLElement, HTMLElement>({
        count: 0,
        getScrollElement: scrollViewport.getElement,
        estimateSize: () => 36,
        overscan: 6,
    });

    let lastMeasuredGroups: typeof yearGroups | null = null;
    let lastMeasuredPitch = 0;

    $effect(() => {
        const groups = yearGroups;
        const pitch = rowPitch;
        const overscan = virtualOverscan;
        const instance = get(yearGroupVirtualizer);
        instance.setOptions({
            count: groups.length,
            estimateSize: (index) => (groups[index]?.[1].length ?? 1) * pitch,
            getItemKey: (index) => groups[index]?.[0] ?? "other",
            overscan,
            scrollMargin: tableScrollMargin,
        });
        if (groups !== lastMeasuredGroups || pitch !== lastMeasuredPitch) {
            lastMeasuredGroups = groups;
            lastMeasuredPitch = pitch;
            instance.measure();
        }
    });

    $effect(() => {
        const head = tableHead;
        const viewport = scrollViewport.getElement();
        if (!head || !viewport) return;
        const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
        if (Number.isFinite(rootFontSize) && rootFontSize > 0) {
            rowGap = rootFontSize * 0.25;
            rowPitch = rootFontSize * 2.25;
        }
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
            !visibleTests.some((test) => test.problems.some((problem) => problem.id === selected?.problem.id))
        ) {
            selected = null;
        }
    });

    let virtualYearGroups = $derived(
        $yearGroupVirtualizer.getVirtualItems().filter((entry) => {
            const group = yearGroups[entry.index];
            return group !== undefined && entry.key === (group[0] ?? "other");
        }),
    );
    let topSpacerHeight = $derived.by(() => {
        const first = virtualYearGroups[0];
        if (!first || first.index === 0) return 0;
        return Math.max(0, first.start - tableScrollMargin - rowGap);
    });
    let bottomSpacerHeight = $derived.by(() => {
        const last = virtualYearGroups.at(-1);
        if (!last || last.index >= yearGroups.length - 1) return 0;
        const renderedEnd = last.end - tableScrollMargin;
        return Math.max(0, $yearGroupVirtualizer.getTotalSize() - renderedEnd - rowGap);
    });
    let matrixColumnCount = $derived(columns.length + (showTestColumn ? 3 : 2));

    function cellIcon(problem: SeriesReviewProblem, status: ProblemStatus): string {
        if (status === "mastered" || status === "in_review") return "check";
        if (status === "needs_work") {
            return statusForReview(problem.progress) === "skipped_only" ? "remove" : "close";
        }
        return "";
    }

    function cellLabel(test: SeriesReviewTest, problem: SeriesReviewProblem) {
        const status = seriesProblemStatus(problem);
        const parts = [`${test.name}, problem ${problem.n + 1}: ${statusMeta[status].label}`];
        if (reviewIsDue(problem.debrief)) parts.push("Re-solve due");
        if (problem.debrief?.bookmarked) parts.push("Bookmarked");
        return parts.join("; ");
    }

    function clearStateFilters() {
        statusFilter = "any";
        dueOnly = false;
        bookmarkedOnly = false;
    }

    function updateSelectedProblemDebrief(saved: ProblemDebrief) {
        onProblemDebriefChange(saved);
        if (selected?.problem.stateProblemId !== saved.problem_id) return;
        selected = {
            ...selected,
            problem: applySeriesProblemDebrief(selected.problem, saved),
        };
    }
</script>

<div class={cn("space-y-5 transition-all duration-200", selected && "pb-52 sm:pb-36")}>
    <section
        class="rounded-xl border border-border bg-surface-container-lowest p-4 shadow-xs"
        aria-labelledby="problem-filter-heading"
    >
        <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h3 id="problem-filter-heading" class="text-sm font-semibold text-foreground">Filter grid</h3>
            {#if hasStateFilters}
                <Button variant="ghost" size="sm" onclick={clearStateFilters}>Clear filters</Button>
            {/if}
        </div>

        <div class="flex flex-wrap items-end gap-4">
            <label class="flex min-w-44 flex-1 flex-col gap-1.5 sm:max-w-60">
                <span class="type-caption text-muted-foreground">Status</span>
                <Select options={statusOptions} bind:value={statusFilter} />
            </label>
            <label class="flex min-h-9 cursor-pointer items-center gap-2">
                <Switch bind:checked={dueOnly} size="sm" aria-label="Due for re-solve only" />
                <span class="type-caption text-foreground">Due now</span>
            </label>
            <label class="flex min-h-9 cursor-pointer items-center gap-2">
                <Switch bind:checked={bookmarkedOnly} size="sm" aria-label="Bookmarked only" />
                <span class="type-caption text-foreground">Bookmarked</span>
            </label>
        </div>

        <dl class="mt-4 grid grid-cols-3 divide-x divide-border border-t border-border/70 pt-3">
            <div class="px-3 text-center sm:px-4">
                <dt class="type-caption text-muted-foreground">Shown</dt>
                <dd class="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                    {summary.total}<span class="type-caption font-normal text-muted-foreground">
                        / {allSummary.total}</span
                    >
                </dd>
            </div>
            <div class="px-3 text-center sm:px-4">
                <dt class="type-caption text-muted-foreground">Mastered</dt>
                <dd class="mt-0.5 text-lg font-semibold tabular-nums text-foreground">{summary.status.mastered}</dd>
            </div>
            <div class="px-3 text-center sm:px-4">
                <dt class="type-caption text-muted-foreground">Re-solve due</dt>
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
                    <h3 id="matrix-heading" class="type-section-title text-foreground">Coverage grid</h3>
                    <p class="mt-0.5 type-caption text-muted-foreground">
                        {visibleTests.length} test{visibleTests.length === 1 ? "" : "s"} · {summary.total} problem{summary.total ===
                        1
                            ? ""
                            : "s"}. Select a cell to inspect or re-solve.
                    </p>
                </div>
                <div
                    class="flex flex-wrap gap-x-4 gap-y-2 type-caption text-muted-foreground"
                    aria-label="Coverage grid legend"
                >
                    {#each Object.entries(statusMeta) as [key, meta] (key)}
                        <span class="inline-flex items-center gap-1.5"
                            ><span class={cn("size-4 rounded-sm border", meta.class)}></span>{meta.label}</span
                        >
                    {/each}
                    <span class="inline-flex items-center gap-1.5"
                        ><span
                            class="size-4 rounded-sm border border-border/75 bg-surface-container-low/70 ring-2 ring-primary-soft-foreground ring-offset-1 ring-offset-surface-container-lowest"
                        ></span>Due</span
                    >
                </div>
            </div>
        </div>

        {#if visibleTests.length === 0}
            <div class="flex flex-col items-center gap-3 px-4 py-14 text-center">
                <Icon name="filter_alt_off" fontsize="1.5rem" class="text-muted-foreground" />
                <div>
                    <p class="type-body text-foreground">No problems match these filters</p>
                    <p class="mt-1 type-caption text-muted-foreground">Clear the filters to restore the full grid.</p>
                </div>
                <Button variant="outline" size="sm" onclick={clearStateFilters}>Clear filters</Button>
            </div>
        {:else}
            <div class="overflow-x-auto overflow-y-hidden px-3 py-4 sm:px-5">
                <table
                    class="w-max min-w-full border-separate border-spacing-1 [overflow-anchor:none]"
                    aria-label="Series coverage grid"
                    aria-rowcount={visibleTests.length + 1}
                    aria-colcount={matrixColumnCount}
                >
                    <thead bind:this={tableHead}
                        ><tr>
                            <th
                                scope="col"
                                class="sticky left-0 z-30 w-16 bg-surface-container-lowest px-2 py-1 text-left type-caption text-muted-foreground"
                                >Year</th
                            >
                            {#if showTestColumn}<th
                                    scope="col"
                                    class={cn(
                                        "sticky left-16 z-30 bg-surface-container-lowest px-2 py-1 type-caption text-muted-foreground",
                                        testColumnClass.th,
                                    )}>Test</th
                                >{/if}
                            {#each columns as column (column)}<th
                                    scope="col"
                                    class="size-8 min-w-8 text-center type-caption font-mono text-muted-foreground"
                                    >{column + 1}</th
                                >{/each}
                            <th scope="col" class="w-auto p-0 border-none"></th>
                        </tr></thead
                    >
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
                        {const group = $derived(yearGroups[virtualGroup.index])}
                        {#if group !== undefined}
                            {const [year, yearTests] = $derived(group)}
                            <tbody data-index={virtualGroup.index}>
                                {#each yearTests as test, rowIndex (test.id)}
                                    {const byNumber = $derived(
                                        new Map(test.problems.map((problem) => [problem.n, problem])),
                                    )}
                                    <tr aria-rowindex={yearGroupRowStarts[virtualGroup.index] + rowIndex}>
                                        {#if rowIndex === 0}<th
                                                scope="rowgroup"
                                                rowspan={yearTests.length}
                                                class="sticky left-0 z-20 w-16 bg-surface-container-lowest px-2 text-left align-top type-caption text-foreground"
                                                >{year ?? "Other"}</th
                                            >{/if}
                                        {#if showTestColumn}<th
                                                scope="row"
                                                class={cn(
                                                    "sticky left-16 z-10 bg-surface-container-lowest px-2 type-caption text-foreground",
                                                    testColumnClass.cell,
                                                )}
                                                title={test.name}
                                                ><span class={cn("block truncate", testColumnClass.inner)}
                                                    >{reviewRowLabel(test)}</span
                                                ></th
                                            >{/if}
                                        {#each columns as column (column)}
                                            {const problem = $derived(byNumber.get(column))}
                                            <td class="size-8 min-w-8 p-0 text-center align-middle">
                                                {#if problem}
                                                    {const status = $derived(seriesProblemStatus(problem))}
                                                    {const meta = $derived(statusMeta[status])}
                                                    {const icon = $derived(cellIcon(problem, status))}
                                                    <button
                                                        type="button"
                                                        class={cn(
                                                            "relative mx-auto flex size-8 items-center justify-center rounded-sm border transition-[border-color,box-shadow,background-color] duration-150 hover:border-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                                                            meta.class,
                                                            reviewIsDue(problem.debrief) &&
                                                                "ring-2 ring-primary-soft-foreground ring-offset-1 ring-offset-surface-container-lowest",
                                                            selected?.problem.id === problem.id &&
                                                                "z-10 border-foreground/70 ring-2 ring-foreground/60 ring-offset-1 ring-offset-surface-container-lowest",
                                                        )}
                                                        aria-label={cellLabel(test, problem)}
                                                        aria-pressed={selected?.problem.id === problem.id}
                                                        onclick={() =>
                                                            (selected =
                                                                selected?.problem.id === problem.id
                                                                    ? null
                                                                    : { test, problem })}
                                                    >
                                                        {#if icon}<Icon name={icon} fontsize="0.95rem" />{:else}<span
                                                                class="size-1 rounded-full bg-current opacity-45"
                                                            ></span>{/if}
                                                        {#if problem.debrief?.bookmarked}<Icon
                                                                name="bookmark"
                                                                fill
                                                                fontsize="0.6rem"
                                                                class="absolute -right-0.5 -top-0.5 rounded-full bg-surface-container-lowest text-primary-soft-foreground"
                                                            />{/if}
                                                    </button>
                                                {/if}
                                            </td>
                                        {/each}
                                        <td class="p-0 border-none"></td>
                                    </tr>
                                {/each}
                            </tbody>
                        {/if}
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
            {supabase}
            {userId}
            {selected}
            {openingProblemId}
            {onOpenProblem}
            onProblemDebriefChange={updateSelectedProblemDebrief}
            onClose={() => (selected = null)}
            bind:position={cardPosition}
        />
    {/if}
</div>
