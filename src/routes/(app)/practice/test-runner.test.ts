import { describe, expect, test } from "bun:test";
import type { ProblemRow } from "#lib/library.js";
import { createPracticeHistoryEntry } from "./practice-state";
import { executeTestSubmission } from "./test-runner";
import { testDraftKey, type DraftStorage } from "./test-state";

function memoryStorage(): DraftStorage & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
        data,
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => {
            data.set(key, value);
        },
        removeItem: (key) => {
            data.delete(key);
        },
    };
}

function makeProblem(id: number, answer: string): ProblemRow {
    return {
        id,
        canonical_id: null,
        sync_key: null,
        test_id: 501,
        n: 0,
        statement: "Compute 1 + 1.",
        topic: "A",
        choices: [answer],
        answer_index: 0,
        answer_status: "known",
        official_solutions: null,
        verified: true,
        is_computational: true,
        response_kind: "short_answer",
        aops_id: null,
        tags: null,
        quality: null,
        notes: null,
        source_links: null,
        standalone: true,
        coupling_kind: null,
        bundle_key: null,
        built_at: "2026-01-01T00:00:00.000Z",
        tests: null,
        progress: null,
        rating: null,
    };
}

describe("executeTestSubmission for guest and offline tests", () => {
    for (const kind of ["guest", "offline"] as const) {
        test(`grades, persists, clears draft, and finishes without a signed-in user (${kind})`, async () => {
            const storage = memoryStorage();
            const sessionId = kind === "offline" ? -1 : 7;
            storage.setItem(testDraftKey(sessionId), JSON.stringify({ historyIndex: 0, segmentIndex: 0, answers: [] }));

            const recorded: unknown[] = [];
            let finished = false;
            let graduated = false;
            let scheduled = false;

            const entry = createPracticeHistoryEntry({
                problem: makeProblem(101, "2"),
                source: "practice",
                progress: null,
                answer: "2",
                elapsedMs: 15_000,
            });

            await executeTestSubmission({
                history: [entry],
                user: null,
                sessionId,
                supabase: {} as never,
                targetPaceMode: "auto",
                targetPaceSeconds: null,
                trainerSource: {
                    kind,
                    async recordTestSubmissions(inputs) {
                        recorded.push(...inputs);
                    },
                    async finishSession() {
                        finished = true;
                    },
                },
                storage,
                graduateProblem: async () => {
                    graduated = true;
                    return true;
                },
                scheduleRetries: async () => {
                    scheduled = true;
                    return [];
                },
            });

            expect(entry.submitted).toBe(true);
            expect(entry.correct).toBe(true);
            expect(recorded).toHaveLength(1);
            expect(finished).toBe(true);
            expect(storage.getItem(testDraftKey(sessionId))).toBeNull();
            // Never calls online Supabase debrief helpers for guest or offline runs.
            expect(graduated).toBe(false);
            expect(scheduled).toBe(false);
        });
    }

    test("batches online requeue graduation into a single UPDATE with deduplicated canonical IDs", async () => {
        const storage = memoryStorage();
        const inCalls: Array<{ column: string; values: unknown[] }> = [];
        let updateCount = 0;

        const query = {
            update() {
                updateCount += 1;
                return query;
            },
            eq: () => query,
            not: () => query,
            in(column: string, values: unknown[]) {
                inCalls.push({ column, values });
                return query;
            },
            select: () => Promise.resolve({ data: [{ problem_id: 201 }, { problem_id: 202 }], error: null }),
        };
        const supabase = { from: () => query } as never;

        const p1 = makeProblem(201, "2");
        const p2 = makeProblem(202, "3");
        const p2Alias = { ...makeProblem(302, "3"), canonical_id: 202 };

        const h1 = createPracticeHistoryEntry({
            problem: p1,
            source: "practice",
            progress: null,
            answer: "2",
            elapsedMs: 10_000,
        });
        const h2 = createPracticeHistoryEntry({
            problem: p2,
            source: "practice",
            progress: null,
            answer: "3",
            elapsedMs: 10_000,
        });
        const h3 = createPracticeHistoryEntry({
            problem: p2Alias,
            source: "practice",
            progress: null,
            answer: "3",
            elapsedMs: 10_000,
        });

        await executeTestSubmission({
            history: [h1, h2, h3],
            user: { id: "user-1" } as never,
            sessionId: 99,
            supabase,
            targetPaceMode: "auto",
            targetPaceSeconds: null,
            trainerSource: {
                kind: "online",
                async recordTestSubmissions() {},
                async finishSession() {},
            },
            storage,
            scheduleRetries: async () => [],
        });

        expect(updateCount).toBe(1);
        expect(inCalls).toEqual([{ column: "problem_id", values: [201, 202] }]);
    });
});
