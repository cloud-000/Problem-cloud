import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import type { ProblemRow } from "#lib/library.js";
import type { SessionHistoryEntry } from "#lib/sessions.js";
import {
    createPracticeHistoryEntry,
    type PracticeHistoryEntry,
} from "./practice-state";
import {
    applyTestOutcome,
    loadTestDraft,
    reconcileTestHistory,
    restoreTestDraft,
} from "./test-state";
import { resolveSessionTargetPace } from "#lib/pacing.js";
import {
    canonicalProblemId,
    classifyAttempt,
    earnedMasteryFromAttempt,
} from "#lib/debrief.js";

const component = readFileSync(new URL("./TestView.svelte", import.meta.url), "utf8");
const script = component.slice(component.indexOf(">") + 1, component.indexOf("</script>"));
const ast = ts.createSourceFile("TestView.ts", script, ts.ScriptTarget.Latest, true);

function componentFunction(name: string) {
    const handler = ast.statements.find(
        (node): node is ts.FunctionDeclaration =>
            ts.isFunctionDeclaration(node) && node.name?.text === name,
    );
    if (!handler) throw new Error(`TestView ${name} handler not found`);
    return ts.transpile(handler.getText(ast), { target: ts.ScriptTarget.ESNext });
}

const embeddedRating = Object.freeze({ rating: 1325, rd: 70, attempts: 12 });

describe("TestView test initialization", () => {
    for (const submitted of [false, true]) {
        test(`starts both reads together and preserves history mapping (submitted: ${submitted})`, async () => {
            const submissions = Promise.withResolvers<SessionHistoryEntry[]>();
            const problems = Promise.withResolvers<ProblemRow[]>();
            const trainerSource = {
                kind: "online",
                getSessionHistory: mock(() => submissions.promise),
                getTestProblems: mock((_id: number) => problems.promise),
                finishSession: mock(async () => {}),
            };
            const bindings = {
                trainerSource,
                createPracticeHistoryEntry,
                reconcileTestHistory,
                loadStoredTestDraft: loadTestDraft,
                restoreTestDraft,
                localStorage: { getItem: () => null },
            };
            const view = new Function(
                ...Object.keys(bindings),
                `
                let loading, problem, error, history = [], historyIndex = -1, testFinished = false;
                const settingsForm = { testId: 11 }, isSegmented = false;
                const restore = (index) => { historyIndex = index; };
                ${componentFunction("invalidateProblemRatings")}
                ${componentFunction("initTest")}
                return {
                    init: () => initTest({ id: 3, status: "active" }),
                    state: () => ({ loading, error, history, historyIndex, testFinished }),
                };
            `,
            )(...Object.values(bindings)) as {
                init(): Promise<void>;
                state(): {
                    loading: boolean;
                    error?: string;
                    history: PracticeHistoryEntry[];
                    historyIndex: number;
                    testFinished: boolean;
                };
            };
            const initialization = view.init();
            expect(trainerSource.getSessionHistory).toHaveBeenCalledTimes(1);
            expect(trainerSource.getTestProblems).toHaveBeenCalledWith(11);
            const rows = [
                { id: 7, canonical_id: 70, rating: embeddedRating },
                { id: 8, canonical_id: null, rating: embeddedRating },
            ] as ProblemRow[];
            problems.resolve(rows);
            await problems.promise;
            expect(view.state().history).toEqual([]);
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
            await initialization;
            expect(view.state()).toMatchObject({ loading: false, testFinished: submitted });
            expect(view.state().error).toBeUndefined();
            expect(view.state().history).toMatchObject([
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
            expect(view.state().historyIndex).toBe(submitted ? 1 : 0);
            expect(view.state().history.map((entry) => entry.problem.id)).toEqual([7, 8]);
            if (submitted) {
                expect(view.state().history[0]).toMatchObject({
                    correct: true,
                    selectedChoice: 0,
                    elapsedMs: 123,
                });
                expect(view.state().history[1].skipped).toBe(true);
            }
            expect(view.state().history[0].problem.rating).toBe(
                submitted ? undefined : embeddedRating,
            );
            expect(view.state().history[1].problem.rating).toBe(embeddedRating);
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
            const bindings = {
                history,
                trainerSource: {
                    kind: "online",
                    recordTestSubmissions: () => pending.promise,
                    setMastery: async () => {},
                    finishSession: async () => {
                        if (outcome === "session-end-failed") {
                            throw new Error("session end unavailable");
                        }
                    },
                },
                applyTestOutcome,
                resolveSessionTargetPace,
                classifyAttempt,
                earnedMasteryFromAttempt,
                canonicalProblemId,
                graduateRequeuedProblem: mock(async () => false),
                supabase: null,
                settingsForm: { targetPaceMode: "auto", targetPaceSeconds: null },
                clearStoredTestDraft: () => {},
                localStorage: {},
                commitCurrent: () => {},
                console: { error: mock(() => {}) },
            };
            const submit = new Function(
                ...Object.keys(bindings),
                `
                const behavior = { gradeImmediately: false }, user = {}, currentSessionId = 3;
                let testFinished = false, submittingTest = false, error, problem = history[0].problem;
                ${componentFunction("invalidateProblemRatings")}
                ${componentFunction("submitTest")}
                return submitTest;
            `,
            )(...Object.values(bindings)) as () => Promise<void>;
            const saving = submit();
            expect(history.map((entry) => entry.problem.rating)).toEqual(
                Array(4).fill(embeddedRating),
            );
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
});
