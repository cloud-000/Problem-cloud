<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import * as Page from "#lib/components/page/index.js";
    import { StatusTag } from "#lib/components/status-tag/index.js";
    import { presetFor } from "#lib/ai/presets.js";
    import { aiCredentials } from "#lib/state/ai-credentials.svelte.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import AIConnectionModal from "./AIConnectionModal.svelte";
    import { testConnection } from "./test-connection";

    let testingId = $state<string | undefined>(undefined);
    let testResults = $state<Record<string, "ok" | "fail">>({});

    function openModal(existingId?: string) {
        modal.show(
            AIConnectionModal,
            { existingId },
            { title: existingId ? "Edit AI connection" : "Add AI connection", size: "md" },
        );
    }

    async function remove(id: string, label: string) {
        const confirmed = await modal.confirm({
            title: "Remove AI connection",
            message: `Remove "${label}" and its stored API key from this browser?`,
            confirmLabel: "Remove",
            confirmVariant: "destructive",
        });
        if (!confirmed) return;
        aiCredentials.remove(id);
        const next = { ...testResults };
        delete next[id];
        testResults = next;
        toasts.success(`Removed ${label}.`);
        await coach.initialize(true);
    }

    async function test(id: string) {
        const connection = aiCredentials.get(id);
        if (!connection) return;
        testingId = id;
        // Probed straight from the browser, exactly the way a real request will run.
        const ok = await testConnection(connection);
        testResults = { ...testResults, [id]: ok ? "ok" : "fail" };
        testingId = undefined;
    }
</script>

<Page.Section id="ai" title="AI connections">
    {#snippet actions()}
        {#if aiCredentials.connections.length > 0}
            <Button size="sm" variant="outline" onclick={() => openModal()}>
                <Icon name="add" fontsize="18px" />
                Add connection
            </Button>
        {/if}
    {/snippet}

    <div
        class="rounded-xl border border-border bg-surface-container-lowest shadow-xs divide-y divide-border/60"
    >
        {#each aiCredentials.connections as connection (connection.id)}
            {const lastTest = $derived(testResults[connection.id])}
            <div
                class="flex flex-col gap-3.5 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
            >
                <div class="flex min-w-0 items-center gap-3">
                    <span
                        class="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-surface-container-low text-muted-foreground"
                        aria-hidden="true"
                    >
                        <Icon name="key" fontsize="18px" />
                    </span>
                    <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-2">
                            <p class="truncate type-body font-medium text-foreground">
                                {connection.label}
                            </p>
                            {#if lastTest === "ok"}
                                <StatusTag status="correct" size="sm" label="Connected" />
                            {:else if lastTest === "fail"}
                                <StatusTag status="incorrect" size="sm" label="Failed" />
                            {/if}
                        </div>
                        <p class="mt-0.5 truncate type-secondary text-muted-foreground">
                            {presetFor(connection.preset).label} ·
                            <span class="font-mono text-[0.9em]">
                                {aiCredentials.maskedKey(connection.id)}
                            </span>
                        </p>
                    </div>
                </div>
                <div class="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
                    <Button
                        size="sm"
                        variant="outline"
                        onclick={() => test(connection.id)}
                        disabled={testingId === connection.id}
                    >
                        {#if testingId === connection.id}
                            <Icon
                                name="progress_activity"
                                class="animate-spin"
                                fontsize="16px"
                            />
                            Testing…
                        {:else}
                            Test
                        {/if}
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        onclick={() => openModal(connection.id)}
                    >
                        Edit
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        class="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        onclick={() => remove(connection.id, connection.label)}
                    >
                        Remove
                    </Button>
                </div>
            </div>
        {:else}
            <div
                class="flex flex-col gap-4 px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
            >
                <div class="flex min-w-0 items-center gap-3">
                    <span
                        class="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-surface-container-low text-muted-foreground"
                        aria-hidden="true"
                    >
                        <Icon name="key" fontsize="18px" />
                    </span>
                    <div class="min-w-0">
                        <p class="type-body font-medium text-foreground">No connections yet</p>
                        <p class="mt-0.5 type-secondary text-muted-foreground">
                            Add a provider key for Coach.
                        </p>
                    </div>
                </div>
                <Button size="sm" onclick={() => openModal()} class="w-fit shrink-0">
                    <Icon name="add" fontsize="18px" />
                    Add connection
                </Button>
            </div>
        {/each}

        <div class="flex items-center gap-2 rounded-b-[11px] bg-surface-container-low/60 px-5 py-2.5">
            <Icon
                name="shield"
                fontsize="15px"
                class="shrink-0 text-muted-foreground"
            />
            <p class="type-caption text-muted-foreground">
                Keys stay in this browser and go directly to the provider.
            </p>
        </div>
    </div>
</Page.Section>
