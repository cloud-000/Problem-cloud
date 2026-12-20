import type { ProblemRow } from "#lib/library.js";
import type { PracticeAttempt } from "#lib/trainer.js";
import type {
    TrainerDataSource,
    TrainerSubmissionResult,
} from "#lib/trainer-data-source.js";
import type { ResponseKind } from "#lib/problem-response.js";
import {
    DEFAULT_REQUEUE_DAYS,
    classifyAttempt,
    type RequeueReason,
} from "#lib/debrief.js";
import { answersMatch } from "#lib/utils/answer-matcher.js";
import {
    hasTriedPracticeAnswer,
    practiceAnswerKey,
    type PracticeAnswerState,
    type PracticeHistoryEntry,
} from "./practice-state";
import {
    finalizeStageAttempt,
    formatGuessLabel,
    isStageAssisted,
    recordStageWrongTry,
    type StageContext,
} from "./practice-stage";

export type PracticeSubmitContext = {
    force: boolean;
    gradeImmediately: boolean;
    problem: ProblemRow | null;
    answerState: PracticeAnswerState;
    paused: boolean;
    isProblemMcq: boolean;
    responseKind: ResponseKind;
    hasAnswer: boolean;
    triesPerProblem: number;
    elapsedMs: number;
    hintLevel: number;
    hintsAvailable: boolean;
    hintLadderLength: number;
    activeTargetPaceSeconds: number | null;
    targetPaceMode: string;
    hasUser: boolean;
    trainerSource: Pick<TrainerDataSource, "kind" | "recordSubmission">;
    coachEnabled: boolean;
    currentSource: PracticeHistoryEntry["source"];
    currentSessionNumericId: number | null;
    stage: StageContext;
    submissionWrites: Map<number, Promise<TrainerSubmissionResult>>;
    attemptCount: number;
    onTriggerFeedback: (animate: boolean) => void;
    onDuplicateGuessToast: () => void;
    onFlashHint: () => void;
    onSubmissionPendingChange: (pending: boolean) => void;
    onPersistError: (message: string) => void;
    onAttemptFinalized: (input: {
        isCorrect: boolean | null;
        elapsedMs: number;
        hintsUsed: number;
        attempt: PracticeAttempt;
    }) => void;
    onRecordCoachConclusion: (
        submissionIdPromise: Promise<number | null>,
        canonicalId: number,
    ) => void;
    onInvalidateRatings: (canonicalIds: number[]) => void;
    onAdvanceOfflineShadow: (isCorrect: boolean) => void;
    onRefreshPlayerRating: (after: Promise<unknown>) => void;
    onGraduateReview: (canonicalId: number) => void;
    onScheduleRetry: (canonicalId: number, reason: RequeueReason, days: number) => void;
    onErrorLog?: (label: string, err: unknown) => void;
};

/**
 * Pure orchestration for checking / submitting a Practice answer:
 * validates duplicate guesses, handles multi-try retries, persists the
 * submission, updates session/overlay stage state, invalidates ratings, and
 * coordinates review graduation or retry scheduling.
 */
export async function executePracticeSubmit(
    ctx: PracticeSubmitContext,
): Promise<void> {
    if (!ctx.gradeImmediately) return;
    const { problem, answerState } = ctx;
    if (!problem || answerState.submitted || ctx.paused) return;
    if (ctx.isProblemMcq && answerState.selectedChoice == null) return;
    if (!ctx.isProblemMcq && !answerState.answer.trim()) return;

    const key = practiceAnswerKey(answerState, ctx.isProblemMcq);
    if (hasTriedPracticeAnswer(answerState.triedAnswers, key)) {
        ctx.onTriggerFeedback(true);
        ctx.onDuplicateGuessToast();
        return;
    }

    const gradeableKind =
        ctx.responseKind === "mcq" ||
        ctx.responseKind === "short_answer" ||
        ctx.responseKind === "unknown";
    const isCorrect =
        ctx.hasAnswer && gradeableKind
            ? ctx.isProblemMcq
                ? answerState.selectedChoice === problem.answer_index
                : answersMatch(
                      answerState.answer,
                      problem.choices?.[problem.answer_index ?? 0] ?? "",
                  )
            : null;

    // Multi-try: a graded wrong answer with tries still remaining stays open.
    if (
        !ctx.force &&
        isCorrect === false &&
        answerState.triesUsed + 1 < ctx.triesPerProblem
    ) {
        if (key != null) {
            answerState.triedAnswers = [...answerState.triedAnswers, key];
        }
        answerState.triesUsed += 1;
        recordStageWrongTry(ctx.stage, {
            triedAnswers: answerState.triedAnswers,
            guessLabel: formatGuessLabel(answerState, ctx.isProblemMcq),
            elapsedMs: ctx.elapsedMs,
        });
        ctx.onTriggerFeedback(true);
        if (ctx.hintsAvailable && ctx.hintLevel < ctx.hintLadderLength) {
            ctx.onFlashHint();
        }
        return;
    }

    const submittedCanonicalId = problem.canonical_id ?? problem.id;
    const submittedTargetMs =
        ctx.activeTargetPaceSeconds != null
            ? ctx.activeTargetPaceSeconds * 1000
            : null;
    const submittedHintsUsed = ctx.hintLevel;
    const isRetryOverlay = ctx.stage.overlay?.kind === "retry";
    const wasAssisted = Boolean(
        isStageAssisted(ctx.stage.overlay, ctx.stage.entry) ||
            submittedHintsUsed > 0,
    );

    let recorded: Promise<TrainerSubmissionResult> | null = null;
    if (
        ctx.hasUser ||
        ctx.trainerSource.kind === "offline" ||
        ctx.trainerSource.kind === "guest"
    ) {
        recorded = ctx.trainerSource.recordSubmission({
            problemId:
                ctx.trainerSource.kind === "guest"
                    ? submittedCanonicalId
                    : problem.id,
            selectedChoice: answerState.selectedChoice,
            answer: ctx.isProblemMcq ? null : answerState.answer,
            isCorrect,
            skipped: false,
            flagged: answerState.flagged,
            elapsedMs: ctx.elapsedMs,
            source: ctx.currentSource,
            sessionId: ctx.currentSessionNumericId,
            triesUsed: answerState.triesUsed,
            hintsUsed: submittedHintsUsed,
            targetMs: submittedTargetMs,
        });
        ctx.submissionWrites.set(problem.id, recorded);
        if (
            ctx.trainerSource.kind === "offline" ||
            ctx.trainerSource.kind === "guest"
        ) {
            ctx.onSubmissionPendingChange(true);
            try {
                await recorded;
            } catch (e) {
                ctx.submissionWrites.delete(problem.id);
                ctx.onPersistError(
                    `Could not save this answer on the device: ${(e as Error).message}`,
                );
                return;
            } finally {
                ctx.onSubmissionPendingChange(false);
            }
        }
    }

    answerState.submitted = true;
    answerState.correct = isCorrect;
    answerState.elapsedMs = ctx.elapsedMs;
    answerState.hintsUsed = submittedHintsUsed;
    answerState.attemptIndex = ctx.attemptCount;

    const attempt: PracticeAttempt = {
        problemId: problem.id,
        selectedChoice: answerState.selectedChoice,
        correct: isCorrect,
        elapsedMs: ctx.elapsedMs,
        skipped: false,
        flagged: answerState.flagged,
    };

    ctx.onAttemptFinalized({
        isCorrect,
        elapsedMs: ctx.elapsedMs,
        hintsUsed: submittedHintsUsed,
        attempt,
    });

    const submittedEntry = ctx.stage.entry;
    finalizeStageAttempt(ctx.stage, {
        status: isCorrect === false ? "incorrect" : "solved",
        correct: isCorrect,
        gaveUp: false,
        elapsedMs: ctx.elapsedMs,
        hintsUsed: submittedHintsUsed,
    });

    if (!recorded) return;

    if (ctx.coachEnabled) {
        ctx.onRecordCoachConclusion(
            recorded.then((result) => result.submissionId),
            submittedCanonicalId,
        );
    }

    const logError =
        ctx.onErrorLog ??
        ((label: string, err: unknown) => console.error(label, err));

    void recorded
        .then((result) => {
            if (submittedEntry && result.submissionId != null) {
                submittedEntry.submissionId = result.submissionId;
                void ctx.stage.store?.updateEntry(submittedEntry.id, {
                    submissionId: result.submissionId,
                });
            }
            if (isCorrect !== null && result.submissionId != null) {
                ctx.onInvalidateRatings([submittedCanonicalId]);
            }
            if (ctx.trainerSource.kind === "offline" && isCorrect !== null) {
                ctx.onAdvanceOfflineShadow(isCorrect);
            }
        })
        .catch((e) => logError("Failed to apply submission rating:", e));

    if (isCorrect !== null) {
        ctx.onRefreshPlayerRating(recorded);
    }

    if (ctx.hasUser && ctx.trainerSource.kind === "online") {
        const cls = classifyAttempt(
            {
                isCorrect,
                skipped: false,
                elapsedMs: ctx.elapsedMs,
                hintsUsed: submittedHintsUsed,
                triesUsed: answerState.triesUsed,
                targetMs: submittedTargetMs,
            },
            problem,
        );
        const cleanFirstTry =
            isCorrect === true && answerState.triesUsed === 0 && !wasAssisted;
        const shouldGraduate =
            cleanFirstTry &&
            (isRetryOverlay ||
                ctx.targetPaceMode === "off" ||
                cls.shouldAutoGraduate);
        if (shouldGraduate) {
            ctx.onGraduateReview(submittedCanonicalId);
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
            ctx.onScheduleRetry(submittedCanonicalId, reason, DEFAULT_REQUEUE_DAYS);
        }
    }
}
