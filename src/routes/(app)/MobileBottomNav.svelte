<script lang="ts">
    import { resolve } from "$app/paths";
    import { Icon } from "#lib/components/icon/index.js";
    import {
        DropdownMenu,
        type DropdownOption,
    } from "#lib/components/dropdown-menu/index.js";
    import { cn } from "#lib/utils.js";
    import type { NavTab } from "./app-nav";

    let {
        primaryTabs,
        moreOptions,
        isPrimaryActive,
        isMoreActive,
    }: {
        primaryTabs: readonly NavTab[];
        moreOptions: DropdownOption[];
        isPrimaryActive: (href: string) => boolean;
        isMoreActive: boolean;
    } = $props();
</script>

<nav
    aria-label="Primary navigation"
    class="scrollbar-none flex h-[var(--mobile-nav-height)] w-full shrink-0 items-center justify-around gap-1 border-t border-border bg-surface-container-low px-2 pb-[calc(var(--safe-area-bottom)+var(--mobile-nav-bottom-space))]"
>
    {#each primaryTabs as tab (tab.href)}
        {const isActive = $derived(isPrimaryActive(tab.href))}
        <a
            href={resolve(tab.href as "")}
            aria-label={tab.label}
            aria-current={isActive ? "page" : undefined}
            class={cn(
                "flex h-10 flex-1 max-w-14 items-center justify-center rounded-md transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring",
                isActive
                    ? "bg-primary-soft text-primary-soft-foreground"
                    : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
            )}
        >
            <Icon
                fill={isActive}
                class={cn(
                    "shrink-0 transition-colors",
                    isActive && "text-primary-soft-foreground",
                )}
                name={tab.icon}
            />
        </a>
    {/each}

    <DropdownMenu
        options={moreOptions}
        class="flex flex-1 max-w-14 justify-center"
        triggerClass="flex h-11 w-full items-center justify-center"
    >
        <button
            type="button"
            class={cn(
                "flex h-10 w-full items-center justify-center rounded-md transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring",
                isMoreActive
                    ? "bg-primary-soft text-primary-soft-foreground"
                    : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
            )}
            aria-label="More"
        >
            <Icon
                fill={isMoreActive}
                class="shrink-0 transition-colors"
                name="more_horiz"
            />
        </button>
    </DropdownMenu>
</nav>
