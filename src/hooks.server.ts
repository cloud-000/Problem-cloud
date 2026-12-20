import { redirect } from "@sveltejs/kit";
import { createServerClient } from "@supabase/ssr";
import { readVerifiedSession } from "#lib/server/verified-session.js";
import { prioritizeHeadStylesheets } from "#lib/server/head-priority.js";
import { sequence, type Handle } from "@sveltejs/kit/hooks";
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY } from "$app/env/public";
import type { Database } from "#lib/types/database.types.js";

function hasSupabaseAuthCookie(cookies: Array<{ name: string }>): boolean {
    return cookies.some(
        ({ name }) => name.startsWith("sb-") && name.includes("auth-token"),
    );
}

const supabase: Handle = async ({ event, resolve }) => {
    event.locals.supabase = createServerClient<Database>(
        PUBLIC_SUPABASE_URL,
        PUBLIC_SUPABASE_PUBLISHABLE_KEY,
        {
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
        },
    );

    event.locals.safeGetSession = () =>
        readVerifiedSession(event.locals.supabase.auth, {
            supabaseUrl: PUBLIC_SUPABASE_URL,
            hasAuthCookie: hasSupabaseAuthCookie(event.cookies.getAll()),
        });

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
    // Public media proxy never reads auth state; skip session verification.
    if (event.url.pathname === "/api/media") {
        event.locals.session = null;
        event.locals.user = null;
        return resolve(event);
    }

    const { session, user } = await event.locals.safeGetSession();
    event.locals.session = session;
    event.locals.user = user;

    if (event.url.pathname === "/about" || event.url.pathname === "/about/") {
        redirect(308, "/welcome");
    }

    if (!event.locals.session && event.url.pathname.startsWith("/private")) {
        redirect(303, "/auth/login");
    }

    if (event.locals.session && event.url.pathname === "/auth/login") {
        redirect(303, "/private");
    }

    // Admin-only section: gate /admin on profiles.admin_rank > 0.
    if (event.url.pathname.startsWith("/admin")) {
        if (!event.locals.user) {
            redirect(303, "/auth/login");
        }
        const { data: profile } = await event.locals.supabase
            .from("profiles")
            .select("admin_rank")
            .eq("id", event.locals.user.id)
            .single();
        if ((profile?.admin_rank ?? 0) <= 0) {
            redirect(303, "/");
        }
    }

    return resolve(event);
};

export const handle: Handle = sequence(supabase, authGuard);
