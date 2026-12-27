<script lang="ts">
    import type { Snippet } from "svelte";
    import { cn } from "#lib/utils.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import type { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";

    let {
        store,
        class: className,
        actions,
        compact = false,
        inline = false,
    }: {
        store: WhiteboardStore;
        class?: string;
        actions?: Snippet;
        compact?: boolean;
        /** Render without outer floating card chrome (e.g. inside a sheet header). */
        inline?: boolean;
    } = $props();

    let copied = $state(false);
    let confirmClearOpen = $state(false);
    let clearContainer = $state<HTMLDivElement | null>(null);

    const hasItems = $derived(store.document.items.length > 0);
    const buttonSize = $derived(inline ? "icon-xs" : "icon-sm");
    const buttonClass = $derived(compact && !inline ? "size-9 md:size-8" : undefined);

    $effect(() => {
        if (!hasItems && confirmClearOpen) {
            confirmClearOpen = false;
        }
    });

    async function copyAsy() {
        try {
            await navigator.clipboard.writeText(store.toAsy());
            copied = true;
            setTimeout(() => (copied = false), 1200);
        } catch {
            copied = false;
        }
    }

    function requestClearAll() {
        if (!hasItems) return;
        confirmClearOpen = !confirmClearOpen;
    }

    function confirmClearAll() {
        confirmClearOpen = false;
        store.clearAll();
    }

    function onDocumentPointerDown(event: PointerEvent) {
        if (confirmClearOpen && clearContainer && !clearContainer.contains(event.target as Node)) {
            confirmClearOpen = false;
        }
    }

    function onDocumentKeyDown(event: KeyboardEvent) {
        if (confirmClearOpen && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            confirmClearOpen = false;
        }
    }
</script>

<svelte:document onpointerdown={onDocumentPointerDown} onkeydown={onDocumentKeyDown} />

<div
    class={cn(
        "flex items-center gap-0.5",
        !inline &&
            "rounded-xl border border-border/60 bg-surface-container-lowest/95 p-1 shadow-sm backdrop-blur-(--backdrop-blur)",
        className,
    )}
    role="toolbar"
    aria-label="Whiteboard commands"
>
    <Button
        variant="ghost"
        size={buttonSize}
        class={buttonClass}
        title="Undo"
        aria-label="Undo"
        disabled={!store.canUndo}
        onclick={() => store.undo()}
    >
        <Icon name="undo" aria-hidden="true" />
    </Button>
    <Button
        variant="ghost"
        size={buttonSize}
        class={buttonClass}
        title="Redo"
        aria-label="Redo"
        disabled={!store.canRedo}
        onclick={() => store.redo()}
    >
        <Icon name="redo" aria-hidden="true" />
    </Button>
    <Button
        variant="ghost"
        size={buttonSize}
        class={buttonClass}
        title="Delete selection"
        aria-label="Delete selection"
        disabled={store.selection.length === 0 && !store.selectedConstraintId && !store.selectedDimensionId}
        onclick={() => store.deleteSelected()}
    >
        <Icon name="delete" aria-hidden="true" />
    </Button>
    <div bind:this={clearContainer} class="relative">
        <Button
            variant={confirmClearOpen ? "destructive" : "ghost"}
            size={buttonSize}
            class={buttonClass}
            title="Clear all"
            aria-label="Clear all"
            aria-haspopup="dialog"
            aria-expanded={confirmClearOpen}
            disabled={!hasItems}
            onclick={requestClearAll}
        >
            <Icon name="delete_sweep" aria-hidden="true" />
        </Button>
        {#if confirmClearOpen && hasItems}
            <div
                role="alertdialog"
                aria-label="Confirm clear canvas"
                class="absolute right-0 top-full z-40 mt-2 w-56 rounded-xl border border-border/70 bg-surface-container-lowest p-3 shadow-lg"
            >
                <p class="text-xs font-semibold text-foreground">Clear entire canvas?</p>
                <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    This removes all strokes and shapes. You can still Undo right after.
                </p>
                <div class="mt-2.5 flex items-center justify-end gap-1.5">
                    <Button variant="ghost" size="xs" onclick={() => (confirmClearOpen = false)}>Cancel</Button>
                    <Button variant="destructive" size="xs" onclick={confirmClearAll}>Clear all</Button>
                </div>
            </div>
        {/if}
    </div>
    {#if !compact}
        <Button
            variant="ghost"
            size="icon-sm"
            title={copied ? "Copied!" : "Copy Asymptote"}
            aria-label={copied ? "Copied Asymptote" : "Copy Asymptote"}
            onclick={copyAsy}
        >
            <Icon name={copied ? "check" : "content_copy"} aria-hidden="true" />
        </Button>
    {/if}
    {@render actions?.()}
</div>
