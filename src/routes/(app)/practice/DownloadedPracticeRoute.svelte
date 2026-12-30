<script lang="ts">
    import { onMount } from "svelte";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { offlineRepository } from "#lib/offline/browser.js";
    import { GUEST_OFFLINE_USER_ID } from "#lib/offline/limits.js";
    import type { PracticeSessionRow } from "#lib/sessions.js";
    import type { PracticeSettings } from "#lib/trainer.js";
    import { createDownloadedTrainerDataSource } from "#lib/trainer-data-source.js";
    import type { PageData } from "./$types";
    import PracticeView from "./PracticeView.svelte";
    import TestView from "./TestView.svelte";

    let {
        data,
        requestedSessionId = null,
        requestedProblem = null,
        requestedRetryProblemId = null,
        startReviewQueue = false,
    }: {
        data: PageData;
        requestedSessionId?: string | null;
        requestedProblem?: number | null;
        requestedRetryProblemId?: number | null;
        startReviewQueue?: boolean;
    } = $props();

    type View =
        | { kind: "loading" }
        | { kind: "empty" }
        | { kind: "upgrade-needed" }
        | { kind: "error"; message: string }
        | {
              kind: "practice";
              source: ReturnType<typeof createDownloadedTrainerDataSource>;
          }
        | {
              kind: "test";
              source: ReturnType<typeof createDownloadedTrainerDataSource>;
              session: PracticeSessionRow;
          };

    let view = $state<View>({ kind: "loading" });

    let parsedRequestedSessionId = $derived.by(() => {
        if (!requestedSessionId || !/^-?[1-9]\d*$/.test(requestedSessionId)) return null;
        const parsed = Number(requestedSessionId);
        return Number.isSafeInteger(parsed) ? parsed : null;
    });

    onMount(async () => {
        try {
            const repository = await offlineRepository();
            let marker = await repository.getAccountMarker();
            if (data.user && (!marker || marker.userId === GUEST_OFFLINE_USER_ID)) {
                const claimed = await repository.claimAccount(data.user.id, data.user.email ?? null);
                if (claimed !== "owner-mismatch") {
                    marker = await repository.getAccountMarker();
                }
            }
            if (!marker) {
                view = { kind: "empty" };
                return;
            }
            if (data.user && data.user.id !== marker.userId) {
                view = {
                    kind: "error",
                    message: "The downloads on this device belong to a different account.",
                };
                return;
            }
            const manifests = await repository.listPackages(marker.userId);
            if (manifests.length === 0) {
                view = { kind: "empty" };
                return;
            }
            const ready = manifests.filter((item) => item.state !== "incompatible");
            if (ready.length === 0) {
                view = { kind: "upgrade-needed" };
                return;
            }
            if (parsedRequestedSessionId != null) {
                const sessionRecord = await repository.getSession(marker.userId, parsedRequestedSessionId);
                const rawSettings = sessionRecord?.row?.settings as unknown as PracticeSettings | null;
                if (sessionRecord && rawSettings?.format === "test") {
                    view = {
                        kind: "test",
                        session: sessionRecord.row,
                        source: createDownloadedTrainerDataSource({
                            repository,
                            manifests: ready,
                            sessionId: parsedRequestedSessionId,
                            accountLabel: marker.label,
                        }),
                    };
                    return;
                }
            }
            view = {
                kind: "practice",
                source: createDownloadedTrainerDataSource({
                    repository,
                    manifests: ready,
                    accountLabel: marker.label,
                }),
            };
        } catch (cause) {
            view = {
                kind: "error",
                message: cause instanceof Error ? cause.message : String(cause),
            };
        }
    });
</script>

{#if view.kind === "test"}
    <TestView
        {data}
        sessionParam={String(view.session.id)}
        trainerSource={view.source}
        initialSession={view.session}
        backHref="tests"
    />
{:else if view.kind === "practice"}
    <PracticeView
        {data}
        sessionParam={requestedSessionId ?? "root"}
        requestedSessionId={parsedRequestedSessionId}
        {requestedProblem}
        {requestedRetryProblemId}
        {startReviewQueue}
        trainerSource={view.source}
        backHref="practice"
    />
{:else if view.kind === "loading"}
    <div class="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Icon name="progress_activity" class="animate-spin" />
        Opening offline practice…
    </div>
{:else if view.kind === "upgrade-needed"}
    <div class="flex h-full items-center justify-center px-6 text-center">
        <div class="max-w-lg">
            <h1 class="text-xl font-semibold">Downloads need an update</h1>
            <p class="mt-2 type-secondary text-muted-foreground">
                Your saved downloads were created under an older offline format. Refresh or re-download them while
                online to use Practice v2 and Review offline.
            </p>
            <Button class="mt-4" href="/offline">Open downloads</Button>
        </div>
    </div>
{:else if view.kind === "empty"}
    <div class="flex h-full items-center justify-center px-6 text-center">
        <div class="max-w-lg">
            <h1 class="text-xl font-semibold">No downloaded practice is ready</h1>
            <p class="mt-2 type-secondary text-muted-foreground">
                Download some problems first, then Practice can use them without contacting the server.
            </p>
            <Button class="mt-4" href="/offline">Open downloads</Button>
        </div>
    </div>
{:else}
    <div class="flex h-full items-center justify-center px-6 text-center">
        <div class="max-w-lg">
            <h1 class="text-xl font-semibold">Downloaded practice could not be opened</h1>
            <p class="mt-2 type-secondary text-muted-foreground">{view.message}</p>
            <Button class="mt-4" href="/offline">Open downloads</Button>
        </div>
    </div>
{/if}
