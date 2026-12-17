<script lang="ts">
    import { onMount, untrack } from "svelte";
    import type { PageData } from "./$types";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import type { PracticeSessionRow } from "#lib/sessions.js";
    import type { PracticeSettings } from "#lib/trainer.js";
    import { createOnlineTrainerDataSource } from "#lib/trainer-data-source.js";
    import PracticeView from "./PracticeView.svelte";
    import TestView from "./TestView.svelte";

    let {
        data,
        sessionParam,
        requestedProblem = null,
        requestedRetryProblemId = null,
        startReviewQueue = false,
    }: {
        data: PageData;
        sessionParam: string;
        requestedProblem?: number | null;
        requestedRetryProblemId?: number | null;
        startReviewQueue?: boolean;
    } = $props();
    const source = untrack(() =>
        createOnlineTrainerDataSource({
            supabase: data.supabase,
            userId: data.user?.id ?? null,
            sessionParam,
        }),
    );

    const needsFormatLookup = untrack(
        () => sessionParam !== "root" && Boolean(data.user),
    );
    let resolved = $state(!needsFormatLookup);
    let testSession = $state<PracticeSessionRow | null>(null);

    onMount(async () => {
        if (!needsFormatLookup) return;
        try {
            const loaded = await source.loadSession();
            const row = loaded?.row ?? null;
            const rawSettings = row?.settings as unknown as PracticeSettings | null;
            if (row && rawSettings?.format === "test") {
                testSession = row;
            }
        } catch {
            // Let PracticeView surface session-not-found or load errors cleanly.
        } finally {
            resolved = true;
        }
    });
    let requestedSessionId = $derived.by(() => {
        if (!/^[1-9]\d*$/.test(sessionParam)) return null;
        const parsed = Number(sessionParam);
        return Number.isSafeInteger(parsed) ? parsed : null;
    });
</script>

{#if !resolved}
    <div
        class="flex h-full w-full flex-col items-center justify-center px-4 sm:px-6"
        role="status"
        aria-label="Loading session..."
    >
        <div class="w-full max-w-[48rem] space-y-3 py-4">
            <Skeleton class="h-4 w-11/12 rounded-sm" />
            <Skeleton class="h-4 w-full rounded-sm" />
            <Skeleton class="h-4 w-4/5 rounded-sm" />
            <Skeleton class="h-4 w-2/3 rounded-sm" />
        </div>
    </div>
{:else if testSession}
    <TestView
        {data}
        {sessionParam}
        trainerSource={source}
        initialSession={testSession}
        backHref="tests"
    />
{:else}
    <PracticeView
        {data}
        {sessionParam}
        {requestedSessionId}
        {requestedProblem}
        {requestedRetryProblemId}
        {startReviewQueue}
        trainerSource={source}
    />
{/if}
