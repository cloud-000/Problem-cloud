<script lang="ts" module>
    import type { AIChatQuickAction } from "./types";

    export interface AIChatQuickActionsProps {
        actions?: readonly AIChatQuickAction[];
        /**
         * `stack` is one full-width pill per action with a leading icon (the
         * quick-ask); `row` is a horizontal chip row that can sit alongside a
         * live transcript (the trainer).
         */
        layout?: "stack" | "row";
        disabled?: boolean;
        onselect: (action: AIChatQuickAction) => void;
        class?: string;
    }
</script>

<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import { cn } from "#lib/utils.js";

    let {
        actions = [],
        layout = "stack",
        disabled = false,
        onselect,
        class: className,
    }: AIChatQuickActionsProps = $props();
</script>

<!--
  Lives outside the empty state on purpose: quick actions used to render only
  while `messages.length === 0`, so asking for a hint made every other action
  vanish exactly when you wanted the next one.
-->
{#if actions.length > 0}
    <div
        data-slot="ai-chat-quick-actions"
        class={cn(
            "flex min-w-0 w-full bg-transparent",
            layout === "stack"
                ? "flex-col gap-2"
                : "flex-nowrap items-center gap-1.5 overflow-x-auto scrollbar-none overscroll-x-contain",
            className,
        )}
    >
        {#each actions as action (action.id)}
            <button
                type="button"
                {disabled}
                class={cn(
                    "flex items-center gap-2 text-left backdrop-blur-(--backdrop-blur) transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50",
                    layout === "stack"
                        ? "min-h-12 md:min-h-11 w-full rounded-xl border border-border/50 bg-surface-container-lowest/85 px-4 py-3 md:py-2.5 text-[15px] md:text-sm leading-5 hover:bg-surface-container"
                        : "min-h-10 md:min-h-8 shrink-0 whitespace-nowrap rounded-full border border-border/60 bg-surface-container-lowest/90 px-3.5 md:px-3 py-2 md:py-1.5 text-[13px] md:text-xs font-medium leading-4 hover:bg-surface-container",
                )}
                onclick={() => onselect(action)}
            >
                {#if action.icon}
                    <Icon
                        name={action.icon}
                        fontsize={layout === "stack" ? 20 : 16}
                        class="shrink-0 text-muted-foreground"
                    />
                {/if}
                <span class="truncate">{action.label}</span>
            </button>
        {/each}
    </div>
{/if}
