import { redirect } from "@sveltejs/kit";
import { oauthCallbackFailureURL, takeOAuthPresetReturn, takeOAuthSignupIntent } from "#lib/server/oauth.js";
import { sessionPresetReturnPath, withSessionPresetReturn } from "#lib/practice-launch.js";
import type { RequestHandler } from "./$types";

const PASSWORD_RESET_PATH = "/auth/reset-password";

export const GET: RequestHandler = async ({ url, cookies, locals: { supabase } }) => {
    const code = url.searchParams.get("code");
    const tokenHash = url.searchParams.get("token_hash");
    const type = url.searchParams.get("type");
    const nextParam = url.searchParams.get("next");
    const isPasswordReset = nextParam === PASSWORD_RESET_PATH || type === "recovery";
    const returnTo = takeOAuthPresetReturn(cookies) ?? sessionPresetReturnPath(nextParam);

    if (isPasswordReset) {
        if (code) {
            const { error } = await supabase.auth.exchangeCodeForSession(code);
            if (error) redirect(303, `${PASSWORD_RESET_PATH}?error=expired`);
            redirect(303, PASSWORD_RESET_PATH);
        }
        if (tokenHash && type === "recovery") {
            const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "recovery" });
            if (error) redirect(303, `${PASSWORD_RESET_PATH}?error=expired`);
            redirect(303, PASSWORD_RESET_PATH);
        }
        redirect(303, `${PASSWORD_RESET_PATH}?error=expired`);
    }

    if (!code)
        redirect(
            303,
            withSessionPresetReturn(
                oauthCallbackFailureURL({ message: "Google did not return a sign-in code." }),
                returnTo,
            ),
        );

    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) redirect(303, withSessionPresetReturn(oauthCallbackFailureURL(error), returnTo));

    const intent = takeOAuthSignupIntent(cookies);
    if (intent) {
        const { error: claimError } = await supabase.rpc("claim_profile_username", {
            p_username: intent.username,
        });
        if (claimError) {
            redirect(303, withSessionPresetReturn("/auth/complete-profile?error=username", returnTo));
        }
    }

    const { data: profile } = await supabase.from("profiles").select("username").eq("id", data.user.id).maybeSingle();
    if (!profile?.username) redirect(303, withSessionPresetReturn("/auth/complete-profile", returnTo));

    redirect(303, returnTo ?? "/");
};
