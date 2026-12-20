<script lang="ts">
    import { coach } from "#lib/state/coach.svelte.js";
    import CoachContextChips from "./coach-context-chips.svelte";
</script>

{#if coach.activeContexts.length > 0 || coach.detachedContexts.length > 0}
    <div
        class="flex shrink-0 items-center overflow-x-auto scrollbar-none border-b border-border/40 bg-transparent px-3 py-2 text-xs"
    >
        <CoachContextChips class="flex-nowrap" />
    </div>
{/if}
