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
    import { resolveModel } from "#lib/ai/router.js";
    import { HOSTED_PROVIDER_ID, MOCK_PROVIDER_ID } from "#lib/ai/types.js";
    import { Select } from "#lib/components/select/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { cn } from "#lib/utils.js";

    let { controller, compact = false }: AIChatModelPickerProps = $props();

    let refreshing = $state(false);

    let connections = $derived(controller.connections ?? []);
    let hasByokConnection = $derived(
        connections.some((connection) => connection.id !== HOSTED_PROVIDER_ID && connection.id !== MOCK_PROVIDER_ID),
    );
    // Any BYOK connection that currently has no discovered models (e.g. a local server
    // that was offline during initial bootstrap) is surfaced in the dropdown so users
    // can see its status and re-probe it without reloading the page.
    let emptyByokConnections = $derived(
        connections.filter(
            (connection) =>
                connection.id !== HOSTED_PROVIDER_ID &&
                connection.id !== MOCK_PROVIDER_ID &&
                !controller.models.some((model) => model.providerId === connection.id),
        ),
    );

    // Only collapse to a static badge when there is literally one hosted/mock model and
    // zero BYOK connections configured. As soon as any BYOK connection exists (even if
    // temporarily offline), keep the picker interactive so the user can re-probe & choose.
    let singleStaticModel = $derived(
        controller.models.length === 1 && !hasByokConnection ? controller.models[0] : null,
    );

    let resolvedAutoLabel = $derived.by<string | null>(() => {
        try {
            return resolveModel("auto", controller.models).label;
        } catch {
            return null;
        }
    });

    let options = $derived([
        {
            value: "auto",
            label: resolvedAutoLabel ? `Auto · ${resolvedAutoLabel}` : "Auto · Recommended",
        },
        ...controller.models.map((model) => ({
            value: model.reference,
            label: model.label,
            disabled: !model.available,
            group: model.providerLabel ?? model.providerId,
        })),
        ...emptyByokConnections.map((connection) => ({
            value: `__offline:${connection.id}`,
            label: refreshing
                ? "Checking connection…"
                : connection.connectionState === "connected"
                  ? "No models found"
                  : "Offline — open to retry",
            disabled: true,
            group: connection.label,
        })),
    ]);

    let selectedModelEntry = $derived(
        controller.selectedModel === "auto"
            ? null
            : (controller.models.find((model) => model.reference === controller.selectedModel) ?? null),
    );

    let activeLabel = $derived(
        controller.selectedModel === "auto"
            ? resolvedAutoLabel
                ? `Auto (${resolvedAutoLabel})`
                : "Auto"
            : (selectedModelEntry?.label ?? controller.selectedModel),
    );

    let triggerTitle = $derived(compact ? `Model: ${activeLabel}` : activeLabel);

    function handleTriggerInteract() {
        if (!hasByokConnection || !controller.refreshConnections || refreshing) return;
        const shouldRefresh =
            emptyByokConnections.length > 0 ||
            connections.some(
                (connection) => connection.id.startsWith("custom-") || connection.connectionState !== "connected",
            );
        if (!shouldRefresh) return;
        refreshing = true;
        void controller.refreshConnections().finally(() => {
            refreshing = false;
        });
    }
</script>

{#if singleStaticModel}
    <span
        data-slot="ai-chat-model-badge"
        data-compact={compact ? "" : undefined}
        class={cn(
            "inline-flex min-w-0 max-w-40 select-none items-center gap-1.5 rounded-lg px-1.5 text-muted-foreground",
            compact ? "hidden h-8 sm:inline-flex" : "h-7",
            !singleStaticModel.available && "opacity-60",
        )}
        title={singleStaticModel.available
            ? `Model: ${singleStaticModel.label}`
            : `Model: ${singleStaticModel.label} (unavailable)`}
    >
        <Icon name="auto_awesome" fontsize={14} class="shrink-0 text-muted-foreground/75" aria-hidden="true" />
        <span class="truncate text-[13px] md:text-xs font-medium">{singleStaticModel.label}</span>
    </span>
{:else if controller.models.length > 0 || emptyByokConnections.length > 0}
    <Select
        bind:value={controller.selectedModel}
        {options}
        searchable={options.length > 6}
        searchPlaceholder="Search models..."
        aria-label={`Model: ${activeLabel}`}
        title={triggerTitle}
        data-slot="ai-chat-model-picker"
        data-compact={compact ? "" : undefined}
        class={compact ? "w-auto max-w-36" : "w-auto max-w-40"}
        onpointerdown={handleTriggerInteract}
        onfocus={handleTriggerInteract}
    >
        {#snippet triggerContent(option)}
            <span class="flex min-w-0 items-center gap-1.5">
                <Icon name="tune" fontsize={18} class="shrink-0 text-muted-foreground" />
                <span class={cn("truncate text-[13px] md:text-xs font-medium", compact && "hidden max-w-24 sm:inline")}>
                    {option.value === "auto" ? "Auto" : option.label}
                </span>
            </span>
        {/snippet}
    </Select>
{/if}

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
    :global([data-slot="ai-chat-model-picker"][data-compact] + [data-slot="select-popover"]) {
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
