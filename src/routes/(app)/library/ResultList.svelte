<script lang="ts">
    import { onDestroy } from "svelte";
    import { Icon } from "#lib/components/icon/index.js";
    import { Button } from "#lib/components/button/index.js";
    import { page } from "$app/state";
    import { resolve } from "$app/paths";
    import { Problem } from "#lib/components/problem/index.js";
    import { ProblemSkeleton, ListRowSkeleton } from "#lib/components/skeleton/index.js";
    import { VirtualList } from "#lib/components/virtual-list/index.js";
    import {
        aopsCommunityUrl,
        type Level,
        type ProblemRow,
        type SeriesRow,
        type TestRow,
    } from "#lib/library.js";
    import type { Engagement, Mastery, PersonalProblemState } from "#lib/progress.js";
    import type { LibraryView, LibraryAction } from "#lib/library/view.js";
    import type { Filters } from "#lib/library/filters.js";
    import { practiceLaunchHref } from "#lib/practice-launch.js";
    import { problemContextLayer } from "#lib/ai/context/surfaces.js";
    import { anchorFor } from "#lib/ai/session/anchor.js";
    import { CoachContextRegister } from "#lib/components/coach/index.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";

    type ResultRow = SeriesRow | TestRow | ProblemRow;
    class ProblemDraft {
        answer = $state("");
        selectedChoice = $state<number | null>(null);
        eliminated = $state<number[]>([]);
        mastery: Mastery | null;
        engagement: Engagement | null;

        constructor(problem: ProblemRow) {
            this.mastery = $state(problem.progress?.mastery ?? null);
            this.engagement = $state(problem.progress?.engagement ?? null);
        }
    }

    let {
        view,
        onaction,
        results,
        resultsLevel,
        loading,
        error,
        isInstantFeedback = false,
        contained = false,
        onEndReached,
        resetKey,
        onRetry

        /**
         * Stay on this surface: no practice launch, AoPS menus, or Coach Ask.
         * The tour's Library mock uses this so the real rows cannot leave the tour.
         */
    }: { 
        view: LibraryView;
        onaction: (action: LibraryAction) => void;
        results: ResultRow[];
        resultsLevel: Level | null;
        loading: boolean;
        error: string | null;
        isInstantFeedback?: boolean;
        contained?: boolean;
        onEndReached?: () => void;
        resetKey?: unknown;
        onRetry?: () => void;
    } = $props();

    const level = $derived(view.tab);
    const filters: Filters = $derived(view.filters);
    /**
     * Problem rows name their test only when the page isn't already naming it.
     * Drilling into a test puts its name in the scope chip above the list, but
     * each row keeps its problem number so it remains identifiable while the
     * chip has scrolled out of view. An unscoped list (a filtered search across
     * tests) genuinely needs both the test and number on each row.
     */
    const problemHeader = $derived(filters.testId ? "number" : "full");
    const displayedResults = $derived(
        resultsLevel === level ? results : [],
    );
    // This is a persistence cache, not render state. It is populated lazily from
    // the result snippet, so it must remain non-reactive: mutating a SvelteMap
    // during template evaluation triggers `state_unsafe_mutation`.
    const problemDrafts = new Map<number, ProblemDraft>();
    let askedProblem = $state<ProblemRow | null>(null);

    /**
     * The library's sitting has no practice session —
     * the null slot the anchor index reserves for exactly this. Nothing here ever
     * concludes: a library chat is not an attempt, so it stays live and offerable until
     * it goes stale, which is what lets a return visit be offered it back.
     */
    const LIBRARY_WORK = { submitted: false, skipped: false } as const;

    function askAboutProblem(problem: ProblemRow, invoker: HTMLElement) {
        askedProblem = problem;
        // Anchored, not merely scoped. This is what makes the chat about a problem
        // findable again: pressing Ask on a problem you have discussed before offers
        // that thread back, and pressing it on a different one leaves this thread for
        // its own and starts that problem's. Both fall out of the anchor switch.
        void coach.openWorkThread(anchorFor(problem, null), LIBRARY_WORK);
        if (utilityPanel.activeView === "coach") {
            void coach.initialize();
            return;
        }
        if (utilityPanel.activeView) utilityPanel.close(false);
        coach.openQuickAsk(invoker);
    }

    let coachShowing = $derived(
        coach.quickAskVisible || utilityPanel.activeView === "coach",
    );

    /**
     * Closing the Coach ends the library's sitting.
     *
     * Unlike the trainer's, this anchor is raised by a *gesture* rather than by what is
     * on screen: the library has no "current problem", only the one whose Ask button was
     * pressed, so "still on it" can only mean "the Coach summoned for it is still up".
     * Releasing is a real side effect on a one-way transition, which is what an effect is
     * for — but nothing local is cleared here, because the store's own anchor is what
     * says which problem this page is talking about.
     */
    $effect(() => {
        if (contained) return;
        if (coachShowing) return;
        void coach.releaseWorkAnchor(LIBRARY_WORK);
    });

    // Leaving the library is the same departure as closing the Coach. Guarded on the
    // session-less anchor because that slot is this page's alone — the trainer's anchors
    // always carry a session, and releasing one of those from here would retire it.
    onDestroy(() => {
        if (contained) return;
        if (coach.workAnchor?.practiceSessionId === null) {
            void coach.releaseWorkAnchor(LIBRARY_WORK);
        }
    });

    /**
     * The row whose chat is open, read back through the anchor the store actually holds
     * rather than through the click that set it. `askedProblem` only carries the row so
     * its label can be rendered; the anchor decides whether it counts. That is what makes
     * a stale selection impossible to resurrect — releasing on close drops the anchor, so
     * reopening the Coach by any other route (the chord) finds nothing scoped, where a
     * remembered click would have handed the old problem straight back.
     */
    let scopedProblem = $derived(
        askedProblem &&
            coach.workAnchor?.practiceSessionId === null &&
            coach.workAnchor.problemId === (askedProblem.canonical_id ?? askedProblem.id)
            ? askedProblem
            : null,
    );

    function problemDraft(problem: ProblemRow): ProblemDraft {
        const existing = problemDrafts.get(problem.id);
        if (existing) return existing;
        const draft = new ProblemDraft(problem);
        problemDrafts.set(problem.id, draft);
        return draft;
    }

    function updateOrganization(
        draft: ProblemDraft,
        state: PersonalProblemState,
    ) {
        draft.mastery = state.mastery;
        draft.engagement = state.engagement;
    }

    function estimateRowSize() {
        if (level === "series") return 72;
        if (level === "tests") return 104;
        return 360;
    }

    function overscanForLevel() {
        return level === "problems" ? 2 : 4;
    }
</script>

{#snippet badge(text: string)}
    <span
        class="inline-flex items-center rounded-full border border-border/80 bg-surface-container-low px-2 py-0.5 type-caption text-muted-foreground"
    >
        {text}
    </span>
{/snippet}

{#snippet resultRow(row: ResultRow)}
    {#if level === "series"}
        {const series = $derived(row as SeriesRow)}
        {const seriesHref = $derived(aopsCommunityUrl(series.aops_id))}
        <div
            class="group/row flex items-center gap-3 border-b border-border/80 px-2 py-3.5 transition-colors hover:bg-surface-container-low/60 sm:px-3"
        >
            <button
                type="button"
                class="flex min-w-0 flex-1 flex-col items-start gap-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded-sm"
                onclick={() => onaction({ type: "series", seriesId: series.id })}
            >
                <span class="flex max-w-full items-center gap-2">
                    <span class="truncate type-body font-semibold text-foreground transition-colors group-hover/row:text-primary-soft-foreground">
                        {series.name}
                    </span>
                    {#if series.is_official}
                        {@render badge("Official")}
                    {/if}
                </span>
            </button>

            <div class="flex shrink-0 items-center gap-1">
                {#if !contained && seriesHref}
                    <Button
                        href={seriesHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        variant="ghost"
                        size="icon-sm"
                        class="size-8 text-muted-foreground/70 hover:text-foreground"
                        aria-label={`Open ${series.name} on Art of Problem Solving`}
                        title="Open on Art of Problem Solving"
                    >
                        <Icon name="open_in_new" fontsize={16} />
                    </Button>
                {/if}
                <button
                    type="button"
                    aria-label={`Browse ${series.name}`}
                    onclick={() => onaction({ type: "series", seriesId: series.id })}
                    class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground/70 transition-colors group-hover/row:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                    <Icon name="chevron_right" fontsize={18} />
                </button>
            </div>
        </div>
    {:else if level === "tests"}
        {const test = $derived(row as TestRow)}
        {const testHref = $derived(aopsCommunityUrl(test.aops_category_id))}
        {const metaParts = $derived([
            test.series?.name,
            test.year ? String(test.year) : null,
            test.type,
            test.is_computational ? "Computational" : null,
        ].filter((part): part is string => Boolean(part)))}
        <div
            class="group/row flex flex-col gap-2.5 border-b border-border/80 px-2 py-3.5 transition-colors hover:bg-surface-container-low/60 sm:flex-row sm:items-center sm:gap-3 sm:px-3"
        >
            <button
                type="button"
                class="flex min-w-0 flex-1 flex-col items-start gap-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40 rounded-sm"
                onclick={() =>
                    onaction({ type: "test", testId: test.id, seriesId: test.series_id ?? undefined })}
            >
                <span class="block max-w-full truncate type-body font-semibold text-foreground transition-colors group-hover/row:text-primary-soft-foreground">
                    {test.name}
                </span>
                {#if metaParts.length > 0 || test.missing_answers_count > 0}
                    <span class="flex flex-wrap items-center gap-x-2 gap-y-1 type-caption text-muted-foreground">
                        {#each metaParts as part, idx (idx)}
                            {#if idx > 0}
                                <span class="text-border" aria-hidden="true">·</span>
                            {/if}
                            <span>{part}</span>
                        {/each}
                        {#if test.missing_answers_count > 0}
                            {#if metaParts.length > 0}
                                <span class="text-border" aria-hidden="true">·</span>
                            {/if}
                            <span class="text-unsure">
                                {test.missing_answers_count} missing {test.missing_answers_count === 1 ? "answer" : "answers"}
                            </span>
                        {/if}
                    </span>
                {/if}
            </button>

            <div class="flex shrink-0 items-center justify-end gap-1.5">
                {#if !contained && testHref}
                    <Button
                        href={testHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        variant="ghost"
                        size="icon-sm"
                        class="size-8 text-muted-foreground/70 hover:text-foreground"
                        aria-label={`Open ${test.name} on Art of Problem Solving`}
                        title="Open on Art of Problem Solving"
                    >
                        <Icon name="open_in_new" fontsize={16} />
                    </Button>
                {/if}
                {#if !contained && test.series_id != null}
                    <Button
                        href={practiceLaunchHref({ kind: "mock-test", testId: test.id, seriesId: test.series_id }, resolve('tests'))}
                        variant="outline"
                        size="sm"
                        class="h-8 gap-1.5 px-2.5 text-xs"
                        aria-label={`Take ${test.name} as a mock test`}
                    >
                        <Icon name="play_arrow" fontsize={16} />
                        Mock test
                    </Button>
                {/if}
                <button
                    type="button"
                    aria-label={`View problems in ${test.name}`}
                    onclick={() =>
                        onaction({ type: "test", testId: test.id, seriesId: test.series_id ?? undefined })}
                    class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground/70 transition-colors group-hover/row:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                    <Icon name="chevron_right" fontsize={18} />
                </button>
            </div>
        </div>
    {:else}
        {const problem = $derived(row as ProblemRow)}
        {const draft = $derived(problemDraft(problem))}
        <Problem
            problem={problem}
            header={problemHeader}
            appearance="row"
            solution="collapsed"
            isInstantFeedback={isInstantFeedback}
            externalLinks={!contained}
            bind:answer={draft.answer}
            bind:selectedChoice={draft.selectedChoice}
            bind:eliminated={draft.eliminated}
            mastery={draft.mastery}
            engagement={draft.engagement}
            onOrganizationChange={(state) => updateOrganization(draft, state)}
            onAsk={!contained && coach.enabled
                ? (invoker) => askAboutProblem(problem, invoker)
                : undefined}
        >
            {#snippet actions()}
                {#if !contained && page.data.user && offlineMode.effective !== "local" && problem.statement}
                    <span class="mx-1 h-4 w-px bg-border/70" aria-hidden="true"></span>
                    <Button
                        variant="outline"
                        size="sm"
                        class="h-8 gap-1 px-2.5 text-xs"
                        href={resolve(`practice?problem=${problem.id}`)}
                    >
                        <Icon name="play_arrow" fontsize={16} />
                        Solve
                    </Button>
                {/if}
            {/snippet}
        </Problem>
    {/if}
{/snippet}

{#if !contained && scopedProblem}
    <CoachContextRegister
        {...problemContextLayer({
            ownerId: "library:problem",
            source: "selection",
            problem: scopedProblem,
            policy: "coaching",
        })}
    />
{/if}

{#if error}
    <div class="flex flex-col items-start gap-3 py-8">
        <p class="type-secondary text-destructive">{error}</p>
        {#if onRetry}<Button size="sm" variant="outline" onclick={onRetry}>Retry</Button>{/if}
    </div>
{:else if loading && displayedResults.length === 0}
    <div class="flex flex-col" role="status" aria-label={`Loading ${level}`}>
        {#if level === "problems"}
            {#each Array(4) as _, i (i)}
                <ProblemSkeleton appearance="row" />
            {/each}
        {:else}
            {#each Array(5) as _, i (i)}
                <ListRowSkeleton />
            {/each}
        {/if}
        <span class="sr-only">Loading results…</span>
    </div>
{:else if !loading && displayedResults.length === 0}
    <p class="py-12 text-center type-secondary text-muted-foreground">
        {offlineMode.lastLocalRead || offlineMode.effective === "local"
            ? "None of your downloaded problems match this search and filter combination."
            : "No results match this search and filter combination."}
    </p>
{/if}

{#if displayedResults.length > 0}
    <VirtualList
        items={displayedResults}
        getKey={(row) => `${level}:${row.id}`}
        estimateSize={estimateRowSize}
        overscan={overscanForLevel()}
        gap={0}
        onEndReached={onEndReached}
        resetKey={resetKey}
        ariaLabel={`${level} results`}
        item={resultRow}
    />
{/if}
