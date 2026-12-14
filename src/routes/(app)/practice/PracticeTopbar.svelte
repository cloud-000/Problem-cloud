<script lang="ts">
    import { resolve } from "$app/paths";
    import { MediaQuery } from "svelte/reactivity";
    import { Button } from "#lib/components/button/index.js";
    import {
        DropdownMenu,
        type DropdownOption,
    } from "#lib/components/dropdown-menu/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { TopbarRegister } from "#lib/components/topbar/index.js";
    import { deviceDetails } from "#lib/mobile.svelte.js";
    import type { PaceState } from "#lib/pacing.js";
    import { shell } from "#lib/state/shell.svelte.js";
    import { cn, formatElapsed } from "#lib/utils.js";

    let {
        sessionName,
        backHref = "practice",
        isTest,
        testFinished,
        historyIndex,
        historyLength,
        onOpenOverview,
        onOpenSwitcher,
        onOpenRecent,
        onOpenReview,
        onOpenMore,
        dueCount = 0,
        passProgress = null,
        onExitPass,
        showTestClock = true,
        showTimer = true,
        timeLimitSeconds,
        remainingMs,
        totalElapsedMs,
        problemVisible,
        loading,
        allowPause,
        submitted,
        isLatest,
        paused,
        autoPaused = false,
        elapsedMs,
        problemRemainingMs = null,
        segmentRemainingMs = null,
        targetPaceSeconds = null,
        targetPaceLabel = null,
        paceState = null,
        focusModeActive,
        showWhiteboard,
        hasScratchInk = false,
        bookmarked = false,
        bookmarkBusy = false,
        canBookmark = false,
        onToggleBookmark,
        coachAvailable: _coachAvailable = false,
        showCoach: _showCoach = false,
        moreOptions,
        onToggleWhiteboard,
        onToggleCoach: _onToggleCoach,
        onTogglePause,
    }: {
        sessionName: string | null;
        backHref?: "practice" | "offline" | "tests";
        isTest: boolean;
        testFinished: boolean;
        historyIndex: number;
        historyLength: number;
        onOpenOverview?: () => void;
        onOpenSwitcher?: (anchor: HTMLElement | null) => void;
        onOpenRecent?: (anchor: HTMLElement | null) => void;
        onOpenReview?: (anchor: HTMLElement | null) => void;
        onOpenMore?: (anchor: HTMLElement | null) => void;
        dueCount?: number;
        passProgress?: { current: number; total: number } | null;
        onExitPass?: () => void;
        showTestClock?: boolean;
        showTimer?: boolean;
        timeLimitSeconds: number | null;
        remainingMs: number | null;
        totalElapsedMs: number;
        problemVisible: boolean;
        loading: boolean;
        allowPause: boolean;
        submitted: boolean;
        isLatest: boolean;
        paused: boolean;
        autoPaused?: boolean;
        elapsedMs: number;
        problemRemainingMs?: number | null;
        segmentRemainingMs?: number | null;
        targetPaceSeconds?: number | null;
        targetPaceLabel?: string | null;
        paceState?: PaceState | null;
        focusModeActive: boolean;
        showWhiteboard: boolean;
        hasScratchInk?: boolean;
        bookmarked?: boolean;
        bookmarkBusy?: boolean;
        canBookmark?: boolean;
        onToggleBookmark?: () => void;
        coachAvailable?: boolean;
        showCoach?: boolean;
        moreOptions: DropdownOption[];
        onToggleWhiteboard: () => void;
        onToggleCoach?: () => void;
        onTogglePause: () => void;
    } = $props();

    const iconClass = "size-[1em] shrink-0 leading-none";
    const portraitQuery = new MediaQuery("(orientation: portrait)", false);
    let mobileNavHidden = $derived(
        deviceDetails.isMobile && portraitQuery.current && !shell.mobileNavVisible,
    );

    let clockMs = $derived.by(() => {
        if (isTest) {
            if (!showTestClock) return segmentRemainingMs;
            return timeLimitSeconds == null ? totalElapsedMs : remainingMs;
        }
        return problemRemainingMs ?? elapsedMs;
    });
    let clockIsRemaining = $derived(
        isTest ? timeLimitSeconds != null || !showTestClock : problemRemainingMs != null,
    );
    let clockLabel = $derived(
        isTest
            ? showTestClock
                ? timeLimitSeconds == null
                    ? "Test elapsed time"
                    : "Test time remaining"
                : "Segment time remaining"
            : problemRemainingMs != null
              ? "Time remaining on this problem"
              : "Time on this problem",
    );
    let clockLow = $derived(
        clockIsRemaining && clockMs != null && clockMs <= (isTest ? 60_000 : 10_000),
    );
    let showSoftTarget = $derived(
        !isTest &&
            !clockIsRemaining &&
            targetPaceSeconds != null &&
            targetPaceSeconds > 0 &&
            !submitted &&
            isLatest,
    );
    let clockTone = $derived(
        clockLow || paceState === "over" || paceState === "slow"
            ? "text-destructive"
            : paceState === "approaching"
              ? "text-unsure"
              : "text-muted-foreground",
    );
    let targetDisplay = $derived(
        showSoftTarget && targetPaceSeconds != null
            ? formatElapsed(targetPaceSeconds * 1000)
            : null,
    );
    let showClock = $derived(
        (isTest || (showTimer && !submitted)) &&
            !testFinished &&
            (loading || problemVisible) &&
            (!isTest || historyLength > 0),
    );
    let canTogglePause = $derived(
        allowPause &&
            problemVisible &&
            !loading &&
            (isTest ? !testFinished : !submitted && isLatest),
    );
    let displayedTime = $derived(clockMs == null ? "--:--" : formatElapsed(clockMs));
    let timerAriaLabel = $derived(
        `${paused || autoPaused ? "Paused" : clockLabel}: ${displayedTime}${canTogglePause ? (paused ? ". Resume practice" : ". Pause practice") : ""}`,
    );

    let resolvedTestBackHref = $derived(
        isTest && backHref === "practice" ? "tests" : backHref,
    );
    let showDuePill = $derived(
        !isTest && !passProgress && !focusModeActive && dueCount > 0 && Boolean(onOpenReview),
    );
</script>

<TopbarRegister left={contextLeft} right={contextRight} />

{#snippet contextLeft()}
    <div class="flex min-w-0 flex-1 items-center gap-1 sm:gap-3">
        {#if mobileNavHidden && !isTest && !passProgress && onOpenSwitcher}
            <Button
                variant="ghost"
                size="icon-sm"
                class="size-10 md:size-9 shrink-0 text-muted-foreground hover:text-foreground"
                onclick={() => shell.openMobileNavSheet()}
                aria-haspopup="dialog"
                aria-expanded={shell.mobileNavSheetOpen}
                aria-label="Open navigation"
                title="Navigation"
            >
                <Icon name="menu" fontsize={22} class={iconClass} />
            </Button>
        {/if}

        {#if passProgress && onExitPass && !isTest}
            <button
                type="button"
                onclick={onExitPass}
                class="inline-flex h-10 md:h-9 shrink-0 items-center gap-1.5 rounded-lg md:rounded-md px-2.5 md:px-2 text-[15px] md:text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <Icon name="arrow_back" fontsize={18} />
                <span class="max-w-36 truncate">{sessionName ?? "Practice"}</span>
            </button>
            <span class="rounded-full bg-primary px-2.5 py-0.5 text-xs font-medium text-primary-foreground tabular-nums">
                Unfinished · {passProgress.current} / {passProgress.total}
            </span>
        {:else if onOpenSwitcher && !isTest}
            {#if !focusModeActive}
                <button
                    type="button"
                    onclick={(e) => onOpenSwitcher(e.currentTarget)}
                    disabled={loading}
                    aria-haspopup="dialog"
                    aria-label={`Choose practice track · ${sessionName ?? "Practice"}`}
                    class="inline-flex h-10 md:h-[var(--density-control-h,2.25rem)] min-w-0 max-w-64 items-center gap-1.5 rounded-lg md:rounded-md px-2.5 md:px-2 text-[15px] md:text-[var(--density-text-sm,0.875rem)] font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                >
                    <span class="truncate">{sessionName ?? "Practice"}</span>
                    <Icon name="keyboard_arrow_down" fontsize={18} class="shrink-0 text-muted-foreground" />
                </button>
            {/if}
        {:else}
            <a
                href={resolve(resolvedTestBackHref as "")}
                class="inline-flex size-10 md:size-9 shrink-0 items-center justify-center rounded-lg md:rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label={resolvedTestBackHref === "tests" ? "Back to Tests" : "Back"}
                title={resolvedTestBackHref === "tests" ? "Back to Tests" : "Back"}
            >
                <Icon name="arrow_back" fontsize={20} class={iconClass} />
            </a>

            {#if !focusModeActive && sessionName}
                <span class="min-w-0 flex-1 truncate type-caption font-medium text-foreground sm:type-secondary">
                    {sessionName}
                </span>
            {/if}

            {#if isTest && !testFinished && historyLength > 0}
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
        {/if}
    </div>
{/snippet}

{#snippet contextRight()}
    <div class="flex shrink-0 items-center gap-0.5 sm:gap-1">
        {#if showDuePill && onOpenReview}
            <button
                type="button"
                onclick={(e) => onOpenReview(e.currentTarget)}
                class="mr-0.5 hidden h-7 shrink-0 items-center gap-1 rounded-full bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 sm:inline-flex"
                aria-label={`${dueCount} due for review`}
                title="Open due retries"
            >
                <Icon name="schedule" fontsize={14} class="hidden shrink-0 sm:inline-flex" />
                <span class="tabular-nums">{dueCount} due</span>
            </button>
        {/if}

        {#if showClock}
            {#if canTogglePause}
                <button
                    type="button"
                    onclick={onTogglePause}
                    class={cn(
                        "inline-flex h-10 md:h-[var(--density-control-h,2.25rem)] shrink-0 items-center gap-1.5 md:gap-1 rounded-lg md:rounded-md px-2 font-mono text-[13px] md:text-[var(--density-text-xs,0.75rem)] font-medium tabular-nums transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                        clockTone,
                        !paused && autoPaused && "opacity-60",
                    )}
                    aria-label={timerAriaLabel}
                    title={paused
                        ? "Resume practice"
                        : autoPaused
                          ? `Timer paused while menu is open · ${displayedTime}`
                          : targetDisplay
                            ? `Pause practice · ${displayedTime} / ${targetDisplay}${targetPaceLabel ? ` (${targetPaceLabel})` : ""}`
                            : `Pause · ${displayedTime}`}
                >
                    <Icon
                        name={paused ? "play_arrow" : "pause"}
                        fontsize={16}
                        class="shrink-0"
                    />
                    <span>
                        {paused ? `Paused · ${displayedTime}` : displayedTime}
                        {#if !paused && targetDisplay}
                            <span class="text-muted-foreground/70"> / {targetDisplay}</span>
                        {/if}
                    </span>
                </button>
            {:else}
                <span
                    class={cn(
                        "inline-flex h-9 shrink-0 items-center px-2 font-mono text-xs tabular-nums",
                        clockTone,
                        !paused && autoPaused && "opacity-60",
                    )}
                    aria-label={timerAriaLabel}
                    title={targetDisplay
                        ? `${clockLabel}: ${displayedTime} / ${targetDisplay}${targetPaceLabel ? ` (${targetPaceLabel})` : ""}`
                        : `${clockLabel}: ${displayedTime}`}
                >
                    {paused ? `Paused · ${displayedTime}` : displayedTime}
                    {#if !paused && targetDisplay}
                        <span class="text-muted-foreground/70">&nbsp;/ {targetDisplay}</span>
                    {/if}
                </span>
            {/if}
        {/if}

        {#if !isTest && (showClock || showDuePill)}
            <span class="mx-1 hidden h-4 w-px bg-border/60 sm:block" aria-hidden="true"></span>
        {/if}

        {#if problemVisible && !testFinished}
            <Button
                variant="ghost"
                size="icon-sm"
                class={cn(
                    "size-10 md:size-9 text-muted-foreground hover:text-foreground",
                    (showWhiteboard || hasScratchInk) && "text-primary-foreground",
                    showWhiteboard && "bg-primary",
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

        {#if !isTest && problemVisible && canBookmark && onToggleBookmark}
            <Button
                variant="ghost"
                size="icon-sm"
                class={cn(
                    "hidden size-10 md:size-9 text-muted-foreground hover:text-foreground sm:inline-flex",
                    bookmarked && "text-primary-foreground",
                )}
                onclick={onToggleBookmark}
                disabled={bookmarkBusy}
                aria-pressed={bookmarked}
                aria-label={bookmarked ? "Remove bookmark" : "Bookmark"}
                title={bookmarked ? "Remove bookmark" : "Bookmark"}
            >
                <Icon name="bookmark" fontsize={20} class={iconClass} fill={bookmarked} />
            </Button>
        {/if}

        {#if !isTest && !focusModeActive && onOpenRecent}
            <button
                type="button"
                onclick={(e) => onOpenRecent(e.currentTarget)}
                class="hidden h-9 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 sm:inline-flex"
                aria-label="Recent problems"
                title="Recent problems"
            >
                <Icon name="history" fontsize={18} class="shrink-0" />
                <span class="hidden sm:inline">Recent</span>
            </button>
        {/if}

        {#if !passProgress}
            {#if onOpenMore && !isTest}
                <Button
                    variant="ghost"
                    size="icon-sm"
                    class="relative size-10 md:size-9 text-muted-foreground hover:text-foreground"
                    onclick={(e) => onOpenMore(e.currentTarget)}
                    aria-haspopup="dialog"
                    aria-label={showDuePill
                        ? `More Practice options (${dueCount} due for review)`
                        : "More Practice options"}
                    title="Options"
                >
                    <Icon name="more_horiz" fontsize={20} class={iconClass} />
                    {#if showDuePill}
                        <span
                            class="pointer-events-none absolute top-2 right-2 size-2 rounded-full bg-primary-foreground ring-2 ring-background sm:hidden"
                            aria-hidden="true"
                        ></span>
                    {/if}
                </Button>
            {:else}
                <DropdownMenu options={moreOptions}>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        class="size-10 md:size-9 text-muted-foreground hover:text-foreground"
                        aria-label="More Practice options"
                        title="Options"
                    >
                        <Icon name="more_horiz" fontsize={20} class={iconClass} />
                    </Button>
                </DropdownMenu>
            {/if}
        {/if}
    </div>
{/snippet}
