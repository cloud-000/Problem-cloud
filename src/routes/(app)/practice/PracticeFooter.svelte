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
        onAnother,
        hideRatingFeedback = false,
        onJumpToLatest,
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
        /** Whether a stepped-back forward history entry exists (shows → Forward instead of Skip). */
        canGoForward?: boolean;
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
        /** Subtle center caption shown after finalizing a problem ("Next from AIME 10+", "Unfinished", "Review"). */
        footerCaption?: string | null;
        /** Primary CTA label when finalized ("Next", "Return", "Finish"). */
        nextLabel?: string;
        onBack: () => void;
        onReport: () => void;
        onForward: () => void;
        onSkip: () => void;
        onAnother?: () => void;
        hideRatingFeedback?: boolean;
        onJumpToLatest: () => void;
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
        }),
    );

    const portraitQuery = new MediaQuery("(orientation: portrait)", false);
    const mobileQuery = new MediaQuery("(max-width: 767px)", false);
    let isMobilePortrait = $derived(
        deviceDetails.isMobile && portraitQuery.current,
    );
    // While the trainer bar is up, the app shell drops its mobile bottom nav.
    onMount(() => shell.suppressMobileNav());
</script>

<footer
    class={cn(
        "sticky bottom-0 z-30 grid min-h-15 md:min-h-14 w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-t border-border/60 bg-background px-4 py-2.5 md:py-2",
        isMobilePortrait && "pb-[calc(0.375rem+var(--safe-area-bottom))]",
        coachMode && coachExpanded && mobileQuery.current && "hidden",
    )}
>
    <div class="flex min-w-0 items-center gap-1 justify-self-start">
        {#if view.showBack}
            <Button
                variant="ghost"
                disabled={view.backDisabled}
                onclick={onBack}
                aria-label="Previous problem"
                title="Previous problem"
                class="h-10 md:h-9 px-2.5 md:px-2 text-sm md:text-xs font-normal text-muted-foreground hover:text-foreground [&_svg]:size-4.5 md:[&_svg]:size-4 disabled:opacity-30"
            >
                <Icon name="arrow_back" fontsize={19} />
            </Button>
        {/if}

        {#if view.mode !== "test" && !view.compact && (canGoForward || (view.showForward && !submitted))}
            <Button
                variant="ghost"
                onclick={canGoForward ? onForward : isLatest ? (onAnother ?? onSkip) : onForward}
                aria-label={canGoForward ? "Next problem" : isLatest ? "Skip and keep work" : "Next problem"}
                title={canGoForward ? "Next problem" : isLatest ? "Skip and keep work" : "Next problem"}
                class="h-10 md:h-9 gap-1.5 px-2.5 text-sm md:text-xs font-medium text-muted-foreground hover:text-foreground disabled:opacity-30"
            >
                <Icon name={canGoForward ? "arrow_forward" : isLatest ? "skip_next" : "arrow_forward"} fontsize={19} />
                {#if !canGoForward && isLatest}
                    <span class="hidden sm:inline">Skip</span>
                {/if}
            </Button>
        {/if}

        {#if answerContributionAvailable}
            <Button
                variant="ghost"
                onclick={onReport}
                aria-label="Report problem or suggest an answer"
                title="Report problem or suggest an answer"
                class={cn(
                    "h-10 md:h-9 px-2.5 md:px-2 text-sm md:text-xs font-normal text-muted-foreground hover:text-foreground [&_svg]:size-4.5 md:[&_svg]:size-4 disabled:opacity-30",
                    submitted && "text-unsure hover:text-unsure",
                )}
                style="--attention-color: var(--color-unsure)"
            >
                <span class:report-attention-icon={submitted} class="flex">
                    <Icon name="report" fontsize={19} />
                </span>
            </Button>
        {/if}
    </div>

    <div class="flex min-w-0 items-center justify-center">
        {#if coachAvailable && view.mode !== "test"}
            <div
                class="inline-flex items-center gap-0.5 rounded-xl md:rounded-lg bg-muted p-1 md:p-0.5"
                role="tablist"
                aria-label="Solver mode"
            >
                <button
                    type="button"
                    role="tab"
                    disabled={paused}
                    aria-selected={!coachMode}
                    onclick={() => {
                        if (coachMode) onToggleCoach?.();
                    }}
                    class={cn(
                        "min-h-8 md:min-h-[var(--density-control-xs-h,0px)] rounded-lg md:rounded-md px-3.5 md:px-2.5 py-1.5 text-sm md:text-[var(--density-text-xs,0.75rem)] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50",
                        !coachMode
                            ? "bg-surface-container-lowest text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                    )}
                >
                    {submitted ? "Problem" : "Answer"}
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
                        "inline-flex min-h-8 md:min-h-[var(--density-control-xs-h,0px)] items-center gap-1.5 md:gap-1 rounded-lg md:rounded-md px-3.5 md:px-2.5 py-1.5 text-sm md:text-[var(--density-text-xs,0.75rem)] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50",
                        coachMode
                            ? "bg-surface-container-lowest text-foreground shadow-xs"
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

    <div class="col-start-3 flex min-w-0 items-center gap-2 justify-self-end">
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
        {:else if view.mode === "historical"}
            <Button
                variant="outline"
                onclick={onJumpToLatest}
                class="h-10 md:h-[var(--density-control-h,2.25rem)] gap-1.5 rounded-xl md:rounded-lg px-4 py-2 text-sm md:text-[var(--density-text-xs,0.75rem)] font-semibold"
            >
                Latest
                <Icon name="last_page" />
            </Button>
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
                onclick={onLoadProblem}
                class="h-10 md:h-[var(--density-control-h,2.25rem)] shrink-0 gap-1.5 rounded-xl md:rounded-lg px-4 py-2 text-sm md:text-[var(--density-text-xs,0.75rem)] font-semibold"
            >
                <span>{nextLabel}</span>
                <Icon name="arrow_forward" />
            </Button>
        {:else if !coachMode}
            {#if isLatest && hasAnswer && triesUsed > 0 && triesPerProblem > 1}
                <span
                    class="whitespace-nowrap text-[11px] text-muted-foreground tabular-nums"
                    title="Attempts remaining on this problem"
                >
                    {triesRemaining}
                    {triesRemaining === 1 ? "try" : "tries"} left
                </span>
            {/if}

            <Button
                variant="primary"
                disabled={cannotSubmit}
                onclick={onSubmitAnswer}
                class="h-10 md:h-[var(--density-control-h,2.25rem)] shrink-0 rounded-xl md:rounded-lg px-5 md:px-4 py-2 text-sm md:text-[var(--density-text-xs,0.75rem)] font-semibold"
            >
                Submit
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
