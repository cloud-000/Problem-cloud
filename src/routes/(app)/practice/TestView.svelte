<script lang="ts">
    import type { PageData } from "./$types";
    import { beforeNavigate, goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { onDestroy, onMount, untrack } from "svelte";
    import { fade } from "svelte/transition";
    import { createSettingsAutosave } from "./settings-autosave";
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
    import type { PlayerRating, ProblemRating, ProblemRow } from "#lib/library.js";
    import {
        FORMAT_BEHAVIOR,
        type PracticeSettings,
        type ProblemProgress,
    } from "#lib/trainer.js";
    import type { Mastery } from "#lib/progress.js";
    import type { TrainerDataSource } from "#lib/trainer-data-source.js";
    import { countdownRemainingMs } from "#lib/countdown.js";
    import { resolveSessionTargetPace } from "#lib/pacing.js";
    import {
        canonicalProblemId,
        classifyAttempt,
        earnedMasteryFromAttempt,
        graduateRequeuedProblem,
    } from "#lib/debrief.js";
    import {
        isLastSegment,
        segmentCount,
        segmentElapsedMs,
        segmentRange,
    } from "#lib/segment-timing.js";
    import type { PracticeSessionRow } from "#lib/sessions.js";
    import { cn, formatProblemText } from "#lib/utils.js";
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
    import { shell } from "#lib/state/shell.svelte.js";
    import ProblemReportModal from "./ProblemReportModal.svelte";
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
        restorePracticeAnswerState,
        type PracticeAnswerState,
        type PracticeHistoryEntry,
    } from "./practice-state";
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

    let {
        data,
        sessionParam,
        trainerSource,
        initialSession,
        backHref = "tests",
    }: {
        data: PageData;
        sessionParam: string;
        trainerSource: TrainerDataSource;
        initialSession: PracticeSessionRow;
        backHref?: "practice" | "offline" | "tests";
    } = $props();

    let { supabase, user } = $derived(data);
    let capabilities = $derived(trainerSource.capabilities);

    let activeSession = $derived(initialSession);
    let currentSessionId = $derived(activeSession.id);
    let settingsForm = $state<PracticeSettingsForm>(
        untrack(() =>
            createPracticeSettingsForm(
                initialSession.settings as unknown as PracticeSettings,
            ),
        ),
    );
    let settingsAutosave = $state.raw<
        ReturnType<typeof createSettingsAutosave<PracticeSettings>> | null
    >(null);

    let showWhiteboard = $derived(utilityPanel.activeView === "whiteboard");
    const whiteboardPersistKey = "whiteboard:scratch";
    const restoredWhiteboard = WhiteboardStore.restore(whiteboardPersistKey);
    const whiteboardStore = restoredWhiteboard
        ? new WhiteboardStore(restoredWhiteboard)
        : new WhiteboardStore();

    let paused = $state(false);
    let sessionBusy = $state(false);
    let allowLeaving = false;

    // Test format defaults overlaid with the session's creation-time opt-in for pausing.
    let behavior = $derived({
        ...FORMAT_BEHAVIOR.test,
        allowPause: settingsForm.allowPause ?? false,
    });

    // Test lifecycle: true once submitted (or reopened as already ended).
    let testFinished = $state(false);
    let focusModeActive = $derived(settingsForm.focusMode && !testFinished);
    let submittingTest = $state(false);

    // ---- Segmented Test pacing (MATHCOUNTS Target / Countdown) -----------------
    let segmentSize = $derived(
        settingsForm.pacing?.kind === "segmented"
            ? settingsForm.pacing.segmentSize
            : 0,
    );
    let isSegmented = $derived(segmentSize > 0);
    let revealPerSegment = $derived(
        isSegmented && segmentSize === 1 && (settingsForm.revealPerSegment ?? false),
    );
    let secondsPerSegment = $derived(
        settingsForm.pacing?.kind === "segmented"
            ? settingsForm.pacing.secondsPerSegment
            : null,
    );
    let strictTiming = $derived(settingsForm.strictTiming ?? true);
    let currentSegment = $state(0);
    let segmentRevealed = $state(false);
    let revealActive = $derived(revealPerSegment && segmentRevealed);
    let interstitial = $state<{ segment: number } | null>(null);
    let interstitialToken = 0;
    const INTERSTITIAL_FLASH_MS = 3000;

    let history = $state<PracticeHistoryEntry[]>([]);
    let historyIndex = $state(-1);
    let problem = $state<ProblemRow | null>(null);
    let currentSource = $state<PracticeHistoryEntry["source"]>("practice");
    let currentProgress = $state<ProblemProgress | null>(null);
    let answerState = $state<PracticeAnswerState>(createPracticeAnswerState());

    let loading = $state(true);
    let error = $state<string | null>(null);
    let debugPanelOpen = $state(false);
    let debugMode = $derived(settings.debugMode && debugPanelOpen);
    let showRawLatex = $state(false);

    let playerRating = $state<PlayerRating | null>(null);
    let problemRating = $state<ProblemRating | null>(null);

    let startedAt = $state(Date.now());
    let timerNow = $state(Date.now());

    let isLatest = $derived(historyIndex === history.length - 1);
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
    let canGoBack = $derived(
        isSegmented ? historyIndex > segBounds[0] : historyIndex > 0,
    );

    let responseKind = $derived(problem ? resolveResponseKind(problem) : "unknown");
    let responseMode = $derived(inputModeFor(responseKind));
    let isProblemMcq = $derived(responseMode === "choice");
    let hasAnswer = $derived(!!problem && hasComparableAnswer(problem));
    let answerContributionAvailable = $derived(
        !!problem && isReferenceAnswerMissing(problem),
    );
    let solutionShown = $derived(
        answerState.submitted && (problem?.official_solutions?.length ?? 0) > 0,
    );

    // ---- Draft persistence -----------------------------------------------------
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

    // ---- Problem ratings -------------------------------------------------------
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
        trainerSource
            .getProblem(id)
            .then((r) => {
                if (current) problemRating = r?.rating ?? null;
            })
            .catch((e) => console.error("Failed to fetch problem rating:", e));
        return () => {
            current = false;
        };
    });

    // ---- Test initialization & submission --------------------------------------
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
                history = reconcileTestHistory(problems, graded);
                invalidateProblemRatings(
                    graded
                        .filter((entry) => !entry.skipped && entry.isCorrect !== null)
                        .map((entry) => entry.problem.canonical_id ?? entry.problem.id),
                );
                historyIndex = history.length - 1;
                testFinished = true;
                if (s.status !== "ended") {
                    trainerSource
                        .finishSession()
                        .catch((e) =>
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
                    trainerSource
                        .setMastery(e.problem.id, m)
                        .catch((err) =>
                            console.error("Failed to auto-assign mastery:", err),
                        );
                }
                clearStoredTestDraft(localStorage, currentSessionId);
                trainerSource
                    .finishSession()
                    .catch((e) => console.error("Failed to end test session:", e));
            }
        } catch (e) {
            error = (e as Error).message;
        } finally {
            submittingTest = false;
        }
    }

    // ---- Segmented pacing helpers ----------------------------------------------
    function advanceSegment() {
        if (!isSegmented || testFinished || submittingTest) return;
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

    function dismissInterstitial() {
        if (!interstitial) return;
        interstitialToken += 1;
        interstitial = null;
        const now = Date.now();
        startedAt = now - answerState.elapsedMs;
        timerNow = now;
    }

    // ---- Timers ----------------------------------------------------------------
    let autoPaused = $derived(
        behavior.allowPause &&
            !!problem &&
            !loading &&
            !paused &&
            interstitial == null &&
            !testFinished &&
            !segmentRevealed &&
            (modal.activeModal != null ||
                utilityPanel.activeView === "practice-settings"),
    );
    let timerRunning = $derived(
        !!problem &&
            !loading &&
            !paused &&
            !autoPaused &&
            interstitial == null &&
            !testFinished &&
            !segmentRevealed,
    );

    let wasTimerRunning = false;
    $effect(() => {
        const running = timerRunning;
        untrack(() => {
            if (running && !wasTimerRunning) {
                const now = Date.now();
                timerNow = now;
                startedAt = now - answerState.elapsedMs;
            } else if (
                !running &&
                wasTimerRunning &&
                !testFinished &&
                !loading &&
                (paused || autoPaused)
            ) {
                answerState.elapsedMs = Math.max(0, Date.now() - startedAt);
            }
            wasTimerRunning = running;
        });
    });

    function elapsedAt(now: number) {
        return timerRunning
            ? Math.max(0, now - startedAt)
            : answerState.elapsedMs;
    }

    function liveElapsed() {
        return elapsedAt(Date.now());
    }

    let elapsedMs = $derived(elapsedAt(timerNow));

    let totalElapsedMs = $derived(
        history.reduce(
            (sum, entry, i) =>
                sum + (i === historyIndex ? elapsedMs : entry.elapsedMs),
            0,
        ),
    );

    let remainingMs = $derived(
        settingsForm.timeLimitSeconds == null
            ? null
            : Math.max(
                  0,
                  settingsForm.timeLimitSeconds * 1000 - totalElapsedMs,
              ),
    );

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
        isSegmented
            ? (segmentRemainingMs ?? 0)
            : settingsForm.timeLimitSeconds == null
              ? totalElapsedMs
              : (remainingMs ?? 0),
    );

    let testElapsedTotalMs = $derived(
        history.reduce((sum, e) => sum + e.elapsedMs, 0),
    );

    let isCustomSet = $derived(
        settingsForm.testId == null && (settingsForm.problemIds?.length ?? 0) > 0,
    );

    let testName = $derived(
        isCustomSet
            ? (activeSession.name ?? "Timed set")
            : (history[0]?.problem.tests?.name ?? null),
    );

    let testSummary = $derived(summarizeTestResults(history));

    // ---- Bubble-sheet overview -------------------------------------------------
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
        history.reduce((n, _entry, i) => n + (isAnsweredAt(i) ? 1 : 0), 0),
    );

    let unansweredCount = $derived(
        history.reduce((n, _entry, i) => n + (isAnsweredAt(i) ? 0 : 1), 0),
    );

    let overviewCells = $derived.by<ProblemGridCell[]>(() => {
        return history.map((entry, i) => {
            const current = i === historyIndex;
            const flagged = current ? answerState.flagged : entry.flagged;
            let state: ProblemGridCell["state"];
            if (entry.submitted && entry.correct !== null) {
                state = entry.correct ? "correct" : "incorrect";
            } else if (entry.submitted) {
                state = "ungraded";
            } else if (entry.skipped) {
                state = "skipped";
            } else {
                state = isAnsweredAt(i) ? "answered" : "unanswered";
            }
            const disabled =
                isSegmented && !testFinished
                    ? i < segBounds[0] || i >= segBounds[1]
                    : false;
            return { label: entry.problem.n + 1, state, current, flagged, disabled };
        });
    });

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

    // ---- Submit / advance confirmation -----------------------------------------
    let confirmOpen = $state(false);
    let confirmKind = $state<"submit" | "advance">("submit");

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
        if (revealPerSegment) {
            advanceSegment();
            return;
        }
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

    // ---- Navigation & actions --------------------------------------------------
    function commitCurrent() {
        const entry = history[historyIndex];
        if (!entry) return;
        commitPracticeHistoryEntry(
            entry,
            {
                ...answerState,
                elapsedMs: liveElapsed(),
            },
            currentProgress,
        );
    }

    function restore(index: number) {
        const entry = history[index];
        if (!entry) return;
        historyIndex = index;
        problem = entry.problem;
        currentSource = entry.source;
        currentProgress = entry.progress;
        answerState = restorePracticeAnswerState(entry);
        segmentRevealed = false;

        const now = Date.now();
        timerNow = now;
        startedAt = now - entry.elapsedMs;
    }

    function goBack() {
        if (!canGoBack || loading) return;
        commitCurrent();
        if (isSegmented) {
            if (historyIndex > segBounds[0]) restore(historyIndex - 1);
            return;
        }
        if (historyIndex > 0) {
            restore(historyIndex - 1);
        }
    }

    function goForward() {
        if (loading) return;
        if (isSegmented) {
            if (historyIndex >= segBounds[1] - 1) return;
            commitCurrent();
            restore(historyIndex + 1);
            return;
        }
        if (isLatest) return;
        commitCurrent();
        restore(historyIndex + 1);
    }

    function toggleFlag() {
        if (!problem || paused || testFinished) return;
        answerState.flagged = !answerState.flagged;
    }

    function togglePause() {
        if (!behavior.allowPause) return;
        if (!problem || loading || testFinished || interstitial != null) return;
        if (paused) {
            const now = Date.now();
            startedAt = now - answerState.elapsedMs;
            timerNow = now;
            paused = false;
        } else {
            answerState.elapsedMs = liveElapsed();
            if (showWhiteboard) utilityPanel.close();
            paused = true;
        }
    }

    async function finishSession() {
        if (sessionBusy) return;
        sessionBusy = true;
        allowLeaving = true;
        try {
            await trainerSource.finishSession();
            clearStoredTestDraft(localStorage, currentSessionId);
            await goto(resolve(backHref));
        } catch (e) {
            error = (e as Error).message;
            allowLeaving = false;
            sessionBusy = false;
        }
    }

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

    // ---- Settings persistence --------------------------------------------------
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

    function setFocusMode(value: boolean) {
        settingsForm.focusMode = value;
        flushSettings();
    }

    $effect(() => {
        const view = utilityPanel.activeView;
        if (settingsAutosave && view !== "practice-settings") untrack(flushSettings);
    });

    // ---- More menu options -----------------------------------------------------
    let moreOptions = $derived<DropdownOption[]>([
        {
            label: "Test info",
            icon: "settings",
            onclick: () => {
                if (utilityPanel.activeView !== "practice-settings") {
                    acknowledgePracticeSettingsOpen();
                }
                utilityPanel.toggle("practice-settings");
            },
        },
        { type: "divider" },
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
            label: answerState.flagged ? "Unflag" : "Flag",
            icon: "flag",
            iconFill: answerState.flagged,
            color: answerState.flagged ? "text-unsure" : undefined,
            disabled: paused || testFinished || !problem,
            onclick: () => toggleFlag(),
        },
        {
            label: capabilities.problemReports ? "Report" : "Report (online only)",
            icon: "report",
            disabled: !capabilities.problemReports || testFinished || !problem,
            onclick: () => openProblemReport(),
        },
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

    // ---- Coach suppression while test is in progress ---------------------------
    $effect(() => {
        if (testFinished) return;
        const releaseCoach = shell.suppressCoach();
        const releaseLauncher = shell.suppressCoachLauncher();
        return () => {
            releaseCoach();
            releaseLauncher();
        };
    });

    // ---- Navigation guard & lifecycle ------------------------------------------
    beforeNavigate((nav) => {
        flushSettings();
        if (testFinished || loading || history.length === 0 || allowLeaving) return;
        writeTestDraft();
        if (nav.type === "leave") {
            nav.cancel();
            return;
        }
        const target = nav.to?.url;
        if (!target) return;
        nav.cancel();
        const href = target.pathname + target.search + target.hash;
        void modal
            .confirm({
                title: "Leave test?",
                message:
                    "Your answers are saved on this device, and you can resume from Tests. Leave this test now?",
                confirmLabel: "Leave test",
                cancelLabel: "Stay",
            })
            .then((confirmed) => {
                if (!confirmed) return;
                allowLeaving = true;
                void goto(href);
            });
    });

    onMount(() => {
        const onPageHide = () => {
            flushSettings();
            if (!testFinished) writeTestDraft();
        };
        window.addEventListener("pagehide", onPageHide);
        return () => window.removeEventListener("pagehide", onPageHide);
    });

    onMount(async () => {
        trainerSource
            .getPlayerRating()
            .then((r) => {
                playerRating = r;
            })
            .catch((e) => console.error("Failed to fetch player rating:", e));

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

        if (!capabilities.formats.test) {
            error = "Tests are unavailable in this session.";
            loading = false;
            return;
        }

        await initTest(initialSession);
    });

    onDestroy(() => {
        flushSettings();
        settingsAutosave?.dispose();
    });

    // ---- Timers, draft autosave, and auto-submit effects -----------------------
    $effect(() => {
        if (!timerRunning) return;
        const timer = setInterval(() => {
            timerNow = Date.now();
        }, 250);
        return () => clearInterval(timer);
    });

    $effect(() => {
        if (testFinished || currentSessionId == null) return;
        void answerState.selectedChoice;
        void answerState.answer;
        void answerState.flagged;
        void historyIndex;
        void history.length;
        void currentSegment;
        const timer = setTimeout(writeTestDraft, 400);
        return () => clearTimeout(timer);
    });

    $effect(() => {
        if (testFinished || currentSessionId == null) return;
        const timer = setInterval(() => writeTestDraft(), 5000);
        return () => clearInterval(timer);
    });

    // Auto-submit a pooled timed test when the single clock hits 0:00.
    $effect(() => {
        if (isSegmented || testFinished || submittingTest) return;
        if (settingsForm.timeLimitSeconds != null && remainingMs === 0) {
            submitTest();
        }
    });

    // Segmented pacing: on strict timing, lock + advance when segment hits 0:00.
    $effect(() => {
        if (!isSegmented || testFinished || submittingTest || loading) return;
        if (!strictTiming || interstitial != null || segmentRevealed) return;
        if (segmentRemainingMs === 0) {
            advanceSegment();
        }
    });

    // ---- Keyboard shortcuts ----------------------------------------------------
    function handleKeydown(event: KeyboardEvent) {
        if (testFinished || loading || !problem) return;
        if (overviewOpen || confirmOpen || interstitial != null || modal.activeModal != null)
            return;
        if (event.metaKey || event.ctrlKey || event.altKey) return;

        const target = event.target as HTMLElement | null;
        const isEditable =
            target != null &&
            (target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                target.tagName === "SELECT" ||
                target.isContentEditable);
        if (isEditable) return;

        if (event.key === "p" || event.key === "P") {
            if (behavior.allowPause) {
                event.preventDefault();
                togglePause();
            }
            return;
        }

        if (paused) return;

        if (event.key === "ArrowLeft") {
            if (canGoBack) {
                event.preventDefault();
                goBack();
            }
        } else if (event.key === "ArrowRight") {
            if (isSegmented ? canSegmentForward : !isLatest) {
                event.preventDefault();
                goForward();
            }
        } else if (event.key === "f" || event.key === "F") {
            event.preventDefault();
            toggleFlag();
        } else if (event.key === "Enter") {
            const isInteractive =
                target != null &&
                (target.tagName === "BUTTON" || target.tagName === "A");
            if (isInteractive) return;
            if (isSegmented) {
                event.preventDefault();
                requestAdvanceSegment();
            } else if (!isLatest) {
                event.preventDefault();
                goForward();
            }
        }
    }
</script>

<svelte:window onkeydown={handleKeydown} />

<svelte:head>
    <title>{activeSession.name ?? testName ?? "Practice"} · ProblemCloud</title>
</svelte:head>

<div class="flex h-full w-full flex-col gap-0 overflow-hidden">
    <PracticeTopbar
        sessionName={activeSession.name ?? testName}
        {backHref}
        isTest={true}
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
        showTimer={true}
        submitted={answerState.submitted}
        {isLatest}
        {paused}
        {autoPaused}
        {elapsedMs}
        problemRemainingMs={null}
        {segmentRemainingMs}
        coachAvailable={false}
        showCoach={false}
        {moreOptions}
        onToggleWhiteboard={() => utilityPanel.toggle("whiteboard")}
        onTogglePause={togglePause}
    />

    <div
        class="flex flex-1 flex-col lg:flex-row gap-0 items-stretch justify-center w-full min-h-0"
    >
        <main
            class="flex-1 w-full min-w-0 flex flex-col justify-between pt-0 min-h-0 overflow-hidden"
        >
            {#if loading}
                <div
                    class="mx-auto flex min-h-0 w-full flex-1 flex-col"
                    role="status"
                    aria-label="Loading test..."
                >
                    <div class="relative flex-1 flex flex-col min-h-0 w-full">
                        <div
                            class="flex h-full w-full shrink-0 flex-col items-center gap-5 overflow-y-auto px-4 pb-6 sm:px-6"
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
                                <span class="sr-only">Loading test...</span>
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
                        <h2 class="text-sm font-semibold">Could not load the test</h2>
                        {#if error}
                            <p class="text-xs text-muted-foreground">{error}</p>
                        {/if}
                    </div>
                    <Button size="sm" onclick={() => window.location.reload()}>
                        Retry
                    </Button>
                </div>
            {:else if testFinished}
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
            {:else if history.length === 0 || !problem}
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
                    <Button
                        size="sm"
                        variant="outline"
                        href={resolve(
                            (backHref === "practice" ? "tests" : backHref) as "",
                        )}
                    >
                        Back to Tests
                    </Button>
                </div>
            {:else}
                <div class="mx-auto flex min-h-0 w-full flex-1 flex-col animate-fade-in">
                    <div class="relative flex-1 flex flex-col min-h-0 w-full">
                        <div
                            class="flex h-full w-full shrink-0 flex-col items-center gap-5 overflow-y-auto px-4 pb-6 sm:px-6"
                        >
                            {#key problem.id}
                                <MetadataBar
                                    {problem}
                                    {problemRating}
                                    showLiveFeedback={false}
                                    {focusModeActive}
                                    {currentSource}
                                    {currentProgress}
                                    isTest={true}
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

                            <div
                                class="my-auto flex min-h-fit w-full flex-none flex-col items-center justify-center"
                            >
                                {#if debugMode && showRawLatex && !focusModeActive}
                                    <pre
                                        class="font-mono text-sm text-foreground leading-relaxed text-left w-full max-w-[48rem] py-4 bg-surface-container/50 px-4 rounded-lg overflow-x-auto whitespace-pre-wrap break-words border border-border/80">{problem.statement ??
                                            ""}</pre>
                                {:else}
                                    <MathStatement
                                        text={formatProblemText(
                                            problem.statement ?? "",
                                            isProblemMcq,
                                        )}
                                        class="type-problem w-full max-w-[48rem] py-4 text-left font-serif text-foreground"
                                    />
                                {/if}
                            </div>

                            <div class="flex w-full max-w-[48rem] shrink-0 flex-col gap-1.5">
                                {#key problem.id}
                                    <ProblemAnswer
                                        choices={problem.choices}
                                        answerIndex={problem.answer_index}
                                        responseKind={problem.response_kind}
                                        answerStatus={problem.answer_status}
                                        bind:answer={answerState.answer}
                                        bind:selectedChoice={answerState.selectedChoice}
                                        bind:eliminated={answerState.eliminatedChoices}
                                        showAnswerState={revealActive &&
                                            answerState.submitted &&
                                            hasAnswer}
                                        disabled={revealActive || paused}
                                        onEnter={isSegmented
                                            ? () => requestAdvanceSegment()
                                            : !isLatest && !paused
                                              ? () => goForward()
                                              : undefined}
                                    />
                                {/key}
                            </div>

                            {#if solutionShown}
                                {#key problem.id}
                                    <ProblemSolution
                                        class="w-full max-w-[48rem]"
                                        solutions={problem.official_solutions}
                                        defaultOpen={answerState.correct === false}
                                    />
                                {/key}
                            {/if}
                        </div>

                        {#if paused}
                            <PauseOverlay
                                timeMs={pauseTimeMs}
                                canEndSession={true}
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
                                    class="flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground"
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
                        gradeImmediately={false}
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
                        cannotSubmit={false}
                        {hasAnswer}
                        answerContributionAvailable={capabilities.problemReports &&
                            answerContributionAvailable}
                        onReport={() => openProblemReport(true)}
                        triesUsed={0}
                        triesPerProblem={1}
                        triesRemaining={0}
                        playerRating={null}
                        ratingDelta={null}
                        correct={answerState.correct}
                        coachAvailable={false}
                        coachMode={false}
                        onBack={goBack}
                        onForward={goForward}
                        onSkip={() => {}}
                        onJumpToLatest={() => {}}
                        onLoadProblem={() => {}}
                        onSubmitAnswer={() => {}}
                        onSubmitTest={requestSubmitTest}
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
                    seriesOptions={[]}
                    isTest={true}
                    {testName}
                    timeLimitSeconds={settingsForm.timeLimitSeconds}
                    pacing={settingsForm.pacing}
                    strictTiming={settingsForm.strictTiming ?? true}
                    onFocusModeChange={setFocusMode}
                    onClose={() => {
                        flushSettings();
                        utilityPanel.close();
                    }}
                />
            {:else}
                <div class="flex h-full flex-col gap-3 bg-surface-container-lowest p-5">
                    <div
                        class="flex items-center justify-between gap-3 border-b border-border/50 pb-3"
                    >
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
                    {@render swatch(
                        "bg-surface-container border border-border/60",
                        "Not answered",
                    )}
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
            title={confirmKind === "advance" ? "Submit this round?" : "Submit test?"}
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
                <Button size="sm" variant="primary" onclick={confirmProceed}>
                    {confirmKind === "advance"
                        ? "Continue"
                        : unansweredCount > 0
                          ? "Submit anyway"
                          : "Submit test"}
                </Button>
            {/snippet}
        </Modal>
    </div>
</div>

{#snippet swatch(cls: string, label: string)}
    <span class="inline-flex items-center gap-1.5">
        <span class={cn("inline-block size-3 rounded-[3px]", cls)}></span>
        {label}
    </span>
{/snippet}
