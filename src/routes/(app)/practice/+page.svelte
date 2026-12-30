<script lang="ts">
    import type { PageData } from "./$types";
    import { onMount } from "svelte";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { ensureKaTeX } from "#lib/utils/katex-loader.js";
    import PracticeLaunchRoute from "./PracticeLaunchRoute.svelte";

    onMount(() => {
        void ensureKaTeX().catch(() => undefined);
    });

    let { data }: { data: PageData } = $props();

    let params = $derived(page.url.searchParams);
    let sessionParam = $derived(params.get("session"));
    let redirectToTests = $derived(
        sessionParam == null &&
            (params.has("sessions") ||
                params.has("mock_test") ||
                (params.has("create") && params.get("create") !== "practice")),
    );
    let requestedProblem = $derived.by(() => {
        const n = Number(params.get("problem"));
        return Number.isInteger(n) && n > 0 ? n : null;
    });
    let requestedRetryProblemId = $derived.by(() => {
        const n = Number(params.get("retry"));
        return Number.isInteger(n) && n > 0 ? n : null;
    });
    let startReviewQueue = $derived(params.get("review") === "1");

    // Retire the legacy session manager URLs by forwarding them to the dedicated
    // Tests destination while preserving mock/timed preset query parameters.
    $effect(() => {
        if (!redirectToTests) return;
        const next = new URLSearchParams(params.toString());
        next.delete("sessions");
        const qs = next.toString();
        void goto(resolve((qs ? `tests?${qs}` : "tests") as ""), { replaceState: true });
    });
</script>

<svelte:head>
    <link
        rel="preload"
        href="/fonts/source-serif-4-200-900-normal-latin.woff2"
        as="font"
        type="font/woff2"
        crossorigin="anonymous"
    />
    <title>Practice · ProblemCloud</title>
</svelte:head>

{#if !redirectToTests}
    {#key `${sessionParam ?? ""}:${requestedProblem ?? ""}:${requestedRetryProblemId ?? ""}:${startReviewQueue ? 1 : 0}`}
        <PracticeLaunchRoute {data} {sessionParam} {requestedProblem} {requestedRetryProblemId} {startReviewQueue} />
    {/key}
{/if}
