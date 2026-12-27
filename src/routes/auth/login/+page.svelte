<script lang="ts">
    import { untrack } from "svelte";
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { markGuestSeenAppShell } from "#lib/guest-app-shell.js";
    import { withSessionPresetReturn } from "#lib/practice-launch.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { getAuthForm } from "../form-state";
    import type { ActionData } from "./$types";

    let { data, form }: { data: { oauthMessage: string | null }; form: ActionData } = $props();

    const authForm = getAuthForm();
    const returnTo = $derived(page.url.searchParams.get("next"));

    let email = $state(untrack(() => (form && "email" in form && typeof form.email === "string" ? form.email : "")));
    let resetMode = $state(untrack(() => Boolean(form && "resetMode" in form && form.resetMode)));
    let activeResetForm = $state<ActionData>(untrack(() => (form && "resetMode" in form && form.resetMode ? form : null)));

    $effect(() => {
        if (form && "email" in form && typeof form.email === "string" && form.email) {
            email = form.email;
        }
        if (form && "resetMode" in form && form.resetMode) {
            resetMode = true;
            activeResetForm = form;
        } else {
            activeResetForm = null;
        }
    });

    const resetSent = $derived(
        Boolean(activeResetForm && "resetSent" in activeResetForm && activeResetForm.resetSent),
    );
    const resetError = $derived(
        activeResetForm && "resetError" in activeResetForm && typeof activeResetForm.resetError === "string"
            ? activeResetForm.resetError
            : null,
    );
    const loginError = $derived(
        (form && "message" in form && typeof form.message === "string" ? form.message : null) ?? data.oauthMessage,
    );

    function openResetMode() {
        activeResetForm = null;
        resetMode = true;
    }

    function closeResetMode() {
        activeResetForm = null;
        resetMode = false;
    }
</script>

<svelte:head><title>{resetMode ? "Reset password" : "Log in"} — ProblemCloud</title></svelte:head>

{#if resetMode}
    <header>
        <h1 class="type-page-title">Reset password</h1>
        <p class="mt-2 type-secondary text-muted-foreground">
            Enter your email address and we’ll send you a link to reset your password.
        </p>
    </header>

    {#if resetSent}
        <div role="status" class="space-y-4 rounded-xl border border-border bg-surface-container-lowest p-4">
            <div class="flex items-start gap-3">
                <Icon
                    name="mark_email_unread"
                    class="mt-0.5 shrink-0 text-primary-soft-foreground"
                    fontsize={22}
                    aria-hidden="true"
                />
                <div class="space-y-1">
                    <p class="type-secondary font-medium text-foreground">Check your email</p>
                    <p class="type-secondary text-muted-foreground">
                        If an account exists for <strong class="font-medium text-foreground">{email}</strong>, we sent a
                        password reset link.
                    </p>
                </div>
            </div>
        </div>

        <Button type="button" variant="outline" size="lg" class="w-full" onclick={closeResetMode}>
            Back to log in
        </Button>
    {:else}
        <div class="space-y-4">
            <div class="flex flex-col gap-1.5">
                <label for="reset-email" class="type-secondary font-medium text-foreground">Email address</label>
                <Input
                    id="reset-email"
                    name="email"
                    type="email"
                    required
                    bind:value={email}
                    placeholder="you@example.com"
                    autocomplete="email"
                    class="h-11 bg-background"
                />
            </div>
        </div>

        {#if resetError}
            <p role="alert" class="border-l-2 border-error px-3 py-2 type-secondary text-error">
                {resetError}
            </p>
        {/if}

        <div class="space-y-2.5">
            <Button type="submit" formaction="?/reset" size="lg" class="w-full" disabled={authForm.submitting}>
                Send reset link
            </Button>
            <Button
                type="button"
                variant="ghost"
                size="lg"
                class="w-full"
                disabled={authForm.submitting}
                onclick={closeResetMode}
            >
                Back to log in
            </Button>
        </div>
    {/if}
{:else}
    <header>
        <h1 class="type-page-title">Log in</h1>
        <p class="mt-2 type-secondary text-muted-foreground">Continue your focused practice and progress.</p>
    </header>

    <div class="space-y-4">
        <div class="flex flex-col gap-1.5">
            <label for="login-email" class="type-secondary font-medium text-foreground">Email address</label>
            <Input
                id="login-email"
                name="email"
                type="email"
                required
                bind:value={email}
                placeholder="you@example.com"
                autocomplete="email"
                class="h-11 bg-background"
            />
        </div>
        <div class="flex flex-col gap-1.5">
            <div class="flex items-center justify-between gap-2">
                <label for="login-password" class="type-secondary font-medium text-foreground">Password</label>
                <button
                    type="button"
                    class="type-caption font-medium text-primary-soft-foreground underline-offset-4 hover:underline"
                    onclick={openResetMode}
                >
                    Forgot password?
                </button>
            </div>
            <Input
                id="login-password"
                name="password"
                type="password"
                required
                placeholder="Enter your password"
                autocomplete="current-password"
                class="h-11 bg-background"
            />
        </div>
    </div>

    {#if loginError}
        <p role="alert" class="border-l-2 border-error px-3 py-2 type-secondary text-error">
            {loginError}
        </p>
    {/if}

    <Button type="submit" size="lg" class="w-full" disabled={authForm.submitting}>Log in</Button>

    <div class="flex items-center gap-3" aria-hidden="true">
        <div class="h-px flex-1 bg-border"></div>
        <span class="type-caption text-muted-foreground">or</span>
        <div class="h-px flex-1 bg-border"></div>
    </div>

    <Button
        type="submit"
        formaction={withSessionPresetReturn("?/google", returnTo)}
        formnovalidate
        variant="outline"
        size="lg"
        class="w-full"
        disabled={authForm.submitting}
        data-sveltekit-reload
    >
        Continue with Google
    </Button>

    <div class="space-y-2 pt-1">
        <p class="type-secondary text-muted-foreground">
            Don’t have an account?

            <a
                href={withSessionPresetReturn(resolve("auth/signup"), returnTo)}
                class="font-medium text-primary-soft-foreground underline-offset-4 hover:underline">Create account</a
            >
        </p>
        <p class="type-secondary text-muted-foreground">
            Just exploring?

            <a
                href="/practice?guest=1"
                onclick={markGuestSeenAppShell}
                class="font-medium text-primary-soft-foreground underline-offset-4 hover:underline">Continue as guest</a
            >
        </p>
    </div>
{/if}
