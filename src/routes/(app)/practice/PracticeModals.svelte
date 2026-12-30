<script lang="ts">
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import LazyLoadError from "#lib/components/LazyLoadError.svelte";
    import LazyLoadToastReset from "#lib/components/LazyLoadToastReset.svelte";
    import { UtilityPanelRegister } from "#lib/components/utility-panel/index.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
    import { acknowledgePracticeSettingsOpen } from "#lib/onboarding/index.js";
    import { settings } from "#lib/state/settings.svelte.js";
    import type { PracticeController } from "./practice-controller.svelte";

    let {
        ctrl = $bindable(),
        sessionParam,
    }: {
        ctrl: PracticeController;
        sessionParam: string;
    } = $props();

    let settingsRetry = $state(0);
    let whiteboardRetry = $state(0);
    let whiteboardLoadError = $state(false);

    // Load the ~218 KB Whiteboard/Asymptote stack only when the user opens Scratchpad.
    $effect(() => {
        void whiteboardRetry;
        if (utilityPanel.activeView !== "whiteboard") {
            whiteboardLoadError = false;
            return;
        }
        if (!ctrl.whiteboardStore && !whiteboardLoadError) {
            void ctrl.ensureWhiteboardLoaded().catch(() => {
                whiteboardLoadError = true;
            });
        }
    });

    function retryWhiteboard() {
        whiteboardLoadError = false;
        whiteboardRetry += 1;
    }
</script>

{#if !ctrl.hasSessionUI}
    <UtilityPanelRegister
        view="practice-settings"
        ownerId={`practice:${sessionParam}`}
        label="Settings"
        sizing={{
            width: { default: 320, min: 280, max: Number.POSITIVE_INFINITY },
            mobileHeight: { defaultRatio: 0.5, minRatio: 0.35, maxRatio: 0.9 },
        }}
    >
        {#if ctrl.capabilities.settings}
            {#if utilityPanel.activeView === "practice-settings"}
                {#key settingsRetry}
                    {#await import("./SettingsPanel.svelte") then { default: SettingsPanel }}
                        <SettingsPanel
                            bind:form={ctrl.settingsForm}
                            seriesOptions={ctrl.seriesOptions}
                            supabase={ctrl.supabase}
                            loadSeriesDimensions={ctrl.trainerSource.getSeriesDimensions}
                            loadSeriesNumberLine={ctrl.trainerSource.getSeriesNumberLine}
                            loadSeriesYearSpan={ctrl.trainerSource.getSeriesYearSpan}
                            historyAvailable={ctrl.review.isOnlineAuth}
                            adaptiveAvailable={ctrl.capabilities.adaptive}
                            historyUnavailableReason="Downloaded practice currently draws unattempted problems."
                            onFocusModeChange={(value) => ctrl.setFocusMode(value)}
                            onClose={() => {
                                ctrl.flushAllPending();
                                utilityPanel.close();
                            }}
                        />
                    {:catch}
                        <LazyLoadError
                            title="Couldn't load settings"
                            fullHeight
                            onRetry={() => (settingsRetry += 1)}
                            onClose={() => utilityPanel.close()}
                        />
                    {/await}
                {/key}
            {/if}
        {:else}
            <div class="flex h-full flex-col gap-3 bg-surface-container-lowest p-5">
                <div class="flex items-center justify-between gap-3 border-b border-border/50 pb-3">
                    <h2 class="text-sm font-semibold">Downloaded session</h2>
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Close settings"
                        onclick={() => utilityPanel.close()}
                    >
                        <Icon name="close" />
                    </Button>
                </div>
                <p class="text-xs text-muted-foreground">
                    This package keeps the settings chosen when it was downloaded.
                </p>
            </div>
        {/if}
    </UtilityPanelRegister>
{/if}

<UtilityPanelRegister
    view="whiteboard"
    ownerId={`practice-whiteboard:${sessionParam}`}
    label="Scratchpad"
    sizing={{
        width: { default: 480, min: 320, max: Number.POSITIVE_INFINITY },
        mobileHeight: { defaultRatio: 0.65, minRatio: 0.4, maxRatio: 0.95 },
    }}
>
    {#if utilityPanel.activeView === "whiteboard"}
        {#if whiteboardLoadError}
            <LazyLoadError
                title="Couldn't load scratchpad"
                fullHeight
                onRetry={retryWhiteboard}
                onClose={() => utilityPanel.close()}
            />
        {:else if ctrl.whiteboardStore}
            {#key whiteboardRetry}
                {#await import("#lib/components/whiteboard/index.js") then { WhiteboardPanel }}
                    {#key ctrl.whiteboardPersistKey}
                        <WhiteboardPanel store={ctrl.whiteboardStore} persistKey={ctrl.whiteboardPersistKey} />
                    {/key}
                {:catch}
                    <LazyLoadError
                        title="Couldn't load scratchpad"
                        fullHeight
                        onRetry={retryWhiteboard}
                        onClose={() => utilityPanel.close()}
                    />
                {/await}
            {/key}
        {/if}
    {/if}
</UtilityPanelRegister>

{#if ctrl.sessionsModalOpen}
    {#await import("./PracticeSessionsModal.svelte") then { default: PracticeSessionsModal }}
        <PracticeSessionsModal
            bind:open={ctrl.sessionsModalOpen}
            anchorEl={ctrl.sessionsAnchorEl}
            align={ctrl.sessionsAnchorEl && ctrl.sessionsAnchorEl === ctrl.moreAnchorEl ? "right" : "left"}
            initialView={ctrl.sessionsModalInitialView}
            storeState={ctrl.storeState}
            seriesOptions={ctrl.seriesOptions}
            supabase={ctrl.supabase}
            loadSeriesDimensions={ctrl.trainerSource.getSeriesDimensions}
            loadSeriesNumberLine={ctrl.trainerSource.getSeriesNumberLine}
            loadSeriesYearSpan={ctrl.trainerSource.getSeriesYearSpan}
            countMatches={ctrl.trainerSource.countMatches ? (s) => ctrl.handleCountMatches(s) : undefined}
            historyAvailable={ctrl.review.isOnlineAuth}
            adaptiveAvailable={ctrl.capabilities.adaptive}
            showReview={ctrl.review.isOnlineAuth}
            reviewDueCount={ctrl.review.reviewDueIds.length}
            reviewActive={ctrl.isReviewSession}
            onStartReviewQueue={() => void ctrl.startDueReviewPass()}
            onSelectPreset={(presetKey) => void ctrl.selectPresetSession(presetKey)}
            onSelectSession={(sessionId) => void ctrl.selectExistingSession(sessionId)}
            onSavePreset={(input) => void ctrl.handleSavePresetCustomization(input)}
            onSaveCustomSession={(input) => void ctrl.handleSaveCustomSession(input)}
            onArchiveSession={(sessionId) => void ctrl.handleArchiveCustomSession(sessionId)}
            onDeleteSession={(sessionId) => void ctrl.handleDeleteCustomSession(sessionId)}
        />
    {:catch}
        <LazyLoadToastReset
            message="Couldn't load sessions dialog. Check your connection and try again."
            onReset={() => {
                ctrl.sessionsModalOpen = false;
            }}
        />
    {/await}
{/if}

{#if ctrl.problemsModalOpen}
    {#await import("./SessionProblemsModal.svelte") then { default: SessionProblemsModal }}
        <SessionProblemsModal
            bind:open={ctrl.problemsModalOpen}
            anchorEl={ctrl.problemsAnchorEl}
            initialTab={ctrl.problemsInitialTab}
            showBookmarks={ctrl.review.isOnlineAuth}
            session={ctrl.activeSession}
            bookmarkedCanonicalIds={ctrl.review.bookmarkedCanonicalIds}
            extraBookmarks={ctrl.review.extraBookmarks}
            bookmarksLoading={ctrl.review.bookmarksLoading}
            onJumpToPosition={ctrl.jumpToEntryPosition}
            onJumpToLatest={ctrl.jumpToLatest}
            onOpenBookmark={(pid) => void ctrl.openTransientProblem(pid)}
            onDismissEntry={ctrl.handleDismissEntry}
            onClearUnfinished={ctrl.handleClearUnfinished}
        />
    {:catch}
        <LazyLoadToastReset
            message="Couldn't load session problems. Check your connection and try again."
            onReset={() => {
                ctrl.problemsModalOpen = false;
            }}
        />
    {/await}
{/if}

{#if ctrl.reviewModalOpen}
    {#await import("./ReviewQueueModal.svelte") then { default: ReviewQueueModal }}
        <ReviewQueueModal
            bind:open={ctrl.reviewModalOpen}
            anchorEl={ctrl.reviewAnchorEl}
            title={ctrl.isReviewSession ? "Problems" : "Review"}
            initialTab={ctrl.reviewInitialTab}
            items={ctrl.review.reviewQueueItems}
            reviewEntries={ctrl.activeReviewSession?.entries ?? []}
            currentPosition={ctrl.isReviewSessionComplete ? null : (ctrl.activeReviewSession?.currentPosition ?? null)}
            loading={ctrl.review.reviewQueueLoading}
            onRetryProblem={(pid) => void ctrl.startDueReviewPass(pid)}
            onJumpToPosition={ctrl.jumpToReviewPosition}
            onViewProblem={ctrl.handleViewFromReviewModal}
        />
    {:catch}
        <LazyLoadToastReset
            message="Couldn't load review queue. Check your connection and try again."
            onReset={() => {
                ctrl.reviewModalOpen = false;
            }}
        />
    {/await}
{/if}

{#if ctrl.moreSheetOpen}
    {#await import("./PracticeMoreSheet.svelte") then { default: PracticeMoreSheet }}
        <PracticeMoreSheet
            bind:open={ctrl.moreSheetOpen}
            anchorEl={ctrl.moreAnchorEl}
            showTests={ctrl.trainerSource.kind === "online"}
            showReview={Boolean(ctrl.review.isOnlineAuth && ctrl.hasSessionUI && !ctrl.isReviewSession)}
            dueCount={ctrl.review.reviewDueIds.length}
            showTimer={ctrl.solverPrefs.showTimer}
            focusMode={ctrl.settingsForm.focusMode}
            showSkipInFocus={ctrl.showSkipInFocus}
            canBookmark={Boolean(ctrl.review.isOnlineAuth && ctrl.problem)}
            bookmarked={ctrl.review.isBookmarked}
            bookmarkBusy={ctrl.review.bookmarkBusy}
            canReport={ctrl.capabilities.problemReports}
            showDebugOption={settings.debugMode}
            debugActive={ctrl.debugMode}
            onOpenTests={() => {
                ctrl.flushAllPending();
                void goto(resolve("tests"));
            }}
            onOpenReview={() => void ctrl.openReviewModal(ctrl.moreAnchorEl)}
            onOpenProblems={() =>
                ctrl.isReviewSession
                    ? void ctrl.openReviewModal(ctrl.moreAnchorEl)
                    : ctrl.openProblemsModal("all", ctrl.problemsAnchorEl ?? ctrl.moreAnchorEl)}
            onToggleBookmark={() => void ctrl.review.toggleBookmark()}
            onOpenSessionSettings={!ctrl.isReviewSession && ctrl.hasSessionUI && ctrl.activeSession
                ? () => {
                      acknowledgePracticeSettingsOpen();
                      ctrl.openSessionsModal("activeEditor", ctrl.moreAnchorEl);
                  }
                : undefined}
            onToggleTimer={() =>
                ctrl.updateSolverPreferences({
                    ...ctrl.solverPrefs,
                    showTimer: !ctrl.solverPrefs.showTimer,
                })}
            onOpenPreferences={() => {
                acknowledgePracticeSettingsOpen();
                ctrl.preferencesOpen = true;
            }}
            onToggleFocusMode={() => ctrl.setFocusMode(!ctrl.settingsForm.focusMode)}
            onSkip={() => void ctrl.handleSkip()}
            onReport={() => ctrl.openProblemReport()}
            onToggleDebug={() => {
                ctrl.debugPanelOpen = !ctrl.debugPanelOpen;
            }}
        />
    {:catch}
        <LazyLoadToastReset
            message="Couldn't open menu. Check your connection and try again."
            onReset={() => {
                ctrl.moreSheetOpen = false;
            }}
        />
    {/await}
{/if}

{#if ctrl.preferencesOpen}
    {#await import("./PreferencesModal.svelte") then { default: PreferencesModal }}
        <PreferencesModal
            bind:open={ctrl.preferencesOpen}
            anchorEl={ctrl.moreAnchorEl}
            preferences={ctrl.solverPrefs}
            onChange={(next) => ctrl.updateSolverPreferences(next)}
        />
    {:catch}
        <LazyLoadToastReset
            message="Couldn't load preferences. Check your connection and try again."
            onReset={() => {
                ctrl.preferencesOpen = false;
            }}
        />
    {/await}
{/if}
