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

/**
 * Deliberately avoids reading `route` or `url` so SvelteKit does NOT re-run
 * this server layout load (nor fetch `/__data.json`) on client-side navigations
 * between `(app)` routes. Guest shell redirects and `/settings`/`/admin` cache
 * bypasses are handled once per server request in `src/hooks.server.ts`.
 */
export const load: LayoutServerLoad = async ({
    locals: { session, user, supabase, isSecure, bypassProfileCache, preloadedProfile, completeProfileNext },
    cookies,
    depends,
}) => {
    depends("supabase:auth");

    let profile = preloadedProfile ?? null;
    let cacheHit = false;
    if (user) {
        const secret = profileCacheSecret();

        if (!profile && !bypassProfileCache && secret) {
            profile = await readCachedProfile(cookies, user.id, secret);
            cacheHit = profile !== null;
        }

        if (!profile) {
            const { data: profileData } = await supabase.from("profiles").select("*").eq("id", user.id).single();
            profile = profileData;
        }

        if (profile?.username && secret && (bypassProfileCache || !cacheHit)) {
            await writeCachedProfile(cookies, profile, secret, Boolean(isSecure));
        }

        if (!profile?.username) {
            clearCachedProfile(cookies);
            redirect(303, withSessionPresetReturn("/auth/complete-profile", completeProfileNext ?? null));
        }
    } else if (cookies.get(PROFILE_CACHE_COOKIE)) {
        clearCachedProfile(cookies);
    }

    return {
        session,
        user,
        profile,
        // Guests may use browser-local BYOK connections. The Coach bootstrap keeps
        // server-owned providers (including the hosted offer) behind authentication.
        aiCoachEnabled: aiCoachEnabled(),
    };
};
