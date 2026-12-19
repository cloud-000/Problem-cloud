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
   import { fade, fly, slide } from "svelte/transition";
   import SettingsPanel from "./SettingsPanel.svelte";
   import PauseOverlay from "./PauseOverlay.svelte";
   import PreferencesModal from "./PreferencesModal.svelte";
   import PracticeSessionsModal from "./PracticeSessionsModal.svelte";
   import PracticeMoreSheet from "./PracticeMoreSheet.svelte";
   import SessionProblemsModal, { type BookmarkedProblemSummary } from "./SessionProblemsModal.svelte";
   import ReviewQueueModal, { type ReviewQueueItem } from "./ReviewQueueModal.svelte";
   import PostAnswerBar from "./PostAnswerBar.svelte";
   import PracticeTopbar, { type PracticeOverlayHeader } from "./PracticeTopbar.svelte";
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
      buildPresetSettings,
      getPresetInfo,
      identifyPreset,
      initialPracticeSettings,
      isDefaultUnconfiguredSettings,
      selectionKey,
      type BuiltInPresetId,
      type SeriesOption,
   } from "#lib/practice/presets.js";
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
      appendSessionEntry,
      applyDraftPatch,
      canGoBack,
      canGoForward,
      clampSessionPosition,
      clearUnfinishedInSession,
      createSessionEntry,
      dismissOpenEntry,
      finalizeSessionEntry,
      findDuplicateSession,
      findOpenEntryForCanonical,
      findSessionForGoal,
      findSessionForPreset,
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
      recomputeSessionCounts,
      sessionUsesDefaultAimeMix,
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
      createLocalPracticeSessionStore,
      createSupabasePracticeSessionStore,
      type PracticeSessionStore,
   } from "#lib/practice/session-store.js";
   import { consumePracticeHandoff } from "#lib/practice/handoff.js";
   import {
      createPracticeSettingsForm,
      practiceSettingsFromForm,
      type PracticeSettingsForm,
   } from "./practice-settings";

   type OverlayAttemptState = {
      draftAnswer: string;
      selectedChoice: number | null;
      eliminatedChoices: number[];
      wrongAnswers: string[];
      wrongLabels: string[];
      hintsUsed: number;
      assisted: boolean;
      submitted: boolean;
      correct: boolean | null;
      gaveUp: boolean;
      elapsedMs: number;
      submissionId: number | null;
   };

   type TransientOverlay =
      | {
           kind: "problem";
           problemId: number;
           canonicalId: number;
           scratchKey: string;
           backLabel: string;
           state: OverlayAttemptState;
        }
      | {
           kind: "retry";
           problemId: number;
           canonicalId: number;
           queueIds: number[];
           queueIndex: number;
           scratchKey: string;
           backLabel: string;
           state: OverlayAttemptState;
        };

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
   let { supabase, user } = $derived(data);
   let capabilities = $derived(trainerSource.capabilities);

   let settingsForm = $state<PracticeSettingsForm>(createPracticeSettingsForm());
   let seriesOptions = $state<SeriesOption[]>([]);
   let paused = $state(false);

   // ── Practice v2 Sessions Store ────────────────────────────────────────────
   let storeState = $state<PracticeStoreState>({
      activeSessionId: null,
      sessions: [],
   });
   let sessionStore = $state<PracticeSessionStore | null>(null);
   let transientOverlay = $state<TransientOverlay | null>(null);
   let transientOverlayHasInk = $state(false);
   let drawingNext = $state(false);
   let fallbackRouteSession = $state<PracticeSessionRow | null>(null);

   let hasSessionUI = $derived(trainerSource.kind === "online");
   let activeSession = $derived(getActiveSession(storeState));
   let currentEntry = $derived(
      transientOverlay ? null : activeSession ? getCurrentEntry(activeSession) : null,
   );
   let headerSessionName = $derived(
      hasSessionUI
         ? (activeSession?.name?.trim() || "AIME 10+")
         : (fallbackRouteSession?.name?.trim() || "Practice"),
   );
   let currentSessionNumericId = $derived(
      transientOverlay
         ? null
         : activeSession
           ? numericSessionId(activeSession.id)
           : (fallbackRouteSession?.id ?? null),
   );

   // Cache loaded ProblemRow + ProblemProgress objects in memory by problemId
   // so Back / Forward / Problems jumping / session switching stay instant.
   const problemCache = new Map<number, { problem: ProblemRow; progress: ProblemProgress | null }>();

   function makeOverlayAttemptState(): OverlayAttemptState {
      return {
         draftAnswer: "",
         selectedChoice: null,
         eliminatedChoices: [],
         wrongAnswers: [],
         wrongLabels: [],
         hintsUsed: 0,
         assisted: false,
         submitted: false,
         correct: null,
         gaveUp: false,
         elapsedMs: 0,
         submissionId: null,
      };
   }

   // ── Per-entry Scratchpad / Whiteboard (local-only) ────────────────────────
   let showWhiteboard = $derived(utilityPanel.activeView === "whiteboard");
   let whiteboardPersistKey = $derived(
      transientOverlay
         ? `whiteboard:overlay:${transientOverlay.scratchKey}`
         : currentEntry
           ? whiteboardKeyForEntry(currentEntry)
           : "whiteboard:scratch",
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
      const nextHasInk = whiteboardStore.document.items.length > 0;
      if (transientOverlay) {
         transientOverlayHasInk = nextHasInk;
         return;
      }
      if (currentEntry && currentEntry.hasInk !== nextHasInk) {
         // Local-only ink tracking; never alters `dismissed`.
         currentEntry.hasInk = nextHasInk;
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
   let sessionBusy = $state(false);
   let settingsAutosave = $state.raw<ReturnType<typeof createSettingsAutosave<PracticeSettings>> | null>(null);

   function applySettings(raw: PracticeSettings) {
      settingsForm = createPracticeSettingsForm(raw);
   }

   async function finishSession() {
      if (!fallbackRouteSession || sessionBusy) return;
      sessionBusy = true;
      try {
         await trainerSource.finishSession();
         await goto(resolve("practice"));
      } catch (e) {
         error = (e as Error).message;
         sessionBusy = false;
      }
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
   let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;

   let atLatest = $derived(
      transientOverlay ? true : activeSession ? isAtLatest(activeSession) : true,
   );
   let isLatest = $derived(
      transientOverlay
         ? true
         : activeSession
           ? isAtLatest(activeSession) && !answerState.submitted
           : true,
   );
   let canBack = $derived(
      !transientOverlay && activeSession ? canGoBack(activeSession) : false,
   );
   let canForward = $derived(
      !transientOverlay && activeSession ? canGoForward(activeSession) : false,
   );
   let displayPosition = $derived(
      !transientOverlay && activeSession && currentEntry
         ? getEntryDisplayPosition(activeSession, currentEntry)
         : null,
   );
   let activeWrongLabels = $derived(
      transientOverlay
         ? transientOverlay.state.wrongLabels
         : (currentEntry?.wrongLabels ?? []),
   );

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
   let sessionsModalOpen = $state(false);
   let sessionsAnchorEl = $state<HTMLElement | null>(null);
   let problemsModalOpen = $state(false);
   let problemsAnchorEl = $state<HTMLElement | null>(null);
   let problemsInitialTab = $state<"all" | "unfinished" | "savedTab">("all");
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

   // ── Bookmarks (Global, synced with DB problem_progress.engagement) ────────
   let bookmarkBusy = $state(false);
   let bookmarkedCanonicalIds = new SvelteSet<number>();
   let extraBookmarks = $state<BookmarkedProblemSummary[]>([]);
   let bookmarksLoading = $state(false);

   let isBookmarked = $derived(
      problem ? bookmarkedCanonicalIds.has(canonicalProblemId(problem)) : false,
   );

   function findEntryByCanonicalAnywhere(cid: number): SessionEntry | null {
      if (activeSession) {
         const inActive = activeSession.entries.find((e) => e.canonicalId === cid);
         if (inActive) return inActive;
      }
      for (const s of storeState.sessions) {
         const found = s.entries.find((e) => e.canonicalId === cid);
         if (found) return found;
      }
      return null;
   }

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
         if (!activeSession?.entries.some((e) => e.canonicalId === cid)) {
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
         extraBookmarks = rows.map((p) => {
            const cid = canonicalProblemId(p);
            const otherEntry = findEntryByCanonicalAnywhere(cid);
            return {
               problemId: otherEntry?.problemId ?? p.id,
               canonicalId: cid,
               sourceLabel: formatProblemSourceLabel(p),
               subtitle: otherEntry ? "From another session" : "Saved in Library",
            };
         });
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
         toasts.info(wasSaved ? "Bookmark removed" : "Bookmarked · Find it in Problems");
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

   let reviewDueIds = $derived(dueReviewProblemIds(allDebriefs));
   let topbarDueCount = $derived.by(() => {
      const currentCid =
         transientOverlay?.kind === "retry" && !transientOverlay.state.submitted
            ? transientOverlay.canonicalId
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
         const entryMatch = findEntryByCanonicalAnywhere(d.problem_id);
         const label =
            entryMatch?.sourceLabel ??
            reviewProblemLabels.get(d.problem_id) ??
            `Problem #${d.problem_id}`;
         return {
            problemId: entryMatch?.problemId ?? d.problem_id,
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
                  !findEntryByCanonicalAnywhere(d.problem_id) &&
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

   function openProblemsModal(
      tab: "all" | "unfinished" | "savedTab" = "all",
      anchor?: HTMLElement | null,
   ) {
      if (anchor !== undefined) problemsAnchorEl = anchor;
      problemsInitialTab = tab;
      problemsModalOpen = true;
      if (user && trainerSource.kind === "online") {
         void loadServerBookmarkIds().then(() => hydrateExtraBookmarks());
      }
   }

   // ── Topbar More Menu ──────────────────────────────────────────────────────
   let moreOptions = $derived<DropdownOption[]>([
      ...(hasSessionUI
         ? [
              {
                 label: "Tests",
                 icon: "timer",
                 onclick: () => {
                    void flushAllPending();
                    void goto(resolve("tests"));
                 },
              },
           ]
         : []),
      ...(user && hasSessionUI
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
      ...(!hasSessionUI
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
      ...(loading || answerState.submitted || !problem || !settingsForm.focusMode || transientOverlay?.kind === "problem"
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
   const reducedMotion = new MediaQuery("(prefers-reduced-motion: reduce)", false);
   const panelIntro = $derived(reducedMotion.current ? { duration: 0 } : { y: 4, delay: 40, duration: 160 });
   const panelOutro = $derived({ duration: reducedMotion.current ? 0 : 100 });
   const mobileQuery = new MediaQuery("(max-width: 767px)", false);

   function setCoachMode(enabled: boolean): Promise<void> {
      if (!problem || !coachModeAvailable) return Promise.resolve();
      if (enabled && paused) return Promise.resolve();
      if (enabled && !coachMode && statementContent?.parentElement) {
         const stack = statementContent.parentElement;
         const top = statementContent.getBoundingClientRect().top -
            stack.getBoundingClientRect().top + stack.scrollTop;
         const marginTop = statementContent.previousElementSibling
            ? parseFloat(getComputedStyle(statementContent).marginTop)
            : top;
         answerStatementPosition = { marginTop, precedingHeight: top - marginTop };
      }
      coachModeProblemId = enabled ? problem.id : null;
      if (!enabled) return Promise.resolve();
      coach.closeQuickAsk(false);
      if (utilityPanel.activeView === "coach") utilityPanel.close(false);
      coachAnchor = openTrainerAnchor(coachAnchor, problem.id, answerState.submitted);
      const opening = coach.openWorkThread(
         anchorFor(problem, currentSessionNumericId),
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

   $effect(() => {
      if (coachMode && coach.messages.some((m) => m.role === "assistant")) {
         if (transientOverlay && !transientOverlay.state.submitted && !transientOverlay.state.assisted) {
            transientOverlay.state.assisted = true;
         } else if (currentEntry && currentEntry.status === "open" && !currentEntry.assisted) {
            currentEntry.assisted = true;
            void sessionStore?.updateEntry(currentEntry.id, { assisted: true });
         }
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
   let statementContent = $state<HTMLDivElement>();
   let statementContentHeight = $state(0);
   let answerStatementPosition = $state({ marginTop: 0, precedingHeight: 0 });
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
   let compactStatementShelfHeight = $derived(
      Math.max(0, problemRegionHeight - Math.max(coachCompactHeight, emptyCoachFootprint)),
   );
   let compactStatementMarginTop = $derived(
      Math.max(0, Math.min(
         answerStatementPosition.marginTop,
         compactStatementShelfHeight - answerStatementPosition.precedingHeight - statementContentHeight,
      )),
   );
   let statementShelfHeight = $derived(
      coachExpanded
         ? coachStatementCollapsed
            ? `${MIN_STATEMENT_SHELF_PX}px`
            : `min(${statementContentHeight > 0 ? `${statementContentHeight + shelfOverhead}px` : maxShelfRem}, ${maxShelfVh}, ${maxShelfRem}, ${Math.max(MIN_STATEMENT_SHELF_PX, problemRegionHeight - coachChromeHeight - MIN_COACH_TRANSCRIPT_PX)}px)`
         : coachMode && problemRegionHeight > 0
           ? `${compactStatementShelfHeight}px`
           : "100%",
   );

   function measureCompactCoach(height: number | undefined) {
      if (!coachExpanded && height != null) coachCompactHeight = height;
   }

   function measureAnswerBox(height: number | undefined) {
      if (height != null && height > 0) answerBoxHeight = height;
   }

   // ── Hints (persisted per entry) ───────────────────────────────────────────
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
      if (transientOverlay && !transientOverlay.state.submitted) {
         transientOverlay.state.hintsUsed = hintLevel;
         transientOverlay.state.assisted = true;
      } else if (currentEntry && currentEntry.status === "open") {
         currentEntry.hintsUsed = hintLevel;
         currentEntry.assisted = true;
         void sessionStore?.updateEntry(currentEntry.id, {
            hintsUsed: hintLevel,
            assisted: true,
         });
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
      if (draftSaveTimer) {
         clearTimeout(draftSaveTimer);
         draftSaveTimer = null;
      }
      flushCurrentEntrySync(true);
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
      sessionsModalOpen ||
         problemsModalOpen ||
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
            flushCurrentEntrySync(true);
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
            checkpointDismissedForId !== problem.id &&
            transientOverlay?.kind !== "problem",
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

   function flushAllPending() {
      flushCurrentEntrySync(true);
      if (!settingsAutosave) return;
      settingsAutosave.set(currentSettings());
      void settingsAutosave.flush();
   }

   $effect(() => {
      const view = utilityPanel.activeView;
      if (settingsAutosave && view !== "practice-settings") untrack(flushAllPending);
   });
   beforeNavigate(flushAllPending);
   onMount(() => {
      const onPageHide = () => {
         if (!tabHidden) tabHiddenAt = Date.now();
         tabHidden = true;
         if (wasTimerRunning && !answerState.submitted) {
            answerState.elapsedMs = Math.max(0, Date.now() - startedAt);
         }
         flushAllPending();
      };
      const onVisibilityChange = () => {
         const hidden = document.visibilityState === "hidden";
         if (hidden) {
            if (!tabHidden) tabHiddenAt = Date.now();
            tabHidden = true;
            if (wasTimerRunning && !answerState.submitted) {
               answerState.elapsedMs = Math.max(0, Date.now() - startedAt);
            }
            flushAllPending();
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
      flushAllPending();
      settingsAutosave?.dispose();
   });

   function setFocusMode(value: boolean) {
      settingsForm.focusMode = value;
      if (activeSession && sessionStore) {
         updateSessionFilters(activeSession, currentSettings());
         void sessionStore.updateSession(activeSession.id, {
            settings: activeSession.settings,
         });
      }
      flushAllPending();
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

   /** Flush live answer draft, elapsed time, and hints back into the active entry or overlay. */
   function flushCurrentEntrySync(persistNow = false) {
      maybeAutoAssignMastery();
      const elapsed = liveElapsed();
      if (transientOverlay) {
         if (!transientOverlay.state.submitted) {
            transientOverlay.state.draftAnswer = answerState.answer;
            transientOverlay.state.selectedChoice = answerState.selectedChoice;
            transientOverlay.state.eliminatedChoices = [...answerState.eliminatedChoices];
            transientOverlay.state.elapsedMs = elapsed;
            transientOverlay.state.hintsUsed = Math.max(
               transientOverlay.state.hintsUsed,
               hintLevel,
            );
         }
         return;
      }
      const entry = currentEntry;
      if (!entry) return;
      if (entry.status === "open") {
         applyDraftPatch(entry, {
            draftAnswer: answerState.answer,
            selectedChoice: answerState.selectedChoice,
            eliminatedChoices: answerState.eliminatedChoices,
            elapsedMs: elapsed,
            hintsUsed: Math.max(entry.hintsUsed, hintLevel),
         });
         if (persistNow && sessionStore) {
            if (draftSaveTimer) {
               clearTimeout(draftSaveTimer);
               draftSaveTimer = null;
            }
            void sessionStore.updateEntry(entry.id, {
               draftAnswer: entry.draftAnswer,
               selectedChoice: entry.selectedChoice,
               eliminatedChoices: entry.eliminatedChoices,
               elapsedMs: entry.elapsedMs,
               hintsUsed: entry.hintsUsed,
               assisted: entry.assisted,
            });
         }
      }
   }

   // Debounced draft persistence whenever the student types or selects a choice.
   $effect(() => {
      const entry = currentEntry;
      const overlay = transientOverlay;
      if (!problem) return;
      const draftAnswer = answerState.answer;
      const selectedChoice = answerState.selectedChoice;
      const eliminated = [...answerState.eliminatedChoices];

      if (overlay) {
         if (overlay.state.submitted) return;
         overlay.state.draftAnswer = draftAnswer;
         overlay.state.selectedChoice = selectedChoice;
         overlay.state.eliminatedChoices = eliminated;
         return;
      }

      if (!entry || entry.status !== "open") return;
      const changed =
         draftAnswer !== entry.draftAnswer ||
         selectedChoice !== entry.selectedChoice ||
         eliminated.length !== entry.eliminatedChoices.length ||
         eliminated.some((v, idx) => v !== entry.eliminatedChoices[idx]);
      if (!changed) return;

      applyDraftPatch(entry, {
         draftAnswer,
         selectedChoice,
         eliminatedChoices: eliminated,
      });

      if (draftSaveTimer) clearTimeout(draftSaveTimer);
      const entryId = entry.id;
      const store = sessionStore;
      draftSaveTimer = setTimeout(() => {
         draftSaveTimer = null;
         void store?.updateEntry(entryId, {
            draftAnswer,
            selectedChoice,
            eliminatedChoices: eliminated,
            elapsedMs: entry.elapsedMs,
         });
         if (trainerSource.kind === "guest") {
            void trainerSource.saveAnswerDraft?.({
               problemId: problem!.id,
               answer: draftAnswer,
               selectedChoice,
            });
         }
      }, 250);
      return () => {
         if (draftSaveTimer) {
            clearTimeout(draftSaveTimer);
            draftSaveTimer = null;
         }
      };
   });

   function mountStageFromState(
      p: ProblemRow,
      progress: ProblemProgress | null,
      state: {
         source: PracticeHistoryEntry["source"];
         status: "open" | "solved" | "incorrect" | "revealed";
         draftAnswer: string;
         selectedChoice: number | null;
         eliminatedChoices: readonly number[];
         wrongAnswers: readonly string[];
         hintsUsed: number;
         elapsedMs: number;
      },
   ) {
      problemCache.set(p.id, { problem: p, progress });
      problem = p;
      currentProgress = progress;
      currentSource = state.source;
      error = null;
      sourcePeekedForId = null;
      coachModeProblemId = null;
      masteryTouched = false;
      debriefExpandedForId = null;
      hintLevel = state.hintsUsed;
      hintFlashToken = 0;

      const isFinal = state.status !== "open";
      answerState = createPracticeAnswerState({
         answer: state.draftAnswer,
         selectedChoice: state.selectedChoice,
         eliminatedChoices: [...state.eliminatedChoices],
         submitted: isFinal,
         correct:
            state.status === "solved"
               ? true
               : state.status === "incorrect"
                 ? false
                 : null,
         gaveUp: state.status === "revealed",
         elapsedMs: state.elapsedMs,
         triesUsed: state.wrongAnswers.length,
         hintsUsed: state.hintsUsed,
         triedAnswers: [...state.wrongAnswers],
      });
      solutionOpen = state.status === "revealed" || state.status === "incorrect";

      const now = Date.now();
      timerNow = now;
      startedAt = now - state.elapsedMs;
      loading = false;
      paused = false;

      if (!history.some((h) => h.problem.id === p.id)) {
         history = [
            ...history,
            {
               problem: p,
               source: state.source,
               progress,
               ...answerState,
            },
         ];
      }
   }

   function mountSessionEntry(
      entry: SessionEntry,
      p: ProblemRow,
      progress: ProblemProgress | null,
   ) {
      mountStageFromState(p, progress, {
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

   async function fetchProblemCached(problemId: number) {
      const cached = problemCache.get(problemId);
      if (cached) return cached;
      const loaded = await trainerSource.getProblem(problemId);
      if (!loaded) return null;
      const entry = { problem: loaded.problem, progress: loaded.progress };
      problemCache.set(loaded.problem.id, entry);
      return entry;
   }

   function activeSessionSettings(): PracticeSettings {
      if (hasSessionUI && activeSession) {
         return {
            ...activeSession.settings,
            focusMode: settingsForm.focusMode,
         };
      }
      return currentSettings();
   }

   function syncSettingsFormToActiveSession() {
      if (activeSession) {
         applySettings({
            ...activeSession.settings,
            triesPerProblem: solverPrefs.triesPerProblem,
         });
      }
   }

   function syncDrawStateToSession(target: PracticeSessionModel) {
      session.shownIds.clear();
      for (const e of target.entries) {
         session.shownIds.add(e.canonicalId);
         session.shownIds.add(e.problemId);
      }
      session.drawIndex = target.entries.length;
      const aimeSlotPreset: BuiltInPresetId | null = sessionUsesDefaultAimeMix(
         target,
         seriesOptions,
      )
         ? "aime_10_plus"
         : null;
      practiceQueue.configure(target.settings, aimeSlotPreset);
   }

   function configureQueueForActiveSession() {
      if (activeSession) {
         const aimeSlotPreset: BuiltInPresetId | null = sessionUsesDefaultAimeMix(
            activeSession,
            seriesOptions,
         )
            ? "aime_10_plus"
            : null;
         practiceQueue.configure(activeSession.settings, aimeSlotPreset);
      } else {
         const s = currentSettings();
         practiceQueue.configure(s, identifyPreset(s, seriesOptions));
      }
   }

   async function mountSessionCurrentEntry(target: PracticeSessionModel) {
      const entry = getCurrentEntry(target);
      if (!entry) {
         await drawAndAppendNext();
         return;
      }

      const token = ++loadToken;
      const cached = problemCache.get(entry.problemId);
      if (!cached && !problem) {
         loading = true;
         error = null;
      }
      try {
         const loaded = cached ?? (await fetchProblemCached(entry.problemId));
         if (token !== loadToken) return;
         if (!loaded) {
            error = "This problem could not be loaded.";
            loading = false;
            return;
         }
         syncSettingsFormToActiveSession();
         mountSessionEntry(entry, loaded.problem, loaded.progress);
         syncDrawStateToSession(target);
         void practiceQueue.warm();
      } catch (e) {
         if (token !== loadToken) return;
         error = (e as Error | null)?.message ?? "Could not load problem.";
         loading = false;
      }
   }

   /** Draw a fresh problem from the active session (or one-draw steer override) without destroying current work on failure. */
   async function drawAndAppendNext(overrideSettings?: PracticeSettings) {
      const targetSession = activeSession;
      if (!targetSession || !sessionStore) return;
      const token = ++loadToken;
      const nowMs = Date.now();
      const hasExistingProblem = targetSession.entries.length > 0 && problem != null;

      flushCurrentEntrySync(true);

      if (hasExistingProblem) {
         drawingNext = true;
      } else {
         loading = true;
         error = null;
         problem = null;
         answerState = createPracticeAnswerState();
         solutionOpen = false;
         startedAt = nowMs;
         timerNow = nowMs;
         paused = false;
      }

      try {
         await resetOfflineRatingCenterAfterSync();
         const drawSettings = overrideSettings ?? targetSession.settings;
         const queuePreset: BuiltInPresetId | null =
            !overrideSettings && sessionUsesDefaultAimeMix(targetSession, seriesOptions)
               ? "aime_10_plus"
               : null;
         practiceQueue.configure(drawSettings, queuePreset);
         const result = await practiceQueue.take();
         if (token !== loadToken) return;

         if (result.problem) {
            const p = result.problem;
            const cid = canonicalProblemId(p);
            session.shownIds.add(cid);
            session.shownIds.add(p.id);
            session.drawIndex += 1;

            const persisted = await sessionStore.appendEntry(targetSession.id, {
               position: nextAppendPosition(targetSession),
               problemId: p.id,
               canonicalId: cid,
               sourceLabel: formatProblemSourceLabel(p),
               clientKey: generateClientKey("entry"),
            });
            if (token !== loadToken) return;

            appendSessionEntry(targetSession, persisted);
            transientOverlay = null;
            mountSessionEntry(persisted, p, result.progress);

            if (overrideSettings) {
               configureQueueForActiveSession();
            }
            void practiceQueue.warm();
         } else {
            // Keep current problem and position intact on empty draw.
            configureQueueForActiveSession();
            void practiceQueue.warm();
            if (hasExistingProblem) {
               toasts.info(
                  overrideSettings
                     ? "No matching problem found for that step."
                     : "No new problems match this session's filters right now.",
               );
            } else {
               problem = null;
               currentSource = result.source;
               currentProgress = null;
            }
         }
      } catch (e) {
         if (token !== loadToken) return;
         configureQueueForActiveSession();
         if (hasExistingProblem) {
            toasts.error((e as Error | null)?.message || "Could not load the next problem.");
         } else {
            error = (e as Error | null)?.message ?? "";
         }
      } finally {
         if (token === loadToken) {
            loading = false;
            drawingNext = false;
         }
      }
   }

   async function ensureSessionEntriesLoaded(target: PracticeSessionModel) {
      if (target.entriesLoaded || !sessionStore) return;
      const entries = await sessionStore.loadSessionEntries(target.id);
      target.entries = entries;
      target.entriesLoaded = true;
      recomputeSessionCounts(target);
      const before = target.currentPosition;
      const clamped = clampSessionPosition(target);
      if (clamped !== before) {
         void sessionStore.updateSession(target.id, { currentPosition: clamped });
      }
   }

   async function activateSessionModel(
      target: PracticeSessionModel,
      options?: { forceReloadQueue?: boolean },
   ) {
      if (!sessionStore) return;
      const prevId = storeState.activeSessionId;
      if (prevId !== target.id || transientOverlay) {
         flushCurrentEntrySync(true);
      }

      transientOverlay = null;
      await ensureSessionEntriesLoaded(target);

      storeState.activeSessionId = target.id;
      cacheActiveSessionName(user?.id ?? null, target.name);
      void sessionStore.setActiveSession(target.id);

      if (options?.forceReloadQueue) {
         practiceQueue.clear();
      }
      syncSettingsFormToActiveSession();
      syncDrawStateToSession(target);

      await mountSessionCurrentEntry(target);
   }

   async function selectPresetSession(presetKey: BuiltInPresetId) {
      if (!sessionStore) return;
      const existing = findSessionForPreset(storeState.sessions, presetKey);
      if (existing) {
         if (
            !transientOverlay &&
            existing.id === storeState.activeSessionId &&
            problem != null
         ) {
            return;
         }
         await activateSessionModel(existing);
         if (existing.entries.length > 0 && currentEntry) {
            toasts.info(`Resumed ${existing.name}`);
         }
         return;
      }

      const presetSettings = buildPresetSettings(presetKey, seriesOptions, {
         preferences: { focusMode: settingsForm.focusMode },
      });
      if (!presetSettings) {
         toasts.error("This preset is unavailable for the current catalog.");
         return;
      }

      const created = await sessionStore.createSession({
         presetKey,
         name: getPresetInfo(presetKey).label,
         settings: presetSettings,
      });
      storeState.sessions = [
         created,
         ...storeState.sessions.filter((s) => s.id !== created.id),
      ];
      await activateSessionModel(created, { forceReloadQueue: true });
   }

   async function selectExistingSession(sessionId: string) {
      const target = storeState.sessions.find((s) => s.id === sessionId);
      if (!target) return;
      if (
         !transientOverlay &&
         target.id === storeState.activeSessionId &&
         problem != null
      ) {
         return;
      }
      await activateSessionModel(target);
   }

   async function handleSavePresetCustomization(input: {
      presetKey: BuiltInPresetId;
      settings: PracticeSettings;
   }) {
      if (!sessionStore) return;
      flushCurrentEntrySync(true);
      let target = findSessionForPreset(storeState.sessions, input.presetKey);
      if (!target) {
         target = await sessionStore.createSession({
            presetKey: input.presetKey,
            name: getPresetInfo(input.presetKey).label,
            settings: input.settings,
         });
         storeState.sessions = [target, ...storeState.sessions];
      } else {
         updateSessionFilters(target, input.settings);
         await sessionStore.updateSession(target.id, { settings: target.settings });
      }
      toasts.success(`Updated ${target.name}`);
      await activateSessionModel(target, { forceReloadQueue: true });
   }

   async function handleSaveCustomSession(input: {
      mode: "temporary" | "persist";
      editSessionId: string | null;
      name: string;
      settings: PracticeSettings;
   }) {
      if (!sessionStore) return;
      flushCurrentEntrySync(true);

      const dup = findDuplicateSession(
         storeState.sessions,
         input.settings,
         input.editSessionId,
      );
      if (
         dup &&
         !(dup.isEphemeral && input.editSessionId == null && input.mode === "persist")
      ) {
         toasts.info(`Opened ${dup.name}`);
         await activateSessionModel(dup);
         return;
      }

      if (input.editSessionId) {
         const existing = storeState.sessions.find((s) => s.id === input.editSessionId);
         if (existing) {
            const isEphemeral =
               input.mode === "persist" ? false : existing.isEphemeral;
            const nextName =
               input.mode === "persist"
                  ? input.name || (existing.isEphemeral ? "Custom session" : existing.name)
                  : input.name || existing.name || "Custom";
            updateSessionFilters(existing, input.settings, {
               name: nextName,
               isEphemeral,
            });
            await sessionStore.updateSession(existing.id, {
               name: existing.name,
               settings: existing.settings,
               isEphemeral: existing.isEphemeral,
            });
            toasts.success(`Updated "${existing.name}"`);
            await activateSessionModel(existing, { forceReloadQueue: true });
            return;
         }
      }

      if (input.mode === "temporary") {
         // Reuse existing ephemeral session if present, updating filters cleanly or starting fresh if filters differ.
         const existingEph = storeState.sessions.find(
            (s) => s.status === "active" && s.isEphemeral && !s.presetKey,
         );
         if (existingEph) {
            updateSessionFilters(existingEph, input.settings, {
               name: input.name || "Custom",
            });
            await sessionStore.updateSession(existingEph.id, {
               name: existingEph.name,
               settings: existingEph.settings,
            });
            await activateSessionModel(existingEph, { forceReloadQueue: true });
            return;
         }
      }

      const created = await sessionStore.createSession({
         presetKey: null,
         isEphemeral: input.mode === "temporary",
         name: input.name || (input.mode === "temporary" ? "Custom" : "Custom session"),
         settings: input.settings,
      });
      storeState.sessions = [created, ...storeState.sessions];
      if (input.mode === "persist") {
         toasts.success(`Saved "${created.name}"`);
      }
      await activateSessionModel(created, { forceReloadQueue: true });
   }

   async function handleArchiveCustomSession(sessionId: string) {
      if (!sessionStore) return;
      const wasActive = storeState.activeSessionId === sessionId;
      await sessionStore.archiveSession(sessionId);
      storeState.sessions = storeState.sessions.filter((s) => s.id !== sessionId);
      toasts.info("Session archived");
      if (wasActive) {
         const next =
            findSessionForPreset(storeState.sessions, "aime_10_plus") ??
            storeState.sessions[0] ??
            null;
         if (next) {
            await activateSessionModel(next);
         } else {
            await selectPresetSession("aime_10_plus");
         }
      }
   }

   async function handleDeleteCustomSession(sessionId: string) {
      if (!sessionStore) return;
      const wasActive = storeState.activeSessionId === sessionId;
      await sessionStore.deleteSession(sessionId);
      storeState.sessions = storeState.sessions.filter((s) => s.id !== sessionId);
      toasts.info("Session deleted");
      if (wasActive) {
         const next =
            findSessionForPreset(storeState.sessions, "aime_10_plus") ??
            storeState.sessions[0] ??
            null;
         if (next) {
            await activateSessionModel(next);
         } else {
            await selectPresetSession("aime_10_plus");
         }
      }
   }

   async function handleCountMatches(nextSettings: PracticeSettings): Promise<number> {
      if (!trainerSource.countMatches) return 0;
      return trainerSource.countMatches(nextSettings, createSession(), ratingCenter);
   }

   // ── Moving Through a Session ──────────────────────────────────────────────
   function goBack() {
      if (!canBack || loading || drawingNext || !activeSession) return;
      flushCurrentEntrySync(true);
      const prev = stepBackPosition(activeSession);
      if (!prev) return;
      void sessionStore?.updateSession(activeSession.id, {
         currentPosition: activeSession.currentPosition,
      });
      void mountSessionCurrentEntry(activeSession);
   }

   function goForward() {
      if (!canForward || loading || drawingNext || !activeSession) return;
      flushCurrentEntrySync(true);
      const next = stepForwardPosition(activeSession);
      if (!next) return;
      void sessionStore?.updateSession(activeSession.id, {
         currentPosition: activeSession.currentPosition,
      });
      void mountSessionCurrentEntry(activeSession);
   }

   function jumpToEntryPosition(position: number) {
      if (loading || drawingNext || !activeSession) return;
      flushCurrentEntrySync(true);
      transientOverlay = null;
      const target = jumpToPosition(activeSession, position);
      if (!target) return;
      void sessionStore?.updateSession(activeSession.id, {
         currentPosition: activeSession.currentPosition,
      });
      void mountSessionCurrentEntry(activeSession);
   }

   function jumpToLatest() {
      if (loading || drawingNext || !activeSession) return;
      flushCurrentEntrySync(true);
      transientOverlay = null;
      const target = jumpToLatestPosition(activeSession);
      if (!target) return;
      void sessionStore?.updateSession(activeSession.id, {
         currentPosition: activeSession.currentPosition,
      });
      void mountSessionCurrentEntry(activeSession);
   }

   function handleDismissEntry(entryId: string) {
      if (!activeSession || !sessionStore) return;
      if (dismissOpenEntry(activeSession, entryId)) {
         void sessionStore.updateEntry(entryId, { dismissed: true });
      }
   }

   function handleClearUnfinished() {
      if (!activeSession || !sessionStore) return;
      const clearedIds = clearUnfinishedInSession(activeSession);
      if (clearedIds.length > 0) {
         void sessionStore.bulkDismissEntries(activeSession.id, clearedIds);
         toasts.info(
            `Cleared ${clearedIds.length} unfinished ${clearedIds.length === 1 ? "item" : "items"}`,
         );
      }
   }

   /** Skip while unfinished: keeps draft/work, sets dismissed = false, creates NO submission, and moves to pos + 1 or draws N + 1. */
   async function handleSkip() {
      if (loading || drawingNext) return;
      flushCurrentEntrySync(true);

      if (transientOverlay?.kind === "retry") {
         const { queueIds, queueIndex } = transientOverlay;
         if (queueIndex + 1 < queueIds.length) {
            await startBlindRetry(queueIds[queueIndex + 1]!, {
               queueIds,
               queueIndex: queueIndex + 1,
               silentToast: true,
            });
         } else {
            await exitTransientOverlay();
         }
         return;
      }

      if (transientOverlay?.kind === "problem") {
         await exitTransientOverlay();
         return;
      }

      if (!activeSession || !currentEntry) return;
      const { entry, nextEntry } = skipOpenEntry(activeSession, currentEntry.id);
      if (!entry) return;

      await sessionStore?.updateEntry(entry.id, {
         dismissed: false,
         draftAnswer: entry.draftAnswer,
         selectedChoice: entry.selectedChoice,
         eliminatedChoices: entry.eliminatedChoices,
         elapsedMs: entry.elapsedMs,
         hintsUsed: entry.hintsUsed,
         assisted: entry.assisted,
      });

      if (nextEntry) {
         await sessionStore?.updateSession(activeSession.id, {
            currentPosition: nextEntry.position,
         });
         await mountSessionCurrentEntry(activeSession);
      } else {
         await drawAndAppendNext();
      }
   }

   /** Next after finishing: goes to pos + 1 if viewing an earlier entry, else draws & appends N + 1. */
   async function handleNextAfterSubmit() {
      if (loading || drawingNext) return;
      if (transientOverlay?.kind === "retry") {
         const { queueIds, queueIndex } = transientOverlay;
         if (queueIndex + 1 < queueIds.length) {
            await startBlindRetry(queueIds[queueIndex + 1]!, {
               queueIds,
               queueIndex: queueIndex + 1,
               silentToast: true,
            });
            return;
         }
         await exitTransientOverlay();
         return;
      }
      if (transientOverlay?.kind === "problem") {
         await exitTransientOverlay();
         return;
      }

      if (!activeSession) return;
      if (!atLatest) {
         goForward();
         return;
      }
      await drawAndAppendNext();
   }

   // ── Transient Overlays (Library, Bookmarks, Review, History retry) ────────
   async function openTransientProblem(problemId: number) {
      const token = ++loadToken;
      flushCurrentEntrySync(true);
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
         transientOverlay = {
            kind: "problem",
            problemId: loaded.problem.id,
            canonicalId: cid,
            scratchKey: generateClientKey("problem"),
            backLabel: activeSession ? `Back to ${activeSession.name}` : "Back to Practice",
            state: makeOverlayAttemptState(),
         };
         mountStageFromState(loaded.problem, loaded.progress, {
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
         if (token !== loadToken) return;
         error = (e as Error | null)?.message ?? "Could not load problem.";
         loading = false;
      }
   }

   async function startBlindRetry(
      problemId: number,
      options?: {
         queueIds?: number[];
         queueIndex?: number;
         silentToast?: boolean;
      },
   ) {
      const token = ++loadToken;
      flushCurrentEntrySync(true);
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
         const queueIds = options?.queueIds ?? [problemId];
         const queueIndex = options?.queueIndex ?? 0;
         transientOverlay = {
            kind: "retry",
            problemId: loaded.problem.id,
            canonicalId: cid,
            queueIds,
            queueIndex,
            scratchKey: generateClientKey("retry"),
            backLabel: activeSession ? `Back to ${activeSession.name}` : "Back to Practice",
            state: makeOverlayAttemptState(),
         };
         mountStageFromState(loaded.problem, loaded.progress, {
            source: "review",
            status: "open",
            draftAnswer: "",
            selectedChoice: null,
            eliminatedChoices: [],
            wrongAnswers: [],
            hintsUsed: 0,
            elapsedMs: 0,
         });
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
      await startBlindRetry(uniqueIds[0]!, { queueIds: uniqueIds, queueIndex: 0 });
   }

   async function exitTransientOverlay() {
      flushCurrentEntrySync(true);
      transientOverlay = null;
      transientOverlayHasInk = false;
      if (activeSession) {
         await mountSessionCurrentEntry(activeSession);
      }
   }

   function handleViewFromReviewModal(problemId: number) {
      if (activeSession) {
         const openEntry = activeSession.entries.find(
            (e) =>
               e.status === "open" &&
               (e.problemId === problemId || e.canonicalId === problemId),
         );
         if (openEntry) {
            jumpToEntryPosition(openEntry.position);
            return;
         }
      }
      void openTransientProblem(problemId);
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

   // ── Check Answer ──────────────────────────────────────────────────────────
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

      // Multi-try: a graded wrong answer with tries still remaining stays open.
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
         if (transientOverlay && !transientOverlay.state.submitted) {
            if (key != null) transientOverlay.state.wrongAnswers = [...answerState.triedAnswers];
            if (label && !transientOverlay.state.wrongLabels.includes(label)) {
               transientOverlay.state.wrongLabels = [...transientOverlay.state.wrongLabels, label];
            }
            transientOverlay.state.elapsedMs = elapsed;
         } else if (currentEntry && currentEntry.status === "open") {
            if (key != null) currentEntry.wrongAnswers = [...answerState.triedAnswers];
            if (label && !currentEntry.wrongLabels.includes(label)) {
               currentEntry.wrongLabels = [...currentEntry.wrongLabels, label];
            }
            currentEntry.elapsedMs = elapsed;
            void sessionStore?.updateEntry(currentEntry.id, {
               wrongAnswers: currentEntry.wrongAnswers,
               wrongLabels: currentEntry.wrongLabels,
               elapsedMs: elapsed,
            });
         }
         answerFeedback?.trigger(true);
         if (hintsAvailable && hintLevel < HINT_LADDER_LENGTH) hintFlashToken += 1;
         return;
      }

      const submittedCanonicalId = problem.canonical_id ?? problem.id;
      const submittedTargetMs = activeTargetPace ? activeTargetPace.seconds * 1000 : null;
      const submittedHintsUsed = hintLevel;
      const isRetryOverlay = transientOverlay?.kind === "retry";
      const wasAssisted = Boolean(
         (transientOverlay ? transientOverlay.state.assisted : currentEntry?.assisted) ||
            submittedHintsUsed > 0,
      );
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
            sessionId: currentSessionNumericId,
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

      const submittedSession = activeSession;
      const submittedEntry = currentEntry;
      const finalStatus = isCorrect === false ? ("incorrect" as const) : ("solved" as const);
      if (transientOverlay) {
         transientOverlay.state.submitted = true;
         transientOverlay.state.correct = isCorrect;
         transientOverlay.state.elapsedMs = elapsed;
         transientOverlay.state.hintsUsed = submittedHintsUsed;
      } else if (submittedSession && submittedEntry) {
         finalizeSessionEntry(submittedSession, submittedEntry.id, {
            status: finalStatus,
            elapsedMs: elapsed,
            hintsUsed: submittedHintsUsed,
         });
         void sessionStore?.updateEntry(submittedEntry.id, {
            status: submittedEntry.status,
            dismissed: false,
            draftAnswer: submittedEntry.draftAnswer,
            selectedChoice: submittedEntry.selectedChoice,
            eliminatedChoices: submittedEntry.eliminatedChoices,
            wrongAnswers: submittedEntry.wrongAnswers,
            wrongLabels: submittedEntry.wrongLabels,
            hintsUsed: submittedEntry.hintsUsed,
            assisted: submittedEntry.assisted,
            elapsedMs: submittedEntry.elapsedMs,
            completedAt: submittedEntry.completedAt,
         });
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
               if (submittedEntry && result.submissionId != null) {
                  submittedEntry.submissionId = result.submissionId;
                  void sessionStore?.updateEntry(submittedEntry.id, {
                     submissionId: result.submissionId,
                  });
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
               (isRetryOverlay ||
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

   function recordRevealSubmission() {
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
            sessionId: currentSessionNumericId,
            hintsUsed: hintLevel,
            targetMs: activeTargetPace ? activeTargetPace.seconds * 1000 : null,
         });
         submissionWrites.set(problem.id, recorded);
         void recorded.catch((e) => console.error("Failed to record reveal:", e));
         if (capabilities.coach) {
            coach.recordWorkConclusion(
               recorded.then((result) => result.submissionId),
               problem.canonical_id ?? problem.id,
            );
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
      recordRevealSubmission();
      answerState.elapsedMs = liveElapsed();
      answerState.submitted = true;
      answerState.gaveUp = true;
      coachModeProblemId = null;
      solutionOpen = true;
      if (transientOverlay) {
         transientOverlay.state.submitted = true;
         transientOverlay.state.gaveUp = true;
         transientOverlay.state.elapsedMs = answerState.elapsedMs;
      } else if (activeSession && currentEntry) {
         finalizeSessionEntry(activeSession, currentEntry.id, {
            status: "revealed",
            elapsedMs: answerState.elapsedMs,
            hintsUsed: hintLevel,
         });
         void sessionStore?.updateEntry(currentEntry.id, {
            status: "revealed",
            dismissed: false,
            elapsedMs: currentEntry.elapsedMs,
            hintsUsed: currentEntry.hintsUsed,
            assisted: currentEntry.assisted,
            completedAt: currentEntry.completedAt,
         });
      }
      if (user && trainerSource.kind === "online") {
         void scheduleRetry(cid, "skipped", 1);
      }
   }

   async function handleGiveUp() {
      if (loading || paused || !problem || answerState.submitted) return;
      const confirmed = await modal.confirm({
         title: "See the solution?",
         message:
            "This ends your attempt as unsolved and schedules a fresh try tomorrow. Your work stays saved in Problems.",
         confirmLabel: "See solution",
         cancelLabel: "Keep trying",
      });
      if (!confirmed || !problem || answerState.submitted) return;
      const cid = canonicalProblemId(problem);
      const elapsed = liveElapsed();
      recordRevealSubmission();
      answerState.elapsedMs = elapsed;
      answerState.hintsUsed = hintLevel;
      answerState.gaveUp = true;
      answerState.submitted = true;
      coachModeProblemId = null;
      solutionOpen = true;
      if (transientOverlay) {
         transientOverlay.state.submitted = true;
         transientOverlay.state.gaveUp = true;
         transientOverlay.state.elapsedMs = elapsed;
         transientOverlay.state.hintsUsed = hintLevel;
      } else if (activeSession && currentEntry) {
         finalizeSessionEntry(activeSession, currentEntry.id, {
            status: "revealed",
            elapsedMs: elapsed,
            hintsUsed: hintLevel,
         });
         void sessionStore?.updateEntry(currentEntry.id, {
            status: "revealed",
            dismissed: false,
            elapsedMs: currentEntry.elapsedMs,
            hintsUsed: currentEntry.hintsUsed,
            assisted: currentEntry.assisted,
            completedAt: currentEntry.completedAt,
         });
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
         flushCurrentEntrySync(true);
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

   async function openHandoffSession(handoff: NonNullable<ReturnType<typeof consumePracticeHandoff>>) {
      if (!sessionStore) return;
      if (handoff.kind === "review-queue") {
         await startReviewQueuePass(handoff.problemIds);
         return;
      }

      if (handoff.kind === "goal") {
         let goalSession = findSessionForGoal(storeState.sessions, handoff.goalId);
         if (!goalSession) {
            goalSession = await sessionStore.createSession({
               goalId: handoff.goalId,
               name: handoff.name,
               settings: handoff.settings,
            });
            storeState.sessions = [
               goalSession,
               ...storeState.sessions.filter((s) => s.id !== goalSession!.id),
            ];
         }
         await activateSessionModel(goalSession);
         return;
      }

      // Custom targeted practice (e.g., Progress topic drill)
      const matchingPreset = identifyPreset(handoff.settings, seriesOptions);
      if (matchingPreset) {
         await selectPresetSession(matchingPreset);
         return;
      }
      const dup = findDuplicateSession(storeState.sessions, handoff.settings);
      if (dup) {
         await activateSessionModel(dup);
         return;
      }
      const created = await sessionStore.createSession({
         name: handoff.name,
         settings: handoff.settings,
      });
      storeState.sessions = [created, ...storeState.sessions];
      await activateSessionModel(created, { forceReloadQueue: true });
   }

   // ── Mount & Hydration ─────────────────────────────────────────────────────
   onMount(async () => {
      solverPrefs = loadPracticePreferences();

      const seriesPromise = trainerSource.getSeriesOptions().catch((e) => {
         console.error("Failed to fetch series options:", e);
         return [] as SeriesOption[];
      });

      if (user && trainerSource.kind === "online") {
         void refreshDebriefs();
         void loadServerBookmarkIds();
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
      }

      if (hasSessionUI) {
         const activeStore = user
            ? createSupabasePracticeSessionStore({
                 supabase,
                 userId: user.id,
                 resolveProblem: async (problemId) => {
                    const loaded = await trainerSource.getProblem(problemId);
                    return loaded?.problem ?? null;
                 },
              })
            : createLocalPracticeSessionStore({ scopeKey: "guest" });
         sessionStore = activeStore;

         try {
            const loadedSeries = await seriesPromise;
            seriesOptions = loadedSeries;

            const ws = await activeStore.loadWorkspace(seriesOptions);
            storeState = ws;

            // Deep-link `/practice?session=<id>`
            if (requestedSessionId != null && activeStore.loadLegacySessionById) {
               const existing = storeState.sessions.find(
                  (s) => s.id === String(requestedSessionId),
               );
               if (existing) {
                  await activateSessionModel(existing);
               } else {
                  const loadedLegacy = await activeStore.loadLegacySessionById(
                     requestedSessionId,
                     seriesOptions,
                  );
                  if (loadedLegacy) {
                     storeState.sessions = [loadedLegacy, ...storeState.sessions];
                     await activateSessionModel(loadedLegacy);
                  }
               }
            }

            // One-shot URL entry points: preserve active session & open transient overlay
            if (requestedProblem != null) {
               stripOneShotQueryParams();
               const current = getActiveSession(storeState);
               if (current) syncDrawStateToSession(current);
               await openTransientProblem(requestedProblem);
               return;
            }

            if (requestedRetryProblemId != null) {
               stripOneShotQueryParams();
               const current = getActiveSession(storeState);
               if (current) syncDrawStateToSession(current);
               await startBlindRetry(requestedRetryProblemId);
               return;
            }

            if (startReviewQueue && user) {
               stripOneShotQueryParams();
               await refreshDebriefs();
               const due = dueReviewProblemIds(allDebriefs);
               if (due.length > 0) {
                  const current = getActiveSession(storeState);
                  if (current) syncDrawStateToSession(current);
                  await startReviewQueuePass(due);
                  return;
               }
               toasts.info("No reviews due right now.");
            }

            const handoff = consumePracticeHandoff();
            if (handoff) {
               await openHandoffSession(handoff);
               return;
            }

            const current = getActiveSession(storeState);
            if (current) {
               await activateSessionModel(current);
            } else {
               await selectPresetSession("aime_10_plus");
            }
         } catch (e) {
            error = (e as Error | null)?.message || "Could not load practice session.";
            loading = false;
         }
         return;
      }

      // Non-online routes (Downloaded offline / legacy GuestPracticeRoute)
      const localFallbackStore = createLocalPracticeSessionStore({
         storage: null,
         scopeKey: `route:${sessionParam}`,
      });
      sessionStore = localFallbackStore;

      try {
         const [loadedSeries, loaded] = await Promise.all([
            seriesPromise,
            trainerSource.loadSession(),
         ]);
         seriesOptions = loadedSeries;

         const s = loaded?.row ?? null;
         if (!s) {
            error = "Could not load practice session.";
            loading = false;
            return;
         }
         fallbackRouteSession = s;
         const rawSettings = s.settings as unknown as PracticeSettings;
         const effectiveSettings =
            isDefaultUnconfiguredSettings(rawSettings ?? ({} as PracticeSettings))
               ? initialPracticeSettings(rawSettings, seriesOptions)
               : rawSettings;

         settingsForm.focusMode = Boolean(effectiveSettings?.focusMode);
         applySettings({
            ...effectiveSettings,
            triesPerProblem: solverPrefs.triesPerProblem,
         });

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

         const localSessionModel = await localFallbackStore.createSession({
            name: s.name?.trim() || "Practice",
            settings: effectiveSettings,
         });
         storeState = { activeSessionId: localSessionModel.id, sessions: [localSessionModel] };

         const ids = loaded?.localSubmissions.length
            ? loaded.localSubmissions.map((sub) => sub.canonicalId)
            : await trainerSource.getSessionProblemIds();
         for (const id of ids) session.shownIds.add(id);
         session.drawIndex = ids.length;

         if (s.current_problem_id != null) {
            const pending = await fetchProblemCached(s.current_problem_id);
            if (pending) {
               const entry = await localFallbackStore.appendEntry(localSessionModel.id, {
                  position: 1,
                  problemId: pending.problem.id,
                  canonicalId: canonicalProblemId(pending.problem),
                  sourceLabel: formatProblemSourceLabel(pending.problem),
                  elapsedMs: s.current_elapsed_ms ?? 0,
               });
               appendSessionEntry(localSessionModel, entry);
               await mountSessionCurrentEntry(localSessionModel);
               return;
            }
         }
         await drawAndAppendNext();
      } catch (e) {
         error = (e as Error | null)?.message || "Could not load practice session.";
         loading = false;
      }
   });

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
      const entry = currentEntry;
      const store = sessionStore;
      const timer = setInterval(() => {
         const elapsed = liveElapsed();
         if (transientOverlay) {
            transientOverlay.state.elapsedMs = elapsed;
         } else if (entry && entry.status === "open") {
            entry.elapsedMs = elapsed;
            void store?.updateEntry(entry.id, { elapsedMs: elapsed });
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
      if (transientOverlay || !activeSession || !currentEntry || !problem) return false;
      const cid = canonicalProblemId(problem);
      return activeSession.entries.some(
         (e) => e.id !== currentEntry.id && e.canonicalId === cid && e.position > currentEntry.position,
      );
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
      if (!current || transientOverlay || !atLatest) return [];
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
      if (loading || drawingNext || paused || !problem || !atLatest || transientOverlay) return;
      const steered = buildSteeredSettings({
         problem,
         direction,
         baseSettings: activeSessionSettings(),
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
      void drawAndAppendNext(steered);
   }

   let overlayHeader = $derived<PracticeOverlayHeader | null>(
      transientOverlay
         ? {
              title: transientOverlay.kind === "retry" ? "Review" : "Problem",
              badge:
                 transientOverlay.kind === "retry"
                    ? transientOverlay.queueIds.length > 1
                       ? `Review · ${transientOverlay.queueIndex + 1} / ${transientOverlay.queueIds.length}`
                       : "Review"
                    : null,
              backLabel: transientOverlay.backLabel,
              onBack: () => void exitTransientOverlay(),
           }
         : null,
   );

   let footerCaption = $derived(
      transientOverlay?.kind === "retry"
         ? transientOverlay.queueIds.length > 1
            ? `Review · ${transientOverlay.queueIndex + 1} / ${transientOverlay.queueIds.length}`
            : "Review"
         : transientOverlay?.kind === "problem"
           ? "Standalone problem"
           : headerSessionName,
   );

   let nextButtonLabel = $derived(
      transientOverlay?.kind === "retry"
         ? transientOverlay.queueIndex + 1 < transientOverlay.queueIds.length
            ? "Next"
            : "Return"
         : transientOverlay?.kind === "problem"
           ? "Return"
           : "Next",
   );

   let sourceHidden = $derived(
      solverPrefs.hideSourceUntilSolved &&
         !answerState.submitted &&
         sourcePeekedForId !== problem?.id,
   );

   let showSkip = $derived(
      !answerState.submitted && !coachMode && transientOverlay?.kind !== "problem",
   );
   let skipInHeader = $derived(showSkip && mobileQuery.current && !focusModeActive);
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
      onOpenSwitcher={hasSessionUI
         ? (el) => {
              acknowledgePracticeSettingsOpen();
              sessionsAnchorEl = el;
              sessionsModalOpen = true;
           }
         : undefined}
      onOpenProblems={hasSessionUI
         ? (el) => openProblemsModal("all", el)
         : undefined}
      onOpenReview={user && hasSessionUI
         ? (el) => void openReviewModal(el)
         : undefined}
      onOpenMore={hasSessionUI
         ? (el) => {
              acknowledgePracticeSettingsOpen();
              moreAnchorEl = el;
              moreSheetOpen = true;
           }
         : undefined}
      dueCount={topbarDueCount}
      overlayMode={overlayHeader}
      {backHref}
      isTest={false}
      {showWhiteboard}
      hasScratchInk={Boolean(transientOverlay ? transientOverlayHasInk : currentEntry?.hasInk)}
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
               <Button size="sm" onclick={() => void drawAndAppendNext()}>Retry</Button>
            </div>
         {:else if !problem}
            <div class="flex flex-1 flex-col items-center justify-center gap-4 px-4 text-center">
               <div class="flex size-10 items-center justify-center rounded-full bg-surface-container text-muted-foreground">
                  <Icon name="filter_alt_off" fontsize={20} />
               </div>
               <div class="flex max-w-md flex-col gap-1">
                  <h2 class="text-sm font-semibold">No matching problems</h2>
                  <p class="text-xs text-muted-foreground">
                     {#if hasSessionUI}
                        No problems match {headerSessionName}'s current filters. Adjust filters or choose another session.
                     {:else}
                        You’ve reached the end of {headerSessionName} for now. Reset shown problems to practice them again.
                     {/if}
                  </p>
               </div>
               <div class="flex flex-wrap items-center justify-center gap-2">
                  {#if hasSessionUI}
                     <Button variant="outline" size="sm" onclick={() => (sessionsModalOpen = true)}>
                        Sessions
                     </Button>
                     <Button size="sm" onclick={() => openProblemsModal("unfinished")}>
                        Unfinished
                     </Button>
                  {:else}
                     <Button
                        size="sm"
                        onclick={() => {
                           session.shownIds.clear();
                           session.drawIndex = 0;
                           practiceQueue.clear();
                           void drawAndAppendNext();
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
            {@const displayedProblemId = problem.id}
            <div class="mx-auto flex min-h-0 w-full flex-1 flex-col animate-fade-in">
               {#if transientOverlay?.kind === "retry" || !focusModeActive}
                  <div class="flex shrink-0 justify-center px-4 pt-2 sm:px-6" class:invisible={paused}>
                     <div class="flex w-full max-w-[48rem] flex-col gap-1">
                        {#if transientOverlay?.kind === "retry"}
                           <div class="flex items-center gap-1.5 text-xs font-semibold text-primary-foreground">
                              <Icon name="schedule" fontsize={14} class="shrink-0" />
                              <span>
                                 {answerState.submitted
                                    ? "Retry"
                                    : transientOverlay.state.assisted || hintLevel > 0
                                      ? "Retry with help"
                                      : "Independent retry"}
                                 {#if transientOverlay.queueIds.length > 1}
                                    · {transientOverlay.queueIndex + 1} / {transientOverlay.queueIds.length}
                                 {/if}
                              </span>
                           </div>
                        {/if}

                        {#if !focusModeActive}
                           <div class="flex min-h-10 md:min-h-0 items-center justify-between gap-2 text-[13px] md:text-xs text-muted-foreground">
                              <div class="flex min-w-0 items-center gap-1.5 sm:gap-2">
                                 {#if displayPosition}
                                    <span
                                       class="shrink-0 font-mono text-xs font-medium text-foreground/80 tabular-nums"
                                       aria-label={`Problem ${displayPosition.index} of ${displayPosition.total}`}
                                    >
                                       {displayPosition.index} of {displayPosition.total}
                                    </span>
                                    <span class="text-border" aria-hidden="true">·</span>
                                 {/if}

                                 {#if sourceHidden}
                                    <span class="hidden truncate text-muted-foreground/75 sm:inline">Source hidden</span>
                                    <button
                                       type="button"
                                       onclick={() => {
                                          sourcePeekedForId = displayedProblemId;
                                       }}
                                       class="rounded-md py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:shrink-0 sm:px-2"
                                    >
                                       Reveal <span class="sm:hidden">source</span>
                                    </button>
                                 {:else}
                                    <span class="truncate" title={problemSourceLabel}>{problemSourceLabel}</span>
                                    {#if solverPrefs.hideSourceUntilSolved && !answerState.submitted}
                                       <button
                                          type="button"
                                          onclick={() => {
                                             sourcePeekedForId = null;
                                          }}
                                          class="shrink-0 rounded-md px-1 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:px-2"
                                       >
                                          Hide
                                       </button>
                                    {/if}
                                 {/if}
                              </div>

                              <div class="flex shrink-0 items-center gap-1">
                                 {#if !atLatest && !transientOverlay}
                                    <button
                                       type="button"
                                       disabled={drawingNext}
                                       onclick={jumpToLatest}
                                       class="inline-flex h-10 sm:h-7 shrink-0 items-center gap-1 rounded-md px-1.5 sm:px-2 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
                                       title="Jump to latest problem in this session"
                                    >
                                       <span class="hidden sm:inline">Jump to latest</span>
                                       <span class="sm:hidden">Latest</span>
                                       {#if !skipInHeader}
                                          <Icon name="last_page" fontsize={15} />
                                       {/if}
                                    </button>
                                 {/if}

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

                                 {#if skipInHeader}
                                    <button
                                       type="button"
                                       disabled={paused || drawingNext}
                                       onclick={() => void handleSkip()}
                                       aria-label="Skip and keep work"
                                       title="Skip and keep in Unfinished"
                                       class="h-10 min-w-11 shrink-0 rounded-lg px-1.5 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
                                    >
                                       Skip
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
                     class={cn(
                        "flex w-full shrink-0 flex-col",
                        coachExpanded &&
                           "relative transition-[height] duration-300 ease-out motion-reduce:transition-none",
                     )}
                  >
                  <div
                     class={cn(
                        "flex min-h-0 w-full flex-1 flex-col items-center gap-5 overflow-y-auto px-4 transition-opacity duration-200 sm:px-6",
                        !coachMode && "pb-5",
                        coachExpanded && "overscroll-contain pb-6",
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
                        bind:this={statementContent}
                        bind:clientHeight={statementContentHeight}
                        style:margin-top={coachMode && !coachExpanded
                           ? `${compactStatementMarginTop}px`
                           : undefined}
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
                           in:fly={panelIntro}
                           out:fade={panelOutro}
                           class="solver-panel bottom-5 flex w-full max-w-[48rem] shrink-0 flex-col gap-2 [&[inert]]:w-[calc(100%-2rem)] sm:[&[inert]]:w-[calc(100%-3rem)]"
                        >
                           {#if !answerState.submitted && currentDebrief?.takeaway && transientOverlay?.kind !== "retry"}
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
                                          void handleSkip();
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

                              {#if activeWrongLabels.length > 0}
                                 <p class="w-full max-w-[48rem] text-xs text-muted-foreground">
                                    Tried {activeWrongLabels.join(", ")}. You can try again.
                                 </p>
                              {/if}

                              {#key transientOverlay ? transientOverlay.scratchKey : (currentEntry?.id ?? problem.id)}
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
                                 {#key transientOverlay ? transientOverlay.scratchKey : (currentEntry?.id ?? problem.id)}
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
                                 isRetry={transientOverlay?.kind === "retry"}
                                 assisted={Boolean(
                                    transientOverlay
                                       ? transientOverlay.state.assisted
                                       : currentEntry?.assisted,
                                 )}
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
                                 {#key `${transientOverlay ? transientOverlay.scratchKey : (currentEntry?.id ?? problem.id)}:sol`}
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
                        in:fly={panelIntro}
                        out:fade={panelOutro}
                        style:min-height={!coachExpanded && emptyCoachFootprint > 0
                           ? `${emptyCoachFootprint}px`
                           : undefined}
                        class={cn(
                           "solver-panel bottom-0 flex w-full flex-col",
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
                           if (hasSessionUI) {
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
                  canGoBack={canBack}
                  canGoForward={canForward}
                  showSkip={showSkip && !skipInHeader}
                  hideNavigation={Boolean(transientOverlay)}
                  {drawingNext}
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
                  onSkip={() => void handleSkip()}
                  hideRatingFeedback={true}
                  onLoadProblem={() => void handleNextAfterSubmit()}
                  onSubmitAnswer={() => void submitAnswer()}
                  onSubmitTest={() => {}}
                  onToggleCoach={toggleCoachMode}
               />
            </div>
         {/if}
      </main>

      {#if !hasSessionUI}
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
                     flushAllPending();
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

      <PracticeSessionsModal
         bind:open={sessionsModalOpen}
         anchorEl={sessionsAnchorEl}
         {storeState}
         {seriesOptions}
         {supabase}
         loadSeriesDimensions={trainerSource.getSeriesDimensions}
         loadSeriesNumberLine={trainerSource.getSeriesNumberLine}
         loadSeriesYearSpan={trainerSource.getSeriesYearSpan}
         countMatches={trainerSource.countMatches ? handleCountMatches : undefined}
         historyAvailable={trainerSource.kind === "online" && !!user}
         adaptiveAvailable={capabilities.adaptive}
         onSelectPreset={(presetKey) => void selectPresetSession(presetKey)}
         onSelectSession={(sessionId) => void selectExistingSession(sessionId)}
         onSavePreset={(input) => void handleSavePresetCustomization(input)}
         onSaveCustomSession={(input) => void handleSaveCustomSession(input)}
         onArchiveSession={(sessionId) => void handleArchiveCustomSession(sessionId)}
         onDeleteSession={(sessionId) => void handleDeleteCustomSession(sessionId)}
      />

      <SessionProblemsModal
         bind:open={problemsModalOpen}
         anchorEl={problemsAnchorEl}
         initialTab={problemsInitialTab}
         session={activeSession}
         {bookmarkedCanonicalIds}
         {extraBookmarks}
         {bookmarksLoading}
         onJumpToPosition={jumpToEntryPosition}
         onJumpToLatest={jumpToLatest}
         onOpenBookmark={(pid) => void openTransientProblem(pid)}
         onDismissEntry={handleDismissEntry}
         onClearUnfinished={handleClearUnfinished}
      />

      <ReviewQueueModal
         bind:open={reviewModalOpen}
         anchorEl={reviewAnchorEl}
         items={reviewQueueItems}
         loading={reviewQueueLoading}
         onRetryProblem={(pid) => void startBlindRetry(pid)}
         onViewProblem={handleViewFromReviewModal}
      />

      <PracticeMoreSheet
         bind:open={moreSheetOpen}
         anchorEl={moreAnchorEl}
         showTests={hasSessionUI}
         showReview={Boolean(user && hasSessionUI)}
         dueCount={reviewDueIds.length}
         showTimer={solverPrefs.showTimer}
         hideSourceUntilSolved={solverPrefs.hideSourceUntilSolved}
         triesPerProblem={solverPrefs.triesPerProblem}
         focusMode={settingsForm.focusMode}
         showSkipInFocus={Boolean(
            !loading &&
               !answerState.submitted &&
               problem &&
               settingsForm.focusMode &&
               transientOverlay?.kind !== "problem",
         )}
         canBookmark={Boolean(user && trainerSource.kind === "online" && problem)}
         bookmarked={isBookmarked}
         {bookmarkBusy}
         canReport={capabilities.problemReports}
         showDebugOption={settings.debugMode}
         debugActive={debugMode}
         onOpenTests={() => {
            flushAllPending();
            void goto(resolve("tests"));
         }}
         onOpenReview={() => void openReviewModal(moreAnchorEl)}
         onOpenProblems={() => openProblemsModal("all", problemsAnchorEl ?? moreAnchorEl)}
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
         onSkip={() => void handleSkip()}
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

<style>
   /* Svelte marks the outgoing panel inert while it fades. */
   .solver-panel:global([inert]) {
      position: absolute;
   }

   @media (prefers-reduced-motion: reduce) {
      .solver-panel:global([inert]) {
         display: none;
      }
   }
</style>
