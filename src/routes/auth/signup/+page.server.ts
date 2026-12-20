import { fail, redirect } from "@sveltejs/kit";
import { authFailureMessage, validateSignupFields } from "#lib/auth.js";
import { sessionPresetReturnPath } from "#lib/practice-launch.js";
import { OAUTH_PROVIDER, oauthCallbackURL, redirectToOAuth, setOAuthPresetReturn } from "#lib/server/oauth.js";
import type { Actions } from "./$types";

export const actions: Actions = {
    password: async ({ request, locals: { supabase }, url }) => {
        const formData = await request.formData();
        const email = String(formData.get("email") ?? "");
        const username = String(formData.get("username") ?? "");
        const password = String(formData.get("password") ?? "");
        const passwordConfirm = String(formData.get("password_confirm") ?? "");

        const invalid = validateSignupFields({
            email,
            username,
            password,
            passwordConfirm,
        });
        if (invalid) {
            return fail(400, { message: invalid, email, username });
        }

        const { data, error } = await supabase.auth.signUp({
            email: email.trim(),
            password,
            options: {
                data: {
                    username: username.trim(),
                },
            },
        });

        if (error) {
            return fail(400, {
                message: authFailureMessage(error),
                email,
                username,
            });
        }

        if (!data.session) {
            return {
                confirmationRequired: true,
                email: email.trim(),
            };
        }

        redirect(303, sessionPresetReturnPath(url.searchParams.get("next")) ?? "/");
    },
    google: async ({ locals: { supabase }, url, cookies }) => {
        if (!setOAuthPresetReturn(cookies, url)) {
            return fail(400, {
                message: "This preset link is too long for Google sign-up. Use email sign-up to open it.",
            });
        }
        const { data, error } = await supabase.auth.signInWithOAuth({
            provider: OAUTH_PROVIDER,
            options: { redirectTo: oauthCallbackURL(url) },
        });
        const message = redirectToOAuth(data, error);
        return fail(400, { message });
    },
};
