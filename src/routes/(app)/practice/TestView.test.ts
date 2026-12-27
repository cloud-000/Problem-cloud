import { describe, expect, mock, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { ProblemRow } from "#lib/library.js";
import type { SessionHistoryEntry } from "#lib/sessions.js";
import { createPracticeHistoryEntry } from "./practice-state";
import { executeTestSubmission, initializeTestSession } from "./test-runner";

const embeddedRating = Object.freeze({ rating: 1325, rd: 70, attempts: 12 });

describe("TestView test initialization", () => {
    for (const submitted of [false, true]) {
        test(`starts both reads together and preserves history mapping (submitted: ${submitted})`, async () => {
            const submissions = Promise.withResolvers<SessionHistoryEntry[]>();
            const problems = Promise.withResolvers<ProblemRow[]>();
            const trainerSource = {
                kind: "online" as const,
                getSessionHistory: mock(() => submissions.promise),
                getTestProblems: mock((_id: number) => problems.promise),
                getProblemsByIds: mock(async () => [] as ProblemRow[]),
                finishSession: mock(async () => {}),
            };

            const initialization = initializeTestSession({
                session: { id: 3, status: "active" },
                testId: 11,
                problemIds: null,
                isSegmented: false,
                segmentSize: 0,
                trainerSource,
                storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                onErrorLog: () => {},
            });

            expect(trainerSource.getSessionHistory).toHaveBeenCalledTimes(1);
            expect(trainerSource.getTestProblems).toHaveBeenCalledWith(11);

            const rows = [
                { id: 7, canonical_id: 70, rating: embeddedRating },
                { id: 8, canonical_id: null, rating: embeddedRating },
            ] as ProblemRow[];
            problems.resolve(rows);
            await problems.promise;

            const graded: SessionHistoryEntry[] = submitted
                ? [
                      {
                          problem: { id: 70 } as ProblemRow,
                          progress: null,
                          isCorrect: true,
                          skipped: false,
                          flagged: false,
                          elapsedMs: 123,
                          selectedChoice: 0,
                          answer: "",
                          source: "practice",
                      },
                  ]
                : [];
            submissions.resolve(graded);
            const result = await initialization;

            expect(result.kind).toBe(submitted ? "finished" : "active");
            if (result.kind === "empty") throw new Error("unexpected empty result");

            expect(result.history).toMatchObject([
                {
                    problem: { id: 7, canonical_id: 70 },
                    submitted,
                    correct: submitted ? true : null,
                    source: "practice",
                },
                {
                    problem: { id: 8 },
                    submitted: false,
                    correct: null,
                    source: submitted ? "test" : "practice",
                },
            ]);
            expect(result.history.map((entry) => entry.problem.id)).toEqual([7, 8]);
            if (result.kind === "finished") {
                expect(result.historyIndex).toBe(1);
                expect(result.history[0]).toMatchObject({
                    correct: true,
                    selectedChoice: 0,
                    elapsedMs: 123,
                });
                expect(result.history[1].skipped).toBe(true);
            } else {
                expect(result.initialIndex).toBe(0);
            }
            expect(result.history[0].problem.rating).toBe(submitted ? undefined : embeddedRating);
            expect(result.history[1].problem.rating).toBe(embeddedRating);
            expect(trainerSource.finishSession).toHaveBeenCalledTimes(submitted ? 1 : 0);
        });
    }
});

describe("TestView test submission ratings", () => {
    for (const outcome of ["saved", "save-failed", "session-end-failed"]) {
        const succeeds = outcome !== "save-failed";
        test(`invalidates graded test ratings only after persistence (${outcome})`, async () => {
            const pending = Promise.withResolvers<void>();
            const history = ["10", "11", "", "proof"].map((answer, index) =>
                createPracticeHistoryEntry({
                    problem: {
                        id: index + 1,
                        rating: embeddedRating,
                        choices: ["10"],
                        answer_index: 0,
                        response_kind: index === 3 ? "proof" : "short_answer",
                        answer_status: "known",
                    } as ProblemRow,
                    source: "practice",
                    progress: null,
                    answer,
                }),
            );

            const saving = executeTestSubmission({
                history,
                user: { id: "user-1" },
                sessionId: 3,
                supabase: null as unknown as SupabaseClient<Database>,
                targetPaceMode: "auto",
                targetPaceSeconds: null,
                trainerSource: {
                    kind: "online",
                    recordTestSubmissions: () => pending.promise,
                    finishSession: async () => {
                        if (outcome === "session-end-failed") {
                            throw new Error("session end unavailable");
                        }
                    },
                },
                storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
                graduateProblem: mock(async () => false),
                scheduleRetries: mock(async () => []),
                onErrorLog: () => {},
            }).catch(() => {});

            expect(history.map((entry) => entry.problem.rating)).toEqual(Array(4).fill(embeddedRating));
            if (succeeds) pending.resolve();
            else pending.reject(new Error("database unavailable"));
            await saving;
            expect(history.map((entry) => entry.problem.rating)).toEqual([
                succeeds ? undefined : embeddedRating,
                succeeds ? undefined : embeddedRating,
                embeddedRating,
                embeddedRating,
            ]);
        });
    }

    test("auto-queues missed and skipped problems for 5d, graduates clean solves, and does not auto-queue slow solves", async () => {
        const graduateProblem = mock(async () => true);
        const scheduleRetries = mock(async () => []);
        const history = [
            // #1: fast clean solve (should graduate)
            createPracticeHistoryEntry({
                problem: {
                    id: 1,
                    n: 0,
                    choices: ["10"],
                    answer_index: 0,
                    response_kind: "short_answer",
                    answer_status: "known",
                } as ProblemRow,
                source: "practice",
                progress: null,
                answer: "10",
                elapsedMs: 60_000,
            }),
            // #2: missed (should auto-queue 5d)
            createPracticeHistoryEntry({
                problem: {
                    id: 2,
                    n: 1,
                    choices: ["10"],
                    answer_index: 0,
                    response_kind: "short_answer",
                    answer_status: "known",
                } as ProblemRow,
                source: "practice",
                progress: null,
                answer: "11",
                elapsedMs: 60_000,
            }),
            // #3: skipped (should auto-queue 5d)
            createPracticeHistoryEntry({
                problem: {
                    id: 3,
                    n: 2,
                    choices: ["10"],
                    answer_index: 0,
                    response_kind: "short_answer",
                    answer_status: "known",
                } as ProblemRow,
                source: "practice",
                progress: null,
                answer: "",
                elapsedMs: 60_000,
            }),
            // #4: slow correct solve (should neither graduate nor auto-queue)
            createPracticeHistoryEntry({
                problem: {
                    id: 4,
                    n: 3,
                    choices: ["10"],
                    answer_index: 0,
                    response_kind: "short_answer",
                    answer_status: "known",
                } as ProblemRow,
                source: "practice",
                progress: null,
                answer: "10",
                elapsedMs: 900_000,
            }),
        ];

        await executeTestSubmission({
            history,
            user: { id: "user-1" },
            sessionId: 9,
            supabase: null as unknown as SupabaseClient<Database>,
            targetPaceMode: "custom",
            targetPaceSeconds: 300,
            trainerSource: {
                kind: "online",
                recordTestSubmissions: async () => {},
                finishSession: async () => {},
            },
            storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
            graduateProblem,
            scheduleRetries,
            onErrorLog: () => {},
        });

        expect(graduateProblem).toHaveBeenCalledTimes(1);
        expect(graduateProblem.mock.calls[0]?.slice(1)).toEqual(["user-1", 1]);
        expect(scheduleRetries).toHaveBeenCalledTimes(1);
        expect(scheduleRetries.mock.calls[0]?.slice(1)).toEqual([
            "user-1",
            [
                { problemId: 2, reason: "missed" },
                { problemId: 3, reason: "skipped" },
            ],
            5,
        ]);
    });

    test("never auto-queues missed or skipped non-standalone problems into the 1-by-1 re-solve queue", async () => {
        const graduateProblem = mock(async () => true);
        const scheduleRetries = mock(async () => []);
        const history = [
            // #1: missed non-standalone relay problem -> must NOT be auto-queued
            createPracticeHistoryEntry({
                problem: {
                    id: 11,
                    n: 0,
                    choices: ["10"],
                    answer_index: 0,
                    response_kind: "short_answer",
                    answer_status: "known",
                    standalone: false,
                    coupling_kind: "relay",
                    bundle_key: "R1",
                } as ProblemRow,
                source: "practice",
                progress: null,
                answer: "99",
                elapsedMs: 60_000,
            }),
            // #2: skipped non-standalone shared_context problem -> must NOT be auto-queued
            createPracticeHistoryEntry({
                problem: {
                    id: 12,
                    n: 1,
                    choices: ["10"],
                    answer_index: 0,
                    response_kind: "short_answer",
                    answer_status: "known",
                    standalone: false,
                    coupling_kind: "shared_context",
                    bundle_key: "S1",
                } as ProblemRow,
                source: "practice",
                progress: null,
                answer: "",
                elapsedMs: 60_000,
            }),
            // #3: missed standalone problem -> MUST still be auto-queued
            createPracticeHistoryEntry({
                problem: {
                    id: 13,
                    n: 2,
                    choices: ["10"],
                    answer_index: 0,
                    response_kind: "short_answer",
                    answer_status: "known",
                    standalone: true,
                } as ProblemRow,
                source: "practice",
                progress: null,
                answer: "99",
                elapsedMs: 60_000,
            }),
        ];

        await executeTestSubmission({
            history,
            user: { id: "user-1" },
            sessionId: 10,
            supabase: null as unknown as SupabaseClient<Database>,
            targetPaceMode: "custom",
            targetPaceSeconds: 300,
            trainerSource: {
                kind: "online",
                recordTestSubmissions: async () => {},
                finishSession: async () => {},
            },
            storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
            graduateProblem,
            scheduleRetries,
            onErrorLog: () => {},
        });

        expect(scheduleRetries).toHaveBeenCalledTimes(1);
        expect(scheduleRetries.mock.calls[0]?.slice(1)).toEqual([
            "user-1",
            [{ problemId: 13, reason: "missed" }],
            5,
        ]);
    });
});
