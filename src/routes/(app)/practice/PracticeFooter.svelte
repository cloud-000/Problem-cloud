<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { cn } from "#lib/utils.js";
    import { deviceDetails } from "#lib/mobile.svelte.js";
    import { shell } from "#lib/state/shell.svelte.js";
    import { MediaQuery } from "svelte/reactivity";
    import { onMount } from "svelte";
    import { deriveFooterViewState } from "./footer-state";

    let {
        isLatest,
        submitted,
        paused,
        focusModeActive,
        canGoBack,
        canGoForward = false,
        showSkip = false,
        hideNavigation = false,
        drawingNext = false,
        cannotSubmit,
        hasAnswer,
        answerContributionAvailable,
        triesUsed,
        triesPerProblem,
        triesRemaining,
        coachAvailable = false,
        coachMode = false,
        coachExpanded = false,
        footerCaption = null,
        nextLabel = "Next",
        onBack,
        onReport,
        onForward,
        onSkip,
        onLoadProblem,
        onSubmitAnswer,
        onToggleCoach,
    }: {
        isLatest: boolean;
        submitted: boolean;
        paused: boolean;
        focusModeActive: boolean;
        canGoBack: boolean;
        canGoForward?: boolean;
        showSkip?: boolean;
        hideNavigation?: boolean;
        drawingNext?: boolean;
        cannotSubmit: boolean;
        hasAnswer: boolean;
        answerContributionAvailable: boolean;
        triesUsed: number;
        triesPerProblem: number;
        triesRemaining: number;
        coachAvailable?: boolean;
        coachMode?: boolean;
        coachExpanded?: boolean;
        footerCaption?: string | null;
        nextLabel?: string;
        onBack: () => void;
        onReport: () => void;
        onForward: () => void;
        onSkip: () => void;
        onLoadProblem: () => void;
        onSubmitAnswer: () => void;
        onToggleCoach?: () => void;
    } = $props();

    let view = $derived(
        deriveFooterViewState({
            gradeImmediately: true,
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
        "h-10 w-10 md:h-8 md:w-8 px-0 text-sm font-normal text-muted-foreground hover:text-foreground [&_svg]:size-4.5 md:[&_svg]:size-4 disabled:opacity-30";
    const portraitQuery = new MediaQuery("(orientation: portrait)", false);
    const mobileQuery = new MediaQuery("(max-width: 767px)", false);
    let isMobilePortrait = $derived(
        deviceDetails.isMobile && portraitQuery.current,
    );
    onMount(() => shell.suppressMobileNav());
</script>

<footer
    class={cn(
        "sticky bottom-0 z-30 flex w-full shrink-0 flex-wrap min-h-14 items-center gap-1 md:gap-2 border-t border-border/70 bg-background/95 backdrop-blur-sm px-2 min-[360px]:px-4 py-2",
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
                    submitted &&
                        "bg-unsure-container/60 text-unsure hover:bg-unsure-container hover:text-unsure",
                )}
            >
                <Icon name="report" fontsize={19} />
            </Button>
        {/if}
    </div>

    <div class={cn("flex items-center justify-center empty:hidden", !coachAvailable && "min-w-0 flex-1")}>
        {#if coachAvailable}
            {@const returnLabel = submitted ? "Problem" : "Answer"}
            <Button
                variant="ghost"
                disabled={paused}
                onclick={onToggleCoach}
                aria-label={coachMode ? returnLabel : "Coach"}
                class="h-10 gap-1.5 rounded-md border border-border/70 bg-surface-container-low px-3 text-sm font-medium md:hidden"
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
                class="isolate hidden grid-cols-2 rounded-lg border border-border/70 bg-surface-container-low p-0.5 md:inline-grid"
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
                        "col-start-1 row-start-1 min-h-8 rounded-md px-3 py-1 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50",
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
                        "col-start-2 row-start-1 inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md px-3 py-1 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50",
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

    <div class="flex flex-1 items-center justify-end gap-1.5 md:gap-2">
        {#if view.mode === "submitted"}
            <Button
                variant="primary"
                disabled={drawingNext}
                onclick={onLoadProblem}
                class="max-sm:grow max-sm:max-w-36 h-10 md:h-[var(--density-control-h,2.25rem)] shrink-0 gap-1.5 rounded-md px-3.5 md:px-4 text-sm md:text-[var(--density-text-sm,0.875rem)] font-semibold"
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
                    class="h-10 min-w-11 md:h-[var(--density-control-h,2.25rem)] shrink-0 gap-1 rounded-md px-2 md:px-3 text-sm md:text-[13px] font-medium text-muted-foreground hover:text-foreground disabled:opacity-30"
                >
                    <Icon name="skip_next" fontsize={18} class="hidden md:inline-flex" />
                    <span>Skip</span>
                </Button>
            {/if}

            {#if attemptsLabel}
                <span class="hidden whitespace-nowrap text-xs text-muted-foreground tabular-nums md:inline">
                    {attemptsLabel}
                </span>
            {/if}

            <Button
                variant="primary"
                disabled={cannotSubmit || drawingNext}
                onclick={onSubmitAnswer}
                class="max-sm:grow max-sm:max-w-36 h-10 md:h-[var(--density-control-h,2.25rem)] shrink-0 flex-col gap-0 rounded-md px-3 md:px-4 text-sm md:text-[var(--density-text-sm,0.875rem)] font-semibold"
            >
                Submit
                {#if attemptsLabel}
                    <span class="text-[11px] leading-3 font-normal opacity-90 tabular-nums md:hidden">
                        {attemptsLabel}
                    </span>
                {/if}
            </Button>
        {/if}
    </div>
</footer>
