<script lang="ts">
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { cn } from "#lib/utils.js";

    let { compact = false }: { compact?: boolean } = $props();

    const isGuest = $derived(!page.data.user);
    const hasConfiguredConnection = $derived((coach.bootstrap?.connections.length ?? 0) > 0);
    const bootstrapFailed = $derived(!coach.bootstrap && Boolean(coach.error));
    const hasFailedConnection = $derived(bootstrapFailed || hasConfiguredConnection);
</script>

<div
    class={cn(
        "flex flex-1 flex-col items-center justify-center text-center",
        compact ? "px-4 py-5" : "px-6 py-8",
    )}
>
    {#if isGuest && !hasFailedConnection}
        <div
            class="flex size-11 items-center justify-center rounded-xl bg-primary-soft text-primary-soft-foreground"
        >
            <Icon name="auto_awesome" fontsize={20} fill />
        </div>
        <h3 class="mt-3.5 text-base font-semibold tracking-tight text-foreground">Get hints with free AI Coach</h3>
        <p class="mt-1.5 max-w-md text-sm leading-5 text-muted-foreground">
            Create a free account to use Coach with a monthly free AI allowance — or connect your own API key.
        </p>
        <div class="mt-4 flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" href={resolve("auth/signup")}>Create free account</Button>
            <Button size="sm" variant="outline" href={resolve("auth/login")}>Log in</Button>
        </div>
        <a
            href={resolve("settings#ai")}
            class="mt-3 text-xs font-medium text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
        >
            Use your own API key
        </a>
    {:else if !hasFailedConnection}
        <div class="flex size-11 items-center justify-center rounded-xl bg-surface-container text-muted-foreground">
            <Icon name="auto_awesome" fontsize={20} />
        </div>
        <h3 class="mt-3.5 text-base font-semibold tracking-tight text-foreground">Connect Coach</h3>
        <p class="mt-1.5 max-w-md text-sm leading-5 text-muted-foreground">
            {coach.blockingMessage ?? "Add your API key in AI settings to start using Coach."}
        </p>
        <div class="mt-4 flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" href={resolve("settings#ai")}>Use your own API key</Button>
        </div>
    {:else}
        <div class="flex size-11 items-center justify-center rounded-xl bg-surface-container text-muted-foreground">
            <Icon name="link_off" fontsize={20} />
        </div>
        <h3 class="mt-3.5 text-base font-semibold tracking-tight text-foreground">Coach connection unavailable</h3>
        <p class="mt-1.5 max-w-md text-sm leading-5 text-muted-foreground">
            {coach.blockingMessage ??
                coach.error?.message ??
                "We could not reach your AI provider. Check your connection or try again."}
        </p>
        <div class="mt-4 flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" onclick={() => coach.initialize(true)}>Retry connection</Button>
            <Button size="sm" variant="outline" href={resolve("settings#ai")}>AI settings</Button>
        </div>
        {#if isGuest}
            <div class="mt-3 flex flex-wrap items-center justify-center gap-3 text-xs text-muted-foreground">
                <a
                    href={resolve("auth/signup")}
                    class="font-medium text-primary-soft-foreground underline-offset-4 hover:underline"
                >
                    Create free account
                </a>
                <span aria-hidden="true">·</span>
                <a href={resolve("auth/login")} class="font-medium underline-offset-4 hover:text-foreground hover:underline">
                    Log in
                </a>
            </div>
        {/if}
    {/if}
</div>
