<script lang="ts">
    import { onMount } from "svelte";
    import { toasts } from "#lib/state/toast.svelte.js";

    let {
        message = "Couldn't load this dialog. Check your connection and try again.",
        onReset,
    }: {
        message?: string;
        onReset: () => void;
    } = $props();

    onMount(() => {
        toasts.error(message);
        onReset();
    });
</script>
