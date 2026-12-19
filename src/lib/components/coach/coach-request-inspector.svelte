<script lang="ts" module>
    export interface CoachRequestInspectorProps {
        class?: string;
    }
</script>

<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { settings } from "#lib/state/settings.svelte.js";
    import { cn } from "#lib/utils.js";

    let { class: className }: CoachRequestInspectorProps = $props();

    let expanded = $state(false);
    let copied = $state(false);
    let snapshot = $derived(coach.lastRequestSnapshot);
    let payloadJson = $derived(snapshot ? JSON.stringify(snapshot.messages, null, 2) : null);

    function toggle() {
        expanded = !expanded;
        if (expanded && !snapshot && coach.messages.length > 0) {
            void coach.reconstructLatestRequest();
        }
    }

    async function copy() {
        if (!payloadJson) return;
        try {
            await navigator.clipboard.writeText(payloadJson);
            copied = true;
            setTimeout(() => (copied = false), 2000);
        } catch (error) {
            console.error("Failed to copy messages JSON:", error);
        }
    }
</script>

{#if settings.debugMode}
    <section
        data-slot="coach-request-inspector"
        class={cn(
            "shrink-0 border-b border-dashed border-border/50 bg-surface-container-lowest",
            className,
        )}
        aria-label="Debug messages JSON"
    >
        <div class="flex min-h-9 items-center gap-2 px-3 py-1.5 sm:px-4">
            <button
                type="button"
                class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                onclick={toggle}
                aria-expanded={expanded}
            >
                <Icon name="data_object" fontsize={13} class="shrink-0 text-muted-foreground" />
                <span class="shrink-0 font-mono text-[11px] font-medium text-foreground">
                    messages
                </span>
                {#if snapshot}
                    <span class="min-w-0 truncate font-mono text-[10px] text-muted-foreground">
                        {snapshot.model} · {snapshot.messages.length}
                        {coach.lastRequestSnapshotSource === "reconstructed" ? " (reconstructed)" : ""}
                    </span>
                {:else}
                    <span class="min-w-0 truncate font-mono text-[10px] text-muted-foreground">
                        no request yet
                    </span>
                {/if}
                <Icon
                    name={expanded ? "expand_less" : "expand_more"}
                    fontsize={14}
                    class="ml-auto shrink-0 text-muted-foreground"
                />
            </button>
            {#if payloadJson}
                <button
                    type="button"
                    onclick={copy}
                    title="Copy messages JSON"
                    aria-label="Copy messages JSON"
                    class="flex shrink-0 cursor-pointer items-center rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    <Icon
                        name={copied ? "check" : "content_copy"}
                        fontsize={13}
                        class={copied ? "text-correct" : undefined}
                    />
                </button>
            {/if}
        </div>

        {#if expanded}
            <div class="max-h-[28rem] overflow-auto border-t border-border/40 bg-background px-3 py-2 sm:px-4">
                {#if payloadJson}
                    <pre class="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-muted-foreground">{payloadJson}</pre>
                {:else}
                    <p class="font-mono text-[11px] text-muted-foreground">
                        Send a message to inspect the exact messages JSON sent to the model.
                    </p>
                {/if}
            </div>
        {/if}
    </section>
{/if}
