import { redirect } from "@sveltejs/kit";
import { createServerClient } from "@supabase/ssr";
import { readVerifiedSession } from "#lib/server/verified-session.js";
import { prioritizeHeadStylesheets } from "#lib/server/head-priority.js";
import {
    GUEST_APP_SHELL_COOKIE,
    guestAppShellCookieOptions,
    resolveGuestAppShellAccess,
} from "#lib/guest-app-shell.js";
import { sequence, type Handle } from "@sveltejs/kit/hooks";
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY } from "$app/env/public";
import type { Database } from "#lib/types/database.types.js";

function hasSupabaseAuthCookie(cookies: Array<{ name: string }>): boolean {
    return cookies.some(({ name }) => name.startsWith("sb-") && name.includes("auth-token"));
}

function isPublicEdgeEndpoint(pathname: string): boolean {
    return pathname === "/api/media" || pathname === "/api/catalog/meta";
}

const supabase: Handle = async ({ event, resolve }) => {
    const pathname = event.url.pathname;

    if (pathname === "/about" || pathname === "/about/") {
        redirect(308, "/welcome");
    }

    // Public edge-cached endpoints never read auth state; skip Supabase client & session setup.
    if (isPublicEdgeEndpoint(pathname)) {
        event.locals.session = null;
        event.locals.user = null;
        return resolve(event);
    }

    event.locals.supabase = createServerClient<Database>(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
        cookies: {
            getAll: () => event.cookies.getAll(),
            setAll: (cookiesToSet) => {
                cookiesToSet.forEach(({ name, value, options }) => {
                    event.cookies.set(name, value, {
                        ...options,
                        path: "/",
                    });
                });
            },
        },
    });

    event.locals.safeGetSession = () => {
        const ctx = (event.platform as { context?: { waitUntil?: (p: Promise<unknown>) => void } } | undefined)
            ?.context;
        return readVerifiedSession(event.locals.supabase.auth, {
            supabaseUrl: PUBLIC_SUPABASE_URL,
            hasAuthCookie: hasSupabaseAuthCookie(event.cookies.getAll()),
            waitUntil: ctx?.waitUntil ? (p) => ctx.waitUntil!(p) : undefined,
        });
    };

    return resolve(event, {
        filterSerializedResponseHeaders(name) {
            return name === "content-range" || name === "x-supabase-api-version";
        },
        preload({ type, path }) {
            if (path.endsWith(".css")) return true;
            if (type === "js") return path.includes("/entry/");
            return false;
        },
        transformPageChunk({ html }) {
            return prioritizeHeadStylesheets(html);
        },
    });
};

const authGuard: Handle = async ({ event, resolve }) => {
    const pathname = event.url.pathname;
    if (isPublicEdgeEndpoint(pathname)) {
        return resolve(event);
    }

    const { session, user } = await event.locals.safeGetSession();
    event.locals.session = session;
    event.locals.user = user;
    event.locals.isSecure = event.url.protocol === "https:";

    const routeId = event.route.id;
    const isAdminPath =
        routeId === "/(app)/admin" ||
        Boolean(routeId?.startsWith("/(app)/admin/")) ||
        pathname === "/admin" ||
        pathname.startsWith("/admin/");
    const sharedSession =
        (routeId === "/(app)/practice" || routeId === "/(app)/tests") &&
        (event.url.searchParams.has("create") || event.url.searchParams.has("mock_test"));
    event.locals.completeProfileNext = sharedSession ? `${pathname}${event.url.search}` : null;
    event.locals.bypassProfileCache = routeId === "/(app)/settings" || isAdminPath;

    // Admin-only section: gate /admin on profiles.admin_rank > 0 and reuse the
    // fetched profile in `(app)/+layout.server.ts` / `admin/+page.server.ts`.
    // Checked before the generic `(app)` guest redirect so direct signed-out
    // hits to `/admin` consistently go to `/auth/login`.
    if (isAdminPath) {
        if (!event.locals.user) {
            redirect(303, "/auth/login");
        }
        const { data: profile } = await event.locals.supabase
            .from("profiles")
            .select("*")
            .eq("id", event.locals.user.id)
            .single();
        if ((profile?.admin_rank ?? 0) <= 0) {
            redirect(303, "/");
        }
        event.locals.preloadedProfile = profile;
    }

    if (!user && routeId?.startsWith("/(app)")) {
        if (sharedSession) {
            // Mark guest app-shell cookie on shared-preset entry so subsequent
            // client navigations (e.g. "Start test" -> `/practice?session=guest:...`)
            // aren't bounced back to `/welcome` by `(app)/+layout.svelte`'s guard.
            event.cookies.set(GUEST_APP_SHELL_COOKIE, "1", guestAppShellCookieOptions(event.locals.isSecure));
        } else if (!resolveGuestAppShellAccess(event.cookies, event.url)) {
            redirect(303, "/welcome");
        }
    }

    if (event.locals.session && pathname === "/auth/login") {
        redirect(303, "/");
    }

    return resolve(event);
};

export const handle: Handle = sequence(supabase, authGuard);
