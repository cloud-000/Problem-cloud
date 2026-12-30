<script lang="ts">
    import { onMount, untrack } from "svelte";
    import { page } from "$app/state";
    import type { PageData } from "./$types";
    import { Modal } from "#lib/components/modal/index.js";
    import LazyLoadError from "#lib/components/LazyLoadError.svelte";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import {
        hasSharedPresetParams,
        markGuestQuickSetupDone,
        shouldAutoOpenGuestQuickSetup,
    } from "#lib/guest-app-shell.js";
    import { fetchAllSeries } from "#lib/library.js";
    import { buildFocusPracticeHandoff, type TourFocusId } from "#lib/onboarding/index.js";
    import { writePracticeHandoff } from "#lib/practice/handoff.js";
    import type { PracticeSessionRow } from "#lib/sessions.js";
    import type { PracticeSettings } from "#lib/trainer.js";
    import { createOnlineTrainerDataSource } from "#lib/trainer-data-source.js";
    import PracticeView from "./PracticeView.svelte";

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

    const needsFormatLookup = untrack(() => sessionParam !== "root" && Boolean(data.user));
    const needsGuestSetupCheck = untrack(() => sessionParam === "root" && !data.user);
    let resolved = $state(!needsFormatLookup);
    let guestSetupChecked = $state(!needsGuestSetupCheck);
    let quickSetupOpen = $state(false);
    let startingQuickSetup = $state(false);
    let practiceMountKey = $state(0);
    let testSession = $state<PracticeSessionRow | null>(null);
    let testViewRetry = $state(0);
    let tourRetry = $state(0);

    onMount(async () => {
        if (needsGuestSetupCheck) {
            if (hasSharedPresetParams(page.url)) {
                markGuestQuickSetupDone("dismissed");
            } else if (
                shouldAutoOpenGuestQuickSetup({
                    isAuthenticated: Boolean(data.user),
                    url: page.url,
                })
            ) {
                quickSetupOpen = true;
            }
            guestSetupChecked = true;
        }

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

    function dismissQuickSetup() {
        markGuestQuickSetupDone("dismissed");
        quickSetupOpen = false;
    }

    function finishQuickSetup() {
        markGuestQuickSetupDone("completed");
        quickSetupOpen = false;
    }

    async function startPracticeFromQuickSetup(focusId: TourFocusId | null) {
        if (startingQuickSetup) return;
        startingQuickSetup = true;
        try {
            markGuestQuickSetupDone("completed");
            if (focusId) {
                const rows = await fetchAllSeries(data.supabase).catch(() => []);
                const handoff = buildFocusPracticeHandoff(
                    focusId,
                    rows.map((row) => ({ value: String(row.id), label: row.name })),
                );
                if (handoff) {
                    writePracticeHandoff(handoff);
                    practiceMountKey += 1;
                }
            }
            quickSetupOpen = false;
        } finally {
            startingQuickSetup = false;
        }
    }

    let requestedSessionId = $derived.by(() => {
        if (!/^[1-9]\d*$/.test(sessionParam)) return null;
        const parsed = Number(sessionParam);
        return Number.isSafeInteger(parsed) ? parsed : null;
    });
</script>

{#if !resolved || !guestSetupChecked || quickSetupOpen}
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
    {#key testViewRetry}
        {#await import("./TestView.svelte")}
            <div
                class="flex h-full w-full flex-col items-center justify-center px-4 sm:px-6"
                role="status"
                aria-label="Loading test..."
            >
                <div class="w-full max-w-[48rem] space-y-3 py-4">
                    <Skeleton class="h-4 w-11/12 rounded-sm" />
                    <Skeleton class="h-4 w-full rounded-sm" />
                    <Skeleton class="h-4 w-4/5 rounded-sm" />
                </div>
            </div>
        {:then { default: TestView }}
            <TestView {data} {sessionParam} trainerSource={source} initialSession={testSession} backHref="tests" />
        {:catch}
            <LazyLoadError title="Couldn't load test view" fullHeight onRetry={() => (testViewRetry += 1)} />
        {/await}
    {/key}
{:else}
    {#key practiceMountKey}
        <PracticeView
            {data}
            {sessionParam}
            {requestedSessionId}
            {requestedProblem}
            {requestedRetryProblemId}
            {startReviewQueue}
            trainerSource={source}
        />
    {/key}
{/if}

<Modal
    bind:open={quickSetupOpen}
    variant="bare"
    class="bg-black/35 backdrop-blur-[2px] p-md"
    aria-labelledby="tour-step-title"
    onClose={dismissQuickSetup}
>
    {#if quickSetupOpen}
        <div
            class="w-full max-w-[48rem] rounded-xl border border-border bg-surface-container-lowest p-5 shadow-xl md:p-6"
        >
            {#key tourRetry}
                {#await import("../TourView.svelte") then { default: TourView }}
                    <TourView
                        layout="dialog"
                        username={null}
                        aiCoachEnabled={Boolean(data.aiCoachEnabled)}
                        busy={startingQuickSetup}
                        onskip={dismissQuickSetup}
                        onadvance={() => {}}
                        onfinish={finishQuickSetup}
                        onstartpractice={startPracticeFromQuickSetup}
                    />
                {:catch}
                    <LazyLoadError
                        title="Couldn't load quick setup"
                        onRetry={() => (tourRetry += 1)}
                        onClose={dismissQuickSetup}
                        closeLabel="Skip"
                    />
                {/await}
            {/key}
        </div>
    {/if}
</Modal>
