<script lang="ts">
   import type { PageData } from "./$types";
   import { beforeNavigate, goto } from "$app/navigation";
   import { page } from "$app/state";
   import { createSettingsAutosave } from "./settings-autosave";
   import { resolve } from "$app/paths";
   import { Button } from "#lib/components/button/index.js";
   import { Icon } from "#lib/components/icon/index.js";
   import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
   import { MathStatement } from "#lib/components/math-statement/index.js";
   import { ProblemAnswer, ProblemSolution } from "#lib/components/problem/index.js";
   import { Skeleton } from "#lib/components/skeleton/index.js";
   import { UtilityPanelRegister } from "#lib/components/utility-panel/index.js";
   import { WhiteboardPanel } from "#lib/components/whiteboard/index.js";
   import { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";
   import DebugInfo from "./DebugInfo.svelte";
   import {
      aopsProblemUrl,
      type ProblemRow,
      type PlayerRating,
      type ProblemRating,
   } from "#lib/library.js";
   import {
      createSession,
      FORMAT_BEHAVIOR,
      type PracticeAttempt,
      type PracticeSettings,
      type PracticeSource,
      type ProblemProgress,
   } from "#lib/trainer.js";
   import { type Engagement, type Mastery } from "#lib/progress.js";
   import type {
      TrainerDataSource,
      TrainerSubmissionResult,
   } from "#lib/trainer-data-source.js";
   import { advanceShadowRating } from "#lib/offline/shadow.js";
   import { countdownRemainingMs, rebaseCountdownBaseline } from "#lib/countdown.js";
   import {
      formatPaceDuration,
      paceStatus,
      resolveSessionTargetPace,
   } from "#lib/pacing.js";
   import {
      canonicalProblemId,
      classifyAttempt,
      dueReviewProblemIds,
      earnedMasteryFromAttempt,
      fetchProblemDebrief,
      fetchUserDebriefs,
      graduateRequeuedProblem,
      requeueStateFor,
      schedulePracticeRetry,
      type ProblemDebrief,
      type RequeueReason,
   } from "#lib/debrief.js";
   import { ProblemDebriefCard } from "#lib/components/debrief/index.js";
   import type { PracticeSessionRow } from "#lib/sessions.js";
   import { cn, formatProblemText, isMultipleChoice } from "#lib/utils.js";
   import { answersMatch } from "#lib/utils/answer-matcher.js";
   import {
      hasComparableAnswer,
      inputModeFor,
      isReferenceAnswerMissing,
      resolveResponseKind,
   } from "#lib/problem-response.js";
   import { modal } from "#lib/state/modal.svelte.js";
   import { toasts } from "#lib/state/toast.svelte.js";
   import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
   import { acknowledgePracticeSettingsOpen } from "#lib/onboarding/index.js";
   import { settings } from "#lib/state/settings.svelte.js";
   import { coach } from "#lib/state/coach.svelte.js";
   import { anchorFor } from "#lib/ai/session/anchor.js";
   import { problemContextLayer } from "#lib/ai/context/surfaces.js";
   import { PROBLEM_SUPPORT_ACTIONS } from "#lib/ai/quick-actions.js";
   import {
      HINT_LADDER_LENGTH,
      hintQuickAction,
      hintRungFromActionId,
      HINT_LADDER,
      type HintRung,
   } from "#lib/ai/hints.js";
   import type { AIChatQuickAction } from "#lib/components/ai-chat/index.js";
   import { shell } from "#lib/state/shell.svelte.js";
   import { CoachContextRegister, CoachInline } from "#lib/components/coach/index.js";
   import LaTeX from "#lib/components/LaTeX.svelte";
   import HintRail from "./HintRail.svelte";
   import ProblemReportModal from "./ProblemReportModal.svelte";
   import { onDestroy, onMount, untrack } from "svelte";
   import { MediaQuery, SvelteMap, SvelteSet } from "svelte/reactivity";
   import { slide } from "svelte/transition";
   import SettingsPanel from "./SettingsPanel.svelte";
   import PauseOverlay from "./PauseOverlay.svelte";
   import PreferencesModal from "./PreferencesModal.svelte";
   import PracticeTracksModal from "./PracticeTracksModal.svelte";
   import PracticeMoreSheet from "./PracticeMoreSheet.svelte";
   import RecentProblemsModal, { type BookmarkedProblemSummary } from "./RecentProblemsModal.svelte";
   import ReviewQueueModal, { type ReviewQueueItem } from "./ReviewQueueModal.svelte";
   import PostAnswerBar from "./PostAnswerBar.svelte";
   import PracticeTopbar from "./PracticeTopbar.svelte";
   import PracticeFooter from "./PracticeFooter.svelte";
   import {
      createPracticeAnswerState,
      hasTriedPracticeAnswer,
      practiceAnswerKey,
      type PracticeAnswerState,
      type PracticeHistoryEntry,
   } from "./practice-state";
   import {
      openTrainerAnchor,
      releasedTrainerAnchor,
      trainerAnchorLeft,
      trainerAnchorWork,
      type TrainerCoachAnchor,
   } from "./coach-anchor";
   import {
      identifyTrack,
      initialPracticeSettings,
      isBuiltinTrackId,
      isDefaultUnconfiguredSettings,
      type SeriesOption,
   } from "#lib/practice/tracks.js";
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
      LONG_ABSENCE_MS,
      activateAttempt,
      advanceUnfinishedPass,
      canStepBack,
      canStepForward,
      clearCasualSkips,
      consumePracticeHandoff,
      createAttemptForProblem,
      createBlankWorkspace,
      dismissAttemptFromQueue,
      exitUnfinishedPass,
      finalizeAttempt,
      findLatestAttemptForProblem,
      findOpenAttemptForProblem,
      findResumableAttemptForTrack,
      formatProblemSourceLabel,
      getTrack,
      isMeaningfulWork,
      loadPracticeWorkspace,
      markAttemptSkipped,
      removeTrack,
      resolveTrackSettings,
      saveOrPromoteTrack,
      savePracticeWorkspace,
      startUnfinishedPass,
      stepBack,
      stepForward,
      validTrackCursor,
      type PracticeWorkspaceState,
      type WorkspaceAttempt,
   } from "#lib/practice/workspace.js";
   import {
      createPracticeSettingsForm,
      practiceSettingsFromForm,
      type PracticeSettingsForm,
   } from "./practice-settings";

   let {
      data,
      sessionParam,
      trainerSource,
      backHref = "practice",
      requestedProblem = null,
      requestedRetryProblemId = null,
      startReviewQueue = false,
   }: {
      data: PageData;
      sessionParam: string;
      trainerSource: TrainerDataSource;
      backHref?: "practice" | "offline";
      requestedProblem?: number | null;
      requestedRetryProblemId?: number | null;
      startReviewQueue?: boolean;
   } = $props();
   let { supabase, user } = $derived(data);
   let capabilities = $derived(trainerSource.capabilities);

   let settingsForm = $state<PracticeSettingsForm>(createPracticeSettingsForm());
   let seriesOptions = $state<SeriesOption[]>([]);
   let paused = $state(false);

   // ── Continuous Practice v1 Workspace ──────────────────────────────────────
   let workspace = $state<PracticeWorkspaceState>(createBlankWorkspace());
   let workspaceReady = $state(false);
   let workspaceUserId = $derived(user?.id ?? null);
   let isContinuousOnline = $derived(trainerSource.kind === "online");
   let hasTrackSwitcher = $derived(trainerSource.kind === "online");

   // Cache loaded ProblemRow + ProblemProgress objects in memory by problemId
   // so Previous / Recent / track switching feel instantaneous!
   const problemCache = new Map<number, { problem: ProblemRow; progress: ProblemProgress | null }>();

   function persistWorkspace() {
      if (!workspaceReady || trainerSource.kind === "offline") return;
      savePracticeWorkspace(workspaceUserId, workspace);
   }

   let currentAttempt = $derived<WorkspaceAttempt | null>(
      workspace.currentAttemptId
         ? (workspace.attempts[workspace.currentAttemptId] ?? null)
         : null,
   );

   let activeTrack = $derived(getTrack(workspace, workspace.activeTrackId));
   let activeTrackName = $derived(activeTrack?.name ?? "AIME 10+");

   // ── Per-attempt Scratchpad / Whiteboard ───────────────────────────────────
   let showWhiteboard = $derived(utilityPanel.activeView === "whiteboard");
   let whiteboardPersistKey = $derived(
      currentAttempt ? `whiteboard:attempt:${currentAttempt.id}` : "whiteboard:scratch",
   );
   let whiteboardStore = $state<WhiteboardStore>(new WhiteboardStore());
   let lastWhiteboardKey = "";

   $effect(() => {
      const key = whiteboardPersistKey;
      if (key === lastWhiteboardKey) return;
      if (lastWhiteboardKey) {
         whiteboardStore.persist(lastWhiteboardKey);
      }
      lastWhiteboardKey = key;
      const restored = WhiteboardStore.restore(key);
      whiteboardStore = restored ? new WhiteboardStore(restored) : new WhiteboardStore();
   });

   $effect(() => {
      const itemsLen = whiteboardStore.document.items.length;
      const nextHasInk = itemsLen > 0;
      if (currentAttempt && currentAttempt.hasInk !== nextHasInk) {
         currentAttempt.hasInk = nextHasInk;
         if (nextHasInk) currentAttempt.dismissed = false;
         persistWorkspace();
      }
   });

   const behavior = FORMAT_BEHAVIOR.practice;
   let focusModeActive = $derived(settingsForm.focusMode);

   const session = createSession();
   const practiceQueue = createPracticeQueue({
      session,
      source: untrack(() => trainerSource),
      series: () => seriesOptions,
      ratingCenter: () => ratingCenter,
      targetBufferSize: 3,
   });
   const submissionWrites = new SvelteMap<number, Promise<TrainerSubmissionResult>>();

   async function submissionDependencies(problemId: number): Promise<string[] | undefined> {
      const result = await submissionWrites.get(problemId);
      return result?.operationId ? [result.operationId] : undefined;
   }

   let currentSource = $state<PracticeHistoryEntry["source"]>("practice");
   let currentProgress = $state<ProblemProgress | null>(null);

   let isRoot = $derived(trainerSource.kind === "online" && sessionParam === "root");
   let activeSession = $state<PracticeSessionRow | null>(null);
   let currentSessionId = $derived(activeSession?.id ?? null);
   let headerSessionName = $derived(
      hasTrackSwitcher ? activeTrackName : (activeSession?.name?.trim() || "Practice"),
   );
   let sessionBusy = $state(false);

   let settingsAutosave = $state.raw<ReturnType<typeof createSettingsAutosave<PracticeSettings>> | null>(null);

   function applySettings(raw: PracticeSettings) {
      settingsForm = createPracticeSettingsForm(raw);
   }

   async function finishSession() {
      if (!activeSession || isRoot || sessionBusy) return;
      sessionBusy = true;
      try {
         await trainerSource.finishSession();
         await goto(resolve("practice"));
      } catch (e) {
         error = (e as Error).message;
         sessionBusy = false;
      }
   }

   function persistCurrentProblem(problemId: number, elapsedMs: number) {
      if (currentSessionId == null) return;
      trainerSource.setCurrentProblem(problemId, elapsedMs).catch(
         (e) => console.error("Failed to persist session problem:", e),
      );
   }
   function clearCurrentProblem() {
      if (currentSessionId == null) return;
      trainerSource.setCurrentProblem(null, 0).catch((e) =>
         console.error("Failed to clear session problem:", e),
      );
   }

   // Retained for rating invalidation across cached problems
   let history = $state<PracticeHistoryEntry[]>([]);
   let problem = $state<ProblemRow | null>(null);
   let debugPanelOpen = $state(false);
   let debugMode = $derived(settings.debugMode && debugPanelOpen);
   let showRawLatex = $state(false);
   let loading = $state(true);
   let submissionPending = $state(false);
   let error = $state<string | null>(null);
   let answerState = $state<PracticeAnswerState>(createPracticeAnswerState());
   let solutionOpen = $state(false);
   let masteryTouched = $state(false);

   let hasSolutions = $derived((problem?.official_solutions?.length ?? 0) > 0);
   let startedAt = $state(Date.now());
   let timerNow = $state(Date.now());
   let attempts = $state<PracticeAttempt[]>([]);
   let answerFeedback = $state<ProblemAnswer | null>(null);

   let triesRemaining = $derived(
      Math.max(0, settingsForm.triesPerProblem - answerState.triesUsed),
   );

   let loadToken = 0;

   // Every open attempt in Practice v1 is live and editable, even after Previous or Recent.
   let isLatest = $derived(true);
   let canGoBack = $derived(canStepBack(workspace));
   let canGoForward = $derived(canStepForward(workspace));

   let responseKind = $derived(problem ? resolveResponseKind(problem) : "unknown");
   let responseMode = $derived(inputModeFor(responseKind));
   let isProblemMcq = $derived(responseMode === "choice");
   let cannotSubmit = $derived(
      !problem ||
         submissionPending ||
         paused ||
         answerState.submitted ||
         responseMode === "unsupported" ||
         (isProblemMcq
            ? answerState.selectedChoice == null
            : !answerState.answer.trim()),
   );

   // ── Anchored Popups & Sheets ──────────────────────────────────────────────
   let tracksModalOpen = $state(false);
   let tracksAnchorEl = $state<HTMLElement | null>(null);
   let recentModalOpen = $state(false);
   let recentAnchorEl = $state<HTMLElement | null>(null);
   let recentInitialTab = $state<"all" | "unfinished" | "savedTab">("all");
   let reviewModalOpen = $state(false);
   let reviewAnchorEl = $state<HTMLElement | null>(null);
   let moreSheetOpen = $state(false);
   let moreAnchorEl = $state<HTMLElement | null>(null);
   let preferencesOpen = $state(false);

   // ── Solver Preferences ────────────────────────────────────────────────────
   let solverPrefs = $state<PracticePreferences>(defaultPracticePreferences());
   let sourcePeekedForId = $state<number | null>(null);

   function updateSolverPreferences(next: PracticePreferences) {
      solverPrefs = next;
      savePracticePreferences(next);
      settingsForm.triesPerProblem = next.triesPerProblem;
   }

   // ── Bookmarks (Independent, synced with DB problem_progress.engagement) ───
   let bookmarkBusy = $state(false);
   let bookmarkedCanonicalIds = new SvelteSet<number>();
   let extraBookmarks = $state<BookmarkedProblemSummary[]>([]);
   let bookmarksLoading = $state(false);

   let isBookmarked = $derived(
      problem ? bookmarkedCanonicalIds.has(canonicalProblemId(problem)) : false,
   );

   async function loadServerBookmarkIds() {
      if (!user || trainerSource.kind !== "online") return;
      try {
         const { data: rows, error: err } = await supabase
            .from("problem_progress")
            .select("problem_id")
            .eq("user_id", user.id)
            .eq("engagement", "later");
         if (err || !rows) return;
         bookmarkedCanonicalIds.clear();
         for (const r of rows) {
            if (typeof r.problem_id === "number") {
               bookmarkedCanonicalIds.add(r.problem_id);
            }
         }
      } catch {
         // Non-blocking
      }
   }

   async function hydrateExtraBookmarks() {
      if (!user || trainerSource.kind !== "online") return;
      const missing: number[] = [];
      for (const cid of bookmarkedCanonicalIds) {
         if (!findLatestAttemptForProblem(workspace, cid)) {
            missing.push(cid);
         }
      }
      if (missing.length === 0) {
         extraBookmarks = [];
         return;
      }
      bookmarksLoading = true;
      try {
         const rows = await trainerSource.getProblemsByIds(missing.slice(0, 60));
         extraBookmarks = rows.map((p) => ({
            problemId: p.id,
            canonicalId: canonicalProblemId(p),
            sourceLabel: formatProblemSourceLabel(p),
            attemptId: null,
            subtitle: "Saved in Library",
         }));
      } catch {
         // Non-blocking
      } finally {
         bookmarksLoading = false;
      }
   }

   async function toggleBookmark() {
      if (!problem || bookmarkBusy || !user || trainerSource.kind !== "online") return;
      const targetId = problem.id;
      const cid = canonicalProblemId(problem);
      const wasSaved = bookmarkedCanonicalIds.has(cid);
      const next: Engagement | null = wasSaved ? null : "later";
      bookmarkBusy = true;
      if (wasSaved) bookmarkedCanonicalIds.delete(cid);
      else bookmarkedCanonicalIds.add(cid);
      if (currentProgress) currentProgress.engagement = next;
      try {
         const dependsOn = await submissionDependencies(targetId);
         await trainerSource.setEngagement(targetId, next, dependsOn);
         toasts.info(wasSaved ? "Bookmark removed" : "Bookmarked · Find it in Recent");
      } catch (e) {
         console.error("Failed to update bookmark:", e);
         if (wasSaved) bookmarkedCanonicalIds.add(cid);
         else bookmarkedCanonicalIds.delete(cid);
         if (problem?.id === targetId && currentProgress) {
            currentProgress.engagement = wasSaved ? "later" : null;
         }
         toasts.error("Could not update bookmark.");
      } finally {
         bookmarkBusy = false;
      }
   }

   // ── Review Queue (Unified due list from problem_debriefs) ─────────────────
   let allDebriefs = $state<ProblemDebrief[]>([]);
   let reviewProblemLabels = new SvelteMap<number, string>();
   let reviewQueueLoading = $state(false);
   let reviewSaving = $state(false);
   let reviewQueueIds = $state<number[]>([]);
   let reviewQueueIndex = $state(0);

   let reviewDueIds = $derived(dueReviewProblemIds(allDebriefs));
   let topbarDueCount = $derived.by(() => {
      const currentCid =
         currentAttempt && currentAttempt.isRetry && currentAttempt.status === "open"
            ? currentAttempt.canonicalId
            : null;
      return reviewDueIds.filter((id) => id !== currentCid).length;
   });

   function formatDueLabel(requeueAfter: string | null | undefined): string {
      if (!requeueAfter) return "";
      const diffMs = Date.parse(requeueAfter) - Date.now();
      if (!Number.isFinite(diffMs)) return "";
      if (diffMs <= 0) return "Retry due";
      const days = Math.max(1, Math.ceil(diffMs / 86_400_000));
      return days === 1 ? "Retry tomorrow" : `Retry in ${days}d`;
   }

   let reviewQueueItems = $derived.by((): ReviewQueueItem[] => {
      const scheduled = allDebriefs
         .filter((d) => d.requeue_after != null)
         .sort((a, b) => Date.parse(a.requeue_after!) - Date.parse(b.requeue_after!));
      return scheduled.map((d) => {
         const localAttempt = findLatestAttemptForProblem(workspace, d.problem_id);
         const label =
            localAttempt?.sourceLabel ??
            reviewProblemLabels.get(d.problem_id) ??
            `Problem #${d.problem_id}`;
         return {
            problemId: localAttempt?.problemId ?? d.problem_id,
            canonicalId: d.problem_id,
            sourceLabel: label,
            isDue: requeueStateFor(d.requeue_after) === "due",
            dueLabel: formatDueLabel(d.requeue_after),
         };
      });
   });

   async function refreshDebriefs() {
      if (!user || trainerSource.kind !== "online") return;
      try {
         allDebriefs = await fetchUserDebriefs(supabase, user.id);
      } catch {
         // Non-blocking
      }
   }

   async function openReviewModal(anchor?: HTMLElement | null) {
      if (anchor !== undefined) reviewAnchorEl = anchor;
      reviewModalOpen = true;
      if (!user || trainerSource.kind !== "online") return;
      reviewQueueLoading = true;
      try {
         await refreshDebriefs();
         const missingIds = allDebriefs
            .filter(
               (d) =>
                  d.requeue_after != null &&
                  !findLatestAttemptForProblem(workspace, d.problem_id) &&
                  !reviewProblemLabels.has(d.problem_id),
            )
            .map((d) => d.problem_id);
         if (missingIds.length > 0) {
            const rows = await trainerSource.getProblemsByIds(missingIds.slice(0, 60));
            for (const p of rows) {
               reviewProblemLabels.set(canonicalProblemId(p), formatProblemSourceLabel(p));
            }
         }
      } finally {
         reviewQueueLoading = false;
      }
   }

   function openRecentModal(
      tab: "all" | "unfinished" | "savedTab" = "all",
      anchor?: HTMLElement | null,
   ) {
      if (anchor !== undefined) recentAnchorEl = anchor;
      recentInitialTab = tab;
      recentModalOpen = true;
      if (user && trainerSource.kind === "online") {
         void loadServerBookmarkIds().then(() => hydrateExtraBookmarks());
      }
   }

   // ── Topbar More Menu (matches Astra's prototype) ──────────────────────────
   let moreOptions = $derived<DropdownOption[]>([
      ...(isContinuousOnline
         ? [
              {
                 label: "Tests",
                 icon: "timer",
                 onclick: () => {
                    syncCurrentAttemptToWorkspace();
                    persistWorkspace();
                    void goto(resolve("tests"));
                 },
              },
           ]
         : []),
      ...(user && isContinuousOnline
         ? [
              {
                 label:
                    reviewDueIds.length > 0
                       ? `Review (${reviewDueIds.length} due)`
                       : "Review",
                 icon: "schedule",
                 onclick: () => void openReviewModal(),
              },
           ]
         : []),
      ...(!hasTrackSwitcher
         ? [
              {
                 label: "Practice filters",
                 icon: "settings",
                 onclick: () => {
                    if (utilityPanel.activeView !== "practice-settings") {
                       acknowledgePracticeSettingsOpen();
                    }
                    utilityPanel.toggle("practice-settings");
                 },
              },
           ]
         : []),
      { type: "divider" },
      {
         label: "Solver preferences",
         icon: "tune",
         onclick: () => {
            preferencesOpen = true;
         },
      },
      {
         label: solverPrefs.showTimer ? "Hide timer" : "Show timer",
         icon: "timer",
         onclick: () =>
            updateSolverPreferences({
               ...solverPrefs,
               showTimer: !solverPrefs.showTimer,
            }),
      },
      {
         label: solverPrefs.hideSourceUntilSolved
            ? "Show source while solving"
            : "Hide source until solved",
         icon: solverPrefs.hideSourceUntilSolved ? "visibility" : "visibility_off",
         onclick: () =>
            updateSolverPreferences({
               ...solverPrefs,
               hideSourceUntilSolved: !solverPrefs.hideSourceUntilSolved,
            }),
      },
      {
         label: settingsForm.focusMode ? "Disable Focus Mode" : "Focus Mode",
         icon: settingsForm.focusMode
            ? "center_focus_strong"
            : "center_focus_weak",
         iconFill: settingsForm.focusMode,
         onclick: () => setFocusMode(!settingsForm.focusMode),
      },
      { type: "divider" },
      {
         label: capabilities.problemReports ? "Report" : "Report (online only)",
         icon: "report",
         disabled: !capabilities.problemReports,
         onclick: () => openProblemReport(),
      },
      ...(loading || answerState.submitted || !problem || !settingsForm.focusMode
         ? []
         : [
              { type: "divider" as const },
              {
                 label: "Skip problem",
                 icon: "skip_next",
                 onclick: () => void handleSkip(),
              },
           ]),
      ...(settings.debugMode
         ? [
              { type: "divider" as const },
              {
                 label: debugMode ? "Disable Debug" : "Debug",
                 icon: "bug_report",
                 onclick: () => {
                    debugPanelOpen = !debugPanelOpen;
                 },
              },
           ]
         : []),
   ]);

   // ── Coach Integration ─────────────────────────────────────────────────────
   let coachAvailable = $derived(capabilities.coach && coach.enabled);
   let coachModeAvailable = $derived(coachAvailable && !!problem);
   let coachModeProblemId = $state<number | null>(null);
   let coachMode = $derived(
      coachModeAvailable && coachModeProblemId === problem?.id,
   );
   let coachComposer = $state<HTMLTextAreaElement | null>(null);
   let coachAnchor = $state<TrainerCoachAnchor>(releasedTrainerAnchor());
   const mobileQuery = new MediaQuery("(max-width: 767px)", false);

   function setCoachMode(enabled: boolean): Promise<void> {
      if (!problem || !coachModeAvailable) return Promise.resolve();
      if (enabled && paused) return Promise.resolve();
      coachModeProblemId = enabled ? problem.id : null;
      if (!enabled) return Promise.resolve();
      coach.closeQuickAsk(false);
      if (utilityPanel.activeView === "coach") utilityPanel.close(false);
      coachAnchor = openTrainerAnchor(coachAnchor, problem.id, answerState.submitted);
      const opening = coach.openWorkThread(
         anchorFor(problem, currentSessionId),
         trainerAnchorWork(coachAnchor),
      );
      void coach.initialize();
      if (!mobileQuery.current) {
         queueMicrotask(() => coachComposer?.focus());
      }
      return opening;
   }

   function toggleCoachMode() {
      void setCoachMode(!coachMode);
   }

   let coachExpanded = $derived(
      coachMode && (coach.messages.length > 0 || coach.historyViewOpen),
   );
   let coachStatementCollapsed = $state(false);

   $effect(() => {
      void problem?.id;
      coachStatementCollapsed = false;
   });

   // Receiving Coach assistance on an open attempt marks it as assisted (opening
   // Coach alone stays free, matching Astra's prototype).
   $effect(() => {
      if (
         coachMode &&
         coach.messages.some((m) => m.role === "assistant") &&
         currentAttempt &&
         currentAttempt.status === "open" &&
         !currentAttempt.assisted
      ) {
         currentAttempt.assisted = true;
         currentAttempt.dismissed = false;
         persistWorkspace();
      }
   });

   let hasEmbeddedChoices = $derived(
      /\s*\$?\s*\\textbf\{\(A\)\}/.test(problem?.statement ?? ""),
   );

   const STATEMENT_STACK_GAP_PX = 20;
   const MIN_STATEMENT_SHELF_PX = 48;
   const MIN_COACH_TRANSCRIPT_PX = 96;
   const STATEMENT_SHELF_OVERHEAD_PX = 80;
   let problemRegionHeight = $state(0);
   let answerBoxHeight = $state(0);
   let coachCompactHeight = $state(0);
   let coachChromeHeight = $state(0);
   let statementContentHeight = $state(0);
   let emptyCoachFootprint = $derived(
      answerBoxHeight > 0
         ? Math.min(
              answerBoxHeight + STATEMENT_STACK_GAP_PX,
              Math.max(0, problemRegionHeight - MIN_STATEMENT_SHELF_PX),
           )
         : 0,
   );
   let maxShelfVh = $derived(mobileQuery.current ? "26dvh" : "42dvh");
   let maxShelfRem = $derived(mobileQuery.current ? "13rem" : "22rem");
   let shelfOverhead = $derived(mobileQuery.current ? 44 : STATEMENT_SHELF_OVERHEAD_PX);
   let statementShelfHeight = $derived(
      coachExpanded
         ? coachStatementCollapsed
            ? `${MIN_STATEMENT_SHELF_PX}px`
            : `min(${statementContentHeight > 0 ? `${statementContentHeight + shelfOverhead}px` : maxShelfRem}, ${maxShelfVh}, ${maxShelfRem}, ${Math.max(MIN_STATEMENT_SHELF_PX, problemRegionHeight - coachChromeHeight - MIN_COACH_TRANSCRIPT_PX)}px)`
         : problemRegionHeight > 0
           ? `${Math.max(
                0,
                problemRegionHeight -
                   (coachMode
                      ? Math.max(coachCompactHeight, emptyCoachFootprint)
                      : 0),
             )}px`
           : "100%",
   );

   function measureCompactCoach(height: number | undefined) {
      if (!coachExpanded && height != null) coachCompactHeight = height;
   }

   function measureAnswerBox(height: number | undefined) {
      if (height != null && height > 0) answerBoxHeight = height;
   }

   // ── Hints (persisted per attempt) ─────────────────────────────────────────
   let hintLevel = $state(0);
   let hintFlashToken = $state(0);
   let hintsAvailable = $derived(coachModeAvailable);
   let nextHintAction = $derived(hintQuickAction(hintLevel));
   let coachQuickActions = $derived([
      ...(nextHintAction ? [nextHintAction] : []),
      ...PROBLEM_SUPPORT_ACTIONS,
   ]);

   function selectCoachQuickAction(action: AIChatQuickAction) {
      const rung = hintRungFromActionId(action.id);
      if (rung) void takeHint(rung);
      else void coach.send(action.prompt);
   }

   async function takeHint(rung?: HintRung) {
      if (!problem || !hintsAvailable) return;
      const targetRung =
         rung ?? HINT_LADDER[Math.min(hintLevel, HINT_LADDER.length - 1)];
      if (!targetRung) return;
      if (!coachMode) await setCoachMode(true);
      await coach.initialize();
      if (coach.connectionBlocked) return;
      if (coach.resumePrompt) await coach.resumeWorkThread();
      hintLevel = Math.min(HINT_LADDER_LENGTH, hintLevel + 1);
      answerState.hintsUsed = hintLevel;
      if (currentAttempt && currentAttempt.status === "open") {
         currentAttempt.hintsUsed = hintLevel;
         currentAttempt.assisted = true;
         currentAttempt.dismissed = false;
         persistWorkspace();
      }
      void coach.send(targetRung.prompt);
   }

   $effect(() => {
      if (coachAnchor.problemId !== problem?.id || !answerState.submitted) return;
      coachAnchor.submitted = true;
   });

   $effect(() => {
      const onScreen = problem?.id;
      untrack(() => {
         if (!trainerAnchorLeft(coachAnchor, onScreen)) return;
         const state = trainerAnchorWork(coachAnchor);
         coachModeProblemId = null;
         coachAnchor = releasedTrainerAnchor();
         void coach.releaseWorkAnchor(state);
      });
   });

   onDestroy(() => {
      syncCurrentAttemptToWorkspace();
      persistWorkspace();
      if (lastWhiteboardKey) whiteboardStore.persist(lastWhiteboardKey);
      practiceQueue.clear();
      if (coachAnchor.problemId == null) return;
      void coach.releaseWorkAnchor(trainerAnchorWork(coachAnchor));
   });

   $effect(() => {
      const targetProblemId = problem?.id;
      if (!coachModeAvailable || targetProblemId == null) return;
      return coach.registerInlineTarget({
         isActive: () => coachModeProblemId === targetProblemId,
         open: () => {
            if (problem?.id === targetProblemId) void setCoachMode(true);
         },
         focusComposer: () => coachComposer?.focus(),
      });
   });

   onMount(() => shell.suppressCoachLauncher());

   // ── Elapsed Timer ─────────────────────────────────────────────────────────
   const AUTO_PAUSE_AWAY_MS = 10_000;
   let tabHidden = $state(
      typeof document !== "undefined" && document.visibilityState === "hidden",
   );
   let tabHiddenAt: number | null = null;
   let overlayAutoPaused = $derived(
      tracksModalOpen ||
         recentModalOpen ||
         reviewModalOpen ||
         moreSheetOpen ||
         preferencesOpen ||
         modal.activeModal != null ||
         shell.mobileNavSheetOpen ||
         utilityPanel.activeView === "practice-settings",
   );
   let autoPaused = $derived(
      !!problem &&
         !loading &&
         !paused &&
         !answerState.submitted &&
         (tabHidden || overlayAutoPaused),
   );
   let timerRunning = $derived(
      !!problem && !loading && !paused && !answerState.submitted && !autoPaused,
   );

   function elapsedAt(now: number) {
      return timerRunning ? Math.max(0, now - startedAt) : answerState.elapsedMs;
   }

   let elapsedMs = $derived(elapsedAt(timerNow));

   // Re-anchor startedAt cleanly whenever modal pauses/resumes the timer
   let wasTimerRunning = false;
   $effect(() => {
      const running = timerRunning;
      untrack(() => {
         if (running && !wasTimerRunning) {
            const now = Date.now();
            timerNow = now;
            startedAt = now - answerState.elapsedMs;
         } else if (!running && wasTimerRunning && !answerState.submitted) {
            answerState.elapsedMs = Math.max(0, Date.now() - startedAt);
            syncCurrentAttemptToWorkspace();
            persistWorkspace();
         }
         wasTimerRunning = running;
      });
   });

   let perProblemLimitMs = $derived(
      settingsForm.perProblemSeconds != null
         ? settingsForm.perProblemSeconds * 1000
         : null,
   );
   let problemRemainingMs = $derived(
      perProblemLimitMs != null && !answerState.submitted
         ? countdownRemainingMs(
              perProblemLimitMs,
              elapsedMs - answerState.limitBaselineMs,
           )
         : null,
   );
   let pauseTimeMs = $derived(problemRemainingMs ?? elapsedMs);

   // ── Debriefs & Pacing ─────────────────────────────────────────────────────
   let currentDebrief = $state<ProblemDebrief | null>(null);
   let notePeekedForId = $state<number | null>(null);
   let debriefExpandedForId = $state<number | null>(null);
   let debriefLoadSeq = 0;

   $effect(() => {
      const currentProblem = problem;
      const uid = user?.id ?? null;
      if (!currentProblem || !uid || trainerSource.kind !== "online") {
         currentDebrief = null;
         return;
      }
      const seq = ++debriefLoadSeq;
      const cid = canonicalProblemId(currentProblem);
      // Seed immediately from cached user debriefs (or clear) so the prior
      // problem's note/review state never flashes while the fetch is in flight.
      currentDebrief = allDebriefs.find((d) => d.problem_id === cid) ?? null;
      fetchProblemDebrief(supabase, uid, cid)
         .then((row) => {
            if (seq === debriefLoadSeq) currentDebrief = row;
         })
         .catch(() => {
            if (seq === debriefLoadSeq) currentDebrief = null;
         });
   });

   let checkpointDismissedForId = $state<number | null>(null);
   let activeTargetPace = $derived(
      problem && perProblemLimitMs == null
         ? resolveSessionTargetPace(
              problem,
              settingsForm.targetPaceMode,
              settingsForm.targetPaceSeconds,
           )
         : null,
   );
   let submittedDebriefAttempt = $derived(
      problem && answerState.submitted
         ? {
              isCorrect: answerState.correct,
              skipped: answerState.gaveUp,
              elapsedMs: answerState.elapsedMs,
              hintsUsed: hintLevel,
              targetMs: activeTargetPace ? activeTargetPace.seconds * 1000 : null,
           }
         : null,
   );
   let submittedDebriefClassification = $derived(
      problem && submittedDebriefAttempt
         ? classifyAttempt(submittedDebriefAttempt, problem)
         : null,
   );
   let suggestedMastery = $derived<Mastery>(
      submittedDebriefClassification
         ? earnedMasteryFromAttempt(
              submittedDebriefClassification,
              answerState.triesUsed,
           )
         : answerState.correct
           ? answerState.triesUsed > 0
              ? "learning"
              : "confident"
           : "needs_work",
   );
   let activePaceState = $derived(
      activeTargetPace && !answerState.submitted
         ? paceStatus(elapsedMs, activeTargetPace.seconds)
         : null,
   );
   let showPaceCheckpoint = $derived(
      Boolean(
         !paused &&
            problem &&
            activeTargetPace &&
            !answerState.submitted &&
            (activePaceState === "over" || activePaceState === "slow") &&
            checkpointDismissedForId !== problem.id,
      ),
   );

   let hasAnswer = $derived(!!problem && hasComparableAnswer(problem));
   let answerContributionAvailable = $derived(
      !!problem && isReferenceAnswerMissing(problem),
   );

   function openProblemReport(emphasizeAnswer = false) {
      if (!problem) return;
      if (!capabilities.problemReports) {
         toasts.info("Problem reports need an online practice session.");
         return;
      }
      if (!user) {
         toasts.error("Sign in to report a problem.");
         return;
      }
      modal.show(
         ProblemReportModal,
         {
            supabase,
            user,
            problemId: problem.id,
            choices: problem.choices ?? [],
            allowAnswerSuggestion: answerContributionAvailable,
            emphasizeAnswer,
         },
         {
            title: emphasizeAnswer ? "Report or suggest an answer" : "Report problem",
            size: "md",
         },
      );
   }

   function currentSettings(): PracticeSettings {
      return practiceSettingsFromForm(settingsForm);
   }

   $effect(() => {
      const saver = settingsAutosave;
      if (!saver) return;
      const snapshot = currentSettings();
      untrack(() => saver.set(snapshot));
   });

   function flushSettings() {
      syncCurrentAttemptToWorkspace();
      persistWorkspace();
      if (!settingsAutosave) return;
      settingsAutosave.set(currentSettings());
      void settingsAutosave.flush();
   }

   $effect(() => {
      const view = utilityPanel.activeView;
      if (settingsAutosave && view !== "practice-settings") untrack(flushSettings);
   });
   beforeNavigate(flushSettings);
   onMount(() => {
      const onPageHide = () => {
         if (!tabHidden) tabHiddenAt = Date.now();
         tabHidden = true;
         if (wasTimerRunning && !answerState.submitted) {
            answerState.elapsedMs = Math.max(0, Date.now() - startedAt);
         }
         flushSettings();
      };
      const onVisibilityChange = () => {
         const hidden = document.visibilityState === "hidden";
         if (hidden) {
            if (!tabHidden) tabHiddenAt = Date.now();
            tabHidden = true;
            if (wasTimerRunning && !answerState.submitted) {
               answerState.elapsedMs = Math.max(0, Date.now() - startedAt);
            }
            flushSettings();
            return;
         }
         const awayMs = tabHiddenAt != null ? Date.now() - tabHiddenAt : 0;
         tabHiddenAt = null;
         if (
            awayMs >= AUTO_PAUSE_AWAY_MS &&
            behavior.allowPause &&
            problem &&
            !loading &&
            !answerState.submitted &&
            !paused &&
            !overlayAutoPaused
         ) {
            if (showWhiteboard) utilityPanel.close();
            paused = true;
         }
         tabHidden = false;
      };
      window.addEventListener("pagehide", onPageHide);
      document.addEventListener("visibilitychange", onVisibilityChange);
      return () => {
         window.removeEventListener("pagehide", onPageHide);
         document.removeEventListener("visibilitychange", onVisibilityChange);
      };
   });
   onDestroy(() => {
      flushSettings();
      settingsAutosave?.dispose();
   });

   function setFocusMode(value: boolean) {
      settingsForm.focusMode = value;
      flushSettings();
   }

   function liveElapsed() {
      return elapsedAt(Date.now());
   }

   function maybeAutoAssignMastery() {
      if (!user && trainerSource.kind === "online") return;
      if (!problem || !answerState.submitted || answerState.correct === null) return;
      if (masteryTouched || currentProgress?.mastery) return;
      masteryTouched = true;
      if (currentProgress) currentProgress.mastery = suggestedMastery;
      const id = problem.id;
      void submissionDependencies(id)
         .then((dependsOn) => trainerSource.setMastery(id, suggestedMastery, dependsOn))
         .catch((e) => console.error("Failed to auto-assign mastery:", e));
   }

   /** Flush live answer draft, elapsed time, and hints back into the active WorkspaceAttempt. */
   function syncCurrentAttemptToWorkspace() {
      const attempt = currentAttempt;
      if (!attempt) return;
      maybeAutoAssignMastery();
      if (attempt.status === "open") {
         attempt.draftAnswer = answerState.answer;
         attempt.selectedChoice = answerState.selectedChoice;
         attempt.eliminatedChoices = [...answerState.eliminatedChoices];
         attempt.elapsedMs = liveElapsed();
         attempt.hintsUsed = Math.max(attempt.hintsUsed, hintLevel);
         if (
            answerState.answer.trim().length > 0 ||
            answerState.selectedChoice != null
         ) {
            attempt.edited = true;
            attempt.dismissed = false;
         }
      }
   }

   // Debounced draft persistence whenever the student types or selects a choice.
   $effect(() => {
      const a = currentAttempt;
      if (!a || a.status !== "open" || !problem) return;
      const draftAnswer = answerState.answer;
      const selectedChoice = answerState.selectedChoice;
      const eliminated = [...answerState.eliminatedChoices];
      const changed =
         draftAnswer !== a.draftAnswer ||
         selectedChoice !== a.selectedChoice ||
         eliminated.length !== a.eliminatedChoices.length;
      if (!changed) return;
      a.draftAnswer = draftAnswer;
      a.selectedChoice = selectedChoice;
      a.eliminatedChoices = eliminated;
      if (draftAnswer.trim().length > 0 || selectedChoice != null) {
         a.edited = true;
         a.dismissed = false;
      }
      const timer = setTimeout(() => {
         persistWorkspace();
         if (trainerSource.kind === "guest") {
            void trainerSource.saveAnswerDraft?.({
               problemId: problem!.id,
               answer: draftAnswer,
               selectedChoice,
            });
         }
      }, 200);
      return () => clearTimeout(timer);
   });

   /** Mount a WorkspaceAttempt + ProblemRow onto the live solver stage. */
   function mountAttemptOnStage(
      attempt: WorkspaceAttempt,
      p: ProblemRow,
      progress: ProblemProgress | null,
   ) {
      problemCache.set(p.id, { problem: p, progress });
      problem = p;
      currentProgress = progress;
      currentSource = attempt.isRetry ? "review" : "practice";
      error = null;
      sourcePeekedForId = null;
      coachModeProblemId = null;
      masteryTouched = false;
      debriefExpandedForId = null;
      hintLevel = attempt.hintsUsed;
      hintFlashToken = 0;

      const isFinal = attempt.status !== "open";
      answerState = createPracticeAnswerState({
         answer: attempt.draftAnswer,
         selectedChoice: attempt.selectedChoice,
         eliminatedChoices: [...attempt.eliminatedChoices],
         submitted: isFinal,
         correct:
            attempt.status === "solved"
               ? true
               : attempt.status === "incorrect"
                 ? false
                 : null,
         gaveUp: attempt.status === "revealed",
         elapsedMs: attempt.elapsedMs,
         triesUsed: attempt.wrongAnswers.length,
         hintsUsed: attempt.hintsUsed,
         triedAnswers: [...attempt.wrongAnswers],
      });
      solutionOpen = attempt.status === "revealed" || attempt.status === "incorrect";

      const now = Date.now();
      timerNow = now;
      startedAt = now - attempt.elapsedMs;
      loading = false;
      paused = false;

      // Track for rating invalidation
      if (!history.some((h) => h.problem.id === p.id)) {
         history = [
            ...history,
            {
               problem: p,
               source: currentSource,
               progress,
               ...answerState,
            },
         ];
      }

      if (attempt.status === "open") {
         persistCurrentProblem(p.id, attempt.elapsedMs);
      }
      persistWorkspace();
   }

   async function fetchProblemCached(problemId: number) {
      const cached = problemCache.get(problemId);
      if (cached) return cached;
      const loaded = await trainerSource.getProblem(problemId);
      if (!loaded) return null;
      const entry = { problem: loaded.problem, progress: loaded.progress };
      problemCache.set(loaded.problem.id, entry);
      return entry;
   }

   /** Resolve active track's effective PracticeSettings. */
   function activeTrackSettings(): PracticeSettings {
      if (hasTrackSwitcher && activeTrack) {
         const resolved = resolveTrackSettings(activeTrack, seriesOptions, {
            preferences: { focusMode: settingsForm.focusMode },
         });
         if (resolved) return resolved;
      }
      return currentSettings();
   }

   function syncSettingsFormToActiveTrack() {
      const next = activeTrackSettings();
      applySettings({
         ...next,
         triesPerProblem: solverPrefs.triesPerProblem,
      });
   }

   function configureQueueForActiveTrack() {
      const next = activeTrackSettings();
      const builtin =
         activeTrack?.kind === "builtin" && isBuiltinTrackId(activeTrack.id)
            ? activeTrack.id
            : identifyTrack(next, seriesOptions);
      practiceQueue.configure(next, builtin);
   }

   /** Open an existing WorkspaceAttempt by ID (live & editable if open). */
   async function openWorkspaceAttempt(
      attemptId: string,
      options?: {
         rememberBack?: boolean;
         trackId?: string;
         attachToTrack?: boolean;
      },
   ) {
      const target = workspace.attempts[attemptId];
      if (!target) return;
      const token = ++loadToken;
      syncCurrentAttemptToWorkspace();

      const cached = problemCache.get(target.problemId);
      if (!cached) {
         loading = true;
         error = null;
      }

      try {
         const loaded = cached ?? (await fetchProblemCached(target.problemId));
         if (token !== loadToken) return;
         if (!loaded) {
            error = "This problem could not be loaded.";
            loading = false;
            return;
         }
         activateAttempt(workspace, attemptId, options);
         syncSettingsFormToActiveTrack();
         mountAttemptOnStage(target, loaded.problem, loaded.progress);
         configureQueueForActiveTrack();
         void practiceQueue.warm();
      } catch (e) {
         if (token !== loadToken) return;
         error = (e as Error | null)?.message ?? "Could not load problem.";
         loading = false;
      }
   }

   /** Open a specific problem ID (e.g. from Library, Bookmarks, or Upcoming Review). */
   async function openSpecificProblem(
      problemId: number,
      rememberBack = true,
      options?: { preferLatest?: boolean },
   ) {
      const token = ++loadToken;
      syncCurrentAttemptToWorkspace();
      loading = true;
      error = null;
      try {
         const loaded = await fetchProblemCached(problemId);
         if (token !== loadToken) return;
         if (!loaded) {
            error = "This problem could not be loaded.";
            loading = false;
            return;
         }
         const cid = canonicalProblemId(loaded.problem);
         session.shownIds.add(cid);
         session.shownIds.add(loaded.problem.id);
         const existing = options?.preferLatest
            ? findLatestAttemptForProblem(workspace, cid)
            : findOpenAttemptForProblem(workspace, cid, false);
         const attempt =
            existing ??
            createAttemptForProblem(workspace, loaded.problem, {
               trackId: workspace.activeTrackId,
               attachToTrack: false,
            });
         workspace.pass = null;
         activateAttempt(workspace, attempt.id, {
            rememberBack,
            trackId: workspace.activeTrackId,
            attachToTrack: false,
         });
         mountAttemptOnStage(attempt, loaded.problem, loaded.progress);
      } catch (e) {
         if (token !== loadToken) return;
         error = (e as Error | null)?.message ?? "Could not load problem.";
         loading = false;
      }
   }

   /** Draw a fresh problem from the active track (or an explicit one-draw steering override). */
   async function loadProblem(overrideSettings?: PracticeSettings) {
      const token = ++loadToken;
      const now = Date.now();
      syncCurrentAttemptToWorkspace();

      loading = true;
      error = null;
      problem = null;
      answerState = createPracticeAnswerState();
      solutionOpen = false;
      startedAt = now;
      timerNow = now;
      paused = false;

      try {
         await resetOfflineRatingCenterAfterSync();
         const drawSettings = overrideSettings ?? activeTrackSettings();
         const builtin =
            !overrideSettings &&
            activeTrack?.kind === "builtin" &&
            isBuiltinTrackId(activeTrack.id)
               ? activeTrack.id
               : identifyTrack(drawSettings, seriesOptions);
         practiceQueue.configure(drawSettings, builtin);
         const result = await practiceQueue.take();
         if (token !== loadToken) return;

         if (result.problem) {
            const cid = canonicalProblemId(result.problem);
            session.shownIds.add(cid);
            session.shownIds.add(result.problem.id);
            session.drawIndex += 1;

            // If we already have an open attempt for this canonical problem, share it!
            const existingOpen = findOpenAttemptForProblem(workspace, cid, false);
            const attempt =
               existingOpen ??
               createAttemptForProblem(workspace, result.problem, {
                  trackId: workspace.activeTrackId,
                  attachToTrack: !overrideSettings,
                  now,
               });
            activateAttempt(workspace, attempt.id, {
               rememberBack: workspace.currentAttemptId != null,
               trackId: workspace.activeTrackId,
               attachToTrack: !overrideSettings,
               now,
            });
            mountAttemptOnStage(attempt, result.problem, result.progress);
            // Restore regular track prefetch after a one-draw steer
            if (overrideSettings) {
               configureQueueForActiveTrack();
               void practiceQueue.warm();
            }
         } else if (overrideSettings) {
            // One-draw steer found nothing: restore the active track's queue and
            // keep the user on their current problem instead of showing a false
            // "end of track" empty state.
            configureQueueForActiveTrack();
            void practiceQueue.warm();
            toasts.info("No matching problem found for that step.");
            if (workspace.currentAttemptId && workspace.attempts[workspace.currentAttemptId]) {
               await mountActivatedAttempt(workspace.currentAttemptId);
               return;
            }
            problem = null;
            currentSource = result.source;
            currentProgress = null;
         } else {
            problem = null;
            currentSource = result.source;
            currentProgress = null;
         }
      } catch (e) {
         if (token !== loadToken) return;
         error = (e as Error | null)?.message ?? "";
         answerState.elapsedMs = Date.now() - now;
      } finally {
         if (token === loadToken) loading = false;
      }
   }

   function resetSession() {
      session.shownIds.clear();
      session.drawIndex = 0;
      practiceQueue.clear();
      void loadProblem();
   }

   // ── Track Switching, Custom Tracks & Duplicate Detection ──────────────────
   async function switchToTrack(trackId: string, options?: { forceRefresh?: boolean }) {
      const targetTrack = getTrack(workspace, trackId);
      if (!targetTrack) return;

      const forceRefresh = Boolean(options?.forceRefresh);

      // Clicking the already-active track while on its live cursor is a no-op
      // unless the track's own filters were just edited/promoted.
      if (
         !forceRefresh &&
         trackId === workspace.activeTrackId &&
         !workspace.pass &&
         currentAttempt &&
         currentAttempt.status === "open" &&
         !currentAttempt.isRetry &&
         validTrackCursor(workspace, trackId, seriesOptions)?.id === currentAttempt.id
      ) {
         return;
      }

      syncCurrentAttemptToWorkspace();
      workspace.pass = null;
      reviewQueueIds = [];
      reviewQueueIndex = 0;

      if (forceRefresh) {
         workspace.activeTrackId = trackId;
         syncSettingsFormToActiveTrack();
         practiceQueue.clear();
         configureQueueForActiveTrack();
         persistWorkspace();
      }

      const resumable = findResumableAttemptForTrack(workspace, trackId, seriesOptions);
      if (resumable) {
         const changed =
            resumable.id !== workspace.currentAttemptId ||
            trackId !== workspace.activeTrackId;
         await openWorkspaceAttempt(resumable.id, {
            rememberBack: !forceRefresh,
            trackId,
            attachToTrack: true,
         });
         if (changed) {
            toasts.info(`Resumed · ${resumable.sourceLabel}`);
         }
         return;
      }

      workspace.activeTrackId = trackId;
      syncSettingsFormToActiveTrack();
      practiceQueue.clear();
      persistWorkspace();
      await loadProblem();
   }

   function handleSaveTrack(input: {
      mode: "temporary" | "persist";
      editTrackId: string | null;
      name: string;
      settings: PracticeSettings;
   }) {
      syncCurrentAttemptToWorkspace();
      const { track, matchedExisting } = saveOrPromoteTrack(workspace, {
         mode: input.mode,
         editTrackId: input.editTrackId,
         name: input.name,
         settings: input.settings,
         series: seriesOptions,
      });
      persistWorkspace();
      if (matchedExisting) {
         toasts.info(`Opened ${track.name}`);
      } else if (input.mode === "persist") {
         toasts.success(input.editTrackId ? `Updated "${track.name}"` : `Saved "${track.name}"`);
      }
      void switchToTrack(track.id, { forceRefresh: true });
   }

   function handleRemoveTrack(trackId: string) {
      const wasActive = workspace.activeTrackId === trackId;
      if (!removeTrack(workspace, trackId)) return;
      persistWorkspace();
      toasts.info("Track removed · Your work is still in Recent");
      if (wasActive) {
         void switchToTrack(workspace.activeTrackId);
      }
   }

   async function handleCountMatches(nextSettings: PracticeSettings): Promise<number> {
      if (!trainerSource.countMatches) return 0;
      return trainerSource.countMatches(nextSettings, createSession(), ratingCenter);
   }

   // ── Recent, Unfinished Return Pass & Blind Review Retry ───────────────────
   function handleOpenAttemptFromRecent(attemptId: string) {
      const target = workspace.attempts[attemptId];
      if (!target) return;
      workspace.pass = null;
      const trackId = target.tracks.includes(workspace.activeTrackId)
         ? workspace.activeTrackId
         : (target.tracks.findLast((id) => Boolean(getTrack(workspace, id))) ??
           workspace.activeTrackId);
      void openWorkspaceAttempt(attemptId, {
         rememberBack: true,
         trackId,
         attachToTrack: !target.isRetry,
      });
   }

   function handleDismissFromQueue(attemptId: string) {
      dismissAttemptFromQueue(workspace, attemptId);
      persistWorkspace();
   }

   function handleClearCasualSkips(trackId: string | null) {
      const count = clearCasualSkips(workspace, { trackId });
      persistWorkspace();
      if (count > 0) {
         toasts.info(`Cleared ${count} casual ${count === 1 ? "skip" : "skips"}`);
      }
   }

   /** Load and mount an already-activated WorkspaceAttempt without mutating workspace navigation state. */
   async function mountActivatedAttempt(attemptId: string) {
      const target = workspace.attempts[attemptId];
      if (!target) return;
      const token = ++loadToken;
      const cached = problemCache.get(target.problemId);
      if (!cached) {
         loading = true;
         error = null;
      }
      try {
         const loaded = cached ?? (await fetchProblemCached(target.problemId));
         if (token !== loadToken) return;
         if (!loaded) {
            error = "This problem could not be loaded.";
            loading = false;
            return;
         }
         syncSettingsFormToActiveTrack();
         mountAttemptOnStage(target, loaded.problem, loaded.progress);
         configureQueueForActiveTrack();
         void practiceQueue.warm();
      } catch (e) {
         if (token !== loadToken) return;
         error = (e as Error | null)?.message ?? "Could not load problem.";
         loading = false;
      }
   }

   async function handleStartUnfinishedPass(trackId: string | null) {
      syncCurrentAttemptToWorkspace();
      const first = startUnfinishedPass(workspace, { trackId });
      if (!first) return;
      persistWorkspace();
      await mountActivatedAttempt(first.id);
   }

   async function handleExitUnfinishedPass() {
      syncCurrentAttemptToWorkspace();
      const home = exitUnfinishedPass(workspace);
      persistWorkspace();
      const trackName = getTrack(workspace, workspace.activeTrackId)?.name ?? "Practice";
      if (home) {
         await mountActivatedAttempt(home.id);
         toasts.info(`Back in ${trackName}`);
      } else {
         toasts.info(`Back in ${trackName}`);
         await loadProblem();
      }
   }

   async function startBlindRetry(
      problemId: number,
      options?: { keepQueue?: boolean; silentToast?: boolean },
   ) {
      const token = ++loadToken;
      syncCurrentAttemptToWorkspace();
      if (!options?.keepQueue) {
         reviewQueueIds = [];
         reviewQueueIndex = 0;
      }
      if (currentAttempt && !currentAttempt.isRetry) {
         workspace.reviewHome = {
            attemptId: currentAttempt.id,
            trackId: workspace.activeTrackId,
         };
      }
      workspace.pass = null;
      loading = true;
      error = null;

      try {
         const loaded = await fetchProblemCached(problemId);
         if (token !== loadToken) return;
         if (!loaded) {
            error = "This review problem could not be loaded.";
            loading = false;
            return;
         }
         const cid = canonicalProblemId(loaded.problem);
         const existingRetry = findOpenAttemptForProblem(workspace, cid, true);
         const attempt =
            existingRetry ??
            createAttemptForProblem(workspace, loaded.problem, {
               trackId: workspace.activeTrackId,
               isRetry: true,
            });
         activateAttempt(workspace, attempt.id, {
            rememberBack: true,
            trackId: workspace.activeTrackId,
            attachToTrack: false,
         });
         mountAttemptOnStage(attempt, loaded.problem, loaded.progress);
         if (!options?.silentToast) {
            toasts.info("Blind retry · Previous work hidden");
         }
      } catch (e) {
         if (token !== loadToken) return;
         error = (e as Error | null)?.message ?? "Could not load review problem.";
         loading = false;
      }
   }

   async function startReviewQueuePass(problemIds: readonly number[]) {
      const uniqueIds: number[] = [];
      const seen = new Set<number>();
      for (const id of problemIds) {
         if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
         seen.add(id);
         uniqueIds.push(id);
      }
      if (uniqueIds.length === 0) return;
      reviewQueueIds = uniqueIds;
      reviewQueueIndex = 0;
      await startBlindRetry(uniqueIds[0]!, { keepQueue: true });
   }

   async function returnFromReview() {
      syncCurrentAttemptToWorkspace();
      reviewQueueIds = [];
      reviewQueueIndex = 0;
      const home = workspace.reviewHome;
      workspace.reviewHome = null;
      persistWorkspace();
      if (home?.attemptId && workspace.attempts[home.attemptId]) {
         const targetTrack = getTrack(workspace, home.trackId)
            ? home.trackId
            : workspace.activeTrackId;
         await openWorkspaceAttempt(home.attemptId, {
            rememberBack: false,
            trackId: targetTrack,
            attachToTrack: false,
         });
         return;
      }
      await loadProblem();
   }

   // ── Ratings ───────────────────────────────────────────────────────────────
   let playerRating = $state<PlayerRating | null>(null);
   let ratingCenter = $state<number | null>(null);
   let syncVersion = $state<string | null>(null);
   let offlineRatingCenterInitialized = false;
   let ratingDelta = $state<number | null>(null);
   let playerRatingSeq = 0;

   async function resetOfflineRatingCenterAfterSync() {
      if (trainerSource.kind !== "offline") return;
      const latest = await trainerSource.syncVersion();
      if (latest === syncVersion && offlineRatingCenterInitialized) return;
      syncVersion = latest;
      ratingCenter = (await trainerSource.getPlayerRating())?.rating ?? null;
      offlineRatingCenterInitialized = true;
   }

   let problemRating = $state<ProblemRating | null>(null);

   function invalidateProblemRatings(canonicalIds: number[]) {
      if (trainerSource.kind !== "online") return;
      const ids = new Set(canonicalIds);
      for (const p of [problem, ...history.map((entry) => entry.problem)]) {
         if (p && ids.has(p.canonical_id ?? p.id)) p.rating = undefined;
      }
      for (const cached of problemCache.values()) {
         if (ids.has(cached.problem.canonical_id ?? cached.problem.id)) {
            cached.problem.rating = undefined;
         }
      }
   }

   $effect(() => {
      const id = problem?.id;
      const rating = problem?.rating;
      problemRating = rating ?? null;
      if (id == null || rating !== undefined) return;
      let current = true;
      trainerSource.getProblem(id)
         .then((r) => {
            if (current) problemRating = r?.rating ?? null;
         })
         .catch((e) => console.error("Failed to fetch problem rating:", e));
      return () => {
         current = false;
      };
   });

   function refreshPlayerRating(after: Promise<unknown>) {
      const before = playerRating?.rating ?? null;
      const seq = ++playerRatingSeq;
      after
         .then(() => trainerSource.getPlayerRating())
         .then((r) => {
            if (!r || seq !== playerRatingSeq) return;
            ratingDelta = before != null ? r.rating - before : null;
            playerRating = r;
            ratingCenter = r.rating;
         })
         .catch((e) => console.error("Failed to refresh player rating:", e));
   }

   function formatGuessLabel(state: PracticeAnswerState, mcq: boolean): string {
      if (mcq && state.selectedChoice != null) {
         return `(${String.fromCharCode(65 + state.selectedChoice)})`;
      }
      return state.answer.trim();
   }

   // ── Check Answer (Unlimited retries in Practice v1) ───────────────────────
   async function submitAnswer(force = false) {
      if (!behavior.gradeImmediately) return;
      if (!problem || answerState.submitted || paused) return;
      if (isProblemMcq && answerState.selectedChoice == null) return;
      if (!isProblemMcq && !answerState.answer.trim()) return;

      const key = practiceAnswerKey(answerState, isProblemMcq);
      if (hasTriedPracticeAnswer(answerState.triedAnswers, key)) {
         answerFeedback?.trigger(true);
         toasts.warning("You already tried that answer.");
         return;
      }

      const elapsed = Math.max(0, Date.now() - startedAt);
      const gradeableKind =
         responseKind === "mcq" ||
         responseKind === "short_answer" ||
         responseKind === "unknown";
      const isCorrect =
         hasAnswer && gradeableKind
            ? isProblemMcq
               ? answerState.selectedChoice === problem.answer_index
               : answersMatch(
                    answerState.answer,
                    problem.choices?.[problem.answer_index ?? 0] ?? "",
                 )
            : null;

      // Multi-try: a graded wrong answer with tries still remaining doesn't
      // finalize the problem. Remember the tried answer, flash shake feedback
      // (without revealing the correct answer), and let the student retry.
      if (
         !force &&
         isCorrect === false &&
         answerState.triesUsed + 1 < settingsForm.triesPerProblem
      ) {
         if (key != null) {
            answerState.triedAnswers = [...answerState.triedAnswers, key];
         }
         answerState.triesUsed += 1;
         const label = formatGuessLabel(answerState, isProblemMcq);
         if (currentAttempt && currentAttempt.status === "open") {
            if (key != null) currentAttempt.wrongAnswers = [...answerState.triedAnswers];
            if (label && !currentAttempt.wrongLabels.includes(label)) {
               currentAttempt.wrongLabels = [...currentAttempt.wrongLabels, label];
            }
            currentAttempt.elapsedMs = elapsed;
            currentAttempt.edited = true;
            currentAttempt.dismissed = false;
            persistWorkspace();
         }
         answerFeedback?.trigger(true);
         if (hintsAvailable && hintLevel < HINT_LADDER_LENGTH) hintFlashToken += 1;
         return;
      }

      const submittedCanonicalId = problem.canonical_id ?? problem.id;
      const submittedTargetMs = activeTargetPace ? activeTargetPace.seconds * 1000 : null;
      const submittedHintsUsed = hintLevel;
      const wasAssisted = Boolean(currentAttempt?.assisted || submittedHintsUsed > 0);
      let recorded: Promise<TrainerSubmissionResult> | null = null;
      if (user || trainerSource.kind === "offline" || trainerSource.kind === "guest") {
         recorded = trainerSource.recordSubmission({
            problemId:
               trainerSource.kind === "guest" ? submittedCanonicalId : problem.id,
            selectedChoice: answerState.selectedChoice,
            answer: isProblemMcq ? null : answerState.answer,
            isCorrect,
            skipped: false,
            flagged: answerState.flagged,
            elapsedMs: elapsed,
            source: currentSource,
            sessionId: currentSessionId,
            triesUsed: answerState.triesUsed,
            hintsUsed: submittedHintsUsed,
            targetMs: submittedTargetMs,
         });
         submissionWrites.set(problem.id, recorded);
         if (trainerSource.kind === "offline" || trainerSource.kind === "guest") {
            submissionPending = true;
            try {
               await recorded;
            } catch (e) {
               submissionWrites.delete(problem.id);
               error = `Could not save this answer on the device: ${(e as Error).message}`;
               return;
            } finally {
               submissionPending = false;
            }
         }
      }

      answerState.submitted = true;
      answerState.correct = isCorrect;
      answerState.elapsedMs = elapsed;
      answerState.hintsUsed = submittedHintsUsed;
      answerState.attemptIndex = attempts.length;
      coachModeProblemId = null;
      solutionOpen = isCorrect === false;
      attempts = [
         ...attempts,
         {
            problemId: problem.id,
            selectedChoice: answerState.selectedChoice,
            correct: isCorrect,
            elapsedMs: elapsed,
            skipped: false,
            flagged: answerState.flagged,
         },
      ];

      const submittedAttempt = currentAttempt;
      if (submittedAttempt) {
         finalizeAttempt(workspace, submittedAttempt.id, {
            status: isCorrect === false ? "incorrect" : "solved",
            elapsedMs: elapsed,
            hintsUsed: submittedHintsUsed,
         });
         persistWorkspace();
      }

      if (recorded) {
         if (capabilities.coach) {
            coach.recordWorkConclusion(
               recorded.then((result) => result.submissionId),
               submittedCanonicalId,
            );
         }
         void recorded
            .then((result) => {
               if (submittedAttempt && result.submissionId != null) {
                  submittedAttempt.submissionId = result.submissionId;
                  persistWorkspace();
               }
               if (isCorrect !== null && result.submissionId != null) {
                  invalidateProblemRatings([submittedCanonicalId]);
               }
               if (
                  trainerSource.kind === "offline" &&
                  isCorrect !== null &&
                  ratingCenter !== null &&
                  playerRating &&
                  problemRating
               ) {
                  ratingCenter = advanceShadowRating(
                     ratingCenter,
                     playerRating,
                     problemRating,
                     isCorrect,
                  );
               }
            })
            .catch((e) => console.error("Failed to apply submission rating:", e));
         if (isCorrect !== null) {
            ratingDelta = null;
            if (trainerSource.kind === "online") refreshPlayerRating(recorded);
         }
         if (currentSessionId != null) {
            clearCurrentProblem();
         }
         if (user && trainerSource.kind === "online" && problem) {
            const cls = classifyAttempt(
               {
                  isCorrect,
                  skipped: false,
                  elapsedMs: elapsed,
                  hintsUsed: submittedHintsUsed,
                  targetMs: submittedTargetMs,
               },
               problem,
            );
            const cleanFirstTry =
               isCorrect === true &&
               answerState.triesUsed === 0 &&
               !wasAssisted;
            const shouldGraduate =
               cleanFirstTry &&
               (Boolean(submittedAttempt?.isRetry) ||
                  settingsForm.targetPaceMode === "off" ||
                  cls.shouldAutoGraduate);
            if (shouldGraduate) {
               void graduateRequeuedProblem(supabase, user.id, submittedCanonicalId)
                  .then((graduated) => {
                     if (graduated) {
                        if (currentDebrief?.problem_id === submittedCanonicalId) {
                           currentDebrief = {
                              ...currentDebrief,
                              requeue_after: null,
                              requeue_reason: null,
                           };
                        }
                        allDebriefs = allDebriefs.map((d) =>
                           d.problem_id === submittedCanonicalId
                              ? { ...d, requeue_after: null, requeue_reason: null }
                              : d,
                        );
                        toasts.success("Cleared from review");
                     }
                  })
                  .catch(() => undefined);
            } else if (
               isCorrect === false ||
               wasAssisted ||
               answerState.triesUsed > 0
            ) {
               const reason: RequeueReason =
                  isCorrect === false
                     ? "missed"
                     : wasAssisted
                       ? "hinted"
                       : "missed";
               void scheduleRetry(submittedCanonicalId, reason, 1);
            }
         }
      }
   }

   function recordSkip() {
      if (!problem) return;
      if (coachAnchor.problemId === problem.id) coachAnchor.skipped = true;

      const elapsed = liveElapsed();
      answerState.attemptIndex = attempts.length;
      attempts = [
         ...attempts,
         {
            problemId: problem.id,
            selectedChoice: answerState.selectedChoice,
            correct: null,
            elapsedMs: elapsed,
            skipped: true,
            flagged: answerState.flagged,
         },
      ];

      if (user || trainerSource.kind === "offline" || trainerSource.kind === "guest") {
         const recorded = trainerSource.recordSubmission({
            problemId:
               trainerSource.kind === "guest"
                  ? (problem.canonical_id ?? problem.id)
                  : problem.id,
            selectedChoice: null,
            isCorrect: null,
            skipped: true,
            flagged: answerState.flagged,
            elapsedMs: elapsed,
            source: currentSource,
            sessionId: currentSessionId,
            hintsUsed: hintLevel,
            targetMs: activeTargetPace ? activeTargetPace.seconds * 1000 : null,
         });
         submissionWrites.set(problem.id, recorded);
         void recorded.catch((e) => console.error("Failed to record skip:", e));
         if (capabilities.coach) {
            coach.recordWorkConclusion(
               recorded.then((result) => result.submissionId),
               problem.canonical_id ?? problem.id,
            );
         }
         if (currentSessionId != null) {
            clearCurrentProblem();
         }
      }
   }

   function handleTimeExpired() {
      if (paused || !problem || loading || answerState.submitted) return;
      const hasInput = isProblemMcq
         ? answerState.selectedChoice != null
         : !!answerState.answer.trim();
      if (hasInput) {
         void submitAnswer(true);
         return;
      }
      const cid = canonicalProblemId(problem);
      recordSkip();
      answerState.elapsedMs = liveElapsed();
      answerState.submitted = true;
      answerState.gaveUp = true;
      coachModeProblemId = null;
      solutionOpen = true;
      if (currentAttempt) {
         finalizeAttempt(workspace, currentAttempt.id, {
            status: "revealed",
            elapsedMs: answerState.elapsedMs,
            hintsUsed: hintLevel,
         });
         persistWorkspace();
      }
      if (user && trainerSource.kind === "online") {
         void scheduleRetry(cid, "skipped", 1);
      }
   }

   // ── Navigation: Previous, Skip / Next, Give Up ────────────────────────────
   function goBack() {
      if (!canGoBack || loading) return;
      syncCurrentAttemptToWorkspace();
      const prev = stepBack(workspace);
      if (!prev) return;
      persistWorkspace();
      void mountActivatedAttempt(prev.id);
   }

   function goForward() {
      if (!canGoForward || loading) return;
      syncCurrentAttemptToWorkspace();
      const next = stepForward(workspace);
      if (!next) return;
      persistWorkspace();
      void mountActivatedAttempt(next.id);
   }

   /**
    * Penalty-free Skip (while unsolved on the latest problem) or Next / Return / Finish
    * (when finalized). If stepped back onto a solved problem, steps forward instead of
    * discarding forward history.
    */
   async function handleSkipOrAdvance() {
      if (loading) return;
      if (canGoForward) {
         goForward();
         return;
      }
      syncCurrentAttemptToWorkspace();
      const a = currentAttempt;

      if (a && a.status === "open") {
         markAttemptSkipped(workspace, a.id);
         if (currentSessionId != null) clearCurrentProblem();
         persistWorkspace();
      }

      if (workspace.pass) {
         const step = advanceUnfinishedPass(workspace);
         persistWorkspace();
         if (!step.done && step.attempt) {
            await mountActivatedAttempt(step.attempt.id);
         } else {
            const trackName = getTrack(workspace, workspace.activeTrackId)?.name ?? "Practice";
            toasts.info(`Finished unfinished queue · Back in ${trackName}`);
            if (step.attempt) {
               await mountActivatedAttempt(step.attempt.id);
            } else {
               await loadProblem();
            }
         }
         return;
      }

      if (a?.isRetry) {
         if (reviewQueueIndex + 1 < reviewQueueIds.length) {
            reviewQueueIndex += 1;
            await startBlindRetry(reviewQueueIds[reviewQueueIndex]!, {
               keepQueue: true,
               silentToast: true,
            });
            return;
         }
         await returnFromReview();
         return;
      }

      const showFirstSkipToast = Boolean(a && a.status === "open" && !workspace.skipHintShown);
      if (showFirstSkipToast) {
         workspace.skipHintShown = true;
         persistWorkspace();
      }
      await loadProblem();
      if (showFirstSkipToast) {
         toasts.info("Skipped · Return anytime in Recent");
      }
   }

   /** Penalty-free skip used by Focus mode and Pace checkpoint as well. */
   function handleSkip() {
      void handleSkipOrAdvance();
   }

   async function handleGiveUp() {
      if (loading || paused || !problem || answerState.submitted) return;
      const confirmed = await modal.confirm({
         title: "See the solution?",
         message:
            "This ends your attempt as unsolved and schedules a fresh try tomorrow. Your work will still be in Recent.",
         confirmLabel: "See solution",
         cancelLabel: "Keep trying",
      });
      if (!confirmed || !problem || answerState.submitted) return;
      const cid = canonicalProblemId(problem);
      const elapsed = liveElapsed();
      recordSkip();
      answerState.elapsedMs = elapsed;
      answerState.hintsUsed = hintLevel;
      answerState.gaveUp = true;
      answerState.submitted = true;
      coachModeProblemId = null;
      solutionOpen = true;
      if (currentAttempt) {
         finalizeAttempt(workspace, currentAttempt.id, {
            status: "revealed",
            elapsedMs: elapsed,
            hintsUsed: hintLevel,
         });
         persistWorkspace();
      }
      if (user && trainerSource.kind === "online") {
         void scheduleRetry(cid, "skipped", 1);
      }
   }

   function togglePause() {
      if (!behavior.allowPause) return;
      if (!problem || loading || answerState.submitted) return;
      if (paused) {
         startedAt = Date.now() - answerState.elapsedMs;
         paused = false;
      } else {
         answerState.elapsedMs = liveElapsed();
         syncCurrentAttemptToWorkspace();
         persistWorkspace();
         if (showWhiteboard) utilityPanel.close();
         paused = true;
      }
   }

   function stripOneShotQueryParams() {
      const current = page.shallow?.url ?? page.url;
      if (
         !current.searchParams.has("problem") &&
         !current.searchParams.has("retry") &&
         !current.searchParams.has("review")
      ) {
         return;
      }
      const next = new URL(current.href);
      next.searchParams.delete("problem");
      next.searchParams.delete("retry");
      next.searchParams.delete("review");
      const qs = next.searchParams.toString();
      void goto(resolve((qs ? `practice?${qs}` : "practice") as ""), {
         shallow: true,
         replace: true,
         state: page.state,
      });
   }

   // ── Mount & Hydration ─────────────────────────────────────────────────────
   onMount(async () => {
      solverPrefs = loadPracticePreferences();
      workspace = loadPracticeWorkspace(workspaceUserId);
      workspaceReady = true;

      const seriesPromise = trainerSource.getSeriesOptions().catch((e) => {
         console.error("Failed to fetch series options:", e);
         return [] as SeriesOption[];
      });

      if (user && trainerSource.kind === "online") {
         void refreshDebriefs();
         void loadServerBookmarkIds();
      }

      // Guest or signed-out online user: direct entry into Practice with local workspace!
      if (!user && trainerSource.kind === "online") {
         seriesOptions = await seriesPromise;
         syncSettingsFormToActiveTrack();

         if (requestedProblem != null) {
            stripOneShotQueryParams();
            await openSpecificProblem(requestedProblem, false);
            return;
         }

         const handoff = consumePracticeHandoff();
         if (handoff) {
            if (handoff.reviewProblemIds?.length) {
               await startReviewQueuePass(handoff.reviewProblemIds);
               return;
            }
            const { track } = saveOrPromoteTrack(workspace, {
               mode: "temporary",
               name: handoff.name ?? "Custom",
               settings: handoff.settings,
               series: seriesOptions,
            });
            persistWorkspace();
            await switchToTrack(track.id, { forceRefresh: true });
            return;
         }

         await resumeOrStartWorkspace();
         return;
      }

      // Baseline rating
      const seq = ++playerRatingSeq;
      trainerSource
         .getPlayerRating()
         .then((r) => {
            if (seq === playerRatingSeq) {
               playerRating = r;
               ratingCenter = r?.rating ?? null;
            }
         })
         .catch((e) => console.error("Failed to fetch player rating:", e));

      try {
         const [loadedSeries, loaded] = await Promise.all([
            seriesPromise,
            trainerSource.loadSession(),
         ]);
         seriesOptions = loadedSeries;

         const s = loaded?.row ?? null;
         if (s) {
            activeSession = s;
            const rawSettings = s.settings as unknown as PracticeSettings;
            const effectiveSettings =
               isRoot && isDefaultUnconfiguredSettings(rawSettings ?? ({} as PracticeSettings))
                  ? initialPracticeSettings(rawSettings, seriesOptions)
                  : rawSettings;

            // Preserve Focus Mode from the loaded session before syncing track filters.
            settingsForm.focusMode = Boolean(effectiveSettings?.focusMode);

            // Legacy non-root practice session URL: hydrate as a temporary Custom track
            // so old deep links continue working without a legacy session manager!
            let legacyCustomTrackId: string | null = null;
            if (trainerSource.kind === "online" && !isRoot && rawSettings) {
               const { track } = saveOrPromoteTrack(workspace, {
                  mode: "temporary",
                  name: s.name?.trim() || "Custom",
                  settings: effectiveSettings,
                  series: seriesOptions,
               });
               legacyCustomTrackId = track.id;
               persistWorkspace();
            }

            if (hasTrackSwitcher) {
               syncSettingsFormToActiveTrack();
            } else {
               applySettings({
                  ...effectiveSettings,
                  triesPerProblem: solverPrefs.triesPerProblem,
               });
            }

            if (capabilities.settings) {
               settingsAutosave = createSettingsAutosave({
                  initial: currentSettings(),
                  write: (snapshot) => trainerSource.updateSettings(snapshot),
                  onError: (e) => {
                     console.error("Failed to persist session settings:", e);
                  },
               });
            }

            if (!capabilities.formats[settingsForm.format]) {
               throw new Error("This downloaded session supports New-mode practice only.");
            }

            const idsPromise = (
               loaded?.localSubmissions.length
                  ? Promise.resolve(
                       loaded.localSubmissions.map((submission) => submission.canonicalId),
                    )
                  : trainerSource.getSessionProblemIds()
            )
               .then((ids) => {
                  for (const id of ids) session.shownIds.add(id);
                  session.drawIndex = ids.length;
               })
               .catch((e) => {
                  console.error("Failed to seed session draw-state:", e);
               });

            // 1. Direct Library handoff (?problem=<id>)
            if (requestedProblem != null) {
               stripOneShotQueryParams();
               await openSpecificProblem(requestedProblem, false);
               void idsPromise.then(() => {
                  configureQueueForActiveTrack();
                  void practiceQueue.warm();
               });
               return;
            }

            // 2. Direct blind retry handoff (?retry=<id>)
            if (requestedRetryProblemId != null) {
               stripOneShotQueryParams();
               await startBlindRetry(requestedRetryProblemId);
               void idsPromise.then(() => {
                  configureQueueForActiveTrack();
                  void practiceQueue.warm();
               });
               return;
            }

            // 3. Blind review queue handoff (?review=1)
            if (startReviewQueue && user && trainerSource.kind === "online") {
               stripOneShotQueryParams();
               await refreshDebriefs();
               const due = dueReviewProblemIds(allDebriefs);
               if (due.length > 0) {
                  await startReviewQueuePass(due);
                  void idsPromise.then(() => {
                     configureQueueForActiveTrack();
                     void practiceQueue.warm();
                  });
                  return;
               }
               toasts.info("No reviews due right now.");
            }

            // 4. Goals / Progress / History / Review custom-practice handoff
            const handoff = consumePracticeHandoff();
            if (handoff && hasTrackSwitcher) {
               if (handoff.reviewProblemIds?.length) {
                  await startReviewQueuePass(handoff.reviewProblemIds);
                  void idsPromise.then(() => {
                     configureQueueForActiveTrack();
                     void practiceQueue.warm();
                  });
                  return;
               }
               const { track } = saveOrPromoteTrack(workspace, {
                  mode: "temporary",
                  name: handoff.name ?? "Custom",
                  settings: handoff.settings,
                  series: seriesOptions,
               });
               persistWorkspace();
               await idsPromise;
               await switchToTrack(track.id, { forceRefresh: true });
               return;
            }

            // 4b. Legacy non-root online session URL
            if (legacyCustomTrackId) {
               await idsPromise;
               await switchToTrack(legacyCustomTrackId, { forceRefresh: true });
               return;
            }

            // 5. Offline / downloaded package / legacy guest resume
            if (!hasTrackSwitcher) {
               if (s.current_problem_id != null) {
                  const pending = await fetchProblemCached(s.current_problem_id);
                  if (pending) {
                     const attempt = createAttemptForProblem(workspace, pending.problem, {
                        trackId: workspace.activeTrackId,
                        elapsedMs: s.current_elapsed_ms ?? 0,
                     });
                     activateAttempt(workspace, attempt.id, { rememberBack: false });
                     mountAttemptOnStage(attempt, pending.problem, pending.progress);
                     void idsPromise.then(() => {
                        configureQueueForActiveTrack();
                        void practiceQueue.warm();
                     });
                     return;
                  }
               }
               await idsPromise;
               await loadProblem();
               return;
            }

            // 6. Standard continuous workspace entry
            const resumed = await resumeOrStartWorkspace({
               serverFallbackProblemId: s.current_problem_id,
               serverFallbackElapsedMs: s.current_elapsed_ms ?? 0,
               waitForIds: idsPromise,
            });
            if (resumed) {
               void idsPromise.then(() => {
                  configureQueueForActiveTrack();
                  void practiceQueue.warm();
               });
               return;
            }
            return;
         }
      } catch (e) {
         error = (e as Error).message || "Could not load practice session.";
         loading = false;
         return;
      }
      await loadProblem();
   });

   async function resumeOrStartWorkspace(options?: {
      serverFallbackProblemId?: number | null;
      serverFallbackElapsedMs?: number;
      waitForIds?: Promise<unknown>;
   }): Promise<boolean> {
      const now = Date.now();
      const awayMs = now - workspace.lastActiveAt;
      const active = workspace.currentAttemptId
         ? workspace.attempts[workspace.currentAttemptId]
         : null;

      // Resume current open attempt if returning shortly OR if it has meaningful work / active retry
      if (
         active &&
         active.status === "open" &&
         !active.dismissed &&
         (awayMs < LONG_ABSENCE_MS || isMeaningfulWork(active) || active.isRetry)
      ) {
         await openWorkspaceAttempt(active.id, {
            rememberBack: false,
            trackId: workspace.activeTrackId,
            attachToTrack: !workspace.pass && !active.isRetry,
         });
         return true;
      }

      // Otherwise check active track's cursor
      const cursor = validTrackCursor(workspace, workspace.activeTrackId, seriesOptions);
      if (cursor && (awayMs < LONG_ABSENCE_MS || isMeaningfulWork(cursor))) {
         await openWorkspaceAttempt(cursor.id, {
            rememberBack: false,
            trackId: workspace.activeTrackId,
            attachToTrack: true,
         });
         return true;
      }

      // Cross-device fallback: if server root session holds an in-progress problem
      // and local workspace had none yet, resume it seamlessly!
      if (options?.serverFallbackProblemId != null && Object.keys(workspace.attempts).length === 0) {
         const pending = await fetchProblemCached(options.serverFallbackProblemId);
         if (pending) {
            const attempt = createAttemptForProblem(workspace, pending.problem, {
               trackId: workspace.activeTrackId,
               elapsedMs: options.serverFallbackElapsedMs ?? 0,
               now,
            });
            activateAttempt(workspace, attempt.id, {
               rememberBack: false,
               trackId: workspace.activeTrackId,
               attachToTrack: true,
               now,
            });
            mountAttemptOnStage(attempt, pending.problem, pending.progress);
            return true;
         }
      }

      if (options?.waitForIds) await options.waitForIds;
      await loadProblem();
      return false;
   }

   // ── Periodic Timer & Save Effects ─────────────────────────────────────────
   $effect(() => {
      if (!timerRunning) return;
      const timer = setInterval(() => {
         timerNow = Date.now();
      }, 250);
      return () => clearInterval(timer);
   });

   $effect(() => {
      if (!timerRunning || !problem) return;
      const pid = problem.id;
      const timer = setInterval(() => {
         syncCurrentAttemptToWorkspace();
         persistWorkspace();
         if (currentSessionId != null) {
            trainerSource.setCurrentProblem(pid, liveElapsed()).catch((e) =>
               console.error("Failed to persist session progress:", e),
            );
         }
      }, 5000);
      return () => clearInterval(timer);
   });

   let lastLimitMs: number | null = null;
   $effect(() => {
      const limit = perProblemLimitMs;
      untrack(() => {
         if (limit === lastLimitMs) return;
         lastLimitMs = limit;
         if (limit == null) return;
         answerState.limitBaselineMs = rebaseCountdownBaseline(
            limit,
            elapsedMs,
            answerState.limitBaselineMs,
         );
      });
   });

   $effect(() => {
      if (!timerRunning) return;
      if (perProblemLimitMs !== lastLimitMs) return;
      if (problemRemainingMs === 0) {
         handleTimeExpired();
      }
   });

   // ── Post-answer Review & Steering ─────────────────────────────────────────
   let isInReview = $derived(Boolean(currentDebrief?.requeue_after));
   let currentReviewLabel = $derived(
      formatDueLabel(currentDebrief?.requeue_after) || "Retry tomorrow",
   );
   let isViewingPastAttempt = $derived.by(() => {
      if (!currentAttempt || !problem) return false;
      const latest = findLatestAttemptForProblem(workspace, canonicalProblemId(problem));
      return Boolean(latest && latest.id !== currentAttempt.id);
   });

   let problemSourceLabel = $derived(
      problem ? formatProblemSourceLabel(problem) : "",
   );
   let problemSourceHref = $derived(
      capabilities.sourceLinks && answerState.submitted && problem
         ? aopsProblemUrl(problem.aops_id)
         : null,
   );
   let resolvedAnswerLabel = $derived.by(() => {
      if (!problem || !hasAnswer) return null;
      if (isProblemMcq && problem.answer_index != null) {
         const letter = String.fromCharCode(65 + problem.answer_index);
         return `(${letter})`;
      }
      return problem.choices?.[problem.answer_index ?? 0] ?? null;
   });

   let steerOptions = $derived.by(() => {
      const current = problem;
      if (!current || workspace.pass || currentAttempt?.isRetry) return [];
      return STEERING_DIRECTIONS.map((dir) => ({
         id: dir.id,
         label: dir.label,
         enabled: canSteerDirection({
            problem: current,
            direction: dir.id,
            series: seriesOptions,
            problemRating: problemRating?.rating ?? null,
         }),
      }));
   });

   async function scheduleRetry(
      canonicalId: number,
      reason: RequeueReason | null,
      days = 1,
   ) {
      if (!user || trainerSource.kind !== "online") return;
      reviewSaving = true;
      try {
         const updated = await schedulePracticeRetry(
            supabase,
            user.id,
            canonicalId,
            reason,
            days,
         );
         if (problem && canonicalProblemId(problem) === canonicalId) {
            currentDebrief = updated;
         }
         const idx = allDebriefs.findIndex((d) => d.problem_id === canonicalId);
         if (idx >= 0) {
            allDebriefs = allDebriefs.map((d, i) => (i === idx ? updated : d));
         } else {
            allDebriefs = [updated, ...allDebriefs];
         }
      } catch (e) {
         console.error("Failed to update review schedule:", e);
         toasts.error("Could not update review queue.");
      } finally {
         reviewSaving = false;
      }
   }

   function toggleReview() {
      if (!problem || reviewSaving || !user || trainerSource.kind !== "online") return;
      const cid = canonicalProblemId(problem);
      const nextReason: RequeueReason | null = isInReview
         ? null
         : answerState.gaveUp
           ? "skipped"
           : answerState.correct === false
             ? "missed"
             : "manual";
      void scheduleRetry(cid, nextReason, 1);
   }

   function handleSteer(direction: SteeringDirection) {
      if (loading || paused || !problem) return;
      const steered = buildSteeredSettings({
         problem,
         direction,
         baseSettings: activeTrackSettings(),
         series: seriesOptions,
         problemRating: problemRating?.rating ?? null,
      });
      if (!steered) {
         toasts.info("No matching problem in that direction.");
         return;
      }
      const label =
         direction === "easier"
            ? "Easier"
            : direction === "harder"
              ? "Harder"
              : "Similar difficulty";
      toasts.info(`${label} · One problem`);
      void loadProblem(steered);
   }

   // Derived UI labels matching Astra's prototype
   let passProgress = $derived(
      workspace.pass
         ? { current: Math.max(1, workspace.pass.visited.length), total: workspace.pass.total }
         : null,
   );
   let footerCaption = $derived(
      workspace.pass
         ? "Unfinished"
         : currentAttempt?.isRetry
           ? reviewQueueIds.length > 1
              ? `Review · ${reviewQueueIndex + 1} / ${reviewQueueIds.length}`
              : "Review"
           : headerSessionName,
   );
   let nextButtonLabel = $derived(
      workspace.pass && workspace.pass.queue.length === 0
         ? "Finish"
         : currentAttempt?.isRetry && !workspace.pass
           ? reviewQueueIndex + 1 < reviewQueueIds.length
              ? "Next"
              : "Return"
           : "Next",
   );
   let sourceHidden = $derived(
      solverPrefs.hideSourceUntilSolved &&
         !answerState.submitted &&
         sourcePeekedForId !== problem?.id,
   );
</script>

<svelte:head>
   <title>{headerSessionName} · ProblemCloud</title>
</svelte:head>

{#if coachAvailable && problem}
   {#key problem.id}
      <CoachContextRegister
         {...problemContextLayer({
            ownerId: "trainer:problem",
            source: "trainer",
            problem,
            policy: "coaching",
         })}
      />
   {/key}
{/if}

<div class="flex h-full w-full flex-col gap-0 overflow-hidden">
   <PracticeTopbar
      sessionName={headerSessionName}
      onOpenSwitcher={hasTrackSwitcher
         ? (el) => {
              acknowledgePracticeSettingsOpen();
              tracksAnchorEl = el;
              tracksModalOpen = true;
           }
         : undefined}
      onOpenRecent={hasTrackSwitcher
         ? (el) => openRecentModal("all", el)
         : undefined}
      onOpenReview={user && isContinuousOnline
         ? (el) => void openReviewModal(el)
         : undefined}
      onOpenMore={hasTrackSwitcher
         ? (el) => {
              acknowledgePracticeSettingsOpen();
              moreAnchorEl = el;
              moreSheetOpen = true;
           }
         : undefined}
      dueCount={topbarDueCount}
      {passProgress}
      onExitPass={() => void handleExitUnfinishedPass()}
      {backHref}
      isTest={false}
      {showWhiteboard}
      hasScratchInk={Boolean(currentAttempt?.hasInk)}
      bookmarked={isBookmarked}
      {bookmarkBusy}
      canBookmark={Boolean(user && trainerSource.kind === "online")}
      onToggleBookmark={toggleBookmark}
      {focusModeActive}
      testFinished={false}
      historyIndex={0}
      historyLength={1}
      timeLimitSeconds={null}
      remainingMs={null}
      totalElapsedMs={0}
      problemVisible={!!problem}
      {loading}
      allowPause={behavior.allowPause}
      showTimer={solverPrefs.showTimer}
      submitted={answerState.submitted}
      {isLatest}
      {paused}
      {autoPaused}
      {elapsedMs}
      {problemRemainingMs}
      targetPaceSeconds={activeTargetPace?.seconds ?? null}
      targetPaceLabel={activeTargetPace?.label ?? null}
      paceState={activePaceState}
      coachAvailable={coachModeAvailable}
      showCoach={coachMode}
      {moreOptions}
      onToggleWhiteboard={() => utilityPanel.toggle("whiteboard")}
      onToggleCoach={toggleCoachMode}
      onTogglePause={togglePause}
   />

   <div class="flex min-h-0 w-full flex-1 flex-col items-stretch justify-center gap-0 lg:flex-row">
      <main class="flex min-h-0 w-full min-w-0 flex-1 flex-col justify-between overflow-hidden pt-0">
         {#if trainerSource.kind === "offline"}
            <div class="mx-4 mt-2 flex items-center gap-2 rounded-md bg-surface-container-low px-3 py-2 text-xs text-muted-foreground sm:mx-6">
               <Icon name="download" class="shrink-0" />
               <span>
                  Downloaded New mode. Coach, reports, source links, server history,
                  and other practice modes remain online-only.
               </span>
            </div>
         {/if}

         {#if loading}
            <div
               class="mx-auto flex min-h-0 w-full flex-1 flex-col"
               role="status"
               aria-label="Generating problem..."
            >
               <div
                  bind:clientHeight={problemRegionHeight}
                  class="relative flex min-h-0 w-full flex-1 flex-col"
               >
                  <div
                     style="height: {statementShelfHeight};"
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
         {:else if error !== null}
            <div class="flex flex-1 flex-col items-center justify-center gap-4 px-4 text-center">
               <div class="flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                  <Icon name="error" fontsize={20} />
               </div>
               <div class="flex max-w-md flex-col gap-1">
                  <h2 class="text-sm font-semibold">Could not load a problem</h2>
                  {#if error}
                     <p class="text-xs text-muted-foreground">{error}</p>
                  {/if}
               </div>
               <Button size="sm" onclick={() => loadProblem()}>Retry</Button>
            </div>
         {:else if !problem}
            <div class="flex flex-1 flex-col items-center justify-center gap-4 px-4 text-center">
               <div class="flex size-10 items-center justify-center rounded-full bg-surface-container text-muted-foreground">
                  <Icon name="filter_alt_off" fontsize={20} />
               </div>
               <div class="flex max-w-md flex-col gap-1">
                  <h2 class="text-sm font-semibold">No new matches</h2>
                  <p class="text-xs text-muted-foreground">
                     {#if hasTrackSwitcher}
                        You’ve reached the end of {headerSessionName} for now. Your earlier work is still in Recent.
                     {:else}
                        You’ve reached the end of {headerSessionName} for now. Reset shown problems to practice them again.
                     {/if}
                  </p>
               </div>
               <div class="flex flex-wrap items-center justify-center gap-2">
                  {#if hasTrackSwitcher}
                     <Button variant="outline" size="sm" onclick={() => (tracksModalOpen = true)}>
                        Choose track
                     </Button>
                     <Button size="sm" onclick={() => openRecentModal("unfinished")}>
                        Unfinished
                     </Button>
                  {:else}
                     <Button size="sm" onclick={resetSession} class="gap-1.5">
                        <Icon name="restart_alt" />
                        Reset shown problems
                     </Button>
                  {/if}
               </div>
            </div>
         {:else}
            {@const displayedProblemId = problem.id}
            <div class="mx-auto flex min-h-0 w-full flex-1 flex-col animate-fade-in">
               {#if currentAttempt?.isRetry || !focusModeActive}
                  <div class="flex shrink-0 justify-center px-4 pt-2 sm:px-6" class:invisible={paused}>
                     <div class="flex w-full max-w-[48rem] flex-col gap-1">
                        {#if currentAttempt?.isRetry}
                           <div class="flex items-center gap-1.5 text-xs font-semibold text-primary-foreground">
                              <Icon name="schedule" fontsize={14} class="shrink-0" />
                              <span>
                                 {answerState.submitted
                                    ? "Retry"
                                    : currentAttempt.assisted || hintLevel > 0
                                      ? "Retry with help"
                                      : "Independent retry"}
                                 {#if reviewQueueIds.length > 1}
                                    · {reviewQueueIndex + 1} / {reviewQueueIds.length}
                                 {/if}
                              </span>
                           </div>
                        {/if}

                        {#if !focusModeActive}
                           <div class="flex min-h-9 md:min-h-0 items-center justify-between gap-2 text-[13px] md:text-xs text-muted-foreground">
                              <div class="flex min-w-0 items-center gap-2">
                                 {#if sourceHidden}
                                    <span class="truncate text-muted-foreground/75">Source hidden</span>
                                    <button
                                       type="button"
                                       onclick={() => {
                                          sourcePeekedForId = displayedProblemId;
                                       }}
                                       class="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    >
                                       Reveal
                                    </button>
                                 {:else}
                                    <span class="truncate" title={problemSourceLabel}>{problemSourceLabel}</span>
                                    {#if solverPrefs.hideSourceUntilSolved && !answerState.submitted}
                                       <button
                                          type="button"
                                          onclick={() => {
                                             sourcePeekedForId = null;
                                          }}
                                          class="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                       >
                                          Hide
                                       </button>
                                    {/if}
                                 {/if}
                              </div>

                              <div class="flex shrink-0 items-center gap-0.5">
                                 {#if user && trainerSource.kind === "online"}
                                    <button
                                       type="button"
                                       onclick={toggleBookmark}
                                       disabled={bookmarkBusy}
                                       aria-pressed={isBookmarked}
                                       aria-label={isBookmarked ? "Remove bookmark" : "Bookmark"}
                                       title={isBookmarked ? "Remove bookmark" : "Bookmark"}
                                       class={cn(
                                          "inline-flex size-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40 sm:hidden",
                                          isBookmarked && "text-primary-foreground",
                                       )}
                                    >
                                       <Icon name="bookmark" fontsize={19} fill={isBookmarked} />
                                    </button>
                                 {/if}

                                 {#if problemSourceHref}
                                    <a
                                       href={problemSourceHref}
                                       target="_blank"
                                       rel="noopener noreferrer"
                                       class="inline-flex size-9 sm:size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                       aria-label="View problem source"
                                       title="View problem source"
                                    >
                                       <Icon name="open_in_new" fontsize={16} />
                                    </a>
                                 {/if}
                              </div>
                           </div>
                        {/if}
                     </div>
                  </div>
               {/if}

               <div
                  bind:clientHeight={problemRegionHeight}
                  class="relative flex min-h-0 w-full flex-1 flex-col"
               >
                  <div
                     style="height: {statementShelfHeight};"
                     class="relative flex w-full shrink-0 flex-col transition-[height] duration-300 ease-out motion-reduce:transition-none"
                  >
                  <div
                     class={cn(
                        "flex min-h-0 w-full flex-1 flex-col items-center gap-5 overflow-y-auto px-4 transition-opacity duration-200 sm:px-6",
                        coachExpanded
                           ? "overscroll-contain pb-6"
                           : "pb-5",
                        coachExpanded &&
                           coachStatementCollapsed &&
                           "pointer-events-none overflow-hidden pb-0 opacity-0",
                     )}
                     aria-hidden={coachExpanded && coachStatementCollapsed ? "true" : undefined}
                  >
                     {#if debugMode && !focusModeActive}
                        <DebugInfo
                           {problem}
                           {playerRating}
                           {problemRating}
                           bind:showRawLatex
                           onClose={() => (debugPanelOpen = false)}
                        />
                     {/if}

                     <div
                        bind:clientHeight={statementContentHeight}
                        class="my-auto flex min-h-fit w-full flex-none flex-col items-center justify-center"
                     >
                        {#if debugMode && showRawLatex && !focusModeActive}
                           <pre
                              class="w-full max-w-[48rem] overflow-x-auto rounded-lg border border-border/80 bg-surface-container/50 px-4 py-4 text-left font-mono text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground">{problem.statement ??
                                 ""}</pre>
                        {:else}
                           <MathStatement
                              text={formatProblemText(
                                 problem.statement ?? "",
                                 isProblemMcq && !coachMode,
                              )}
                              class="type-problem w-full max-w-[48rem] py-4 text-left font-serif text-foreground"
                           />
                        {/if}

                        {#if coachMode && isProblemMcq && isMultipleChoice(problem.choices) && !hasEmbeddedChoices}
                           <div class="flex w-full max-w-[48rem] flex-wrap items-center gap-x-2.5 gap-y-1.5 pt-2 text-xs text-foreground sm:text-sm">
                              {#each problem.choices as choice, i}
                                 <span class="inline-flex items-center gap-1 rounded-md border border-border/50 bg-surface-container/30 px-2 py-0.5">
                                    <span class="font-semibold text-muted-foreground">{String.fromCharCode(65 + i)}.</span>
                                    <LaTeX>${choice}$</LaTeX>
                                 </span>
                              {/each}
                           </div>
                        {/if}
                     </div>

                     {#if !coachMode}
                        <div
                           bind:clientHeight={null, measureAnswerBox}
                           class="flex w-full max-w-[48rem] shrink-0 flex-col gap-2"
                        >
                           {#if !answerState.submitted && currentDebrief?.takeaway && !currentAttempt?.isRetry}
                              <div class="flex items-center justify-between gap-2 text-xs">
                                 {#if notePeekedForId === displayedProblemId}
                                    <div class="flex w-full items-start justify-between gap-2 rounded-lg border border-border/60 bg-surface-container-low/70 px-3 py-2 text-foreground">
                                       <span class="min-w-0">
                                          <span class="font-medium text-muted-foreground">Previous note: </span>
                                          {currentDebrief.takeaway}
                                       </span>
                                       <button
                                          type="button"
                                          class="shrink-0 text-muted-foreground underline hover:text-foreground"
                                          onclick={() => {
                                             notePeekedForId = null;
                                          }}
                                       >
                                          Hide
                                       </button>
                                    </div>
                                 {:else}
                                    <button
                                       type="button"
                                       class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-surface-container-low hover:text-foreground"
                                       onclick={() => {
                                          notePeekedForId = displayedProblemId;
                                       }}
                                    >
                                       <Icon name="lightbulb" fontsize={14} />
                                       Show note
                                    </button>
                                 {/if}
                              </div>
                           {/if}

                           {#if showPaceCheckpoint && activeTargetPace && problem}
                              <div
                                 class="mb-1 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-unsure/40 bg-unsure-container/30 px-3 py-2 text-xs text-foreground"
                                 role="status"
                                 aria-live="polite"
                              >
                                 <div class="flex min-w-0 items-center gap-2">
                                    <Icon name="schedule" fontsize={15} class="shrink-0 text-unsure" />
                                    <span class="min-w-0">
                                       <span class="font-medium">
                                          {formatPaceDuration(activeTargetPace.seconds)} reached
                                       </span>
                                       <span class="text-muted-foreground">
                                          · {activeTargetPace.label}
                                       </span>
                                    </span>
                                 </div>
                                 <div class="flex shrink-0 flex-wrap items-center gap-1">
                                    {#if coachModeAvailable}
                                       <Button
                                          variant="outline"
                                          size="xs"
                                          onclick={() => {
                                             checkpointDismissedForId = displayedProblemId;
                                             toggleCoachMode();
                                          }}
                                       >
                                          Coach
                                       </Button>
                                    {/if}
                                    <Button
                                       variant="ghost"
                                       size="xs"
                                       onclick={() => {
                                          checkpointDismissedForId = displayedProblemId;
                                          handleSkip();
                                       }}
                                    >
                                       Skip
                                    </Button>
                                    <Button
                                       variant="ghost"
                                       size="xs"
                                       onclick={() => {
                                          checkpointDismissedForId = displayedProblemId;
                                       }}
                                    >
                                       Dismiss
                                    </Button>
                                 </div>
                              </div>
                           {/if}

                           {#if !answerState.submitted}
                              <div class="flex min-h-7 items-center justify-end gap-1.5">
                                 {#if hintsAvailable}
                                    <HintRail
                                       level={hintLevel}
                                       disabled={paused}
                                       flashToken={hintFlashToken}
                                       onselect={(rung) => void takeHint(rung)}
                                    />
                                 {/if}

                                 <button
                                    type="button"
                                    disabled={paused}
                                    onclick={() => void handleGiveUp()}
                                    class="inline-flex h-9 md:h-7 shrink-0 items-center gap-1.5 md:gap-1 rounded-full border border-border/60 px-3 md:px-2.5 text-[13px] md:text-xs font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
                                    title="See solution"
                                 >
                                    <Icon name="book_5" fontsize={16} class="shrink-0" />
                                    <span class="hidden sm:inline">Solution</span>
                                 </button>
                              </div>

                              {#if currentAttempt && currentAttempt.wrongLabels.length > 0}
                                 <p class="w-full max-w-[48rem] text-xs text-muted-foreground">
                                    Tried {currentAttempt.wrongLabels.join(", ")}. You can try again.
                                 </p>
                              {/if}

                              {#key currentAttempt?.id ?? problem.id}
                                 <ProblemAnswer
                                    bind:this={answerFeedback}
                                    choices={problem.choices}
                                    answerIndex={problem.answer_index}
                                    responseKind={problem.response_kind}
                                    answerStatus={problem.answer_status}
                                    bind:answer={answerState.answer}
                                    bind:selectedChoice={answerState.selectedChoice}
                                    bind:eliminated={answerState.eliminatedChoices}
                                    showAnswerState={false}
                                    disabled={paused}
                                    onEnter={() => submitAnswer()}
                                 />
                              {/key}
                           {:else}
                              {#if !answerState.gaveUp}
                                 {#key currentAttempt?.id ?? problem.id}
                                    <ProblemAnswer
                                       choices={problem.choices}
                                       answerIndex={problem.answer_index}
                                       responseKind={problem.response_kind}
                                       answerStatus={problem.answer_status}
                                       bind:answer={answerState.answer}
                                       bind:selectedChoice={answerState.selectedChoice}
                                       bind:eliminated={answerState.eliminatedChoices}
                                       showAnswerState={isProblemMcq
                                          ? answerState.correct === true && behavior.revealAnswerState && hasAnswer
                                          : false}
                                       disabled={true}
                                    />
                                 {/key}
                              {/if}

                              <PostAnswerBar
                                 correct={answerState.correct}
                                 gaveUp={answerState.gaveUp}
                                 isRetry={Boolean(currentAttempt?.isRetry)}
                                 assisted={Boolean(currentAttempt?.assisted)}
                                 triesUsed={answerState.triesUsed}
                                 hintsUsed={answerState.hintsUsed}
                                 elapsedMs={answerState.elapsedMs}
                                 answerLabel={resolvedAnswerLabel}
                                 canReview={Boolean(user && trainerSource.kind === "online")}
                                 inReview={isInReview}
                                 reviewLabel={currentReviewLabel}
                                 isPastAttempt={isViewingPastAttempt}
                                 {reviewSaving}
                                 onToggleReview={toggleReview}
                                 {hasSolutions}
                                 {solutionOpen}
                                 onToggleSolution={() => {
                                    solutionOpen = !solutionOpen;
                                 }}
                                 hasNote={Boolean(currentDebrief?.takeaway)}
                                 noteOpen={debriefExpandedForId === displayedProblemId}
                                 onToggleNote={
                                    user && trainerSource.kind === "online" && submittedDebriefAttempt
                                       ? () => {
                                            debriefExpandedForId =
                                               debriefExpandedForId === displayedProblemId
                                                  ? null
                                                  : displayedProblemId;
                                         }
                                       : undefined
                                 }
                                 {steerOptions}
                                 onSteer={handleSteer}
                              />

                              {#if user && trainerSource.kind === "online" && submittedDebriefAttempt && debriefExpandedForId === displayedProblemId}
                                 <ProblemDebriefCard
                                    class="w-full max-w-[48rem]"
                                    compact
                                    {supabase}
                                    userId={user.id}
                                    {problem}
                                    attempt={submittedDebriefAttempt}
                                    debrief={currentDebrief}
                                    onsaved={(saved) => {
                                       currentDebrief = saved;
                                       const idx = allDebriefs.findIndex(
                                          (d) => d.problem_id === saved.problem_id,
                                       );
                                       allDebriefs =
                                          idx >= 0
                                             ? allDebriefs.map((d, i) => (i === idx ? saved : d))
                                             : [...allDebriefs, saved];
                                    }}
                                    onmasterysync={(synced) => {
                                       masteryTouched = true;
                                       if (currentProgress) currentProgress.mastery = synced;
                                    }}
                                 />
                              {/if}

                              {#if solutionOpen && hasSolutions}
                                 {#key `${currentAttempt?.id ?? problem.id}:sol`}
                                    <div class="w-full max-w-[48rem]" transition:slide={{ duration: 180 }}>
                                       <ProblemSolution
                                          class="w-full"
                                          solutions={problem.official_solutions}
                                          defaultOpen={true}
                                       />
                                    </div>
                                 {/key}
                              {/if}
                           {/if}
                        </div>
                     {/if}
                  </div>
                  {#if coachExpanded && coachStatementCollapsed}
                     <button
                        type="button"
                        onclick={() => (coachStatementCollapsed = false)}
                        class="absolute inset-0 flex w-full items-center justify-center px-4 text-sm font-medium text-muted-foreground transition-colors hover:bg-surface-container-low/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:px-6"
                        aria-label="Show problem statement"
                     >
                        <span class="flex w-full max-w-[48rem] items-center justify-between gap-2">
                           <span class="truncate">Show problem</span>
                           <Icon name="expand_more" fontsize={20} class="shrink-0" />
                        </span>
                     </button>
                  {:else if coachExpanded}
                     <div
                        class="pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-gradient-to-t from-background via-background/70 to-transparent"
                        aria-hidden="true"
                     ></div>
                  {/if}
                  </div>

                  {#if coachMode}
                     <div
                        bind:clientHeight={null, measureCompactCoach}
                        style:min-height={!coachExpanded && emptyCoachFootprint > 0
                           ? `${emptyCoachFootprint}px`
                           : undefined}
                        class={cn(
                           "flex w-full flex-col",
                           coachExpanded
                              ? "min-h-0 flex-1"
                              : "shrink-0 justify-end",
                        )}
                     >
                        <CoachInline
                           compact={!coachExpanded}
                           quickActions={coachQuickActions}
                           onQuickAction={selectCoachQuickAction}
                           bind:composerRef={coachComposer}
                           bind:chromeHeight={coachChromeHeight}
                           statementCollapsed={coachStatementCollapsed}
                           onToggleStatement={() =>
                              (coachStatementCollapsed = !coachStatementCollapsed)}
                           onSetStatementCollapsed={(collapsed) =>
                              (coachStatementCollapsed = collapsed)}
                           closeLabel={answerState.submitted ? "Problem" : "Answer"}
                           onClose={() => void setCoachMode(false)}
                        />
                     </div>
                  {/if}

                  {#if paused}
                     <PauseOverlay
                        timeMs={pauseTimeMs}
                        canEndSession={false}
                        endingSession={sessionBusy}
                        onResume={togglePause}
                        onOpenSettings={() => {
                           if (hasTrackSwitcher) {
                              preferencesOpen = true;
                           } else {
                              acknowledgePracticeSettingsOpen();
                              utilityPanel.open("practice-settings");
                           }
                        }}
                        onEndSession={finishSession}
                     />
                  {/if}
               </div>

               <PracticeFooter
                  gradeImmediately={true}
                  {isLatest}
                  submitted={answerState.submitted}
                  {paused}
                  {focusModeActive}
                  {canGoBack}
                  {canGoForward}
                  submittingTest={false}
                  {cannotSubmit}
                  {hasAnswer}
                  answerContributionAvailable={capabilities.problemReports &&
                     answerContributionAvailable}
                  onReport={() => openProblemReport(true)}
                  triesUsed={answerState.triesUsed}
                  triesPerProblem={settingsForm.triesPerProblem}
                  {triesRemaining}
                  {playerRating}
                  {ratingDelta}
                  correct={answerState.correct}
                  coachAvailable={coachModeAvailable}
                  {coachMode}
                  {coachExpanded}
                  {footerCaption}
                  nextLabel={nextButtonLabel}
                  onBack={goBack}
                  onForward={goForward}
                  onSkip={handleSkip}
                  onAnother={() => void handleSkipOrAdvance()}
                  hideRatingFeedback={true}
                  onJumpToLatest={() => {}}
                  onLoadProblem={() => void handleSkipOrAdvance()}
                  onSubmitAnswer={() => void submitAnswer()}
                  onSubmitTest={() => {}}
                  onToggleCoach={toggleCoachMode}
               />
            </div>
         {/if}
      </main>

      {#if !hasTrackSwitcher}
         <UtilityPanelRegister
            view="practice-settings"
            ownerId={`practice:${sessionParam}`}
            label="Settings"
            sizing={{
               width: { default: 320, min: 280, max: Number.POSITIVE_INFINITY },
               mobileHeight: { defaultRatio: 0.5, minRatio: 0.35, maxRatio: 0.9 },
            }}
         >
            {#if capabilities.settings}
               <SettingsPanel
                  bind:form={settingsForm}
                  {seriesOptions}
                  loadSeriesDimensions={trainerSource.getSeriesDimensions}
                  loadSeriesNumberLine={trainerSource.getSeriesNumberLine}
                  loadSeriesYearSpan={trainerSource.getSeriesYearSpan}
                  historyAvailable={trainerSource.kind === "online" && !!user}
                  adaptiveAvailable={capabilities.adaptive}
                  historyUnavailableReason="Downloaded practice currently draws unattempted problems."
                  onFocusModeChange={setFocusMode}
                  onClose={() => {
                     flushSettings();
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
         {#key whiteboardPersistKey}
            <WhiteboardPanel
               store={whiteboardStore}
               persistKey={whiteboardPersistKey}
            />
         {/key}
      </UtilityPanelRegister>

      <PracticeTracksModal
         bind:open={tracksModalOpen}
         anchorEl={tracksAnchorEl}
         {workspace}
         {seriesOptions}
         {supabase}
         loadSeriesDimensions={trainerSource.getSeriesDimensions}
         loadSeriesNumberLine={trainerSource.getSeriesNumberLine}
         loadSeriesYearSpan={trainerSource.getSeriesYearSpan}
         countMatches={trainerSource.countMatches ? handleCountMatches : undefined}
         historyAvailable={trainerSource.kind === "online" && !!user}
         adaptiveAvailable={capabilities.adaptive}
         onSelectTrack={(trackId) => void switchToTrack(trackId)}
         onSaveTrack={handleSaveTrack}
         onRemoveTrack={handleRemoveTrack}
      />

      <RecentProblemsModal
         bind:open={recentModalOpen}
         anchorEl={recentAnchorEl}
         initialTab={recentInitialTab}
         {workspace}
         {bookmarkedCanonicalIds}
         {extraBookmarks}
         {bookmarksLoading}
         onOpenAttempt={handleOpenAttemptFromRecent}
         onOpenProblemId={(pid) => void openSpecificProblem(pid)}
         onDismissAttempt={handleDismissFromQueue}
         onClearCasualSkips={handleClearCasualSkips}
         onStartUnfinishedPass={(trackId) => void handleStartUnfinishedPass(trackId)}
      />

      <ReviewQueueModal
         bind:open={reviewModalOpen}
         anchorEl={reviewAnchorEl}
         items={reviewQueueItems}
         loading={reviewQueueLoading}
         onRetryProblem={(pid) => void startBlindRetry(pid)}
         onViewProblem={(pid) => void openSpecificProblem(pid, true, { preferLatest: true })}
      />

      <PracticeMoreSheet
         bind:open={moreSheetOpen}
         anchorEl={moreAnchorEl}
         showTests={isContinuousOnline}
         showReview={Boolean(user && isContinuousOnline)}
         dueCount={reviewDueIds.length}
         showTimer={solverPrefs.showTimer}
         hideSourceUntilSolved={solverPrefs.hideSourceUntilSolved}
         triesPerProblem={solverPrefs.triesPerProblem}
         focusMode={settingsForm.focusMode}
         showSkipInFocus={Boolean(!loading && !answerState.submitted && problem && settingsForm.focusMode)}
         canBookmark={Boolean(user && trainerSource.kind === "online" && problem)}
         bookmarked={isBookmarked}
         {bookmarkBusy}
         canReport={capabilities.problemReports}
         showDebugOption={settings.debugMode}
         debugActive={debugMode}
         onOpenTests={() => {
            syncCurrentAttemptToWorkspace();
            persistWorkspace();
            void goto(resolve("tests"));
         }}
         onOpenReview={() => void openReviewModal(moreAnchorEl)}
         onOpenRecent={() => openRecentModal("all", recentAnchorEl ?? moreAnchorEl)}
         onToggleBookmark={toggleBookmark}
         onToggleTimer={() =>
            updateSolverPreferences({
               ...solverPrefs,
               showTimer: !solverPrefs.showTimer,
            })}
         onOpenPreferences={() => {
            acknowledgePracticeSettingsOpen();
            preferencesOpen = true;
         }}
         onToggleFocusMode={() => setFocusMode(!settingsForm.focusMode)}
         onSkip={handleSkip}
         onReport={() => openProblemReport()}
         onToggleDebug={() => {
            debugPanelOpen = !debugPanelOpen;
         }}
      />

      <PreferencesModal
         bind:open={preferencesOpen}
         anchorEl={moreAnchorEl}
         preferences={solverPrefs}
         onChange={updateSolverPreferences}
      />
   </div>
</div>
