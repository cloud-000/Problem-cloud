<script lang="ts" module>
    import type { AIChatController } from "./types";

    export interface AIChatModelPickerProps {
        controller: AIChatController;
        /**
         * Icon-only trigger, for a composer that is one row tall and has no
         * toolbar to put a labelled control in. The model is still selectable and
         * the label returns with the full-size composer.
         */
        compact?: boolean;
    }
</script>

<script lang="ts">
    import { Select } from "#lib/components/select/index.js";
    import { Icon } from "#lib/components/icon/index.js";

    let { controller, compact = false }: AIChatModelPickerProps = $props();
    let options = $derived([
        { value: "auto", label: "Auto · Recommended" },
        ...controller.models.map((model) => ({
            value: model.reference,
            label: model.label,
            disabled: !model.available,
            group: model.providerLabel ?? model.providerId,
        })),
    ]);
</script>

<Select
    bind:value={controller.selectedModel}
    {options}
    searchable
    searchPlaceholder="Search models..."
    aria-label="Conversation model"
    data-slot="ai-chat-model-picker"
    data-compact={compact ? "" : undefined}
    class="w-auto max-w-40"
>
    {#snippet triggerContent(option)}
        <span class="flex min-w-0 items-center gap-1.5">
            <Icon
                name="tune"
                fontsize={18}
                class="shrink-0 text-muted-foreground"
            />
            {#if !compact}
                <span class="truncate text-[13px] md:text-xs font-medium">
                    {option.value === "auto" ? "Auto" : option.label}
                </span>
            {/if}
        </span>
    {/snippet}
</Select>

<style>
    :global([data-slot="ai-chat-model-picker"]) {
        height: 1.75rem !important;
        width: auto !important;
        gap: 0.125rem;
        border: 0 !important;
        border-radius: var(--radius-lg) !important;
        background: transparent !important;
        padding: 0 0.375rem !important;
        box-shadow: none !important;
        font-size: 0.75rem !important;
    }

    :global([data-slot="ai-chat-model-picker"]:hover),
    :global([data-slot="ai-chat-model-picker"][aria-expanded="true"]) {
        background: var(--color-surface-container-high) !important;
    }

    :global([data-slot="ai-chat-model-picker"]:focus-visible) {
        outline: 2px solid var(--color-ring);
        outline-offset: 1px;
    }

    :global([data-slot="ai-chat-model-picker"] > span:last-child) {
        padding-right: 0;
    }

    /* Opens upward: the picker sits at the bottom of the chat composer. */
    :global([data-slot="ai-chat-model-picker"] + [data-slot="select-popover"]) {
        top: auto;
        right: auto;
        bottom: 100%;
        left: 0;
        width: min(17rem, calc(100vw - 3rem));
        margin-top: 0;
        margin-bottom: 0.375rem;
    }

    /* Compact sits at the *right* end of a single-row composer, next to Send, so
       a left-anchored 17rem popover would open off the edge of the viewport. */
    :global(
        [data-slot="ai-chat-model-picker"][data-compact]
            + [data-slot="select-popover"]
    ) {
        right: 0;
        left: auto;
    }

    :global([data-slot="ai-chat-model-picker"][data-compact]) {
        height: 2rem !important;
        padding: 0 0.375rem !important;
    }

    @media (max-width: 767px) {
        /* Escape the panel's clipped transcript area. A viewport-bound picker
           keeps search reachable even when the mobile panel is half-height. */
        :global([data-slot="ai-chat-model-picker"] + [data-slot="select-popover"]) {
            position: fixed;
            inset: auto 0 1rem;
            display: flex;
            flex-direction: column;
            width: min(24rem, calc(100vw - 2rem));
            max-height: calc(100dvh - 2rem);
            margin: 0 auto;
        }

        :global([data-slot="ai-chat-model-picker"][data-compact] + [data-slot="select-popover"]) {
            right: 0;
            left: 0;
        }

        :global([data-slot="ai-chat-model-picker"] + [data-slot="select-popover"] > div) {
            flex-shrink: 0;
        }

        :global([data-slot="ai-chat-model-picker"] + [data-slot="select-popover"] [role="listbox"]) {
            min-height: 0;
            overscroll-behavior: contain;
        }

        :global([data-slot="ai-chat-model-picker"]),
        :global([data-slot="ai-chat-model-picker"][data-compact]) {
            min-width: 2.5rem;
            height: 2.5rem !important;
        }

        :global([data-slot="ai-chat-model-picker"] + [data-slot="select-popover"] input) {
            font-size: 1rem;
        }

        :global([data-slot="ai-chat-model-picker"] + [data-slot="select-popover"] [role="option"]) {
            min-height: 2.75rem;
        }
    }
</style>
