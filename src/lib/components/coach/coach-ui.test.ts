import { afterEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "svelte/compiler";

const state = Object.assign(<T>(value: T): T => value, {
    snapshot: <T>(value: T): T => structuredClone(value),
    raw: <T>(value: T): T => value,
});
Object.assign(globalThis, { $state: state });

mock.module("$app/env", () => ({
    browser: false,
    dev: false,
    building: false,
    version: "test",
}));
mock.module("$app/environment", () => ({
    browser: false,
    dev: false,
    building: false,
    version: "test",
}));

const { safeToggleHistory } = await import("#lib/state/coach-history.svelte.js");
const { shouldHideCoachLauncher } = await import("#lib/state/coach-shell.svelte.js");
const { coach } = await import("#lib/state/coach.svelte.js");
const { PROBLEM_REVIEW_ACTIONS, PROBLEM_SUPPORT_ACTIONS } = await import("#lib/ai/quick-actions.js");
const { adaptiveHintAction } = await import("#lib/ai/hints.js");
const { PracticeCoachController } = await import("../../../routes/(app)/practice/practice-coach.svelte.js");

async function loadReasoningModuleHelpers(): Promise<{
    shouldRenderReasoningTrace: (trace: { text: string; startedAt: string; endedAt?: string }) => boolean;
    formatReasoningLabel: (trace: { startedAt: string; endedAt?: string }) => string;
}> {
    const filePath = fileURLToPath(new URL("../ai-chat/ai-chat-reasoning.svelte", import.meta.url));
    const source = readFileSync(filePath, "utf8");
    const ast = parse(source, { filename: filePath, modern: true });
    if (!ast.module) throw new Error("Expected <script module> in ai-chat-reasoning.svelte");
    const moduleBlock = source.slice(ast.module.start, ast.module.end);
    const tsCode = moduleBlock.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
    const BunRuntime = (
        globalThis as unknown as {
            Bun: { Transpiler: new (options: { loader: string }) => { transformSync(code: string): string } };
        }
    ).Bun;
    const jsCode = new BunRuntime.Transpiler({ loader: "ts" }).transformSync(tsCode);
    return import(`data:text/javascript;base64,${Buffer.from(jsCode).toString("base64")}`);
}

const { shouldRenderReasoningTrace, formatReasoningLabel } = await loadReasoningModuleHelpers();

describe("safeToggleHistory", () => {
    test("blocks unauthenticated guests before calling the API", async () => {
        const apply = mock(async () => {});
        const onEnabled = mock(() => {});

        const result = await safeToggleHistory({
            isSignedIn: false,
            next: true,
            apply,
            onEnabled,
        });

        expect(result).toEqual({ ok: false, errorMessage: "Sign in to save conversations." });
        expect(apply).not.toHaveBeenCalled();
        expect(onEnabled).not.toHaveBeenCalled();
    });

    test("catches API failures (e.g. 401/500) and returns a friendly message without throwing", async () => {
        const apply = mock(async () => {
            throw new Error("Request failed (401)");
        });
        const onEnabled = mock(() => {});

        const result = await safeToggleHistory({
            isSignedIn: true,
            next: true,
            apply,
            onEnabled,
        });

        expect(result.ok).toBe(false);
        expect(result.errorMessage).toBe("Could not update conversation saving preference. Please try again.");
        expect(onEnabled).not.toHaveBeenCalled();
    });

    test("preserves human-readable API error messages", async () => {
        const result = await safeToggleHistory({
            isSignedIn: true,
            next: true,
            apply: async () => {
                throw new Error("AI preferences could not be updated");
            },
        });

        expect(result).toEqual({ ok: false, errorMessage: "AI preferences could not be updated" });
    });

    test("applies preference for signed-in users and loads history only when enabling", async () => {
        const applied: boolean[] = [];
        const onEnabled = mock(() => {});

        const enableResult = await safeToggleHistory({
            isSignedIn: true,
            next: true,
            apply: async (enabled) => {
                applied.push(enabled);
            },
            onEnabled,
        });

        expect(enableResult).toEqual({ ok: true });
        expect(applied).toEqual([true]);
        expect(onEnabled).toHaveBeenCalledTimes(1);

        const disableResult = await safeToggleHistory({
            isSignedIn: true,
            next: false,
            apply: async (enabled) => {
                applied.push(enabled);
            },
            onEnabled,
        });

        expect(disableResult).toEqual({ ok: true });
        expect(applied).toEqual([true, false]);
        expect(onEnabled).toHaveBeenCalledTimes(1);
    });
});

describe("shouldHideCoachLauncher", () => {
    test("always hides on /whiteboard and /coach regardless of auth", () => {
        for (const path of ["/whiteboard", "/whiteboard/canvas", "/coach", "/coach/session"]) {
            expect(shouldHideCoachLauncher(path, false)).toBe(true);
            expect(shouldHideCoachLauncher(path, true)).toBe(true);
        }
    });

    test("hides on account-gated walls for guests but shows for signed-in users", () => {
        for (const path of [
            "/progress",
            "/progress/review",
            "/tests",
            "/tests/123",
            "/goals",
            "/history",
            "/leaderboard",
            "/offline",
            "/usage",
        ]) {
            expect(shouldHideCoachLauncher(path, false)).toBe(true);
            expect(shouldHideCoachLauncher(path, true)).toBe(false);
        }
    });

    test("shows on shared app routes for both guests and signed-in users", () => {
        for (const path of ["/", "/library", "/settings", "/help", "/roadmap"]) {
            expect(shouldHideCoachLauncher(path, false)).toBe(false);
            expect(shouldHideCoachLauncher(path, true)).toBe(false);
        }
    });
});

describe("PracticeCoachController.closeIfEmpty", () => {
    afterEach(() => {
        coach.newConversation();
        coach.closeConversationList();
        coach.configure(false);
    });

    function createController(submittedRef: { current: boolean }) {
        coach.configure(true);
        const ctrl = new PracticeCoachController({
            getCoachCapability: () => true,
            getProblem: () => ({ id: 42 }) as never,
            getPaused: () => false,
            getSubmitted: () => submittedRef.current,
            getCurrentSessionNumericId: () => null,
            onHintTaken: () => {},
            onAssistantReplied: () => {},
        });
        ctrl.coachModeProblemId = 42;
        return ctrl;
    }

    test("closes Coach mode when empty (compact box with no messages and history closed)", () => {
        const submitted = { current: false };
        const ctrl = createController(submitted);

        expect(ctrl.active).toBe(true);
        expect(ctrl.expanded).toBe(false);

        ctrl.closeIfEmpty();

        expect(ctrl.active).toBe(false);
        expect(ctrl.coachModeProblemId).toBeNull();
    });

    test("keeps Coach mode open when there are messages and switches quickActions to review actions on submit", () => {
        const submitted = { current: false };
        const ctrl = createController(submitted);
        coach.messages = [
            {
                id: "m1",
                role: "user",
                parts: [{ type: "text", text: "Can I get a hint?" }],
                status: "complete",
                createdAt: new Date().toISOString(),
            },
        ];

        expect(ctrl.expanded).toBe(true);

        submitted.current = true;
        ctrl.closeIfEmpty();

        expect(ctrl.active).toBe(true);
        expect(ctrl.coachModeProblemId).toBe(42);
        expect(ctrl.quickActions).toEqual([...PROBLEM_REVIEW_ACTIONS]);
    });

    test("quickActions adapts its hint chip after an assistant reply", () => {
        const submitted = { current: false };
        const ctrl = createController(submitted);

        expect(ctrl.quickActions).toEqual([adaptiveHintAction(false), ...PROBLEM_SUPPORT_ACTIONS]);

        coach.messages = [
            {
                id: "m1",
                role: "user",
                parts: [{ type: "text", text: "Give me a small hint to get unstuck." }],
                status: "complete",
                createdAt: new Date().toISOString(),
            },
            {
                id: "m2",
                role: "assistant",
                parts: [{ type: "text", text: "Notice the parity of the sum." }],
                status: "complete",
                createdAt: new Date().toISOString(),
            },
        ];

        expect(ctrl.quickActions).toEqual([adaptiveHintAction(true), ...PROBLEM_SUPPORT_ACTIONS]);
    });

    test("keeps Coach mode open when history view is open", () => {
        const submitted = { current: false };
        const ctrl = createController(submitted);
        coach.openConversationList(42);

        expect(ctrl.expanded).toBe(true);

        ctrl.closeIfEmpty();

        expect(ctrl.active).toBe(true);
        expect(ctrl.coachModeProblemId).toBe(42);
    });

    test("closeMode still forcibly closes Coach even when expanded", () => {
        const submitted = { current: false };
        const ctrl = createController(submitted);
        coach.messages = [
            {
                id: "m1",
                role: "user",
                parts: [{ type: "text", text: "Help me" }],
                status: "complete",
                createdAt: new Date().toISOString(),
            },
        ];

        expect(ctrl.expanded).toBe(true);

        ctrl.closeMode();

        expect(ctrl.active).toBe(false);
        expect(ctrl.coachModeProblemId).toBeNull();
    });
});

describe("AIChatReasoning helpers", () => {
    test("hides completed empty or whitespace-only reasoning traces", () => {
        expect(
            shouldRenderReasoningTrace({
                text: "",
                startedAt: "2026-01-01T00:00:00.000Z",
                endedAt: "2026-01-01T00:00:01.000Z",
            }),
        ).toBe(false);
        expect(
            shouldRenderReasoningTrace({
                text: "   \n\t  ",
                startedAt: "2026-01-01T00:00:00.000Z",
                endedAt: "2026-01-01T00:00:01.000Z",
            }),
        ).toBe(false);
    });

    test("keeps in-progress traces and non-empty completed traces visible", () => {
        expect(
            shouldRenderReasoningTrace({
                text: "",
                startedAt: "2026-01-01T00:00:00.000Z",
            }),
        ).toBe(true);
        expect(
            shouldRenderReasoningTrace({
                text: "Let x = 2.",
                startedAt: "2026-01-01T00:00:00.000Z",
                endedAt: "2026-01-01T00:00:01.500Z",
            }),
        ).toBe(true);
    });

    test("formats streaming, sub-second, and multi-second durations cleanly", () => {
        expect(formatReasoningLabel({ startedAt: "2026-01-01T00:00:00.000Z" })).toBe("Thinking…");
        expect(
            formatReasoningLabel({
                startedAt: "2026-01-01T00:00:00.000Z",
                endedAt: "2026-01-01T00:00:00.000Z",
            }),
        ).toBe("Thought for <1s");
        expect(
            formatReasoningLabel({
                startedAt: "2026-01-01T00:00:00.000Z",
                endedAt: "2026-01-01T00:00:00.450Z",
            }),
        ).toBe("Thought for <1s");
        expect(
            formatReasoningLabel({
                startedAt: "2026-01-01T00:00:00.000Z",
                endedAt: "2026-01-01T00:00:00.999Z",
            }),
        ).toBe("Thought for <1s");
        expect(
            formatReasoningLabel({
                startedAt: "2026-01-01T00:00:00.000Z",
                endedAt: "2026-01-01T00:00:01.000Z",
            }),
        ).toBe("Thought for 1s");
        expect(
            formatReasoningLabel({
                startedAt: "2026-01-01T00:00:00.000Z",
                endedAt: "2026-01-01T00:00:04.600Z",
            }),
        ).toBe("Thought for 5s");
    });
});
