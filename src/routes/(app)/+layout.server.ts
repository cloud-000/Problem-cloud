/**
 * The authenticated shell's data. This load lives under `(app)` — **not** at the
 * route root — because its payload contains the serialized `Session` (access and
 * refresh tokens) and the user's profile. A root load would attach that payload
 * to every document in the app, including the credential-free `/offline-shell` entry
 * the service worker must be able to cache. Keep the root
 * layout presentation-only.
 */
import { redirect } from "@sveltejs/kit";
import { SUPABASE_DEV_SECRET_KEY, SUPABASE_SECRET_KEY } from "$app/env/private";
import type { LayoutServerLoad } from "./$types";
import { hasGuestSeenAppShell } from "#lib/guest-app-shell.js";
import { withSessionPresetReturn } from "#lib/practice-launch.js";
import { aiCoachEnabled } from "#lib/server/ai/config.js";
import {
    PROFILE_CACHE_COOKIE,
    clearCachedProfile,
    readCachedProfile,
    writeCachedProfile,
} from "#lib/server/profile-cache.js";

function profileCacheSecret(): string {
    return SUPABASE_SECRET_KEY || SUPABASE_DEV_SECRET_KEY || "";
}

export const load: LayoutServerLoad = async ({
    locals: { session, user, supabase },
    cookies,
    route,
    url,
}) => {
    const sharedSession =
        (route.id === "/(app)/practice" || route.id === "/(app)/tests") &&
        (url.searchParams.has("create") || url.searchParams.has("mock_test"));
    if (!user && !hasGuestSeenAppShell(cookies) && !sharedSession) redirect(303, "/welcome");

    let profile = null;
    if (user) {
        const secret = profileCacheSecret();
        // Always read live from Postgres on settings/admin so profile edits and
        // privilege badges reflect immediately; serve verified cache elsewhere.
        const bypassCache =
            route.id === "/(app)/settings" || route.id === "/(app)/admin";

        if (!bypassCache && secret) {
            profile = await readCachedProfile(cookies, user.id, secret);
        }

        if (!profile) {
            const { data: profileData } = await supabase
                .from("profiles")
                .select("*")
                .eq("id", user.id)
                .single();
            profile = profileData;

            if (profile?.username && secret) {
                await writeCachedProfile(cookies, profile, secret, url.protocol === "https:");
            }
        }

        if (!profile?.username) {
            clearCachedProfile(cookies);
            const next = sharedSession ? `${url.pathname}${url.search}` : null;
            redirect(303, withSessionPresetReturn("/auth/complete-profile", next));
        }
    } else if (cookies.get(PROFILE_CACHE_COOKIE)) {
        clearCachedProfile(cookies);
    }

    return {
        session,
        user,
        profile,
        // Never serialize the HttpOnly profile cache cookie into client payload.
        cookies: cookies.getAll().filter(({ name }) => name !== PROFILE_CACHE_COOKIE),
        // Guests may use browser-local BYOK connections. The Coach bootstrap keeps
        // server-owned providers (including the hosted offer) behind authentication.
        aiCoachEnabled: aiCoachEnabled(),
    };
};
