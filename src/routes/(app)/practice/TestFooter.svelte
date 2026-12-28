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
        segmented = false,
        canSegmentForward = false,
        lastSegment = true,
        segmentUnitLabel = null,
        revealMode = false,
        segmentRevealed = false,
        submittingTest,
        answerContributionAvailable,
        onBack,
        onForward,
        onReport,
        onAdvanceSegment,
        onSubmitTest,
    }: {
        isLatest: boolean;
        submitted: boolean;
        paused: boolean;
        focusModeActive: boolean;
        canGoBack: boolean;
        segmented?: boolean;
        canSegmentForward?: boolean;
        lastSegment?: boolean;
        segmentUnitLabel?: string | null;
        revealMode?: boolean;
        segmentRevealed?: boolean;
        submittingTest: boolean;
        answerContributionAvailable: boolean;
        onBack: () => void;
        onForward: () => void;
        onReport: () => void;
        onAdvanceSegment?: () => void;
        onSubmitTest: () => void;
    } = $props();

    let view = $derived(
        deriveFooterViewState({
            gradeImmediately: false,
            isLatest,
            submitted,
            paused,
            focusMode: focusModeActive,
            canGoBack,
        }),
    );

    const navigationClass =
        "h-10 w-10 md:h-8 md:w-8 px-0 text-sm font-normal text-muted-foreground hover:text-foreground [&_svg]:size-4.5 md:[&_svg]:size-4 disabled:opacity-30";
    const primaryCtaClass =
        "h-10 md:h-[var(--density-control-h,2.25rem)] gap-1.5 rounded-md px-4 text-sm md:text-[length:var(--density-text-sm,0.875rem)] font-semibold";
    const portraitQuery = new MediaQuery("(orientation: portrait)", false);
    let isMobilePortrait = $derived(deviceDetails.isMobile && portraitQuery.current);
    onMount(() => shell.suppressMobileNav());
</script>

<footer
    class={cn(
        "sticky bottom-0 z-30 flex w-full shrink-0 flex-wrap min-h-14 items-center gap-1 md:gap-2 border-t border-border/70 bg-background/95 backdrop-blur-sm px-2 min-[360px]:px-4 py-2",
        isMobilePortrait && "pb-[calc(0.375rem+var(--safe-area-bottom))]",
    )}
>
    <div class="flex flex-1 items-center md:gap-1">
        {#if view.showBack}
            <Button
                variant="ghost"
                disabled={view.backDisabled}
                onclick={onBack}
                aria-label="Previous problem"
                title="Previous problem"
                class={navigationClass}
            >
                <Icon name="arrow_back" fontsize={19} />
            </Button>
        {/if}

        {#if answerContributionAvailable}
            <Button
                variant="ghost"
                onclick={onReport}
                aria-label="Report problem or suggest an answer"
                title="Report problem or suggest an answer"
                class={navigationClass}
            >
                <Icon name="report" fontsize={19} />
            </Button>
        {/if}
    </div>

    <div class="flex flex-1 items-center justify-end gap-1 md:gap-2">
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
                    class={primaryCtaClass}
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
                    class={primaryCtaClass}
                >
                    <Icon name="done_all" />
                    Submit test
                </Button>
            {:else}
                <Button
                    variant="primary"
                    onclick={() => onAdvanceSegment?.()}
                    disabled={submittingTest || paused}
                    class={primaryCtaClass}
                >
                    {#if segmentUnitLabel}
                        Submit {segmentUnitLabel}
                    {:else}
                        Submit &amp; continue
                    {/if}
                    <Icon name="arrow_forward" />
                </Button>
            {/if}
        {:else if !isLatest}
            <Button variant="primary" onclick={onForward} disabled={paused} class={primaryCtaClass}>
                Next problem
                <Icon name="arrow_forward" />
            </Button>
        {:else}
            <Button
                variant="primary"
                onclick={onSubmitTest}
                disabled={submittingTest || paused}
                class={primaryCtaClass}
            >
                <Icon name="done_all" />
                Submit test
            </Button>
        {/if}
    </div>
</footer>
