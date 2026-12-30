import { describe, expect, test } from "bun:test";
import {
    GUEST_APP_SHELL_COOKIE,
    GUEST_APP_SHELL_MAX_AGE,
    GUEST_QUICK_SETUP_STORAGE_KEY,
    evaluateGuestAppNavigation,
    hasGuestCompletedQuickSetup,
    hasGuestSavedPracticeHistory,
    hasGuestSeenAppShell,
    isGuestEntryUrl,
    markGuestQuickSetupDone,
    resolveGuestAppShellAccess,
    shouldAutoOpenGuestQuickSetup,
} from "./guest-app-shell";

function memoryStorage(initial: Record<string, string> = {}) {
    const map = new Map(Object.entries(initial));
    return {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => {
            map.set(key, value);
        },
    };
}

describe("guest app shell gate", () => {
    test("treats only an explicit cookie as seen", () => {
        expect(hasGuestSeenAppShell(null)).toBe(false);
        expect(hasGuestSeenAppShell({ get: () => undefined })).toBe(false);
        expect(hasGuestSeenAppShell({ get: () => "0" })).toBe(false);
        expect(
            hasGuestSeenAppShell({
                get: (name) => (name === GUEST_APP_SHELL_COOKIE ? "1" : undefined),
            }),
        ).toBe(true);
    });

    test("recognizes explicit ?guest=1 entry URLs only", () => {
        expect(isGuestEntryUrl(new URL("https://problemcloud.org/practice?guest=1"))).toBe(true);
        expect(isGuestEntryUrl(new URL("https://problemcloud.org/practice?guest=0"))).toBe(false);
        expect(isGuestEntryUrl(new URL("https://problemcloud.org/practice"))).toBe(false);
    });

    test("sets the guest app-shell cookie server-side on ?guest=1 without redirecting", () => {
        const calls: Array<{ name: string; value: string; opts: Record<string, unknown> }> = [];
        const cookies = {
            get: () => undefined,
            set: (name: string, value: string, opts: Record<string, unknown>) => {
                calls.push({ name, value, opts });
            },
        };

        expect(resolveGuestAppShellAccess(cookies, new URL("https://problemcloud.org/practice?guest=1"))).toBe(true);
        expect(calls).toEqual([
            {
                name: GUEST_APP_SHELL_COOKIE,
                value: "1",
                opts: {
                    path: "/",
                    maxAge: GUEST_APP_SHELL_MAX_AGE,
                    sameSite: "lax",
                    httpOnly: false,
                    secure: true,
                },
            },
        ]);
    });

    test("uses non-secure cookie option over http and rejects requests without cookie or ?guest=1", () => {
        const calls: Array<{ name: string; value: string; opts: Record<string, unknown> }> = [];
        const cookies = {
            get: () => undefined,
            set: (name: string, value: string, opts: Record<string, unknown>) => {
                calls.push({ name, value, opts });
            },
        };

        expect(resolveGuestAppShellAccess(cookies, new URL("http://localhost:5173/practice"))).toBe(false);
        expect(calls).toHaveLength(0);

        expect(resolveGuestAppShellAccess(cookies, new URL("http://localhost:5173/practice?guest=1"))).toBe(true);
        expect(calls[0]?.opts.secure).toBe(false);
    });

    test("passes through without rewriting cookie when already seen", () => {
        let setCalls = 0;
        const cookies = {
            get: (name: string) => (name === GUEST_APP_SHELL_COOKIE ? "1" : undefined),
            set: () => {
                setCalls += 1;
            },
        };

        expect(resolveGuestAppShellAccess(cookies, new URL("https://problemcloud.org/practice"))).toBe(true);
        expect(setCalls).toBe(0);
    });
});

describe("guest quick setup auto-open", () => {
    test("opens on first-time guest visit to /practice or /practice?guest=1", () => {
        const storage = memoryStorage();
        expect(
            shouldAutoOpenGuestQuickSetup({
                isAuthenticated: false,
                url: new URL("https://problemcloud.org/practice?guest=1"),
                storage,
            }),
        ).toBe(true);
        expect(
            shouldAutoOpenGuestQuickSetup({
                isAuthenticated: false,
                url: new URL("https://problemcloud.org/practice"),
                storage,
            }),
        ).toBe(true);
    });

    test("does not open for authenticated users or shared preset/problem URLs", () => {
        const storage = memoryStorage();
        expect(
            shouldAutoOpenGuestQuickSetup({
                isAuthenticated: true,
                url: new URL("https://problemcloud.org/practice"),
                storage,
            }),
        ).toBe(false);
        expect(
            shouldAutoOpenGuestQuickSetup({
                isAuthenticated: false,
                url: new URL("https://problemcloud.org/practice?create=practice&v=1&topic=geometry"),
                storage,
            }),
        ).toBe(false);
        expect(
            shouldAutoOpenGuestQuickSetup({
                isAuthenticated: false,
                url: new URL("https://problemcloud.org/practice?mock_test=12&series_id=3"),
                storage,
            }),
        ).toBe(false);
        expect(
            shouldAutoOpenGuestQuickSetup({
                isAuthenticated: false,
                url: new URL("https://problemcloud.org/practice?problem=42"),
                storage,
            }),
        ).toBe(false);
    });

    test("does not re-open once completed/dismissed or when guest history or handoff exists", () => {
        const dismissedStorage = memoryStorage();
        markGuestQuickSetupDone("dismissed", dismissedStorage);
        expect(hasGuestCompletedQuickSetup(dismissedStorage)).toBe(true);
        expect(dismissedStorage.getItem(GUEST_QUICK_SETUP_STORAGE_KEY)).toBe("dismissed");
        expect(
            shouldAutoOpenGuestQuickSetup({
                isAuthenticated: false,
                url: new URL("https://problemcloud.org/practice"),
                storage: dismissedStorage,
            }),
        ).toBe(false);

        const historyStorage = memoryStorage({
            "problemcloud:practice:v2:guest": JSON.stringify({
                version: 2,
                sessions: [{ isPreset: true, entries: [{ problemId: 101 }] }],
            }),
        });
        expect(hasGuestSavedPracticeHistory(historyStorage)).toBe(true);
        expect(
            shouldAutoOpenGuestQuickSetup({
                isAuthenticated: false,
                url: new URL("https://problemcloud.org/practice"),
                storage: historyStorage,
            }),
        ).toBe(false);

        const handoffStorage = memoryStorage({
            "problemcloud:practice:handoff:v2": JSON.stringify({ kind: "custom", name: "AMC 10" }),
        });
        expect(
            shouldAutoOpenGuestQuickSetup({
                isAuthenticated: false,
                url: new URL("https://problemcloud.org/practice"),
                storage: handoffStorage,
            }),
        ).toBe(false);
    });

    test("evaluateGuestAppNavigation allows shared presets, ?guest=1, and cookied sessions without bouncing", () => {
        expect(evaluateGuestAppNavigation(new URL("https://problemcloud.org/tests?mock_test=12"), false)).toBe(
            "allow-and-mark",
        );
        expect(evaluateGuestAppNavigation(new URL("https://problemcloud.org/practice?create=preset"), false)).toBe(
            "allow-and-mark",
        );
        expect(evaluateGuestAppNavigation(new URL("https://problemcloud.org/library?guest=1"), false)).toBe(
            "allow-and-mark",
        );
        expect(evaluateGuestAppNavigation(new URL("https://problemcloud.org/practice?session=guest:1"), true)).toBe(
            "allow",
        );
        expect(evaluateGuestAppNavigation(new URL("https://problemcloud.org/library"), false)).toBe("redirect-welcome");
        expect(evaluateGuestAppNavigation(new URL("https://problemcloud.org/welcome"), false)).toBe("allow");
        expect(evaluateGuestAppNavigation(new URL("https://problemcloud.org/auth/login"), false)).toBe("allow");
        expect(evaluateGuestAppNavigation(new URL("https://problemcloud.org/offline"), false)).toBe("allow");
    });
});
