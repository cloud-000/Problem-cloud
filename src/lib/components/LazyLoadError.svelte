<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { cn } from "#lib/utils.js";

    let {
        title = "Couldn't load this view",
        description = "Check your connection and try again.",
        onRetry,
        onClose,
        closeLabel = "Close",
        fullHeight = false,
        compact = false,
        class: className = "",
    }: {
        title?: string;
        description?: string;
        onRetry?: () => void;
        onClose?: () => void;
        closeLabel?: string;
        fullHeight?: boolean;
        compact?: boolean;
        class?: string;
    } = $props();
</script>

<div
    role="alert"
    class={cn(
        "flex w-full flex-col items-center justify-center text-center",
        fullHeight ? "h-full min-h-[14rem] px-6 py-8" : compact ? "px-4 py-4" : "px-5 py-8",
        className,
    )}
>
    <div
        class={cn(
            "flex w-full max-w-sm flex-col items-center gap-2 rounded-xl border border-border/80 bg-surface-container-lowest",
            compact ? "px-4 py-3.5" : "px-5 py-6",
        )}
    >
        <Icon name="error" fontsize={compact ? 18 : 22} class="text-destructive/80" />
        <p class="type-secondary font-medium text-foreground">{title}</p>
        <p class="type-caption text-muted-foreground">{description}</p>
        {#if onRetry || onClose}
            <div class="mt-2 flex flex-wrap items-center justify-center gap-2">
                {#if onRetry}
                    <Button size="sm" variant="outline" class="gap-1.5" onclick={onRetry}>
                        <Icon name="refresh" fontsize={15} />
                        Retry
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onclick={() => {
                            if (typeof window !== "undefined") window.location.reload();
                        }}
                    >
                        Reload page
                    </Button>
                {/if}
                {#if onClose}
                    <Button size="sm" variant="ghost" onclick={onClose}>
                        {closeLabel}
                    </Button>
                {/if}
            </div>
        {/if}
    </div>
</div>
