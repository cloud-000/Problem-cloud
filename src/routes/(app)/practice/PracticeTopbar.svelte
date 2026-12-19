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
    import { cn } from "#lib/utils.js";
    import TrainerClockButton from "./TrainerClockButton.svelte";

    export type PracticeOverlayHeader = {
        title: string;
        badge?: string | null;
        backLabel: string;
        onBack: () => void;
    };

    let {
        sessionName,
        backHref = "practice",
        onOpenSwitcher,
        onOpenSessionSettings,
        onOpenProblems,
        onOpenReview,
        onOpenMore,
        dueCount = 0,
        overlayMode = null,
        showTimer = true,
        problemVisible,
        loading,
        allowPause,
        submitted,
        paused,
        autoPaused = false,
        elapsedMs,
        problemRemainingMs = null,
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
        fallbackMoreOptions = [],
        onToggleWhiteboard,
        onTogglePause,
    }: {
        sessionName: string | null;
        backHref?: "practice" | "offline";
        onOpenSwitcher?: (anchor: HTMLElement | null) => void;
        onOpenSessionSettings?: (anchor: HTMLElement | null) => void;
        onOpenProblems?: (anchor: HTMLElement | null) => void;
        onOpenReview?: (anchor: HTMLElement | null) => void;
        onOpenMore?: (anchor: HTMLElement | null) => void;
        dueCount?: number;
        overlayMode?: PracticeOverlayHeader | null;
        showTimer?: boolean;
        problemVisible: boolean;
        loading: boolean;
        allowPause: boolean;
        submitted: boolean;
        paused: boolean;
        autoPaused?: boolean;
        elapsedMs: number;
        problemRemainingMs?: number | null;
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
        fallbackMoreOptions?: DropdownOption[];
        onToggleWhiteboard: () => void;
        onTogglePause: () => void;
    } = $props();

    const iconClass = "size-[1em] shrink-0 leading-none";
    const portraitQuery = new MediaQuery("(orientation: portrait)", false);
    let mobileNavHidden = $derived(
        deviceDetails.isMobile && portraitQuery.current && !shell.mobileNavVisible,
    );

    let clockMs = $derived(problemRemainingMs ?? elapsedMs);
    let clockIsRemaining = $derived(problemRemainingMs != null);
    let clockLabel = $derived(
        clockIsRemaining ? "Time remaining on this problem" : "Time on this problem",
    );
    let clockLow = $derived(clockIsRemaining && clockMs <= 10_000);
    let showSoftTarget = $derived(
        !clockIsRemaining &&
            targetPaceSeconds != null &&
            targetPaceSeconds > 0 &&
            !submitted,
    );
    let showClock = $derived(showTimer && !submitted && (loading || problemVisible));
    let canTogglePause = $derived(
        allowPause && problemVisible && !loading && !submitted,
    );
    let showDuePill = $derived(
        !overlayMode && !focusModeActive && dueCount > 0 && Boolean(onOpenReview),
    );
</script>

<TopbarRegister left={contextLeft} right={contextRight} />

{#snippet contextLeft()}
    <div class="flex min-w-0 flex-1 items-center gap-1 sm:gap-3">
        {#if mobileNavHidden && !overlayMode && onOpenSwitcher}
            <Button
                variant="ghost"
                size="icon-sm"
                class="size-10 md:size-8 shrink-0 text-muted-foreground hover:text-foreground"
                onclick={() => shell.openMobileNavSheet()}
                aria-haspopup="dialog"
                aria-expanded={shell.mobileNavSheetOpen}
                aria-label="Open navigation"
                title="Navigation"
            >
                <Icon name="menu" fontsize={22} class={iconClass} />
            </Button>
        {/if}

        {#if overlayMode}
            <button
                type="button"
                onclick={overlayMode.onBack}
                class="inline-flex h-10 md:h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 md:px-2 text-[15px] md:text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
                <Icon name="arrow_back" fontsize={18} />
                <span class="max-w-44 truncate">{overlayMode.backLabel}</span>
            </button>
            {#if overlayMode.badge}
                <span class="rounded-full bg-primary-soft px-2.5 py-0.5 text-xs font-medium text-primary-soft-foreground tabular-nums">
                    {overlayMode.badge}
                </span>
            {/if}
        {:else if onOpenSwitcher}
            {#if !focusModeActive}
                <div class="flex min-w-0 items-center gap-0.5">
                    <button
                        type="button"
                        onclick={(e) => onOpenSwitcher(e.currentTarget)}
                        disabled={loading}
                        aria-haspopup="dialog"
                        aria-label={`Choose practice session · ${sessionName ?? "Practice"}`}
                        class="inline-flex h-10 md:h-8 min-w-0 max-w-64 items-center gap-1.5 rounded-md px-2 text-[15px] md:text-sm font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
                    >
                        <span class="truncate">{sessionName ?? "Practice"}</span>
                        <Icon name="keyboard_arrow_down" fontsize={18} class="shrink-0 text-muted-foreground" />
                    </button>
                    {#if onOpenSessionSettings}
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            class="hidden size-8 shrink-0 text-muted-foreground hover:text-foreground sm:inline-flex"
                            disabled={loading}
                            onclick={(e) => onOpenSessionSettings(e.currentTarget)}
                            aria-haspopup="dialog"
                            aria-label={`Session settings · ${sessionName ?? "Practice"}`}
                            title="Session settings"
                        >
                            <Icon name="tune" fontsize={17} class={iconClass} />
                        </Button>
                    {/if}
                </div>
            {/if}
        {:else}
            <a
                href={resolve(backHref as "")}
                class="inline-flex size-10 md:size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label="Back"
                title="Back"
            >
                <Icon name="arrow_back" fontsize={20} class={iconClass} />
            </a>

            {#if !focusModeActive && sessionName}
                <span class="min-w-0 flex-1 truncate type-caption font-medium text-foreground sm:type-secondary">
                    {sessionName}
                </span>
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
                class="mr-0.5 hidden h-7 shrink-0 items-center gap-1 rounded-full bg-primary-soft px-2.5 text-xs font-medium text-primary-soft-foreground transition-colors hover:bg-primary-soft/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 sm:inline-flex"
                aria-label={`${dueCount} due for review`}
                title="Open due retries"
            >
                <Icon name="schedule" fontsize={14} class="hidden shrink-0 sm:inline-flex" />
                <span class="tabular-nums">{dueCount} due</span>
            </button>
        {/if}

        {#if showClock}
            <TrainerClockButton
                {clockMs}
                {clockLabel}
                {clockLow}
                {paceState}
                {targetPaceSeconds}
                {targetPaceLabel}
                showTarget={showSoftTarget}
                {canTogglePause}
                {paused}
                {autoPaused}
                {onTogglePause}
            />
        {/if}

        {#if showClock || showDuePill}
            <span class="mx-1 hidden h-4 w-px bg-border/60 sm:block" aria-hidden="true"></span>
        {/if}

        {#if problemVisible}
            <Button
                variant="ghost"
                size="icon-sm"
                class={cn(
                    "size-10 md:size-8 text-muted-foreground hover:text-foreground",
                    (showWhiteboard || hasScratchInk) && "text-primary-soft-foreground",
                    showWhiteboard && "bg-primary-soft",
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

        {#if problemVisible && canBookmark && onToggleBookmark}
            <Button
                variant="ghost"
                size="icon-sm"
                class={cn(
                    "hidden size-10 md:size-8 text-muted-foreground hover:text-foreground sm:inline-flex",
                    bookmarked && "text-primary-soft-foreground",
                )}
                onclick={onToggleBookmark}
                disabled={bookmarkBusy}
                aria-pressed={bookmarked}
                aria-label={bookmarked ? "Remove bookmark" : "Bookmark"}
                title={bookmarked ? "Remove bookmark" : "Bookmark"}
            >
                <Icon name="bookmark" fontsize={19} class={iconClass} fill={bookmarked} />
            </Button>
        {/if}

        {#if !overlayMode && !focusModeActive && onOpenProblems}
            <button
                type="button"
                onclick={(e) => onOpenProblems(e.currentTarget)}
                class="hidden h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50 sm:inline-flex"
                aria-label="Session problems"
                title="Problems"
            >
                <Icon name="list" fontsize={18} class="shrink-0" />
                <span class="hidden sm:inline">Problems</span>
            </button>
        {/if}

        {#if onOpenMore}
            <Button
                variant="ghost"
                size="icon-sm"
                class="relative size-10 md:size-8 text-muted-foreground hover:text-foreground"
                onclick={(e) => onOpenMore(e.currentTarget)}
                aria-haspopup="dialog"
                aria-label={showDuePill
                    ? `More Practice options (${dueCount} due for review)`
                    : "More Practice options"}
                title="Options"
            >
                <Icon name="more_horiz" fontsize={19} class={iconClass} />
                {#if showDuePill}
                    <span
                        class="pointer-events-none absolute top-1.5 right-1.5 size-2 rounded-full bg-primary ring-2 ring-background sm:hidden"
                        aria-hidden="true"
                    ></span>
                {/if}
            </Button>
        {:else if !overlayMode}
            <DropdownMenu options={fallbackMoreOptions}>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    class="size-10 md:size-8 text-muted-foreground hover:text-foreground"
                    aria-label="More Practice options"
                    title="Options"
                >
                    <Icon name="more_horiz" fontsize={20} class={iconClass} />
                </Button>
            </DropdownMenu>
        {/if}
    </div>
{/snippet}
