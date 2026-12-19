<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import PracticeSheet from "./PracticeSheet.svelte";

    let {
        open = $bindable(false),
        anchorEl = null,
        showTests = true,
        showReview = false,
        dueCount = 0,
        showTimer = true,
        focusMode = false,
        showSkipInFocus = false,
        canBookmark = false,
        bookmarked = false,
        bookmarkBusy = false,
        canReport = false,
        showDebugOption = false,
        debugActive = false,
        onOpenTests,
        onOpenReview,
        onOpenProblems,
        onToggleBookmark,
        onOpenSessionSettings,
        onToggleTimer,
        onOpenPreferences,
        onToggleFocusMode,
        onSkip,
        onReport,
        onToggleDebug,
    }: {
        open?: boolean;
        anchorEl?: HTMLElement | null;
        showTests?: boolean;
        showReview?: boolean;
        dueCount?: number;
        showTimer?: boolean;
        focusMode?: boolean;
        showSkipInFocus?: boolean;
        canBookmark?: boolean;
        bookmarked?: boolean;
        bookmarkBusy?: boolean;
        canReport?: boolean;
        showDebugOption?: boolean;
        debugActive?: boolean;
        onOpenTests?: () => void;
        onOpenReview?: () => void;
        onOpenProblems?: () => void;
        onToggleBookmark?: () => void;
        onOpenSessionSettings?: () => void;
        onToggleTimer?: () => void;
        onOpenPreferences?: () => void;
        onToggleFocusMode?: () => void;
        onSkip?: () => void;
        onReport?: () => void;
        onToggleDebug?: () => void;
    } = $props();

    const rowCls =
        "flex min-h-11 md:min-h-0 w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-[15px] md:text-sm font-medium text-foreground transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-40";

    function run(fn?: () => void) {
        open = false;
        fn?.();
    }
</script>

<PracticeSheet bind:open title="Practice" align="right" {anchorEl} widthPx={268}>
    <div class="flex flex-col gap-0.5">
        {#if showTests && onOpenTests}
            <button type="button" onclick={() => run(onOpenTests)} class={rowCls}>
                <span>Tests</span>
                <Icon name="chevron_right" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if showReview && onOpenReview}
            <button type="button" onclick={() => run(onOpenReview)} class={rowCls}>
                <span>Review</span>
                <span class="flex shrink-0 items-center gap-1.5">
                    {#if dueCount > 0}
                        <span class="rounded-full bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary-soft-foreground tabular-nums">
                            {dueCount} due
                        </span>
                    {/if}
                    <Icon name="chevron_right" fontsize={18} class="shrink-0 text-muted-foreground" />
                </span>
            </button>
        {/if}

        {#if onOpenProblems}
            <button type="button" onclick={() => run(onOpenProblems)} class={rowCls}>
                <span>Problems</span>
                <Icon name="list" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if canBookmark && onToggleBookmark}
            <button
                type="button"
                disabled={bookmarkBusy}
                onclick={() => run(onToggleBookmark)}
                class="{rowCls} sm:hidden"
            >
                <span>{bookmarked ? "Remove bookmark" : "Bookmark"}</span>
                <Icon
                    name="bookmark"
                    fontsize={18}
                    fill={bookmarked}
                    class={bookmarked ? "shrink-0 text-primary-soft-foreground" : "shrink-0 text-muted-foreground"}
                />
            </button>
        {/if}

        <div class="my-1.5 border-t border-border/60"></div>

        {#if onOpenSessionSettings}
            <button type="button" onclick={() => run(onOpenSessionSettings)} class={rowCls}>
                <span>Session settings</span>
                <Icon name="tune" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if onOpenPreferences}
            <button type="button" onclick={() => run(onOpenPreferences)} class={rowCls}>
                <span>Solver preferences</span>
                <Icon name="settings" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if onToggleTimer}
            <button type="button" onclick={() => run(onToggleTimer)} class={rowCls}>
                <span>{showTimer ? "Hide timer" : "Show timer"}</span>
                <Icon name="timer" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if onToggleFocusMode}
            <button type="button" onclick={() => run(onToggleFocusMode)} class={rowCls}>
                <span>{focusMode ? "Exit focus mode" : "Focus mode"}</span>
                <Icon
                    name={focusMode ? "center_focus_strong" : "center_focus_weak"}
                    fontsize={18}
                    fill={focusMode}
                    class="shrink-0 text-muted-foreground"
                />
            </button>
        {/if}

        {#if showSkipInFocus && onSkip}
            <button type="button" onclick={() => run(onSkip)} class={rowCls}>
                <span>Skip problem</span>
                <Icon name="skip_next" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        <div class="my-1.5 border-t border-border/60"></div>

        {#if onReport}
            <button
                type="button"
                disabled={!canReport}
                onclick={() => run(onReport)}
                class={rowCls}
            >
                <span>{canReport ? "Report problem" : "Report (online only)"}</span>
                <Icon name="report" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if showDebugOption && onToggleDebug}
            <button type="button" onclick={() => run(onToggleDebug)} class={rowCls}>
                <span>{debugActive ? "Exit debug" : "Debug"}</span>
                <Icon name="bug_report" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}
    </div>
</PracticeSheet>
