<script lang="ts">
    import { onDestroy } from "svelte";
    import { SvelteMap, SvelteSet } from "svelte/reactivity";
    import { Icon } from "#lib/components/icon/index.js";
    import { Button } from "#lib/components/button/index.js";
    import { DropdownMenu, type DropdownOption } from "#lib/components/dropdown-menu/index.js";
    import { Tooltip } from "#lib/components/tooltip/index.js";
    import { page } from "$app/state";
    import { resolve } from "$app/paths";
    import { Problem } from "#lib/components/problem/index.js";
    import { ProblemSkeleton, ListRowSkeleton } from "#lib/components/skeleton/index.js";
    import { TagPill } from "#lib/components/tags/index.js";
    import { VirtualList } from "#lib/components/virtual-list/index.js";
    import {
        aopsCommunityUrl,
        ratingIsProvisional,
        resolveTestSourceLinks,
        sourceLinkIcon,
        topicLabel,
        type Level,
        type ProblemRow,
        type SeriesRow,
        type TestRow,
    } from "#lib/library.js";
    import { formatTestSubtitleParts } from "#lib/library/search.js";
    import { statementPreviewText } from "#lib/library/statement-preview.js";
    import {
        interleaveTestContextBlocks,
        isLibraryContextBlockRow,
        type LibraryContextBlockRow,
    } from "#lib/library/test-context-layout.js";
    import type { LibraryView, LibraryAction } from "#lib/library/view.js";
    import type { Filters } from "#lib/library/filters.js";
    import type { TestContextBlock } from "#lib/test-bundles.js";
    import LibraryContextCard from "./LibraryContextCard.svelte";
    import {
        difficultyAnchorFromElo,
        formatDifficultyBadgeFromElo,
        formatDifficultyFromElo,
    } from "#lib/difficulty-scale.js";
    import { couplingBadgeLabel, hasComparableAnswer, testCouplingBadgeLabel } from "#lib/problem-response.js";
    import { statusFor } from "#lib/progress.js";
    import { practiceLaunchHref } from "#lib/practice-launch.js";
    import { canonicalTag, normalizeProblemTags, tagLabel } from "#lib/tags.js";
    import { problemContextLayer } from "#lib/ai/context/surfaces.js";
    import { anchorFor } from "#lib/ai/session/anchor.js";
    import { CoachContextRegister } from "#lib/components/coach/index.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";
    import { cn } from "#lib/utils.js";

    type ResultRow = SeriesRow | TestRow | ProblemRow;
    type DisplayRow = ResultRow | LibraryContextBlockRow;
    export type LibraryDensity = "full" | "compact";

    class ProblemDraft {
        answer = $state("");
        selectedChoice = $state<number | null>(null);
        eliminated = $state<number[]>([]);
        checked = $state(false);
    }

    let {
        view,
        onaction,
        results,
        resultsLevel,
        loading,
        error,
        density = "full",
        showProblemTags = true,
        onToggleTag,
        testContextBlocks = [],
        inlineTestContext = false,
        isInstantFeedback = false,
        contained = false,
        onEndReached,
        resetKey,
        onRetry,
    }: {
        view: LibraryView;
        onaction: (action: LibraryAction) => void;
        results: ResultRow[];
        resultsLevel: Level | null;
        loading: boolean;
        error: string | null;
        density?: LibraryDensity;
        showProblemTags?: boolean;
        onToggleTag?: (tag: string) => void;
        testContextBlocks?: readonly TestContextBlock[];
        inlineTestContext?: boolean;
        isInstantFeedback?: boolean;
        contained?: boolean;
        onEndReached?: () => void;
        resetKey?: unknown;
        onRetry?: () => void;
    } = $props();

    const level = $derived(view.tab);
    const filters: Filters = $derived(view.filters);
    const problemHeader = $derived(filters.testId ? "number" : "full");
    const displayedResults = $derived(resultsLevel === level ? results : []);
    const displayItems = $derived<DisplayRow[]>(
        level === "problems" && inlineTestContext && testContextBlocks.length > 0
            ? interleaveTestContextBlocks(displayedResults as ProblemRow[], testContextBlocks)
            : displayedResults,
    );
    const activeTagSet = $derived(new Set((filters.tags ?? []).map((item) => canonicalTag(item))));

    // Expanded problem IDs when browsing in compact scannable mode.
    const expandedIds = new SvelteSet<number>();

    // Per-block user expand/collapse overrides for inline test context cards.
    // Defaults to expanded in full density and collapsed in compact density.
    const contextOverrides = new SvelteMap<string, boolean>();

    $effect(() => {
        void filters.testId;
        void density;
        contextOverrides.clear();
    });

    function isContextExpanded(key: string): boolean {
        return contextOverrides.get(key) ?? density === "full";
    }

    function toggleContextExpanded(key: string) {
        contextOverrides.set(key, !isContextExpanded(key));
    }

    // Non-reactive cache of per-problem inline drafts (prevents state_unsafe_mutation during template render).
    const problemDrafts = new Map<number, ProblemDraft>();
    let askedProblem = $state<ProblemRow | null>(null);

    const LIBRARY_WORK = { submitted: false, skipped: false } as const;

    function toggleExpanded(problemId: number) {
        if (expandedIds.has(problemId)) expandedIds.delete(problemId);
        else expandedIds.add(problemId);
    }

    function askAboutProblem(problem: ProblemRow, invoker: HTMLElement) {
        askedProblem = problem;
        void coach.openWorkThread(anchorFor(problem, null), LIBRARY_WORK);
        if (utilityPanel.activeView === "coach") {
            void coach.initialize();
            return;
        }
        coach.openPanel(invoker);
    }

    let coachShowing = $derived(utilityPanel.activeView === "coach");

    $effect(() => {
        if (contained) return;
        if (coachShowing) return;
        void coach.releaseWorkAnchor(LIBRARY_WORK);
    });

    onDestroy(() => {
        if (contained) return;
        if (coach.workAnchor?.practiceSessionId === null) {
            void coach.releaseWorkAnchor(LIBRARY_WORK);
        }
    });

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
        const draft = new ProblemDraft();
        problemDrafts.set(problem.id, draft);
        return draft;
    }

    function estimateRowSize(row: DisplayRow) {
        if (isLibraryContextBlockRow(row)) {
            return isContextExpanded(row.block.key) ? 260 : 48;
        }
        if (level === "series") return 64;
        if (level === "tests") return 84;
        if (density === "compact") {
            const problem = row as ProblemRow;
            return expandedIds.has(problem.id) ? 420 : 88;
        }
        return 360;
    }

    function overscanForLevel() {
        if (level === "problems" && density === "full") return 2;
        return 5;
    }

    const virtualGap = $derived(level === "problems" ? (density === "full" ? 14 : 8) : 8);
</script>

{#snippet badge(text: string)}
    <span
        class="inline-flex items-center rounded-md border border-border/80 bg-surface-container-low px-2 py-0.5 type-caption text-muted-foreground"
    >
        {text}
    </span>
{/snippet}

{#snippet fullProblemCard(problem: ProblemRow, onCollapse?: () => void)}
    {const draft = $derived(problemDraft(problem))}
    {const canCheck = $derived(!contained && hasComparableAnswer(problem))}
    {const hasResponse = $derived(draft.selectedChoice != null || draft.answer.trim().length > 0)}
    <Problem
        {problem}
        header={problemHeader}
        appearance="card"
        solution="collapsed"
        showTags={showProblemTags}
        activeTags={filters.tags ?? []}
        onTagClick={contained ? undefined : onToggleTag}
        showResponseHint={false}
        showAnswerState={canCheck && draft.checked}
        isInstantFeedback={contained ? isInstantFeedback : false}
        externalLinks={!contained}
        bind:answer={draft.answer}
        bind:selectedChoice={draft.selectedChoice}
        bind:eliminated={draft.eliminated}
        onEnter={canCheck
            ? () => {
                  if (draft.answer.trim()) draft.checked = true;
              }
            : undefined}
        onAsk={!contained && coach.enabled ? (invoker) => askAboutProblem(problem, invoker) : undefined}
    >
        {#snippet actions()}
            {#if !contained && page.data.user && offlineMode.effective !== "local" && problem.statement}
                <Button
                    variant="secondary"
                    size="sm"
                    class="h-8 gap-1 px-2.5 text-xs font-medium"
                    href={resolve(`practice?problem=${problem.id}`)}
                >
                    <span>Solve</span>
                    <Icon name="arrow_forward" fontsize={13} />
                </Button>
            {/if}
            {#if onCollapse}
                <button
                    type="button"
                    onclick={onCollapse}
                    aria-label="Collapse problem"
                    title="Collapse problem"
                    class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-container hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                    <Icon name="expand_less" fontsize={18} />
                </button>
            {/if}
        {/snippet}

        {#snippet footerActions()}
            {#if canCheck && (draft.checked || hasResponse)}
                {#if draft.checked}
                    <Button
                        variant="ghost"
                        size="sm"
                        class="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                        onclick={() => {
                            draft.checked = false;
                            draft.selectedChoice = null;
                            draft.answer = "";
                        }}
                    >
                        <Icon name="refresh" fontsize={14} />
                        Reset
                    </Button>
                {:else}
                    <Button
                        variant="primary"
                        size="sm"
                        class="h-7 gap-1 px-2.5 text-xs"
                        onclick={() => (draft.checked = true)}
                    >
                        <Icon name="check" fontsize={15} />
                        Check answer
                    </Button>
                {/if}
            {/if}
        {/snippet}
    </Problem>
{/snippet}

{#snippet compactProblemRow(problem: ProblemRow)}
    {const isExpanded = $derived(expandedIds.has(problem.id))}
    {const status = $derived(statusFor(problem.progress))}
    {const topicName = $derived(topicLabel(problem.topic))}
    {const tags = $derived(normalizeProblemTags(problem.tags))}
    {const visibleTags = $derived(tags.slice(0, 4))}
    {const extraTagCount = $derived(Math.max(0, tags.length - visibleTags.length))}
    {const preview = $derived(statementPreviewText(problem.statement, 165))}
    {const diffText = $derived(problem.rating ? formatDifficultyFromElo(problem.rating.rating) : null)}
    {const diffAnchor = $derived(problem.rating ? difficultyAnchorFromElo(problem.rating.rating) : "")}
    {const provisional = $derived(problem.rating ? ratingIsProvisional(problem.rating) : true)}
    {const couplingLabel = $derived(couplingBadgeLabel(problem.coupling_kind, problem.standalone))}
    {const titleText = $derived(
        filters.testId
            ? `Problem #${problem.n + 1}`
            : problem.tests?.name
              ? `${problem.tests.name} #${problem.n + 1}`
              : `Problem #${problem.n + 1}`,
    )}

    {#if isExpanded}
        {@render fullProblemCard(problem, () => toggleExpanded(problem.id))}
    {:else}
        <div
            class="group/compact flex flex-col gap-1.5 rounded-xl border border-border/80 bg-surface-container-lowest px-3.5 py-3 shadow-xs transition-[border-color,background-color,box-shadow] duration-150 hover:border-input hover:shadow-sm sm:px-4"
        >
            <!-- Row 1: Single-line title + right actions -->
            <div class="flex items-center justify-between gap-2.5">
                <button
                    type="button"
                    onclick={() => toggleExpanded(problem.id)}
                    aria-expanded="false"
                    class="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                    <span
                        class={cn(
                            "size-2 shrink-0 rounded-full",
                            status === "solved"
                                ? "bg-correct"
                                : status === "attempted"
                                  ? "bg-unsure"
                                  : "border border-muted-foreground/45 bg-transparent",
                        )}
                        title={status === "solved"
                            ? "Solved"
                            : status === "attempted"
                              ? "Attempted"
                              : "Unseen"}
                    ></span>
                    <span
                        class="min-w-0 truncate type-secondary font-semibold text-foreground transition-colors group-hover/compact:text-primary-soft-foreground"
                    >
                        {titleText}
                    </span>
                    {#if problem.verified}
                        <Icon name="verified" class="shrink-0 text-correct" fontsize="0.95rem" fill />
                    {/if}
                    {#if couplingLabel}
                        <span
                            class="inline-flex shrink-0 items-center rounded-md border border-border/80 bg-surface-container-low px-1.5 py-0.5 text-[11px] font-medium leading-none text-muted-foreground"
                            title={problem.bundle_key
                                ? `${couplingLabel} · linked set ${problem.bundle_key}`
                                : `${couplingLabel} · requires companion problems or round context`}
                        >
                            {couplingLabel}
                        </span>
                    {/if}
                    {#if topicName}
                        <span class="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                            · {topicName}
                        </span>
                    {/if}
                </button>

                <div class="flex shrink-0 items-center gap-2">
                    {#if problem.rating && diffText}
                        <span
                            title={`Difficulty ${diffText}/10${diffAnchor ? ` (${diffAnchor})` : ""}${provisional ? " · provisional" : ""}`}
                            class="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums"
                        >
                            {formatDifficultyBadgeFromElo(problem.rating.rating)}
                        </span>
                    {/if}
                    {#if !contained && page.data.user && offlineMode.effective !== "local" && problem.statement}
                        <Button
                            variant="ghost"
                            size="sm"
                            class="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                            href={resolve(`practice?problem=${problem.id}`)}
                        >
                            <span class="hidden sm:inline">Solve</span>
                            <Icon name="arrow_forward" fontsize={14} />
                        </Button>
                    {/if}
                    <button
                        type="button"
                        onclick={() => toggleExpanded(problem.id)}
                        aria-label={`Expand ${titleText}`}
                        title="Expand problem inline"
                        class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-container hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    >
                        <Icon name="expand_more" fontsize={18} />
                    </button>
                </div>
            </div>

            <!-- Row 2: Full-width statement preview -->
            {#if preview}
                <button
                    type="button"
                    onclick={() => toggleExpanded(problem.id)}
                    class="w-full rounded-sm text-left sm:pl-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                    <p class="line-clamp-2 font-serif text-sm leading-snug text-muted-foreground/95 sm:line-clamp-1">
                        {preview}
                    </p>
                </button>
            {/if}

            <!-- Row 3: Subject (mobile) + Tag pills -->
            {#if (showProblemTags && tags.length > 0) || topicName}
                <div
                    class={cn(
                        "flex flex-wrap items-center gap-1.5 pt-0.5 sm:pl-4",
                        !(showProblemTags && tags.length > 0) && "sm:hidden",
                    )}
                >
                    {#if topicName}
                        <span class="text-[11px] font-medium text-muted-foreground sm:hidden">
                            {topicName}
                        </span>
                    {/if}
                    {#if showProblemTags && tags.length > 0}
                        {#each visibleTags as tag (tag)}
                            <TagPill
                                {tag}
                                size="xs"
                                active={activeTagSet.has(tag)}
                                onclick={contained || !onToggleTag ? undefined : () => onToggleTag(tag)}
                                title={onToggleTag
                                    ? activeTagSet.has(tag)
                                        ? `Remove ${tagLabel(tag)} filter`
                                        : `Filter by ${tagLabel(tag)}`
                                    : tagLabel(tag)}
                            />
                        {/each}
                        {#if extraTagCount > 0}
                            <button
                                type="button"
                                onclick={() => toggleExpanded(problem.id)}
                                class="inline-flex h-6 items-center rounded-md px-1.5 text-[11px] font-medium text-muted-foreground hover:bg-surface-container-low hover:text-foreground"
                            >
                                {extraTagCount === 1 ? "+1 tag" : `+${extraTagCount} tags`}
                            </button>
                        {/if}
                    {/if}
                </div>
            {/if}
        </div>
    {/if}
{/snippet}

{#snippet resultRow(row: DisplayRow)}
    {#if isLibraryContextBlockRow(row)}
        <LibraryContextCard
            mode="inline"
            block={row.block}
            expanded={isContextExpanded(row.block.key)}
            onToggle={() => toggleContextExpanded(row.block.key)}
        />
    {:else if level === "series"}
        {const series = $derived(row as SeriesRow)}
        {const seriesHref = $derived(aopsCommunityUrl(series.aops_id))}
        <div
            class="group/row flex items-center gap-3 rounded-xl border border-border/80 bg-surface-container-lowest px-4 py-3.5 shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-input hover:shadow-sm"
        >
            <button
                type="button"
                class="flex min-w-0 flex-1 flex-col items-start gap-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                onclick={() => onaction({ type: "series", seriesId: series.id })}
            >
                <span class="flex max-w-full items-center gap-2">
                    <span
                        class="truncate type-body font-semibold text-foreground transition-colors group-hover/row:text-primary-soft-foreground"
                    >
                        {series.name}
                    </span>
                    {#if series.is_official}
                        {@render badge("Official")}
                    {/if}
                </span>
            </button>

            <div class="flex shrink-0 items-center gap-1">
                {#if !contained && page.data.user && offlineMode.effective !== "local"}
                    <Tooltip text="Coverage grid">
                        <Button
                            href={resolve(`progress?view=coverage&series=${series.id}`)}
                            variant="ghost"
                            size="icon-sm"
                            class="size-8 text-muted-foreground/70 hover:text-foreground"
                            aria-label={`View ${series.name} coverage grid`}
                        >
                            <Icon name="apps" fontsize={16} />
                        </Button>
                    </Tooltip>
                {/if}
                {#if !contained && seriesHref}
                    <Tooltip text="Open on AoPS">
                        <Button
                            href={seriesHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            variant="ghost"
                            size="icon-sm"
                            class="size-8 text-muted-foreground/70 hover:text-foreground"
                            aria-label={`Open ${series.name} on Art of Problem Solving`}
                        >
                            <Icon name="open_in_new" fontsize={16} />
                        </Button>
                    </Tooltip>
                {/if}
                <button
                    type="button"
                    aria-label={`Open ${series.name}`}
                    onclick={() => onaction({ type: "series", seriesId: series.id })}
                    class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground/70 transition-colors group-hover/row:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                    <Icon name="chevron_right" fontsize={18} />
                </button>
            </div>
        </div>
    {:else if level === "tests"}
        {const test = $derived(row as TestRow)}
        {const testLinks = $derived(resolveTestSourceLinks(test))}
        {const answerKeyLabel = $derived(
            test.missing_answers_count <= 0
                ? null
                : test.problem_count > 0 && test.missing_answers_count >= test.problem_count
                  ? "Answer key unavailable"
                  : "Partial answer key",
        )}
        {const metaParts = $derived(formatTestSubtitleParts(test, answerKeyLabel))}
        {const testCouplingLabel = $derived(testCouplingBadgeLabel(test.coupling_mode))}
        <div
            class="group/row flex items-center gap-3 rounded-xl border border-border/80 bg-surface-container-lowest px-4 py-3.5 shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-input hover:shadow-sm"
        >
            <button
                type="button"
                class="flex min-w-0 flex-1 flex-col items-start gap-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                onclick={() => onaction({ type: "test", testId: test.id, seriesId: test.series_id ?? undefined })}
            >
                <span class="flex max-w-full items-center gap-2">
                    <span
                        class="truncate type-body font-semibold text-foreground transition-colors group-hover/row:text-primary-soft-foreground"
                    >
                        {test.name}
                    </span>
                    {#if testCouplingLabel}
                        {@render badge(testCouplingLabel)}
                    {/if}
                </span>
                {#if metaParts.length > 0}
                    <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5 type-caption text-muted-foreground">
                        {#each metaParts as part, idx (idx)}
                            <span class="inline-flex items-center gap-2">
                                {#if idx > 0}
                                    <span class="text-border" aria-hidden="true">·</span>
                                {/if}
                                <span>{part}</span>
                            </span>
                        {/each}
                    </span>
                {/if}
            </button>

            <div class="flex shrink-0 items-center gap-1">
                {#if !contained && testLinks.length === 1}
                    {const singleLink = $derived(testLinks[0])}
                    <Tooltip text={singleLink.label}>
                        <Button
                            href={singleLink.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            variant="ghost"
                            size="icon-sm"
                            class="size-8 text-muted-foreground/70 hover:text-foreground"
                            aria-label={`Open ${test.name} — ${singleLink.label}`}
                        >
                            <Icon name={sourceLinkIcon(singleLink.kind)} fontsize={16} />
                        </Button>
                    </Tooltip>
                {:else if !contained && testLinks.length > 1}
                    {const sourceOptions = $derived<DropdownOption[]>(
                        testLinks.map((link) => ({
                            label: link.label,
                            icon: sourceLinkIcon(link.kind),
                            href: link.url,
                            external: true,
                        })),
                    )}
                    <DropdownMenu options={sourceOptions}>
                        <Tooltip text={`Sources (${testLinks.length})`}>
                            <button
                                type="button"
                                class="inline-flex h-8 items-center justify-center gap-0.5 rounded-md px-1.5 text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                aria-label={`External links for ${test.name}`}
                            >
                                <Icon name="open_in_new" fontsize={16} />
                                <Icon name="expand_more" fontsize={14} class="opacity-75" />
                            </button>
                        </Tooltip>
                    </DropdownMenu>
                {/if}
                {#if !contained && test.series_id != null}
                    <Tooltip text="Take as mock test">
                        <Button
                            href={practiceLaunchHref(
                                { kind: "mock-test", testId: test.id, seriesId: test.series_id },
                                resolve("tests"),
                            )}
                            variant="ghost"
                            size="icon-sm"
                            class="size-8 text-muted-foreground/70 hover:text-foreground"
                            aria-label={`Take ${test.name} as a mock test`}
                        >
                            <Icon name="play_arrow" fontsize={18} />
                        </Button>
                    </Tooltip>
                {/if}
                <button
                    type="button"
                    aria-label={`View problems in ${test.name}`}
                    onclick={() => onaction({ type: "test", testId: test.id, seriesId: test.series_id ?? undefined })}
                    class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground/70 transition-colors group-hover/row:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                    <Icon name="chevron_right" fontsize={18} />
                </button>
            </div>
        </div>
    {:else}
        {const problem = $derived(row as ProblemRow)}
        {#if density === "compact"}
            {@render compactProblemRow(problem)}
        {:else}
            {@render fullProblemCard(problem)}
        {/if}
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
    <div class="flex flex-col items-start gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-5">
        <p class="type-secondary text-destructive">{error}</p>
        {#if onRetry}<Button size="sm" variant="outline" onclick={onRetry}>Retry</Button>{/if}
    </div>
{:else if loading && displayedResults.length === 0}
    <div class="flex flex-col gap-3" role="status" aria-label={`Loading ${level}`}>
        {#if level === "problems" && density === "full"}
            {#each Array(3) as _, i (i)}
                <ProblemSkeleton appearance="card" />
            {/each}
        {:else}
            {#each Array(6) as _, i (i)}
                <div class="rounded-xl border border-border/70 bg-surface-container-lowest px-4 py-1">
                    <ListRowSkeleton />
                </div>
            {/each}
        {/if}
        <span class="sr-only">Loading results…</span>
    </div>
{:else if !loading && displayedResults.length === 0}
    {#if level === "problems" && (filters.tags?.length ?? 0) >= 2 && (filters.tagMatch ?? "all") === "all"}
        <div
            class="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-surface-container-lowest/60 px-6 py-12 text-center"
        >
            <p class="type-secondary font-medium text-foreground">
                No problems have all {filters.tags?.length} selected tags together.
            </p>
            <p class="max-w-md type-caption text-muted-foreground">
                Switch tag matching to <strong>Any</strong> to include problems matching at least one of these tags.
            </p>
            <Button
                variant="outline"
                size="sm"
                onclick={() => onaction({ type: "patch", filters: { tagMatch: "any" } })}
            >
                Match any selected tag
            </Button>
        </div>
    {:else if level === "problems" && filters.seriesId != null && Boolean(filters.topic?.length)}
        <div
            class="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border bg-surface-container-lowest/60 px-6 py-12 text-center"
        >
            <p class="type-secondary font-medium text-foreground">
                No problems match this series and subject combination.
            </p>
            <p class="max-w-md type-caption text-muted-foreground">
                Some contest series don’t have subject tags yet. Reset the subject filter to explore all problems in
                this series.
            </p>
            <Button
                variant="outline"
                size="sm"
                onclick={() => onaction({ type: "patch", filters: { topic: undefined } })}
            >
                Reset subject filter
            </Button>
        </div>
    {:else}
        <div
            class="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-surface-container-lowest/60 px-6 py-12 text-center"
        >
            <Icon name="filter_alt_off" fontsize={22} class="text-muted-foreground/70" />
            <p class="type-secondary font-medium text-foreground">No matching results</p>
            <p class="max-w-md type-caption text-muted-foreground">
                {offlineMode.lastLocalRead || offlineMode.effective === "local"
                    ? "None of your downloaded problems match this search and filter combination."
                    : "Try broadening your tags, difficulty range, or search terms."}
            </p>
        </div>
    {/if}
{/if}

{#if displayItems.length > 0}
    <div data-library-results>
        {#key density}
            <VirtualList
                items={displayItems}
                getKey={(row) =>
                    isLibraryContextBlockRow(row)
                        ? `ctx:${filters.testId ?? "none"}:${row.block.key}`
                        : `${level}:${row.id}`}
                estimateSize={estimateRowSize}
                overscan={overscanForLevel()}
                gap={virtualGap}
                {onEndReached}
                {resetKey}
                ariaLabel={`${level} results`}
                item={resultRow}
            />
        {/key}
    </div>
{/if}

<style>
    /* Lift virtual rows whose Problem details (`i`) popover is open above the sticky search toolbar (z-20). */
    :global([data-library-results] [data-virtual-row]:has(details[open])) {
        z-index: 40;
    }

    /* Keep Library problem headers on one compact horizontal row on mobile so Ask / Discuss / i / Solve stay aligned. */
    :global([data-library-results] article > header) {
        flex-direction: row;
        align-items: center;
    }

    :global([data-library-results] article > header > nav) {
        width: auto;
        flex-wrap: nowrap;
    }
</style>
