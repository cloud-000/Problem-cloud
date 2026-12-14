<script lang="ts">
    import type { PageData } from "./$types";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import OfflinePracticeRoute from "./OfflinePracticeRoute.svelte";
    import PracticeLaunchRoute from "./PracticeLaunchRoute.svelte";

    let { data }: { data: PageData } = $props();

    let params = $derived(page.url.searchParams);
    let sessionParam = $derived(params.get("session"));
    let redirectToTests = $derived(
        sessionParam == null &&
            (params.has("sessions") ||
                params.has("mock_test") ||
                (params.has("create") && params.get("create") !== "practice")),
    );
    let offlinePackage = $derived(params.get("offlinePackage"));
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
    <link rel="preload" href="/fonts/source-serif-4-200-900-normal-latin.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
    <title>Practice · ProblemCloud</title>
</svelte:head>

{#if offlinePackage != null}
    {#key offlinePackage}
        <OfflinePracticeRoute {data} packageId={offlinePackage} />
    {/key}
{:else if !redirectToTests}
    {#key `${sessionParam ?? ""}:${requestedProblem ?? ""}:${requestedRetryProblemId ?? ""}:${startReviewQueue ? 1 : 0}`}
        <PracticeLaunchRoute
            {data}
            {sessionParam}
            {requestedProblem}
            {requestedRetryProblemId}
            {startReviewQueue}
        />
    {/key}
{/if}
