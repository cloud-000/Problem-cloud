import { fail, redirect } from "@sveltejs/kit";
import { authFailureMessage } from "#lib/auth.js";
import { sessionPresetReturnPath } from "#lib/practice-launch.js";
import {
    clearOAuthSignupIntent,
    OAUTH_PROVIDER,
    oauthCallbackURL,
    redirectToOAuth,
    setOAuthPresetReturn,
} from "#lib/server/oauth.js";
import type { Actions } from "./$types";

export const load = ({ url }: { url: URL }) => ({
    oauthMessage: url.searchParams.get("oauth_error"),
});

export const actions: Actions = {
    password: async ({ request, locals: { supabase }, url }) => {
        const formData = await request.formData();
        const email = String(formData.get("email") ?? "");
        const password = String(formData.get("password") ?? "");

        const { error } = await supabase.auth.signInWithPassword({
            email,
            password,
        });
        if (error) {
            return fail(400, { message: authFailureMessage(error), email });
        }

        redirect(303, sessionPresetReturnPath(url.searchParams.get("next")) ?? "/");
    },
    google: async ({ locals: { supabase }, cookies, url }) => {
        clearOAuthSignupIntent(cookies);
        if (!setOAuthPresetReturn(cookies, url)) {
            return fail(400, {
                message: "This preset link is too long for Google sign-in. Use email sign-in to open it.",
            });
        }
        const { data, error } = await supabase.auth.signInWithOAuth({
            provider: OAUTH_PROVIDER,
            options: { redirectTo: oauthCallbackURL(url) },
        });
        const message = redirectToOAuth(data, error);
        return fail(400, { message });
    },
    reset: async ({ request, locals: { supabase }, url }) => {
        const formData = await request.formData();
        const email = String(formData.get("email") ?? "").trim();
        if (!email) {
            return fail(400, {
                resetMode: true,
                resetError: "Enter your email address.",
                email,
            });
        }

        const redirectTo = new URL("/auth/callback?next=/auth/reset-password", url.origin).toString();
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
        if (error) {
            return fail(400, {
                resetMode: true,
                resetError: authFailureMessage(error),
                email,
            });
        }

        return {
            resetMode: true,
            resetSent: true,
            email,
        };
    },
};
