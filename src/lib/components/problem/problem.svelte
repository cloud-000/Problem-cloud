<script lang="ts">
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { HiddenText } from "#lib/components/hidden-text/index.js";
    import { StatusTag, type StatusKind } from "#lib/components/status-tag/index.js";
    import { TagPill } from "#lib/components/tags/index.js";
    import {
        topicLabel,
        ratingIsProvisional,
        primaryTestSourceLink,
        resolveProblemSourceLinks,
        resolveTestSourceLinks,
        sourceLinkIcon,
        type ProblemRow,
        type ProblemRating,
    } from "#lib/library.js";
    import { canonicalTag, normalizeProblemTags, tagLabel } from "#lib/tags.js";
    import { statusFor } from "#lib/progress.js";
    import {
        difficultyAnchorFromElo,
        formatDifficultyBadgeFromElo,
        formatDifficultyFromElo,
    } from "#lib/difficulty-scale.js";
    import { cn, formatElapsed, isMultipleChoice } from "#lib/utils.js";
    import {
        couplingBadgeLabel,
        inputModeFor,
        isReferenceAnswerMissing,
        resolveResponseKind,
    } from "#lib/problem-response.js";
    import type { Snippet } from "svelte";
    import ProblemAnswer from "./problem-answer.svelte";
    import ProblemSolution from "./problem-solution.svelte";
    import ProblemStatement from "./problem-statement.svelte";

    type ProblemAppearance = "card" | "row";
    /**
     * How much of the header this card renders.
     *
     * `"full"` names the problem (test + number) and is right for a card that
     * stands alone. `"number"` keeps only the number when surrounding chrome
     * already names the test. `"review"` renders a unified header with identity,
     * attempt outcome, and timing for review surfaces. **Any surface that already
     * names both the test and problem — a list row, a modal title — must pass
     * `"meta"`**, or the identity is rendered twice; that duplication is why
     * this prop exists. `"meta"` keeps everything that is *not* identity
     * (topic/rating/status badges, Ask, Discuss, the details popover), which a
     * wrapper's own header rarely carries. `"none"` drops the header entirely
     * for embeddings that supply all of their own chrome.
     */
    type ProblemHeader = "full" | "number" | "meta" | "none" | "review";
    /**
     * The official-solutions disclosure. Hidden by default and never inferred:
     * a solution restates the answer, so revealing one mid-attempt (or under a
     * `test-locked` Coach policy) leaks the key. Callers opt in only once the
     * problem is finalized.
     */
    type ProblemSolutionState = "hidden" | "collapsed" | "open";

    type Props = {
        problem: ProblemRow;
        answer?: string;
        selectedChoice?: number | null;
        eliminated?: number[];
        header?: ProblemHeader;
        solution?: ProblemSolutionState;
        /** Renders the tag/computational footer. Off by default. */
        showTags?: boolean;
        /** Currently active filter tags (highlighted when rendered in the footer). */
        activeTags?: readonly string[];
        /** Clicking a tag pill in the footer invokes this callback. */
        onTagClick?: (tag: string) => void;
        /** Optional actions rendered on the right side of the card footer (e.g. Check answer). */
        footerActions?: Snippet;
        /** Whether to show the inline MCQ elimination hint line above choices. */
        showResponseHint?: boolean;
        /** Visual containment: cards by default, divider-separated rows in collections. */
        appearance?: ProblemAppearance;
        showAnswerState?: boolean;
        disabled?: boolean;
        isInstantFeedback?: boolean;
        /**
         * AoPS test/problem links in the header. Off for surfaces that must
         * not navigate away (the tour's Library mock).
         */
        externalLinks?: boolean;
        class?: string;
        /** Current submission outcome (e.g. correct, incorrect, skipped). Overrides lifetime status. */
        attemptStatus?: StatusKind;
        /** Whether this problem was flagged by the student during the session. */
        flagged?: boolean;
        /** Time spent on this problem. Null hides it. */
        elapsedMs?: number | null;
        /** Additional action elements rendered in the header nav (e.g. expand modal button). */
        actions?: Snippet;
        /** Fired when the user presses Enter in the free-response input. */
        onEnter?: () => void;
        /**
         * Pinned graded response for review self-check (see `ProblemAnswer`).
         * Persistent correct/incorrect styling follows this recorded attempt
         * while the bound draft stays freely editable. `null` (default)
         * styles the live draft.
         */
        gradedResponse?: {
            selectedChoice: number | null;
            answer: string;
        } | null;
        onAsk?: (invoker: HTMLElement) => void;
    };

    let {
        problem,
        answer = $bindable(""),
        selectedChoice = $bindable<number | null>(null),
        eliminated = $bindable<number[]>([]),
        header = "full",
        solution = "hidden",
        showTags = false,
        activeTags = [],
        onTagClick,
        footerActions,
        showResponseHint = true,
        appearance = "card",
        showAnswerState = false,
        disabled = false,
        isInstantFeedback = false,
        externalLinks = true,
        class: className,
        attemptStatus,
        flagged = false,
        elapsedMs = null,
        actions,
        onEnter,
        gradedResponse = null,
        onAsk,
    }: Props = $props();

    // Show the raw statement source instead of the rendered math. Toggled from
    // the details popover, which is also where the row's other raw columns are.
    let showRaw = $state(false);
    let detailsOpen = $state(false);
    // Identity can be split when surrounding chrome names the test but not the
    // individual problem — see `ProblemHeader`.
    let showNumber = $derived(header === "full" || header === "number" || header === "review");
    let showSource = $derived(header === "full" || header === "review");
    let topicName = $derived(topicLabel(problem.topic));
    let normalizedTags = $derived(normalizeProblemTags(problem.tags));
    let activeTagSet = $derived(new Set(activeTags.map((item) => canonicalTag(item))));
    let showFooter = $derived((showTags && normalizedTags.length > 0) || Boolean(footerActions));
    // The signed-in user's interaction state: "solved" | "attempted" | "unseen".
    let status = $derived(statusFor(problem.progress));
    let officialSolutionCount = $derived(problem.official_solutions?.length ?? 0);
    let mcq = $derived(isMultipleChoice(problem.choices));
    let responseKind = $derived(resolveResponseKind(problem));
    let responseMode = $derived(inputModeFor(responseKind));
    let couplingLabel = $derived(couplingBadgeLabel(problem.coupling_kind, problem.standalone));
    let hasMetaSubline = $derived(
        Boolean(
            topicName ||
                problem.rating ||
                couplingLabel ||
                attemptStatus ||
                status === "solved" ||
                status === "attempted" ||
                status === "skipped_only" ||
                flagged ||
                elapsedMs != null ||
                responseKind === "proof" ||
                responseMode === "unsupported",
        ),
    );
    let detailsAnswer = $derived.by<string | number | null>(() => {
        const answerIndex = problem.answer_index;
        if (answerIndex == null || answerIndex < 0) return null;
        if (mcq) return answerIndex;
        return problem.choices?.[answerIndex] ?? null;
    });
    let problemAnswer = $state<ProblemAnswer | null>(null);
    let detailsAnswerBlocked = $state(true);

    let problemSourceLinks = $derived(externalLinks ? resolveProblemSourceLinks(problem) : []);
    let testSourceLinks = $derived(externalLinks ? resolveTestSourceLinks(problem.tests) : []);
    let primaryTestLink = $derived(externalLinks ? primaryTestSourceLink(problem.tests) : null);
    let problemForumLink = $derived(problemSourceLinks.find((l) => l.kind === "aops_forum") ?? null);
    let problemWikiLink = $derived(
        problemSourceLinks.find((l) => l.kind === "aops_wiki" || l.kind === "external_wiki") ?? null,
    );

    export function trigger(useAnimation: boolean): boolean | null {
        return problemAnswer?.trigger(useAnimation) ?? null;
    }
</script>

{#snippet ratingMeta(r: ProblemRating)}
    {const provisional = $derived(ratingIsProvisional(r))}
    {const levelText = $derived(formatDifficultyFromElo(r.rating))}
    {const anchor = $derived(difficultyAnchorFromElo(r.rating))}
    <span
        title={provisional
            ? `Difficulty ${levelText}/10${anchor ? ` (${anchor})` : ""} · Elo ${Math.round(r.rating)} · provisional`
            : `Difficulty ${levelText}/10${anchor ? ` (${anchor})` : ""} · Elo ${Math.round(r.rating)} (${r.attempts} rated attempt${r.attempts === 1 ? "" : "s"})`}
        class="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground"
    >
        {formatDifficultyBadgeFromElo(r.rating)}
    </span>
{/snippet}

{#snippet detail(label: string, value: string | number | boolean | null | undefined)}
    {#if value !== null && value !== undefined && value !== ""}
        <div class="grid grid-cols-[6rem_1fr] gap-2">
            <span class="text-muted-foreground">{label}</span>
            <span class="min-w-0 break-words font-mono text-foreground">
                {String(value)}
            </span>
        </div>
    {/if}
{/snippet}

<article
    class={cn(
        appearance === "row"
            ? "relative border-b border-border bg-transparent py-5"
            : "relative rounded-xl border border-border/85 bg-surface-container-lowest shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-border",
        className,
    )}
>
    {#if header !== "none"}
        <header
            class={cn(
                "flex min-w-0 justify-between gap-3",
                appearance === "row"
                    ? "flex-col items-start pb-3 sm:flex-row sm:items-center"
                    : "items-center border-b border-border/50 px-4 py-3 sm:px-5",
            )}
        >
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                {#if showSource || showNumber}
                    <div class="flex min-w-0 items-center gap-1.5">
                        {#if showSource && problem.tests?.name}
                            {#if primaryTestLink}
                                <a
                                    href={primaryTestLink.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    class="min-w-0 truncate text-sm font-semibold text-foreground transition-colors hover:underline"
                                    title={`Open ${problem.tests.name} (${primaryTestLink.label})`}
                                >
                                    {problem.tests.name}{#if showNumber}{" "}#{problem.n + 1}{/if}
                                </a>
                            {:else}
                                <span class="min-w-0 truncate text-sm font-semibold text-foreground">
                                    {problem.tests.name}{#if showNumber}{" "}#{problem.n + 1}{/if}
                                </span>
                            {/if}
                        {:else if showNumber}
                            <span
                                class="text-sm font-semibold text-foreground tabular-nums"
                                aria-label={`Problem ${problem.n + 1}`}
                            >
                                Problem #{problem.n + 1}
                            </span>
                        {:else}
                            <span class="text-sm font-semibold text-foreground">Problem {problem.n + 1}</span>
                        {/if}
                        {#if showSource && problem.verified}
                            <Icon name="verified" class="shrink-0 text-correct" fontsize="0.9rem" fill />
                        {/if}
                    </div>
                {/if}

                {#if hasMetaSubline}
                    <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        {#if topicName}
                            <span>{topicName}</span>
                        {/if}
                        {#if problem.rating}
                            {#if topicName}
                                <span class="text-border" aria-hidden="true">·</span>
                            {/if}
                            {@render ratingMeta(problem.rating)}
                        {/if}
                        {#if attemptStatus}
                            <StatusTag status={attemptStatus} size="sm" />
                        {:else if status === "solved"}
                            <StatusTag status="solved" size="sm" />
                        {:else if status === "attempted"}
                            <StatusTag status="attempted" size="sm" />
                        {:else if status === "skipped_only"}
                            <StatusTag status="skipped" label="Skipped only" size="sm" />
                        {/if}
                        {#if flagged}
                            <Icon name="flag" class="size-[1em] text-unsure" fill />
                        {/if}
                        {#if elapsedMs != null}
                            <span
                                class="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums text-muted-foreground"
                                title="Time spent on this problem"
                            >
                                <Icon name="schedule" class="size-[1em]" />
                                {formatElapsed(elapsedMs)}
                            </span>
                        {/if}
                        {#if couplingLabel}
                            <span
                                class="inline-flex shrink-0 items-center rounded-md border border-border/80 bg-surface-container-low px-1.5 py-0.5 text-[11px] font-medium leading-none text-muted-foreground"
                                title={problem.bundle_key
                                    ? `${couplingLabel} · part of linked set ${problem.bundle_key}`
                                    : `${couplingLabel} · requires companion problems or round context`}
                            >
                                {couplingLabel}
                            </span>
                        {/if}
                        {#if responseKind === "proof"}
                            <span>· Proof</span>
                        {:else if responseMode === "unsupported"}
                            <span>· {responseKind === "construction" ? "Construction" : "Interactive"}</span>
                        {/if}
                    </div>
                {/if}
            </div>

            <nav
                class={cn("flex shrink-0 items-center gap-1", appearance === "row" && "w-full justify-end sm:w-auto")}
                aria-label="Problem actions"
            >
                {#if onAsk}
                    <Button
                        variant="ghost"
                        size="sm"
                        class="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                        onclick={(event: MouseEvent) => onAsk(event.currentTarget as HTMLElement)}
                        aria-label="Ask about this problem"
                    >
                        <Icon name="auto_awesome" fontsize={15} />
                        <span class="hidden lg:inline">Ask</span>
                    </Button>
                {/if}

                {#if problemWikiLink}
                    <Button
                        href={problemWikiLink.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        variant="ghost"
                        size="sm"
                        class="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                        aria-label={`Open problem on ${problemWikiLink.label}`}
                        title={`Open problem on ${problemWikiLink.label}`}
                    >
                        <Icon name="menu_book" fontsize={15} />
                        <span class="hidden lg:inline">Wiki</span>
                    </Button>
                {/if}

                {#if problemForumLink}
                    <Button
                        href={problemForumLink.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        variant="ghost"
                        size="sm"
                        class="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                        aria-label="Open problem discussion on Art of Problem Solving"
                        title="Open problem discussion on Art of Problem Solving"
                    >
                        <Icon name="forum" fontsize={15} />
                        <span class="hidden lg:inline">Discuss</span>
                    </Button>
                {/if}

                <details class="group/details relative" bind:open={detailsOpen}>
                    <summary
                        class="flex size-8 cursor-pointer list-none items-center justify-center rounded-md text-muted-foreground/80 outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
                        aria-label="Problem details"
                        title="Problem details"
                    >
                        <Icon name="info" fontsize={16} />
                    </summary>
                    <div
                        class="absolute top-10 right-0 z-60 w-[min(20rem,calc(100vw-2rem))] rounded-lg border border-border bg-surface-container-lowest p-3.5 type-caption shadow-xl"
                    >
                        <div class="mb-2 flex items-center gap-1.5 font-semibold text-foreground">
                            <Icon name="database" />
                            <span>Problem details</span>
                        </div>
                        <div class="flex flex-col gap-1.5">
                            {@render detail("id", problem.id)}
                            {@render detail("test id", problem.test_id)}
                            <!-- Raw column, like `id` and `test id` above it: `problems.n` is
                                 0-based, so problem #1 stores 0. Everywhere the number is
                                 shown as a number it is rendered `n + 1`. -->
                            {@render detail("n (0-based)", problem.n)}
                            {#if detailsAnswer !== null}
                                <div class="grid grid-cols-[6rem_1fr] gap-2">
                                    <span class="text-muted-foreground">{mcq ? "answer index" : "answer"}</span>
                                    <HiddenText bind:blocked={detailsAnswerBlocked}>
                                        <span class="min-w-0 break-words font-mono text-foreground">
                                            {String(detailsAnswer)}
                                        </span>
                                    </HiddenText>
                                </div>
                            {/if}
                            {@render detail("verified", problem.verified)}
                            {@render detail(
                                "rating",
                                problem.rating
                                    ? `${Math.round(problem.rating.rating)} ±${Math.round(problem.rating.rd)} (${problem.rating.attempts})`
                                    : null,
                            )}
                            {@render detail("difficulty", problem.difficulty)}
                            {@render detail("quality", problem.quality)}
                            {@render detail("computational", problem.is_computational)}
                            {@render detail("standalone", problem.standalone === false ? false : null)}
                            {@render detail("coupling", problem.coupling_kind)}
                            {@render detail("bundle", problem.bundle_key)}
                            {@render detail("topic", problem.topic)}
                            {@render detail(
                                "tags",
                                normalizedTags.length ? normalizedTags.map((slug) => tagLabel(slug)).join(", ") : null,
                            )}
                            {@render detail("solutions", officialSolutionCount)}
                            {@render detail("built", problem.built_at)}
                            {@render detail("notes", problem.notes)}
                        </div>

                        {#if problemSourceLinks.length > 0 || testSourceLinks.length > 0}
                            <div class="mt-2.5 flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
                                <span class="font-semibold text-foreground">Sources</span>
                                {#if problemSourceLinks.length > 0}
                                    <div class="flex flex-wrap gap-1.5">
                                        {#each problemSourceLinks as link (link.url)}
                                            <a
                                                href={link.url}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                class="inline-flex items-center gap-1 rounded-md border border-border/80 bg-surface-container-low px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:border-border hover:bg-surface-container"
                                                title={`Problem: ${link.label}`}
                                            >
                                                <Icon name={sourceLinkIcon(link.kind)} fontsize={13} />
                                                <span>{link.label}</span>
                                            </a>
                                        {/each}
                                    </div>
                                {/if}
                                {#if testSourceLinks.length > 0}
                                    <div class="flex flex-wrap gap-1.5">
                                        {#each testSourceLinks as link (link.url)}
                                            <a
                                                href={link.url}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                class="inline-flex items-center gap-1 rounded-md border border-border/70 bg-transparent px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-border hover:text-foreground"
                                                title={`Test: ${link.label}`}
                                            >
                                                <Icon name={sourceLinkIcon(link.kind)} fontsize={13} />
                                                <span>{link.label}</span>
                                            </a>
                                        {/each}
                                    </div>
                                {/if}
                            </div>
                        {/if}

                        <!-- Closes the popover on its way: the point of the
                             toggle is to look at the statement, which this
                             panel is sitting on top of. The label names the
                             state being switched *to*, so the control still
                             reads correctly while shut. -->
                        <div class="mt-2.5 border-t border-border/60 pt-2">
                            <Button
                                variant="ghost"
                                size="sm"
                                class="h-8 w-full justify-start gap-1.5 px-1.5 type-caption text-muted-foreground"
                                onclick={() => {
                                    showRaw = !showRaw;
                                    detailsOpen = false;
                                }}
                                aria-pressed={showRaw}
                            >
                                <Icon name={showRaw ? "description" : "code"} fontsize="1rem" />
                                {showRaw ? "Show rendered statement" : "Show raw statement"}
                            </Button>
                        </div>
                    </div>
                </details>

                {@render actions?.()}
            </nav>
        </header>
    {/if}

    <div class={appearance === "row" ? "py-2" : "px-4 py-3.5 sm:px-5 sm:py-4"}>
        <div class="mx-auto flex w-full max-w-4xl flex-col gap-3">
            <section class="min-w-0" aria-label={`Problem ${problem.n + 1} statement`}>
                <ProblemStatement {problem} {showRaw} actionsClass="-mb-2 mt-1" />
            </section>

            <section class="flex flex-col gap-2 border-t border-border/50 pt-3" aria-label="Your response">
                {#if showResponseHint && mcq && !disabled && !showAnswerState && gradedResponse == null}
                    <span
                        class="hidden items-center justify-end gap-1 type-caption text-muted-foreground sm:inline-flex"
                    >
                        <Icon name="ink_eraser" fontsize="0.9rem" />
                        Right-click or use × to eliminate
                    </span>
                {/if}
                {#if isReferenceAnswerMissing(problem)}
                    <p class="type-caption text-muted-foreground">Answer key unavailable</p>
                {/if}

                {#key problem.id}
                    <ProblemAnswer
                        bind:this={problemAnswer}
                        choices={problem.choices}
                        answerIndex={problem.answer_index}
                        responseKind={problem.response_kind}
                        answerStatus={problem.answer_status}
                        bind:answer
                        bind:selectedChoice
                        bind:eliminated
                        {showAnswerState}
                        {disabled}
                        {isInstantFeedback}
                        {gradedResponse}
                        {onEnter}
                    />
                {/key}
            </section>

            <!-- Keyed so `defaultOpen` re-seeds when the card is reused for a
                 different problem; the panel self-hides when there are none. -->
            {#if solution !== "hidden"}
                {#key problem.id}
                    <ProblemSolution
                        problemId={problem.id}
                        solutions={problem.official_solutions}
                        defaultOpen={solution === "open"}
                    />
                {/key}
            {/if}
        </div>
    </div>

    {#if showFooter}
        <footer
            class={cn(
                "flex flex-wrap items-center justify-between gap-2.5 border-t border-border/60 px-4 py-2.5 sm:px-5",
                appearance === "card" ? "rounded-b-xl bg-surface-container-low/40" : "pt-3 px-0",
            )}
        >
            {#if showTags && normalizedTags.length > 0}
                <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                    {#each normalizedTags as tag (tag)}
                        <TagPill
                            {tag}
                            size="xs"
                            active={activeTagSet.has(tag)}
                            onclick={onTagClick ? () => onTagClick(tag) : undefined}
                            href={onTagClick
                                ? undefined
                                : externalLinks
                                  ? resolve(`library?tag=${encodeURIComponent(tag)}` as `library?${string}`)
                                  : undefined}
                            title={onTagClick
                                ? activeTagSet.has(tag)
                                    ? `Remove ${tagLabel(tag)} filter`
                                    : `Filter by ${tagLabel(tag)}`
                                : externalLinks
                                  ? `Explore ${tagLabel(tag)} problems in Library`
                                  : tagLabel(tag)}
                        />
                    {/each}
                </div>
            {:else}
                <div></div>
            {/if}
            {#if footerActions}
                <div class="flex shrink-0 items-center gap-2">
                    {@render footerActions()}
                </div>
            {/if}
        </footer>
    {/if}
</article>
