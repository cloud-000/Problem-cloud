<script lang="ts" module>
    export type SteerDirection = "easier" | "similar" | "harder";

    export type SteerOption = {
        id: SteerDirection;
        label: string;
        enabled: boolean;
    };
</script>

<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { cn, formatElapsed } from "#lib/utils.js";

    let {
        correct,
        gaveUp = false,
        isRetry = false,
        assisted = false,
        triesUsed,
        hintsUsed,
        elapsedMs,
        answerLabel = null,
        canReview,
        inReview,
        reviewLabel = null,
        isPastAttempt = false,
        reviewSaving = false,
        onToggleReview,
        hasSolutions = false,
        solutionOpen = false,
        onToggleSolution,
        hasNote = false,
        noteOpen = false,
        onToggleNote,
        steerOptions = [],
        onSteer,
    }: {
        correct: boolean | null;
        gaveUp?: boolean;
        isRetry?: boolean;
        assisted?: boolean;
        triesUsed: number;
        hintsUsed: number;
        elapsedMs: number;
        answerLabel?: string | null;
        canReview: boolean;
        inReview: boolean;
        reviewLabel?: string | null;
        isPastAttempt?: boolean;
        reviewSaving?: boolean;
        onToggleReview?: () => void;
        hasSolutions?: boolean;
        solutionOpen?: boolean;
        onToggleSolution?: () => void;
        hasNote?: boolean;
        noteOpen?: boolean;
        onToggleNote?: () => void;
        steerOptions?: readonly SteerOption[];
        onSteer?: (direction: SteerDirection) => void;
    } = $props();

    let statusText = $derived.by(() => {
        if (gaveUp) return "Solution viewed";
        if (correct === true) {
            if (hintsUsed > 0 || assisted) return "Solved with help";
            if (triesUsed > 0) return "Solved on retry";
            return isRetry ? "Solved independently" : "Solved first try";
        }
        if (correct === false) return "Incorrect";
        return "Recorded";
    });

    let statusTone = $derived.by(() => {
        if (gaveUp) return "text-foreground font-semibold";
        if (correct === true) return "text-correct font-semibold";
        if (correct === false) return "text-destructive font-semibold";
        return "text-muted-foreground font-semibold";
    });

    let showSteer = $derived(
        Boolean(onSteer) && steerOptions.some((option) => option.enabled),
    );
</script>

<div
    class="flex w-full max-w-[48rem] flex-col gap-3 md:gap-2.5 border-t border-border/60 pt-3.5 md:pt-3 text-[13px] md:text-xs text-muted-foreground"
>
    <!-- Row 1: Outcome summary + Review / Note controls -->
    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1" role="status">
            <span class={cn("text-[15px] md:text-sm", statusTone)}>{statusText}</span>
            <span class="font-mono text-[13px] md:text-xs tabular-nums text-muted-foreground">
                {#if answerLabel}
                    {gaveUp ? `Answer ${answerLabel}` : answerLabel} ·
                {/if}
                {formatElapsed(elapsedMs)}
            </span>
        </div>

        <div class="flex flex-wrap items-center gap-1">
            {#if isPastAttempt}
                <span class="px-1.5 text-[13px] md:text-xs text-muted-foreground">Past attempt</span>
            {:else if canReview}
                <Button
                    variant="ghost"
                    size="xs"
                    class={cn(
                        "h-9 md:h-7 gap-1.5 md:gap-1 font-medium text-muted-foreground hover:text-foreground",
                        inReview && "text-primary-soft-foreground hover:text-primary-soft-foreground",
                    )}
                    aria-pressed={inReview}
                    disabled={reviewSaving}
                    onclick={() => onToggleReview?.()}
                >
                    {#if inReview}
                        <Icon name="check" fontsize={15} class="shrink-0" />
                        <span>{reviewLabel ?? "Retry tomorrow"}</span>
                    {:else}
                        <span>Add to review</span>
                    {/if}
                </Button>
            {/if}

            {#if onToggleNote}
                <Button
                    variant="ghost"
                    size="xs"
                    class={cn(
                        "h-9 md:h-7 font-medium md:font-normal text-muted-foreground hover:text-foreground",
                        noteOpen && "bg-muted/70 text-foreground",
                    )}
                    onclick={onToggleNote}
                >
                    {noteOpen ? "Hide note" : hasNote ? "Edit note" : "Note"}
                </Button>
            {/if}
        </div>
    </div>

    <!-- Row 2: Solution toggle + one-draw steering -->
    {#if hasSolutions || showSteer}
        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <div>
                {#if hasSolutions && onToggleSolution}
                    <Button
                        variant="ghost"
                        size="xs"
                        class="h-9 md:h-7 gap-1.5 -ml-2 md:-ml-1.5 font-medium text-muted-foreground hover:text-foreground"
                        onclick={onToggleSolution}
                    >
                        <Icon name="book_5" fontsize={16} class="shrink-0" />
                        <span>{solutionOpen ? "Hide solution" : "See solution"}</span>
                    </Button>
                {/if}
            </div>

            {#if showSteer}
                <div
                    class="flex items-center gap-0.5"
                    role="group"
                    aria-label="Next problem difficulty"
                >
                    {#each steerOptions as option (option.id)}
                        <Button
                            variant="ghost"
                            size="xs"
                            class="h-9 md:h-7 font-medium text-muted-foreground hover:text-foreground"
                            disabled={!option.enabled}
                            onclick={() => onSteer?.(option.id)}
                        >
                            {option.label}
                        </Button>
                    {/each}
                </div>
            {/if}
        </div>
    {/if}
</div>
