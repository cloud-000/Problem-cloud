/**
 * The authenticated shell's data. This load lives under `(app)` — **not** at the
 * route root — because its payload contains the serialized `Session` (access and
 * refresh tokens) and the user's profile. A root load would attach that payload
 * to every document in the app, including the credential-free `/offline-shell` entry
 * the service worker must be able to cache (`docs/offline.md` §3a). Keep the root
 * layout presentation-only.
 */
import { redirect } from "@sveltejs/kit";
import type { LayoutServerLoad } from "./$types";
import { hasGuestSeenAppShell } from "#lib/guest-app-shell.js";
import { aiCoachEnabled } from "#lib/server/ai/config.js";

export const load: LayoutServerLoad = async ({
    locals: { session, user, supabase },
    cookies,
}) => {
    if (!user && !hasGuestSeenAppShell(cookies)) {
        redirect(303, "/welcome");
    }

    let profile = null;
    if (user) {
        const { data: profileData } = await supabase
            .from("profiles")
            .select("*")
            .eq("id", user.id)
            .single();
        profile = profileData;

        if (!profile?.username) {
            redirect(303, "/auth/complete-profile");
        }
    }

    return {
        session,
        user,
        profile,
        cookies: cookies.getAll(),
        // Guests may use browser-local BYOK connections. The Coach bootstrap keeps
        // server-owned providers (including the hosted offer) behind authentication.
        aiCoachEnabled: aiCoachEnabled(),
    };
};
