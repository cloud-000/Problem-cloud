<script lang="ts">
    import type { Snippet } from "svelte";
    import { cn } from "#lib/utils.js";
    import type { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";
    import Toolbar from "./toolbar.svelte";
    import CommandCard from "./command-card.svelte";
    import PropertyCard from "./property-card.svelte";
    import { hasWhiteboardInspector } from "./control-policy";

    let {
        store,
        class: className,
        showPan = true,
        showProperties = true,
        leading,
        actions,
    }: {
        store: WhiteboardStore;
        class?: string;
        showPan?: boolean;
        showProperties?: boolean;
        /** Optional top-left navigation chrome (e.g. mobile Back / Home button). */
        leading?: Snippet;
        /** Optional extra action buttons rendered inside the command card (e.g. mobile export menu). */
        actions?: Snippet;
    } = $props();

    let root: HTMLDivElement | null = null;
    let propertiesOpen = $state(false);
    const propertiesAvailable = $derived(hasWhiteboardInspector(store));
    const visiblePropertiesOpen = $derived(propertiesOpen && propertiesAvailable);

    function closeProperties() {
        store.commitPropertyEdit();
        propertiesOpen = false;
    }

    function toggleProperties() {
        if (visiblePropertiesOpen) closeProperties();
        else propertiesOpen = true;
    }

    function onDocumentPointerDown(event: PointerEvent) {
        if (propertiesOpen && root && !root.contains(event.target as Node)) closeProperties();
    }

    function onDocumentKeyDown(event: KeyboardEvent) {
        if (propertiesOpen && event.key === "Escape") {
            store.cancelPropertyEdit();
            propertiesOpen = false;
        }
    }

    function attachRoot(node: HTMLDivElement) {
        root = node;
        return () => {
            root = null;
        };
    }
</script>

<svelte:document onpointerdown={onDocumentPointerDown} onkeydown={onDocumentKeyDown} />

<div {@attach attachRoot} class={cn("pointer-events-none relative flex min-w-0 flex-col gap-1.5", className)}>
    {#if leading || actions}
        <div class="flex min-w-0 items-center justify-between gap-2">
            <div class="pointer-events-auto shrink-0">
                {@render leading?.()}
            </div>
            <CommandCard {store} compact {actions} class="pointer-events-auto shrink-0" />
        </div>
        <div class="flex min-w-0 justify-center">
            <Toolbar
                {store}
                {showPan}
                class="pointer-events-auto min-w-0"
                propertiesOpen={visiblePropertiesOpen}
                onProperties={showProperties && propertiesAvailable ? toggleProperties : undefined}
            />
        </div>
    {:else}
        <div class="flex min-w-0 flex-wrap items-start justify-center gap-1.5">
            <Toolbar
                {store}
                {showPan}
                class="pointer-events-auto min-w-0"
                propertiesOpen={visiblePropertiesOpen}
                onProperties={showProperties && propertiesAvailable ? toggleProperties : undefined}
            />
            <CommandCard {store} compact class="pointer-events-auto shrink-0" />
        </div>
    {/if}
    {#if showProperties && visiblePropertiesOpen}
        <PropertyCard
            {store}
            onClose={closeProperties}
            class="pointer-events-auto absolute left-0 top-full z-30 mt-2 w-[min(20rem,calc(100vw-1rem))] max-w-full"
        />
    {/if}
</div>
