<script lang="ts">
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";
    import LazyLoadError from "#lib/components/LazyLoadError.svelte";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import type { PageData } from "./$types";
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
    let routeRetry = $state(0);
</script>

{#if useLocalAtLaunch || isLocalOfflineSession}
    {#key routeRetry}
        {#await import("./DownloadedPracticeRoute.svelte")}
            <div class="flex h-full w-full items-center justify-center px-4">
                <div class="w-full max-w-[48rem] space-y-3 py-4">
                    <Skeleton class="h-4 w-11/12 rounded-sm" />
                    <Skeleton class="h-4 w-4/5 rounded-sm" />
                </div>
            </div>
        {:then { default: DownloadedPracticeRoute }}
            <DownloadedPracticeRoute
                {data}
                requestedSessionId={sessionParam}
                {requestedProblem}
                {requestedRetryProblemId}
                {startReviewQueue}
            />
        {:catch}
            <LazyLoadError
                title="Couldn't load offline practice"
                fullHeight
                onRetry={() => (routeRetry += 1)}
            />
        {/await}
    {/key}
{:else if !data.user && sessionParam?.startsWith("guest:")}
    {#key routeRetry}
        {#await import("./GuestPracticeRoute.svelte")}
            <div class="flex h-full w-full items-center justify-center px-4">
                <div class="w-full max-w-[48rem] space-y-3 py-4">
                    <Skeleton class="h-4 w-11/12 rounded-sm" />
                    <Skeleton class="h-4 w-4/5 rounded-sm" />
                </div>
            </div>
        {:then { default: GuestPracticeRoute }}
            <GuestPracticeRoute {data} {sessionParam} />
        {:catch}
            <LazyLoadError
                title="Couldn't load guest practice"
                fullHeight
                onRetry={() => (routeRetry += 1)}
            />
        {/await}
    {/key}
{:else}
    <OnlinePracticeRoute
        {data}
        sessionParam={sessionParam ?? "root"}
        {requestedProblem}
        {requestedRetryProblemId}
        {startReviewQueue}
    />
{/if}
