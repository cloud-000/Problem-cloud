<script lang="ts">
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { UtilityPanelRegister } from "#lib/components/utility-panel/index.js";
    import { WhiteboardPanel } from "#lib/components/whiteboard/index.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
    import { acknowledgePracticeSettingsOpen } from "#lib/onboarding/index.js";
    import { settings } from "#lib/state/settings.svelte.js";
    import SettingsPanel from "./SettingsPanel.svelte";
    import PracticeSessionsModal from "./PracticeSessionsModal.svelte";
    import SessionProblemsModal from "./SessionProblemsModal.svelte";
    import ReviewQueueModal from "./ReviewQueueModal.svelte";
    import PracticeMoreSheet from "./PracticeMoreSheet.svelte";
    import PreferencesModal from "./PreferencesModal.svelte";
    import type { PracticeController } from "./practice-controller.svelte";

    let {
        ctrl = $bindable(),
        sessionParam,
    }: {
        ctrl: PracticeController;
        sessionParam: string;
    } = $props();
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
    {#key ctrl.whiteboardPersistKey}
        <WhiteboardPanel store={ctrl.whiteboardStore} persistKey={ctrl.whiteboardPersistKey} />
    {/key}
</UtilityPanelRegister>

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

<PreferencesModal
    bind:open={ctrl.preferencesOpen}
    anchorEl={ctrl.moreAnchorEl}
    preferences={ctrl.solverPrefs}
    onChange={(next) => ctrl.updateSolverPreferences(next)}
/>
