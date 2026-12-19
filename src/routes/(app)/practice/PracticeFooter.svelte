<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import type { PlayerRating } from "#lib/library.js";
    import { cn } from "#lib/utils.js";
    import { fade } from "svelte/transition";
    import { deviceDetails } from "#lib/mobile.svelte.js";
    import { shell } from "#lib/state/shell.svelte.js";
    import { MediaQuery } from "svelte/reactivity";
    import { onMount } from "svelte";
    import { deriveFooterViewState } from "./footer-state";

    let {
        gradeImmediately,
        isLatest,
        submitted,
        paused,
        focusModeActive,
        canGoBack,
        canGoForward = false,
        showSkip = false,
        hideNavigation = false,
        drawingNext = false,
        segmented = false,
        canSegmentForward = false,
        lastSegment = true,
        revealMode = false,
        segmentRevealed = false,
        onAdvanceSegment,
        submittingTest,
        cannotSubmit,
        hasAnswer,
        answerContributionAvailable,
        triesUsed,
        triesPerProblem,
        triesRemaining,
        playerRating,
        ratingDelta,
        correct,
        coachAvailable = false,
        coachMode = false,
        coachExpanded = false,
        footerCaption = null,
        nextLabel = "Next",
        onBack,
        onReport,
        onForward,
        onSkip,
        hideRatingFeedback = false,
        onJumpToLatest: _onJumpToLatest,
        onLoadProblem,
        onSubmitAnswer,
        onSubmitTest,
        onToggleCoach,
    }: {
        gradeImmediately: boolean;
        isLatest: boolean;
        submitted: boolean;
        paused: boolean;
        focusModeActive: boolean;
        canGoBack: boolean;
        canGoForward?: boolean;
        showSkip?: boolean;
        hideNavigation?: boolean;
        drawingNext?: boolean;
        /** Segmented Test pacing: replaces the whole-test footer with per-segment lock+advance. */
        segmented?: boolean;
        /** Whether Next can step to another problem within the current segment. */
        canSegmentForward?: boolean;
        /** Whether the current segment is the last (its submit ends the test). */
        lastSegment?: boolean;
        /** Countdown per-segment reveal: the primary button grades in place first. */
        revealMode?: boolean;
        /** Reveal mode: the current segment has been graded and is showing its result. */
        segmentRevealed?: boolean;
        onAdvanceSegment?: () => void;
        submittingTest: boolean;
        cannotSubmit: boolean;
        hasAnswer: boolean;
        answerContributionAvailable: boolean;
        triesUsed: number;
        triesPerProblem: number;
        triesRemaining: number;
        playerRating: PlayerRating | null;
        ratingDelta: number | null;
        correct: boolean | null;
        coachAvailable?: boolean;
        coachMode?: boolean;
        coachExpanded?: boolean;
        footerCaption?: string | null;
        nextLabel?: string;
        onBack: () => void;
        onReport: () => void;
        onForward: () => void;
        onSkip: () => void;
        hideRatingFeedback?: boolean;
        onJumpToLatest?: () => void;
        onLoadProblem: () => void;
        onSubmitAnswer: () => void;
        onSubmitTest: () => void;
        onToggleCoach?: () => void;
    } = $props();

    let view = $derived(
        deriveFooterViewState({
            gradeImmediately,
            isLatest,
            submitted,
            paused,
            focusMode: focusModeActive,
            canGoBack,
            canGoForward,
        }),
    );

    let attemptsLabel = $derived(
        isLatest && hasAnswer && triesUsed > 0 && triesPerProblem > 1
            ? `${triesRemaining} ${triesRemaining === 1 ? "try" : "tries"} left`
            : null,
    );

    const navigationClass =
        "h-11 w-10 md:h-9 md:w-auto px-0 md:px-2 text-sm md:text-xs font-normal text-muted-foreground hover:text-foreground [&_svg]:size-4.5 md:[&_svg]:size-4 disabled:opacity-30";
    const portraitQuery = new MediaQuery("(orientation: portrait)", false);
    const mobileQuery = new MediaQuery("(max-width: 767px)", false);
    let isMobilePortrait = $derived(
        deviceDetails.isMobile && portraitQuery.current,
    );
    // While the trainer bar is up, the app shell drops its mobile bottom nav.
    onMount(() => shell.suppressMobileNav());
</script>

<!-- Keep each group intact if larger text requires wrapping. -->
<footer
    class={cn(
        "sticky bottom-0 z-30 flex w-full shrink-0 flex-wrap min-h-15 md:min-h-14 items-center gap-1 md:gap-2 border-t border-border/60 bg-background px-1.5 min-[360px]:px-4 py-2",
        isMobilePortrait && "pb-[calc(0.375rem+var(--safe-area-bottom))]",
        coachMode && coachExpanded && mobileQuery.current && "hidden",
    )}
>
    <div class="flex flex-1 items-center md:gap-1">
        {#if !hideNavigation && view.showBack}
            <Button
                variant="ghost"
                disabled={view.backDisabled || drawingNext}
                onclick={onBack}
                aria-label="Previous problem"
                title="Previous problem"
                class={navigationClass}
            >
                <Icon name="arrow_back" fontsize={19} />
            </Button>
        {/if}

        {#if !hideNavigation && view.showForward}
            <Button
                variant="ghost"
                disabled={view.forwardDisabled || drawingNext}
                onclick={onForward}
                aria-label="Next problem"
                title="Next problem"
                class={navigationClass}
            >
                <Icon name="arrow_forward" fontsize={19} />
            </Button>
        {/if}

        {#if answerContributionAvailable}
            <Button
                variant="ghost"
                onclick={onReport}
                aria-label="Report problem or suggest an answer"
                title="Report problem or suggest an answer"
                class={cn(
                    navigationClass,
                    submitted && "text-unsure hover:text-unsure",
                )}
                style="--attention-color: var(--color-unsure)"
            >
                <span class={cn("flex", submitted && "report-attention-icon")}>
                    <Icon name="report" fontsize={19} />
                </span>
            </Button>
        {/if}
    </div>

    <div class={cn("flex items-center justify-center empty:hidden", !coachAvailable && "min-w-0 flex-1")}>
        {#if coachAvailable && view.mode !== "test"}
            {@const returnLabel = submitted ? "Problem" : "Answer"}
            <Button
                variant="ghost"
                disabled={paused}
                onclick={onToggleCoach}
                aria-label={coachMode ? returnLabel : "Coach"}
                class="h-11 gap-1 rounded-xl bg-muted px-2 text-sm font-medium md:hidden"
            >
                {#if coachMode}
                    {returnLabel}
                {:else}
                    <Icon
                        name="auto_awesome"
                        fontsize={16}
                        class={answerContributionAvailable
                            ? "hidden min-[400px]:inline-flex"
                            : "hidden min-[360px]:inline-flex"}
                    />
                    Coach
                {/if}
            </Button>
            <div
                class="isolate hidden grid-cols-2 rounded-lg bg-muted p-0.5 md:inline-grid"
                role="tablist"
                aria-label="Solver mode"
            >
                <span
                    aria-hidden="true"
                    class="pointer-events-none col-start-1 row-start-1 -z-10 rounded-md bg-surface-container-lowest shadow-xs transition-transform duration-160 ease-out motion-reduce:transition-none"
                    class:translate-x-full={coachMode}
                ></span>
                <button
                    type="button"
                    role="tab"
                    disabled={paused}
                    aria-selected={!coachMode}
                    onclick={() => {
                        if (coachMode) onToggleCoach?.();
                    }}
                    class={cn(
                        "col-start-1 row-start-1 min-h-[var(--density-control-xs-h,0px)] rounded-md px-2.5 py-1.5 text-[var(--density-text-xs,0.75rem)] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50",
                        !coachMode
                            ? "text-foreground"
                            : "text-muted-foreground hover:text-foreground",
                    )}
                >
                    {returnLabel}
                </button>
                <button
                    type="button"
                    role="tab"
                    disabled={paused}
                    aria-selected={coachMode}
                    onclick={() => {
                        if (!coachMode) onToggleCoach?.();
                    }}
                    class={cn(
                        "col-start-2 row-start-1 inline-flex min-h-[var(--density-control-xs-h,0px)] items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-[var(--density-text-xs,0.75rem)] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50",
                        coachMode
                            ? "text-foreground"
                            : "text-muted-foreground hover:text-foreground",
                    )}
                >
                    <Icon name="auto_awesome" fontsize={15} class="shrink-0" />
                    <span>Coach</span>
                </button>
            </div>
        {:else if view.mode === "submitted" && footerCaption}
            <span class="max-w-44 truncate text-xs text-muted-foreground sm:max-w-64">
                {footerCaption}
            </span>
        {/if}
    </div>

    <div class="flex flex-1 items-center justify-end gap-1 md:gap-2">
        {#if view.mode === "test"}
            {#if segmented}
                {#if canSegmentForward}
                    <Button
                        variant="ghost"
                        onclick={onForward}
                        disabled={paused}
                        aria-label="Next problem"
                        class="h-auto gap-1 px-2.5 py-1.5 text-xs font-normal text-muted-foreground hover:text-foreground [&_svg]:size-3.5 disabled:opacity-30"
                    >
                        <Icon name="arrow_forward" />
                    </Button>
                {/if}
                {#if revealMode}
                    <Button
                        variant="primary"
                        onclick={() => onAdvanceSegment?.()}
                        disabled={submittingTest || paused}
                        class="h-10 md:h-[var(--density-control-h,2.25rem)] gap-1.5 rounded-xl md:rounded-lg px-4 py-2 text-sm md:text-[var(--density-text-xs,0.75rem)] font-semibold"
                    >
                        {#if !segmentRevealed}
                            Submit
                        {:else if lastSegment}
                            <Icon name="done_all" />
                            Finish test
                        {:else}
                            Next problem
                            <Icon name="arrow_forward" />
                        {/if}
                    </Button>
                {:else if lastSegment}
                    <Button
                        variant="primary"
                        onclick={onSubmitTest}
                        disabled={submittingTest || paused}
                        class="h-10 md:h-[var(--density-control-h,2.25rem)] gap-1.5 rounded-xl md:rounded-lg px-4 py-2 text-sm md:text-[var(--density-text-xs,0.75rem)] font-semibold"
                    >
                        <Icon name="done_all" />
                        Submit test
                    </Button>
                {:else}
                    <Button
                        variant="primary"
                        onclick={() => onAdvanceSegment?.()}
                        disabled={submittingTest || paused}
                        class="h-10 md:h-[var(--density-control-h,2.25rem)] gap-1.5 rounded-xl md:rounded-lg px-4 py-2 text-sm md:text-[var(--density-text-xs,0.75rem)] font-semibold"
                    >
                        Submit &amp; continue
                        <Icon name="arrow_forward" />
                    </Button>
                {/if}
            {:else if !isLatest}
                <Button
                    variant="primary"
                    onclick={onForward}
                    disabled={paused}
                    class="h-10 md:h-[var(--density-control-h,2.25rem)] gap-1.5 rounded-xl md:rounded-lg px-4 text-sm md:text-[var(--density-text-xs,0.75rem)] font-semibold"
                >
                    Next problem
                    <Icon name="arrow_forward" />
                </Button>
            {:else}
                <Button
                    variant="primary"
                    onclick={onSubmitTest}
                    disabled={submittingTest || paused}
                    class="h-10 md:h-[var(--density-control-h,2.25rem)] gap-1.5 rounded-xl md:rounded-lg px-4 py-2 text-sm md:text-[var(--density-text-xs,0.75rem)] font-semibold"
                >
                    <Icon name="done_all" />
                    Submit test
                </Button>
            {/if}
        {:else if view.mode === "submitted"}
            {#if !hideRatingFeedback}
                <span
                    transition:fade={{ duration: 150 }}
                    class={cn(
                        "type-caption whitespace-nowrap text-muted-foreground",
                        correct === true && "text-correct",
                        correct === false && "text-destructive",
                    )}
                >
                    {#if playerRating && ratingDelta !== null}
                        <span class="hidden sm:inline">
                            {correct === true ? "Correct" : correct === false ? "Incorrect" : "Recorded"}
                            <span class="font-mono tabular-nums text-muted-foreground">
                                · Rating {Math.round(playerRating.rating)}
                            </span>
                        </span>
                        <span
                            class={cn(
                                "inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-xs font-semibold tabular-nums sm:border-0 sm:p-0 sm:font-normal sm:text-muted-foreground",
                                ratingDelta > 0 && "border-correct/30 bg-correct/10 text-correct sm:bg-transparent",
                                ratingDelta < 0 && "border-destructive/30 bg-destructive/10 text-destructive sm:bg-transparent",
                                ratingDelta === 0 && "border-border bg-muted text-muted-foreground sm:bg-transparent",
                            )}
                            title={`Rating ${Math.round(playerRating.rating)} (${ratingDelta >= 0 ? "+" : ""}${Math.round(ratingDelta)})`}
                        >
                            <span class="sm:hidden">{ratingDelta >= 0 ? "+" : ""}{Math.round(ratingDelta)}</span>
                            <span class="hidden sm:inline">({ratingDelta >= 0 ? "+" : ""}{Math.round(ratingDelta)})</span>
                        </span>
                    {:else}
                        {correct === true ? "Correct" : correct === false ? "Incorrect" : "Recorded"}
                    {/if}
                </span>
            {/if}
            <Button
                variant="primary"
                disabled={drawingNext}
                onclick={onLoadProblem}
                class="max-sm:grow max-sm:max-w-32 h-11 md:h-[var(--density-control-h,2.25rem)] shrink-0 gap-1.5 rounded-xl md:rounded-lg px-3 md:px-4 py-2 text-sm md:text-[var(--density-text-xs,0.75rem)] font-semibold"
            >
                <span>{nextLabel}</span>
                <Icon name="arrow_forward" />
            </Button>
        {:else if !coachMode}
            {#if showSkip}
                <Button
                    variant="ghost"
                    disabled={paused || drawingNext}
                    onclick={onSkip}
                    aria-label="Skip and keep work"
                    title="Skip and keep in Unfinished"
                    class="h-11 min-w-11 md:h-[var(--density-control-h,2.25rem)] shrink-0 gap-1 rounded-xl md:rounded-lg px-1.5 md:px-2.5 text-sm md:text-[var(--density-text-xs,0.75rem)] font-medium text-muted-foreground hover:text-foreground disabled:opacity-30"
                >
                    <Icon name="skip_next" fontsize={18} class="hidden md:inline-flex" />
                    <span>Skip</span>
                </Button>
            {/if}

            {#if attemptsLabel}
                <span class="hidden whitespace-nowrap text-[11px] text-muted-foreground tabular-nums md:inline">
                    {attemptsLabel}
                </span>
            {/if}

            <Button
                variant="primary"
                disabled={cannotSubmit || drawingNext}
                onclick={onSubmitAnswer}
                class="max-sm:grow max-sm:max-w-32 h-11 md:h-[var(--density-control-h,2.25rem)] shrink-0 flex-col gap-0 rounded-xl md:rounded-lg px-2 min-[360px]:px-3 md:px-4 py-1 md:py-2 text-sm md:text-[var(--density-text-xs,0.75rem)] font-semibold"
            >
                Submit
                {#if attemptsLabel}
                    <span class="text-[11px] leading-3 font-normal tabular-nums md:hidden">
                        {attemptsLabel}
                    </span>
                {/if}
            </Button>
        {/if}
    </div>
</footer>

<style>
    @keyframes report-icon-attention {
        0%,
        100% {
            transform: scale(1);
            text-shadow: 0 0 0 transparent;
        }
        45% {
            transform: scale(1.16);
            text-shadow: 0 0 0.45rem
                color-mix(in oklab, var(--attention-color) 55%, transparent);
        }
    }

    .report-attention-icon {
        transform-origin: center;
        animation: report-icon-attention 2.4s ease-in-out infinite;
    }

    @media (prefers-reduced-motion: reduce) {
        .report-attention-icon {
            animation: none;
        }
    }
</style>
