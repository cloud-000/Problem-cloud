import { fail, redirect } from "@sveltejs/kit";
import { authFailureMessage } from "#lib/auth.js";
import type { Actions, PageServerLoad } from "./$types";

const PASSWORD_MIN = 6;

export const load: PageServerLoad = async ({ locals, url }) => {
    const user = locals.user !== undefined ? locals.user : (await locals.safeGetSession()).user;
    const linkExpired = url.searchParams.get("error") === "expired";
    return {
        hasSession: Boolean(user) && !linkExpired,
    };
};

export const actions: Actions = {
    default: async ({ request, locals }) => {
        const user = locals.user !== undefined ? locals.user : (await locals.safeGetSession()).user;
        if (!user) {
            return fail(401, {
                expired: true,
                message: "This password reset link is invalid or has expired. Request a new one to continue.",
            });
        }

        const formData = await request.formData();
        const password = String(formData.get("password") ?? "");
        const passwordConfirm = String(formData.get("password_confirm") ?? "");

        if (password.length < PASSWORD_MIN) {
            return fail(400, { message: `Password must be at least ${PASSWORD_MIN} characters.` });
        }
        if (password !== passwordConfirm) {
            return fail(400, { message: "Passwords do not match." });
        }

        const { error } = await locals.supabase.auth.updateUser({ password });
        if (error) {
            return fail(400, { message: authFailureMessage(error) });
        }

        redirect(303, "/");
    },
};
