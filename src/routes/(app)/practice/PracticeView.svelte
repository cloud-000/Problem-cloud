<script lang="ts">
    import type { PageData } from "./$types";
    import { beforeNavigate } from "$app/navigation";
    import { onDestroy, onMount, untrack } from "svelte";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import { CoachContextRegister } from "#lib/components/coach/index.js";
    import { problemContextLayer } from "#lib/ai/context/surfaces.js";
    import { PROBLEM_REVIEW_ACTIONS } from "#lib/ai/quick-actions.js";
    import type { TrainerDataSource } from "#lib/trainer-data-source.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
    import { acknowledgePracticeSettingsOpen } from "#lib/onboarding/index.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { shell } from "#lib/state/shell.svelte.js";
    import PracticeTopbar from "./PracticeTopbar.svelte";
    import PracticeFooter from "./PracticeFooter.svelte";
    import PracticeStage from "./PracticeStage.svelte";
    import PracticeModals from "./PracticeModals.svelte";
    import ReviewCompleteState from "./ReviewCompleteState.svelte";
    import { PracticeController } from "./practice-controller.svelte";

    let {
        data,
        sessionParam,
        trainerSource,
        backHref = "practice",
        requestedSessionId = null,
        requestedProblem = null,
        requestedRetryProblemId = null,
        startReviewQueue = false,
    }: {
        data: PageData;
        sessionParam: string;
        trainerSource: TrainerDataSource;
        backHref?: "practice" | "offline";
        requestedSessionId?: number | null;
        requestedProblem?: number | null;
        requestedRetryProblemId?: number | null;
        startReviewQueue?: boolean;
    } = $props();

    let ctrl = $state.raw(
        new PracticeController({
            getSupabase: () => data.supabase,
            getUser: () => data.user,
            getSessionParam: () => sessionParam,
            getTrainerSource: () => trainerSource,
            getRequestedSessionId: () => requestedSessionId,
            getRequestedProblem: () => requestedProblem,
            getRequestedRetryProblemId: () => requestedRetryProblemId,
            getStartReviewQueue: () => startReviewQueue,
        }),
    );

    // ── Reactive Sync Effects ─────────────────────────────────────────────────
    $effect(() => ctrl.syncWhiteboardKey());
    $effect(() => ctrl.syncWhiteboardInk());
    $effect(() => {
        void ctrl.problem?.id;
        ctrl.coachCtrl.statementCollapsed = false;
    });
    $effect(() => ctrl.coachCtrl.checkAssistantActivity());
    $effect(() => {
        ctrl.coachCtrl.markAnchorSubmitted(ctrl.problem?.id, ctrl.answerState.submitted);
    });
    $effect(() => {
        const onScreen = ctrl.problem?.id;
        untrack(() => ctrl.coachCtrl.releaseIfProblemLeft(onScreen));
    });
    $effect(() => {
        const targetProblemId = ctrl.problem?.id;
        if (!ctrl.coachCtrl.modeAvailable || targetProblemId == null) return;
        return coach.registerInlineTarget({
            isActive: () => ctrl.coachCtrl.coachModeProblemId === targetProblemId,
            open: () => {
                if (ctrl.problem?.id === targetProblemId) {
                    void ctrl.coachCtrl.setMode(true);
                }
            },
            focusComposer: () => ctrl.coachCtrl.coachComposer?.focus(),
        });
    });
    $effect(() => {
        const running = ctrl.clock.running;
        untrack(() => ctrl.clock.syncRunningTransition(running));
    });
    $effect(() => {
        if (!ctrl.clock.running) return;
        return ctrl.clock.startTick();
    });
    $effect(() => {
        if (!ctrl.clock.running || !ctrl.problem) return;
        return ctrl.startPeriodicElapsedSave();
    });
    $effect(() => {
        ctrl.review.syncActiveProblemDebrief(ctrl.problem);
    });
    $effect(() => ctrl.ratings.syncProblem(ctrl.problem));
    $effect(() => {
        const saver = ctrl.settingsAutosave;
        if (!saver) return;
        const snapshot = ctrl.currentSettings();
        untrack(() => saver.set(snapshot));
    });
    $effect(() => {
        const view = utilityPanel.activeView;
        if (ctrl.settingsAutosave && view !== "practice-settings") {
            untrack(ctrl.flushAllPending);
        }
    });
    $effect(() => ctrl.syncDraftDebounced());
    $effect(() => {
        void ctrl.perProblemLimitMs;
        untrack(() => ctrl.syncPerProblemLimit());
    });
    $effect(() => ctrl.checkPerProblemLimitExpiry());

    beforeNavigate(() => ctrl.flushAllPending());
    onMount(() => shell.suppressCoachLauncher());
    onMount(() => ctrl.clock.attachDocumentListeners());
    onMount(() => {
        void ctrl.hydrate();
    });
    onDestroy(() => ctrl.dispose());
</script>

<svelte:head>
    <title>{ctrl.headerSessionName} · ProblemCloud</title>
</svelte:head>

{#if ctrl.coachCtrl.available && ctrl.problem}
    {#key ctrl.problem.id}
        <CoachContextRegister
            {...problemContextLayer({
                ownerId: "trainer:problem",
                source: "trainer",
                problem: ctrl.problem,
                policy: ctrl.answerState.submitted ? "reviewing" : "solving",
                quickActions: ctrl.answerState.submitted ? PROBLEM_REVIEW_ACTIONS : undefined,
            })}
        />
    {/key}
{/if}

<div class="flex h-full w-full flex-col gap-0 overflow-hidden">
    <PracticeTopbar
        sessionName={ctrl.headerSessionName}
        onOpenSwitcher={ctrl.hasSessionUI
            ? (el) => {
                  acknowledgePracticeSettingsOpen();
                  ctrl.openSessionsModal("list", el);
              }
            : undefined}
        onOpenSessionSettings={!ctrl.isReviewSession && ctrl.hasSessionUI && ctrl.activeSession
            ? (el) => {
                  acknowledgePracticeSettingsOpen();
                  ctrl.openSessionsModal("activeEditor", el);
              }
            : undefined}
        onOpenProblems={ctrl.hasSessionUI
            ? (el) => (ctrl.isReviewSession ? void ctrl.openReviewModal(el) : ctrl.openProblemsModal("all", el))
            : undefined}
        onOpenReview={ctrl.review.isOnlineAuth && ctrl.hasSessionUI && !ctrl.isReviewSession
            ? (el) => void ctrl.openReviewModal(el)
            : undefined}
        onOpenMore={ctrl.hasSessionUI
            ? (el) => {
                  acknowledgePracticeSettingsOpen();
                  ctrl.moreAnchorEl = el;
                  ctrl.moreSheetOpen = true;
              }
            : undefined}
        dueCount={ctrl.isReviewSession ? 0 : ctrl.review.topbarDueCount}
        overlayMode={ctrl.overlayHeader}
        {backHref}
        showWhiteboard={ctrl.showWhiteboard}
        hasScratchInk={ctrl.hasScratchInk}
        bookmarked={ctrl.review.isBookmarked}
        bookmarkBusy={ctrl.review.bookmarkBusy}
        canBookmark={ctrl.review.isOnlineAuth}
        onToggleBookmark={() => void ctrl.review.toggleBookmark()}
        focusModeActive={ctrl.focusModeActive}
        problemVisible={Boolean(ctrl.problem)}
        loading={ctrl.loading}
        allowPause={ctrl.behavior.allowPause}
        showTimer={ctrl.solverPrefs.showTimer}
        submitted={ctrl.answerState.submitted}
        paused={ctrl.paused}
        autoPaused={ctrl.clock.autoPaused}
        elapsedMs={ctrl.clock.elapsedMs}
        problemRemainingMs={ctrl.problemRemainingMs}
        targetPaceSeconds={ctrl.activeTargetPace?.seconds ?? null}
        targetPaceLabel={ctrl.activeTargetPace?.label ?? null}
        paceState={ctrl.activePaceState}
        fallbackMoreOptions={ctrl.hasSessionUI ? [] : ctrl.fallbackMoreOptions}
        onToggleWhiteboard={() => utilityPanel.toggle("whiteboard")}
        onTogglePause={ctrl.togglePause}
    />

    <div class="flex min-h-0 w-full flex-1 flex-col items-stretch justify-center gap-0 lg:flex-row">
        <main class="flex min-h-0 w-full min-w-0 flex-1 flex-col justify-between overflow-hidden pt-0">
            {#if trainerSource.kind === "offline"}
                <div
                    class="mx-4 mt-2 flex items-center gap-2 rounded-md bg-surface-container-low px-3 py-2 text-xs text-muted-foreground sm:mx-6"
                >
                    <Icon name="download" class="shrink-0" />
                    <span>
                        Offline mode · Practicing from downloaded problems. Sessions, answers, bookmarks, and review
                        schedules sync when you reconnect.
                    </span>
                </div>
            {/if}

            {#if ctrl.loading}
                <div
                    class="mx-auto flex min-h-0 w-full flex-1 flex-col"
                    role="status"
                    aria-label="Generating problem..."
                >
                    <div
                        bind:clientHeight={ctrl.coachCtrl.problemRegionHeight}
                        class="relative flex min-h-0 w-full flex-1 flex-col"
                    >
                        <div
                            style="height: {ctrl.coachCtrl.statementShelfHeight};"
                            class="flex w-full shrink-0 flex-col items-center gap-5 overflow-y-auto px-4 pb-6 sm:px-6"
                        >
                            <div class="my-auto flex min-h-fit w-full flex-none flex-col items-center justify-center">
                                <div class="w-full max-w-[48rem] space-y-3 py-4">
                                    <Skeleton class="h-4 w-32 rounded-sm" />
                                    <Skeleton class="h-4 w-11/12 rounded-sm" />
                                    <Skeleton class="h-4 w-full rounded-sm" />
                                    <Skeleton class="h-4 w-4/5 rounded-sm" />
                                    <Skeleton class="h-4 w-2/3 rounded-sm" />
                                </div>
                            </div>
                            <div class="flex w-full max-w-[48rem] flex-col gap-2">
                                <Skeleton class="h-11 rounded-lg" />
                                <span class="sr-only">Generating problem...</span>
                            </div>
                        </div>
                    </div>
                </div>
            {:else if ctrl.error !== null}
                <div class="flex flex-1 flex-col items-center justify-center gap-4 px-4 text-center">
                    <div
                        class="flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive"
                    >
                        <Icon name="error" fontsize={20} />
                    </div>
                    <div class="flex max-w-md flex-col gap-1">
                        <h2 class="text-sm font-semibold">Could not load a problem</h2>
                        {#if ctrl.error}
                            <p class="text-xs text-muted-foreground">{ctrl.error}</p>
                        {/if}
                    </div>
                    <Button size="sm" onclick={() => void ctrl.drawAndAppendNext()}>Retry</Button>
                </div>
            {:else if ctrl.isReviewSessionComplete && ctrl.reviewSessionSummary}
                <ReviewCompleteState
                    summary={ctrl.reviewSessionSummary}
                    onReviewRemaining={(ids) => void ctrl.startReviewQueuePass(ids)}
                    onOpenUpcoming={() => void ctrl.openReviewModal(null, "upcoming")}
                    onExit={() => void ctrl.exitReviewSession()}
                />
            {:else if !ctrl.problem}
                <div class="flex flex-1 flex-col items-center justify-center gap-4 px-4 text-center">
                    <div
                        class="flex size-10 items-center justify-center rounded-full bg-surface-container text-muted-foreground"
                    >
                        <Icon name="filter_alt_off" fontsize={20} />
                    </div>
                    <div class="flex max-w-md flex-col gap-1">
                        <h2 class="text-sm font-semibold">No matching problems</h2>
                        <p class="text-xs text-muted-foreground">
                            {#if ctrl.hasSessionUI}
                                No problems match {ctrl.headerSessionName}'s current filters. Adjust filters or choose
                                another session.
                            {:else}
                                You’ve reached the end of {ctrl.headerSessionName} for now. Reset shown problems to practice
                                them again.
                            {/if}
                        </p>
                    </div>
                    <div class="flex flex-wrap items-center justify-center gap-2">
                        {#if ctrl.hasSessionUI}
                            <Button variant="outline" size="sm" onclick={() => ctrl.openSessionsModal("list")}>
                                Sessions
                            </Button>
                            <Button size="sm" onclick={() => ctrl.openProblemsModal("unfinished")}>Unfinished</Button>
                        {:else}
                            <Button
                                size="sm"
                                onclick={() => {
                                    ctrl.session.shownIds.clear();
                                    ctrl.session.drawIndex = 0;
                                    ctrl.practiceQueue.clear();
                                    void ctrl.drawAndAppendNext();
                                }}
                                class="gap-1.5"
                            >
                                <Icon name="restart_alt" />
                                Reset shown problems
                            </Button>
                        {/if}
                    </div>
                </div>
            {:else}
                <PracticeStage bind:ctrl />

                <PracticeFooter
                    isLatest={ctrl.isLatest}
                    submitted={ctrl.answerState.submitted}
                    paused={ctrl.paused}
                    focusModeActive={ctrl.focusModeActive}
                    canGoBack={ctrl.canBack}
                    canGoForward={ctrl.canForward}
                    showSkip={ctrl.showSkip && !ctrl.skipInHeader}
                    skipTitle={ctrl.skipTitle}
                    skipAriaLabel={ctrl.skipAriaLabel}
                    hideNavigation={ctrl.hideFooterNavigation}
                    drawingNext={ctrl.drawingNext}
                    cannotSubmit={ctrl.cannotSubmit}
                    answerContributionAvailable={ctrl.capabilities.problemReports && ctrl.answerContributionAvailable}
                    onReport={() => ctrl.openProblemReport(true)}
                    coachAvailable={ctrl.coachCtrl.modeAvailable}
                    coachMode={ctrl.coachCtrl.active}
                    coachExpanded={ctrl.coachCtrl.expanded}
                    footerCaption={ctrl.footerCaption}
                    nextLabel={ctrl.nextButtonLabel}
                    onBack={ctrl.goBack}
                    onForward={ctrl.goForward}
                    onSkip={() => void ctrl.handleSkip()}
                    onLoadProblem={() => void ctrl.handleNextAfterSubmit()}
                    onSubmitAnswer={() => void ctrl.submitAnswer()}
                    onToggleCoach={() => ctrl.coachCtrl.toggleMode()}
                />
            {/if}
        </main>

        <PracticeModals bind:ctrl {sessionParam} />
    </div>
</div>
