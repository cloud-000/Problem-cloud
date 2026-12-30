import { describe, expect, mock, test } from "bun:test";
import type { ProblemRating, ProblemRow } from "#lib/library.js";
import type { TrainerSubmissionResult } from "#lib/trainer-data-source.js";
import type { PracticeSessionStore } from "#lib/practice/session-store.js";
import { createPracticeAnswerState, createPracticeHistoryEntry } from "./practice-state";
import {
    appendSessionEntry,
    canGoBack,
    canGoForward,
    createPracticeSessionModel,
    createSessionEntry,
    entryDetailSubtitle,
    entryStatusCategory,
    getCurrentEntry,
    stepBackPosition,
    stepForwardPosition,
    summarizeSessionEntries,
} from "#lib/practice/session-model.js";
import { defaultPracticeSettings } from "#lib/trainer.js";
import { executePracticeSubmit } from "./practice-attempt";
import { invalidateCachedProblemRatings, syncProblemRating, type RatingCapableProblem } from "./trainer-ratings";
import {
    SKIP_CONFIRM_MIN_ELAPSED_MS,
    createVirtualReviewSession,
    finalizeStageAttempt,
    flushStageDraft,
    isStageTargetMounted,
    loadVirtualReviewSnapshot,
    makeOverlayAttemptState,
    markStageAssisted,
    recordStageHint,
    saveVirtualReviewSnapshot,
    shouldConfirmPracticeSkip,
    stageTargetKey,
    syncStageDraft,
    syncVirtualReviewSessionWithDue,
    type TransientOverlay,
} from "./practice-stage";
import { deriveNextButtonLabel, deriveOverlayHeader } from "./practice-fallback-menu";

function setup(
    isProblemMcq = false,
    options: {
        rating?: ProblemRating | null;
        kind?: "online" | "offline" | "guest";
        hasAnswer?: boolean;
        hints?: number;
        hintsAvailable?: boolean;
        assisted?: boolean;
        standalone?: boolean;
        persistence?: Promise<TrainerSubmissionResult>;
    } = {},
) {
    const answerState = createPracticeAnswerState();
    const recordSubmission = mock(
        async (_input: { isCorrect: boolean | null; triesUsed?: number; answer?: string | null }) =>
            options.persistence ?? { submissionId: 1, operationId: null },
    );
    const warning = mock(() => {});
    const trigger = mock(() => {});
    const flashHint = mock(() => {});
    const problem = {
        id: 7,
        choices: isProblemMcq ? ["A", "B"] : ["10"],
        answer_index: isProblemMcq ? 1 : 0,
        standalone: options.standalone ?? true,
        rating: options.rating ?? null,
    } as ProblemRow;
    const history = [createPracticeHistoryEntry({ problem, source: "practice", progress: null })];
    const problemCache = new Map<number, { problem: ProblemRow; progress: null }>([
        [problem.id, { problem, progress: null }],
    ]);
    const activeSession = createPracticeSessionModel({
        id: "1",
        presetKey: "aime_10_plus",
        name: "AIME 10+",
        settings: defaultPracticeSettings(),
    });
    const currentEntry = createSessionEntry({
        id: "att-1",
        sessionId: activeSession.id,
        position: 1,
        problemId: problem.id,
        canonicalId: problem.id,
        sourceLabel: "2020 AIME I #1",
        hintsUsed: options.hints ?? 0,
        assisted: Boolean(options.assisted),
    });
    appendSessionEntry(activeSession, currentEntry);
    const sessionStore = {
        updateEntry: mock(async () => {}),
    } as unknown as PracticeSessionStore;

    const submissionWrites = new Map<number, Promise<TrainerSubmissionResult>>();
    const graduateRequeuedProblem = mock((_cid: number) => {});
    const scheduleRetry = mock((_id: number, _reason: string | null, _days?: number) => {});
    const kind = options.kind ?? "online";
    let currentProblem: ProblemRow = problem;

    async function submit(force = false) {
        await executePracticeSubmit({
            force,
            gradeImmediately: true,
            problem: currentProblem,
            answerState,
            paused: false,
            isProblemMcq,
            responseKind: isProblemMcq ? "mcq" : "short_answer",
            hasAnswer: options.hasAnswer ?? true,
            triesPerProblem: 3,
            elapsedMs: 1000,
            hintLevel: options.hints ?? 0,
            hintsAvailable: options.hintsAvailable ?? false,
            activeTargetPaceSeconds: null,
            targetPaceMode: "auto",
            hasUser: true,
            trainerSource: {
                kind,
                capabilities: {
                    modes: { new: true, review: true, skipped: true, list: true, mixed: true },
                    formats: { practice: true, test: kind === "online" },
                    answer: true,
                    skip: true,
                    back: true,
                    review: kind !== "guest",
                    adaptive: kind !== "guest",
                    settings: true,
                    coach: kind === "online",
                    discuss: kind === "online",
                    sourceLinks: kind === "online",
                    problemReports: kind === "online",
                    serverHistory: kind === "online",
                },
                recordSubmission,
            },
            coachEnabled: false,
            currentSource: "practice",
            currentSessionNumericId: null,
            stage: {
                overlay: null,
                session: activeSession,
                entry: currentEntry,
                store: sessionStore,
            },
            submissionWrites,
            attemptCount: 0,
            onTriggerFeedback: trigger,
            onDuplicateGuessToast: warning,
            onFlashHint: flashHint,
            onSubmissionPendingChange: () => {},
            onPersistError: () => {},
            onAttemptFinalized: () => {},
            onRecordCoachConclusion: () => {},
            onInvalidateRatings: (ids) => {
                invalidateCachedProblemRatings(
                    [
                        currentProblem,
                        ...history.map((e) => e.problem),
                        ...Array.from(problemCache.values(), (c) => c.problem),
                    ],
                    ids,
                    kind,
                );
            },
            onAdvanceOfflineShadow: () => {},
            onRefreshPlayerRating: () => {},
            onGraduateReview: graduateRequeuedProblem,
            onScheduleRetry: scheduleRetry,
            onErrorLog: () => {},
        });
    }

    return {
        answerState,
        currentEntry,
        submit,
        show: (next: ProblemRow) => {
            currentProblem = next;
        },
        problem,
        history,
        submissionWrites,
        recordSubmission,
        warning,
        trigger,
        flashHint,
        scheduleRetry,
        graduateRequeuedProblem,
    };
}

describe("PracticeView review scheduling", () => {
    test("first-try clean solve graduates; retry, hinted, or assisted solve schedules 5d review", async () => {
        const clean = setup();
        clean.answerState.answer = "10";
        await clean.submit();
        expect(clean.graduateRequeuedProblem).toHaveBeenCalledTimes(1);
        expect(clean.scheduleRetry).not.toHaveBeenCalled();

        const retried = setup();
        retried.answerState.answer = "9";
        await retried.submit();
        expect(retried.scheduleRetry).not.toHaveBeenCalled();
        expect(retried.answerState.submitted).toBe(false);
        retried.answerState.answer = "10";
        await retried.submit();
        expect(retried.graduateRequeuedProblem).not.toHaveBeenCalled();
        expect(retried.scheduleRetry).toHaveBeenCalledWith(7, "missed", 5);

        const hinted = setup(false, { hints: 1 });
        hinted.answerState.answer = "10";
        await hinted.submit();
        expect(hinted.graduateRequeuedProblem).not.toHaveBeenCalled();
        expect(hinted.scheduleRetry).toHaveBeenCalledWith(7, "hinted", 5);

        const assisted = setup(false, { assisted: true });
        assisted.answerState.answer = "10";
        await assisted.submit();
        expect(assisted.graduateRequeuedProblem).not.toHaveBeenCalled();
        expect(assisted.scheduleRetry).toHaveBeenCalledWith(7, "hinted", 5);
    });

    test("never auto-schedules a non-standalone problem for blind retry on miss or hint", async () => {
        const missedRelay = setup(false, { standalone: false });
        missedRelay.answerState.answer = "1";
        await missedRelay.submit(true);
        expect(missedRelay.answerState.submitted).toBe(true);
        expect(missedRelay.answerState.correct).toBe(false);
        expect(missedRelay.scheduleRetry).not.toHaveBeenCalled();

        const hintedRelay = setup(false, { standalone: false, hints: 1 });
        hintedRelay.answerState.answer = "10";
        await hintedRelay.submit();
        expect(hintedRelay.scheduleRetry).not.toHaveBeenCalled();
    });
});

describe("PracticeView submission retries", () => {
    test("equivalent wrong answers do not burn tries; distinct wrong guesses respect triesPerProblem", async () => {
        const { answerState, currentEntry, submit, recordSubmission, warning, trigger } = setup();
        answerState.answer = "1/2";
        await submit();
        expect(answerState.triesUsed).toBe(1);

        for (const answer of ["0.5", "2/4", "\\frac{1}{2}"]) {
            answerState.answer = answer;
            await submit();
            expect(answerState.triesUsed).toBe(1);
            expect(answerState.submitted).toBe(false);
        }
        expect(warning).toHaveBeenCalledTimes(3);
        expect(trigger).toHaveBeenCalledTimes(4);
        expect(answerState.triedAnswers).toEqual(["a:1/2"]);
        expect(recordSubmission).not.toHaveBeenCalled();

        answerState.answer = "3/4";
        await submit();
        expect(answerState.triesUsed).toBe(2);
        expect(answerState.submitted).toBe(false);
        expect(recordSubmission).not.toHaveBeenCalled();

        answerState.answer = "10";
        await submit();
        expect(answerState.submitted).toBe(true);
        expect(currentEntry.status).toBe("solved");
        expect(recordSubmission).toHaveBeenCalledTimes(1);
        expect(recordSubmission.mock.calls[0][0]).toMatchObject({
            isCorrect: true,
            triesUsed: 2,
            answer: "10",
        });

        const exhausted = setup();
        exhausted.answerState.answer = "1";
        await exhausted.submit();
        exhausted.answerState.answer = "2";
        await exhausted.submit();
        expect(exhausted.answerState.submitted).toBe(false);
        exhausted.answerState.answer = "3";
        await exhausted.submit();
        expect(exhausted.answerState.submitted).toBe(true);
        expect(exhausted.answerState.correct).toBe(false);
        expect(exhausted.currentEntry.status).toBe("incorrect");
        expect(exhausted.recordSubmission).toHaveBeenCalledTimes(1);
    });

    test("MCQ repeats are rejected by choice index", async () => {
        const { answerState, submit, warning, recordSubmission } = setup(true);
        answerState.selectedChoice = 0;
        await submit();
        await submit();
        expect(answerState.triesUsed).toBe(1);
        expect(warning).toHaveBeenCalledTimes(1);
        expect(recordSubmission).not.toHaveBeenCalled();
        answerState.selectedChoice = 1;
        await submit();
        expect(answerState.correct).toBe(true);
        expect(recordSubmission).toHaveBeenCalledTimes(1);
    });

    test("wrong multi-try guess flashes hint whenever hints are available, without a fixed ladder cap", async () => {
        const { answerState, submit, flashHint } = setup(false, { hints: 5, hintsAvailable: true });
        answerState.answer = "9";
        await submit();
        expect(answerState.submitted).toBe(false);
        expect(flashHint).toHaveBeenCalledTimes(1);
    });
});

type RatingResult = { rating: ProblemRating | null } | null;

function setupProblemRating(getProblem: (id: number) => Promise<RatingResult>) {
    let problemRating: ProblemRating | null = null;
    let cleanup: (() => void) | null = null;
    return {
        show(next: RatingCapableProblem | null) {
            cleanup?.();
            cleanup = syncProblemRating(
                next,
                getProblem,
                (rating) => {
                    problemRating = rating;
                },
                () => {},
            );
        },
        get rating() {
            return problemRating;
        },
    };
}

const embeddedRating = Object.freeze({ rating: 1325, rd: 70, attempts: 12 });

describe("PracticeView problem rating requests", () => {
    for (const kind of ["online", "offline", "guest"]) {
        test(`${kind} reuses loaded ratings, including known unrated problems`, () => {
            const getProblem = mock(async (_id: number) => null);
            const view = setupProblemRating(getProblem);
            view.show(Object.freeze({ id: 7, rating: embeddedRating }));
            expect(view.rating).toBe(embeddedRating);
            view.show(Object.freeze({ id: 8, rating: null }));
            expect(view.rating).toBeNull();
            expect(getProblem).not.toHaveBeenCalled();
        });

        test(`${kind} uses its data source for rows lacking embedded ratings`, async () => {
            const pending = Promise.withResolvers<RatingResult>();
            const getProblem = mock((_id: number) => pending.promise);
            const view = setupProblemRating(getProblem);
            view.show({ id: 6, rating: embeddedRating });
            view.show({ id: 7 });
            expect(view.rating).toBeNull();
            expect(getProblem).toHaveBeenCalledTimes(1);
            expect(getProblem).toHaveBeenCalledWith(7);
            pending.resolve({ rating: embeddedRating });
            await pending.promise;
            expect(view.rating).toEqual(embeddedRating);
            expect(getProblem).toHaveBeenCalledTimes(1);
        });
    }

    for (const next of [{ id: 8, rating: embeddedRating }, { id: 8, rating: null }, null]) {
        test(`a stale fallback cannot overwrite ${JSON.stringify(next)}`, async () => {
            const pending = Promise.withResolvers<RatingResult>();
            const view = setupProblemRating(() => pending.promise);
            view.show({ id: 7 });
            view.show(next);
            pending.resolve({ rating: { rating: 2000, rd: 80, attempts: 20 } });
            await pending.promise;
            expect(view.rating).toEqual(next?.rating ?? null);
        });
    }

    test("out-of-order fallback requests keep the current rating", async () => {
        const first = Promise.withResolvers<RatingResult>();
        const second = Promise.withResolvers<RatingResult>();
        const view = setupProblemRating((id) => (id === 7 ? first.promise : second.promise));
        view.show({ id: 7 });
        view.show({ id: 8 });
        second.resolve({ rating: embeddedRating });
        await second.promise;
        first.resolve(null);
        await first.promise;
        expect(view.rating).toEqual(embeddedRating);
    });
});

describe("PracticeView ratings after grading", () => {
    for (const initialRating of [null, embeddedRating]) {
        for (const correct of [true, false]) {
            test(`revisiting a saved ${correct ? "correct" : "incorrect"} answer refreshes ${initialRating ? "an existing rating" : "an unrated problem"}`, async () => {
                const persistence = Promise.withResolvers<TrainerSubmissionResult>();
                const view = setup(false, {
                    rating: initialRating,
                    persistence: persistence.promise,
                });
                const alias = { ...view.problem, id: 17, canonical_id: 7 };
                view.history.push(
                    createPracticeHistoryEntry({
                        problem: alias,
                        source: "practice",
                        progress: null,
                    }),
                );
                view.answerState.answer = correct ? "10" : "11";
                await view.submit(true);
                expect(view.problem.rating).toBe(initialRating);
                const next = { ...view.problem, id: 8, rating: embeddedRating };
                view.show(next);
                persistence.resolve({ submissionId: 1, operationId: null });
                await view.submissionWrites.get(7);
                expect(view.problem.rating).toBeUndefined();
                expect(alias.rating).toBeUndefined();
                expect(next.rating).toBe(embeddedRating);

                const freshRating = { rating: 1420, rd: 60, attempts: 13 };
                const read = Promise.resolve({ rating: freshRating });
                const getProblem = mock((_id: number) => read);
                const ratings = setupProblemRating(getProblem);
                ratings.show(next);
                expect(getProblem).not.toHaveBeenCalled();
                ratings.show(view.history[0].problem);
                await read;
                expect(getProblem).toHaveBeenCalledWith(7);
                expect(ratings.rating).toEqual(freshRating);
            });
        }
    }

    test("a failed graded save retains the embedded rating", async () => {
        const persistence = Promise.withResolvers<TrainerSubmissionResult>();
        const view = setup(false, {
            rating: embeddedRating,
            persistence: persistence.promise,
        });
        view.answerState.answer = "10";
        await view.submit();
        persistence.reject(new Error("database unavailable"));
        await view.submissionWrites.get(7)?.catch(() => {});
        expect(view.problem.rating).toBe(embeddedRating);
    });

    test("an online write resolving without a submission id retains the embedded rating", async () => {
        const view = setup(false, {
            rating: embeddedRating,
            persistence: Promise.resolve({ submissionId: null, operationId: null }),
        });
        view.answerState.answer = "10";
        await view.submit();
        await view.submissionWrites.get(7);
        expect(view.problem.rating).toBe(embeddedRating);
    });

    test("wrong retries and persisted ungraded answers retain the embedded rating", async () => {
        const retry = setup(false, { rating: embeddedRating });
        retry.answerState.answer = "11";
        await retry.submit();
        expect(retry.recordSubmission).not.toHaveBeenCalled();
        expect(retry.problem.rating).toBe(embeddedRating);
        const ungraded = setup(false, {
            rating: embeddedRating,
            hasAnswer: false,
        });
        ungraded.answerState.answer = "10";
        await ungraded.submit();
        await ungraded.submissionWrites.get(7);
        expect(ungraded.problem.rating).toBe(embeddedRating);
    });

    for (const kind of ["offline", "guest"] as const) {
        test(`${kind} successful saves keep their local rating snapshot`, async () => {
            const view = setup(false, { kind, rating: embeddedRating });
            view.answerState.answer = "10";
            await view.submit();
            expect(view.recordSubmission).toHaveBeenCalledTimes(1);
            expect(view.problem.rating).toBe(embeddedRating);
        });
    }
});

describe("Practice stage unified overlay/entry mutations", () => {
    test("applies hints, assistance, draft flushes, and finalization to transient overlays without touching session store", () => {
        const overlay: TransientOverlay = {
            kind: "retry",
            problemId: 9,
            canonicalId: 9,
            scratchKey: "retry-1",
            backLabel: "Back to AIME",
            state: makeOverlayAttemptState(),
        };
        const updateEntry = mock(async () => {});
        const ctx = {
            overlay,
            session: null,
            entry: null,
            store: { updateEntry } as unknown as PracticeSessionStore,
        };

        markStageAssisted(ctx);
        expect(overlay.state.assisted).toBe(true);

        recordStageHint(ctx, 2);
        expect(overlay.state.hintsUsed).toBe(2);

        flushStageDraft(
            ctx,
            {
                draftAnswer: "42",
                selectedChoice: null,
                eliminatedChoices: [1],
                elapsedMs: 5000,
                hintsUsed: 2,
            },
            true,
        );
        expect(overlay.state.draftAnswer).toBe("42");
        expect(overlay.state.elapsedMs).toBe(5000);
        expect(updateEntry).not.toHaveBeenCalled();

        finalizeStageAttempt(ctx, {
            status: "solved",
            correct: true,
            gaveUp: false,
            elapsedMs: 6000,
            hintsUsed: 2,
        });
        expect(overlay.state.submitted).toBe(true);
        expect(overlay.state.correct).toBe(true);
        expect(overlay.state.elapsedMs).toBe(6000);
    });

    test("syncStageDraft ignores stale answer state while switching problems or sessions", () => {
        const sessionA = createPracticeSessionModel({
            id: "1",
            presetKey: "aime_10_plus",
            name: "AIME 10+",
            settings: defaultPracticeSettings(),
        });
        const entryA = createSessionEntry({
            id: "entry-a",
            sessionId: sessionA.id,
            position: 1,
            problemId: 101,
            canonicalId: 101,
            sourceLabel: "2020 AIME I #1",
            draftAnswer: "42",
        });
        const entryB = createSessionEntry({
            id: "entry-b",
            sessionId: "2",
            position: 1,
            problemId: 202,
            canonicalId: 202,
            sourceLabel: "2021 AMC 10A #5",
            draftAnswer: "",
            selectedChoice: null,
        });
        appendSessionEntry(sessionA, entryA);

        // Mounted stage is still entryA, while the active pointer already moved to entryB
        // (e.g. during an async fetch after switching sessions/problems or skipping).
        const mountedStageKey = stageTargetKey(null, entryA);
        expect(mountedStageKey).toBe("entry:entry-a");
        expect(
            isStageTargetMounted({
                hasProblem: true,
                mountedStageKey,
                overlay: null,
                entry: entryB,
            }),
        ).toBe(false);

        const dirtyDuringSwitch = syncStageDraft(
            { overlay: null, session: sessionA, entry: entryB, store: null },
            {
                hasProblem: true,
                mountedStageKey,
                submitted: false,
                draftAnswer: "42",
                selectedChoice: 2,
                eliminatedChoices: [0, 1],
            },
        );
        expect(dirtyDuringSwitch).toBeNull();
        expect(entryB.draftAnswer).toBe("");
        expect(entryB.selectedChoice).toBeNull();
        expect(entryB.eliminatedChoices).toEqual([]);

        // Submitted answer state is also never copied onto an open target entry.
        const dirtyFromSubmitted = syncStageDraft(
            { overlay: null, session: sessionA, entry: entryB, store: null },
            {
                hasProblem: true,
                mountedStageKey: stageTargetKey(null, entryB),
                submitted: true,
                draftAnswer: "42",
                selectedChoice: 2,
                eliminatedChoices: [0],
            },
        );
        expect(dirtyFromSubmitted).toBeNull();
        expect(entryB.draftAnswer).toBe("");

        // Once entryB is actually mounted and open, edits sync cleanly onto entryB.
        const dirtyAfterMount = syncStageDraft(
            { overlay: null, session: sessionA, entry: entryB, store: null },
            {
                hasProblem: true,
                mountedStageKey: stageTargetKey(null, entryB),
                submitted: false,
                draftAnswer: "99",
                selectedChoice: 3,
                eliminatedChoices: [1],
            },
        );
        expect(dirtyAfterMount).toMatchObject({
            entryId: "entry-b",
            draftAnswer: "99",
            selectedChoice: 3,
            eliminatedChoices: [1],
        });
        expect(entryB.draftAnswer).toBe("99");
        expect(entryB.selectedChoice).toBe(3);
        expect(entryB.eliminatedChoices).toEqual([1]);

        // Exiting a transient overlay does not leak the overlay's draft onto the session's entry.
        const overlay: TransientOverlay = {
            kind: "retry",
            problemId: 202,
            canonicalId: 202,
            scratchKey: "retry-202",
            backLabel: "Back to AIME 10+",
            state: makeOverlayAttemptState(),
        };
        const overlayStageKey = stageTargetKey(overlay, null);
        expect(overlayStageKey).toBe("overlay:retry-202");
        const entryC = createSessionEntry({
            id: "entry-c",
            sessionId: sessionA.id,
            position: 2,
            problemId: 202, // Even if the problemId is identical!
            canonicalId: 202,
            sourceLabel: "2021 AMC 10A #5",
            draftAnswer: "",
        });
        const leakedFromOverlay = syncStageDraft(
            { overlay: null, session: sessionA, entry: entryC, store: null },
            {
                hasProblem: true,
                mountedStageKey: overlayStageKey,
                submitted: false,
                draftAnswer: "777",
                selectedChoice: 1,
                eliminatedChoices: [],
            },
        );
        expect(leakedFromOverlay).toBeNull();
        expect(entryC.draftAnswer).toBe("");
        expect(entryC.selectedChoice).toBeNull();
    });

    test("virtual review session reuses PracticeSessionModel navigation and per-entry state without DB writes", () => {
        const review = createVirtualReviewSession([101, 202, 303, 202], {
            resolveLabel: (id) => `2025 AIME #${id}`,
        });
        expect(review.entries.map((e) => e.problemId)).toEqual([101, 202, 303]);
        expect(canGoBack(review)).toBe(false);
        expect(canGoForward(review)).toBe(true);
        expect(deriveOverlayHeader(null, () => {})).toBeNull();
        expect(deriveNextButtonLabel(null, { isReviewSession: true, atLatest: false })).toBe("Next");
        expect(deriveNextButtonLabel(null, { isReviewSession: true, atLatest: true })).toBe("Finish");

        // Record hint + draft on entry 1 (with store: null — no persistence), then step forward
        const first = getCurrentEntry(review)!;
        recordStageHint({ overlay: null, session: review, entry: first, store: null }, 1);
        flushStageDraft(
            { overlay: null, session: review, entry: first, store: null },
            {
                draftAnswer: "17",
                selectedChoice: null,
                eliminatedChoices: [0],
                elapsedMs: 4200,
                hintsUsed: 1,
            },
            true,
        );

        const second = stepForwardPosition(review)!;
        expect(second.problemId).toBe(202);
        expect(canGoBack(review)).toBe(true);
        expect(canGoForward(review)).toBe(true);

        finalizeStageAttempt(
            { overlay: null, session: review, entry: second, store: null },
            { status: "solved", correct: true, gaveUp: false, elapsedMs: 9000, hintsUsed: 0 },
        );

        const third = stepForwardPosition(review)!;
        expect(third.problemId).toBe(303);
        expect(canGoForward(review)).toBe(false);

        // Stepping back preserves entry 1's open draft and entry 2's solved outcome
        expect(stepBackPosition(review)?.problemId).toBe(202);
        expect(stepBackPosition(review)?.problemId).toBe(101);
        expect(entryStatusCategory(first)).toBe("in_progress");
        expect(entryDetailSubtitle(first)).toBe("Draft saved · Used a hint");
        expect(entryStatusCategory(second)).toBe("solved");
        expect(summarizeSessionEntries(review.entries)).toMatchObject({
            total: 3,
            solved: 1,
            inProgress: 1,
            unanswered: 1,
        });

        // startProblemId positions directly on the requested due item
        const targeted = createVirtualReviewSession([101, 202, 303], { startProblemId: 202 });
        expect(getCurrentEntry(targeted)?.problemId).toBe(202);

        // Single-problem retry detour keeps back header + Return button
        const detour: TransientOverlay = {
            kind: "retry",
            problemId: 101,
            canonicalId: 101,
            scratchKey: "single",
            backLabel: "Back to Practice",
            state: makeOverlayAttemptState(),
        };
        expect(deriveOverlayHeader(detour, () => {})?.backLabel).toBe("Back to Practice");
        expect(deriveNextButtonLabel(detour)).toBe("Return");
    });

    test("virtual review session persists across switches/navigation and reconciles with updated due queue", () => {
        const mem = new Map<string, string>();
        const storage = {
            getItem: (k: string) => mem.get(k) ?? null,
            setItem: (k: string, v: string) => {
                mem.set(k, v);
            },
            removeItem: (k: string) => {
                mem.delete(k);
            },
        };

        const review = createVirtualReviewSession([101, 202, 303]);
        const first = getCurrentEntry(review)!;
        flushStageDraft(
            { overlay: null, session: review, entry: first, store: null },
            { draftAnswer: "42", selectedChoice: null, eliminatedChoices: [], elapsedMs: 5000, hintsUsed: 0 },
            true,
        );
        stepForwardPosition(review); // position 2 (problem 202)
        finalizeStageAttempt(
            { overlay: null, session: review, entry: getCurrentEntry(review)!, store: null },
            { status: "solved", correct: true, gaveUp: false, elapsedMs: 7000, hintsUsed: 0 },
        );

        saveVirtualReviewSnapshot(
            "user-1",
            {
                active: false,
                completed: false,
                currentPosition: review.currentPosition,
                entries: review.entries,
            },
            storage,
        );

        const loaded = loadVirtualReviewSnapshot("user-1", storage)!;
        expect(loaded.active).toBe(false);
        expect(loaded.completed).toBe(false);
        expect(loaded.session.currentPosition).toBe(2);
        expect(loaded.session.entries[0]!.draftAnswer).toBe("42");
        expect(loaded.session.entries[1]!.status).toBe("solved");

        // Reconcile when 303 was graduated elsewhere, 101 still has a draft, 202 is already solved, and 404 is newly due
        syncVirtualReviewSessionWithDue(loaded.session, [101, 404], (id) => `Problem #${id}`);
        expect(loaded.session.entries.map((e) => e.problemId)).toEqual([101, 202, 404]);
        expect(loaded.session.currentPosition).toBe(2);
    });

    test("shouldConfirmPracticeSkip only confirms after meaningful time or entered work", () => {
        const clean = {
            elapsedMs: 0,
            hasDraftOrChoice: false,
            eliminatedCount: 0,
            triesUsed: 0,
            hintsUsed: 0,
            hasScratchInk: false,
        };
        expect(shouldConfirmPracticeSkip(clean)).toBe(false);
        expect(shouldConfirmPracticeSkip({ ...clean, elapsedMs: SKIP_CONFIRM_MIN_ELAPSED_MS - 1 })).toBe(false);
        expect(shouldConfirmPracticeSkip({ ...clean, elapsedMs: SKIP_CONFIRM_MIN_ELAPSED_MS })).toBe(true);
        expect(shouldConfirmPracticeSkip({ ...clean, hasDraftOrChoice: true })).toBe(true);
        expect(shouldConfirmPracticeSkip({ ...clean, eliminatedCount: 1 })).toBe(true);
        expect(shouldConfirmPracticeSkip({ ...clean, triesUsed: 1 })).toBe(true);
        expect(shouldConfirmPracticeSkip({ ...clean, hintsUsed: 1 })).toBe(true);
        expect(shouldConfirmPracticeSkip({ ...clean, hasScratchInk: true })).toBe(true);
    });
});
