<script lang="ts">
    import type { Attachment } from "svelte/attachments";
    import { fade, fly } from "svelte/transition";
    import { cubicOut } from "svelte/easing";
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
    import { cn } from "#lib/utils.js";
    import { isGuestBlockedHref, type AccountMenuOption, type NavTab } from "./app-nav";

    let {
        primaryTabs,
        secondaryTabs,
        accountOptions,
        hasSession = true,
        username = null,
        email = null,
        isPrimaryActive,
        isSecondaryActive,
        isMoreActive,
    }: {
        primaryTabs: readonly NavTab[];
        secondaryTabs: readonly NavTab[];
        accountOptions: readonly AccountMenuOption[];
        hasSession?: boolean;
        username?: string | null;
        email?: string | null;
        isPrimaryActive: (href: string) => boolean;
        isSecondaryActive: (href: string) => boolean;
        isMoreActive: boolean;
    } = $props();

    let sheetOpen = $state(false);
    let dialogEl = $state<HTMLDivElement | null>(null);

    let actionOptions = $derived.by(() => {
        let start = 0;
        while (
            start < accountOptions.length &&
            (accountOptions[start].type === "header" || accountOptions[start].type === "divider")
        ) {
            start++;
        }
        return accountOptions.slice(start);
    });

    let hasIdentity = $derived(Boolean(username || email));

    function close() {
        sheetOpen = false;
    }

    function handleBackdropClick(event: MouseEvent) {
        if (event.target === event.currentTarget) {
            close();
        }
    }

    function handleKeydown(event: KeyboardEvent) {
        if (sheetOpen && event.key === "Escape") {
            event.preventDefault();
            close();
        }
    }

    const portal: Attachment<HTMLDivElement> = (node) => {
        document.body.appendChild(node);
        return () => node.remove();
    };

    $effect(() => {
        if (!sheetOpen) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => {
            document.body.style.overflow = previousOverflow;
        };
    });

    $effect(() => {
        if (!sheetOpen) return;
        const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        dialogEl?.focus({ preventScroll: true });
        return () => {
            if (previousFocus && previousFocus.isConnected) {
                previousFocus.focus({ preventScroll: true });
            }
        };
    });

    function runAccountOption(option: DropdownOption, event: MouseEvent) {
        if (option.disabled || option.type === "divider" || option.type === "header") return;
        close();
        option.onclick?.(event);
    }
</script>

<svelte:window onkeydown={handleKeydown} />

<nav
    aria-label="Primary navigation"
    class="scrollbar-none flex h-[var(--mobile-nav-height)] w-full shrink-0 items-center justify-around gap-0.5 border-t border-border bg-surface-container-low px-1.5 pb-[calc(var(--safe-area-bottom)+var(--mobile-nav-bottom-space))]"
>
    {#each primaryTabs as tab (tab.href)}
        {const isActive = $derived(isPrimaryActive(tab.href))}
        {const requiresAccount = $derived(!hasSession && isGuestBlockedHref(tab.href))}
        <a
            href={resolve(tab.href as "")}
            title={requiresAccount ? "Requires an account" : undefined}
            aria-current={isActive ? "page" : undefined}
            class={cn(
                "flex h-12 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md px-0.5 py-1 transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring",
                isActive
                    ? "bg-primary-soft text-primary-soft-foreground"
                    : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
                requiresAccount && !isActive && "opacity-75",
            )}
        >
            <Icon
                fill={isActive}
                fontsize={20}
                class={cn("shrink-0 transition-colors", isActive && "text-primary-soft-foreground")}
                name={tab.icon}
            />
            <span class="max-w-full truncate text-[10px] leading-tight font-medium">
                {tab.label}
            </span>
        </a>
    {/each}

    <button
        type="button"
        aria-expanded={sheetOpen}
        aria-haspopup="dialog"
        onclick={() => (sheetOpen = true)}
        class={cn(
            "flex h-12 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md px-0.5 py-1 transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring",
            isMoreActive || sheetOpen
                ? "bg-primary-soft text-primary-soft-foreground"
                : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
        )}
    >
        <Icon fill={isMoreActive || sheetOpen} fontsize={20} class="shrink-0 transition-colors" name="more_horiz" />
        <span class="max-w-full truncate text-[10px] leading-tight font-medium">More</span>
    </button>
</nav>

{#if sheetOpen}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
        bind:this={dialogEl}
        {@attach portal}
        class="fixed inset-0 z-70 flex items-end justify-center bg-black/35 backdrop-blur-[2px]"
        transition:fade={{ duration: 150, easing: cubicOut }}
        onclick={handleBackdropClick}
        role="dialog"
        aria-modal="true"
        aria-label="More navigation and account"
        tabindex="-1"
    >
        <div
            class="flex max-h-[80dvh] w-full max-w-[28rem] flex-col overflow-hidden rounded-t-xl border border-b-0 border-border bg-surface-container-lowest shadow-xl"
            transition:fly={{ y: 20, duration: 170, easing: cubicOut }}
        >
            <div class="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 px-4 py-2.5">
                <div class="min-w-0">
                    {#if hasIdentity}
                        {#if username}
                            <div class="truncate text-sm font-semibold leading-tight text-foreground">
                                {username}
                            </div>
                        {/if}
                        {#if email}
                            <div class="truncate text-xs leading-tight text-muted-foreground">
                                {email}
                            </div>
                        {/if}
                    {:else}
                        <span class="text-sm font-semibold text-foreground">More</span>
                    {/if}
                </div>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    class="shrink-0 text-muted-foreground hover:text-foreground"
                    onclick={close}
                    aria-label="Close menu"
                >
                    <Icon name="close" fontsize={18} />
                </Button>
            </div>

            <div
                class="min-h-0 flex-1 overflow-y-auto px-3 py-2.5 pb-[calc(0.75rem+var(--safe-area-bottom))] [scrollbar-width:thin]"
            >
                {#if secondaryTabs.length > 0}
                    <div class="grid grid-cols-2 gap-1.5">
                        {#each secondaryTabs as tab (tab.href)}
                            {const active = $derived(isSecondaryActive(tab.href))}
                            {const requiresAccount = $derived(!hasSession && isGuestBlockedHref(tab.href))}
                            <a
                                href={resolve(tab.href as "")}
                                onclick={close}
                                title={requiresAccount ? "Requires an account" : undefined}
                                aria-current={active ? "page" : undefined}
                                class={cn(
                                    "flex min-h-10 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    active
                                        ? "bg-primary-soft text-primary-soft-foreground"
                                        : "bg-surface-container-low/70 text-foreground hover:bg-surface-container",
                                    requiresAccount && !active && "text-muted-foreground",
                                )}
                            >
                                <Icon
                                    name={tab.icon}
                                    fill={active}
                                    fontsize={17}
                                    class={cn(
                                        "shrink-0",
                                        active ? "text-primary-soft-foreground" : "text-muted-foreground",
                                    )}
                                />
                                <span class="truncate">{tab.label}</span>
                                {#if requiresAccount}
                                    <span
                                        aria-hidden="true"
                                        class="ml-auto shrink-0 rounded bg-surface-container-high px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                                    >
                                        Account
                                    </span>
                                {/if}
                            </a>
                        {/each}
                    </div>
                {/if}

                {#if actionOptions.length > 0}
                    <div class="my-2 border-t border-border/60"></div>
                    <div class="flex flex-col gap-0.5">
                        {#each actionOptions as option, idx (idx)}
                            {#if option.type === "divider"}
                                <div class="my-1 border-t border-border/50"></div>
                            {:else if option.type === "header"}
                                <div
                                    class="truncate px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase"
                                >
                                    {option.label}
                                </div>
                            {:else}
                                <button
                                    type="button"
                                    disabled={option.disabled}
                                    title={option.requiresAccount ? "Requires an account" : undefined}
                                    aria-current={option.active ? "page" : undefined}
                                    onclick={(event) => runAccountOption(option, event)}
                                    class={cn(
                                        "flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
                                        option.active
                                            ? "bg-primary-soft text-primary-soft-foreground"
                                            : cn("hover:bg-muted/70", option.color ?? "text-foreground"),
                                        option.requiresAccount && !option.active && "text-muted-foreground",
                                    )}
                                >
                                    {#if option.icon}
                                        <Icon
                                            name={option.icon}
                                            fill={Boolean(option.active)}
                                            fontsize={17}
                                            class={cn(
                                                "shrink-0",
                                                option.active
                                                    ? "text-primary-soft-foreground"
                                                    : option.color
                                                      ? undefined
                                                      : "text-muted-foreground",
                                            )}
                                        />
                                    {/if}
                                    <span class="truncate">{option.label}</span>
                                    {#if option.requiresAccount}
                                        <span
                                            aria-hidden="true"
                                            class="ml-auto shrink-0 rounded bg-surface-container-high px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                                        >
                                            Account
                                        </span>
                                    {/if}
                                </button>
                            {/if}
                        {/each}
                    </div>
                {/if}
            </div>
        </div>
    </div>
{/if}
