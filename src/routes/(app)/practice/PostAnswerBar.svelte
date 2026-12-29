<script lang="ts" module>
    export type SteerDirection = "easier" | "similar" | "harder";

    export type SteerOption = {
        id: SteerDirection;
        label: string;
        enabled: boolean;
    };
</script>

<script lang="ts">
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { TagPill } from "#lib/components/tags/index.js";
    import { DEFAULT_REQUEUE_DAYS, REQUEUE_PRESET_DAYS } from "#lib/debrief.js";
    import {
        difficultyAnchorFromElo,
        formatDifficultyBadgeFromElo,
        formatDifficultyFromElo,
    } from "#lib/difficulty-scale.js";
    import { ratingIsProvisional, type ProblemRating } from "#lib/library.js";
    import { tagLabel } from "#lib/tags.js";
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
        problemRating = null,
        canReview,
        inReview,
        reviewLabel = null,
        reviewDays = null,
        suggestSlowRequeue = false,
        isPastAttempt = false,
        reviewSaving = false,
        onSelectReviewDays,
        hasSolutions = false,
        solutionOpen = false,
        onToggleSolution,
        hasNote = false,
        noteOpen = false,
        onToggleNote,
        steerOptions = [],
        onSteer,
        tags = [],
    }: {
        correct: boolean | null;
        gaveUp?: boolean;
        isRetry?: boolean;
        assisted?: boolean;
        triesUsed: number;
        hintsUsed: number;
        elapsedMs: number;
        answerLabel?: string | null;
        problemRating?: ProblemRating | null;
        canReview: boolean;
        inReview: boolean;
        reviewLabel?: string | null;
        reviewDays?: number | null;
        suggestSlowRequeue?: boolean;
        isPastAttempt?: boolean;
        reviewSaving?: boolean;
        onSelectReviewDays?: (days: number | null) => void;
        hasSolutions?: boolean;
        solutionOpen?: boolean;
        onToggleSolution?: () => void;
        hasNote?: boolean;
        noteOpen?: boolean;
        onToggleNote?: () => void;
        steerOptions?: readonly SteerOption[];
        onSteer?: (direction: SteerDirection) => void;
        tags?: readonly string[];
    } = $props();

    let scheduleMenuOpen = $state(false);
    let scheduleContainer = $state<HTMLDivElement | null>(null);

    function handleWindowPointerdown(event: PointerEvent) {
        if (scheduleMenuOpen && scheduleContainer && !scheduleContainer.contains(event.target as Node)) {
            scheduleMenuOpen = false;
        }
    }

    function handleWindowKeydown(event: KeyboardEvent) {
        if (scheduleMenuOpen && event.key === "Escape") {
            event.preventDefault();
            scheduleMenuOpen = false;
        }
    }

    function pickSchedule(days: number | null) {
        scheduleMenuOpen = false;
        onSelectReviewDays?.(days);
    }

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

    let statusMeta = $derived.by(() => {
        if (gaveUp) {
            return {
                icon: "book_5",
                fill: false,
                tone: "text-foreground",
                border: "border-border",
            };
        }
        if (correct === true) {
            return {
                icon: "check_circle",
                fill: true,
                tone: "text-correct",
                border: "border-correct/30",
            };
        }
        if (correct === false) {
            return {
                icon: "cancel",
                fill: true,
                tone: "text-destructive",
                border: "border-destructive/30",
            };
        }
        return {
            icon: "check_circle",
            fill: false,
            tone: "text-muted-foreground",
            border: "border-border",
        };
    });

    let showSteer = $derived(Boolean(onSteer) && steerOptions.some((option) => option.enabled));
    let difficultyBadge = $derived(problemRating ? formatDifficultyBadgeFromElo(problemRating.rating) : null);
    let difficultyTooltip = $derived.by(() => {
        if (!problemRating) return "";
        const level = formatDifficultyFromElo(problemRating.rating);
        const anchor = difficultyAnchorFromElo(problemRating.rating);
        const provisional = ratingIsProvisional(problemRating);
        return `Difficulty ${level}/10${anchor ? ` (${anchor})` : ""}${provisional ? " · provisional" : ""}`;
    });
</script>

<svelte:window onpointerdown={handleWindowPointerdown} onkeydown={handleWindowKeydown} />

<section
    aria-label="Attempt outcome"
    class={cn(
        "flex w-full max-w-[48rem] flex-col gap-3 rounded-lg border bg-surface-container-lowest px-4 py-3 shadow-xs",
        statusMeta.border,
    )}
>
    <!-- Row 1: Outcome summary + primary reflection actions -->
    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1" role="status">
            <span class={cn("inline-flex items-center gap-1.5 text-[15px] md:text-sm font-semibold", statusMeta.tone)}>
                <Icon name={statusMeta.icon} fill={statusMeta.fill} fontsize={18} class="shrink-0" />
                <span>{statusText}</span>
            </span>
            <span class="font-mono text-[13px] md:text-xs tabular-nums text-muted-foreground">
                {#if answerLabel}
                    <span class="font-medium text-foreground/85">
                        {gaveUp ? `Answer ${answerLabel}` : answerLabel}
                    </span>
                    <span class="mx-1 text-border">·</span>
                {/if}
                {formatElapsed(elapsedMs)}
                {#if difficultyBadge}
                    <span class="mx-1 text-border">·</span>
                    <span title={difficultyTooltip}>{difficultyBadge}</span>
                {/if}
            </span>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
            {#if !showSteer && hasSolutions && onToggleSolution}
                <Button
                    variant={solutionOpen ? "soft" : "outline"}
                    size="sm"
                    class="h-9 md:h-8 gap-1.5 px-2.5 text-[13px]"
                    aria-expanded={solutionOpen}
                    onclick={onToggleSolution}
                >
                    <Icon name="book_5" fontsize={16} class="shrink-0" />
                    <span>{solutionOpen ? "Hide solution" : "See solution"}</span>
                </Button>
            {/if}

            {#if isPastAttempt}
                <span class="rounded-sm bg-surface-container-low px-2 py-0.5 text-xs font-medium text-muted-foreground">
                    Past attempt
                </span>
            {:else if canReview}
                <div bind:this={scheduleContainer} class="relative">
                    {#if inReview}
                        <Button
                            variant="soft"
                            size="sm"
                            class="h-9 md:h-8 gap-1 px-2.5 text-[13px]"
                            aria-haspopup="menu"
                            aria-expanded={scheduleMenuOpen}
                            disabled={reviewSaving}
                            onclick={() => (scheduleMenuOpen = !scheduleMenuOpen)}
                        >
                            <Icon name="check" fontsize={15} class="shrink-0" />
                            <span>{reviewLabel ?? `Re-solve in ${DEFAULT_REQUEUE_DAYS}d`}</span>
                            <Icon name="keyboard_arrow_down" fontsize={15} class="shrink-0 opacity-75" />
                        </Button>
                    {:else if suggestSlowRequeue}
                        <Button
                            variant="outline"
                            size="sm"
                            class="h-9 md:h-8 gap-1.5 border-unsure/45 bg-unsure-container/35 px-2.5 text-[13px] text-foreground hover:bg-unsure-container/60"
                            disabled={reviewSaving}
                            onclick={() => pickSchedule(DEFAULT_REQUEUE_DAYS)}
                            title="Solved slower than target pace — click to queue a blind re-solve"
                        >
                            <Icon name="schedule" fontsize={15} class="shrink-0 text-unsure" />
                            <span>Slow · Re-solve in {DEFAULT_REQUEUE_DAYS}d?</span>
                        </Button>
                    {:else}
                        <Button
                            variant="ghost"
                            size="sm"
                            class="h-9 md:h-8 gap-1.5 px-2.5 text-[13px] text-muted-foreground hover:text-foreground"
                            disabled={reviewSaving}
                            onclick={() => pickSchedule(DEFAULT_REQUEUE_DAYS)}
                        >
                            <Icon name="schedule" fontsize={15} class="shrink-0" />
                            <span>Add to review</span>
                        </Button>
                    {/if}

                    {#if scheduleMenuOpen}
                        <div
                            role="menu"
                            aria-label="Blind re-solve cooldown"
                            class="absolute right-0 bottom-full z-50 mb-1.5 flex items-center gap-0.5 rounded-lg border border-border bg-surface-container-lowest p-1 shadow-lg"
                        >
                            <button
                                type="button"
                                role="menuitemradio"
                                aria-checked={!inReview}
                                onclick={() => pickSchedule(null)}
                                class={cn(
                                    "select-none rounded-md px-2 py-1 text-xs font-medium transition-colors",
                                    !inReview
                                        ? "bg-primary-soft text-primary-soft-foreground"
                                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                                )}
                            >
                                Off
                            </button>
                            {#each REQUEUE_PRESET_DAYS as days (days)}
                                <button
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={reviewDays === days}
                                    onclick={() => pickSchedule(days)}
                                    class={cn(
                                        "select-none rounded-md px-2 py-1 font-mono text-xs font-medium transition-colors",
                                        reviewDays === days
                                            ? "bg-primary-soft text-primary-soft-foreground"
                                            : "text-muted-foreground hover:bg-muted hover:text-foreground",
                                    )}
                                >
                                    {days}d
                                </button>
                            {/each}
                        </div>
                    {/if}
                </div>
            {/if}

            {#if onToggleNote}
                <Button
                    variant="ghost"
                    size="sm"
                    class={cn(
                        "h-9 md:h-8 gap-1.5 px-2.5 text-[13px] text-muted-foreground hover:text-foreground",
                        noteOpen && "bg-muted text-foreground",
                    )}
                    aria-pressed={noteOpen}
                    onclick={onToggleNote}
                >
                    <Icon name="edit" fontsize={15} class="shrink-0" />
                    <span>{noteOpen ? "Hide note" : hasNote ? "Edit note" : "Note"}</span>
                </Button>
            {/if}
        </div>
    </div>

    <!-- Row 2: Solution toggle + Next difficulty steering (only when steering is active) -->
    {#if showSteer}
        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border/60 pt-2.5">
            <div>
                {#if hasSolutions && onToggleSolution}
                    <Button
                        variant={solutionOpen ? "soft" : "outline"}
                        size="sm"
                        class="h-9 md:h-8 gap-1.5 px-3 text-[13px]"
                        aria-expanded={solutionOpen}
                        onclick={onToggleSolution}
                    >
                        <Icon name="book_5" fontsize={16} class="shrink-0" />
                        <span>{solutionOpen ? "Hide solution" : "See solution"}</span>
                    </Button>
                {/if}
            </div>

            <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-xs font-medium text-muted-foreground">Try next:</span>
                <div class="inline-flex flex-wrap items-center gap-1" role="group" aria-label="Load next problem">
                    {#each steerOptions as option (option.id)}
                        {const tooltip = $derived(
                            option.id === "easier"
                                ? "Load an easier problem immediately"
                                : option.id === "harder"
                                  ? "Load a harder problem immediately"
                                  : "Load a similar problem immediately",
                        )}
                        <button
                            type="button"
                            disabled={!option.enabled}
                            title={tooltip}
                            onclick={() => onSteer?.(option.id)}
                            class="inline-flex h-8 md:h-7 select-none items-center justify-center gap-1 rounded-full border border-border/80 bg-surface-container-low px-2.5 text-[13px] md:text-xs font-medium text-foreground/85 transition-colors hover:border-primary/40 hover:bg-primary-soft/65 hover:text-primary-soft-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-40"
                        >
                            <span>{option.label}</span>
                            <Icon name="arrow_forward" fontsize={13} class="shrink-0 opacity-65" aria-hidden="true" />
                        </button>
                    {/each}
                </div>
            </div>
        </div>
    {/if}

    <!-- Row 3: Auto-revealed problem technique tags (hidden until answered/revealed) -->
    {#if tags.length > 0}
        <div class="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5">
            <span class="mr-0.5 text-[11px] font-medium text-muted-foreground">Tags</span>
            {#each tags as slug (slug)}
                <TagPill
                    tag={slug}
                    size="xs"
                    href={resolve(`library?tag=${encodeURIComponent(slug)}` as `library?${string}`)}
                    title={`Explore ${tagLabel(slug)} problems in Library`}
                />
            {/each}
        </div>
    {/if}
</section>
