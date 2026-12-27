<script lang="ts" module>
    import type { AIChatQuickAction } from "#lib/components/ai-chat/index.js";

    export interface CoachInlineProps {
        quickActions?: readonly AIChatQuickAction[];
        /**
         * Render as a composer box roughly the size of the answer box it replaced,
         * with no transcript. This is what the trainer shows before the thread has
         * anything in it: entering Coach mode then costs a box-for-box swap instead
         * of collapsing the statement into a shelf to make room for an empty
         * transcript. The surface expands when the conversation earns the space.
         */
        compact?: boolean;
        /**
         * What a quick-action press *means*, for a surface whose actions carry state.
         * Defaults to sending the action's prompt, which is what a press means
         * everywhere else. The trainer overrides it because its hint chip is a rung of
         * a ladder it tracks: sending the prompt alone left the level untouched, so the
         * chip re-offered the same rung under a label promising the next one.
         */
        onQuickAction?: (action: AIChatQuickAction) => void;
        composerRef?: HTMLTextAreaElement | null;
        /** Space used by context, offers, and the composer, excluding the transcript. */
        chromeHeight?: number;
        class?: string;
        /** Problem statement collapse state in the trainer. */
        statementCollapsed?: boolean;
        onToggleStatement?: () => void;
        onSetStatementCollapsed?: (collapsed: boolean) => void;
        onClose?: () => void;
        closeLabel?: string;
    }
</script>

<script lang="ts">
    import { onMount } from "svelte";
    import { MediaQuery } from "svelte/reactivity";
    import {
        AIChatComposer,
        AIChatEmptyState,
        AIChatMessageList,
        AIChatQuickActions,
    } from "#lib/components/ai-chat/index.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { cn } from "#lib/utils.js";
    import CoachConnectionGate from "./coach-connection-gate.svelte";
    import CoachConversationList from "./coach-conversation-list.svelte";
    import CoachRequestInspector from "./coach-request-inspector.svelte";
    import CoachResumePrompt from "./coach-resume-prompt.svelte";

    let {
        quickActions = [],
        compact = false,
        onQuickAction,
        composerRef = $bindable(null),
        chromeHeight = $bindable(0),
        class: className,
        statementCollapsed = false,
        onToggleStatement,
        onSetStatementCollapsed,
        onClose,
        closeLabel = "Answer",
    }: CoachInlineProps = $props();

    function handleQuickAction(action: AIChatQuickAction) {
        if (onQuickAction) {
            onQuickAction(action);
            return;
        }
        if (action.mode === "prefill") {
            coach.draft = action.prompt;
            queueMicrotask(() => {
                if (!composerRef) return;
                composerRef.focus();
                composerRef.setSelectionRange(composerRef.value.length, composerRef.value.length);
            });
            return;
        }
        void coach.send(action.prompt);
    }

    // Mirrors AIChat: the composer floats over the transcript, and its measured
    // height becomes the transcript's bottom clearance. In compact mode nothing
    // floats — the composer is the last row of an auto-height box — so the
    // measurement is simply unused.
    let composerHeight = $state(0);
    let headerHeight = $state(0);
    const mobileQuery = new MediaQuery("(max-width: 767px)", false);

    // Drag/tap gesture on the Coach sheet seam: dragging upward expands Coach
    // (collapses the problem shelf); dragging downward restores the problem shelf.
    let dragStartY: number | null = null;
    let dragCommitted = false;

    function setCollapsed(next: boolean) {
        if (onSetStatementCollapsed) {
            onSetStatementCollapsed(next);
        } else if (next !== statementCollapsed) {
            onToggleStatement?.();
        }
    }

    function handleSeamPointerDown(event: PointerEvent) {
        if (!onToggleStatement && !onSetStatementCollapsed) return;
        dragStartY = event.clientY;
        dragCommitted = false;
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    }

    function handleSeamPointerMove(event: PointerEvent) {
        if (dragStartY === null || dragCommitted) return;
        const deltaY = event.clientY - dragStartY;
        if (deltaY <= -24) {
            dragCommitted = true;
            setCollapsed(true);
        } else if (deltaY >= 24) {
            dragCommitted = true;
            setCollapsed(false);
        }
    }

    function handleSeamPointerUp(event: PointerEvent) {
        if ((event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId)) {
            (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
        }
        dragStartY = null;
    }

    function handleSeamClick() {
        if (dragCommitted) {
            dragCommitted = false;
            return;
        }
        setCollapsed(!statementCollapsed);
    }

    $effect(() => {
        chromeHeight = compact || coach.historyViewOpen ? 0 : headerHeight + composerHeight;
    });

    // The section runs full-bleed so the transcript's scrollbar sits on the
    // trainer's outer edge (aligned with the statement shelf above); the
    // readable column is a rail *inside* each row instead.
    const rail = "mx-auto w-full max-w-[48rem]";

    onMount(() => {
        void coach.initialize();
    });
</script>

<section
    data-slot="coach-inline"
    data-compact={compact ? "" : undefined}
    class={cn(
        "relative flex min-h-0 flex-col border-t border-border/75 bg-background",
        compact
            ? "h-auto shadow-[0_-6px_16px_-12px_rgba(0,0,0,0.22)]"
            : "h-full max-md:rounded-t-2xl max-md:shadow-[0_-10px_28px_-14px_rgba(0,0,0,0.32)]",
        className,
    )}
    style="--ai-chat-composer-h: {compact || coach.historyViewOpen ? 0 : composerHeight}px;"
    aria-label="Coach mode"
>
    {#if compact}
        <!-- Soft scroll-fade scrim above the divider so tall statements and Asymptote
             diagrams visually fade into a clean scrollable shelf instead of hard-slicing. -->
        <div
            class="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-background via-background/70 to-transparent"
            aria-hidden="true"
        ></div>
    {/if}

    {#if coach.loading && !coach.initialized}
        {#if !compact}
            {@render sheetHeader(false)}
        {/if}
        <div
            class={cn(
                "flex items-center justify-center text-sm md:text-xs text-muted-foreground",
                compact ? "min-h-24" : "flex-1",
            )}
            aria-live="polite"
        >
            Loading Coach…
        </div>
    {:else if !coach.bootstrap || coach.connectionBlocked}
        {#if onClose}
            {@render sheetHeader(false)}
        {/if}
        <div class={cn("min-h-0 overflow-y-auto overscroll-contain", compact ? "max-h-[45dvh]" : "flex-1")}>
            <CoachConnectionGate compact={true} />
        </div>
    {:else}
        <div bind:clientHeight={headerHeight} class="shrink-0">
            {#if !compact}
                {@render sheetHeader(true)}

                <div class={cn(rail, "shrink-0")}>
                    <CoachRequestInspector />
                </div>
            {/if}
            {#if coach.resumePrompt}
                <!-- Above the transcript, not over it: the choice is which thread to attach
                     to, and the blank Coach behind it is already usable. -->
                <div class={cn(rail, "shrink-0 px-4 pb-1 pt-2")}>
                    <CoachResumePrompt />
                </div>
            {/if}
        </div>

        {#if !compact && coach.historyViewOpen}
            <!-- Replaces transcript and composer in trainer inline view when history is open.
                 Scoped strictly to the anchored problem so another problem's thread can never
                 be loaded underneath the problem on screen. -->
            <div class={cn("min-h-0 flex-1 overflow-hidden", rail)}>
                <CoachConversationList problemId={coach.workAnchor?.problemId ?? null} class="h-full min-h-0" />
            </div>
        {:else if !compact && coach.messages.length === 0}
            <AIChatEmptyState
                controller={coach}
                title="Work through this problem"
                description="Ask for a small hint, check an approach, or talk through the ideas without leaving the problem."
                quickActions={[]}
            />
        {:else if !compact}
            <AIChatMessageList
                controller={coach}
                assistantLabel="Coach"
                conversationLabel="Coach conversation"
                showAssistantByline={false}
                class="[scrollbar-gutter:stable_both-edges]"
                contentClass={rail}
            />
        {/if}

        {#if !coach.historyViewOpen}
            <!-- Floating over the transcript when there is one; the box's own last row
                 when there is not. `absolute` would collapse the compact section to
                 nothing, since an out-of-flow child contributes no height. -->
            <div
                bind:clientHeight={composerHeight}
                class={cn(
                    "z-10 mx-auto w-full max-w-[48rem]",
                    compact
                        ? "shrink-0"
                        : "pointer-events-none absolute inset-x-0 bottom-0 bg-background md:bg-transparent",
                    (!compact || !onClose) && mobileQuery.current && "pb-[calc(0.25rem+var(--safe-area-bottom))]",
                )}
            >
                <AIChatQuickActions
                    actions={quickActions}
                    layout="row"
                    disabled={coach.streaming}
                    class={cn("pointer-events-auto px-4", compact ? "pb-0 pt-2" : "pb-1 pt-2")}
                    onselect={handleQuickAction}
                />
                <AIChatComposer
                    controller={coach}
                    assistantLabel="Coach"
                    placeholder={mobileQuery.current ? "Ask Coach…" : "Ask Coach about this problem…"}
                    compact={compact || mobileQuery.current}
                    bind:textareaRef={composerRef}
                />
            </div>
        {/if}
        <div class="sr-only" aria-live="polite">
            {coach.liveAnnouncement}
        </div>
    {/if}
</section>

{#snippet sheetHeader(showThreadActions: boolean)}
    <div class="border-b border-border/40">
        {#if !compact && (onToggleStatement || onSetStatementCollapsed)}
            <button
                type="button"
                class="group/handle flex h-4 md:h-3.5 w-full cursor-ns-resize items-center justify-center pt-1 touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
                aria-label={statementCollapsed ? "Expand problem statement" : "Collapse problem statement"}
                aria-expanded={!statementCollapsed}
                title={statementCollapsed ? "Drag down or click to show problem" : "Drag up or click to expand Coach"}
                onpointerdown={handleSeamPointerDown}
                onpointermove={handleSeamPointerMove}
                onpointerup={handleSeamPointerUp}
                onpointercancel={handleSeamPointerUp}
                onclick={handleSeamClick}
            >
                <span
                    class="h-[3px] w-9 rounded-full bg-border/85 transition-colors group-hover/handle:bg-muted-foreground/65 group-active/handle:bg-muted-foreground"
                    aria-hidden="true"
                ></span>
            </button>
        {/if}

        <div
            class={cn(
                "mx-auto w-full max-w-[48rem] shrink-0 px-4 sm:px-6",
                mobileQuery.current
                    ? "grid h-10 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center pb-0.5"
                    : "flex h-9 items-center justify-between pb-0.5",
            )}
        >
            {#if mobileQuery.current}
                <div class="flex min-w-0 items-center justify-self-start">
                    {#if onClose}
                        <button
                            type="button"
                            class="-ml-2 inline-flex h-10 items-center gap-1 rounded-full px-2.5 text-[15px] font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                            onclick={onClose}
                            aria-label={`Return to ${closeLabel.toLowerCase()} mode`}
                        >
                            <Icon name="arrow_back" fontsize={20} class="shrink-0" />
                            <span>{closeLabel}</span>
                        </button>
                    {/if}
                </div>

                <div class="flex items-center justify-center gap-1.5 justify-self-center">
                    <Icon name="auto_awesome" fontsize={16} fill class="shrink-0 text-primary-soft-foreground" />
                    <span class="text-[15px] font-semibold tracking-tight text-foreground">Coach</span>
                </div>

                <div class="-mr-1.5 flex items-center gap-0.5 justify-self-end">
                    {#if showThreadActions}
                        {@render threadActions()}
                    {/if}
                </div>
            {:else}
                <div class="flex items-center gap-1.5">
                    <Icon name="auto_awesome" fontsize={16} fill class="shrink-0 text-primary-soft-foreground" />
                    <span class="text-[length:var(--density-text-sm,0.875rem)] font-semibold tracking-tight text-foreground"
                        >Coach</span
                    >
                </div>

                <div class="-mr-1.5 flex items-center gap-0.5">
                    {#if showThreadActions}
                        {@render threadActions()}
                    {/if}
                    {#if !compact && (onToggleStatement || onSetStatementCollapsed)}
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            class="text-muted-foreground hover:text-foreground"
                            onclick={() => setCollapsed(!statementCollapsed)}
                            aria-label={statementCollapsed ? "Show problem statement" : "Hide problem statement"}
                            aria-expanded={!statementCollapsed}
                            title={statementCollapsed ? "Show problem" : "Expand Coach"}
                        >
                            <Icon
                                name="expand_more"
                                fontsize={19}
                                class={cn("transition-transform duration-200", !statementCollapsed && "rotate-180")}
                            />
                        </Button>
                    {/if}
                </div>
            {/if}
        </div>
    </div>
{/snippet}

{#snippet threadActions()}
    <Button
        variant="ghost"
        size="icon-sm"
        class="text-muted-foreground hover:text-foreground"
        onclick={() => coach.newConversation()}
        aria-label="New chat"
        title="New chat"
        disabled={coach.streaming}
    >
        <Icon name="add_comment" fontsize={19} />
    </Button>

    {#if coach.historyEnabled}
        <Button
            variant="ghost"
            size="icon-sm"
            onclick={() =>
                coach.historyViewOpen
                    ? coach.closeConversationList()
                    : coach.openConversationList(coach.workAnchor?.problemId ?? null)}
            aria-label="Problem conversation history"
            aria-expanded={coach.historyViewOpen}
            class={cn(
                "text-muted-foreground hover:text-foreground",
                coach.historyViewOpen && "bg-surface-container text-foreground",
            )}
            title="Problem history"
        >
            <Icon name="history" fontsize={19} />
        </Button>
    {/if}
{/snippet}
