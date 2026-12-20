<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { cn } from "#lib/utils.js";

    interface Props {
        class?: string;
    }

    let { class: className }: Props = $props();
</script>

{#if coach.activeContexts.length > 0 || coach.detachedContexts.length > 0}
    <div class={cn("flex flex-wrap items-center gap-1.5 text-xs", className)}>
        {#if coach.activeContexts.length > 0}
            <span class="shrink-0 font-medium text-muted-foreground">Using</span>
            {#each coach.activeContexts as context (context.id)}
                <span
                    class="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-container/30 px-2.5 py-0.5 text-xs font-medium text-foreground backdrop-blur-(--backdrop-blur) transition-colors hover:bg-surface-container-high/45"
                >
                    <span class="max-w-44 truncate">{context.label}</span>
                    <button
                        type="button"
                        class="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-container-highest hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                        aria-label="Remove {context.label} from future requests"
                        onclick={() => coach.detachContext(context.id)}
                    >
                        <Icon name="close" fontsize={13} />
                    </button>
                </span>
            {/each}
        {/if}
        {#each coach.detachedContexts as context (context.id)}
            <button
                type="button"
                class="inline-flex shrink-0 items-center gap-1 rounded-full border border-dashed border-border/70 px-2.5 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:border-border hover:bg-surface-container/40 hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                aria-label="Re-attach {context.label} to future requests"
                onclick={() => coach.attachContext(context.id)}
            >
                <Icon name="add" fontsize={13} />
                <span class="max-w-44 truncate">{context.label}</span>
            </button>
        {/each}
    </div>
{/if}
