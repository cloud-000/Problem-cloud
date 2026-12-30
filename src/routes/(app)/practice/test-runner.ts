import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { PracticeSessionRow } from "#lib/sessions.js";
import type { TrainerDataSource } from "#lib/trainer-data-source.js";
import type { TargetPaceMode } from "#lib/pacing.js";
import { clampElapsedMs, resolveSessionTargetPace } from "#lib/pacing.js";
import {
    DEFAULT_REQUEUE_DAYS,
    canonicalProblemId,
    classifyAttempt,
    graduateMultipleRequeuedProblems,
    graduateRequeuedProblem,
    scheduleMultipleRetries,
    type RequeueReason,
} from "#lib/debrief.js";
import { segmentCount, segmentRange } from "#lib/segment-timing.js";
import { orderBundleProblems, type TestContextBlock } from "#lib/test-bundles.js";
import { createPracticeHistoryEntry, type PracticeHistoryEntry } from "./practice-state";
import {
    applyTestOutcome,
    clearTestDraft,
    isUnattemptedTestEntry,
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
          contextBlocks: TestContextBlock[];
      }
    | {
          kind: "active";
          history: PracticeHistoryEntry[];
          initialSegment: number;
          initialIndex: number;
          contextBlocks: TestContextBlock[];
      };

/**
 * Loads a test session's problems, context blocks, and prior submissions in
 * parallel, reconciling completed tests or restoring in-progress local drafts.
 * When `bundleKey` is set on a test session, filters to that linked bundle in
 * solve order (anchor-first for relays).
 */
export async function initializeTestSession(input: {
    session: Pick<PracticeSessionRow, "id" | "status">;
    testId: number | null;
    bundleKey?: string | null;
    problemIds: number[] | null;
    isSegmented: boolean;
    segmentSize: number;
    trainerSource: Pick<
        TrainerDataSource,
        "kind" | "getSessionHistory" | "getTestProblems" | "getProblemsByIds" | "finishSession"
    > &
        Partial<Pick<TrainerDataSource, "getTestContextBlocks">>;
    storage: DraftStorage | null;
    onErrorLog?: (label: string, err: unknown) => void;
}): Promise<TestInitResult> {
    const { session, testId, bundleKey, problemIds, isSegmented, segmentSize, trainerSource, storage } = input;
    const logError = input.onErrorLog ?? ((label: string, err: unknown) => console.error(label, err));

    if (testId == null && !problemIds?.length) {
        return { kind: "empty" };
    }

    const [graded, rawProblems, contextBlocks] = await Promise.all([
        trainerSource.getSessionHistory(),
        testId != null ? trainerSource.getTestProblems(testId) : trainerSource.getProblemsByIds(problemIds ?? []),
        testId != null && trainerSource.getTestContextBlocks
            ? trainerSource.getTestContextBlocks(testId).catch((e) => {
                  logError("Failed to load test context blocks:", e);
                  return [] as TestContextBlock[];
              })
            : Promise.resolve([] as TestContextBlock[]),
    ]);

    const normalizedBundleKey = bundleKey?.trim() || null;
    const problems =
        testId != null && normalizedBundleKey ? orderBundleProblems(rawProblems, normalizedBundleKey) : rawProblems;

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
            trainerSource.finishSession().catch((e) => logError("Failed to reconcile test session:", e));
        }
        return {
            kind: "finished",
            history,
            historyIndex: history.length - 1,
            contextBlocks,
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
        return { kind: "active", history, initialSegment: 0, initialIndex: -1, contextBlocks };
    }

    const place = restoreTestDraft(history, draft);
    if (isSegmented) {
        const maxSeg = Math.max(0, segmentCount(history.length, segmentSize) - 1);
        const initialSegment = Math.min(place.segmentIndex, maxSeg);
        const [segStart, segEnd] = segmentRange(initialSegment, segmentSize, history.length);
        const initialIndex =
            place.historyIndex >= segStart && place.historyIndex < segEnd ? place.historyIndex : segStart;
        return { kind: "active", history, initialSegment, initialIndex, contextBlocks };
    }

    return {
        kind: "active",
        history,
        initialSegment: 0,
        initialIndex: place.historyIndex,
        contextBlocks,
    };
}

/**
 * Grades every entry in a test, records submissions, invalidates cached ratings
 * only after persistence succeeds, graduates clean solves, auto-queues misses
 * and skips for blind re-solve (5d default), clears the local draft, and
 * finishes the session.
 */
export async function executeTestSubmission(input: {
    history: PracticeHistoryEntry[];
    user: Pick<User, "id"> | null;
    sessionId: number | null;
    supabase: SupabaseClient<Database>;
    targetPaceMode: TargetPaceMode;
    targetPaceSeconds: number | null;
    trainerSource: Pick<TrainerDataSource, "kind" | "recordTestSubmissions" | "finishSession">;
    storage: DraftStorage | null;
    graduateProblem?: typeof graduateRequeuedProblem;
    scheduleRetries?: typeof scheduleMultipleRetries;
    onErrorLog?: (label: string, err: unknown) => void;
}): Promise<void> {
    const { history, user, sessionId, supabase, targetPaceMode, targetPaceSeconds, trainerSource, storage } = input;
    if (sessionId == null) return;
    if (trainerSource.kind === "online" && !user) return;

    const graduate = input.graduateProblem ?? graduateRequeuedProblem;
    const scheduleBatch = input.scheduleRetries ?? scheduleMultipleRetries;
    const logError = input.onErrorLog ?? ((label: string, err: unknown) => console.error(label, err));

    const rows: Array<{
        problemId: number;
        selectedChoice: number | null;
        answer: string | null;
        isCorrect: boolean | null;
        skipped: boolean;
        flagged: boolean;
        elapsedMs: number;
        triesUsed: number;
        hintsUsed: number;
        targetMs: number | null;
    }> = [];

    for (const e of history) {
        const outcome = applyTestOutcome(e);
        // Never-viewed problems (0s with no response/draft) stay unattempted:
        // do not log them as Skipped submissions or flood the Re-solve queue.
        if (isUnattemptedTestEntry(e)) continue;
        const target = resolveSessionTargetPace(e.problem, targetPaceMode, targetPaceSeconds);
        rows.push({
            problemId: e.problem.id,
            selectedChoice: e.selectedChoice,
            answer: e.answer.trim() ? e.answer : null,
            isCorrect: outcome.correct,
            skipped: outcome.skipped,
            flagged: e.flagged,
            elapsedMs: clampElapsedMs(e.elapsedMs),
            triesUsed: 0,
            hintsUsed: 0,
            targetMs: target ? target.seconds * 1000 : null,
        });
    }

    const gradedProblemIds = history
        .filter((entry) => !entry.skipped && entry.correct !== null)
        .map((entry) => entry.problem.canonical_id ?? entry.problem.id);

    if (rows.length > 0) {
        await trainerSource.recordTestSubmissions(rows);
    }
    invalidateCachedProblemRatings(
        history.map((entry) => entry.problem),
        gradedProblemIds,
        trainerSource.kind,
    );

    if (trainerSource.kind === "online" && user) {
        const toGraduate: number[] = [];
        const toQueue: { problemId: number; reason: RequeueReason }[] = [];
        const historyById = new Map(history.map((e) => [e.problem.id, e]));
        for (const row of rows) {
            const entry = historyById.get(row.problemId);
            if (!entry) continue;
            const cid = canonicalProblemId(entry.problem);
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
                toGraduate.push(cid);
            } else if (cls.shouldAutoQueue && entry.problem.standalone !== false) {
                toQueue.push({
                    problemId: cid,
                    reason: cls.isMissed ? "missed" : "skipped",
                });
            }
        }
        if (toGraduate.length > 0) {
            if (input.graduateProblem) {
                for (const cid of toGraduate) {
                    void graduate(supabase, user.id, cid).catch(() => undefined);
                }
            } else {
                void graduateMultipleRequeuedProblems(supabase, user.id, toGraduate).catch(() => undefined);
            }
        }
        if (toQueue.length > 0) {
            void scheduleBatch(supabase, user.id, toQueue, DEFAULT_REQUEUE_DAYS).catch((err) =>
                logError("Failed to auto-queue test misses:", err),
            );
        }
    }

    clearTestDraft(storage, sessionId);
    await trainerSource.finishSession().catch((e) => logError("Failed to end test session:", e));
}
