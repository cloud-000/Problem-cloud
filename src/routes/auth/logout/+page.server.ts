// src/routes/auth/logout/+page.server.ts
import { redirect } from "@sveltejs/kit";
import { clearCachedProfile } from "#lib/server/profile-cache.js";
import type { Actions } from "./$types";

export const actions: Actions = {
    default: async ({ locals: { supabase }, cookies }) => {
        clearCachedProfile(cookies);
        await supabase.auth.signOut();
        redirect(303, "/");
    },
};
