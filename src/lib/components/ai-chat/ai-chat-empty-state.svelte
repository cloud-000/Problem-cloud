<script lang="ts" module>
    import type { AIChatController, AIChatQuickAction } from "./types";

    export interface AIChatEmptyStateProps {
        controller: AIChatController;
        title?: string;
        description?: string;
        icon?: string;
        quickActions?: readonly AIChatQuickAction[];
        onselect?: (action: AIChatQuickAction) => void;
    }
</script>

<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import AIChatQuickActions from "./ai-chat-quick-actions.svelte";

    let {
        controller,
        title = "How can I help?",
        description = "Start a conversation or choose one of the suggestions below.",
        icon = "auto_awesome",
        quickActions = [],
        onselect,
    }: AIChatEmptyStateProps = $props();

    function handleSelect(action: AIChatQuickAction) {
        if (onselect) {
            onselect(action);
            return;
        }
        if (action.mode === "prefill") {
            controller.draft = action.prompt;
            return;
        }
        void controller.send(action.prompt);
    }
</script>

<div
    class="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-5 pt-8"
    style="padding-bottom: calc(var(--ai-chat-composer-h, 0px) + 2rem);"
>
    <div class="flex w-full max-w-2xl flex-col items-center text-center">
        <div class="flex size-12 items-center justify-center rounded-xl bg-primary-soft text-primary-soft-foreground">
            <Icon name={icon} fontsize={22} fill />
        </div>
        <h3 class="mt-4 text-lg md:text-base font-semibold tracking-tight text-foreground">{title}</h3>
        <p class="mt-1.5 max-w-sm text-sm md:text-xs leading-6 md:leading-5 text-muted-foreground">
            {description}
        </p>
        <AIChatQuickActions actions={quickActions} layout="stack" class="mt-5 w-full" onselect={handleSelect} />
    </div>
</div>
