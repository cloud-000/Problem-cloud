<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import { TOUR_NAV_ITEMS, type TourNavId } from "#lib/onboarding/index.js";
    import { cn } from "#lib/utils.js";

    let { active }: { active: TourNavId } = $props();
</script>

<nav
    aria-label="Where this lives"
    class="flex w-16 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface-container-low py-3"
>
    {#each TOUR_NAV_ITEMS as item (item.id)}
        {const isActive = $derived(item.id === active)}
        <span
            class={cn(
                "flex size-10 items-center justify-center rounded-md",
                isActive
                    ? "bg-primary-soft text-primary-soft-foreground"
                    : "text-muted-foreground",
            )}
            aria-current={isActive ? "page" : undefined}
            title={item.label}
        >
            <Icon name={item.icon} fill={isActive} />
            <span class="sr-only">{item.label}</span>
        </span>
    {/each}
</nav>
