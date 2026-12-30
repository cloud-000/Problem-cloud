<script lang="ts">
    import { onMount } from "svelte";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { Modal } from "#lib/components/modal/index.js";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import { markGuestQuickSetupDone, shouldAutoOpenGuestQuickSetup } from "#lib/guest-app-shell.js";
    import { fetchAllSeries } from "#lib/library.js";
    import { buildFocusPracticeHandoff, type TourFocusId } from "#lib/onboarding/index.js";
    import { writePracticeHandoff } from "#lib/practice/handoff.js";
    import type { PracticeSessionRow } from "#lib/sessions.js";
    import type { PracticeSettings } from "#lib/trainer.js";
    import { createGuestTrainerDataSource } from "#lib/trainer-data-source.js";
    import type { TrainerDataSource } from "#lib/trainer-data-source.js";
    import TourView from "../TourView.svelte";
    import PracticeView from "./PracticeView.svelte";
    import TestView from "./TestView.svelte";
    import type { PageData } from "./$types";

    let { data, sessionParam }: { data: PageData; sessionParam: string | null } = $props();
    // Navigation clears the query string before this keyed component is destroyed.
    // Keep that teardown state harmless instead of calling `.slice()` on null.
    let sessionId = $derived(sessionParam?.startsWith("guest:") ? Number(sessionParam.slice("guest:".length)) : null);
    let source = $state<TrainerDataSource | null>(null);
    let resolved = $state(false);
    let testSession = $state<PracticeSessionRow | null>(null);
    let quickSetupOpen = $state(false);
    let startingQuickSetup = $state(false);

    // Guest sessions live in IndexedDB, which only exists in the browser. Defer the
    // data source — and its repository open — until after hydration so SSR can safely
    // render this route.
    onMount(async () => {
        if (sessionId == null || !Number.isSafeInteger(sessionId) || sessionId <= 0) {
            void goto(resolve("practice"), { replaceState: true });
            return;
        }
        const nextSource = createGuestTrainerDataSource({ supabase: data.supabase, sessionId });
        source = nextSource;
        try {
            const loaded = await nextSource.loadSession();
            const rawSettings = loaded?.row?.settings as unknown as PracticeSettings | null;
            if (loaded?.row && rawSettings?.format === "test") {
                testSession = loaded.row;
                resolved = true;
                return;
            }
        } catch {
            // Fall through to PracticeView error handling if session is missing.
        }
        if (
            shouldAutoOpenGuestQuickSetup({
                isAuthenticated: Boolean(data.user),
                url: page.url,
            })
        ) {
            quickSetupOpen = true;
        }
        resolved = true;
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
                    quickSetupOpen = false;
                    await goto(resolve("practice"), { replaceState: true });
                    return;
                }
            }
            quickSetupOpen = false;
        } finally {
            startingQuickSetup = false;
        }
    }
</script>

{#if !resolved || !source}
    <div
        class="flex h-full w-full flex-col items-center justify-center px-4 sm:px-6"
        role="status"
        aria-label="Loading session..."
    >
        <div class="w-full max-w-[48rem] space-y-3 py-4">
            <Skeleton class="h-4 w-11/12 rounded-sm" />
            <Skeleton class="h-4 w-full rounded-sm" />
            <Skeleton class="h-4 w-4/5 rounded-sm" />
        </div>
    </div>
{:else if testSession}
    <TestView {data} sessionParam={`guest:${sessionId}`} trainerSource={source} initialSession={testSession} backHref="tests" />
{:else if !quickSetupOpen}
    <PracticeView {data} sessionParam={`guest:${sessionId}`} trainerSource={source} />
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
        </div>
    {/if}
</Modal>
