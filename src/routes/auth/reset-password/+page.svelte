<script lang="ts">
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { getAuthForm } from "../form-state";
    import type { ActionData, PageData } from "./$types";

    let { data, form }: { data: PageData; form: ActionData } = $props();

    const authForm = getAuthForm();

    let password = $state("");
    let passwordConfirm = $state("");
    let confirmRef = $state<HTMLInputElement | null>(null);

    const linkExpired = $derived(!data.hasSession || Boolean(form && "expired" in form && form.expired));
    const mismatch = $derived(passwordConfirm.length > 0 && password !== passwordConfirm);

    function syncConfirmValidity(nextPassword = password, nextConfirm = passwordConfirm) {
        confirmRef?.setCustomValidity(
            nextConfirm.length > 0 && nextPassword !== nextConfirm ? "Passwords do not match." : "",
        );
    }
</script>

<svelte:head><title>Set new password — ProblemCloud</title></svelte:head>

{#if linkExpired}
    <header>
        <h1 class="type-page-title">Reset link expired</h1>
        <p class="mt-2 type-secondary text-muted-foreground">
            This password reset link is invalid or has expired.
        </p>
    </header>

    <div role="status" class="space-y-4 rounded-xl border border-border bg-surface-container-lowest p-4">
        <div class="flex items-start gap-3">
            <Icon name="link_off" class="mt-0.5 shrink-0 text-muted-foreground" fontsize={22} aria-hidden="true" />
            <div class="space-y-1">
                <p class="type-secondary font-medium text-foreground">Request a new reset link</p>
                <p class="type-secondary text-muted-foreground">
                    Go back to the log in page and choose <strong class="font-medium text-foreground"
                        >Forgot password?</strong
                    > to send a fresh link to your email.
                </p>
            </div>
        </div>
    </div>

    <Button href={resolve("auth/login")} size="lg" class="w-full">Back to log in</Button>
{:else}
    <header>
        <h1 class="type-page-title">Set new password</h1>
        <p class="mt-2 type-secondary text-muted-foreground">Choose a new password for your account.</p>
    </header>

    <div class="space-y-4">
        <div class="flex flex-col gap-1.5">
            <label for="reset-password" class="type-secondary font-medium text-foreground">New password</label>
            <Input
                id="reset-password"
                name="password"
                type="password"
                required
                minlength={6}
                bind:value={password}
                placeholder="Create a new password"
                autocomplete="new-password"
                aria-describedby="reset-password-hint"
                class="h-11 bg-background"
                oninput={(event) => {
                    syncConfirmValidity((event.currentTarget as HTMLInputElement).value, passwordConfirm);
                }}
            />
            <p id="reset-password-hint" class="type-caption text-muted-foreground">At least 6 characters</p>
        </div>
        <div class="flex flex-col gap-1.5">
            <label for="reset-password-confirm" class="type-secondary font-medium text-foreground">
                Confirm new password
            </label>
            <Input
                id="reset-password-confirm"
                name="password_confirm"
                type="password"
                required
                minlength={6}
                bind:ref={confirmRef}
                bind:value={passwordConfirm}
                placeholder="Type the password again"
                autocomplete="new-password"
                aria-invalid={mismatch}
                aria-describedby={mismatch ? "reset-password-confirm-error" : undefined}
                class="h-11 bg-background"
                oninput={(event) => {
                    syncConfirmValidity(password, (event.currentTarget as HTMLInputElement).value);
                }}
            />
            {#if mismatch}
                <span id="reset-password-confirm-error" class="type-secondary font-normal text-error">
                    Passwords do not match.
                </span>
            {/if}
        </div>
    </div>

    {#if form?.message}
        <p role="alert" class="border-l-2 border-error px-3 py-2 type-secondary text-error">{form.message}</p>
    {/if}

    <Button type="submit" size="lg" class="w-full" disabled={authForm.submitting}>Update password</Button>
{/if}
