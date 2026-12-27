<script lang="ts">
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
    import CoachMoreMenu from "./coach-more-menu.svelte";

    let isSignedIn = $derived(Boolean(page.data.user));
    let coachDisconnected = $derived(!coach.enabled || !coach.bootstrap || coach.connectionBlocked);

    function openFullPage() {
        const id = coach.conversationId;
        const route = id ? (`coach?c=${encodeURIComponent(id)}` as `coach?${string}`) : "coach";
        utilityPanel.close(false);
        void goto(resolve(route));
    }
</script>

<header class="relative flex h-14 md:h-12 shrink-0 items-center gap-1 border-b border-border/40 px-4 md:px-3">
    <div class="mr-auto flex items-center gap-2.5 md:gap-2">
        <div
            class="flex size-7 md:size-6 items-center justify-center rounded-md bg-primary-soft text-primary-soft-foreground"
        >
            <Icon name="auto_awesome" fontsize={16} fill />
        </div>
        <h2 class="text-base md:text-sm font-semibold tracking-tight text-foreground">Coach</h2>
    </div>

    <Button
        variant="ghost"
        size="icon-sm"
        class="text-muted-foreground hover:text-foreground"
        disabled={coachDisconnected}
        onclick={() => coach.newConversation()}
        aria-label="New chat"
        title="New chat"
    >
        <Icon name="add_comment" fontsize={19} />
    </Button>

    {#if coach.historyEnabled}
        <Button
            variant="ghost"
            size="icon-sm"
            onclick={() => (coach.historyViewOpen ? coach.closeConversationList() : coach.openConversationList())}
            aria-label="Conversation history"
            aria-expanded={coach.historyViewOpen}
            class={coach.historyViewOpen
                ? "bg-surface-container text-foreground"
                : "text-muted-foreground hover:text-foreground"}
            title="Conversation history"
        >
            <Icon name="history" fontsize={19} />
        </Button>
    {:else}
        <Button
            variant="ghost"
            size="icon-sm"
            disabled
            aria-label="Conversation history unavailable"
            title={isSignedIn
                ? "Turn on “Save conversations” to browse your history."
                : "Sign in to save conversations."}
        >
            <Icon name="history" fontsize={19} />
        </Button>
    {/if}

    <Button
        variant="ghost"
        size="icon-sm"
        class="text-muted-foreground hover:text-foreground"
        onclick={openFullPage}
        aria-label="Open full Coach page"
        title="Open full Coach page"
    >
        <Icon name="open_in_full" fontsize={18} />
    </Button>

    <CoachMoreMenu />

    <Button
        variant="ghost"
        size="icon-sm"
        class="text-muted-foreground hover:text-foreground"
        onclick={() => utilityPanel.close()}
        aria-label="Close Coach"
        title="Close Coach"
    >
        <Icon name="close" fontsize={19} />
    </Button>
</header>
