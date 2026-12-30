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
});
