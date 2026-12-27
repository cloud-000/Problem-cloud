<script lang="ts">
    import { resolve } from "$app/paths";
    import * as Sidebar from "#lib/components/sidebar/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { DropdownMenu, type DropdownOption } from "#lib/components/dropdown-menu/index.js";
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";
    import { cn } from "#lib/utils.js";
    import { isGuestBlockedHref, type NavTab } from "./app-nav";

    let {
        expanded = $bindable(true),
        onExpandedChange,
        primaryTabs,
        secondaryOptions,
        accountOptions,
        isPrimaryActive,
        isMoreActive,
        isAccountActive,
        hasSession,
        username = null,
    }: {
        expanded?: boolean;
        onExpandedChange: (value: boolean) => void;
        primaryTabs: readonly NavTab[];
        secondaryOptions: DropdownOption[];
        accountOptions: DropdownOption[];
        isPrimaryActive: (href: string) => boolean;
        isMoreActive: boolean;
        isAccountActive: boolean;
        hasSession: boolean;
        username?: string | null;
    } = $props();
</script>

<Sidebar.Root bind:expanded={() => expanded, onExpandedChange} resizable={true}>
    <Sidebar.Header
        class={cn(
            "h-14 md:h-[var(--density-topbar-h,3rem)] border-b border-border/70 px-3 py-0",
            expanded ? "justify-between" : "justify-center px-2",
        )}
    >
        {#if expanded}
            <a
                href={resolve("")}
                class="type-secondary flex h-9 items-center gap-2 rounded-md px-1 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="ProblemCloud home"
            >
                <Icon
                    name="cloud"
                    class={offlineMode.isLocal
                        ? "text-muted-foreground transition-colors"
                        : "text-primary-soft-foreground transition-colors"}
                    fontsize="22px"
                />
                <span class="font-semibold tracking-tight">ProblemCloud</span>
                {#if offlineMode.isLocal}
                    <span
                        class="rounded-full bg-surface-container-high px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                    >
                        Offline
                    </span>
                {/if}
            </a>
        {/if}
        <Sidebar.Trigger
            aria-label={expanded ? "Collapse sidebar" : "Expand sidebar"}
            title={expanded ? "Collapse sidebar" : "Expand sidebar"}
        />
    </Sidebar.Header>

    <Sidebar.Group class="gap-1 px-2 py-2.5">
        {#each primaryTabs as tab (tab.href)}
            {const isActive = $derived(isPrimaryActive(tab.href))}
            {const requiresAccount = $derived(!hasSession && isGuestBlockedHref(tab.href))}
            <Sidebar.Item active={isActive} activeClass="" label={tab.label}>
                {#snippet child({ props })}
                    <a
                        href={resolve(tab.href as "")}
                        {...props}
                        title={requiresAccount
                            ? expanded
                                ? "Requires an account"
                                : `${tab.label} · Requires an account`
                            : props.title}
                        aria-label={!expanded ? tab.label : undefined}
                        aria-current={isActive ? "page" : undefined}
                        class={cn(
                            "type-secondary relative flex min-h-10 w-full items-center gap-3 rounded-md px-3 py-2 transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring",
                            isActive
                                ? "bg-primary-soft text-primary-soft-foreground font-medium"
                                : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
                            requiresAccount && !isActive && "opacity-80",
                            expanded ? "justify-start" : "h-10 w-10 justify-center px-0",
                        )}
                    >
                        <Icon
                            fill={isActive}
                            class={cn("shrink-0 transition-colors", isActive && "text-primary-soft-foreground")}
                            name={tab.icon}
                        />
                        {#if expanded}
                            <span class="truncate transition-opacity duration-200">
                                {tab.label}
                            </span>
                            {#if requiresAccount}
                                <span
                                    aria-hidden="true"
                                    class="ml-auto shrink-0 rounded bg-surface-container-high px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                                >
                                    Account
                                </span>
                            {/if}
                        {/if}
                    </a>
                {/snippet}
            </Sidebar.Item>
        {/each}

        <Sidebar.Item active={isMoreActive} activeClass="" label="More">
            {#snippet child({ props })}
                <DropdownMenu options={secondaryOptions} class="w-full" triggerClass="w-full">
                    <button
                        type="button"
                        {...props}
                        class={cn(
                            props.class,
                            "type-secondary relative flex min-h-10 w-full items-center gap-3 rounded-md px-3 py-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            isMoreActive
                                ? "bg-primary-soft text-primary-soft-foreground font-medium"
                                : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
                            expanded ? "justify-start" : "h-10 w-10 justify-center px-0",
                        )}
                        aria-label="More"
                    >
                        <Icon
                            name="more_horiz"
                            fill={isMoreActive}
                            class={cn(isMoreActive && "text-primary-soft-foreground")}
                        />
                        {#if expanded}<span>More</span>{/if}
                    </button>
                </DropdownMenu>
            {/snippet}
        </Sidebar.Item>
    </Sidebar.Group>

    <Sidebar.Footer class="border-t border-border/70 p-2">
        <DropdownMenu options={accountOptions} class="w-full" triggerClass="w-full">
            <button
                type="button"
                class={cn(
                    "flex min-h-11 w-full items-center gap-3 rounded-md p-2 text-left outline-none transition-colors hover:bg-surface-container focus-visible:ring-2 focus-visible:ring-ring",
                    expanded ? "justify-start" : "justify-center",
                    isAccountActive && "bg-surface-container-high",
                )}
                aria-label={hasSession ? "Profile menu" : "ProblemCloud menu"}
            >
                {#if hasSession}
                    <span
                        class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-soft font-semibold text-primary-soft-foreground"
                    >
                        {username?.charAt(0).toUpperCase() || "U"}
                    </span>
                    {#if expanded}
                        <span class="min-w-0 flex-1">
                            <span class="type-secondary block truncate font-medium text-foreground">
                                {username || "Your profile"}
                            </span>
                            <span class="type-caption block truncate text-muted-foreground">
                                Account &amp; settings
                            </span>
                        </span>
                        <Icon name="more_horiz" class="text-muted-foreground" />
                    {/if}
                {:else}
                    <span
                        class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary-soft-foreground"
                    >
                        <Icon name="cloud" fontsize="20px" />
                    </span>
                    {#if expanded}
                        <span class="min-w-0 flex-1">
                            <span class="type-secondary block truncate font-medium text-foreground">
                                ProblemCloud
                            </span>
                            <span class="type-caption block truncate text-muted-foreground">
                                Guest · Sign in
                            </span>
                        </span>
                        <Icon name="more_horiz" class="text-muted-foreground" />
                    {/if}
                {/if}
            </button>
        </DropdownMenu>
    </Sidebar.Footer>
</Sidebar.Root>
