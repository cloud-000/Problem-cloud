<script lang="ts">
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import {
        Whiteboard,
        WhiteboardToolbar,
        WhiteboardPropertyCard,
        WhiteboardCommandCard,
        WhiteboardCompactControls,
        downloadBlob,
        toPngBlob,
        toSvgString,
    } from "#lib/components/whiteboard/index.js";
    import { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";
    import { hasWhiteboardInspector } from "#lib/components/whiteboard/control-policy.js";
    import { acknowledgeWhiteboardPersist } from "#lib/onboarding/index.js";

    const PERSIST_KEY = "whiteboard:page";

    // Restore the last session (browser-only; returns null during SSR) and start ready to draw.
    const restored = WhiteboardStore.restore(PERSIST_KEY);
    const store = new WhiteboardStore(restored ?? undefined, { initialTool: "pen" });

    let surface = $state<HTMLCanvasElement | null>(null);
    let propertiesOpen = $state(false);
    let mobileExportOpen = $state(false);
    let copiedAsy = $state(false);
    let mobileExportRoot = $state<HTMLDivElement | null>(null);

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

    // Debounced autosave with synchronous flush on undo/redo/clear and page unload/unmount.
    $effect(() => {
        return store.connectPersistence(PERSIST_KEY, {
            onPersist: (key, document) => acknowledgeWhiteboardPersist(key, document.items.length),
        });
    });

    async function copyAsy() {
        try {
            await navigator.clipboard.writeText(store.toAsy());
            copiedAsy = true;
            setTimeout(() => (copiedAsy = false), 1200);
        } catch {
            copiedAsy = false;
        }
        mobileExportOpen = false;
    }

    function downloadSvg() {
        mobileExportOpen = false;
        if (!surface) return;
        downloadBlob(new Blob([toSvgString(surface)], { type: "image/svg+xml" }), "sketch.svg");
    }

    async function downloadPng() {
        mobileExportOpen = false;
        if (!surface) return;
        try {
            downloadBlob(await toPngBlob(surface), "sketch.png");
        } catch {
            // export is best-effort
        }
    }

    function onDocumentPointerDown(event: PointerEvent) {
        if (mobileExportOpen && mobileExportRoot && !mobileExportRoot.contains(event.target as Node)) {
            mobileExportOpen = false;
        }
    }

    function onDocumentKeyDown(event: KeyboardEvent) {
        if (mobileExportOpen && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            mobileExportOpen = false;
        }
    }
</script>

<svelte:document onpointerdown={onDocumentPointerDown} onkeydown={onDocumentKeyDown} />

<svelte:head>
    <title>Whiteboard · ProblemCloud</title>
</svelte:head>

<div class="flex h-full min-h-0 overflow-hidden bg-surface-container-lowest">
    <div class="relative min-w-0 flex-1 overflow-hidden">
        <Whiteboard {store} shortcutsAlwaysActive zoomControlsClass="left-3 md:left-auto md:right-20" bind:surface />
        <WhiteboardCompactControls
            {store}
            class="absolute left-2 right-2 top-[max(0.5rem,var(--safe-area-top))] z-20 md:hidden"
        >
            {#snippet leading()}
                <div
                    class="flex items-center rounded-xl border border-border/60 bg-surface-container-lowest/95 p-1 shadow-sm backdrop-blur-(--backdrop-blur)"
                >
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        class="size-9"
                        href={resolve("")}
                        title="Back to home"
                        aria-label="Back to home"
                    >
                        <Icon name="arrow_back" aria-hidden="true" />
                    </Button>
                </div>
            {/snippet}
            {#snippet actions()}
                <div bind:this={mobileExportRoot} class="relative">
                    <Button
                        variant={mobileExportOpen ? "secondary" : "ghost"}
                        size="icon-sm"
                        class="size-9"
                        title="Export whiteboard"
                        aria-label="Export whiteboard"
                        aria-haspopup="menu"
                        aria-expanded={mobileExportOpen}
                        onclick={() => (mobileExportOpen = !mobileExportOpen)}
                    >
                        <Icon name="more_vert" aria-hidden="true" />
                    </Button>
                    {#if mobileExportOpen}
                        <div
                            role="menu"
                            aria-label="Export whiteboard"
                            class="absolute right-0 top-full z-40 mt-2 w-48 rounded-xl border border-border/70 bg-surface-container-lowest p-1 shadow-lg"
                        >
                            <button
                                type="button"
                                role="menuitem"
                                class="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted"
                                onclick={copyAsy}
                            >
                                <Icon name={copiedAsy ? "check" : "content_copy"} fontsize={16} aria-hidden="true" />
                                <span>{copiedAsy ? "Copied Asymptote" : "Copy Asymptote"}</span>
                            </button>
                            <button
                                type="button"
                                role="menuitem"
                                class="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted"
                                onclick={downloadSvg}
                            >
                                <Icon name="download" fontsize={16} aria-hidden="true" />
                                <span>Download SVG</span>
                            </button>
                            <button
                                type="button"
                                role="menuitem"
                                class="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted"
                                onclick={downloadPng}
                            >
                                <Icon name="image" fontsize={16} aria-hidden="true" />
                                <span>Download PNG</span>
                            </button>
                        </div>
                    {/if}
                </div>
            {/snippet}
        </WhiteboardCompactControls>
        <WhiteboardToolbar
            {store}
            orientation="vertical"
            propertiesOpen={visiblePropertiesOpen}
            onProperties={toggleProperties}
            class="absolute left-3 top-1/2 z-20 hidden -translate-y-1/2 md:flex"
        />
        <WhiteboardCommandCard {store} class="absolute right-3 top-3 z-20 hidden md:flex">
            {#snippet actions()}
                <Button
                    variant="ghost"
                    size="icon-sm"
                    title="Download SVG"
                    aria-label="Download SVG"
                    onclick={downloadSvg}
                >
                    <Icon name="download" aria-hidden="true" />
                </Button>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    title="Download PNG"
                    aria-label="Download PNG"
                    onclick={downloadPng}
                >
                    <Icon name="image" aria-hidden="true" />
                </Button>
            {/snippet}
        </WhiteboardCommandCard>
    </div>
    {#if visiblePropertiesOpen}
        <WhiteboardPropertyCard {store} docked onClose={closeProperties} class="hidden w-64 shrink-0 md:flex" />
    {/if}
</div>
