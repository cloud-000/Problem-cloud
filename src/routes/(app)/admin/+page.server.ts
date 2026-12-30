import { redirect } from "@sveltejs/kit";
import { SUPABASE_DEV_SECRET_KEY, SUPABASE_SECRET_KEY } from "$app/env/private";
import { writeCachedProfile } from "#lib/server/profile-cache.js";
import type { PageServerLoad } from "./$types";

function profileCacheSecret(): string {
    return SUPABASE_SECRET_KEY || SUPABASE_DEV_SECRET_KEY || "";
}

/**
 * Enforce `profiles.admin_rank > 0` on both SSR and client-side navigations to `/admin`,
 * and return the fresh `profile` so client-side navigation updates `data.profile` (e.g.
 * `admin_rank` / `isHighAdmin`) without forcing `(app)/+layout.server.ts` to re-run.
 * Reuses `locals.preloadedProfile` populated by `hooks.server.ts` so SSR still runs 1 query.
 */
export const load: PageServerLoad = async ({
    locals: { user, supabase, preloadedProfile, isSecure },
    cookies,
}) => {
    if (!user) {
        redirect(303, "/auth/login");
    }
    let profile = preloadedProfile ?? null;
    if (!profile) {
        const { data } = await supabase.from("profiles").select("*").eq("id", user.id).single();
        profile = data;
    }
    if ((profile?.admin_rank ?? 0) <= 0) {
        redirect(303, "/");
    }
    const secret = profileCacheSecret();
    if (profile?.username && secret) {
        await writeCachedProfile(cookies, profile, secret, Boolean(isSecure));
    }
    return { profile };
};
