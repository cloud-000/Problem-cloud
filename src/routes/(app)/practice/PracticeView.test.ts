import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import type { ProblemRating, ProblemRow } from "#lib/library.js";
import type { TrainerSubmissionResult } from "#lib/trainer-data-source.js";
import { answersMatch } from "#lib/utils/answer-matcher.js";
import {
    createPracticeAnswerState,
    createPracticeHistoryEntry,
    hasTriedPracticeAnswer,
    practiceAnswerKey,
} from "./practice-state";
import { classifyAttempt } from "#lib/debrief.js";
import { createBlankWorkspace, finalizeAttempt } from "#lib/practice/workspace.js";

// Execute the component's actual handler with its surrounding services supplied
// by the test. This covers early-return ordering and try accounting without
// mounting the trainer's unrelated auth, whiteboard, and Coach surfaces.
const component = readFileSync(new URL("./PracticeView.svelte", import.meta.url), "utf8");
const script = component.slice(component.indexOf(">") + 1, component.indexOf("</script>"));
const ast = ts.createSourceFile("PracticeView.ts", script, ts.ScriptTarget.Latest, true);
function componentFunction(name: string) {
    const handler = ast.statements.find((node): node is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(node) && node.name?.text === name,
    );
    if (!handler) throw new Error(`PracticeView ${name} handler not found`);
    return ts.transpile(handler.getText(ast), { target: ts.ScriptTarget.ESNext });
}
const handlerJs = componentFunction("submitAnswer");

function setup(isProblemMcq = false, options: {
    rating?: ProblemRating | null;
    kind?: "online" | "offline" | "guest";
    hasAnswer?: boolean;
    hints?: number;
    assisted?: boolean;
    persistence?: Promise<TrainerSubmissionResult>;
} = {}) {
    const answerState = createPracticeAnswerState();
    const recordSubmission = mock(async (_input: {
        isCorrect: boolean | null;
        triesUsed: number;
        answer: string | null;
    }) => options.persistence ?? { submissionId: 1, operationId: null });
    const warning = mock(() => {});
    const trigger = mock(() => {});
    const problem = {
        id: 7,
        choices: isProblemMcq ? ["A", "B"] : ["10"],
        answer_index: isProblemMcq ? 1 : 0,
        rating: options.rating ?? null,
    } as ProblemRow;
    const history = [createPracticeHistoryEntry({ problem, source: "practice", progress: null })];
    const problemCache = new Map<number, { problem: ProblemRow; progress: null }>([
        [problem.id, { problem, progress: null }],
    ]);
    const workspace = createBlankWorkspace(1000);
    const currentAttempt = {
        id: "att-1",
        problemId: problem.id,
        canonicalId: problem.id,
        sourceLabel: "2020 AIME I #1",
        seriesId: "2",
        problemNumber: 1,
        isRetry: false,
        status: "open" as const,
        draftAnswer: "",
        selectedChoice: null,
        eliminatedChoices: [],
        edited: false,
        wrongAnswers: [] as string[],
        wrongLabels: [] as string[],
        hintsUsed: options.hints ?? 0,
        assisted: Boolean(options.assisted),
        hasInk: false,
        elapsedMs: 0,
        skippedAt: null,
        dismissed: false,
        deferredAt: null,
        tracks: ["aime_10_plus"],
        originTrackId: "aime_10_plus",
        createdAt: 1000,
        visitedAt: 1000,
        completedAt: null,
        submissionId: null,
    };
    workspace.attempts[currentAttempt.id] = currentAttempt;
    workspace.currentAttemptId = currentAttempt.id;

    const submissionWrites = new Map<number, Promise<TrainerSubmissionResult>>();
    const bindings = {
        answerState,
        isProblemMcq,
        behavior: { gradeImmediately: true },
        problem,
        history,
        problemCache,
        workspace,
        currentAttempt,
        persistWorkspace: mock(() => {}),
        finalizeAttempt,
        solutionOpen: false,
        coachModeProblemId: null as number | null,
        allDebriefs: [] as unknown[],
        paused: false,
        practiceAnswerKey,
        hasTriedPracticeAnswer,
        answerFeedback: { trigger },
        toasts: { warning, success: mock(() => {}) },
        startedAt: Date.now(),
        responseKind: isProblemMcq ? "mcq" : "short_answer",
        hasAnswer: options.hasAnswer ?? true,
        answersMatch,
        settingsForm: { triesPerProblem: 3 },
        hintsAvailable: false,
        hintFlashToken: 0,
        HINT_LADDER_LENGTH: 4,
        hintLevel: options.hints ?? 0,
        activeTargetPace: null,
        currentDebrief: null,
        supabase: null,
        classifyAttempt,
        graduateRequeuedProblem: mock(async () => false),
        scheduleRetry: mock(async (_id: number, _reason: string | null, _days?: number) => {}),
        user: { id: "test-user" },
        trainerSource: { kind: options.kind ?? "online", recordSubmission },
        currentSource: "practice",
        currentSessionId: null,
        submissionWrites,
        submissionPending: false,
        error: null,
        attempts: [],
        capabilities: { coach: false },
        ratingDelta: null,
        ratingCenter: null,
        refreshPlayerRating: () => {},
        clearCurrentProblem: () => {},
        console: { error: mock(() => {}) },
    };
    const view = new Function(...Object.keys(bindings), `
        ${componentFunction("invalidateProblemRatings")}
        ${componentFunction("formatGuessLabel")}
        ${handlerJs}
        return { submit: submitAnswer, show: (next) => { problem = next; } };
    `)(...Object.values(bindings)) as { submit(force?: boolean): Promise<void>; show(problem: ProblemRow): void };
    return {
        answerState,
        currentAttempt,
        ...view,
        problem,
        history,
        submissionWrites,
        recordSubmission,
        warning,
        trigger,
        scheduleRetry: bindings.scheduleRetry,
        graduateRequeuedProblem: bindings.graduateRequeuedProblem,
    };
}

describe("PracticeView review scheduling", () => {
    test("first-try clean solve graduates; retry, hinted, or assisted solve schedules review tomorrow", async () => {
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
        expect(retried.scheduleRetry).toHaveBeenCalledWith(7, "missed", 1);

        const hinted = setup(false, { hints: 1 });
        hinted.answerState.answer = "10";
        await hinted.submit();
        expect(hinted.graduateRequeuedProblem).not.toHaveBeenCalled();
        expect(hinted.scheduleRetry).toHaveBeenCalledWith(7, "hinted", 1);

        const assisted = setup(false, { assisted: true });
        assisted.answerState.answer = "10";
        await assisted.submit();
        expect(assisted.graduateRequeuedProblem).not.toHaveBeenCalled();
        expect(assisted.scheduleRetry).toHaveBeenCalledWith(7, "hinted", 1);
    });
});

describe("PracticeView submission retries", () => {
    test("equivalent wrong answers do not burn tries; distinct wrong guesses respect triesPerProblem", async () => {
        const { answerState, currentAttempt, submit, recordSubmission, warning, trigger } = setup();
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
        expect(currentAttempt.status).toBe("solved");
        expect(recordSubmission).toHaveBeenCalledTimes(1);
        expect(recordSubmission.mock.calls[0][0]).toMatchObject({
            isCorrect: true,
            triesUsed: 2,
            answer: "10",
        });

        // Exhausting triesPerProblem finalizes as incorrect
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
        expect(exhausted.currentAttempt.status).toBe("incorrect");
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
});

const ratingEffect = ast.statements.find((node) =>
    ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
    && node.expression.expression.getText(ast) === "$effect"
    && node.getText(ast).includes("problemRating ="),
);
if (!ratingEffect) throw new Error("PracticeView problem rating effect not found");
const ratingEffectJs = ts.transpile(ratingEffect.getText(ast), { target: ts.ScriptTarget.ESNext });

type RatedProblem = { id: number; rating?: ProblemRating | null };
type RatingResult = { rating: ProblemRating | null } | null;

function setupProblemRating(getProblem: (id: number) => Promise<RatingResult>, kind = "online") {
    return new Function("trainerSource", `
        let problem = null, problemRating = null, run, cleanup;
        const $effect = (callback) => { run = callback; };
        ${ratingEffectJs}
        return {
            show(next) { cleanup?.(); problem = next; cleanup = run(); },
            get rating() { return problemRating; },
        };
    `)({ kind, getProblem }) as {
        show(problem: RatedProblem | null): void;
        readonly rating: ProblemRating | null;
    };
}

const embeddedRating = Object.freeze({ rating: 1325, rd: 70, attempts: 12 });

describe("PracticeView problem rating requests", () => {
    for (const kind of ["online", "offline", "guest"]) {
        test(`${kind} reuses loaded ratings, including known unrated problems`, () => {
            const getProblem = mock(async (_id: number) => null);
            const view = setupProblemRating(getProblem, kind);
            view.show(Object.freeze({ id: 7, rating: embeddedRating }));
            expect(view.rating).toBe(embeddedRating);
            view.show(Object.freeze({ id: 8, rating: null }));
            expect(view.rating).toBeNull();
            expect(getProblem).not.toHaveBeenCalled();
        });

        test(`${kind} uses its data source for rows lacking embedded ratings`, async () => {
            const pending = Promise.withResolvers<RatingResult>();
            const getProblem = mock((_id: number) => pending.promise);
            const view = setupProblemRating(getProblem, kind);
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
                const view = setup(false, { rating: initialRating, persistence: persistence.promise });
                const alias = { ...view.problem, id: 17, canonical_id: 7 };
                view.history.push(createPracticeHistoryEntry({ problem: alias, source: "practice", progress: null }));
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
        const view = setup(false, { rating: embeddedRating, persistence: persistence.promise });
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
        const ungraded = setup(false, { rating: embeddedRating, hasAnswer: false });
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

test("settings edits enqueue snapshots after hydration without loading a problem", () => {
    const effect = ast.statements.find((node) =>
        ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
        && node.expression.expression.getText(ast) === "$effect"
        && node.getText(ast).includes("saver.set(snapshot)"),
    );
    if (!effect) throw new Error("Settings autosave effect not found");
    const set = mock((_value: unknown) => {});
    const view = new Function("set", `
        let settingsAutosave = null, tries = 2, run;
        const $effect = (callback) => { run = callback; };
        const untrack = (callback) => callback();
        const currentSettings = () => ({ tries });
        ${ts.transpile(effect.getText(ast), { target: ts.ScriptTarget.ESNext })}
        return {
            run: () => run(),
            hydrate: () => { settingsAutosave = { set }; },
            edit: (value) => { tries = value; run(); },
        };
    `)(set);
    view.run();
    expect(set).not.toHaveBeenCalled();
    view.hydrate();
    view.run();
    view.edit(4);
    expect(set.mock.calls).toEqual([[{ tries: 2 }], [{ tries: 4 }]]);
});
