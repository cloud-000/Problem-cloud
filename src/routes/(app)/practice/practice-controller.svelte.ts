import type { SupabaseClient, User } from "@supabase/supabase-js";
import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import type { Database } from "#lib/types/database.types.js";
import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
import type { ProblemAnswer } from "#lib/components/problem/index.js";
import type { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";
import { fetchAllTags, mergeProblemAndTestSourceLinks, type ProblemRow, type SourceLink } from "#lib/library.js";
import {
    createSession,
    FORMAT_BEHAVIOR,
    type PracticeAttempt,
    type PracticeSettings,
    type ProblemProgress,
} from "#lib/trainer.js";
import type { TrainerDataSource, TrainerSubmissionResult } from "#lib/trainer-data-source.js";
import { countdownRemainingMs, rebaseCountdownBaseline } from "#lib/countdown.js";
import { paceStatus, resolveSessionTargetPace } from "#lib/pacing.js";
import { DEFAULT_REQUEUE_DAYS, canonicalProblemId, classifyAttempt } from "#lib/debrief.js";
import type { PracticeSessionRow } from "#lib/sessions.js";
import {
    hasComparableAnswer,
    inputModeFor,
    isReferenceAnswerMissing,
    resolveResponseKind,
} from "#lib/problem-response.js";
import { modal } from "#lib/state/modal.svelte.js";
import { toasts } from "#lib/state/toast.svelte.js";
import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
import { settings } from "#lib/state/settings.svelte.js";
import { coach } from "#lib/state/coach.svelte.js";
import { shell } from "#lib/state/shell.svelte.js";
import { identifyPreset, type BuiltInPresetId, type SeriesOption } from "#lib/practice/presets.js";
import { createPracticeQueue } from "#lib/practice/queue.js";
import {
    defaultPracticePreferences,
    loadPracticePreferences,
    savePracticePreferences,
    type PracticePreferences,
} from "#lib/practice/preferences.js";
import {
    STEERING_DIRECTIONS,
    buildSteeredSettings,
    canSteerDirection,
    type SteeringDirection,
} from "#lib/practice/steering.js";
import {
    activeUncustomizedPreset,
    appendSessionEntry,
    canGoBack,
    canGoForward,
    clearUnfinishedInSession,
    dismissOpenEntry,
    formatProblemSourceLabel,
    generateClientKey,
    getActiveSession,
    getCurrentEntry,
    getEntryDisplayPosition,
    isAtLatest,
    jumpToLatestPosition,
    jumpToPosition,
    nextAppendPosition,
    numericSessionId,
    skipOpenEntry,
    stepBackPosition,
    stepForwardPosition,
    summarizeSessionEntries,
    updateSessionFilters,
    whiteboardKeyForEntry,
    type PracticeSessionModel,
    type PracticeStoreState,
    type SessionEntry,
} from "#lib/practice/session-model.js";
import {
    cacheActiveSessionName,
    fetchPracticeBootstrap,
    type PracticeSessionStore,
} from "#lib/practice/session-store.js";
import type { createSettingsAutosave } from "./settings-autosave";
import { createPracticeAnswerState, type PracticeAnswerState, type PracticeHistoryEntry } from "./practice-state";
import { createPracticeSettingsForm, practiceSettingsFromForm, type PracticeSettingsForm } from "./practice-settings";
import type { PracticeOverlayHeader } from "./PracticeTopbar.svelte";
import { TrainerRatingsController } from "./trainer-ratings.svelte";
import { TrainerClockController } from "./trainer-clock.svelte";
import { openProblemReportModal } from "./trainer-report";
import { PracticeReviewController } from "./practice-review.svelte";
import { PracticeCoachController } from "./practice-coach.svelte";
import {
    SKIP_CONFIRM_MIN_ELAPSED_MS,
    createVirtualReviewSession,
    finalizeStageAttempt,
    flushStageDraft,
    isStageAssisted,
    isStageTargetMounted,
    loadVirtualReviewSnapshot,
    makeOverlayAttemptState,
    markStageAssisted,
    recordStageHint,
    saveVirtualReviewSnapshot,
    shouldConfirmPracticeSkip,
    stageTargetKey,
    stageWrongLabels,
    syncStageDraft,
    syncVirtualReviewSessionWithDue,
    type StageContext,
    type TransientOverlay,
} from "./practice-stage";
import { executePracticeSubmit } from "./practice-attempt";
import {
    buildFallbackMoreOptions,
    deriveFooterCaption,
    deriveNextButtonLabel,
    deriveOverlayHeader,
} from "./practice-fallback-menu";
import {
    ensureSessionEntriesLoaded,
    openHandoffSession,
    removeCustomSession,
    saveCustomSession,
    savePresetCustomization,
    selectOrCreatePresetSession,
    type SessionOpsHost,
} from "./practice-session-ops";
import { hydratePracticeFallbackRoute, hydratePracticeOnlineWorkspace } from "./practice-hydration";

export type PracticeControllerParams = {
    getSupabase: () => SupabaseClient<Database>;
    getUser: () => User | null;
    getSessionParam: () => string;
    getTrainerSource: () => TrainerDataSource;
    getRequestedSessionId: () => number | null;
    getRequestedProblem: () => number | null;
    getRequestedRetryProblemId: () => number | null;
    getStartReviewQueue: () => boolean;
};

export { SKIP_CONFIRM_MIN_ELAPSED_MS, shouldConfirmPracticeSkip };

/**
 * Main reactive state coordinator for PracticeView. Composes ratings, clock,
 * review/bookmarks, and coach sub-controllers while delegating session CRUD,
 * hydration, grading, and stage mutations to focused modules.
 */
export class PracticeController {
    readonly behavior = FORMAT_BEHAVIOR.practice;

    settingsForm = $state<PracticeSettingsForm>(createPracticeSettingsForm());
    seriesOptions = $state<SeriesOption[]>([]);
    paused = $state(false);

    storeState = $state<PracticeStoreState>({ activeSessionId: null, sessions: [] });
    sessionStore = $state<PracticeSessionStore | null>(null);
    reviewSession = $state<PracticeSessionModel | null>(null);
    reviewSessionActive = $state(false);
    reviewSessionCompleted = $state(false);
    transientOverlay = $state<TransientOverlay | null>(null);
    transientOverlayHasInk = $state(false);
    drawingNext = $state(false);
    fallbackRouteSession = $state<PracticeSessionRow | null>(null);

    currentSource = $state<PracticeHistoryEntry["source"]>("practice");
    currentProgress = $state<ProblemProgress | null>(null);
    sessionBusy = $state(false);
    settingsAutosave = $state.raw<ReturnType<typeof createSettingsAutosave<PracticeSettings>> | null>(null);

    problem = $state<ProblemRow | null>(null);
    mountedStageKey = $state<string | null>(null);
    debugPanelOpen = $state(false);
    showRawLatex = $state(false);
    loading = $state(true);
    submissionPending = $state(false);
    error = $state<string | null>(null);
    answerState = $state<PracticeAnswerState>(createPracticeAnswerState());
    solutionOpen = $state(false);
    attempts = $state<PracticeAttempt[]>([]);
    answerFeedback = $state<ProblemAnswer | null>(null);

    // Anchored popups & sheets
    sessionsModalOpen = $state(false);
    sessionsModalInitialView = $state<"list" | "activeEditor">("list");
    sessionsAnchorEl = $state<HTMLElement | null>(null);
    problemsModalOpen = $state(false);
    problemsAnchorEl = $state<HTMLElement | null>(null);
    problemsInitialTab = $state<"all" | "unfinished" | "savedTab">("all");
    reviewModalOpen = $state(false);
    reviewAnchorEl = $state<HTMLElement | null>(null);
    reviewInitialTab = $state<"due" | "upcoming" | null>(null);
    moreSheetOpen = $state(false);
    moreAnchorEl = $state<HTMLElement | null>(null);
    preferencesOpen = $state(false);

    // Solver preferences & ephemeral stage UI toggles
    solverPrefs = $state<PracticePreferences>(defaultPracticePreferences());
    sourcePeekedForId = $state<number | null>(null);
    tagsPeekedForId = $state<number | null>(null);
    notePeekedForId = $state<number | null>(null);
    debriefExpandedForId = $state<number | null>(null);
    checkpointDismissedForId = $state<number | null>(null);

    whiteboardStore = $state<WhiteboardStore | null>(null);
    #whiteboardMod: typeof import("#lib/state/whiteboard.svelte.js") | null = null;
    #whiteboardLoadPromise: Promise<WhiteboardStore> | null = null;

    readonly ratings: TrainerRatingsController;
    readonly clock: TrainerClockController;
    readonly review: PracticeReviewController;
    readonly coachCtrl: PracticeCoachController;
    readonly session = createSession();
    readonly practiceQueue;
    readonly submissionWrites = new SvelteMap<number, Promise<TrainerSubmissionResult>>();

    #params: PracticeControllerParams;
    #problemCache = new Map<number, { problem: ProblemRow; progress: ProblemProgress | null }>();
    #lastWhiteboardKey = "";
    #loadToken = 0;
    #draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
    #lastLimitMs: number | null = null;

    constructor(params: PracticeControllerParams) {
        this.#params = params;
        this.ratings = new TrainerRatingsController(() => this.trainerSource);
        this.practiceQueue = createPracticeQueue({
            session: this.session,
            source: untrack(() => params.getTrainerSource()),
            series: () => this.seriesOptions,
            ratingCenter: () => this.ratings.ratingCenter,
            targetBufferSize: 3,
        });
        this.clock = new TrainerClockController({
            getPaused: () => this.paused,
            setPaused: (v) => {
                this.paused = v;
            },
            canAutoPause: () => this.behavior.allowPause,
            isOverlayOpen: () => this.overlayAutoPaused,
            isActive: () => this.isStageMounted && !this.loading && !this.answerState.submitted,
            getStoredElapsedMs: () => this.answerState.elapsedMs,
            setStoredElapsedMs: (ms) => {
                this.answerState.elapsedMs = ms;
            },
            onAutoPause: () => {
                if (this.showWhiteboard) utilityPanel.close();
            },
            onFlush: () => this.flushAllPending(),
        });
        this.review = new PracticeReviewController({
            getSupabase: params.getSupabase,
            getUser: params.getUser,
            getSource: params.getTrainerSource,
            getStoreState: () => this.storeState,
            getActiveSession: () => this.activeSession,
            getProblem: () => this.problem,
            getCurrentProgress: () => this.currentProgress,
            getTransientOverlay: () => this.transientOverlay,
            getSubmissionDependencies: (id) => this.submissionDependencies(id),
        });
        this.coachCtrl = new PracticeCoachController({
            getCoachCapability: () => this.capabilities.coach,
            getProblem: () => this.problem,
            getPaused: () => this.paused,
            getSubmitted: () => this.answerState.submitted,
            getCurrentSessionNumericId: () => this.currentSessionNumericId,
            onHintTaken: (nextLevel) => {
                this.answerState.hintsUsed = nextLevel;
                recordStageHint(this.stageContext(), nextLevel);
            },
            onAssistantReplied: () => markStageAssisted(this.stageContext()),
        });
    }

    // ── Derived Accessors ─────────────────────────────────────────────────────
    get supabase(): SupabaseClient<Database> {
        return this.#params.getSupabase();
    }
    get user(): User | null {
        return this.#params.getUser();
    }
    get trainerSource(): TrainerDataSource {
        return this.#params.getTrainerSource();
    }
    get capabilities() {
        return this.trainerSource.capabilities;
    }
    get hasSessionUI(): boolean {
        return this.trainerSource.kind === "online" || this.trainerSource.kind === "offline";
    }
    get activeSession(): PracticeSessionModel | null {
        return getActiveSession(this.storeState);
    }
    get isReviewSession(): boolean {
        return this.reviewSessionActive && this.reviewSession != null;
    }
    get activeReviewSession(): PracticeSessionModel | null {
        return this.isReviewSession ? this.reviewSession : null;
    }
    get isReviewSessionComplete(): boolean {
        return this.isReviewSession && this.reviewSessionCompleted;
    }
    get isBlindRetry(): boolean {
        return this.transientOverlay?.kind === "retry" || (this.isReviewSession && !this.transientOverlay);
    }
    get stageSession(): PracticeSessionModel | null {
        return this.transientOverlay ? null : (this.activeReviewSession ?? this.activeSession);
    }
    get stageStore(): PracticeSessionStore | null {
        return this.isReviewSession ? null : this.sessionStore;
    }
    get currentEntry(): SessionEntry | null {
        return this.transientOverlay || this.isReviewSessionComplete
            ? null
            : this.stageSession
              ? getCurrentEntry(this.stageSession)
              : null;
    }
    get activeStageKey(): string | null {
        return stageTargetKey(this.transientOverlay, this.currentEntry);
    }
    get isStageMounted(): boolean {
        return isStageTargetMounted({
            hasProblem: this.problem != null,
            mountedStageKey: this.mountedStageKey,
            overlay: this.transientOverlay,
            entry: this.currentEntry,
        });
    }
    get headerSessionName(): string {
        if (this.isReviewSession) return "Review";
        return this.hasSessionUI
            ? this.activeSession?.name?.trim() || "For You"
            : this.fallbackRouteSession?.name?.trim() || "Practice";
    }
    get currentSessionNumericId(): number | null {
        return this.transientOverlay || this.isReviewSession
            ? null
            : this.activeSession
              ? numericSessionId(this.activeSession.id)
              : (this.fallbackRouteSession?.id ?? null);
    }
    get showWhiteboard(): boolean {
        return utilityPanel.activeView === "whiteboard";
    }
    get whiteboardPersistKey(): string {
        return this.transientOverlay
            ? `whiteboard:overlay:${this.transientOverlay.scratchKey}`
            : this.currentEntry
              ? whiteboardKeyForEntry(this.currentEntry)
              : "whiteboard:scratch";
    }
    get hasScratchInk(): boolean {
        return Boolean(this.transientOverlay ? this.transientOverlayHasInk : this.currentEntry?.hasInk);
    }
    get focusModeActive(): boolean {
        return this.settingsForm.focusMode;
    }
    get debugMode(): boolean {
        return settings.debugMode && this.debugPanelOpen;
    }
    get hasSolutions(): boolean {
        return (this.problem?.official_solutions?.length ?? 0) > 0;
    }
    get triesRemaining(): number {
        return Math.max(0, this.settingsForm.triesPerProblem - this.answerState.triesUsed);
    }
    get atLatest(): boolean {
        return this.transientOverlay ? true : this.stageSession ? isAtLatest(this.stageSession) : true;
    }
    get isLatest(): boolean {
        return this.transientOverlay
            ? true
            : this.stageSession
              ? isAtLatest(this.stageSession) && !this.answerState.submitted
              : true;
    }
    get canBack(): boolean {
        return !this.transientOverlay && !this.isReviewSessionComplete && this.stageSession
            ? canGoBack(this.stageSession)
            : false;
    }
    get canForward(): boolean {
        return !this.transientOverlay && !this.isReviewSessionComplete && this.stageSession
            ? canGoForward(this.stageSession)
            : false;
    }
    get hideFooterNavigation(): boolean {
        return (
            Boolean(this.transientOverlay) ||
            this.isReviewSessionComplete ||
            (this.isReviewSession && (this.reviewSession?.entries.length ?? 0) <= 1)
        );
    }
    get displayPosition() {
        return !this.transientOverlay && !this.isReviewSessionComplete && this.stageSession && this.currentEntry
            ? getEntryDisplayPosition(this.stageSession, this.currentEntry)
            : null;
    }
    get reviewSessionSummary() {
        if (!this.activeReviewSession) return null;
        return {
            ...summarizeSessionEntries(this.activeReviewSession.entries),
            remainingDueIds: this.review.reviewDueIds,
            upcomingCount: this.review.reviewQueueItems.filter((i) => !i.isDue).length,
            returnLabel: this.activeSession?.name?.trim() || "Practice",
        };
    }
    get activeWrongLabels(): readonly string[] {
        return stageWrongLabels(this.transientOverlay, this.currentEntry);
    }
    get responseKind() {
        return this.problem ? resolveResponseKind(this.problem) : "unknown";
    }
    get responseMode() {
        return inputModeFor(this.responseKind);
    }
    get isProblemMcq(): boolean {
        return this.responseMode === "choice";
    }
    get cannotSubmit(): boolean {
        return (
            !this.problem ||
            !this.isStageMounted ||
            this.submissionPending ||
            this.paused ||
            this.answerState.submitted ||
            this.responseMode === "unsupported" ||
            (this.isProblemMcq ? this.answerState.selectedChoice == null : !this.answerState.answer.trim())
        );
    }
    get hasEmbeddedChoices(): boolean {
        return /\s*\$?\s*\\textbf\{\(A\)\}/.test(this.problem?.statement ?? "");
    }
    get overlayAutoPaused(): boolean {
        return (
            this.sessionsModalOpen ||
            this.problemsModalOpen ||
            this.reviewModalOpen ||
            this.moreSheetOpen ||
            this.preferencesOpen ||
            modal.activeModal != null ||
            shell.mobileNavSheetOpen ||
            utilityPanel.activeView === "practice-settings"
        );
    }
    get perProblemLimitMs(): number | null {
        return this.settingsForm.perProblemSeconds != null ? this.settingsForm.perProblemSeconds * 1000 : null;
    }
    get problemRemainingMs(): number | null {
        return this.perProblemLimitMs != null && !this.answerState.submitted
            ? countdownRemainingMs(this.perProblemLimitMs, this.clock.elapsedMs - this.answerState.limitBaselineMs)
            : null;
    }
    get pauseTimeMs(): number {
        return this.problemRemainingMs ?? this.clock.elapsedMs;
    }
    get activeTargetPace() {
        return this.problem && this.perProblemLimitMs == null
            ? resolveSessionTargetPace(
                  this.problem,
                  this.settingsForm.targetPaceMode,
                  this.settingsForm.targetPaceSeconds,
              )
            : null;
    }
    get submittedDebriefAttempt() {
        return this.problem && this.answerState.submitted
            ? {
                  isCorrect: this.answerState.correct,
                  skipped: this.answerState.gaveUp,
                  elapsedMs: this.answerState.elapsedMs,
                  hintsUsed: this.coachCtrl.hintLevel,
                  triesUsed: this.answerState.triesUsed,
                  targetMs: this.activeTargetPace ? this.activeTargetPace.seconds * 1000 : null,
              }
            : null;
    }
    get suggestSlowRequeue(): boolean {
        if (
            !this.problem ||
            !this.submittedDebriefAttempt ||
            this.answerState.gaveUp ||
            this.isViewingPastAttempt ||
            this.review.isInReview ||
            this.isAssisted ||
            this.settingsForm.targetPaceMode === "off"
        ) {
            return false;
        }
        return classifyAttempt(this.submittedDebriefAttempt, this.problem).shouldSuggestRequeue;
    }
    get activePaceState() {
        return this.activeTargetPace && !this.answerState.submitted
            ? paceStatus(this.clock.elapsedMs, this.activeTargetPace.seconds)
            : null;
    }
    get showPaceCheckpoint(): boolean {
        return Boolean(
            !this.paused &&
            this.problem &&
            this.activeTargetPace &&
            !this.answerState.submitted &&
            (this.activePaceState === "over" || this.activePaceState === "slow") &&
            this.checkpointDismissedForId !== this.problem.id &&
            this.transientOverlay?.kind !== "problem",
        );
    }
    get hasAnswer(): boolean {
        return Boolean(this.problem) && hasComparableAnswer(this.problem!);
    }
    get answerContributionAvailable(): boolean {
        return Boolean(this.problem) && isReferenceAnswerMissing(this.problem!);
    }
    get isViewingPastAttempt(): boolean {
        if (this.transientOverlay || this.isReviewSession || !this.activeSession || !this.currentEntry || !this.problem)
            return false;
        const cid = canonicalProblemId(this.problem);
        return this.activeSession.entries.some(
            (e) => e.id !== this.currentEntry!.id && e.canonicalId === cid && e.position > this.currentEntry!.position,
        );
    }
    get problemSourceLabel(): string {
        return this.problem ? formatProblemSourceLabel(this.problem) : "";
    }
    get problemSourceLinks(): SourceLink[] {
        return this.capabilities.sourceLinks && this.answerState.submitted && this.problem
            ? mergeProblemAndTestSourceLinks(this.problem)
            : [];
    }
    get problemSourceHref(): string | null {
        return this.problemSourceLinks[0]?.url ?? null;
    }
    get resolvedAnswerLabel(): string | null {
        if (!this.problem || !this.hasAnswer) return null;
        if (this.isProblemMcq && this.problem.answer_index != null) {
            return `(${String.fromCharCode(65 + this.problem.answer_index)})`;
        }
        return this.problem.choices?.[this.problem.answer_index ?? 0] ?? null;
    }
    get steerOptions() {
        const current = this.problem;
        if (!current || this.transientOverlay || this.isReviewSession || !this.atLatest) return [];
        return STEERING_DIRECTIONS.map((dir) => ({
            id: dir.id,
            label: dir.label,
            enabled: canSteerDirection({
                problem: current,
                direction: dir.id,
                series: this.seriesOptions,
                problemRating: this.ratings.problemRating?.rating ?? null,
            }),
        }));
    }
    get overlayHeader(): PracticeOverlayHeader | null {
        return deriveOverlayHeader(this.transientOverlay, () => void this.exitTransientOverlay());
    }
    get footerCaption(): string {
        return deriveFooterCaption(
            this.transientOverlay,
            this.headerSessionName,
            this.isReviewSession ? this.displayPosition : null,
        );
    }
    get nextButtonLabel(): string {
        return deriveNextButtonLabel(this.transientOverlay, {
            isReviewSession: this.isReviewSession,
            atLatest: this.atLatest,
        });
    }
    get sourceHidden(): boolean {
        return (
            this.solverPrefs.hideSourceUntilSolved &&
            !this.answerState.submitted &&
            this.sourcePeekedForId !== this.problem?.id
        );
    }
    get canSkipCurrent(): boolean {
        if (this.answerState.submitted || this.transientOverlay || this.isReviewSessionComplete) return false;
        if (this.isReviewSession) return this.canForward;
        return true;
    }
    get showSkip(): boolean {
        return this.canSkipCurrent && !this.coachCtrl.active;
    }
    get showSkipInFocus(): boolean {
        return Boolean(!this.loading && this.problem && this.settingsForm.focusMode && this.canSkipCurrent);
    }
    get skipTitle(): string {
        return this.isReviewSession ? "Skip for now — stays due in Review" : "Skip and keep in Unfinished";
    }
    get skipAriaLabel(): string {
        return this.isReviewSession ? "Skip for now" : "Skip and keep work";
    }
    get skipInHeader(): boolean {
        return this.showSkip && this.coachCtrl.isMobile && !this.focusModeActive;
    }
    get isAssisted(): boolean {
        return isStageAssisted(this.transientOverlay, this.currentEntry);
    }

    get fallbackMoreOptions(): DropdownOption[] {
        return buildFallbackMoreOptions({
            showTimer: this.solverPrefs.showTimer,
            hideSourceUntilSolved: this.solverPrefs.hideSourceUntilSolved,
            focusMode: this.settingsForm.focusMode,
            problemReportsEnabled: this.capabilities.problemReports,
            showSkipInFocus: this.showSkipInFocus,
            showDebugOption: settings.debugMode,
            debugActive: this.debugMode,
            onOpenPreferences: () => {
                this.preferencesOpen = true;
            },
            onToggleTimer: () =>
                this.updateSolverPreferences({ ...this.solverPrefs, showTimer: !this.solverPrefs.showTimer }),
            onToggleHideSource: () =>
                this.updateSolverPreferences({
                    ...this.solverPrefs,
                    hideSourceUntilSolved: !this.solverPrefs.hideSourceUntilSolved,
                }),
            onToggleFocusMode: () => this.setFocusMode(!this.settingsForm.focusMode),
            onReport: () => this.openProblemReport(),
            onSkip: () => void this.handleSkip(),
            onToggleDebug: () => {
                this.debugPanelOpen = !this.debugPanelOpen;
            },
        });
    }

    // ── Reactive Sync Helpers ─────────────────────────────────────────────────
    static #hasStoredWhiteboardInk(key: string): boolean {
        if (typeof localStorage === "undefined") return false;
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return false;
            const parsed = JSON.parse(raw) as { items?: unknown } | null;
            return Array.isArray(parsed?.items) && parsed.items.length > 0;
        } catch {
            return false;
        }
    }

    async ensureWhiteboardLoaded(): Promise<WhiteboardStore> {
        const key = this.whiteboardPersistKey;
        if (this.whiteboardStore && this.#lastWhiteboardKey === key) {
            return this.whiteboardStore;
        }
        if (!this.#whiteboardMod) {
            this.#whiteboardLoadPromise ??= import("#lib/state/whiteboard.svelte.js")
                .then((mod) => {
                    this.#whiteboardMod = mod;
                    const currentKey = this.whiteboardPersistKey;
                    this.#lastWhiteboardKey = currentKey;
                    const restored = mod.WhiteboardStore.restore(currentKey);
                    const store = restored ? new mod.WhiteboardStore(restored) : new mod.WhiteboardStore();
                    this.whiteboardStore = store;
                    return store;
                })
                .catch((err) => {
                    this.#whiteboardLoadPromise = null;
                    throw err;
                });
            return this.#whiteboardLoadPromise;
        }
        const { WhiteboardStore: WbStore } = this.#whiteboardMod;
        if (this.#lastWhiteboardKey && this.whiteboardStore) {
            this.whiteboardStore.persist(this.#lastWhiteboardKey);
        }
        this.#lastWhiteboardKey = key;
        const restored = WbStore.restore(key);
        const store = restored ? new WbStore(restored) : new WbStore();
        this.whiteboardStore = store;
        return store;
    }

    syncWhiteboardKey(): void {
        const key = this.whiteboardPersistKey;
        if (key === this.#lastWhiteboardKey) return;
        if (this.#lastWhiteboardKey && this.whiteboardStore) {
            this.whiteboardStore.persist(this.#lastWhiteboardKey);
        }
        this.#lastWhiteboardKey = key;
        if (this.#whiteboardMod) {
            const { WhiteboardStore: WbStore } = this.#whiteboardMod;
            const restored = WbStore.restore(key);
            this.whiteboardStore = restored ? new WbStore(restored) : new WbStore();
        } else {
            // Avoid importing the ~218 KB Whiteboard/Asymptote engine until the user opens Scratchpad.
            const hasInk = PracticeController.#hasStoredWhiteboardInk(key);
            if (this.transientOverlay) {
                this.transientOverlayHasInk = hasInk;
            } else if (this.currentEntry && this.currentEntry.hasInk !== hasInk) {
                this.currentEntry.hasInk = hasInk;
            }
        }
    }

    syncWhiteboardInk(): void {
        if (!this.whiteboardStore || this.#lastWhiteboardKey !== this.whiteboardPersistKey) return;
        const nextHasInk = this.whiteboardStore.document.items.length > 0;
        if (this.transientOverlay) {
            this.transientOverlayHasInk = nextHasInk;
        } else if (this.currentEntry && this.currentEntry.hasInk !== nextHasInk) {
            this.currentEntry.hasInk = nextHasInk;
        }
    }

    syncPerProblemLimit(): void {
        const limit = this.perProblemLimitMs;
        if (limit === this.#lastLimitMs) return;
        this.#lastLimitMs = limit;
        if (limit == null) return;
        this.answerState.limitBaselineMs = rebaseCountdownBaseline(
            limit,
            this.clock.elapsedMs,
            this.answerState.limitBaselineMs,
        );
    }

    checkPerProblemLimitExpiry(): void {
        if (!this.clock.running || this.perProblemLimitMs !== this.#lastLimitMs) return;
        if (this.problemRemainingMs === 0) this.handleTimeExpired();
    }

    syncDraftDebounced(): void {
        const dirty = syncStageDraft(this.stageContext(), {
            hasProblem: this.problem != null,
            mountedStageKey: this.mountedStageKey,
            submitted: this.answerState.submitted,
            draftAnswer: this.answerState.answer,
            selectedChoice: this.answerState.selectedChoice,
            eliminatedChoices: this.answerState.eliminatedChoices,
        });
        if (!dirty || !this.problem) return;

        if (this.#draftSaveTimer) clearTimeout(this.#draftSaveTimer);
        const store = this.stageStore;
        const problemId = this.problem.id;
        // Do NOT return an `$effect` cleanup that cancels `#draftSaveTimer`: unrelated
        // reactive updates (like periodic `entry.elapsedMs` writes) re-run the effect,
        // where `syncStageDraft()` returns `null` because `entry` was already patched,
        // which would silently drop the pending draft write. Switching/unmounting stages
        // cancels or flushes `#draftSaveTimer` explicitly via `flushCurrentEntrySync` and `dispose`.
        this.#draftSaveTimer = setTimeout(() => {
            this.#draftSaveTimer = null;
            const liveElapsedMs =
                this.currentEntry?.id === dirty.entryId && this.isStageMounted
                    ? this.clock.liveElapsed()
                    : dirty.elapsedMs;
            if (this.isReviewSession) {
                this.#persistReviewSession();
            } else {
                void store?.updateEntry(dirty.entryId, {
                    draftAnswer: dirty.draftAnswer,
                    selectedChoice: dirty.selectedChoice,
                    eliminatedChoices: dirty.eliminatedChoices,
                    elapsedMs: liveElapsedMs,
                });
            }
            if (this.trainerSource.kind === "guest") {
                void this.trainerSource.saveAnswerDraft?.({
                    problemId,
                    answer: dirty.draftAnswer,
                    selectedChoice: dirty.selectedChoice,
                });
            }
        }, 1500);
    }

    startPeriodicElapsedSave(): () => void {
        const entry = this.currentEntry;
        const expectedStageKey = this.activeStageKey;
        const store = this.stageStore;
        const timer = setInterval(() => {
            if (!this.isStageMounted || this.mountedStageKey !== expectedStageKey) return;
            const elapsed = this.clock.liveElapsed();
            if (this.transientOverlay) this.transientOverlay.state.elapsedMs = elapsed;
            else if (entry && entry.status === "open") {
                entry.elapsedMs = elapsed;
                if (this.isReviewSession) this.#persistReviewSession();
                else void store?.updateEntry(entry.id, { elapsedMs: elapsed });
            }
        }, 30_000);
        return () => clearInterval(timer);
    }

    dispose(): void {
        if (this.#draftSaveTimer) {
            clearTimeout(this.#draftSaveTimer);
            this.#draftSaveTimer = null;
        }
        this.flushAllPending();
        this.settingsAutosave?.dispose();
        if (this.#lastWhiteboardKey && this.whiteboardStore) {
            this.whiteboardStore.persist(this.#lastWhiteboardKey);
        }
        this.practiceQueue.clear();
        this.coachCtrl.releaseOnDestroy();
    }

    // ── Settings, Modals & Stage Flushing ─────────────────────────────────────
    currentSettings(): PracticeSettings {
        return practiceSettingsFromForm(this.settingsForm);
    }
    applySettings(raw: PracticeSettings): void {
        this.settingsForm = createPracticeSettingsForm(raw);
    }

    updateSolverPreferences(next: PracticePreferences): void {
        this.solverPrefs = next;
        savePracticePreferences(next);
        this.settingsForm.triesPerProblem = next.triesPerProblem;
    }

    setFocusMode(value: boolean): void {
        this.settingsForm.focusMode = value;
        if (this.activeSession && this.sessionStore) {
            updateSessionFilters(this.activeSession, this.currentSettings());
            void this.sessionStore.updateSession(this.activeSession.id, { settings: this.activeSession.settings });
        }
        this.flushAllPending();
    }

    openProblemReport(emphasizeAnswer = false): void {
        openProblemReportModal({
            supabase: this.supabase,
            user: this.user,
            problem: this.problem,
            reportsEnabled: this.capabilities.problemReports,
            emphasizeAnswer,
        });
    }

    openSessionsModal(initialView: "list" | "activeEditor" = "list", anchor?: HTMLElement | null): void {
        if (anchor !== undefined) this.sessionsAnchorEl = anchor;
        this.sessionsModalInitialView = initialView;
        this.sessionsModalOpen = true;
    }

    openProblemsModal(tab: "all" | "unfinished" | "savedTab" = "all", anchor?: HTMLElement | null): void {
        if (anchor !== undefined) this.problemsAnchorEl = anchor;
        this.problemsInitialTab = tab;
        this.problemsModalOpen = true;
        if (this.review.isOnlineAuth) {
            void this.review.loadServerBookmarkIds().then(() => this.review.hydrateExtraBookmarks());
        }
    }

    async openReviewModal(anchor?: HTMLElement | null, initialTab: "due" | "upcoming" | null = null): Promise<void> {
        if (anchor !== undefined) this.reviewAnchorEl = anchor;
        this.reviewInitialTab = initialTab;
        this.reviewModalOpen = true;
        const extraIds = this.reviewSession ? this.reviewSession.entries.map((e) => e.problemId) : [];
        await this.review.hydrateReviewQueueLabels(extraIds);
        if (this.reviewSession) {
            for (const entry of this.reviewSession.entries) {
                if (entry.sourceLabel.startsWith("Problem #")) {
                    const resolved = this.review.resolveProblemLabel(entry.problemId, entry.canonicalId);
                    if (resolved !== entry.sourceLabel) entry.sourceLabel = resolved;
                }
            }
        }
    }

    async finishSession(): Promise<void> {
        if (!this.fallbackRouteSession || this.sessionBusy) return;
        this.sessionBusy = true;
        try {
            await this.trainerSource.finishSession();
            await goto(resolve("practice"));
        } catch (e) {
            this.error = (e as Error).message;
            this.sessionBusy = false;
        }
    }

    stageContext(): StageContext {
        return {
            overlay: this.transientOverlay,
            session: this.stageSession,
            entry: this.currentEntry,
            store: this.stageStore,
        };
    }

    async submissionDependencies(problemId: number): Promise<string[] | undefined> {
        const result = await this.submissionWrites.get(problemId);
        return result?.operationId ? [result.operationId] : undefined;
    }

    #reviewStorageScope(): string {
        return this.user?.id ?? this.trainerSource.kind;
    }

    #persistReviewSession(): void {
        if (!this.reviewSession || (this.reviewSessionCompleted && !this.reviewSessionActive)) {
            saveVirtualReviewSnapshot(this.#reviewStorageScope(), null);
            return;
        }
        saveVirtualReviewSnapshot(this.#reviewStorageScope(), {
            active: this.reviewSessionActive,
            completed: this.reviewSessionCompleted,
            currentPosition: this.reviewSession.currentPosition,
            entries: this.reviewSession.entries,
        });
    }

    flushCurrentEntrySync(persistNow = false): void {
        if (persistNow && this.#draftSaveTimer) {
            clearTimeout(this.#draftSaveTimer);
            this.#draftSaveTimer = null;
        }
        if (!this.isStageMounted) return;
        flushStageDraft(
            this.stageContext(),
            {
                draftAnswer: this.answerState.answer,
                selectedChoice: this.answerState.selectedChoice,
                eliminatedChoices: this.answerState.eliminatedChoices,
                elapsedMs: this.clock.liveElapsed(),
                hintsUsed: this.coachCtrl.hintLevel,
            },
            persistNow,
        );
        if (this.isReviewSession) this.#persistReviewSession();
        if (persistNow && this.trainerSource.kind === "guest" && this.problem && !this.answerState.submitted) {
            void this.trainerSource.saveAnswerDraft?.({
                problemId: this.problem.id,
                answer: this.answerState.answer,
                selectedChoice: this.answerState.selectedChoice,
            });
        }
    }

    flushAllPending = (): void => {
        this.flushCurrentEntrySync(true);
        if (!this.settingsAutosave) return;
        this.settingsAutosave.set(this.currentSettings());
        void this.settingsAutosave.flush();
    };

    invalidateRatings(canonicalIds: number[]): void {
        // Avoid mutating the currently displayed reactive `this.problem.rating` to
        // `undefined` right on submit (which triggers an immediate redundant full
        // problem refetch). Evict `currentId` from `#problemCache` and clear cached
        // ratings on other entries so revisiting fetches the fresh server rating.
        const currentId = this.problem?.id ?? null;
        if (currentId != null && canonicalIds.includes(this.problem?.canonical_id ?? currentId)) {
            this.#problemCache.delete(currentId);
        }
        this.ratings.invalidate(
            Array.from(this.#problemCache.values(), (entry) => entry.problem).filter((p) => p.id !== currentId),
            canonicalIds,
        );
    }

    // ── Mounting, Fetching & Drawing ──────────────────────────────────────────
    mountStageFromState(
        p: ProblemRow,
        progress: ProblemProgress | null,
        state: {
            stageKey: string;
            source: PracticeHistoryEntry["source"];
            status: "open" | "solved" | "incorrect" | "revealed";
            correct?: boolean | null;
            draftAnswer: string;
            selectedChoice: number | null;
            eliminatedChoices: readonly number[];
            wrongAnswers: readonly string[];
            hintsUsed: number;
            elapsedMs: number;
        },
    ): void {
        if (this.#draftSaveTimer) {
            clearTimeout(this.#draftSaveTimer);
            this.#draftSaveTimer = null;
        }
        this.#problemCache.set(p.id, { problem: p, progress });
        this.problem = p;
        this.mountedStageKey = state.stageKey;
        this.currentProgress = progress;
        this.currentSource = state.source;
        this.error = null;
        this.sourcePeekedForId = null;
        this.debriefExpandedForId = null;
        this.coachCtrl.resetForProblem(state.hintsUsed);

        const isFinal = state.status !== "open";
        const resolvedCorrect =
            state.correct !== undefined
                ? state.correct
                : state.status === "solved"
                  ? true
                  : state.status === "incorrect"
                    ? false
                    : null;
        this.answerState = createPracticeAnswerState({
            answer: state.draftAnswer,
            selectedChoice: state.selectedChoice,
            eliminatedChoices: [...state.eliminatedChoices],
            submitted: isFinal,
            correct: resolvedCorrect,
            gaveUp: state.status === "revealed",
            elapsedMs: state.elapsedMs,
            triesUsed: state.wrongAnswers.length,
            hintsUsed: state.hintsUsed,
            triedAnswers: [...state.wrongAnswers],
        });
        this.solutionOpen = state.status === "revealed" || state.status === "incorrect";
        this.clock.reset(state.elapsedMs);
        this.loading = false;
        this.paused = false;
    }

    mountSessionEntry(
        entry: SessionEntry,
        p: ProblemRow,
        progress: ProblemProgress | null,
        source: PracticeHistoryEntry["source"] = "practice",
    ): void {
        this.mountStageFromState(p, progress, {
            stageKey: `entry:${entry.id}`,
            source,
            status: entry.status,
            draftAnswer: entry.draftAnswer,
            selectedChoice: entry.selectedChoice,
            eliminatedChoices: entry.eliminatedChoices,
            wrongAnswers: entry.wrongAnswers,
            hintsUsed: entry.hintsUsed,
            elapsedMs: entry.elapsedMs,
        });
    }

    async fetchProblemCached(problemId: number) {
        const cached = this.#problemCache.get(problemId);
        if (cached) return cached;
        const loaded = await this.trainerSource.getProblem(problemId);
        if (!loaded) return null;
        const entry = { problem: loaded.problem, progress: loaded.progress };
        this.#problemCache.set(loaded.problem.id, entry);
        return entry;
    }

    activeSessionSettings(): PracticeSettings {
        if (this.hasSessionUI && this.activeSession) {
            return { ...this.activeSession.settings, focusMode: this.settingsForm.focusMode };
        }
        return this.currentSettings();
    }

    syncDrawStateToSession(target: PracticeSessionModel): void {
        this.session.shownIds.clear();
        for (const e of target.entries) {
            this.session.shownIds.add(e.canonicalId);
            this.session.shownIds.add(e.problemId);
        }
        this.session.drawIndex = target.entries.length;
        const preset: BuiltInPresetId | null = activeUncustomizedPreset(target, this.seriesOptions);
        this.practiceQueue.configure(target.settings, preset);
    }

    configureQueueForActiveSession(): void {
        if (this.activeSession) {
            const preset: BuiltInPresetId | null = activeUncustomizedPreset(this.activeSession, this.seriesOptions);
            this.practiceQueue.configure(this.activeSession.settings, preset);
        } else {
            const s = this.currentSettings();
            this.practiceQueue.configure(s, identifyPreset(s, this.seriesOptions));
        }
    }

    async mountSessionCurrentEntry(target: PracticeSessionModel): Promise<void> {
        const isReview = target === this.reviewSession;
        const entry = getCurrentEntry(target);
        if (!entry) {
            if (!isReview) await this.drawAndAppendNext();
            return;
        }
        const token = ++this.#loadToken;
        const cached = this.#problemCache.get(entry.problemId);
        if (!cached) {
            if (this.problem) this.drawingNext = true;
            else {
                this.loading = true;
                this.error = null;
            }
        }
        try {
            const loaded = cached ?? (await this.fetchProblemCached(entry.problemId));
            if (token !== this.#loadToken) return;
            if (!loaded) {
                this.mountedStageKey = null;
                this.error = "This problem could not be loaded.";
                this.loading = false;
                return;
            }
            if (isReview) {
                entry.problemId = loaded.problem.id;
                entry.canonicalId = canonicalProblemId(loaded.problem);
                entry.sourceLabel = formatProblemSourceLabel(loaded.problem);
            } else if (this.activeSession) {
                this.applySettings({
                    ...this.activeSession.settings,
                    triesPerProblem: this.solverPrefs.triesPerProblem,
                });
            }
            this.mountSessionEntry(entry, loaded.problem, loaded.progress, isReview ? "review" : "practice");
            if (!isReview) {
                this.syncDrawStateToSession(target);
                void this.practiceQueue.warm();
            } else {
                // Prefetch the next Review Queue problem in the background so Next is instant.
                // Index by array position (not 1-based `currentPosition`) because
                // `syncVirtualReviewSessionWithDue` can prune entries without renumbering.
                const currentIdx = target.entries.indexOf(entry);
                const nextEntry = currentIdx >= 0 ? target.entries[currentIdx + 1] : undefined;
                if (nextEntry && !this.#problemCache.has(nextEntry.problemId)) {
                    void this.fetchProblemCached(nextEntry.problemId).catch(() => undefined);
                }
            }
        } catch (e) {
            if (token !== this.#loadToken) return;
            this.mountedStageKey = null;
            this.error = (e as Error | null)?.message ?? "Could not load problem.";
            this.loading = false;
        } finally {
            if (token === this.#loadToken) {
                this.drawingNext = false;
            }
        }
    }

    async drawAndAppendNext(overrideSettings?: PracticeSettings): Promise<void> {
        const targetSession = this.activeSession;
        if (!targetSession || !this.sessionStore) return;
        const token = ++this.#loadToken;
        const hasExistingProblem = targetSession.entries.length > 0 && this.problem != null;

        this.flushCurrentEntrySync(true);
        if (hasExistingProblem) {
            this.drawingNext = true;
        } else {
            this.loading = true;
            this.error = null;
            this.problem = null;
            this.mountedStageKey = null;
            this.answerState = createPracticeAnswerState();
            this.solutionOpen = false;
            this.clock.reset(0);
            this.paused = false;
        }

        try {
            await this.ratings.resetOfflineRatingCenterAfterSync();
            const drawSettings = overrideSettings ?? targetSession.settings;
            const queuePreset: BuiltInPresetId | null = !overrideSettings
                ? activeUncustomizedPreset(targetSession, this.seriesOptions)
                : null;
            this.practiceQueue.configure(drawSettings, queuePreset);
            const result = await this.practiceQueue.take();
            if (token !== this.#loadToken) return;

            if (result.problem) {
                const p = result.problem;
                const cid = canonicalProblemId(p);
                this.session.shownIds.add(cid);
                this.session.shownIds.add(p.id);
                this.session.drawIndex += 1;

                const persisted = await this.sessionStore.appendEntry(targetSession.id, {
                    position: nextAppendPosition(targetSession),
                    problemId: p.id,
                    canonicalId: cid,
                    sourceLabel: formatProblemSourceLabel(p),
                    clientKey: generateClientKey("entry"),
                });
                if (token !== this.#loadToken) return;

                appendSessionEntry(targetSession, persisted);
                this.transientOverlay = null;
                this.mountSessionEntry(persisted, p, result.progress);
                if (overrideSettings) this.configureQueueForActiveSession();
                void this.practiceQueue.warm();
            } else {
                this.configureQueueForActiveSession();
                void this.practiceQueue.warm();
                if (hasExistingProblem) {
                    toasts.info(
                        overrideSettings
                            ? "No matching problem found for that step."
                            : "No new problems match this session's filters right now.",
                    );
                } else {
                    this.problem = null;
                    this.mountedStageKey = null;
                    this.currentSource = result.source;
                    this.currentProgress = null;
                }
            }
        } catch (e) {
            if (token !== this.#loadToken) return;
            this.configureQueueForActiveSession();
            if (hasExistingProblem) toasts.error((e as Error | null)?.message || "Could not load the next problem.");
            else this.error = (e as Error | null)?.message ?? "";
        } finally {
            if (token === this.#loadToken) {
                this.loading = false;
                this.drawingNext = false;
            }
        }
    }

    // ── Session Operations (delegated to practice-session-ops.ts) ─────────────
    #sessionOpsHost(): SessionOpsHost {
        return {
            storeState: this.storeState,
            sessionStore: this.sessionStore,
            seriesOptions: this.seriesOptions,
            focusMode: this.settingsForm.focusMode,
            hasProblem: this.problem != null,
            hasOverlay: this.transientOverlay != null || this.isReviewSession,
            hasCurrentEntry: this.currentEntry != null,
            flushCurrent: () => this.flushCurrentEntrySync(true),
            activateSession: (target, opts) => this.activateSessionModel(target, opts),
            startReviewQueuePass: (ids) => this.startReviewQueuePass(ids),
        };
    }

    async activateSessionModel(target: PracticeSessionModel, options?: { forceReloadQueue?: boolean }): Promise<void> {
        if (!this.sessionStore) return;
        const token = ++this.#loadToken;
        if (this.storeState.activeSessionId !== target.id || this.transientOverlay || this.isReviewSession) {
            this.flushCurrentEntrySync(true);
        }
        await ensureSessionEntriesLoaded(target, this.sessionStore);
        if (token !== this.#loadToken) return;
        this.transientOverlay = null;
        this.transientOverlayHasInk = false;
        this.reviewSessionActive = false;
        if (this.reviewSessionCompleted) {
            this.reviewSession = null;
            this.reviewSessionCompleted = false;
        }
        this.#persistReviewSession();
        this.storeState.activeSessionId = target.id;
        cacheActiveSessionName(this.user?.id ?? null, target.name);
        void this.sessionStore.setActiveSession(target.id);
        if (options?.forceReloadQueue) this.practiceQueue.clear();
        this.applySettings({ ...target.settings, triesPerProblem: this.solverPrefs.triesPerProblem });
        this.syncDrawStateToSession(target);
        await this.mountSessionCurrentEntry(target);
    }

    selectPresetSession(presetKey: BuiltInPresetId): Promise<void> {
        return selectOrCreatePresetSession(this.#sessionOpsHost(), presetKey);
    }

    async selectExistingSession(sessionId: string): Promise<void> {
        const target = this.storeState.sessions.find((s) => s.id === sessionId);
        if (!target) return;
        if (!this.transientOverlay && !this.isReviewSession && target.id === this.storeState.activeSessionId && this.problem != null)
            return;
        await this.activateSessionModel(target);
    }

    handleSavePresetCustomization(input: { presetKey: BuiltInPresetId; settings: PracticeSettings }): Promise<void> {
        return savePresetCustomization(this.#sessionOpsHost(), input);
    }

    handleSaveCustomSession(input: {
        mode: "temporary" | "persist";
        editSessionId: string | null;
        name: string;
        settings: PracticeSettings;
    }): Promise<void> {
        return saveCustomSession(this.#sessionOpsHost(), input);
    }

    handleArchiveCustomSession(sessionId: string): Promise<void> {
        return removeCustomSession(this.#sessionOpsHost(), sessionId, "archive");
    }

    handleDeleteCustomSession(sessionId: string): Promise<void> {
        return removeCustomSession(this.#sessionOpsHost(), sessionId, "delete");
    }

    async handleCountMatches(nextSettings: PracticeSettings): Promise<number> {
        if (!this.trainerSource.countMatches) return 0;
        return this.trainerSource.countMatches(nextSettings, createSession(), this.ratings.ratingCenter);
    }

    // ── Navigation & Overlays ─────────────────────────────────────────────────
    #moveSessionPosition(
        move: (s: PracticeSessionModel) => SessionEntry | null,
        options?: { clearOverlay?: boolean; target?: PracticeSessionModel | null },
    ): void {
        const target = options?.target ?? this.stageSession ?? this.activeSession;
        if (this.loading || this.drawingNext || !target) return;
        this.flushCurrentEntrySync(true);
        if (!move(target)) return;
        if (options?.clearOverlay) {
            this.transientOverlay = null;
            this.transientOverlayHasInk = false;
        }
        if (target === this.reviewSession) {
            this.reviewSessionActive = true;
            this.reviewSessionCompleted = false;
            this.#persistReviewSession();
        } else {
            this.reviewSessionActive = false;
            if (this.reviewSessionCompleted) {
                this.reviewSession = null;
                this.reviewSessionCompleted = false;
            }
            this.#persistReviewSession();
            void this.sessionStore?.updateSession(target.id, {
                currentPosition: target.currentPosition,
            });
        }
        void this.mountSessionCurrentEntry(target);
    }

    goBack = (): void => {
        if (this.canBack) this.#moveSessionPosition(stepBackPosition);
    };
    goForward = (): void => {
        if (this.canForward) this.#moveSessionPosition(stepForwardPosition);
    };
    jumpToEntryPosition = (pos: number): void =>
        this.#moveSessionPosition((s) => jumpToPosition(s, pos), { clearOverlay: true, target: this.activeSession });
    jumpToReviewPosition = (pos: number): void =>
        this.#moveSessionPosition((s) => jumpToPosition(s, pos), { clearOverlay: true, target: this.reviewSession });
    jumpToLatest = (): void => this.#moveSessionPosition(jumpToLatestPosition, { clearOverlay: true });

    handleDismissEntry = (entryId: string): void => {
        if (!this.activeSession || !this.sessionStore) return;
        if (dismissOpenEntry(this.activeSession, entryId)) {
            void this.sessionStore.updateEntry(entryId, { dismissed: true });
        }
    };

    handleClearUnfinished = (): void => {
        if (!this.activeSession || !this.sessionStore) return;
        const clearedIds = clearUnfinishedInSession(this.activeSession);
        if (clearedIds.length > 0) {
            void this.sessionStore.bulkDismissEntries(this.activeSession.id, clearedIds);
            toasts.info(`Cleared ${clearedIds.length} unfinished ${clearedIds.length === 1 ? "item" : "items"}`);
        }
    };

    async handleSkip(): Promise<void> {
        if (
            this.loading ||
            this.drawingNext ||
            this.paused ||
            !this.isStageMounted ||
            !this.problem ||
            !this.canSkipCurrent
        )
            return;
        const beforeStageKey = this.mountedStageKey;
        const hasDraftOrChoice = this.isProblemMcq
            ? this.answerState.selectedChoice != null
            : Boolean(this.answerState.answer.trim());
        const needsConfirm = shouldConfirmPracticeSkip({
            elapsedMs: this.clock.liveElapsed(),
            hasDraftOrChoice,
            eliminatedCount: this.answerState.eliminatedChoices.length,
            triesUsed: this.answerState.triesUsed,
            hintsUsed: this.coachCtrl.hintLevel,
            hasScratchInk: this.hasScratchInk,
        });
        if (needsConfirm) {
            const confirmed = await modal.confirm({
                title: "Skip this problem?",
                message: this.isReviewSession
                    ? "Your work stays saved while this review is open so you can go back to it, and this problem stays due in your review queue."
                    : "Your progress, draft, and time stay saved in Unfinished so you can come back to it later.",
                confirmLabel: "Skip problem",
                cancelLabel: "Keep trying",
            });
            if (
                !confirmed ||
                this.loading ||
                this.drawingNext ||
                this.paused ||
                !this.isStageMounted ||
                this.mountedStageKey !== beforeStageKey ||
                !this.problem ||
                !this.canSkipCurrent
            )
                return;
        }
        this.flushCurrentEntrySync(true);
        const session = this.stageSession;
        if (!session || !this.currentEntry) return;
        const token = ++this.#loadToken;
        const { entry, nextEntry } = skipOpenEntry(session, this.currentEntry.id);
        if (!entry) return;
        await this.stageStore?.updateEntry(entry.id, {
            dismissed: false,
            draftAnswer: entry.draftAnswer,
            selectedChoice: entry.selectedChoice,
            eliminatedChoices: entry.eliminatedChoices,
            elapsedMs: entry.elapsedMs,
            hintsUsed: entry.hintsUsed,
            assisted: entry.assisted,
        });
        if (token !== this.#loadToken) return;
        if (nextEntry) {
            await this.stageStore?.updateSession(session.id, { currentPosition: nextEntry.position });
            if (this.isReviewSession) this.#persistReviewSession();
            if (token !== this.#loadToken) return;
            await this.mountSessionCurrentEntry(session);
        } else if (!this.isReviewSession) {
            await this.drawAndAppendNext();
        }
    }

    async handleNextAfterSubmit(): Promise<void> {
        if (this.loading || this.drawingNext) return;
        if (this.transientOverlay) {
            await this.exitTransientOverlay();
            return;
        }
        if (this.isReviewSession) {
            if (!this.atLatest) {
                this.goForward();
            } else {
                this.flushCurrentEntrySync(true);
                this.reviewSessionCompleted = true;
                this.problem = null;
                this.mountedStageKey = null;
                this.paused = false;
                this.#persistReviewSession();
            }
            return;
        }
        if (!this.activeSession) return;
        if (!this.atLatest) this.goForward();
        else await this.drawAndAppendNext();
    }

    #overlayBackLabel(): string {
        if (this.isReviewSession) return "Back to Review";
        return this.activeSession ? `Back to ${this.activeSession.name}` : "Back to Practice";
    }

    async openTransientProblem(problemId: number): Promise<void> {
        const token = ++this.#loadToken;
        this.flushCurrentEntrySync(true);
        this.loading = true;
        this.error = null;
        try {
            const loaded = await this.fetchProblemCached(problemId);
            if (token !== this.#loadToken) return;
            if (!loaded) {
                this.mountedStageKey = null;
                this.error = "This problem could not be loaded.";
                this.loading = false;
                return;
            }
            const scratchKey = generateClientKey("problem");
            this.transientOverlay = {
                kind: "problem",
                problemId: loaded.problem.id,
                canonicalId: canonicalProblemId(loaded.problem),
                scratchKey,
                backLabel: this.#overlayBackLabel(),
                state: makeOverlayAttemptState(),
            };
            this.mountStageFromState(loaded.problem, loaded.progress, {
                stageKey: `overlay:${scratchKey}`,
                source: "library",
                status: "open",
                draftAnswer: "",
                selectedChoice: null,
                eliminatedChoices: [],
                wrongAnswers: [],
                hintsUsed: 0,
                elapsedMs: 0,
            });
        } catch (e) {
            if (token !== this.#loadToken) return;
            this.mountedStageKey = null;
            this.error = (e as Error | null)?.message ?? "Could not load problem.";
            this.loading = false;
        }
    }

    async startBlindRetry(problemId: number): Promise<void> {
        const token = ++this.#loadToken;
        this.flushCurrentEntrySync(true);
        this.loading = true;
        this.error = null;
        try {
            const loaded = await this.fetchProblemCached(problemId);
            if (token !== this.#loadToken) return;
            if (!loaded) {
                this.mountedStageKey = null;
                this.error = "This review problem could not be loaded.";
                this.loading = false;
                return;
            }
            const scratchKey = generateClientKey("retry");
            this.transientOverlay = {
                kind: "retry",
                problemId: loaded.problem.id,
                canonicalId: canonicalProblemId(loaded.problem),
                scratchKey,
                backLabel: this.#overlayBackLabel(),
                state: makeOverlayAttemptState(),
            };
            this.mountStageFromState(loaded.problem, loaded.progress, {
                stageKey: `overlay:${scratchKey}`,
                source: "review",
                status: "open",
                draftAnswer: "",
                selectedChoice: null,
                eliminatedChoices: [],
                wrongAnswers: [],
                hintsUsed: 0,
                elapsedMs: 0,
            });
            toasts.info("Blind retry · Previous work hidden");
        } catch (e) {
            if (token !== this.#loadToken) return;
            this.mountedStageKey = null;
            this.error = (e as Error | null)?.message ?? "Could not load review problem.";
            this.loading = false;
        }
    }

    #resolveReviewLabel = (id: number): string => {
        const cached = this.#problemCache.get(id);
        return cached ? formatProblemSourceLabel(cached.problem) : this.review.resolveProblemLabel(id);
    };

    async startReviewQueuePass(
        problemIds: readonly number[],
        options?: { startProblemId?: number },
    ): Promise<void> {
        this.flushCurrentEntrySync(true);
        this.transientOverlay = null;
        this.transientOverlayHasInk = false;
        const session = createVirtualReviewSession(problemIds, {
            startProblemId: options?.startProblemId,
            resolveLabel: this.#resolveReviewLabel,
        });
        this.reviewSession = session;
        this.reviewSessionActive = true;
        if (session.entries.length === 0) {
            ++this.#loadToken;
            this.reviewSessionCompleted = true;
            this.problem = null;
            this.mountedStageKey = null;
            this.error = null;
            this.loading = false;
            this.paused = false;
            this.#persistReviewSession();
            return;
        }
        this.reviewSessionCompleted = false;
        this.problem = null;
        this.mountedStageKey = null;
        this.#persistReviewSession();
        await this.mountSessionCurrentEntry(session);
        if (this.reviewSession === session && this.reviewSessionActive && !this.error) {
            toasts.info("Blind retry · Previous work hidden");
        }
    }

    async startDueReviewPass(startProblemId?: number): Promise<void> {
        if (!this.review.isOnlineAuth) return;
        const due = this.review.reviewDueIds;
        if (this.reviewSession && !this.reviewSessionCompleted && this.reviewSession.entries.length > 0) {
            syncVirtualReviewSessionWithDue(this.reviewSession, due, this.#resolveReviewLabel);
            if (this.reviewSession.entries.length > 0) {
                if (startProblemId != null) {
                    const existing = this.reviewSession.entries.find(
                        (e) => e.problemId === startProblemId || e.canonicalId === startProblemId,
                    );
                    if (existing) {
                        this.jumpToReviewPosition(existing.position);
                        return;
                    }
                } else {
                    if (this.isReviewSession && !this.transientOverlay) return;
                    this.flushCurrentEntrySync(true);
                    this.transientOverlay = null;
                    this.transientOverlayHasInk = false;
                    this.reviewSessionActive = true;
                    this.#persistReviewSession();
                    await this.mountSessionCurrentEntry(this.reviewSession);
                    toasts.info("Resumed Review");
                    return;
                }
            }
        }
        await this.startReviewQueuePass(due, { startProblemId });
    }

    async restoreSavedReviewSession(allowActivate: boolean): Promise<boolean> {
        if (!this.review.isOnlineAuth) return false;
        const saved = loadVirtualReviewSnapshot(this.#reviewStorageScope());
        if (!saved) return false;
        if (saved.completed && !saved.active) {
            saveVirtualReviewSnapshot(this.#reviewStorageScope(), null);
            return false;
        }
        const due = this.review.reviewDueIds;
        if (!saved.completed) {
            syncVirtualReviewSessionWithDue(saved.session, due, this.#resolveReviewLabel);
        }
        if (saved.session.entries.length === 0 && !saved.active) {
            saveVirtualReviewSnapshot(this.#reviewStorageScope(), null);
            return false;
        }
        this.reviewSession = saved.session;
        this.reviewSessionCompleted = saved.completed || saved.session.entries.length === 0;
        if (!allowActivate || !saved.active) {
            this.reviewSessionActive = false;
            return false;
        }
        this.reviewSessionActive = true;
        this.transientOverlay = null;
        this.transientOverlayHasInk = false;
        if (this.reviewSessionCompleted) {
            this.problem = null;
            this.mountedStageKey = null;
            this.loading = false;
            this.paused = false;
            return true;
        }
        await this.mountSessionCurrentEntry(saved.session);
        return true;
    }

    async exitTransientOverlay(): Promise<void> {
        ++this.#loadToken;
        this.flushCurrentEntrySync(true);
        this.transientOverlay = null;
        this.transientOverlayHasInk = false;
        if (this.isReviewSession && this.reviewSession) {
            if (!this.reviewSessionCompleted) await this.mountSessionCurrentEntry(this.reviewSession);
            else {
                this.problem = null;
                this.mountedStageKey = null;
                this.loading = false;
            }
            return;
        }
        if (this.activeSession) await this.mountSessionCurrentEntry(this.activeSession);
    }

    async exitReviewSession(): Promise<void> {
        ++this.#loadToken;
        this.flushCurrentEntrySync(true);
        this.transientOverlay = null;
        this.transientOverlayHasInk = false;
        this.reviewSessionActive = false;
        if (this.reviewSessionCompleted) {
            this.reviewSession = null;
            this.reviewSessionCompleted = false;
        }
        this.#persistReviewSession();
        if (this.activeSession) await this.mountSessionCurrentEntry(this.activeSession);
    }

    handleViewFromReviewModal = (problemId: number): void => {
        if (!this.isReviewSession) {
            const openEntry = this.activeSession?.entries.find(
                (e) => e.status === "open" && (e.problemId === problemId || e.canonicalId === problemId),
            );
            if (openEntry) {
                this.jumpToEntryPosition(openEntry.position);
                return;
            }
        }
        void this.openTransientProblem(problemId);
    };

    // ── Grading, Reveal, Give Up, Pause & Steering ────────────────────────────
    async submitAnswer(force = false): Promise<void> {
        if (!this.isStageMounted) return;
        await executePracticeSubmit({
            force,
            gradeImmediately: this.behavior.gradeImmediately,
            problem: this.problem,
            answerState: this.answerState,
            paused: this.paused,
            isProblemMcq: this.isProblemMcq,
            responseKind: this.responseKind,
            hasAnswer: this.hasAnswer,
            triesPerProblem: this.settingsForm.triesPerProblem,
            elapsedMs: Math.max(0, Date.now() - this.clock.startedAt),
            hintLevel: this.coachCtrl.hintLevel,
            hintsAvailable: this.coachCtrl.hintsAvailable,
            activeTargetPaceSeconds: this.activeTargetPace?.seconds ?? null,
            targetPaceMode: this.settingsForm.targetPaceMode,
            hasUser: Boolean(this.user),
            trainerSource: this.trainerSource,
            coachEnabled: this.capabilities.coach,
            currentSource: this.currentSource,
            currentSessionNumericId: this.currentSessionNumericId,
            stage: this.stageContext(),
            submissionWrites: this.submissionWrites,
            attemptCount: this.attempts.length,
            onTriggerFeedback: (animate) => this.answerFeedback?.trigger(animate),
            onDuplicateGuessToast: () => toasts.warning("You already tried that answer."),
            onFlashHint: () => this.coachCtrl.flashHint(),
            onSubmissionPendingChange: (pending) => {
                this.submissionPending = pending;
            },
            onPersistError: (message) => {
                this.error = message;
            },
            onAttemptFinalized: ({ isCorrect, attempt }) => {
                this.coachCtrl.closeIfEmpty();
                this.solutionOpen = isCorrect === false;
                this.attempts = [...this.attempts, attempt];
                if (this.isReviewSession) {
                    queueMicrotask(() => this.#persistReviewSession());
                }
            },
            onRecordCoachConclusion: (p, cid) => coach.recordWorkConclusion(p, cid),
            onInvalidateRatings: (ids) => this.invalidateRatings(ids),
            onAdvanceOfflineShadow: (ok) => this.ratings.advanceOfflineShadow(ok),
            onRefreshPlayerRating: (after) => {
                if (this.trainerSource.kind === "online") this.ratings.refreshPlayerRating(after);
            },
            onGraduateReview: (cid) => this.review.graduateProblem(cid),
            onScheduleRetry: (cid, reason, days) => {
                void this.review.scheduleRetry(cid, reason, days);
            },
        });
    }

    #completeAsRevealed(elapsed: number): void {
        if (!this.problem) return;
        const cid = canonicalProblemId(this.problem);
        this.coachCtrl.markAnchorSkipped(this.problem.id);
        this.answerState.attemptIndex = this.attempts.length;
        this.attempts = [
            ...this.attempts,
            {
                problemId: this.problem.id,
                selectedChoice: this.answerState.selectedChoice,
                correct: null,
                elapsedMs: elapsed,
                skipped: true,
                flagged: this.answerState.flagged,
            },
        ];
        if (this.user || this.trainerSource.kind === "offline" || this.trainerSource.kind === "guest") {
            const recorded = this.trainerSource.recordSubmission({
                problemId:
                    this.trainerSource.kind === "guest"
                        ? (this.problem.canonical_id ?? this.problem.id)
                        : this.problem.id,
                selectedChoice: null,
                isCorrect: null,
                skipped: true,
                flagged: this.answerState.flagged,
                elapsedMs: elapsed,
                source: this.currentSource,
                sessionId: this.currentSessionNumericId,
                hintsUsed: this.coachCtrl.hintLevel,
                targetMs: this.activeTargetPace ? this.activeTargetPace.seconds * 1000 : null,
            });
            this.submissionWrites.set(this.problem.id, recorded);
            void recorded.catch((e) => console.error("Failed to record reveal:", e));
            if (this.capabilities.coach) {
                coach.recordWorkConclusion(
                    recorded.then((r) => r.submissionId),
                    this.problem.canonical_id ?? this.problem.id,
                );
            }
        }
        this.answerState.elapsedMs = elapsed;
        this.answerState.hintsUsed = this.coachCtrl.hintLevel;
        this.answerState.gaveUp = true;
        this.answerState.submitted = true;
        this.coachCtrl.closeIfEmpty();
        this.solutionOpen = true;
        finalizeStageAttempt(this.stageContext(), {
            status: "revealed",
            correct: null,
            gaveUp: true,
            elapsedMs: elapsed,
            hintsUsed: this.coachCtrl.hintLevel,
        });
        if (this.isReviewSession) this.#persistReviewSession();
        if (this.review.isOnlineAuth && this.problem.standalone !== false) {
            void this.review.scheduleRetry(cid, "skipped", DEFAULT_REQUEUE_DAYS);
        }
    }

    handleTimeExpired(): void {
        if (this.paused || !this.isStageMounted || !this.problem || this.loading || this.answerState.submitted) return;
        const hasInput = this.isProblemMcq
            ? this.answerState.selectedChoice != null
            : Boolean(this.answerState.answer.trim());
        if (hasInput) void this.submitAnswer(true);
        else this.#completeAsRevealed(this.clock.liveElapsed());
    }

    async handleGiveUp(): Promise<void> {
        if (this.loading || this.paused || !this.isStageMounted || !this.problem || this.answerState.submitted) return;
        const beforeStageKey = this.mountedStageKey;
        const confirmed = await modal.confirm({
            title: "See the solution?",
            message:
                this.review.isOnlineAuth && this.problem.standalone !== false
                    ? `This ends your attempt as unsolved and queues a blind re-solve in ${DEFAULT_REQUEUE_DAYS} days. Your work stays saved in Problems.`
                    : "This ends your attempt as unsolved. Your work stays saved in Problems.",
            confirmLabel: "See solution",
            cancelLabel: "Keep trying",
        });
        if (
            !confirmed ||
            !this.isStageMounted ||
            this.mountedStageKey !== beforeStageKey ||
            !this.problem ||
            this.answerState.submitted
        )
            return;
        this.#completeAsRevealed(this.clock.liveElapsed());
    }

    togglePause = (): void => {
        if (!this.behavior.allowPause || !this.isStageMounted || !this.problem || this.loading || this.answerState.submitted)
            return;
        if (this.paused) {
            this.clock.startedAt = Date.now() - this.answerState.elapsedMs;
            this.paused = false;
        } else {
            this.answerState.elapsedMs = this.clock.liveElapsed();
            this.flushCurrentEntrySync(true);
            if (this.showWhiteboard) utilityPanel.close();
            this.paused = true;
        }
    };

    handleSteer = (direction: SteeringDirection): void => {
        if (
            this.loading ||
            this.drawingNext ||
            this.paused ||
            !this.isStageMounted ||
            !this.problem ||
            !this.atLatest ||
            this.transientOverlay
        )
            return;
        const steered = buildSteeredSettings({
            problem: this.problem,
            direction,
            baseSettings: this.activeSessionSettings(),
            series: this.seriesOptions,
            problemRating: this.ratings.problemRating?.rating ?? null,
        });
        if (!steered) {
            toasts.info("No matching problem in that direction.");
            return;
        }
        const label = direction === "easier" ? "Easier" : direction === "harder" ? "Harder" : "Similar difficulty";
        toasts.info(`${label} · One problem`);
        void this.drawAndAppendNext(steered);
    };

    // ── Mount Hydration ───────────────────────────────────────────────────────
    async hydrate(): Promise<void> {
        this.solverPrefs = loadPracticePreferences();
        const seriesPromise = this.trainerSource.getSeriesOptions().catch((e) => {
            console.error("Failed to fetch series options:", e);
            return [] as SeriesOption[];
        });
        // Warm the tag catalog in the background so opening Session Editor or
        // Filters renders tags immediately without a loading delay.
        if (this.supabase) {
            void fetchAllTags(this.supabase).catch(() => {});
        }

        const useOnlineBootstrap = Boolean(this.hasSessionUI && this.user && this.trainerSource.kind === "online");
        const bootstrapPromise = useOnlineBootstrap
            ? fetchPracticeBootstrap(this.supabase, this.#params.getRequestedSessionId()).catch((e) => {
                  console.error("Failed to fetch practice bootstrap:", e);
                  return null;
              })
            : null;

        if (!useOnlineBootstrap && this.review.isOnlineAuth) {
            void this.review.refreshDebriefs();
            void this.review.loadServerBookmarkIds();
            this.ratings.loadInitialPlayerRating();
        }

        if (this.hasSessionUI) {
            await hydratePracticeOnlineWorkspace({
                supabase: this.supabase,
                user: this.user,
                trainerSource: this.trainerSource,
                seriesPromise,
                bootstrapPromise,
                requestedSessionId: this.#params.getRequestedSessionId(),
                requestedProblem: this.#params.getRequestedProblem(),
                requestedRetryProblemId: this.#params.getRequestedRetryProblemId(),
                startReviewQueue: this.#params.getStartReviewQueue(),
                onSessionStore: (store) => {
                    this.sessionStore = store;
                },
                onSeriesOptions: (options) => {
                    this.seriesOptions = options;
                },
                onStoreState: (state) => {
                    this.storeState = state;
                },
                getStoreState: () => this.storeState,
                onSeedPlayerRating: (rating) => {
                    this.ratings.seedPlayerRating(rating);
                },
                onSeedDebriefs: (debriefs) => {
                    this.review.seedDebriefs(debriefs);
                },
                onSeedProblemCache: (problem) => {
                    this.#problemCache.set(problem.id, { problem, progress: problem.progress ?? null });
                },
                onBootstrapFallback: useOnlineBootstrap
                    ? () => {
                          if (!this.review.isOnlineAuth) return;
                          void this.review.refreshDebriefs();
                          void this.review.loadServerBookmarkIds();
                          this.ratings.loadInitialPlayerRating();
                      }
                    : undefined,
                refreshDebriefs: () => this.review.refreshDebriefs(),
                getAllDebriefs: () => this.review.allDebriefs,
                syncDrawStateToSession: (s) => this.syncDrawStateToSession(s),
                activateSession: (s) => this.activateSessionModel(s),
                selectPresetSession: (k) => this.selectPresetSession(k),
                openTransientProblem: (id) => this.openTransientProblem(id),
                startBlindRetry: (id) => this.startBlindRetry(id),
                startReviewQueuePass: (ids) => this.startReviewQueuePass(ids),
                startDueReviewPass: () => this.startDueReviewPass(),
                restoreSavedReviewSession: (allowActivate) => this.restoreSavedReviewSession(allowActivate),
                openHandoffSession: (h) => openHandoffSession(this.#sessionOpsHost(), h),
                onError: (msg) => {
                    this.error = msg;
                    this.loading = false;
                },
            });
            return;
        }

        await hydratePracticeFallbackRoute({
            sessionParam: this.#params.getSessionParam(),
            trainerSource: this.trainerSource,
            seriesPromise,
            triesPerProblem: this.solverPrefs.triesPerProblem,
            onSessionStore: (store) => {
                this.sessionStore = store;
            },
            onSeriesOptions: (options) => {
                this.seriesOptions = options;
            },
            onFallbackRouteSession: (row) => {
                this.fallbackRouteSession = row;
            },
            onApplySettings: (s, focusMode) => {
                this.settingsForm.focusMode = focusMode;
                this.applySettings(s);
            },
            getCurrentSettings: () => this.currentSettings(),
            getFormat: () => this.settingsForm.format,
            onSettingsAutosave: (saver) => {
                this.settingsAutosave = saver;
            },
            onStoreState: (state) => {
                this.storeState = state;
            },
            onSeedShownIds: (ids) => {
                for (const id of ids) this.session.shownIds.add(id);
                this.session.drawIndex = ids.length;
            },
            fetchProblemCached: (id) => this.fetchProblemCached(id),
            mountSessionCurrentEntry: (s) => this.mountSessionCurrentEntry(s),
            drawAndAppendNext: () => this.drawAndAppendNext(),
            onError: (msg) => {
                this.error = msg;
                this.loading = false;
            },
        });
    }
}
