<script lang="ts">
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { DropdownMenu, type DropdownOption } from "#lib/components/dropdown-menu/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { TopbarRegister } from "#lib/components/topbar/index.js";
    import { cn } from "#lib/utils.js";
    import TrainerClockButton from "./TrainerClockButton.svelte";

    let {
        sessionName,
        backHref = "tests",
        testFinished,
        historyIndex,
        historyLength,
        onOpenOverview,
        showTestClock = true,
        timeLimitSeconds,
        remainingMs,
        totalElapsedMs,
        segmentRemainingMs = null,
        segmentLabel = null,
        segmentClockLabel = null,
        problemVisible,
        loading,
        allowPause,
        paused,
        autoPaused = false,
        focusModeActive,
        showWhiteboard,
        flagged = false,
        onToggleFlag,
        moreOptions,
        onToggleWhiteboard,
        onTogglePause,
    }: {
        sessionName: string | null;
        backHref?: "practice" | "offline" | "tests";
        testFinished: boolean;
        historyIndex: number;
        historyLength: number;
        onOpenOverview?: () => void;
        showTestClock?: boolean;
        timeLimitSeconds: number | null;
        remainingMs: number | null;
        totalElapsedMs: number;
        segmentRemainingMs?: number | null;
        segmentLabel?: string | null;
        segmentClockLabel?: string | null;
        problemVisible: boolean;
        loading: boolean;
        allowPause: boolean;
        paused: boolean;
        autoPaused?: boolean;
        focusModeActive: boolean;
        showWhiteboard: boolean;
        flagged?: boolean;
        onToggleFlag?: () => void;
        moreOptions: DropdownOption[];
        onToggleWhiteboard: () => void;
        onTogglePause: () => void;
    } = $props();

    const iconClass = "size-[1em] shrink-0 leading-none";

    let resolvedBackHref = $derived(backHref === "practice" ? "tests" : backHref);
    let clockMs = $derived(
        !showTestClock ? segmentRemainingMs : timeLimitSeconds == null ? totalElapsedMs : remainingMs,
    );
    let clockIsRemaining = $derived(timeLimitSeconds != null || !showTestClock);
    let clockLabel = $derived(
        showTestClock
            ? timeLimitSeconds == null
                ? "Test elapsed time"
                : "Test time remaining"
            : (segmentClockLabel ?? "Segment time remaining"),
    );
    let clockLow = $derived(clockIsRemaining && clockMs != null && clockMs <= 60_000);
    let showClock = $derived(!testFinished && (loading || problemVisible) && historyLength > 0);
    let canTogglePause = $derived(allowPause && problemVisible && !loading && !testFinished);
</script>

<TopbarRegister left={contextLeft} right={contextRight} />

{#snippet contextLeft()}
    <div class="flex min-w-0 flex-1 items-center gap-1 sm:gap-3">
        <a
            href={resolve(resolvedBackHref as "")}
            class="inline-flex size-10 md:size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label={resolvedBackHref === "tests" ? "Back to Tests" : "Back"}
            title={resolvedBackHref === "tests" ? "Back to Tests" : "Back"}
        >
            <Icon name="arrow_back" fontsize={20} class={iconClass} />
        </a>

        {#if !focusModeActive && sessionName}
            <span class="min-w-0 flex-1 truncate type-caption font-medium text-foreground sm:type-secondary">
                {sessionName}
            </span>
        {/if}

        {#if !testFinished && historyLength > 0}
            <button
                type="button"
                onclick={onOpenOverview}
                class="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-surface-container-low px-2.5 text-[13px] font-medium text-foreground shadow-2xs transition-colors hover:border-input hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                aria-label={`Open problem list and submit. Problem ${historyIndex + 1} of ${historyLength}`}
                title="Open problem list & submit"
            >
                <span class="tabular-nums">
                    <span class="hidden sm:inline">Problem&nbsp;</span>{historyIndex + 1} of {historyLength}
                </span>
                <Icon name="keyboard_arrow_down" fontsize={16} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if !testFinished && segmentLabel}
            <span
                class="inline-flex h-7 shrink-0 items-center rounded-md border border-border/70 bg-surface-container-low px-1.5 sm:px-2 text-xs font-medium text-muted-foreground tabular-nums"
            >
                {segmentLabel}
            </span>
        {/if}
    </div>
{/snippet}

{#snippet contextRight()}
    <div class="flex shrink-0 items-center gap-0.5 sm:gap-1">
        {#if showClock}
            <TrainerClockButton
                {clockMs}
                {clockLabel}
                mode="test"
                {clockLow}
                {canTogglePause}
                {paused}
                {autoPaused}
                {onTogglePause}
            />
        {/if}

        {#if problemVisible && !testFinished && onToggleFlag}
            <button
                type="button"
                onclick={onToggleFlag}
                disabled={paused}
                aria-pressed={flagged}
                aria-label={flagged ? "Unflag problem" : "Flag problem for review"}
                title={flagged ? "Flagged for review — click to unflag (F)" : "Flag problem for review (F)"}
                class={cn(
                    "inline-flex h-10 md:h-8 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-40",
                    flagged
                        ? "border border-unsure/45 bg-unsure-container/65 text-on-unsure-container hover:bg-unsure-container"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
            >
                <Icon name="flag" fontsize={17} fill={flagged} class={cn("shrink-0", flagged && "text-unsure")} />
                {#if flagged}
                    <span class="hidden sm:inline">Flagged</span>
                {/if}
            </button>
        {/if}

        {#if problemVisible && !testFinished}
            <Button
                variant="ghost"
                size="icon-sm"
                class={cn(
                    "size-10 md:size-8 text-muted-foreground hover:text-foreground",
                    showWhiteboard && "bg-primary-soft text-primary-soft-foreground",
                )}
                onclick={onToggleWhiteboard}
                disabled={paused}
                aria-expanded={showWhiteboard}
                aria-label="Scratchpad"
                title={paused ? "Scratchpad is unavailable while paused" : "Scratchpad"}
            >
                <Icon name="draw" fontsize={19} class={iconClass} fill={showWhiteboard} />
            </Button>
        {/if}

        <DropdownMenu options={moreOptions}>
            <Button
                variant="ghost"
                size="icon-sm"
                class="size-10 md:size-8 text-muted-foreground hover:text-foreground"
                aria-label="More Test options"
                title="Options"
            >
                <Icon name="more_horiz" fontsize={19} class={iconClass} />
            </Button>
        </DropdownMenu>
    </div>
{/snippet}
