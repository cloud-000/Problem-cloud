<script lang="ts">
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";
    import type { PageData } from "./$types";
    import DownloadedPracticeRoute from "./DownloadedPracticeRoute.svelte";
    import GuestPracticeRoute from "./GuestPracticeRoute.svelte";
    import OnlinePracticeRoute from "./OnlinePracticeRoute.svelte";

    let {
        data,
        sessionParam,
        requestedProblem = null,
        requestedRetryProblemId = null,
        startReviewQueue = false,
    }: {
        data: PageData;
        sessionParam: string | null;
        requestedProblem?: number | null;
        requestedRetryProblemId?: number | null;
        startReviewQueue?: boolean;
    } = $props();

    const useLocalAtLaunch = offlineMode.effective === "local";
    const isLocalOfflineSession = $derived(Boolean(sessionParam && /^-[1-9]\d*$/.test(sessionParam)));
</script>

{#if useLocalAtLaunch || isLocalOfflineSession}
    <DownloadedPracticeRoute
        {data}
        requestedSessionId={sessionParam}
        {requestedProblem}
        {requestedRetryProblemId}
        {startReviewQueue}
    />
{:else if !data.user && sessionParam?.startsWith("guest:")}
    <GuestPracticeRoute {data} {sessionParam} />
{:else}
    <OnlinePracticeRoute
        {data}
        sessionParam={sessionParam ?? "root"}
        {requestedProblem}
        {requestedRetryProblemId}
        {startReviewQueue}
    />
{/if}
