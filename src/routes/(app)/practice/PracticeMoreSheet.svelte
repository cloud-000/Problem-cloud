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
        hideSourceUntilSolved = false,
        triesPerProblem = 3,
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
        hideSourceUntilSolved?: boolean;
        triesPerProblem?: number;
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
        onToggleTimer?: () => void;
        onOpenPreferences?: () => void;
        onToggleFocusMode?: () => void;
        onSkip?: () => void;
        onReport?: () => void;
        onToggleDebug?: () => void;
    } = $props();

    function run(fn?: () => void) {
        open = false;
        fn?.();
    }
</script>

<PracticeSheet bind:open title="Practice" align="right" {anchorEl} widthPx={368}>
    <div class="flex flex-col gap-0.5">
        {#if showTests && onOpenTests}
            <button
                type="button"
                onclick={() => run(onOpenTests)}
                class="flex min-h-13 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <div class="min-w-0 flex-1">
                    <div class="text-[15px] md:text-sm font-medium text-foreground">Tests</div>
                    <p class="text-[13px] md:text-xs text-muted-foreground">Timed sets and results</p>
                </div>
                <Icon name="chevron_right" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if showReview && onOpenReview}
            <button
                type="button"
                onclick={() => run(onOpenReview)}
                class="flex min-h-13 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <div class="min-w-0 flex-1">
                    <div class="text-[15px] md:text-sm font-medium text-foreground">Review</div>
                    <p class="text-[13px] md:text-xs text-muted-foreground">
                        {dueCount > 0
                            ? `${dueCount} due today`
                            : "Scheduled blind retries"}
                    </p>
                </div>
                <Icon name="chevron_right" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if onOpenProblems}
            <button
                type="button"
                onclick={() => run(onOpenProblems)}
                class="flex min-h-13 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <div class="min-w-0 flex-1">
                    <div class="text-[15px] md:text-sm font-medium text-foreground">Problems</div>
                    <p class="text-[13px] md:text-xs text-muted-foreground">Session list, unfinished &amp; bookmarks</p>
                </div>
                <Icon name="list" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if canBookmark && onToggleBookmark}
            <button
                type="button"
                disabled={bookmarkBusy}
                onclick={() => run(onToggleBookmark)}
                class="flex min-h-13 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40 sm:hidden"
            >
                <div class="min-w-0 flex-1">
                    <div class="text-[15px] md:text-sm font-medium text-foreground">
                        {bookmarked ? "Remove bookmark" : "Bookmark problem"}
                    </div>
                    <p class="text-[13px] md:text-xs text-muted-foreground">
                        {bookmarked ? "Saved in Problems → Bookmarks" : "Save this problem for later"}
                    </p>
                </div>
                <Icon
                    name="bookmark"
                    fontsize={18}
                    fill={bookmarked}
                    class={bookmarked ? "shrink-0 text-primary-soft-foreground" : "shrink-0 text-muted-foreground"}
                />
            </button>
        {/if}

        <div class="my-2 border-t border-border/60"></div>

        {#if onToggleTimer}
            <button
                type="button"
                onclick={() => run(onToggleTimer)}
                class="flex min-h-13 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <div class="min-w-0 flex-1">
                    <div class="text-[15px] md:text-sm font-medium text-foreground">
                        {showTimer ? "Hide timer" : "Show timer"}
                    </div>
                    <p class="text-[13px] md:text-xs text-muted-foreground">
                        Time still pauses when you leave.
                    </p>
                </div>
                <Icon name="timer" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if onOpenPreferences}
            <button
                type="button"
                onclick={() => run(onOpenPreferences)}
                class="flex min-h-13 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <div class="min-w-0 flex-1">
                    <div class="text-[15px] md:text-sm font-medium text-foreground">Solver preferences</div>
                    <p class="text-[13px] md:text-xs text-muted-foreground">
                        {triesPerProblem} {triesPerProblem === 1 ? "try" : "tries"} ·
                        {hideSourceUntilSolved ? "source hidden" : "source visible"}
                    </p>
                </div>
                <Icon name="tune" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if onToggleFocusMode}
            <button
                type="button"
                onclick={() => run(onToggleFocusMode)}
                class="flex min-h-13 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <div class="min-w-0 flex-1">
                    <div class="text-[15px] md:text-sm font-medium text-foreground">
                        {focusMode ? "Disable Focus Mode" : "Focus Mode"}
                    </div>
                    <p class="text-[13px] md:text-xs text-muted-foreground">
                        {focusMode ? "Restore session bar and controls" : "Hide topbar clutter while solving"}
                    </p>
                </div>
                <Icon
                    name={focusMode ? "center_focus_strong" : "center_focus_weak"}
                    fontsize={18}
                    fill={focusMode}
                    class="shrink-0 text-muted-foreground"
                />
            </button>
        {/if}

        {#if showSkipInFocus && onSkip}
            <button
                type="button"
                onclick={() => run(onSkip)}
                class="flex min-h-13 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <div class="min-w-0 flex-1">
                    <div class="text-[15px] md:text-sm font-medium text-foreground">Skip problem</div>
                    <p class="text-[13px] md:text-xs text-muted-foreground">Keep your work in Unfinished</p>
                </div>
                <Icon name="skip_next" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        <div class="my-2 border-t border-border/60"></div>

        {#if onReport}
            <button
                type="button"
                disabled={!canReport}
                onclick={() => run(onReport)}
                class="flex min-h-12 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl px-3.5 md:px-3 py-3 md:py-2 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
            >
                <span class="text-[15px] md:text-sm font-medium text-foreground">
                    {canReport ? "Report problem" : "Report (online only)"}
                </span>
                <Icon name="report" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}

        {#if showDebugOption && onToggleDebug}
            <button
                type="button"
                onclick={() => run(onToggleDebug)}
                class="flex min-h-12 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl px-3.5 md:px-3 py-3 md:py-2 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <span class="text-[15px] md:text-sm font-medium text-foreground">
                    {debugActive ? "Disable Debug" : "Debug"}
                </span>
                <Icon name="bug_report" fontsize={18} class="shrink-0 text-muted-foreground" />
            </button>
        {/if}
    </div>
</PracticeSheet>
