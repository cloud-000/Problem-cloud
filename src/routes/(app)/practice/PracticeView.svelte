<script lang="ts">
   import type { PageData } from "./$types";
   import { beforeNavigate, goto } from "$app/navigation";
   import { createSettingsAutosave } from "./settings-autosave";
   import { resolve } from "$app/paths";
   import { Button } from "#lib/components/button/index.js";
   import { Icon } from "#lib/components/icon/index.js";
   import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
   import { MathStatement } from "#lib/components/math-statement/index.js";
   import { ProblemAnswer, ProblemSolution } from "#lib/components/problem/index.js";
   import { Modal } from "#lib/components/modal/index.js";
   import { ProblemGrid, type ProblemGridCell } from "#lib/components/problem-grid/index.js";
   import { Skeleton } from "#lib/components/skeleton/index.js";
   import { UtilityPanelRegister } from "#lib/components/utility-panel/index.js";
   import { WhiteboardPanel } from "#lib/components/whiteboard/index.js";
   import { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";
   import DebugInfo from "./DebugInfo.svelte";
   import {
      type ProblemRow,
      type PlayerRating,
      type ProblemRating,
   } from "#lib/library.js";
   import {
      createSession,
      FORMAT_BEHAVIOR,
      type PracticeAttempt,
      type PracticeResult,
      type PracticeSettings,
      type PracticeSource,
      type ProblemProgress,
   } from "#lib/trainer.js";
   import { type Mastery } from "#lib/progress.js";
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
      earnedMasteryFromAttempt,
      fetchProblemDebrief,
      graduateRequeuedProblem,
      type ProblemDebrief,
   } from "#lib/debrief.js";
   import { ProblemDebriefCard } from "#lib/components/debrief/index.js";
   import {
      isLastSegment,
      segmentCount,
      segmentElapsedMs,
      segmentRange,
   } from "#lib/segment-timing.js";
   import { type PracticeSessionRow } from "#lib/sessions.js";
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
      type HintRung,
   } from "#lib/ai/hints.js";
   import type { AIChatQuickAction } from "#lib/components/ai-chat/index.js";
   import { shell } from "#lib/state/shell.svelte.js";
   import { CoachContextRegister, CoachInline } from "#lib/components/coach/index.js";
   import LaTeX from "#lib/components/LaTeX.svelte";
   import HintRail from "./HintRail.svelte";
   import ProblemReportModal from "./ProblemReportModal.svelte";
   import { onDestroy, onMount, untrack } from "svelte";
   import { MediaQuery, SvelteMap } from "svelte/reactivity";
   import { fade } from "svelte/transition";
   import SettingsPanel from "./SettingsPanel.svelte";
   import PauseOverlay from "./PauseOverlay.svelte";
   import MetadataBar from "./MetadataBar.svelte";
   import PracticeTopbar from "./PracticeTopbar.svelte";
   import PracticeFooter from "./PracticeFooter.svelte";
   import TestResults from "./TestResults.svelte";
   import {
      commitPracticeHistoryEntry,
      createPracticeAnswerState,
      createPracticeHistoryEntry,
      hasTriedPracticeAnswer,
      practiceAnswerKey,
      practiceHistoryEntryFromSubmission,
      restorePracticeAnswerState,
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
      createPracticeSettingsForm,
      practiceSettingsFromForm,
      type PracticeSettingsForm,
   } from "./practice-settings";
   import {
      applyTestOutcome,
      clearTestDraft as clearStoredTestDraft,
      createTestDraft,
      loadTestDraft as loadStoredTestDraft,
      reconcileTestHistory,
      restoreTestDraft,
      summarizeTestResults,
      writeTestDraft as writeStoredTestDraft,
   } from "./test-state";

   // `sessionParam` is the `?session=` value: "root" (ungrouped work) or a
   // numeric session id. The parent route keys this component on it, so a
   // session switch fully remounts and resets all practice state.
   let {
      data,
      sessionParam,
      trainerSource,
      backHref = "practice",
   }: {
      data: PageData;
      sessionParam: string;
      trainerSource: TrainerDataSource;
      backHref?: "practice" | "offline";
   } = $props();
   let { supabase, user } = $derived(data);
   let capabilities = $derived(trainerSource.capabilities);

   let settingsForm = $state<PracticeSettingsForm>(
      createPracticeSettingsForm(),
   );
   let seriesOptions = $state<{ value: string; label: string }[]>([]);
   let showWhiteboard = $derived(utilityPanel.activeView === "whiteboard");
   const whiteboardPersistKey = "whiteboard:scratch";
   const restoredWhiteboard = WhiteboardStore.restore(whiteboardPersistKey);
   const whiteboardStore = restoredWhiteboard
      ? new WhiteboardStore(restoredWhiteboard)
      : new WhiteboardStore();
   let paused = $state(false);

   // Session format. Resolved from the session's settings snapshot on mount and
   // then fixed for the life of the view ("practice" = the historical free-form
   // flow; "test" = work a whole test with deferred grading). Older snapshots
   // predate `format`, so a missing value is treated as "practice".
   let isTest = $derived(settingsForm.format === "test");
   // Per-format defaults, overlaid with the session's creation-time opt-ins. Only
   // `allowPause` is currently overridable: a test runs uninterrupted by default,
   // but the user can enable pausing when creating it. Everything else stays as the
   // format dictates.
   let behavior = $derived({
      ...FORMAT_BEHAVIOR[settingsForm.format],
      allowPause: isTest
         ? (settingsForm.allowPause ?? false)
         : FORMAT_BEHAVIOR[settingsForm.format].allowPause,
   });
   // Test lifecycle: true once the test has been submitted (or re-opened as an
   // already-ended test), which switches the view over to the results screen.
   let testFinished = $state(false);
   let focusModeActive = $derived(settingsForm.focusMode && !testFinished);
   let submittingTest = $state(false);

   // ---- Segmented Test pacing (MATHCOUNTS Target / Countdown) -----------------
   // A segmented test works its problems in fixed-size, independently-timed
   // segments (Target = pairs, Countdown = singles): time doesn't carry between
   // segments and you can't navigate back into a locked (earlier) one. Grading is
   // unchanged — a segment boundary only freezes the problems behind it; the whole
   // test is still graded once at the end via submitTest(). Pooled tests (a
   // `pooled`/absent pacing) keep the single-clock behavior untouched.
   let segmentSize = $derived(
      isTest && settingsForm.pacing?.kind === "segmented"
         ? settingsForm.pacing.segmentSize
         : 0,
   );
   let isSegmented = $derived(isTest && segmentSize > 0);
   // Countdown-only (single-problem segments): grade + reveal each problem's
   // outcome the instant its segment is submitted, instead of deferring every
   // reveal to the results screen. Final recording is still a single deferred
   // grade in submitTest(); this only surfaces the outcome early.
   let revealPerSegment = $derived(
      isSegmented && segmentSize === 1 && (settingsForm.revealPerSegment ?? false),
   );
   let secondsPerSegment = $derived(
      settingsForm.pacing?.kind === "segmented"
         ? settingsForm.pacing.secondsPerSegment
         : null,
   );
   // Strict (default) hard-locks + auto-advances a segment at 0:00; lenient lets
   // its clock run red and overrun until the user chooses to continue.
   let strictTiming = $derived(settingsForm.strictTiming ?? true);
   // The furthest-reached, still-active segment. Earlier segments are locked.
   let currentSegment = $state(0);
   // Countdown reveal: true once the current single-problem segment has been graded
   // and revealed in place, awaiting the user's "Next" to advance. Freezes the
   // segment clock and suppresses strict auto-advance until they continue.
   let segmentRevealed = $state(false);
   // The on-screen problem is currently showing its graded outcome (Countdown
   // reveal, mid-test). Drives answer-state reveal + input lock without touching
   // the format-wide behavior flags.
   let revealActive = $derived(revealPerSegment && segmentRevealed);
   // Between-segment card ("Pair N of M — starting"): freezes the new segment's
   // clock until dismissed (Start button for pairs, ~3s auto-flash for singles).
   let interstitial = $state<{ segment: number } | null>(null);
   let interstitialToken = 0;
   const INTERSTITIAL_FLASH_MS = 3000;

   // Cross-load draw state for interleaving and forward progress.
   const session = createSession();
   const submissionWrites = new SvelteMap<number, Promise<TrainerSubmissionResult>>();

   async function submissionDependencies(problemId: number): Promise<string[] | undefined> {
      const result = await submissionWrites.get(problemId);
      return result?.operationId ? [result.operationId] : undefined;
   }
   let currentSource = $state<PracticeHistoryEntry["source"]>("practice");
   let currentProgress = $state<ProblemProgress | null>(null);

   // The DB-backed session this view is filing work into. null = root
   // (ungrouped). Resolved from `sessionParam` on mount; submissions carry its
   // id and the DB trigger maintains the session's aggregate counters.
   // `sessionAttemptCount` is a local tally for the live indicator (the stored
   // counters update server-side).
   let isRoot = $derived(trainerSource.kind === "online" && sessionParam === "root");
   let activeSession = $state<PracticeSessionRow | null>(null);
   let currentSessionId = $derived(activeSession?.id ?? null);
   let sessionAttemptCount = $state(0);
   let sessionBusy = $state(false);

   // Outcome tallies carried over from prior work in a resumed session, added to
   // the live (in-memory) counts so the indicators reflect the whole session.
   let priorCorrect = $state(0);
   let priorIncorrect = $state(0);
   let priorSkipped = $state(0);
   // Time already accrued in this session before this run (the session's stored
   // total), added to the live per-problem times for the session-total display.
   let priorElapsedMs = $state(0);

   // Created only after hydration, so defaults never overwrite stored settings.
   let settingsAutosave = $state.raw<ReturnType<typeof createSettingsAutosave<PracticeSettings>> | null>(null);

   // Write a stored PracticeSettings snapshot back into the panel's bound state
   // (the inverse of currentSettings()), so resuming a session restores its
   // filters. Merged over the canonical defaults so an empty `{}` snapshot (a
   // freshly created root session) or any older partial snapshot can't leave a
   // required field undefined (the spreads below would otherwise throw).
   function applySettings(raw: PracticeSettings) {
      settingsForm = createPracticeSettingsForm(raw);
   }

   async function finishSession() {
      if (!activeSession || isRoot || sessionBusy) return;
      sessionBusy = true;
      try {
         await trainerSource.finishSession();
         await goto(resolve(backHref));
      } catch (e) {
         error = (e as Error).message;
         sessionBusy = false;
      }
   }

   // ---- Test format ----------------------------------------------------------

   // Draft answers for an in-progress test live client-side (localStorage) until
   // the test is submitted: grading is deferred and submissions are append-only,
   // so there is nowhere server-side to stash unsubmitted answers.
   // Snapshot the current live answer + every history entry to localStorage.
   // Uses the live vars for the on-screen entry (not yet committed) so a reload
   // never loses the answer being worked on. Non-reactive; safe to call anywhere.
   function writeTestDraft() {
      if (currentSessionId == null) return;
      writeStoredTestDraft(
         localStorage,
         currentSessionId,
         createTestDraft(
            history,
            historyIndex,
            {
               ...answerState,
               elapsedMs: liveElapsed(),
            },
            currentSegment,
         ),
      );
   }

   // Build the test's problem set (or the results, if already submitted) into the
   // history model. Unlike practice, the whole ordered set is known up front and
   // every entry stays editable until the single final submission.
   async function initTest(s: PracticeSessionRow) {
      loading = true;
      try {
         const customIds = settingsForm.problemIds;
         if (settingsForm.testId == null && !customIds?.length) {
            problem = null;
            return;
         }

         // A test is "submitted" once its graded rows exist. The session's
         // `ended` status can lag — a prior submit may have recorded the rows
         // but failed to end the session — so detect completion from the
         // submissions themselves, not just status, and render the results.
         const [graded, problems] = await Promise.all([
            trainerSource.getSessionHistory(),
            settingsForm.testId != null
               ? trainerSource.getTestProblems(settingsForm.testId)
               : trainerSource.getProblemsByIds(customIds ?? []),
         ]);
         if (s.status === "ended" || graded.length > 0) {
            // Test review: reconcile the recorded submissions against the
            // test's authoritative problem set. Database deduplication may have
            // rewritten alias problems to canonical problems from another test,
            // so we match submissions by either problem.id or canonical_id.
            // This ensures all problems appear in the test's original order (1..N)
            // with the correct test title and problem numbers.
            history = reconcileTestHistory(problems, graded);
            invalidateProblemRatings(graded
               .filter((entry) => !entry.skipped && entry.isCorrect !== null)
               .map((entry) => entry.problem.canonical_id ?? entry.problem.id));
            historyIndex = history.length - 1;
            testFinished = true;
            // Reconcile a session left active by a submit whose end-of-session
            // call failed; grading already happened, so this just flips status.
            if (s.status !== "ended") {
               trainerSource.finishSession().catch((e) =>
                  console.error("Failed to reconcile test session:", e),
               );
            }
            return;
         }

         // Fresh / in-progress test: all problems, in order, editable.
         history = problems.map((problem) =>
            createPracticeHistoryEntry({
               problem,
               source: "practice",
               progress: null,
            }),
         );

         // Restore any in-progress draft (answers + per-problem time + place).
         const draft = loadStoredTestDraft(localStorage, s.id);

         if (history.length > 0) {
            const place = restoreTestDraft(history, draft);
            if (isSegmented) {
               // Never resume into an already-locked segment: clamp the current
               // segment and land on a problem within it (its start if the saved
               // spot fell outside).
               const maxSeg = Math.max(
                  0,
                  segmentCount(history.length, segmentSize) - 1,
               );
               currentSegment = Math.min(place.segmentIndex, maxSeg);
               const [segStart, segEnd] = segmentRange(
                  currentSegment,
                  segmentSize,
                  history.length,
               );
               restore(
                  place.historyIndex >= segStart && place.historyIndex < segEnd
                     ? place.historyIndex
                     : segStart,
               );
            } else {
               restore(place.historyIndex);
            }
         }
      } catch (e) {
         error = (e as Error).message;
      } finally {
         loading = false;
      }
   }

   // Grade every problem at once, batch-insert the submissions (the DB trigger
   // drives problem_progress + session aggregates per row), end the session, and
   // flip to the results screen.
   async function submitTest() {
      if (behavior.gradeImmediately || testFinished || submittingTest) return;
      submittingTest = true;
      // Snapshot the live timer/answer into the on-screen entry *before*
      // flipping `testFinished` — that derives `timerRunning` to false, which
      // would freeze `liveElapsed()` and drop the time spent on this problem.
      commitCurrent();
      testFinished = true; // lock the UI immediately
      try {
         if (user && currentSessionId != null) {
            const rows = history.map((e) => {
               const outcome = applyTestOutcome(e);
               const target = resolveSessionTargetPace(
                  e.problem,
                  settingsForm.targetPaceMode,
                  settingsForm.targetPaceSeconds,
               );
               return {
                  problemId: e.problem.id,
                  selectedChoice: e.selectedChoice,
                  // Persist the free-text response (non-MCQ) so the grade stays
                  // auditable/re-gradable; null for MCQ/blank.
                  answer: e.answer.trim() ? e.answer : null,
                  isCorrect: outcome.correct,
                  skipped: outcome.skipped,
                  flagged: e.flagged,
                  elapsedMs: Math.max(0, Math.round(e.elapsedMs)),
                  triesUsed: 0,
                  hintsUsed: 0,
                  targetMs: target ? target.seconds * 1000 : null,
               };
            });
            // Auto-graduate any previously requeued problems solved cleanly on pace.
            if (trainerSource.kind === "online") {
               for (const row of rows) {
                  const entry = history.find((e) => e.problem.id === row.problemId);
                  if (!entry) continue;
                  const cls = classifyAttempt(
                     {
                        isCorrect: row.isCorrect,
                        skipped: row.skipped,
                        elapsedMs: row.elapsedMs,
                        hintsUsed: 0,
                        targetMs: row.targetMs,
                     },
                     entry.problem,
                  );
                  if (cls.shouldAutoGraduate) {
                     void graduateRequeuedProblem(
                        supabase,
                        user.id,
                        canonicalProblemId(entry.problem),
                     ).catch(() => undefined);
                  }
               }
            }
            // Record the graded submissions. Idempotency is enforced in the
            // DB by a partial unique index on (session_id, problem_id) where
            // source = 'test': a retried or concurrent submit (a reload after
            // a failed session-end, or a second tab) collides with the
            // constraint and the whole batch rolls back atomically. This
            // replaces a count-then-insert check that could race two submits
            // past the guard and double-count every row.
            const gradedProblemIds = history
               .filter((entry) => !entry.skipped && entry.correct !== null)
               .map((entry) => entry.problem.canonical_id ?? entry.problem.id);
            await trainerSource.recordTestSubmissions(rows);
            invalidateProblemRatings(gradedProblemIds);
            // Auto-assign earned mastery from outcome and pace (skips carry no
            // knowledge signal, so they're left alone). Fire-and-forget.
            for (const row of rows) {
               const e = history.find((item) => item.problem.id === row.problemId);
               if (!e || e.skipped || e.correct === null || e.progress?.mastery) continue;
               const cls = classifyAttempt(
                  {
                     isCorrect: row.isCorrect,
                     skipped: row.skipped,
                     elapsedMs: row.elapsedMs,
                     hintsUsed: 0,
                     targetMs: row.targetMs,
                  },
                  e.problem,
               );
               const m: Mastery = earnedMasteryFromAttempt(cls);
               trainerSource.setMastery(e.problem.id, m).catch((err) =>
                  console.error("Failed to auto-assign mastery:", err),
               );
            }
            // Grades are in, so the local draft is obsolete — drop it now, not
            // after endSession, so a failed end can't strand stale answers
            // that a resubmit would silently discard.
            clearStoredTestDraft(localStorage, currentSessionId);
            // Ending the session is a status flip, not part of grading: if it
            // fails the grades still stand, so don't surface it as a submit
            // failure (which would send the user back to an editable test).
            // initTest re-ends the session from the recorded grades next open.
            trainerSource.finishSession().catch((e) =>
               console.error("Failed to end test session:", e),
            );
         }
      } catch (e) {
         error = (e as Error).message;
      } finally {
         submittingTest = false;
      }
   }

   // Segmented pacing: lock the current segment and move to the next. On the last
   // segment this is the end of the test → grade via submitTest(). No grading
   // happens here otherwise — the just-left segment's problems are simply frozen
   // (they stay in `history`, editable-looking but unreachable via nav).
   function advanceSegment() {
      if (!isSegmented || testFinished || submittingTest) return;
      // Countdown reveal: the first activation grades + reveals this problem in
      // place; the actual advance waits for the user to continue past the result.
      if (revealPerSegment && !segmentRevealed) {
         revealCurrentSegment();
         return;
      }
      segmentRevealed = false;
      if (onLastSegment) {
         submitTest();
         return;
      }
      commitCurrent();
      const next = currentSegment + 1;
      currentSegment = next;
      const [start] = segmentRange(next, segmentSize, history.length);
      startInterstitial(next, start);
   }

   // Countdown reveal: grade the current single-problem segment locally and show
   // its outcome in place (answer state + solution), freezing the clock until the
   // user continues. Final grading is still deferred to submitTest(), which
   // recomputes every outcome from the stored answer — so this early reveal never
   // changes the recorded result.
   function revealCurrentSegment() {
      if (!problem) return;
      answerState.elapsedMs = liveElapsed();
      commitCurrent();
      const entry = history[historyIndex];
      if (entry) {
         applyTestOutcome(entry);
         answerState.submitted = true;
         answerState.correct = entry.correct;
      }
      segmentRevealed = true;
   }

   // Show the between-segment card and land (frozen) on the new segment's first
   // problem. Single-problem segments (Countdown) get a brief auto-dismissing
   // flash instead of a card the user must click through.
   function startInterstitial(segment: number, firstIndex: number) {
      restore(firstIndex);
      interstitial = { segment };
      if (segmentSize === 1) {
         const token = ++interstitialToken;
         setTimeout(() => {
            if (token === interstitialToken) dismissInterstitial();
         }, INTERSTITIAL_FLASH_MS);
      }
   }

   // Dismiss the interstitial and resume the new segment's clock from where the
   // (fresh) entry left off, so the frozen interval isn't counted against it.
   function dismissInterstitial() {
      if (!interstitial) return;
      interstitialToken += 1;
      interstitial = null;
      const now = Date.now();
      startedAt = now - answerState.elapsedMs;
      timerNow = now;
   }

   // Persist / clear the session's in-progress problem (fire-and-forget). The
   // pointer is set when a problem is shown and cleared once it's answered or
   // skipped (it then lives in `submissions`).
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

   // Present an already-chosen problem as the live (latest) entry, seeding its
   // elapsed time — used to resume the in-progress problem on session open.
   function showProblem(
      p: ProblemRow,
      source: PracticeSource,
      progress: ProblemProgress | null,
      elapsedMs: number,
   ) {
      commitCurrent();
      error = null;
      session.shownIds.add(p.canonical_id ?? p.id);
      session.shownIds.add(p.id);
      session.drawIndex += 1;
      history = [
         ...history,
         createPracticeHistoryEntry({
            problem: p,
            source,
            progress,
            elapsedMs,
         }),
      ];
      restore(history.length - 1);
      loading = false;
      paused = false;
   }

   // Browser-history-style navigation: every generated problem is appended to
   // `history`; `historyIndex` points at the one on screen. Past entries are
   // frozen snapshots; only the latest entry is live (timer runs, answerable).
   // Entries paged in from the server carry a `submissionId` (the back-paging
   // cursor); problems drawn this run do not.
   let history = $state<PracticeHistoryEntry[]>([]);
   let historyIndex = $state(-1);

   // Root ("practice freely") lazy back-paging. `olderPrefetch` holds the single
   // problem immediately older than history[0], fetched ahead so Back's
   // enabled-state is known and stepping back is instant; its `submissionId` is
   // the cursor for paging further back. `olderExhausted` marks the start of
   // history reached.
   let olderPrefetch = $state<PracticeHistoryEntry | null>(null);
   let olderExhausted = $state(false);
   let olderLoading = $state(false);

   let problem = $state<ProblemRow | null>(null);
   // Whether this screen's debug panel is open. Local and per-visit: the account-wide
   // `settings.debugMode` decides only whether the menu offers it at all, and turning
   // that off closes whatever was open rather than leaving an orphaned panel.
   let debugPanelOpen = $state(false);
   let debugMode = $derived(settings.debugMode && debugPanelOpen);
   let showRawLatex = $state(false);
   let loading = $state(true);
   let submissionPending = $state(false);
   let error = $state<string | null>(null);
   let answerState = $state<PracticeAnswerState>(createPracticeAnswerState());
   // Whether the user made any explicit mastery choice for the on-screen problem
   // (including deliberately clearing it to "Unassessed"). Reset per problem in
   // restore()/loadProblem(). When false on leave, the suggested mastery is
   // auto-applied so a graded problem doesn't linger unassessed.
   let masteryTouched = $state(false);
   // Once a finalized problem has solutions to show, the statement/answer collapse
   // to their natural height (no vertical fill) so the solution panel gets the rest.
   let solutionShown = $derived(
      answerState.submitted && (problem?.official_solutions?.length ?? 0) > 0,
   );
   let startedAt = $state(Date.now());
   let timerNow = $state(Date.now());
   let attempts = $state<PracticeAttempt[]>([]);

   // Multi-try practice: how many attempts are allowed per problem, how many
   // have been spent on the on-screen problem, and the (in-memory) set of
   // answers already tried for it. Re-submitting a tried answer is rejected and
   // does not consume a try. Reset per problem; carried on the history entry so
   // back/forward navigation preserves the count.
   // Component ref for the answer UI, so a wrong-but-not-final attempt can flash
   // the shake/feedback animation without revealing the correct answer.
   let answerFeedback = $state<ProblemAnswer | null>(null);
   let triesRemaining = $derived(
      Math.max(0, settingsForm.triesPerProblem - answerState.triesUsed),
   );

   let loadToken = 0;

   let isLatest = $derived(historyIndex === history.length - 1);

   // Segmented pacing geometry. `segBounds` is the current segment's half-open
   // [start, end) problem-index range; navigation is confined to it. Defined here
   // (ahead of the nav derives below) since `canGoBack` reads `segBounds`.
   let segTotal = $derived(
      isSegmented ? segmentCount(history.length, segmentSize) : 1,
   );
   let segBounds = $derived<[number, number]>(
      isSegmented
         ? segmentRange(currentSegment, segmentSize, history.length)
         : [0, history.length],
   );
   let onLastSegment = $derived(
      isSegmented
         ? isLastSegment(currentSegment, history.length, segmentSize)
         : true,
   );
   let canSegmentForward = $derived(
      isSegmented && historyIndex < segBounds[1] - 1,
   );

   // Back is available either within the materialized history, or when a previous
   // problem has been prefetched from the server (any session). Segmented tests
   // confine Back to the current segment (no returning to a locked one).
   let canGoBack = $derived(
      isSegmented
         ? historyIndex > segBounds[0]
         : historyIndex > 0 || olderPrefetch != null,
   );
   let responseKind = $derived(problem ? resolveResponseKind(problem) : "unknown");
   let responseMode = $derived(inputModeFor(responseKind));
   let isProblemMcq = $derived(responseMode === "choice");
   let cannotSubmit = $derived(
      !problem ||
         submissionPending ||
         paused ||
         responseMode === "unsupported" ||
         (isProblemMcq
            ? answerState.selectedChoice == null
            : !answerState.answer.trim()),
   );

   // ---- Test problem overview ("bubble sheet") --------------------------------
   // A grid of every problem in the test, color-coded by state, that also serves
   // as a jump target. Answered-ness for the on-screen problem reflects the live
   // (uncommitted) edits; every other cell reads its committed history entry.
   let overviewOpen = $state(false);

   function isAnsweredAt(index: number): boolean {
      if (index === historyIndex) {
         return isProblemMcq
            ? answerState.selectedChoice != null
            : !!answerState.answer.trim();
      }
      const entry = history[index];
      if (!entry) return false;
      const mode = inputModeFor(resolveResponseKind(entry.problem));
      if (mode === "unsupported") return false;
      return mode === "choice"
         ? entry.selectedChoice != null
         : !!entry.answer.trim();
   }

   let answeredCount = $derived(
      isTest
         ? history.reduce((n, _entry, i) => n + (isAnsweredAt(i) ? 1 : 0), 0)
         : 0,
   );

   let overviewCells = $derived.by<ProblemGridCell[]>(() => {
      if (!isTest) return [];
      return history.map((entry, i) => {
         const current = i === historyIndex;
         const flagged = current ? answerState.flagged : entry.flagged;
         let state: ProblemGridCell["state"];
         // A graded entry (finished test, or a Countdown segment revealed early)
         // paints its recorded outcome; anything ungraded is just answered or not.
         if (entry.submitted && entry.correct !== null) {
            state = entry.correct ? "correct" : "incorrect";
         } else if (entry.submitted) {
            state = "ungraded";
         } else if (entry.skipped) {
            state = "skipped";
         } else {
            state = isAnsweredAt(i) ? "answered" : "unanswered";
         }
         // Mid-test segmented pacing locks earlier/future segments — only the
         // current segment's cells are jumpable.
         const disabled =
            isSegmented && !testFinished
               ? i < segBounds[0] || i >= segBounds[1]
               : false;
         return { label: entry.problem.n + 1, state, current, flagged, disabled };
      });
   });

   // Jump straight to a problem from the overview grid (pooled tests: anywhere;
   // segmented mid-test: only within the current, unlocked segment).
   function jumpToIndex(index: number) {
      overviewOpen = false;
      if (loading || index === historyIndex) return;
      if (index < 0 || index >= history.length) return;
      if (
         isSegmented &&
         !testFinished &&
         (index < segBounds[0] || index >= segBounds[1])
      )
         return;
      commitCurrent();
      restore(index);
   }

   // ---- Submit guards ---------------------------------------------------------
   // A manual test submission always asks for confirmation while the test clock
   // still has time. Segment advances keep their narrower blank-round guard.
   let confirmOpen = $state(false);
   let confirmKind = $state<"submit" | "advance">("submit");
   let unansweredCount = $derived(
      isTest
         ? history.reduce((n, _entry, i) => n + (isAnsweredAt(i) ? 0 : 1), 0)
         : 0,
   );

   function requestSubmitTest() {
      if (submittingTest || testFinished || paused) return;
      if (remainingMs == null || remainingMs > 0 || unansweredCount > 0) {
         confirmKind = "submit";
         confirmOpen = true;
         return;
      }
      submitTest();
   }

   function requestAdvanceSegment() {
      if (submittingTest || testFinished || paused) return;
      // In reveal mode the grade-in-place beat is itself the "are you sure" step,
      // so skip the blank-segment confirm and let advanceSegment reveal/continue.
      if (revealPerSegment) {
         advanceSegment();
         return;
      }
      // Only guard a wholly-blank segment — the case where a stray click would
      // lock a segment the user never actually worked.
      const [start, end] = segBounds;
      let anyAnswered = false;
      for (let i = start; i < end; i++) {
         if (isAnsweredAt(i)) {
            anyAnswered = true;
            break;
         }
      }
      if (!anyAnswered) {
         confirmKind = "advance";
         confirmOpen = true;
         return;
      }
      advanceSegment();
   }

   function confirmProceed() {
      confirmOpen = false;
      if (confirmKind === "submit") submitTest();
      else advanceSegment();
   }

   let moreOptions = $derived<DropdownOption[]>([
      {
         label: "Settings",
         icon: "tune",
         onclick: () => {
            if (utilityPanel.activeView !== "practice-settings") {
               acknowledgePracticeSettingsOpen();
            }
            utilityPanel.toggle("practice-settings");
         },
      },
      {
         type: "divider",
      },
      {
         label: settingsForm.focusMode ? "Disable Focus Mode" : "Focus Mode",
         icon: settingsForm.focusMode
            ? "center_focus_strong"
            : "center_focus_weak",
         iconFill: settingsForm.focusMode,
         onclick: () => setFocusMode(!settingsForm.focusMode),
      },
      {
         type: "divider",
      },
      {
         label: answerState.flagged ? "Unflag" : "Flag",
         icon: "flag",
         iconFill: answerState.flagged,
         color: answerState.flagged ? "text-unsure" : undefined,
         disabled: paused,
         onclick: () => toggleFlag(),
      },
      {
         label: capabilities.problemReports ? "Report" : "Report (online only)",
         icon: "report",
         disabled: !capabilities.problemReports,
         onclick: () => openProblemReport(),
      },
      {
         label: capabilities.sourceLinks ? "Share" : "Share (online only)",
         icon: "share",
         disabled: !capabilities.sourceLinks,
         onclick: () => {},
      },
      ...(loading || isTest || !isLatest || answerState.submitted || !problem || !settingsForm.focusMode
         ? []
         : [
              {
                 type: "divider" as const,
              },
              {
                 label: "Skip Problem",
                 icon: "skip_next",
                 color: "text-unsure",
                 disabled: paused,
                 onclick: () => goForward(),
              },
           ]),
      // Debug affordances are offered only while the account-wide switch is on
      // (Settings → Developer), so the menu stays a student's menu by default.
      ...(settings.debugMode
         ? [
              {
                 type: "divider" as const,
              },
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

   // The Coach lives inline in the answer region. The topbar button and the
   // footer control are mirrored toggles for this state; neither opens a panel.
   let coachAvailable = $derived(
      capabilities.coach && coach.enabled && !(isTest && !testFinished),
   );
   let coachModeAvailable = $derived(
      coachAvailable && !!problem && !(isTest && testFinished),
   );
   let coachModeProblemId = $state<number | null>(null);
   let coachMode = $derived(
      coachModeAvailable && coachModeProblemId === problem?.id,
   );
   let coachComposer = $state<HTMLTextAreaElement | null>(null);

   // Which sitting the Coach thread is anchored to, and whether that work has
   // concluded (§5). Deliberately separate from `coachModeProblemId`, which is
   // only whether the Coach is on screen: hiding the Coach does not leave the
   // anchor, but changing problem does, and one variable doing both jobs meant a
   // toggled-off Coach never released.
   let coachAnchor = $state<TrainerCoachAnchor>(releasedTrainerAnchor());

   /**
    * Returns once this sitting's thread has been settled — resumed, offered, or found
    * absent. Every caller that only shows the Coach can ignore it; anything that sends a
    * turn straight after must await it, or its turn lands in a second thread for the
    * same anchor (see `takeHint`).
    */
   const mobileQuery = new MediaQuery("(max-width: 767px)", false);

   function setCoachMode(enabled: boolean): Promise<void> {
      if (!problem || !coachModeAvailable) return Promise.resolve();
      coachModeProblemId = enabled ? problem.id : null;
      if (!enabled) return Promise.resolve();
      coach.closeQuickAsk(false);
      if (utilityPanel.activeView === "coach") utilityPanel.close(false);
      coachAnchor = openTrainerAnchor(coachAnchor, problem.id, answerState.submitted);
      // The trainer owns a thread anchored to this sitting, so entering Coach mode
      // promotes whatever the quick-ask was holding about *this problem* (§1) and then
      // asks whether this problem already has a live thread to continue (§2).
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

   // Coach mode has two geometries, and the conversation decides which. With an
   // empty thread the Coach is just a composer box roughly where the answer box
   // was, so entering the mode costs a swap rather than collapsing the statement
   // to make room for a transcript that has nothing in it. The statement gives up
   // its height at the moment the transcript earns it — which is the student's own
   // send, so the movement reads as consequence rather than as a jolt.
   let coachExpanded = $derived(
      coachMode && (coach.messages.length > 0 || coach.historyViewOpen),
   );
   let coachStatementCollapsed = $state(false);

   $effect(() => {
      // Whenever problem changes, reset collapsed state
      void problem?.id;
      coachStatementCollapsed = false;
   });

   let hasEmbeddedChoices = $derived(
      /\s*\$?\s*\\textbf\{\(A\)\}/.test(problem?.statement ?? "")
   );

   // The problem region's full height, so the statement shelf can be given an
   // explicit px height in *both* states. Interpolating `flex-1` against a
   // `max-height` is not a thing CSS can do; interpolating px against
   // `min(42dvh,22rem)` (which resolves to px) is.
   //
   // The empty Coach cannot be the first source of its own footprint: it only
   // mounts after the answer UI is removed, and its dimension binding lands one
   // render later. Using `0` for that intervening frame recentres the statement
   // with nothing below it, then moves it again when the measurement arrives.
   // Keep the outgoing answer region's measured footprint as the floor instead.
   // The extra 20px is the shelf's `gap-5` that used to sit between the statement
   // and that region.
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
   // Reserve readable transcript space after the measured controls. A viewport-only
   // shelf cap can otherwise leave just a few pixels of reply above the composer.
   // When coachExpanded, size to content if short, or allow collapsing to MIN_STATEMENT_SHELF_PX.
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
      // The same wrapper becomes the full transcript after the first message.
      // Do not let that much larger geometry poison the next empty-state swap.
      if (!coachExpanded && height != null) coachCompactHeight = height;
   }

   function measureAnswerBox(height: number | undefined) {
      // Ignore the binding's teardown value: this is deliberately the outgoing
      // box's last height, kept across the conditional swap into Coach mode.
      if (height != null && height > 0) answerBoxHeight = height;
   }

   // ── Hints ───────────────────────────────────────────────────────────────────
   // Rungs taken on the problem on screen. Deliberately *not* part of
   // `PracticeAnswerState`: nothing is written to `submissions` yet, so it does
   // not belong in the shape that gets snapshotted into history and rebuilt from
   // stored rows. When hint use becomes a recorded signal, this is the value that
   // rides along with the submission.
   let hintLevel = $state(0);
   // Bumped to make the rail reveal itself; see HintRail's `flashToken`.
   let hintFlashToken = $state(0);

   // The ladder is per problem, so every route onto a different problem resets it —
   // a fresh draw, a history restore, a segment advance. Keyed on the problem on
   // screen rather than reset at each of those call sites, which is how one of them
   // ends up forgotten and a student arrives at problem two with "3/4" already used.
   $effect(() => {
      void problem?.id;
      hintLevel = 0;
      hintFlashToken = 0;
   });
   // Deliberately *not* gated on connection health. Bootstrap is lazy, so "no
   // connection" is unknown until the Coach has been summoned once — and the first
   // thing on this page that summons it is entering Coach mode. Gating on it meant
   // the rail was offered, then silently withdrawn by the round trip through Coach
   // mode, for the rest of the sitting: the student reads that as the toggle having
   // broken hints, and a single flaky `/models` probe had the same effect as no key
   // at all. Taking a hint with nothing configured lands on the connection gate,
   // which explains itself and offers Settings — that is the honest outcome, and it
   // is the one place a student who never opens Coach mode can discover any of this.
   let hintsAvailable = $derived(coachModeAvailable);

   // The Coach's own chip row presents the same ladder as a single escalating
   // action — four chips beside a live transcript would be a menu, and the rail
   // has already shown the student that hints escalate.
   let nextHintAction = $derived(hintQuickAction(hintLevel));
   let coachQuickActions = $derived([
      ...(nextHintAction ? [nextHintAction] : []),
      ...PROBLEM_SUPPORT_ACTIONS,
   ]);

   // Both presentations of the ladder land here, so a rung costs the same whether
   // it was taken from the rail or from the chip beside the transcript. The chip
   // used to send its prompt directly, which left `hintLevel` — and therefore the
   // chip's own escalating label — where it was, so it re-offered the nudge forever.
   function selectCoachQuickAction(action: AIChatQuickAction) {
      const rung = hintRungFromActionId(action.id);
      if (rung) void takeHint(rung);
      else void coach.send(action.prompt);
   }

   // A rung is spent only once there is something that can answer it. Counting
   // first meant a student with no connection climbed the ladder against the
   // connection gate, losing hints they never received — `coach.send` refuses a
   // blocked send, so the level would have been the only thing that moved.
   async function takeHint(rung: HintRung) {
      if (!problem || !hintsAvailable) return;
      // Awaited, not fired off: entering Coach mode also asks whether this sitting
      // already has a live thread, and sending first makes that lookup stand down as
      // "the student out-typed it". The rung would then open a *second* thread for one
      // anchor, lose the unique-index race to the row still holding it, and be filed
      // into a conversation the transcript on screen is not showing.
      if (!coachMode) await setCoachMode(true);
      // No-ops once initialized, and awaits the bootstrap `setCoachMode` just
      // started, so this is the first point where "blocked" is actually known.
      await coach.initialize();
      if (coach.connectionBlocked) return;
      // Taking a hint says which problem this is about, so the only question the offer
      // asks — continue this chat, or start a new one — answers itself: the student is
      // asking for help on the problem they were already talking through. Leaving the
      // card up would swallow the click instead.
      if (coach.resumePrompt) await coach.resumeWorkThread();
      hintLevel += 1;
      void coach.send(rung.prompt);
   }

   // Submitting concludes the sitting, and does so while the student is still on
   // the problem — where the thread deliberately stays live and writable, since
   // that is the moment they most want to ask "why?".
   $effect(() => {
      if (coachAnchor.problemId !== problem?.id || !answerState.submitted) return;
      coachAnchor.submitted = true;
   });

   // Moving off the anchor is what retires a concluded thread (§5); an unconcluded
   // one stays live and is offered back on return. Toggling Coach mode off is
   // deliberately not a release — the student is still on the problem, so
   // reopening rejoins the same thread. Keyed on the anchor rather than on the
   // Coach's visibility, so a Coach hidden before moving on still releases.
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

   // Leaving the trainer entirely is the same departure as changing problem.
   onDestroy(() => {
      if (coachAnchor.problemId == null) return;
      void coach.releaseWorkAnchor(trainerAnchorWork(coachAnchor));
   });

   // The global chord resolves to the inline composer while this mode is
   // active, and quick-ask escalation resolves into this mode throughout the
   // trainer. Registering one route-owned target prevents duplicate transcripts.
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

   // The trainer draws its own Coach control, so the FAB has nothing to add here.
   onMount(() => shell.suppressCoachLauncher());

   // Ctrl/Cmd+J is global now, so the mid-test lock has to be published to the
   // shell — a local window handler whose only job was swallowing the chord
   // would be a handler that exists to cancel another handler.
   $effect(() => {
      if (!(isTest && !testFinished)) return;
      return shell.suppressCoach();
   });

   // Elapsed time for the on-screen problem at a given clock reading: the live
   // count for the latest unanswered one, otherwise its frozen value. `elapsedMs`
   // passes the reactive (throttled) `timerNow` to drive the ticking display;
   // `liveElapsed()` passes a fresh `Date.now()` for an exact, non-reactive
   // snapshot at event/persist time (so those paths don't subscribe to the timer).
   // Whether the on-screen problem's clock is currently ticking. In practice only
   // the latest, unanswered, unpaused problem runs; in a test the clock runs for
   // whatever problem is shown until the test is submitted (every problem stays
   // answerable, and time accrues to whichever one is on screen).
   let timerRunning = $derived(
      !!problem &&
         !loading &&
         !paused &&
         // A between-segment interstitial freezes the new segment's clock until
         // dismissed (always null for pooled tests / practice).
         interstitial == null &&
         // Formats that freeze on navigate only tick the latest, unanswered
         // problem; non-freezing formats (test) tick whatever is shown until
         // the run is finished.
         (behavior.freezeOnNavigate
            ? !answerState.submitted && isLatest
            : !testFinished && !segmentRevealed),
   );

   function elapsedAt(now: number) {
      return timerRunning
         ? Math.max(0, now - startedAt)
         : answerState.elapsedMs;
   }

   let elapsedMs = $derived(elapsedAt(timerNow));

   // Total time across the whole session: the session's stored prior total plus
   // every problem drawn in this run (substituting the live count for the
   // on-screen one). Older problems paged in for back-navigation (those carrying
   // a `submissionId`) are already counted in the stored total, so they're
   // excluded here to avoid double-counting.
   let totalElapsedMs = $derived(
      history.reduce(
         (sum, entry, i) =>
            entry.submissionId != null
               ? sum
               : sum + (i === historyIndex ? elapsedMs : entry.elapsedMs),
         priorElapsedMs,
      ),
   );
   // Test countdown: time left from the limit, or null when untimed (count up).
   let remainingMs = $derived(
      settingsForm.timeLimitSeconds == null
         ? null
         : Math.max(
              0,
              settingsForm.timeLimitSeconds * 1000 - totalElapsedMs,
           ),
   );

   // Timed practice: a per-problem answering limit (practice format only). Its
   // countdown only applies to the active problem being answered — the latest,
   // unanswered one — so navigating back to review shows the normal count-up.
   let perProblemLimitMs = $derived(
      !isTest && settingsForm.perProblemSeconds != null
         ? settingsForm.perProblemSeconds * 1000
         : null,
   );
   // `limitBaselineMs` is the elapsed value the active limit started counting
   // from — zero for the whole life of a problem unless the limit was retuned
   // mid-problem (see the rebasing effect below). It rides on the answer state so
   // back/forward navigation restores it with the rest of the problem's clock.
   let problemRemainingMs = $derived(
      perProblemLimitMs != null && !answerState.submitted && isLatest
         ? countdownRemainingMs(
              perProblemLimitMs,
              elapsedMs - answerState.limitBaselineMs,
           )
         : null,
   );

   // Segmented pacing: per-segment elapsed sums the segment's problems
   // (live-substituting the on-screen one), and the countdown floors at zero — no
   // carry-over from the total clock. (Geometry: `segBounds`/`segTotal`/… defined
   // higher, before the navigation derives that consume them.)
   let segmentElapsed = $derived(
      isSegmented
         ? segmentElapsedMs(
              currentSegment,
              segmentSize,
              history.length,
              (i) => (i === historyIndex ? elapsedMs : history[i]?.elapsedMs ?? 0),
           )
         : 0,
   );
   let segmentRemainingMs = $derived(
      isSegmented && secondsPerSegment != null
         ? countdownRemainingMs(secondsPerSegment * 1000, segmentElapsed)
         : null,
   );
   let pauseTimeMs = $derived(
      isTest
         ? isSegmented
            ? (segmentRemainingMs ?? 0)
            : settingsForm.timeLimitSeconds == null
              ? totalElapsedMs
              : (remainingMs ?? 0)
         : (problemRemainingMs ?? elapsedMs),
   );

   // Total time across the test from the committed per-problem values (no live
   // substitution) — used for the results summary once submitted.
   let testElapsedTotalMs = $derived(
      history.reduce((sum, e) => sum + e.elapsedMs, 0),
   );

   let isCustomSet = $derived(
      isTest && settingsForm.testId == null && (settingsForm.problemIds?.length ?? 0) > 0,
   );

   // The pinned test's display name (from the problems' joined test, or the
   // custom timed set's session name).
   let testName = $derived(
      isTest
         ? isCustomSet
            ? (activeSession?.name ?? "Timed set")
            : (history[0]?.problem.tests?.name ?? null)
         : null,
   );

   let isFixedPracticeQueue = $derived(
      !isTest && (settingsForm.problemIds?.length ?? 0) > 0,
   );

   // Saved debrief / takeaway for the currently visible problem (online signed-in only).
   let currentDebrief = $state<ProblemDebrief | null>(null);
   let notePeekedForId = $state<number | null>(null);
   let debriefExpandedForId = $state<number | null>(null);
   let debriefLoadSeq = 0;

   $effect(() => {
      const currentProblem = problem;
      const uid = user?.id ?? null;
      if (!currentProblem || !uid || trainerSource.kind !== "online" || isTest) {
         currentDebrief = null;
         return;
      }
      const seq = ++debriefLoadSeq;
      const cid = canonicalProblemId(currentProblem);
      fetchProblemDebrief(supabase, uid, cid)
         .then((row) => {
            if (seq === debriefLoadSeq) currentDebrief = row;
         })
         .catch(() => {
            if (seq === debriefLoadSeq) currentDebrief = null;
         });
   });

   // Soft target pace (Practice mode only, when no hard countdown is active).
   // Fires a non-blocking checkpoint once per problem at 100% of target time.
   let checkpointDismissedForId = $state<number | null>(null);
   let activeTargetPace = $derived(
      !isTest && problem && perProblemLimitMs == null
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
              skipped: false,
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
   // Earned mastery derived from outcome, retries, hints, and pace. Applied
   // automatically on leave (or updated immediately when a debrief is saved).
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
      activeTargetPace && !answerState.submitted && isLatest
         ? paceStatus(elapsedMs, activeTargetPace.seconds)
         : null,
   );
   let showPaceCheckpoint = $derived(
      Boolean(
         !isTest &&
            !paused &&
            problem &&
            activeTargetPace &&
            !answerState.submitted &&
            isLatest &&
            (activePaceState === "over" || activePaceState === "slow") &&
            checkpointDismissedForId !== problem.id,
      ),
   );

   // Test results tallies (meaningful once `testFinished`).
   let testSummary = $derived(summarizeTestResults(history));

   let completedAttempts = $derived(
      attempts.filter((attempt) => attempt.correct !== null),
   );
   let liveCorrect = $derived(
      completedAttempts.filter((attempt) => attempt.correct).length,
   );
   // Session totals: prior work (seeded on resume) plus this view's live counts.
   let correctAttempts = $derived(priorCorrect + liveCorrect);
   let incorrectAttempts = $derived(
      priorIncorrect + (completedAttempts.length - liveCorrect),
   );
   let skippedAttempts = $derived(
      priorSkipped + attempts.filter((attempt) => attempt.skipped).length,
   );

   // Comparable reference answers are narrower than merely having an index:
   // metadata must say known and the overloaded key must be usable.
   let hasAnswer = $derived(
      !!problem && hasComparableAnswer(problem),
   );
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
         { title: emphasizeAnswer ? "Report or suggest an answer" : "Report problem", size: "md" },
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
      if (!settingsAutosave) return;
      settingsAutosave.set(currentSettings());
      void settingsAutosave.flush();
   }

   // Closing through the panel, menu, or another utility view saves immediately.
   $effect(() => {
      const view = utilityPanel.activeView;
      if (settingsAutosave && view !== "practice-settings") untrack(flushSettings);
   });
   beforeNavigate(flushSettings);
   onMount(() => {
      window.addEventListener("pagehide", flushSettings);
      return () => window.removeEventListener("pagehide", flushSettings);
   });
   onDestroy(() => {
      flushSettings();
      settingsAutosave?.dispose();
   });

   function setFocusMode(value: boolean) {
      settingsForm.focusMode = value;
      flushSettings();
   }

   // Exact, non-reactive elapsed snapshot for event handlers / persistence.
   function liveElapsed() {
      return elapsedAt(Date.now());
   }

   // Save the live view state back into its history entry before navigating away.
   // Practice only: if the user leaves a graded problem without ever touching its
   // mastery, save the suggested value rather than leaving it unassessed. An
   // explicit choice (including clearing to "Unassessed") sets `masteryTouched` and
   // is respected. Fire-and-forget; the DB write mirrors the ProblemOrganization path.
   function maybeAutoAssignMastery() {
      if ((!user && trainerSource.kind === "online") || isTest) return;
      if (!problem || !answerState.submitted || answerState.correct === null) return;
      if (masteryTouched || currentProgress?.mastery) return;
      if (currentProgress) currentProgress.mastery = suggestedMastery;
      const id = problem.id;
      void submissionDependencies(id)
         .then((dependsOn) => trainerSource.setMastery(id, suggestedMastery, dependsOn))
         .catch((e) => console.error("Failed to auto-assign mastery:", e));
   }

   function commitCurrent() {
      const entry = history[historyIndex];
      if (!entry) return;
      // Auto-apply the suggested mastery before snapshotting, so the committed
      // entry carries it too.
      maybeAutoAssignMastery();
      commitPracticeHistoryEntry(
         entry,
         {
            ...answerState,
            elapsedMs: liveElapsed(),
         },
         currentProgress,
      );
   }

   // Load a history entry into the live view. The timer only resumes for the
   // latest unanswered entry; everything else is shown frozen.
   function restore(index: number) {
      const entry = history[index];
      if (!entry) return;
      historyIndex = index;
      problem = entry.problem;
      currentSource = entry.source;
      currentProgress = entry.progress;
      answerState = restorePracticeAnswerState(entry);
      // Visibility only — the anchor is released by the effect above, which sees
      // the problem change. Clearing it here instead would strand the thread.
      coachModeProblemId = null;
      masteryTouched = false;
      segmentRevealed = false;

      const now = Date.now();
      timerNow = now;
      startedAt = now - entry.elapsedMs;
   }

   // Build a live history entry from a stored/fetched submission. Paged-in older
   // entries carry their `submissionId` (the back-paging cursor); freshly drawn
   // problems have none.
   async function loadProblem(settings = currentSettings()) {
      const token = ++loadToken;
      const now = Date.now();

      commitCurrent();

      loading = true;
      error = null;
      problem = null;
      answerState = createPracticeAnswerState();
      startedAt = now;
      timerNow = now;
      paused = false;

      try {
         await resetOfflineRatingCenterAfterSync();
         let result: PracticeResult;
         if (!isTest && settings.problemIds?.length) {
            const nextId = settings.problemIds.find((id) => !session.shownIds.has(id));
            if (nextId != null) {
               const loaded = await trainerSource.getProblem(nextId);
               result = loaded
                  ? { problem: loaded.problem, progress: loaded.progress, source: "review" }
                  : { problem: null, progress: null, source: "review" };
            } else {
               result = { problem: null, progress: null, source: "review" };
            }
         } else {
            result = await trainerSource.queryProblems({
               settings,
               session,
               ratingCenter,
            });
         }
         if (token !== loadToken) return;

         if (result.problem) {
            session.shownIds.add(result.problem.canonical_id ?? result.problem.id);
            session.shownIds.add(result.problem.id);
            session.drawIndex += 1;

            history = [
               ...history,
               createPracticeHistoryEntry({
                  problem: result.problem,
                  source: result.source,
                  progress: result.progress,
               }),
            ];
            restore(history.length - 1);
            // Remember the in-progress problem so a resume continues it.
            persistCurrentProblem(result.problem.id, 0);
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

   // Forget this session's shown problems; the active history filters still apply.
   function resetSession() {
      session.shownIds.clear();
      session.drawIndex = 0;
      loadProblem();
   }

   // Live skill-rating feedback: baseline fetched on mount, refreshed after a
   // graded submission lands (the DB trigger rates it in the same insert).
   // `ratingDelta` is the change from the last known rating, shown in the
   // footer next to the fresh result.
   let playerRating = $state<PlayerRating | null>(null);
   // Online this follows the authoritative rating refresh. Offline it is a
   // runtime-only adaptive shadow and is never displayed or persisted.
   let ratingCenter = $state<number | null>(null);
   let syncVersion = $state<string | null>(null);
   let offlineRatingCenterInitialized = false;
   let ratingDelta = $state<number | null>(null);
   // Guards playerRating writes against out-of-order resolution: a graded
   // wrong try followed quickly by a correct one fires two overlapping
   // fetches, and the onMount baseline fetch can straggle behind both. Only
   // the most recently-initiated fetch may win.
   let playerRatingSeq = 0;

   async function resetOfflineRatingCenterAfterSync() {
      if (trainerSource.kind !== "offline") return;
      const latest = await trainerSource.syncVersion();
      if (latest === syncVersion && offlineRatingCenterInitialized) return;
      syncVersion = latest;
      ratingCenter = (await trainerSource.getPlayerRating())?.rating ?? null;
      offlineRatingCenterInitialized = true;
   }

   // The current problem's Glicko rating, for the metadata-row elo and the debug
   // panel's match preview. Draws/resumes already carry normalized ratings;
   // fetch only when missing or invalidated by a successful online grade.
   let problemRating = $state<ProblemRating | null>(null);

   // A successful online grade changes the DB-owned rating. Invalidate every
   // retained placement of those canonical problems, including after navigation.
   // Offline grades only move the player's shadow, not the downloaded ratings.
   function invalidateProblemRatings(canonicalIds: number[]) {
      if (trainerSource.kind !== "online") return;
      const ids = new Set(canonicalIds);
      for (const p of [problem, ...history.map((entry) => entry.problem)]) {
         if (p && ids.has(p.canonical_id ?? p.id)) p.rating = undefined;
      }
   }

   $effect(() => {
      const id = problem?.id;
      const rating = problem?.rating;
      problemRating = rating ?? null;
      // null is a loaded, unrated problem; undefined means it wasn't fetched.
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

   // `force` finalizes on this submit even if tries remain (used when the
   // per-problem timer expires — time's up, no more retries).
   async function submitAnswer(force = false) {
      // Per-answer grading is only for formats that grade immediately; test
      // defers all grading to submitTest().
      if (!behavior.gradeImmediately) return;
      if (!problem || answerState.submitted || paused) return;
      if (isProblemMcq && answerState.selectedChoice == null) return;
      if (!isProblemMcq && !answerState.answer.trim()) return;

      // Reject a repeat of a previously-tried answer: flash feedback but don't
      // consume a try — the user simply hasn't offered anything new.
      const key = practiceAnswerKey(answerState, isProblemMcq);
      if (hasTriedPracticeAnswer(answerState.triedAnswers, key)) {
         answerFeedback?.trigger(true);
         toasts.warning("You already tried that answer.");
         return;
      }

      const elapsed = Math.max(0, Date.now() - startedAt);
      // Answerless problems run ungraded: there's nothing to compare against,
      // so record the attempt as seen-but-not-graded (isCorrect = null).
      const gradeableKind =
         responseKind === "mcq" ||
         responseKind === "short_answer" ||
         responseKind === "unknown";
      const isCorrect = hasAnswer && gradeableKind
         ? isProblemMcq
            ? answerState.selectedChoice === problem.answer_index
            : answersMatch(
                 answerState.answer,
                 problem.choices?.[problem.answer_index ?? 0] ?? "",
              )
         : null;

      // Multi-try: a graded wrong answer with tries still remaining doesn't
      // finalize the problem. Remember the tried answer, flash the shake
      // feedback (without revealing the correct answer), and let the user retry.
      // Correct answers and ungraded problems always finalize on submit.
      if (
         !force &&
         isCorrect === false &&
         answerState.triesUsed + 1 < settingsForm.triesPerProblem
      ) {
         if (key != null) {
            answerState.triedAnswers = [...answerState.triedAnswers, key];
         }
         answerState.triesUsed += 1;
         answerFeedback?.trigger(true);
         // A wrong answer with tries still left is when a hint is worth the most and
         // when the student is least likely to go looking for one. The rail shows
         // itself, then folds back on its own — an offer, not a new permanent
         // fixture over the answer box.
         if (hintsAvailable && hintLevel < HINT_LADDER_LENGTH) hintFlashToken += 1;
         return;
      }

      const submittedCanonicalId = problem.canonical_id ?? problem.id;
      const submittedTargetMs = activeTargetPace ? activeTargetPace.seconds * 1000 : null;
      const submittedHintsUsed = hintLevel;
      let recorded: Promise<TrainerSubmissionResult> | null = null;
      if (user || trainerSource.kind === "offline" || trainerSource.kind === "guest") {
         recorded = trainerSource.recordSubmission({
            problemId: trainerSource.kind === "guest" ? submittedCanonicalId : problem.id,
            selectedChoice: answerState.selectedChoice,
            answer: isProblemMcq ? null : answerState.answer,
            isCorrect,
            skipped: false,
            flagged: answerState.flagged,
            elapsedMs: elapsed,
            source: currentSource,
            sessionId: currentSessionId,
            // Wrong tries burned before this final outcome (0 = first-try).
            triesUsed: answerState.triesUsed,
            hintsUsed: submittedHintsUsed,
            targetMs: submittedTargetMs,
         });
         submissionWrites.set(problem.id, recorded);
         // The offline result is the durability acknowledgement. Revealing a
         // finalized answer before this transaction commits lets a reload (or
         // a very fast Next) re-offer the same New-mode problem.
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
      answerState.attemptIndex = attempts.length;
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

      if (recorded) {
         if (capabilities.coach) {
            coach.recordWorkConclusion(
               recorded.then((result) => result.submissionId),
               problem.canonical_id ?? problem.id,
            );
         }
         void recorded.then((result) => {
            // Online writes can resolve with a null id after a database error.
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
         }).catch((e) => console.error("Failed to apply submission rating:", e));
         // Graded attempts are rated live; surface the rating movement.
         if (isCorrect !== null) {
            ratingDelta = null;
            if (trainerSource.kind === "online") refreshPlayerRating(recorded);
         }
         if (currentSessionId != null) {
            sessionAttemptCount += 1;
            clearCurrentProblem(); // answered → now lives in submissions
         }
         // Auto-graduate a queued problem when solved cleanly (cold & within target pace).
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
            if (cls.shouldAutoGraduate) {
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
                        toasts.success("Graduated from re-solve queue");
                     }
                  })
                  .catch(() => undefined);
            }
         }
      }
   }

   // Record a skip for the current problem (counts toward stats + progress),
   // without advancing — the caller decides what to load next.
   function recordSkip() {
      if (!problem) return;

      // An explicit "I'm done with this" concludes the Coach thread for this
      // sitting too (§5). Recorded here rather than read off `answerState`
      // because the next problem loads immediately after.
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
            problemId: trainerSource.kind === "guest" ? (problem.canonical_id ?? problem.id) : problem.id,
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
         if (capabilities.coach) {
            coach.recordWorkConclusion(
               recorded.then((result) => result.submissionId),
               problem.canonical_id ?? problem.id,
            );
         }
         if (currentSessionId != null) {
            sessionAttemptCount += 1;
            clearCurrentProblem(); // skipped → now lives in submissions
         }
      }
   }

   // Timed practice: the per-problem clock hit zero. Finalize the current problem
   // *in place* — grade the entered answer (forced final, no retries), or record a
   // timeout skip when blank — and reveal it. We deliberately do NOT advance; the
   // user reviews the result and clicks Next when ready (same as a normal submit).
   function handleTimeExpired() {
      if (isTest || paused || !problem || loading || answerState.submitted) return;
      const hasInput = isProblemMcq
         ? answerState.selectedChoice != null
         : !!answerState.answer.trim();
      if (hasInput) {
         submitAnswer(true);
         return;
      }
      // Blank at expiry: record the skip, then freeze + reveal in place so the
      // problem resolves (marks submitted → answer shown, input disabled, Next).
      recordSkip();
      answerState.elapsedMs = liveElapsed();
      answerState.submitted = true;
   }

   function goBack() {
      if (!canGoBack || loading) return;
      commitCurrent();
      // Segmented tests never leave the current segment.
      if (isSegmented) {
         if (historyIndex > segBounds[0]) restore(historyIndex - 1);
         return;
      }
      // Within the materialized history, just step back. At the oldest
      // materialized entry, `canGoBack` guarantees (root) a prefetched
      // server-older entry to step into instead.
      if (historyIndex > 0) {
         restore(historyIndex - 1);
      } else {
         consumeOlder();
      }
   }

   // Fetch the single problem immediately older than history[0] (any session), so
   // the Back button's state is known and stepping back is instant. Guarded so
   // exactly one is held ahead; the cursor walks strictly backwards by id, so
   // problems drawn this run (ids above the newest submission at mount) are never
   // re-paged. Fired once on start and again after each step further back. Skipped
   // for tests (fixed set) and signed-out/ephemeral practice (no session).
   async function prefetchOlder() {
      if (
         currentSessionId == null ||
         !capabilities.serverHistory ||
         isTest
      ) return;
      if (olderLoading || olderPrefetch || olderExhausted) return;
      // Cursor = the id of the last-paged older entry (now history[0]), or null
      // to start from the newest. Nothing between here and a fetch advances it.
      const cursorId = history[0]?.submissionId ?? null;
      olderLoading = true;
      try {
         const row = await trainerSource.getOlderSubmission(cursorId);
         if (!row) {
            olderExhausted = true;
            return;
         }
         olderPrefetch = practiceHistoryEntryFromSubmission(row);
      } catch (e) {
         console.error("Failed to load previous problem:", e);
      } finally {
         olderLoading = false;
      }
   }

   // Step into the prefetched older problem: prepend it (it becomes the new
   // history[0], shifting this run's problems forward), show it, and warm the
   // next one further back.
   function consumeOlder() {
      const entry = olderPrefetch;
      if (!entry) return;
      olderPrefetch = null;
      history = [entry, ...history];
      restore(0);
      prefetchOlder();
   }

   // Forward steps through history; in practice, on the newest problem it acts as
   // Skip (abandon the current, unanswered problem and generate a new one). In a
   // test the set is fixed, so forward only ever steps within it.
   function goForward() {
      if (loading) return;
      if (isTest) {
         // Segmented: step only within the current segment; crossing a boundary
         // is the "Submit & continue" action, not a plain Next.
         if (isSegmented) {
            if (historyIndex >= segBounds[1] - 1) return;
            commitCurrent();
            restore(historyIndex + 1);
            return;
         }
         if (isLatest) return;
         commitCurrent();
         restore(historyIndex + 1);
         return;
      }
      if (isLatest) {
         if (answerState.submitted) return;
         recordSkip();
         loadProblem();
      } else {
         commitCurrent();
         restore(historyIndex + 1);
      }
   }

   async function handleSkip() {
      if (
         await modal.confirm({
            title: "Skip problem",
            message: "Are you sure you want to skip this problem?",
            confirmLabel: "Skip",
         })
      ) {
         goForward();
      }
   }

   function jumpToLatest() {
      if (loading || isLatest) return;
      commitCurrent();
      restore(history.length - 1);
   }

   function toggleFlag() {
      answerState.flagged = !answerState.flagged;
      if (answerState.attemptIndex == null) return;

      attempts = attempts.map((attempt, i) =>
         i === answerState.attemptIndex
            ? { ...attempt, flagged: answerState.flagged }
            : attempt,
      );
   }

   function togglePause() {
      if (!behavior.allowPause) return;
      if (!problem || loading) return;
      // In a test the clock runs for whichever problem is shown until the final
      // submit, so pausing is allowed any time before the run is finished (but
      // not while a between-segment interstitial is up). In practice only the
      // live (latest, unanswered) problem's clock can be paused.
      if (
         isTest
            ? testFinished || interstitial != null
            : answerState.submitted || !isLatest
      )
         return;
      if (paused) {
         startedAt = Date.now() - answerState.elapsedMs;
         paused = false;
      } else {
         answerState.elapsedMs = liveElapsed();
         if (showWhiteboard) utilityPanel.close();
         paused = true;
      }
   }

   // Resolve the session from the URL (the "root" alias maps to the always-
   // present root session), hydrate its settings + carried-over totals, warm the
   // Back button, then resume the in-progress problem or draw a fresh one.
   // Settings are intentionally *not* a reactive dependency of loadProblem: the
   // panel applies them to the next generated problem (via currentSettings()), so
   // tweaking a control must not fire a reload per change.
   onMount(async () => {
      try {
         seriesOptions = await trainerSource.getSeriesOptions();
      } catch (e) {
         console.error("Failed to fetch series options:", e);
      }

      // Signed-out: no session row and no persistence anywhere (root or a
      // deep-linked session RLS won't reveal). Draw a fresh problem ephemerally.
      if (!user && trainerSource.kind === "online") {
         loadProblem();
         return;
      }

      // Baseline for the live rating-delta chip; no await — it renders
      // whenever it lands.
      const seq = ++playerRatingSeq;
      trainerSource.getPlayerRating()
         .then((r) => {
            if (seq === playerRatingSeq) {
               playerRating = r;
               ratingCenter = r?.rating ?? null;
            }
         })
         .catch((e) => console.error("Failed to fetch player rating:", e));

      try {
         const loaded = await trainerSource.loadSession();
         const s = loaded?.row ?? null;
         if (s) {
            activeSession = s;
            applySettings(s.settings as unknown as PracticeSettings);
            if (capabilities.settings) {
               settingsAutosave = createSettingsAutosave({
                  initial: currentSettings(),
                  write: (snapshot) => trainerSource.updateSettings(snapshot),
                  onError: (e) => {
                     console.error("Failed to persist session settings:", e);
                     toasts.error("Settings could not be saved. Retrying automatically.");
                  },
               });
            }

            // Test format has its own setup (whole problem set up front,
            // deferred grading, results on completion) — don't fall through
            // to the random/review practice loop.
            if (!capabilities.formats[settingsForm.format]) {
               throw new Error("This downloaded session supports New-mode practice only.");
            }
            if (settingsForm.format === "test") {
               await initTest(s);
               return;
            }

            // Seed the session totals from the trigger-maintained counters.
            // Under lazy back-paging the full history isn't loaded, so the
            // indicators carry over from these stored aggregates instead of a
            // client-side count. (times_reviewed counts graded attempts, so
            // incorrect = reviewed − correct.)
            priorCorrect = s.times_correct;
            priorIncorrect = s.times_reviewed - s.times_correct;
            priorSkipped = s.times_skipped;
            priorElapsedMs = s.total_time_ms;
            sessionAttemptCount = s.times_seen;

            // Seed the draw-state (problem ids only) so the queue doesn't
            // re-show a problem already covered this session, without
            // materializing the full history.
            try {
               const ids = loaded?.localSubmissions.length
                  ? loaded.localSubmissions.map((submission) => submission.canonicalId)
                  : await trainerSource.getSessionProblemIds();
               for (const id of ids) session.shownIds.add(id);
               session.drawIndex = ids.length;
            } catch (e) {
               console.error("Failed to seed session draw-state:", e);
            }

            // Warm the Back button (prefetch the previous problem).
            prefetchOlder();

            // Resume the in-progress problem instead of generating a new one,
            // continuing its elapsed timer where it left off.
            if (s.current_problem_id != null) {
               const pending = await trainerSource.getProblem(s.current_problem_id);
               if (pending) {
                  showProblem(
                     pending.problem,
                     "practice",
                     pending.progress,
                     s.current_elapsed_ms ?? 0,
                  );
                  if (loaded?.draft?.problemId === pending.problem.id) {
                     answerState.answer = loaded.draft.answer;
                     answerState.selectedChoice = loaded.draft.selectedChoice;
                  }
                  return;
               }
            }
         }
      } catch (e) {
         error = (e as Error).message;
      }
      loadProblem();
   });

   $effect(() => {
      if (!timerRunning) return;

      const timer = setInterval(() => {
         timerNow = Date.now();
      }, 250);

      return () => clearInterval(timer);
   });

   // While a problem is in progress within a (practice) session, periodically
   // persist its elapsed time so a reload/resume continues from where it was.
   $effect(() => {
      if (isTest || !timerRunning) return;
      const sid = currentSessionId;
      if (sid == null) return;
      const pid = problem!.id;

      const timer = setInterval(() => {
         trainerSource.setCurrentProblem(pid, liveElapsed()).catch((e) =>
            console.error("Failed to persist session progress:", e),
         );
      }, 5000);

      return () => clearInterval(timer);
   });

   // Guest sessions also preserve the live answer draft. The regular account
   // path keeps only the current-problem pointer; its server session schema has
   // intentionally never stored answer drafts.
   $effect(() => {
      if (trainerSource.kind !== "guest" || !problem || answerState.submitted) return;
      const draft = {
         problemId: problem.id,
         answer: answerState.answer,
         selectedChoice: answerState.selectedChoice,
      };
      const timer = setTimeout(() => trainerSource.saveAnswerDraft?.(draft).catch((e) =>
         console.error("Failed to save guest answer draft:", e),
      ), 250);
      return () => clearTimeout(timer);
   });

   // Test format: persist draft answers/time to localStorage — immediately when
   // the answer or position changes, and on a 5s heartbeat so elapsed time keeps
   // pace. Cleared on submit.
   $effect(() => {
      if (!isTest || testFinished || currentSessionId == null) return;
      // Track the inputs we want to snapshot on change.
      void answerState.selectedChoice;
      void answerState.answer;
      void answerState.flagged;
      void historyIndex;
      void history.length;
      void currentSegment;
      // Debounce so rapid changes (e.g. typing a free-response answer) coalesce
      // into one localStorage write instead of stringifying history per
      // keystroke. The 5s heartbeat below bounds any data loss.
      const timer = setTimeout(writeTestDraft, 400);
      return () => clearTimeout(timer);
   });

   $effect(() => {
      if (!isTest || testFinished || currentSessionId == null) return;
      const timer = setInterval(() => writeTestDraft(), 5000);
      return () => clearInterval(timer);
   });

   // Auto-submit a *pooled* timed test the moment the single clock runs out.
   // Segmented tests run their own per-segment expiry (below), never this.
   $effect(() => {
      if (!isTest || isSegmented || testFinished || submittingTest) return;
      if (settingsForm.timeLimitSeconds != null && remainingMs === 0) {
         submitTest();
      }
   });

   // Segmented Test pacing: on strict timing, lock + advance the moment the
   // current segment's clock hits zero (the last segment's expiry submits the
   // test). Lenient timing skips this — the clock runs red and the user drives
   // "Submit & continue". Frozen while an interstitial is up.
   $effect(() => {
      if (!isSegmented || testFinished || submittingTest || loading) return;
      // Once revealed, the clock is frozen and the user drives the advance —
      // don't let a lingering 0:00 auto-advance past the revealed result.
      if (!strictTiming || interstitial != null || segmentRevealed) return;
      if (segmentRemainingMs === 0) {
         advanceSegment();
      }
   });

   // The settings panel writes `perProblemSeconds` straight through (no apply
   // step, and the slider writes while dragging), so a limit can change with a
   // problem already open and time already on it. Restart the countdown window
   // whenever the new limit wouldn't leave a usable margin — otherwise time spent
   // under the old limit expires the problem the instant the new one lands, which
   // is un-undoable (it grades or skips). Only the limit is a dependency here:
   // reacting to `elapsedMs` too would re-baseline every tick and the clock would
   // never run down.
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

   // Timed practice: auto-finish (in place — see `handleTimeExpired`) the moment
   // the per-problem clock hits zero. `problemRemainingMs` is only non-null for
   // the active (latest, unanswered) problem, `timerRunning` gates out
   // paused/loading/frozen states, and the effect above keeps a retuned limit from
   // landing already-expired, so this fires at most once per problem.
   $effect(() => {
      if (!timerRunning) return;
      // A limit the rebasing effect hasn't taken up yet is measured against a
      // baseline belonging to the *previous* limit, and expiring on that is the
      // exact retroactive finish the rebasing exists to prevent. Skip this flush
      // and let the rebase settle: if it moves the baseline, this re-runs on the
      // corrected countdown; if it doesn't, the new limit left a usable margin and
      // there was nothing to expire. Keeps the two effects order-independent.
      if (perProblemLimitMs !== lastLimitMs) return;
      if (problemRemainingMs === 0) {
         handleTimeExpired();
      }
   });
</script>

<svelte:head>
   <title>{activeSession?.name ?? (isTest && testName ? testName : "Practice")} · ProblemCloud</title>
</svelte:head>

{#if coachAvailable && problem}
   <!-- Keyed like MetadataBar: CoachContextRegister registers on mount, so a new
        problem needs a new instance to replace the layer. -->
   {#key problem.id}
      <CoachContextRegister
         {...problemContextLayer({
            ownerId: "trainer:problem",
            source: "trainer",
            problem,
            policy: isTest && !testFinished ? "test-locked" : "coaching",
         })}
      />
   {/key}
{/if}

<div class="flex h-full w-full flex-col gap-0 overflow-hidden">
   <PracticeTopbar
      sessionName={activeSession?.name ?? (isTest ? testName : "Quick practice")}
      {backHref}
      {isTest}
      {showWhiteboard}
      {focusModeActive}
      {testFinished}
      {historyIndex}
      historyLength={history.length}
      onOpenOverview={() => (overviewOpen = true)}
      showTestClock={!isSegmented}
      timeLimitSeconds={settingsForm.timeLimitSeconds}
      {remainingMs}
      {totalElapsedMs}
      problemVisible={!!problem}
      {loading}
      allowPause={behavior.allowPause}
      submitted={answerState.submitted}
      {isLatest}
      {paused}
      {elapsedMs}
      {problemRemainingMs}
      {segmentRemainingMs}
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

   <!-- Main Content Area: Problem + Collapsible Settings Panel -->
   <div
      class="flex flex-1 flex-col lg:flex-row gap-0 items-stretch justify-center w-full min-h-0"
   >
      <main
         class="flex-1 w-full min-w-0 flex flex-col justify-between pt-0 min-h-0 overflow-hidden"
      >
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
               aria-label={isTest ? "Loading test..." : "Generating problem..."}
            >
               <div
                  bind:clientHeight={problemRegionHeight}
                  class="relative flex-1 flex flex-col min-h-0 w-full"
               >
                  <div
                     style="height: {statementShelfHeight};"
                     class="flex w-full shrink-0 flex-col items-center gap-5 overflow-y-auto px-4 pb-6 sm:px-6"
                  >
                     <div class="flex w-full max-w-[48rem] items-center justify-between py-2">
                        <div class="flex items-center gap-2">
                           <Skeleton class="h-6 w-24 rounded-full" />
                           <Skeleton class="h-5 w-16 rounded-md" />
                        </div>
                        <Skeleton class="h-5 w-20 rounded-md" />
                     </div>

                     <div class="my-auto flex min-h-fit w-full flex-none items-start justify-center">
                        <div class="w-full max-w-[48rem] space-y-3 py-4">
                           <Skeleton class="h-4 w-11/12 rounded-sm" />
                           <Skeleton class="h-4 w-full rounded-sm" />
                           <Skeleton class="h-4 w-4/5 rounded-sm" />
                           <Skeleton class="h-4 w-2/3 rounded-sm" />
                        </div>
                     </div>

                     <div class="flex w-full max-w-[48rem] flex-col gap-2">
                        <div class="grid grid-cols-1 gap-2 sm:grid-cols-5">
                           <Skeleton class="h-10 rounded-md" />
                           <Skeleton class="h-10 rounded-md" />
                           <Skeleton class="h-10 rounded-md" />
                           <Skeleton class="h-10 rounded-md" />
                           <Skeleton class="h-10 rounded-md" />
                        </div>
                        <span class="sr-only">
                           {isTest ? "Loading test..." : "Generating problem..."}
                        </span>
                     </div>
                  </div>
               </div>
            </div>
         {:else if error !== null}
            <div
               class="flex-1 flex flex-col items-center justify-center gap-4 text-center"
            >
               <div
                  class="flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive"
               >
                  <Icon name="error" fontsize={20} />
               </div>
               <div class="flex max-w-4xl flex-col gap-1">
                  <h2 class="text-sm font-semibold">
                     {isTest
                        ? "Could not load the test"
                        : "Could not load a problem"}
                  </h2>
                  {#if error}
                     <p class="text-xs text-muted-foreground">{error}</p>
                  {/if}
               </div>
               {#if isTest}
                  <Button size="sm" onclick={() => window.location.reload()}
                     >Retry</Button
                  >
               {:else}
                  <Button size="sm" onclick={() => loadProblem()}>Retry</Button>
               {/if}
            </div>
         {:else if isTest && testFinished}
            <TestResults
               {history}
               summary={testSummary}
               elapsedMs={testElapsedTotalMs}
               sessionId={currentSessionId}
               {isCustomSet}
               targetPaceMode={settingsForm.targetPaceMode}
               targetPaceSeconds={settingsForm.targetPaceSeconds}
               {supabase}
               userId={user?.id ?? null}
            />
         {:else if isTest && history.length === 0}
            <div
               class="flex-1 flex flex-col items-center justify-center gap-4 text-center"
            >
               <div
                  class="flex size-10 items-center justify-center rounded-full bg-surface-container text-muted-foreground"
               >
                  <Icon name="quiz" fontsize={20} />
               </div>
               <div class="flex max-w-3xl flex-col gap-1">
                  <h2 class="text-sm font-semibold">
                     This test has no answerable problems
                  </h2>
               </div>
               <Button size="sm" variant="outline" href="/practice">
                  Back to sessions
               </Button>
            </div>
         {:else if !problem}
            <div
               class="flex-1 flex flex-col items-center justify-center gap-4 text-center"
            >
               <div
                  class="flex size-10 items-center justify-center rounded-full bg-surface-container text-muted-foreground"
               >
                  <Icon name={isFixedPracticeQueue ? "task_alt" : "filter_alt_off"} fontsize={20} />
               </div>
               <div class="flex max-w-3xl flex-col gap-1">
                  <h2 class="text-sm font-semibold">
                     {isFixedPracticeQueue ? "Queue complete" : "No matching problems"}
                  </h2>
                  {#if !isFixedPracticeQueue}
                     <p class="text-xs text-muted-foreground">
                        No more problems match your scope, history and session options.
                        Adjust your filters, or reset this session's shown problems.
                     </p>
                  {/if}
               </div>
               <div class="flex items-center gap-2">
                  {#if isFixedPracticeQueue}
                     <Button size="sm" href={resolve("progress?view=review")}>
                        Back to Review
                     </Button>
                     <Button variant="outline" size="sm" onclick={resetSession} class="gap-1.5">
                        <Icon name="restart_alt" />
                        Run queue again
                     </Button>
                  {:else}
                     <Button size="sm" onclick={resetSession} class="gap-1.5">
                        <Icon name="restart_alt" />
                        Reset shown problems
                     </Button>
                     <Button variant="outline" size="sm" onclick={() => utilityPanel.open("practice-settings")}>Adjust filters</Button>
                     <Button
                        variant="outline"
                        size="sm"
                        onclick={() => loadProblem()}
                     >
                        Try again
                     </Button>
                  {/if}
               </div>
            </div>
         {:else}
            {@const displayedProblemId = problem.id}
            <div class="mx-auto flex min-h-0 w-full flex-1 flex-col animate-fade-in">
               <div
                  bind:clientHeight={problemRegionHeight}
                  class="relative flex-1 flex flex-col min-h-0 w-full"
               >
                  <!-- One animatable height in every state, rather than a
                       `flex-1`/`max-height` swap that CSS cannot interpolate:
                       full height while answering (and while the Coach is still
                       just a composer box), then down to the capped, independently
                       scrollable shelf once there is a transcript to make room
                       for. The Coach below owns whatever is left, including on
                       mobile portrait. -->
                  <!-- Preserve each section's natural height so overflow belongs
                       to this shelf rather than shrinking the answer/solutions. -->
                  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                  <div
                     style="height: {statementShelfHeight};"
                     class={cn(
                        "flex w-full shrink-0 flex-col items-center gap-5 overflow-y-auto px-4 transition-[height] duration-300 ease-out motion-reduce:transition-none sm:px-6",
                        coachExpanded
                           ? "overscroll-contain border-b border-border/60 pb-4"
                           : "pb-6",
                        coachExpanded && coachStatementCollapsed && "cursor-pointer overflow-hidden pb-0 hover:bg-surface-container-low/40 transition-colors",
                     )}
                     title={coachExpanded && coachStatementCollapsed ? "Click to view problem statement" : undefined}
                     onclick={() => {
                        if (coachExpanded && coachStatementCollapsed) {
                           coachStatementCollapsed = false;
                        }
                     }}
                  >
                     <!-- Metadata row: source/series/topic on the left, review status on the right -->
                     {#key problem.id}
                        <MetadataBar
                           {problem}
                           {problemRating}
                           showLiveFeedback={behavior.showLiveFeedback}
                           {focusModeActive}
                           {currentSource}
                           {currentProgress}
                           {isTest}
                           {historyIndex}
                           historyLength={history.length}
                           revealLinks={capabilities.sourceLinks && answerState.submitted}
                        />
                     {/key}

                     {#if debugMode && !focusModeActive}
                        <DebugInfo
                           {problem}
                           {playerRating}
                           {problemRating}
                           bind:showRawLatex
                           onClose={() => (debugPanelOpen = false)}
                        />
                     {/if}

                     <!-- Centred by auto margins rather than by `justify-center`
                          on the shelf, which are the same thing until the
                          content overflows: auto margins resolve to zero when
                          free space goes negative, so a long statement simply
                          top-aligns and scrolls, where a centred flex container
                          would put its first line above the scroll origin and
                          make it unreachable.

                          The margins also do the answer box's positioning: they
                          absorb *all* the free space, so everything below the
                          statement is pushed to the bottom of the region, which
                          is where the answer box has always sat.

                          This is centred in every mode, and it is the *mode*
                          that used to make it jump — the statement was centred
                          while answering and hard-switched to top-aligned in
                          Coach mode. Now the geometry only ever changes by
                          changing the shelf's height, which is animated, so
                          centred content glides with it instead of teleporting.
                          Do not reintroduce an alignment swap here. -->
                     <div
                        bind:clientHeight={statementContentHeight}
                        class="my-auto flex min-h-fit w-full flex-none flex-col items-center justify-center"
                     >
                        {#if debugMode && showRawLatex && !focusModeActive}
                           <!-- The interpolation butts against both tags on
                                purpose: `<pre>` preserves whitespace, so laying
                                this out over three indented lines would prepend
                                a newline and this block's own indentation to the
                                statement, which is exactly how it renders. -->
                           <pre
                              class="font-mono text-sm text-foreground leading-relaxed text-left w-full max-w-[48rem] py-4 bg-surface-container/50 px-4 rounded-lg overflow-x-auto whitespace-pre-wrap break-words border border-border/80">{problem.statement ??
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
                           <div class="flex w-full max-w-[48rem] flex-wrap items-center gap-x-2.5 gap-y-1.5 pt-2 text-xs sm:text-sm text-foreground">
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
                        <!-- No `mt-auto` here: the statement's own auto margins
                             have already taken every pixel of free space, so
                             this sits at the bottom of the region on its own. -->
                        <div
                           bind:clientHeight={null, measureAnswerBox}
                           class="flex w-full max-w-[48rem] shrink-0 flex-col gap-1.5"
                        >
                           {#if !isTest && !answerState.submitted && currentDebrief?.takeaway}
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
                                          onclick={() => { notePeekedForId = null; }}
                                       >
                                          Hide
                                       </button>
                                    </div>
                                 {:else}
                                    <button
                                       type="button"
                                       class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-surface-container-low hover:text-foreground"
                                       onclick={() => { notePeekedForId = displayedProblemId; }}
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
                           <!-- The ladder sits over the answer box, collapsed to a
                                single lightbulb until it is hovered, focused, or
                                offered after a wrong try. Help is one gesture away
                                without ever being the loudest thing next to the
                                answer the student is trying to produce. -->
                           {#if hintsAvailable && !answerState.submitted}
                              <HintRail
                                 level={hintLevel}
                                 disabled={paused}
                                 flashToken={hintFlashToken}
                                 onselect={(rung) => void takeHint(rung)}
                              />
                           {/if}
                           {#key problem.id}
                              <ProblemAnswer
                                 bind:this={answerFeedback}
                                 choices={problem.choices}
                                 answerIndex={problem.answer_index}
                                 responseKind={problem.response_kind}
                                 answerStatus={problem.answer_status}
                                 bind:answer={answerState.answer}
                                 bind:selectedChoice={answerState.selectedChoice}
                                 bind:eliminated={answerState.eliminatedChoices}
                                 showAnswerState={(behavior.revealAnswerState ||
                                    revealActive) &&
                                    answerState.submitted &&
                                    hasAnswer}
                                 disabled={behavior.freezeOnNavigate
                                    ? answerState.submitted || !isLatest || paused
                                    : revealActive || paused}
                                 onEnter={behavior.gradeImmediately
                                    ? () => submitAnswer()
                                    : isSegmented
                                      ? () => requestAdvanceSegment()
                                      : !isLatest && !paused
                                        ? () => goForward()
                                        : undefined}
                              />
                           {/key}
                        </div>

                        {#if behavior.gradeImmediately && answerState.submitted && user && trainerSource.kind === "online" && submittedDebriefAttempt}
                           {#if submittedDebriefClassification?.needsAttention || debriefExpandedForId === displayedProblemId}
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
                                 }}
                                 onmasterysync={(synced) => {
                                    masteryTouched = true;
                                    if (currentProgress) currentProgress.mastery = synced;
                                 }}
                              />
                           {:else}
                              <div class="flex w-full max-w-[48rem] justify-end">
                                 <button
                                    type="button"
                                    class="text-xs text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
                                    onclick={() => { debriefExpandedForId = displayedProblemId; }}
                                 >
                                    {currentDebrief?.takeaway ? "Edit note" : "Add note"}
                                 </button>
                              </div>
                           {/if}
                        {/if}

                        <!-- Official worked solutions, revealed once the problem
                             is finalized. Auto-opens on a wrong answer; keyed per
                             problem so its open/selection state re-seeds. -->
                        {#if solutionShown}
                           {#key problem.id}
                              <ProblemSolution
                                 class="w-full max-w-[48rem]"
                                 solutions={problem.official_solutions}
                                 defaultOpen={answerState.correct === false}
                              />
                           {/key}
                        {/if}
                     {/if}
                  </div>

                  {#if coachMode}
                     <!-- Full-bleed on purpose: the Coach owns its own centered
                          rail internally so its transcript scrollbar rides the
                          same outer edge as the statement shelf above.
                          Compact until the thread has something in it, so this
                          row is a composer box the size of the answer box it
                          replaced; measured either way, because the shelf above
                          sizes itself against whatever this takes. -->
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
                           onToggleStatement={() => (coachStatementCollapsed = !coachStatementCollapsed)}
                           onClose={() => void setCoachMode(false)}
                        />
                     </div>
                  {/if}

                  {#if paused}
                     <PauseOverlay
                        timeMs={pauseTimeMs}
                        canEndSession={!!activeSession && !isRoot}
                        endingSession={sessionBusy}
                        onResume={togglePause}
                        onOpenSettings={() => {
                           acknowledgePracticeSettingsOpen();
                           utilityPanel.open("practice-settings");
                        }}
                        onEndSession={finishSession}
                     />
                  {/if}

                  {#if interstitial}
                     <div
                        class="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-background/95 px-6 text-center backdrop-blur-(--backdrop-blur)"
                        transition:fade={{ duration: 150 }}
                     >
                        <div
                           class="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary"
                        >
                           <Icon
                              name={segmentSize === 1 ? "bolt" : "layers"}
                              fontsize={24}
                           />
                        </div>
                        <div class="flex flex-col gap-1">
                           <h2 class="text-lg font-semibold">
                              {segmentSize === 1
                                 ? `Problem ${interstitial.segment + 1} of ${segTotal}`
                                 : `Pair ${interstitial.segment + 1} of ${segTotal}`}
                           </h2>
                           <p class="text-xs text-muted-foreground">
                              {#if segmentSize === 1}
                                 Starting…
                              {:else}
                                 Previous pair locked{secondsPerSegment != null
                                    ? ` · ${Math.round(secondsPerSegment / 60)} min`
                                    : ""}
                              {/if}
                           </p>
                        </div>
                        {#if segmentSize > 1}
                           <Button
                              size="sm"
                              class="gap-1.5"
                              onclick={dismissInterstitial}
                           >
                              Start pair
                              <Icon name="arrow_forward" />
                           </Button>
                        {/if}
                     </div>
                  {/if}
               </div>

               <PracticeFooter
                  gradeImmediately={behavior.gradeImmediately}
                  {isLatest}
                  submitted={answerState.submitted}
                  {paused}
                  {focusModeActive}
                  {canGoBack}
                  segmented={isSegmented}
                  {canSegmentForward}
                  lastSegment={onLastSegment}
                  revealMode={revealPerSegment}
                  {segmentRevealed}
                  onAdvanceSegment={requestAdvanceSegment}
                  {submittingTest}
                  {cannotSubmit}
                  {hasAnswer}
                  answerContributionAvailable={capabilities.problemReports && answerContributionAvailable}
                  onReport={() => openProblemReport(true)}
                  triesUsed={answerState.triesUsed}
                  triesPerProblem={settingsForm.triesPerProblem}
                  {triesRemaining}
                  {playerRating}
                  {ratingDelta}
                  correct={answerState.correct}
                  coachAvailable={coachModeAvailable}
                  {coachMode}
                  onBack={goBack}
                  onForward={goForward}
                  onSkip={handleSkip}
                  onJumpToLatest={jumpToLatest}
                  onLoadProblem={() => loadProblem()}
                  onSubmitAnswer={() => submitAnswer()}
                  onSubmitTest={requestSubmitTest}
                  onToggleCoach={toggleCoachMode}
               />
            </div>
         {/if}
      </main>

      <UtilityPanelRegister
         view="practice-settings"
         ownerId={`practice:${sessionParam}`}
         label="Settings"
         sizing={{
            width: {
               default: 320,
               min: 280,
               max: Number.POSITIVE_INFINITY,
            },
            mobileHeight: {
               defaultRatio: 0.5,
               minRatio: 0.35,
               maxRatio: 0.9,
            },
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
               historyUnavailableReason={trainerSource.kind === "offline" ? "Downloaded practice currently draws unattempted problems. History filters require an online connection." : "Sign in to use your saved problem history."}
               {isTest}
               {testName}
               timeLimitSeconds={settingsForm.timeLimitSeconds}
               pacing={settingsForm.pacing}
               strictTiming={settingsForm.strictTiming ?? true}
               onFocusModeChange={setFocusMode}
               onClose={() => { flushSettings(); utilityPanel.close(); }}
            />
         {:else}
            <div class="flex h-full flex-col gap-3 bg-surface-container-lowest p-5">
               <div class="flex items-center justify-between gap-3 border-b border-border/50 pb-3">
                  <h2 class="text-sm font-semibold">Downloaded session</h2>
                  <Button variant="ghost" size="icon-xs" aria-label="Close settings" onclick={() => utilityPanel.close()}>
                     <Icon name="close" />
                  </Button>
               </div>
               <p class="text-xs text-muted-foreground">
                  This package keeps the settings chosen when it was downloaded.
                  History filtering and tests are not available in downloaded practice yet.
               </p>
            </div>
         {/if}
      </UtilityPanelRegister>

      <UtilityPanelRegister
         view="whiteboard"
         ownerId={`practice-whiteboard:${sessionParam}`}
         label="Scratch paper"
         sizing={{
            width: {
               default: 480,
               min: 320,
               max: Number.POSITIVE_INFINITY,
            },
            mobileHeight: {
               defaultRatio: 0.65,
               minRatio: 0.4,
               maxRatio: 0.95,
            },
         }}
      >
         <WhiteboardPanel
            store={whiteboardStore}
            persistKey={whiteboardPersistKey}
         />
      </UtilityPanelRegister>

      {#if isTest}
         <Modal
            bind:open={overviewOpen}
            title="Problems"
            description={`${answeredCount} of ${history.length} answered`}
            size="lg"
            onClose={() => (overviewOpen = false)}
         >
            <ProblemGrid cells={overviewCells} onSelect={jumpToIndex} />
            <div
               class="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground"
            >
               {#if testFinished || revealPerSegment}
                  {@render swatch("bg-correct/60", "Correct")}
                  {@render swatch("bg-destructive/60", "Incorrect")}
                  {@render swatch("bg-unsure/60", "Skipped")}
               {:else}
                  {@render swatch("bg-primary/60", "Answered")}
                  {@render swatch("bg-surface-container border border-border/60", "Not answered")}
               {/if}
               <span class="inline-flex items-center gap-1.5">
                  <Icon name="flag" class="size-[1em] text-unsure" fill />
                  Flagged
               </span>
            </div>
            {#if !testFinished}
               <div class="mt-5 flex justify-end border-t border-border/60 pt-4">
                  <Button
                     size="sm"
                     variant="primary"
                     disabled={submittingTest || paused}
                     onclick={() => {
                        overviewOpen = false;
                        requestSubmitTest();
                     }}
                     class="gap-1.5"
                  >
                     <Icon name="done_all" />
                     Submit test
                  </Button>
               </div>
            {/if}
         </Modal>

         <Modal
            bind:open={confirmOpen}
            size="sm"
            title={confirmKind === "advance"
               ? "Submit this round?"
               : "Submit test?"}
         >
            <p class="text-sm text-muted-foreground">
               {#if confirmKind === "advance"}
                  You haven't answered anything in this round. Continuing locks it
                  — you won't be able to come back.
               {:else}
                  {#if unansweredCount > 0}
                     {unansweredCount}
                     {unansweredCount === 1 ? "problem is" : "problems are"}
                     still unanswered. Submit anyway, or go back and finish
                     {unansweredCount === 1 ? "it" : "them"}.
                  {:else}
                     Are you ready to submit your test?
                  {/if}
               {/if}
            </p>
            {#snippet footer()}
               <Button
                  variant="outline"
                  size="sm"
                  onclick={() => (confirmOpen = false)}
               >
                  Keep working
               </Button>
               <Button
                  size="sm"
                  variant="primary"
                  onclick={confirmProceed}
               >
                  {confirmKind === "advance"
                     ? "Continue"
                     : unansweredCount > 0
                       ? "Submit anyway"
                       : "Submit test"}
               </Button>
            {/snippet}
         </Modal>
      {/if}
   </div>
</div>

{#snippet swatch(cls: string, label: string)}
   <span class="inline-flex items-center gap-1.5">
      <span class={cn("inline-block size-3 rounded-[3px]", cls)}></span>
      {label}
   </span>
{/snippet}
