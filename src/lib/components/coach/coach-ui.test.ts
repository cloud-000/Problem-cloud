import { describe, expect, mock, test } from "bun:test";

const state = Object.assign(<T>(value: T): T => value, {
    snapshot: <T>(value: T): T => structuredClone(value),
    raw: <T>(value: T): T => value,
});
Object.assign(globalThis, { $state: state });

const { safeToggleHistory } = await import("#lib/state/coach-history.svelte.js");
const { shouldHideCoachLauncher } = await import("#lib/state/coach-shell.svelte.js");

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
