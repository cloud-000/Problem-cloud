/** Cookie read by `(app)/+layout.server.ts` to gate first-time guests. */
export const GUEST_APP_SHELL_COOKIE = "pc_guest_app_shell";
export const GUEST_APP_SHELL_MAX_AGE = 60 * 60 * 24 * 365;
export const GUEST_APP_SHELL_PARAM = "guest";

type CookieReader = { get: (name: string) => string | undefined };
type CookieWriter = {
    set: (
        name: string,
        value: string,
        opts: { path: string; maxAge: number; sameSite: "lax"; httpOnly: boolean; secure: boolean },
    ) => void;
};

export function hasGuestSeenAppShell(cookies: CookieReader | null | undefined): boolean {
    return cookies?.get(GUEST_APP_SHELL_COOKIE) === "1";
}

type SearchParamsLike = Pick<URLSearchParams, "get" | "has">;
type UrlWithSearchParams = { searchParams: SearchParamsLike };

export function isGuestEntryUrl(url: UrlWithSearchParams): boolean {
    return url.searchParams.get(GUEST_APP_SHELL_PARAM) === "1";
}

export function guestAppShellCookieOptions(secure: boolean) {
    return {
        path: "/",
        maxAge: GUEST_APP_SHELL_MAX_AGE,
        sameSite: "lax" as const,
        httpOnly: false,
        secure,
    };
}

/**
 * Grant server-side guest app-shell access when the URL explicitly enters as a guest
 * (`?guest=1`). Returns true when the request should pass through without redirecting to `/welcome`.
 */
export function resolveGuestAppShellAccess(
    cookies: (CookieReader & CookieWriter) | null | undefined,
    url: UrlWithSearchParams & Pick<URL, "protocol">,
): boolean {
    if (hasGuestSeenAppShell(cookies)) return true;
    if (!isGuestEntryUrl(url)) return false;
    cookies?.set(GUEST_APP_SHELL_COOKIE, "1", guestAppShellCookieOptions(url.protocol === "https:"));
    return true;
}

/** Call from the welcome page (or any deliberate entry) before navigating into `(app)`. */
export function markGuestSeenAppShell(): void {
    if (typeof document === "undefined") return;
    try {
        document.cookie = `${GUEST_APP_SHELL_COOKIE}=1; path=/; max-age=${GUEST_APP_SHELL_MAX_AGE}; samesite=lax`;
    } catch {
        // Storage can be unavailable in privacy-restricted browser contexts.
    }
}

export const GUEST_QUICK_SETUP_STORAGE_KEY = "pc_guest_quick_setup_v1";
const GUEST_PRACTICE_STORE_KEY = "problemcloud:practice:v2:guest";
const PRACTICE_HANDOFF_V2_KEY = "problemcloud:practice:handoff:v2";

type StorageReader = Pick<Storage, "getItem">;
type StorageWriter = Pick<Storage, "setItem">;

function defaultLocalStorage(): (StorageReader & StorageWriter) | null {
    try {
        return typeof globalThis !== "undefined" && "localStorage" in globalThis ? globalThis.localStorage : null;
    } catch {
        return null;
    }
}

export function hasGuestCompletedQuickSetup(storage: StorageReader | null = defaultLocalStorage()): boolean {
    try {
        return storage?.getItem(GUEST_QUICK_SETUP_STORAGE_KEY) != null;
    } catch {
        return false;
    }
}

export function markGuestQuickSetupDone(
    status: "completed" | "dismissed" = "dismissed",
    storage: StorageWriter | null = defaultLocalStorage(),
): void {
    try {
        storage?.setItem(GUEST_QUICK_SETUP_STORAGE_KEY, status);
    } catch {
        // Storage can be unavailable in privacy-restricted browser contexts.
    }
}

export function hasGuestSavedPracticeHistory(storage: StorageReader | null = defaultLocalStorage()): boolean {
    try {
        const raw = storage?.getItem(GUEST_PRACTICE_STORE_KEY);
        if (!raw) return false;
        const parsed = JSON.parse(raw) as {
            sessions?: Array<{ entries?: unknown[]; isPreset?: boolean }>;
        };
        if (!Array.isArray(parsed?.sessions) || parsed.sessions.length === 0) return false;
        return parsed.sessions.some(
            (session) =>
                (Array.isArray(session.entries) && session.entries.length > 0) || session.isPreset === false,
        );
    } catch {
        return false;
    }
}

export function hasSharedPresetParams(url: UrlWithSearchParams): boolean {
    const params = url.searchParams;
    return params.has("create") || params.has("mock_test");
}

/**
 * Decide whether a client-side navigation by a signed-out guest inside `(app)`
 * should be redirected to `/welcome`.
 */
export function evaluateGuestAppNavigation(
    target: Pick<URL, "pathname" | "searchParams">,
    hasGuestCookie: boolean,
): "allow" | "allow-and-mark" | "redirect-welcome" {
    if (
        target.pathname.startsWith("/welcome") ||
        target.pathname.startsWith("/auth/") ||
        target.pathname.startsWith("/offline")
    ) {
        return "allow";
    }
    if (hasGuestCookie) return "allow";
    if (isGuestEntryUrl(target)) return "allow-and-mark";
    const isSharedEntry =
        (target.pathname === "/practice" || target.pathname === "/tests") && hasSharedPresetParams(target);
    if (isSharedEntry) return "allow-and-mark";
    return "redirect-welcome";
}

export function shouldAutoOpenGuestQuickSetup(input: {
    isAuthenticated: boolean;
    url: UrlWithSearchParams;
    storage?: StorageReader | null;
}): boolean {
    if (input.isAuthenticated) return false;
    const params = input.url.searchParams;
    if (
        hasSharedPresetParams(input.url) ||
        params.has("problem") ||
        params.has("retry") ||
        params.get("review") === "1"
    ) {
        return false;
    }
    const storage = input.storage !== undefined ? input.storage : defaultLocalStorage();
    if (!storage) return false;
    if (hasGuestCompletedQuickSetup(storage)) return false;
    if (hasGuestSavedPracticeHistory(storage)) return false;
    try {
        if (storage.getItem(PRACTICE_HANDOFF_V2_KEY)) return false;
    } catch {
        // Ignore storage errors.
    }
    return true;
}
