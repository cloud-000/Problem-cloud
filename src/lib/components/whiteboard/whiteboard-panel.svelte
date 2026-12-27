<script lang="ts" module>
    import { browser } from "$app/env";
    import type { WhiteboardToolKind } from "#lib/state/whiteboard.svelte.js";

    const SCRATCHPAD_TOOL_STORAGE_KEY = "whiteboard:scratchpad-tool";
    const VALID_TOOLS = new Set<WhiteboardToolKind>([
        "select",
        "pan",
        "pen",
        "line",
        "rectangle",
        "arc",
        "point",
        "label",
        "eraser",
    ]);

    let rememberedScratchpadTool: WhiteboardToolKind | null = null;

    function getRememberedScratchpadTool(): WhiteboardToolKind {
        if (rememberedScratchpadTool) return rememberedScratchpadTool;
        if (browser) {
            try {
                const stored = sessionStorage.getItem(SCRATCHPAD_TOOL_STORAGE_KEY);
                if (stored && VALID_TOOLS.has(stored as WhiteboardToolKind)) {
                    rememberedScratchpadTool = stored as WhiteboardToolKind;
                    return rememberedScratchpadTool;
                }
            } catch {
                // Storage is best-effort.
            }
        }
        rememberedScratchpadTool = "pen";
        return rememberedScratchpadTool;
    }

    function setRememberedScratchpadTool(tool: WhiteboardToolKind): void {
        rememberedScratchpadTool = tool;
        if (!browser) return;
        try {
            sessionStorage.setItem(SCRATCHPAD_TOOL_STORAGE_KEY, tool);
        } catch {
            // Storage is best-effort.
        }
    }
</script>

<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import type { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
    import { acknowledgeWhiteboardPersist } from "#lib/onboarding/index.js";
    import CommandCard from "./command-card.svelte";
    import PropertyCard from "./property-card.svelte";
    import Toolbar from "./toolbar.svelte";
    import Whiteboard from "./whiteboard.svelte";
    import { hasWhiteboardInspector } from "./control-policy";

    let {
        store,
        persistKey,
    }: {
        store: WhiteboardStore;
        persistKey?: string;
    } = $props();

    let panelRoot = $state<HTMLDivElement | null>(null);
    let toolbarRoot = $state<HTMLDivElement | null>(null);
    let propertiesOpen = $state(false);
    let compactSheet = $state(false);
    let syncedStore: WhiteboardStore | null = null;

    const propertiesAvailable = $derived(hasWhiteboardInspector(store));
    const visiblePropertiesOpen = $derived(propertiesOpen && propertiesAvailable);

    // Default embedded Scratchpad to Freehand pen and preserve the user's chosen
    // tool across problem switches / store swaps.
    $effect(() => {
        const activeStore = store;
        const currentTool = activeStore.toolKind;
        if (syncedStore !== activeStore) {
            syncedStore = activeStore;
            const preferredTool = getRememberedScratchpadTool();
            if (currentTool !== preferredTool) {
                activeStore.setTool(preferredTool);
            }
            return;
        }
        setRememberedScratchpadTool(currentTool);
    });

    // Debounced autosave with synchronous flush on undo/redo/clear and page unload/unmount.
    $effect(() => {
        const activeStore = store;
        const activeKey = persistKey;
        if (!activeKey) return;
        return activeStore.connectPersistence(activeKey, {
            onPersist: (key, document) => acknowledgeWhiteboardPersist(key, document.items.length),
        });
    });

    function closeProperties() {
        store.commitPropertyEdit();
        propertiesOpen = false;
    }

    function toggleProperties() {
        if (visiblePropertiesOpen) closeProperties();
        else propertiesOpen = true;
    }

    function toggleMobileSheetHeight() {
        const shell = panelRoot?.closest<HTMLElement>('[data-slot="resizable-panel"]');
        const resizeHandle = shell?.querySelector<HTMLButtonElement>('button[aria-label="Resize top"]');
        if (!resizeHandle) return;
        const nextCompact = !compactSheet;
        const key = nextCompact ? "ArrowDown" : "ArrowUp";
        for (let step = 0; step < 5; step++) {
            resizeHandle.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey: true, cancelable: true }));
        }
        compactSheet = nextCompact;
    }

    function onDocumentPointerDown(event: PointerEvent) {
        if (propertiesOpen && toolbarRoot && !toolbarRoot.contains(event.target as Node)) {
            closeProperties();
        }
    }

    function onDocumentKeyDown(event: KeyboardEvent) {
        if (propertiesOpen && event.key === "Escape") {
            store.cancelPropertyEdit();
            propertiesOpen = false;
        }
    }
</script>

<svelte:document onpointerdown={onDocumentPointerDown} onkeydown={onDocumentKeyDown} />

<div bind:this={panelRoot} data-whiteboard-panel class="flex h-full min-h-0 flex-col bg-background">
    <header
        class="relative z-30 flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-surface-container-lowest/95 px-2.5 py-1.5"
    >
        <div class="flex min-w-0 items-center gap-2">
            <span class="h-1 w-6 shrink-0 rounded-full bg-border md:hidden" aria-hidden="true"></span>
            <h2 class="truncate text-xs font-semibold tracking-tight text-foreground">Scratchpad</h2>
        </div>
        <div class="flex shrink-0 items-center gap-1">
            <CommandCard {store} compact inline />
            <div class="mx-0.5 h-4 w-px bg-border/60"></div>
            <Button
                variant="ghost"
                size="icon-xs"
                class="md:hidden"
                title={compactSheet ? "Expand scratchpad" : "Shrink scratchpad to view problem"}
                aria-label={compactSheet ? "Expand scratchpad" : "Shrink scratchpad to view problem"}
                aria-pressed={compactSheet}
                onclick={toggleMobileSheetHeight}
            >
                <Icon name={compactSheet ? "expand_less" : "expand_more"} aria-hidden="true" />
            </Button>
            <Button
                variant="ghost"
                size="icon-xs"
                title="Close scratchpad"
                aria-label="Close scratchpad"
                onclick={() => utilityPanel.close()}
            >
                <Icon name="close" aria-hidden="true" />
            </Button>
        </div>
    </header>

    <div class="relative min-h-0 flex-1 overflow-hidden">
        <Whiteboard {store} shortcutsAlwaysActive />
        <div
            bind:this={toolbarRoot}
            class="pointer-events-none absolute left-2 right-2 top-2 z-20 flex flex-col items-center"
        >
            <Toolbar
                {store}
                class="pointer-events-auto max-w-full"
                propertiesOpen={visiblePropertiesOpen}
                onProperties={propertiesAvailable ? toggleProperties : undefined}
            />
            {#if visiblePropertiesOpen}
                <PropertyCard
                    {store}
                    onClose={closeProperties}
                    class="pointer-events-auto mt-2 w-[min(20rem,calc(100vw-1rem))] max-w-full"
                />
            {/if}
        </div>
    </div>
</div>

<style>
    /* Keep the problem statement readable above the mobile Scratchpad sheet while preserving tap-to-close. */
    :global(button[aria-label]:has(+ .utility-panel-shell [data-whiteboard-panel])) {
        background-color: rgb(0 0 0 / 0.12);
        backdrop-filter: none;
    }
</style>
