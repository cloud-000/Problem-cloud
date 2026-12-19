import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { Mastery } from "#lib/progress.js";
import type { PracticeSessionRow } from "#lib/sessions.js";
import type { TrainerDataSource } from "#lib/trainer-data-source.js";
import type { TargetPaceMode } from "#lib/pacing.js";
import { resolveSessionTargetPace } from "#lib/pacing.js";
import {
    canonicalProblemId,
    classifyAttempt,
    earnedMasteryFromAttempt,
    graduateRequeuedProblem,
} from "#lib/debrief.js";
import { segmentCount, segmentRange } from "#lib/segment-timing.js";
import {
    createPracticeHistoryEntry,
    type PracticeHistoryEntry,
} from "./practice-state";
import {
    applyTestOutcome,
    clearTestDraft,
    loadTestDraft,
    reconcileTestHistory,
    restoreTestDraft,
    type DraftStorage,
} from "./test-state";
import { invalidateCachedProblemRatings } from "./trainer-ratings";

export type TestInitResult =
    | { kind: "empty" }
    | {
          kind: "finished";
          history: PracticeHistoryEntry[];
          historyIndex: number;
      }
    | {
          kind: "active";
          history: PracticeHistoryEntry[];
          initialSegment: number;
          initialIndex: number;
      };

/**
 * Loads a test session's problems and prior submissions in parallel, reconciling
 * completed tests or restoring in-progress local drafts.
 */
export async function initializeTestSession(input: {
    session: Pick<PracticeSessionRow, "id" | "status">;
    testId: number | null;
    problemIds: number[] | null;
    isSegmented: boolean;
    segmentSize: number;
    trainerSource: Pick<
        TrainerDataSource,
        | "kind"
        | "getSessionHistory"
        | "getTestProblems"
        | "getProblemsByIds"
        | "finishSession"
    >;
    storage: DraftStorage | null;
    onErrorLog?: (label: string, err: unknown) => void;
}): Promise<TestInitResult> {
    const {
        session,
        testId,
        problemIds,
        isSegmented,
        segmentSize,
        trainerSource,
        storage,
    } = input;
    const logError =
        input.onErrorLog ??
        ((label: string, err: unknown) => console.error(label, err));

    if (testId == null && !problemIds?.length) {
        return { kind: "empty" };
    }

    const [graded, problems] = await Promise.all([
        trainerSource.getSessionHistory(),
        testId != null
            ? trainerSource.getTestProblems(testId)
            : trainerSource.getProblemsByIds(problemIds ?? []),
    ]);

    if (session.status === "ended" || graded.length > 0) {
        const history = reconcileTestHistory(problems, graded);
        invalidateCachedProblemRatings(
            history.map((entry) => entry.problem),
            graded
                .filter((entry) => !entry.skipped && entry.isCorrect !== null)
                .map((entry) => entry.problem.canonical_id ?? entry.problem.id),
            trainerSource.kind,
        );
        if (session.status !== "ended") {
            trainerSource
                .finishSession()
                .catch((e) => logError("Failed to reconcile test session:", e));
        }
        return {
            kind: "finished",
            history,
            historyIndex: history.length - 1,
        };
    }

    const history = problems.map((problem) =>
        createPracticeHistoryEntry({
            problem,
            source: "practice",
            progress: null,
        }),
    );

    const draft = loadTestDraft(storage, session.id);
    if (history.length === 0) {
        return { kind: "active", history, initialSegment: 0, initialIndex: -1 };
    }

    const place = restoreTestDraft(history, draft);
    if (isSegmented) {
        const maxSeg = Math.max(0, segmentCount(history.length, segmentSize) - 1);
        const initialSegment = Math.min(place.segmentIndex, maxSeg);
        const [segStart, segEnd] = segmentRange(
            initialSegment,
            segmentSize,
            history.length,
        );
        const initialIndex =
            place.historyIndex >= segStart && place.historyIndex < segEnd
                ? place.historyIndex
                : segStart;
        return { kind: "active", history, initialSegment, initialIndex };
    }

    return {
        kind: "active",
        history,
        initialSegment: 0,
        initialIndex: place.historyIndex,
    };
}

/**
 * Grades every entry in a test, records submissions, invalidates cached ratings
 * only after persistence succeeds, graduates clean solves, assigns earned
 * mastery, clears the local draft, and finishes the session.
 */
export async function executeTestSubmission(input: {
    history: PracticeHistoryEntry[];
    user: Pick<User, "id"> | null;
    sessionId: number | null;
    supabase: SupabaseClient<Database>;
    targetPaceMode: TargetPaceMode;
    targetPaceSeconds: number | null;
    trainerSource: Pick<
        TrainerDataSource,
        "kind" | "recordTestSubmissions" | "setMastery" | "finishSession"
    >;
    storage: DraftStorage | null;
    graduateProblem?: typeof graduateRequeuedProblem;
    onErrorLog?: (label: string, err: unknown) => void;
}): Promise<void> {
    const {
        history,
        user,
        sessionId,
        supabase,
        targetPaceMode,
        targetPaceSeconds,
        trainerSource,
        storage,
    } = input;
    if (!user || sessionId == null) return;

    const graduate = input.graduateProblem ?? graduateRequeuedProblem;
    const logError =
        input.onErrorLog ??
        ((label: string, err: unknown) => console.error(label, err));

    const rows = history.map((e) => {
        const outcome = applyTestOutcome(e);
        const target = resolveSessionTargetPace(
            e.problem,
            targetPaceMode,
            targetPaceSeconds,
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
                void graduate(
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
    invalidateCachedProblemRatings(
        history.map((entry) => entry.problem),
        gradedProblemIds,
        trainerSource.kind,
    );

    for (const row of rows) {
        const e = history.find((item) => item.problem.id === row.problemId);
        if (!e || e.skipped || e.correct === null || e.progress?.mastery) {
            continue;
        }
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
        const mastery: Mastery = earnedMasteryFromAttempt(cls);
        trainerSource
            .setMastery(e.problem.id, mastery)
            .catch((err) => logError("Failed to auto-assign mastery:", err));
    }

    clearTestDraft(storage, sessionId);
    trainerSource
        .finishSession()
        .catch((e) => logError("Failed to end test session:", e));
}
