<script lang="ts">
    import type { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";
    import { acknowledgeWhiteboardPersist } from "#lib/onboarding/index.js";
    import CompactControls from "./compact-controls.svelte";
    import Whiteboard from "./whiteboard.svelte";

    let {
        store,
        persistKey,
    }: {
        store: WhiteboardStore;
        persistKey?: string;
    } = $props();

    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    $effect(() => {
        const activeStore = store;
        const activeKey = persistKey;
        if (!activeKey) return;
        void activeStore.document;
        const persistSnapshot = () => {
            activeStore.persist(activeKey);
            acknowledgeWhiteboardPersist(activeKey, activeStore.document.items.length);
        };
        clearTimeout(saveTimer);
        saveTimer = setTimeout(persistSnapshot, 400);
        return () => {
            clearTimeout(saveTimer);
            persistSnapshot();
        };
    });
</script>

<div class="relative h-full min-h-0 overflow-hidden bg-background">
    <Whiteboard {store} shortcutsAlwaysActive />
    <CompactControls {store} class="absolute left-2 right-2 top-2 z-20" />
</div>
