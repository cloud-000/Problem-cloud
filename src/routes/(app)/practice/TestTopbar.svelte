<script lang="ts">
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import {
        DropdownMenu,
        type DropdownOption,
    } from "#lib/components/dropdown-menu/index.js";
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
        problemVisible,
        loading,
        allowPause,
        paused,
        autoPaused = false,
        focusModeActive,
        showWhiteboard,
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
        problemVisible: boolean;
        loading: boolean;
        allowPause: boolean;
        paused: boolean;
        autoPaused?: boolean;
        focusModeActive: boolean;
        showWhiteboard: boolean;
        moreOptions: DropdownOption[];
        onToggleWhiteboard: () => void;
        onTogglePause: () => void;
    } = $props();

    const iconClass = "size-[1em] shrink-0 leading-none";

    let resolvedBackHref = $derived(backHref === "practice" ? "tests" : backHref);
    let clockMs = $derived(
        !showTestClock
            ? segmentRemainingMs
            : timeLimitSeconds == null
              ? totalElapsedMs
              : remainingMs,
    );
    let clockIsRemaining = $derived(timeLimitSeconds != null || !showTestClock);
    let clockLabel = $derived(
        showTestClock
            ? timeLimitSeconds == null
                ? "Test elapsed time"
                : "Test time remaining"
            : "Segment time remaining",
    );
    let clockLow = $derived(
        clockIsRemaining && clockMs != null && clockMs <= 60_000,
    );
    let showClock = $derived(
        !testFinished && (loading || problemVisible) && historyLength > 0,
    );
    let canTogglePause = $derived(
        allowPause && problemVisible && !loading && !testFinished,
    );
</script>

<TopbarRegister left={contextLeft} right={contextRight} />

{#snippet contextLeft()}
    <div class="flex min-w-0 flex-1 items-center gap-1 sm:gap-3">
        <a
            href={resolve(resolvedBackHref as "")}
            class="inline-flex size-10 md:size-9 shrink-0 items-center justify-center rounded-lg md:rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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
                class="inline-flex h-9 shrink-0 items-center rounded-md px-2 type-caption text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                aria-label={`View all problems. Problem ${historyIndex + 1} of ${historyLength}`}
                title="View all problems"
            >
                <span class="hidden sm:inline">Problem&nbsp;</span>{historyIndex + 1} of {historyLength}
            </button>
        {/if}
    </div>
{/snippet}

{#snippet contextRight()}
    <div class="flex shrink-0 items-center gap-0.5 sm:gap-1">
        {#if showClock}
            <TrainerClockButton
                {clockMs}
                {clockLabel}
                {clockLow}
                {canTogglePause}
                {paused}
                {autoPaused}
                {onTogglePause}
            />
        {/if}

        {#if problemVisible && !testFinished}
            <Button
                variant="ghost"
                size="icon-sm"
                class={cn(
                    "size-10 md:size-9 text-muted-foreground hover:text-foreground",
                    showWhiteboard && "bg-primary-soft text-primary-soft-foreground",
                )}
                onclick={onToggleWhiteboard}
                disabled={paused}
                aria-expanded={showWhiteboard}
                aria-label="Scratchpad"
                title={paused ? "Scratchpad is unavailable while paused" : "Scratchpad"}
            >
                <Icon name="draw" fontsize={20} class={iconClass} fill={showWhiteboard} />
            </Button>
        {/if}

        <DropdownMenu options={moreOptions}>
            <Button
                variant="ghost"
                size="icon-sm"
                class="size-10 md:size-9 text-muted-foreground hover:text-foreground"
                aria-label="More Test options"
                title="Options"
            >
                <Icon name="more_horiz" fontsize={20} class={iconClass} />
            </Button>
        </DropdownMenu>
    </div>
{/snippet}
