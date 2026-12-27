<script lang="ts">
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { safeToggleHistory } from "#lib/state/coach-history.svelte.js";
    import { toasts } from "#lib/state/toast.svelte.js";

    let moreOpen = $state(false);
    let menuRef = $state<HTMLElement | null>(null);
    let moreButtonRef = $state<HTMLElement | null>(null);
    let savingHistory = $state(false);
    let isSignedIn = $derived(Boolean(page.data.user));

    function handleWindowClick(event: MouseEvent) {
        if (!moreOpen) return;
        const target = event.target as Node | null;
        if (menuRef && !menuRef.contains(target) && moreButtonRef && !moreButtonRef.contains(target)) {
            moreOpen = false;
        }
    }

    function handleKeydown(event: KeyboardEvent) {
        if (!moreOpen || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        moreOpen = false;
    }

    async function toggleHistory(event: Event) {
        const target = event.currentTarget as HTMLInputElement;
        const next = target.checked;
        const previous = coach.historyEnabled;
        savingHistory = true;
        try {
            const result = await safeToggleHistory({
                isSignedIn,
                next,
                apply: (enabled) => coach.setHistoryEnabled(enabled),
                onEnabled: () => coach.ensureConversations(),
            });
            if (!result.ok) {
                target.checked = previous;
                toasts.error(result.errorMessage ?? "Could not update conversation saving preference.");
            }
        } finally {
            savingHistory = false;
        }
    }
</script>

<svelte:window onkeydown={handleKeydown} onclick={handleWindowClick} />

<div bind:this={moreButtonRef} class="relative inline-flex">
    <Button
        variant="ghost"
        size="icon-sm"
        class="text-muted-foreground hover:text-foreground"
        onclick={() => (moreOpen = !moreOpen)}
        aria-label="More Coach options"
        aria-expanded={moreOpen}
        title="Coach options"
    >
        <Icon name="more_horiz" fontsize={19} />
    </Button>

    {#if moreOpen}
        <div
            bind:this={menuRef}
            class="absolute right-0 top-10 z-90 w-68 rounded-lg border border-border bg-surface-container-lowest p-3.5 shadow-xl"
        >
            {#if isSignedIn}
                <label class="flex items-start gap-2.5 text-sm md:text-xs cursor-pointer">
                    <input
                        type="checkbox"
                        class="mt-0.5 rounded border-border text-primary focus:ring-ring"
                        checked={coach.historyEnabled}
                        disabled={savingHistory}
                        onchange={toggleHistory}
                    />
                    <span>
                        <span class="block font-medium text-foreground">Save conversations</span>
                        <span class="mt-0.5 block leading-5 md:leading-4 text-muted-foreground"
                            >Stored server-side according to your retention setting.</span
                        >
                    </span>
                </label>
            {:else}
                <div class="flex items-start gap-2.5 text-sm md:text-xs">
                    <input
                        type="checkbox"
                        class="mt-0.5 rounded border-border text-primary opacity-50"
                        checked={false}
                        disabled
                        aria-disabled="true"
                        aria-label="Save conversations (sign in required)"
                    />
                    <span>
                        <span class="block font-medium text-muted-foreground">Save conversations</span>
                        <span class="mt-0.5 block leading-5 md:leading-4 text-muted-foreground"
                            >Sign in to save conversations.</span
                        >
                        <a
                            class="mt-1 inline-flex font-medium text-primary-soft-foreground hover:underline"
                            href={resolve("auth/login")}
                            onclick={() => (moreOpen = false)}>Log in →</a
                        >
                    </span>
                </div>
            {/if}
            <div class="mt-3 border-t border-border/40 pt-2.5 text-right">
                <a
                    class="inline-flex text-sm md:text-xs font-medium text-primary-soft-foreground hover:underline"
                    href={resolve("settings#ai")}
                    onclick={() => (moreOpen = false)}>AI settings →</a
                >
            </div>
        </div>
    {/if}
</div>
