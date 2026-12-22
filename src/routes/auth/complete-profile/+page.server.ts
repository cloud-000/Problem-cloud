import { fail, redirect } from "@sveltejs/kit";
import { validateUsername } from "#lib/auth.js";
import { sessionPresetReturnPath, withSessionPresetReturn } from "#lib/practice-launch.js";
import { usernameClaimError } from "#lib/server/oauth.js";
import { clearCachedProfile } from "#lib/server/profile-cache.js";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, url }) => {
    const user = locals.user !== undefined ? locals.user : (await locals.safeGetSession()).user;
    if (!user) redirect(303, withSessionPresetReturn("/auth/login", url.searchParams.get("next")));
    return {
        message:
            url.searchParams.get("error") === "username"
                ? "Choose another username to finish creating your account."
                : null,
    };
};

export const actions: Actions = {
    default: async ({ request, locals, cookies, url }) => {
        const user = locals.user !== undefined ? locals.user : (await locals.safeGetSession()).user;
        if (!user) redirect(303, withSessionPresetReturn("/auth/login", url.searchParams.get("next")));

        const formData = await request.formData();
        const username = String(formData.get("username") ?? "").trim();
        const invalid = validateUsername(username);
        if (invalid) return fail(400, { message: invalid, username });

        const { error } = await locals.supabase.rpc("claim_profile_username", { p_username: username });
        if (error) return fail(400, { message: usernameClaimError(error), username });

        clearCachedProfile(cookies);
        redirect(303, sessionPresetReturnPath(url.searchParams.get("next")) ?? "/");
    },
};
