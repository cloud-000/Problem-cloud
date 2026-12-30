import type { SupabaseClient, User } from "@supabase/supabase-js";
import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import type { Database } from "#lib/types/database.types.js";
import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
import type { ProblemAnswer } from "#lib/components/problem/index.js";
import { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";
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
    finalizeStageAttempt,
    flushStageDraft,
    isStageAssisted,
    isStageTargetMounted,
    makeOverlayAttemptState,
    markStageAssisted,
    recordStageHint,
    stageTargetKey,
    stageWrongLabels,
    syncStageDraft,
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

export const SKIP_CONFIRM_MIN_ELAPSED_MS = 3000;

/**
 * Only ask for confirmation before skipping a practice problem when the student
 * has spent meaningful time (>= 3s) or entered work (answer/choice/eliminations/
 * wrong tries/hints/scratchpad ink), or when skipping a transient overlay.
 */
export function shouldConfirmPracticeSkip(input: {
    isTransient: boolean;
    elapsedMs: number;
    hasDraftOrChoice: boolean;
    eliminatedCount: number;
    triesUsed: number;
    hintsUsed: number;
    hasScratchInk: boolean;
}): boolean {
    if (input.isTransient) return true;
    if (input.elapsedMs >= SKIP_CONFIRM_MIN_ELAPSED_MS) return true;
    return (
        input.hasDraftOrChoice ||
        input.eliminatedCount > 0 ||
        input.triesUsed > 0 ||
        input.hintsUsed > 0 ||
        input.hasScratchInk
    );
}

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

    whiteboardStore = $state<WhiteboardStore>(new WhiteboardStore());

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
    get currentEntry(): SessionEntry | null {
        return this.transientOverlay ? null : this.activeSession ? getCurrentEntry(this.activeSession) : null;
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
        return this.hasSessionUI
            ? this.activeSession?.name?.trim() || "For You"
            : this.fallbackRouteSession?.name?.trim() || "Practice";
    }
    get currentSessionNumericId(): number | null {
        return this.transientOverlay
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
        return this.transientOverlay ? true : this.activeSession ? isAtLatest(this.activeSession) : true;
    }
    get isLatest(): boolean {
        return this.transientOverlay
            ? true
            : this.activeSession
              ? isAtLatest(this.activeSession) && !this.answerState.submitted
              : true;
    }
    get canBack(): boolean {
        return !this.transientOverlay && this.activeSession ? canGoBack(this.activeSession) : false;
    }
    get canForward(): boolean {
        return !this.transientOverlay && this.activeSession ? canGoForward(this.activeSession) : false;
    }
    get displayPosition() {
        return !this.transientOverlay && this.activeSession && this.currentEntry
            ? getEntryDisplayPosition(this.activeSession, this.currentEntry)
            : null;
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
        if (this.transientOverlay || !this.activeSession || !this.currentEntry || !this.problem) return false;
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
        if (!current || this.transientOverlay || !this.atLatest) return [];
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
        return deriveFooterCaption(this.transientOverlay, this.headerSessionName);
    }
    get nextButtonLabel(): string {
        return deriveNextButtonLabel(this.transientOverlay);
    }
    get sourceHidden(): boolean {
        return (
            this.solverPrefs.hideSourceUntilSolved &&
            !this.answerState.submitted &&
            this.sourcePeekedForId !== this.problem?.id
        );
    }
    get showSkip(): boolean {
        return !this.answerState.submitted && !this.coachCtrl.active && this.transientOverlay?.kind !== "problem";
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
            showSkipInFocus: Boolean(
                !this.loading &&
                !this.answerState.submitted &&
                this.problem &&
                this.settingsForm.focusMode &&
                this.transientOverlay?.kind !== "problem",
            ),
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
    syncWhiteboardKey(): void {
        const key = this.whiteboardPersistKey;
        if (key === this.#lastWhiteboardKey) return;
        if (this.#lastWhiteboardKey) this.whiteboardStore.persist(this.#lastWhiteboardKey);
        this.#lastWhiteboardKey = key;
        const restored = WhiteboardStore.restore(key);
        this.whiteboardStore = restored ? new WhiteboardStore(restored) : new WhiteboardStore();
    }

    syncWhiteboardInk(): void {
        if (this.#lastWhiteboardKey !== this.whiteboardPersistKey) return;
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

    syncDraftDebounced(): (() => void) | undefined {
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
        const store = this.sessionStore;
        const problemId = this.problem.id;
        this.#draftSaveTimer = setTimeout(() => {
            this.#draftSaveTimer = null;
            const liveElapsedMs =
                this.currentEntry?.id === dirty.entryId ? this.currentEntry.elapsedMs : dirty.elapsedMs;
            void store?.updateEntry(dirty.entryId, {
                draftAnswer: dirty.draftAnswer,
                selectedChoice: dirty.selectedChoice,
                eliminatedChoices: dirty.eliminatedChoices,
                elapsedMs: liveElapsedMs,
            });
            if (this.trainerSource.kind === "guest") {
                void this.trainerSource.saveAnswerDraft?.({
                    problemId,
                    answer: dirty.draftAnswer,
                    selectedChoice: dirty.selectedChoice,
                });
            }
        }, 250);
        return () => {
            if (this.#draftSaveTimer) {
                clearTimeout(this.#draftSaveTimer);
                this.#draftSaveTimer = null;
            }
        };
    }

    startPeriodicElapsedSave(): () => void {
        const entry = this.currentEntry;
        const expectedStageKey = this.activeStageKey;
        const store = this.sessionStore;
        const timer = setInterval(() => {
            if (!this.isStageMounted || this.mountedStageKey !== expectedStageKey) return;
            const elapsed = this.clock.liveElapsed();
            if (this.transientOverlay) this.transientOverlay.state.elapsedMs = elapsed;
            else if (entry && entry.status === "open") {
                entry.elapsedMs = elapsed;
                void store?.updateEntry(entry.id, { elapsedMs: elapsed });
            }
        }, 5000);
        return () => clearInterval(timer);
    }

    dispose(): void {
        if (this.#draftSaveTimer) {
            clearTimeout(this.#draftSaveTimer);
            this.#draftSaveTimer = null;
        }
        this.flushAllPending();
        this.settingsAutosave?.dispose();
        if (this.#lastWhiteboardKey) this.whiteboardStore.persist(this.#lastWhiteboardKey);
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

    async openReviewModal(anchor?: HTMLElement | null): Promise<void> {
        if (anchor !== undefined) this.reviewAnchorEl = anchor;
        this.reviewModalOpen = true;
        await this.review.hydrateReviewQueueLabels();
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
            session: this.activeSession,
            entry: this.currentEntry,
            store: this.sessionStore,
        };
    }

    async submissionDependencies(problemId: number): Promise<string[] | undefined> {
        const result = await this.submissionWrites.get(problemId);
        return result?.operationId ? [result.operationId] : undefined;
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
    }

    flushAllPending = (): void => {
        this.flushCurrentEntrySync(true);
        if (!this.settingsAutosave) return;
        this.settingsAutosave.set(this.currentSettings());
        void this.settingsAutosave.flush();
    };

    invalidateRatings(canonicalIds: number[]): void {
        this.ratings.invalidate(
            [this.problem, ...Array.from(this.#problemCache.values(), (entry) => entry.problem)],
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
        this.answerState = createPracticeAnswerState({
            answer: state.draftAnswer,
            selectedChoice: state.selectedChoice,
            eliminatedChoices: [...state.eliminatedChoices],
            submitted: isFinal,
            correct: state.status === "solved" ? true : state.status === "incorrect" ? false : null,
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

    mountSessionEntry(entry: SessionEntry, p: ProblemRow, progress: ProblemProgress | null): void {
        this.mountStageFromState(p, progress, {
            stageKey: `entry:${entry.id}`,
            source: "practice",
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
        const entry = getCurrentEntry(target);
        if (!entry) {
            await this.drawAndAppendNext();
            return;
        }
        const token = ++this.#loadToken;
        const cached = this.#problemCache.get(entry.problemId);
        if (!cached && !this.problem) {
            this.loading = true;
            this.error = null;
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
            if (this.activeSession) {
                this.applySettings({
                    ...this.activeSession.settings,
                    triesPerProblem: this.solverPrefs.triesPerProblem,
                });
            }
            this.mountSessionEntry(entry, loaded.problem, loaded.progress);
            this.syncDrawStateToSession(target);
            void this.practiceQueue.warm();
        } catch (e) {
            if (token !== this.#loadToken) return;
            this.mountedStageKey = null;
            this.error = (e as Error | null)?.message ?? "Could not load problem.";
            this.loading = false;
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
            hasOverlay: this.transientOverlay != null,
            hasCurrentEntry: this.currentEntry != null,
            flushCurrent: () => this.flushCurrentEntrySync(true),
            activateSession: (target, opts) => this.activateSessionModel(target, opts),
            startReviewQueuePass: (ids) => this.startReviewQueuePass(ids),
        };
    }

    async activateSessionModel(target: PracticeSessionModel, options?: { forceReloadQueue?: boolean }): Promise<void> {
        if (!this.sessionStore) return;
        const token = ++this.#loadToken;
        if (this.storeState.activeSessionId !== target.id || this.transientOverlay) {
            this.flushCurrentEntrySync(true);
        }
        await ensureSessionEntriesLoaded(target, this.sessionStore);
        if (token !== this.#loadToken) return;
        this.transientOverlay = null;
        this.transientOverlayHasInk = false;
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
        if (!this.transientOverlay && target.id === this.storeState.activeSessionId && this.problem != null) return;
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
    #moveSessionPosition(move: (s: PracticeSessionModel) => SessionEntry | null, clearOverlay = false): void {
        if (this.loading || this.drawingNext || !this.activeSession) return;
        this.flushCurrentEntrySync(true);
        if (!move(this.activeSession)) return;
        if (clearOverlay) {
            this.transientOverlay = null;
            this.transientOverlayHasInk = false;
        }
        void this.sessionStore?.updateSession(this.activeSession.id, {
            currentPosition: this.activeSession.currentPosition,
        });
        void this.mountSessionCurrentEntry(this.activeSession);
    }

    goBack = (): void => {
        if (this.canBack) this.#moveSessionPosition(stepBackPosition);
    };
    goForward = (): void => {
        if (this.canForward) this.#moveSessionPosition(stepForwardPosition);
    };
    jumpToEntryPosition = (pos: number): void => this.#moveSessionPosition((s) => jumpToPosition(s, pos), true);
    jumpToLatest = (): void => this.#moveSessionPosition(jumpToLatestPosition, true);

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

    async #advanceTransientOverlay(): Promise<boolean> {
        if (!this.transientOverlay) return false;
        if (this.transientOverlay.kind === "retry") {
            const { queueIds, queueIndex } = this.transientOverlay;
            if (queueIndex + 1 < queueIds.length) {
                await this.startBlindRetry(queueIds[queueIndex + 1]!, {
                    queueIds,
                    queueIndex: queueIndex + 1,
                    silentToast: true,
                });
                return true;
            }
        }
        await this.exitTransientOverlay();
        return true;
    }

    async handleSkip(): Promise<void> {
        if (
            this.loading ||
            this.drawingNext ||
            this.paused ||
            !this.isStageMounted ||
            !this.problem ||
            this.answerState.submitted
        )
            return;
        const beforeStageKey = this.mountedStageKey;
        const isTransient = this.transientOverlay != null;
        const hasDraftOrChoice = this.isProblemMcq
            ? this.answerState.selectedChoice != null
            : Boolean(this.answerState.answer.trim());
        const needsConfirm = shouldConfirmPracticeSkip({
            isTransient,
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
                message: isTransient
                    ? "This closes the current problem and returns you to your session."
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
                this.answerState.submitted
            )
                return;
        }
        this.flushCurrentEntrySync(true);
        if (await this.#advanceTransientOverlay()) return;
        if (!this.activeSession || !this.currentEntry) return;
        const activeSession = this.activeSession;
        const token = ++this.#loadToken;

        const { entry, nextEntry } = skipOpenEntry(activeSession, this.currentEntry.id);
        if (!entry) return;
        await this.sessionStore?.updateEntry(entry.id, {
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
            await this.sessionStore?.updateSession(activeSession.id, { currentPosition: nextEntry.position });
            if (token !== this.#loadToken) return;
            await this.mountSessionCurrentEntry(activeSession);
        } else {
            await this.drawAndAppendNext();
        }
    }

    async handleNextAfterSubmit(): Promise<void> {
        if (this.loading || this.drawingNext) return;
        if (await this.#advanceTransientOverlay()) return;
        if (!this.activeSession) return;
        if (!this.atLatest) this.goForward();
        else await this.drawAndAppendNext();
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
                backLabel: this.activeSession ? `Back to ${this.activeSession.name}` : "Back to Practice",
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

    async startBlindRetry(
        problemId: number,
        options?: { queueIds?: number[]; queueIndex?: number; silentToast?: boolean },
    ): Promise<void> {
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
                queueIds: options?.queueIds ?? [problemId],
                queueIndex: options?.queueIndex ?? 0,
                scratchKey,
                backLabel: this.activeSession ? `Back to ${this.activeSession.name}` : "Back to Practice",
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
            if (!options?.silentToast) toasts.info("Blind retry · Previous work hidden");
        } catch (e) {
            if (token !== this.#loadToken) return;
            this.mountedStageKey = null;
            this.error = (e as Error | null)?.message ?? "Could not load review problem.";
            this.loading = false;
        }
    }

    async startReviewQueuePass(problemIds: readonly number[]): Promise<void> {
        const uniqueIds = Array.from(new Set(problemIds.filter((id) => Number.isInteger(id) && id > 0)));
        if (uniqueIds.length > 0) await this.startBlindRetry(uniqueIds[0]!, { queueIds: uniqueIds, queueIndex: 0 });
    }

    async startDueReviewPass(): Promise<void> {
        if (!this.review.isOnlineAuth) return;
        const due = this.review.reviewDueIds;
        if (due.length > 0) {
            await this.startReviewQueuePass(due);
        } else {
            await this.openReviewModal(this.sessionsAnchorEl);
        }
    }

    async exitTransientOverlay(): Promise<void> {
        this.flushCurrentEntrySync(true);
        this.transientOverlay = null;
        this.transientOverlayHasInk = false;
        if (this.activeSession) await this.mountSessionCurrentEntry(this.activeSession);
    }

    handleViewFromReviewModal = (problemId: number): void => {
        const openEntry = this.activeSession?.entries.find(
            (e) => e.status === "open" && (e.problemId === problemId || e.canonicalId === problemId),
        );
        if (openEntry) this.jumpToEntryPosition(openEntry.position);
        else void this.openTransientProblem(problemId);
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
