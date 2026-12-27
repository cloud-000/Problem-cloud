<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import { formatTagCount, tagLabel, tagTopicGroup } from "#lib/tags.js";
    import { cn } from "#lib/utils.js";
    import { topicDotClass } from "./topic-style";

    let {
        tag,
        active = false,
        removable = false,
        count,
        size = "sm",
        href,
        onclick,
        onremove,
        title,
        showDot = false,
        class: className,
    }: {
        tag: string;
        active?: boolean;
        removable?: boolean;
        count?: number;
        size?: "xs" | "sm";
        href?: string;
        onclick?: (event: MouseEvent) => void;
        onremove?: (event: MouseEvent) => void;
        title?: string;
        showDot?: boolean;
        class?: string;
    } = $props();

    const label = $derived(tagLabel(tag));
    const topic = $derived(tagTopicGroup(tag));
    const dotClass = $derived(topicDotClass(topic));
    const pillClass = $derived(
        cn(
            "inline-flex max-w-full items-center gap-1.5 rounded-md border font-medium transition-[background-color,border-color,color] duration-150 select-none",
            size === "xs" ? "h-6 px-2 text-[11px] leading-none" : "h-7 px-2.5 text-xs leading-none",
            active
                ? "border-primary/30 bg-primary-soft text-primary-soft-foreground"
                : "border-transparent bg-surface-container-low text-muted-foreground hover:bg-surface-container hover:text-foreground",
            (onclick || href) &&
                "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            removable && "pr-1",
            className,
        ),
    );
</script>

{#snippet inner()}
    {#if showDot}
        <span
            class={cn("size-1.5 shrink-0 rounded-full", active ? "bg-primary-soft-foreground" : dotClass)}
            aria-hidden="true"
        ></span>
    {/if}
    <span class="truncate">{label}</span>
    {#if count != null}
        <span
            class={cn(
                "shrink-0 font-mono text-[10px] tabular-nums",
                active ? "text-primary-soft-foreground/75" : "text-muted-foreground/75",
            )}
        >
            {formatTagCount(count)}
        </span>
    {/if}
{/snippet}

{#if removable && onremove}
    <span class={pillClass} {title}>
        {@render inner()}
        <button
            type="button"
            onclick={onremove}
            aria-label={`Remove ${label} tag`}
            class={cn(
                "inline-flex size-4.5 shrink-0 items-center justify-center rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                active
                    ? "text-primary-soft-foreground/75 hover:bg-primary/15 hover:text-primary-soft-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
        >
            <Icon name="close" fontsize={12} />
        </button>
    </span>
{:else if href}
    <a {href} class={pillClass} title={title ?? label}>
        {@render inner()}
    </a>
{:else if onclick}
    <button type="button" {onclick} aria-pressed={active} class={pillClass} title={title ?? label}>
        {@render inner()}
    </button>
{:else}
    <span class={pillClass} {title}>
        {@render inner()}
    </span>
{/if}
