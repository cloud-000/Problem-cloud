<script lang="ts">
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { markGuestSeenAppShell } from "#lib/guest-app-shell.js";
    import { withSessionPresetReturn } from "#lib/practice-launch.js";
    import { AUTH_MAIL_FROM } from "#lib/auth.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { getAuthForm } from "../form-state";
    import type { ActionData } from "./$types";

    let { form }: { form: ActionData } = $props();

    const authForm = getAuthForm();
    const returnTo = $derived(page.url.searchParams.get("next"));

    let password = $state("");
    let passwordConfirm = $state("");
    let confirmRef = $state<HTMLInputElement | null>(null);

    const mismatch = $derived(passwordConfirm.length > 0 && password !== passwordConfirm);

    function syncConfirmValidity(nextPassword = password, nextConfirm = passwordConfirm) {
        confirmRef?.setCustomValidity(
            nextConfirm.length > 0 && nextPassword !== nextConfirm ? "Passwords do not match." : "",
        );
    }
</script>

<svelte:head><title>Create account — ProblemCloud</title></svelte:head>

{#if form?.confirmationRequired}
    <section aria-labelledby="confirmation-title" class="space-y-5">
        <Icon
            name="mark_email_unread"
            class="text-primary-soft-foreground"
            fontsize={28}
            weight={500}
            aria-hidden="true"
        />
        <div>
            <h1 id="confirmation-title" class="type-page-title">Check your email</h1>
            <p class="mt-2 type-secondary text-muted-foreground">
                We sent a confirmation link to <strong class="font-medium text-foreground">{form.email}</strong> from
                <strong class="font-medium text-foreground">{AUTH_MAIL_FROM}</strong>. Open it to verify your address
                and finish creating your account.
            </p>
        </div>
        <p class="type-secondary text-muted-foreground">
            Already confirmed?

            <a
                href={withSessionPresetReturn(resolve("auth/login"), returnTo)}
                class="font-medium text-primary-soft-foreground underline-offset-4 hover:underline">Log in</a
            >
        </p>
    </section>
{:else}
    <header>
        <h1 class="type-page-title">Create account</h1>
        <p class="mt-2 type-secondary text-muted-foreground">
            Save your work, understand your progress, and practice with purpose. Guest practice stays on this browser;
            new account activity starts fresh and syncs across devices.
        </p>
    </header>

    <div class="space-y-4">
        <div class="flex flex-col gap-1.5">
            <label for="signup-email" class="type-secondary font-medium text-foreground">Email address</label>
            <Input
                id="signup-email"
                name="email"
                type="email"
                required
                value={form?.email ?? ""}
                placeholder="you@example.com"
                autocomplete="email"
                class="h-11 bg-background"
            />
        </div>
        <div class="flex flex-col gap-1.5">
            <label for="signup-username" class="type-secondary font-medium text-foreground">Username</label>
            <Input
                id="signup-username"
                name="username"
                type="text"
                required
                minlength={3}
                value={form?.username ?? ""}
                placeholder="Choose a username"
                autocomplete="username"
                aria-describedby="signup-username-hint"
                class="h-11 bg-background"
            />
            <p id="signup-username-hint" class="type-caption text-muted-foreground">At least 3 characters</p>
        </div>
        <div class="flex flex-col gap-1.5">
            <label for="signup-password" class="type-secondary font-medium text-foreground">Password</label>
            <Input
                id="signup-password"
                name="password"
                type="password"
                required
                minlength={6}
                bind:value={password}
                placeholder="Create a secure password"
                autocomplete="new-password"
                aria-describedby="signup-password-hint"
                class="h-11 bg-background"
                oninput={(event) => {
                    syncConfirmValidity((event.currentTarget as HTMLInputElement).value, passwordConfirm);
                }}
            />
            <p id="signup-password-hint" class="type-caption text-muted-foreground">At least 6 characters</p>
        </div>
        <div class="flex flex-col gap-1.5">
            <label for="signup-password-confirm" class="type-secondary font-medium text-foreground">
                Confirm password
            </label>
            <Input
                id="signup-password-confirm"
                name="password_confirm"
                type="password"
                required
                minlength={6}
                bind:ref={confirmRef}
                bind:value={passwordConfirm}
                placeholder="Type the password again"
                autocomplete="new-password"
                aria-invalid={mismatch}
                aria-describedby={mismatch ? "signup-password-confirm-error" : undefined}
                class="h-11 bg-background"
                oninput={(event) => {
                    syncConfirmValidity(password, (event.currentTarget as HTMLInputElement).value);
                }}
            />
            {#if mismatch}
                <span id="signup-password-confirm-error" class="type-secondary font-normal text-error">
                    Passwords do not match.
                </span>
            {/if}
        </div>
    </div>

    {#if form?.message}
        <p role="alert" class="border-l-2 border-error px-3 py-2 type-secondary text-error">{form.message}</p>
    {/if}

    <Button type="submit" size="lg" class="w-full" disabled={authForm.submitting}>Create account</Button>

    <div class="space-y-3">
        <div class="flex items-center gap-3" aria-hidden="true">
            <div class="h-px flex-1 bg-border"></div>
            <span class="type-caption text-muted-foreground">or</span>
            <div class="h-px flex-1 bg-border"></div>
        </div>
        <p class="type-caption text-center text-muted-foreground">
            Skip the form with Google — you’ll pick a username in the next step.
        </p>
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
            Sign up with Google
        </Button>
    </div>

    <div class="space-y-2 pt-1">
        <p class="type-secondary text-muted-foreground">
            Already have an account?

            <a
                href={withSessionPresetReturn(resolve("auth/login"), returnTo)}
                class="font-medium text-primary-soft-foreground underline-offset-4 hover:underline">Log in</a
            >
        </p>
        <p class="type-secondary text-muted-foreground">
            Want to try first?

            <a
                href="/practice?guest=1"
                onclick={markGuestSeenAppShell}
                class="font-medium text-primary-soft-foreground underline-offset-4 hover:underline">Continue as guest</a
            >
        </p>
    </div>
{/if}
