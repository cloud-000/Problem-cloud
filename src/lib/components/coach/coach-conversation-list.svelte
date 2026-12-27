<script lang="ts" module>
    export interface CoachConversationListProps {
        /**
         * The "back to conversation" control. Present when the list *replaces* the
         * transcript (the panel, inline Practice, and `/coach` below its rail breakpoint);
         * absent when it is docked beside a transcript that never went away.
         */
        showBack?: boolean;
        /**
         * When set, scopes the history feed to conversations anchored to this canonical
         * problem so inline Practice / Test Review never loads an unrelated problem's
         * thread underneath the problem on screen.
         */
        problemId?: number | null;
        class?: string;
    }
</script>

<script lang="ts">
    import { untrack } from "svelte";
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { groupConversations } from "#lib/ai/conversations.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { safeToggleHistory } from "#lib/state/coach-history.svelte.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { cn } from "#lib/utils.js";
    import CoachConversationRow from "./coach-conversation-row.svelte";

    let { showBack = true, problemId = null, class: className }: CoachConversationListProps = $props();

    const STREAMING_HINT = "Stop the response before switching conversations.";

    let savingHistory = $state(false);
    const isSignedIn = $derived(Boolean(page.data.user));
    const coachDisconnected = $derived(!coach.enabled || !coach.bootstrap || coach.connectionBlocked);
    const scoped = $derived(problemId != null);
    const feed = $derived(coach.historyFeed(problemId));
    const groups = $derived(groupConversations(feed.conversations));

    const showEmpty = $derived(feed.loaded && feed.conversations.length === 0 && !feed.loading && !feed.error);
    const showInitialLoading = $derived(feed.loading && !feed.loaded);

    $effect(() => {
        const enabled = coach.historyEnabled;
        const pid = problemId;
        if (!enabled) return;
        untrack(() => {
            void coach.ensureConversations(pid);
        });
    });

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
                onEnabled: () => coach.ensureConversations(problemId),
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

<div class={cn("flex min-h-0 flex-1 flex-col", className)}>
    <div class="flex items-center gap-1 border-b border-border/40 px-4 md:px-3 py-2.5 md:py-2">
        {#if showBack}
            <Button
                variant="ghost"
                size="icon-sm"
                onclick={() => coach.closeConversationList()}
                aria-label="Back to conversation"
            >
                <Icon name="arrow_back" fontsize={19} />
            </Button>
        {/if}
        <h3
            class={cn(
                "mr-auto text-[15px] md:text-sm font-semibold tracking-tight text-foreground",
                !showBack && "px-1.5",
            )}
        >
            {scoped ? "Problem history" : "History"}
        </h3>
        {#if scoped}
            <a
                href={resolve("coach")}
                class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-surface-container hover:text-foreground"
            >
                All history
                <Icon name="arrow_forward" fontsize={14} />
            </a>
        {/if}
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-2.5 md:px-2 py-2.5 md:py-2">
        <Button
            variant="ghost"
            size="sm"
            class="mb-2 w-full justify-start gap-2 font-medium"
            disabled={coachDisconnected}
            onclick={() => coach.newConversation()}
        >
            <Icon name="add_comment" fontsize={18} />
            New chat
        </Button>

        {#if !coach.historyEnabled}
            {#if isSignedIn}
                <div class="mx-1 mt-1 rounded-xl border border-border/60 bg-surface-container-low/60 p-3.5">
                    <label class="flex cursor-pointer items-start gap-2.5 text-sm md:text-xs">
                        <input
                            type="checkbox"
                            class="mt-0.5 rounded border-border text-primary focus:ring-ring"
                            checked={coach.historyEnabled}
                            disabled={savingHistory}
                            onchange={toggleHistory}
                        />
                        <span>
                            <span class="block font-medium text-foreground">Save conversations</span>
                            <span class="mt-0.5 block leading-5 md:leading-4 text-muted-foreground">
                                Turn this on to save and browse your Coach history.
                            </span>
                        </span>
                    </label>
                </div>
            {:else}
                <div class="mx-1 mt-1 rounded-xl border border-border/60 bg-surface-container-low/60 p-3.5 text-center">
                    <p class="text-sm md:text-xs leading-5 text-muted-foreground">
                        Sign in to save conversations and browse your Coach history.
                    </p>
                    <div class="mt-3 flex flex-wrap items-center justify-center gap-2">
                        <Button size="sm" href={resolve("auth/login")}>Log in</Button>
                        <Button size="sm" variant="outline" href={resolve("auth/signup")}>Sign up</Button>
                    </div>
                </div>
            {/if}
        {:else if showInitialLoading}
            <p class="px-3 py-6 text-center text-sm md:text-xs text-muted-foreground" aria-live="polite">
                Loading conversations…
            </p>
        {:else if feed.error && feed.conversations.length === 0}
            <div class="px-3 py-6 text-center">
                <p class="text-sm md:text-xs leading-6 md:leading-5 text-muted-foreground">
                    {feed.error.message}
                </p>
                <Button size="sm" variant="outline" class="mt-3" onclick={() => coach.retryConversationList(problemId)}>
                    Try again
                </Button>
            </div>
        {:else if showEmpty}
            <p class="px-3 py-6 text-center text-sm md:text-xs leading-6 md:leading-5 text-muted-foreground">
                {scoped
                    ? "No saved chats for this problem yet."
                    : "No saved conversations yet. Your chats will appear here once you send a message."}
            </p>
        {:else}
            {#if coach.streaming}
                <p
                    class="mx-1 mb-2 rounded-lg bg-surface-container px-3 py-2 text-[13px] md:text-xs leading-5 md:leading-4 text-muted-foreground"
                >
                    {STREAMING_HINT}
                </p>
            {/if}
            {#each groups as group (group.label)}
                <section class="mb-3">
                    <h4 class="px-2.5 py-1.5 md:py-1 text-xs font-medium tracking-wide text-muted-foreground">
                        {group.label}
                    </h4>
                    <ul class="flex flex-col gap-0.5">
                        {#each group.conversations as conversation (conversation.id)}
                            <li>
                                <CoachConversationRow
                                    {conversation}
                                    active={conversation.id === coach.conversationId}
                                    loading={coach.loadingConversationId === conversation.id}
                                    disabled={coach.streaming}
                                    disabledReason={STREAMING_HINT}
                                    onselect={(id) => coach.selectConversation(id)}
                                    onarchive={(id) => coach.archiveConversation(id)}
                                />
                            </li>
                        {/each}
                    </ul>
                </section>
            {/each}

            {#if feed.error}
                <p class="px-2.5 py-2 text-center text-xs leading-4 text-muted-foreground" role="status">
                    {feed.error.message}
                </p>
            {/if}

            {#if feed.cursor}
                <Button
                    variant="ghost"
                    size="sm"
                    class="w-full text-xs"
                    disabled={feed.loading}
                    onclick={() => coach.loadMoreConversations(problemId)}
                >
                    {feed.loading ? "Loading…" : "Load more"}
                </Button>
            {/if}
        {/if}
    </div>
</div>
