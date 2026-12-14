<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import type { ConversationSummary } from "#lib/ai/types.js";
    import { cn } from "#lib/utils.js";

    interface Props {
        conversation: ConversationSummary;
        active?: boolean;
        loading?: boolean;
        /** Set while a response streams; selection and archiving are unsafe until it stops. */
        disabled?: boolean;
        disabledReason?: string;
        onselect: (id: string) => void;
        onarchive: (id: string) => void;
    }

    let {
        conversation,
        active = false,
        loading = false,
        disabled = false,
        disabledReason,
        onselect,
        onarchive,
    }: Props = $props();

    let menuOpen = $state(false);
    let menuRef = $state<HTMLElement | null>(null);
    let menuButtonRef = $state<HTMLElement | null>(null);

    function handleWindowClick(event: MouseEvent) {
        if (!menuOpen) return;
        const target = event.target as Node | null;
        if (
            menuRef &&
            !menuRef.contains(target) &&
            menuButtonRef &&
            !menuButtonRef.contains(target)
        ) {
            menuOpen = false;
        }
    }

    function closeMenu(event: KeyboardEvent) {
        if (!menuOpen || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        menuOpen = false;
    }

    function archive() {
        menuOpen = false;
        onarchive(conversation.id);
    }

    const updatedLabel = $derived(formatUpdated(conversation.updatedAt));

    function formatUpdated(value: string): string {
        const updated = new Date(value);
        if (Number.isNaN(updated.getTime())) return "";
        const now = new Date();
        const sameDay = updated.toDateString() === now.toDateString();
        return sameDay
            ? updated.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
            : updated.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }
</script>

<svelte:window onkeydown={closeMenu} onclick={handleWindowClick} />

<div class="group relative">
    <button
        type="button"
        class={cn(
            "flex w-full flex-col gap-0.5 rounded-lg min-h-11 md:min-h-0 py-2 pl-2.5 pr-12 md:pr-9 text-left transition-colors",
            "hover:bg-surface-container focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
            active && "bg-surface-container",
            disabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
        )}
        aria-current={active ? "true" : undefined}
        disabled={disabled || loading}
        title={disabled ? disabledReason : undefined}
        onclick={() => onselect(conversation.id)}
    >
        <span class="flex w-full items-center gap-2">
            {#if active}
                <span class="size-2 shrink-0 rounded-full bg-primary-foreground" aria-hidden="true"></span>
            {/if}
            <span class="min-w-0 flex-1 truncate text-[15px] md:text-[13px] font-medium text-foreground">
                {conversation.title}
            </span>
            {#if loading}
                <Icon name="progress_activity" fontsize={15} class="shrink-0 animate-spin text-muted-foreground" />
            {:else}
                <span class="shrink-0 text-xs text-muted-foreground">{updatedLabel}</span>
            {/if}
        </span>
        {#if conversation.preview}
            <span class="line-clamp-1 text-[13px] md:text-xs text-muted-foreground">
                {conversation.preview}
            </span>
        {/if}
        {#if active}
            <span class="sr-only">Current conversation</span>
        {/if}
    </button>

    <div bind:this={menuButtonRef} class="absolute right-1 top-0 md:top-1.5">
        <button
            type="button"
            class={cn(
                "flex size-11 md:size-6 items-center justify-center rounded-md text-muted-foreground",
                "opacity-100 md:opacity-0 [@media(hover:none)]:opacity-100 transition-opacity hover:bg-surface-container-high hover:text-foreground",
                "group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-primary",
                menuOpen && "opacity-100",
                disabled && "hidden",
            )}
            aria-label="Conversation options"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            disabled={disabled}
            onclick={() => (menuOpen = !menuOpen)}
        >
            <Icon name="more_horiz" fontsize={16} />
        </button>
    </div>

    {#if menuOpen}
        <div
            bind:this={menuRef}
            class="absolute right-1 top-11 md:top-8 z-70 w-36 rounded-lg border border-border/70 bg-surface-container-lowest p-1 shadow-xl"
            role="menu"
        >
            <button
                type="button"
                class="flex min-h-11 md:min-h-0 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-foreground hover:bg-surface-container"
                role="menuitem"
                onclick={archive}
            >
                <Icon name="archive" fontsize={15} />
                Archive
            </button>
        </div>
    {/if}
</div>
