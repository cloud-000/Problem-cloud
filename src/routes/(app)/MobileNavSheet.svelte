<script lang="ts">
    import type { Attachment } from "svelte/attachments";
    import { fade, fly } from "svelte/transition";
    import { cubicOut } from "svelte/easing";
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";
    import { cn } from "#lib/utils.js";
    import { isGuestBlockedHref, type AccountMenuOption } from "./app-nav";

    type NavTab = {
        readonly href: string;
        readonly icon: string;
        readonly label: string;
        readonly active: boolean;
    };

    let {
        open = $bindable(false),
        primaryTabs,
        secondaryTabs,
        accountOptions,
        hasSession = true,
    }: {
        open?: boolean;
        primaryTabs: readonly NavTab[];
        secondaryTabs: readonly NavTab[];
        accountOptions: readonly AccountMenuOption[];
        hasSession?: boolean;
    } = $props();

    let dialogEl = $state<HTMLDivElement | null>(null);

    function close() {
        open = false;
    }

    function handleBackdropClick(event: MouseEvent) {
        if (event.target === event.currentTarget) {
            close();
        }
    }

    function handleKeydown(event: KeyboardEvent) {
        if (open && event.key === "Escape") {
            event.preventDefault();
            close();
        }
    }

    const portal: Attachment<HTMLDivElement> = (node) => {
        document.body.appendChild(node);
        return () => node.remove();
    };

    $effect(() => {
        if (!open) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => {
            document.body.style.overflow = previousOverflow;
        };
    });

    $effect(() => {
        if (!open) return;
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

{#if open}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
        bind:this={dialogEl}
        {@attach portal}
        class="fixed inset-0 z-70 flex items-end justify-center bg-black/35 backdrop-blur-[2px] sm:items-center sm:p-4"
        transition:fade={{ duration: 150, easing: cubicOut }}
        onclick={handleBackdropClick}
        role="dialog"
        aria-modal="true"
        aria-label="Navigation"
        tabindex="-1"
    >
        <nav
            class="flex max-h-[84dvh] w-full max-w-[28rem] flex-col overflow-hidden rounded-t-xl border border-b-0 border-border bg-surface-container-lowest shadow-xl sm:rounded-xl sm:border-b"
            transition:fly={{ y: 16, duration: 160, easing: cubicOut }}
            aria-label="App navigation"
        >
            <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
                <a
                    href={resolve("")}
                    onclick={close}
                    class="inline-flex items-center gap-2 rounded-md text-base md:text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <Icon
                        name="cloud"
                        class={offlineMode.isLocal ? "text-muted-foreground" : "text-primary-soft-foreground"}
                        fontsize={22}
                    />
                    <span>ProblemCloud</span>
                    {#if offlineMode.isLocal}
                        <span
                            class="rounded-full bg-surface-container-high px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                        >
                            Offline
                        </span>
                    {/if}
                </a>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    class="text-muted-foreground hover:text-foreground"
                    onclick={close}
                    aria-label="Close navigation"
                >
                    <Icon name="close" fontsize={19} />
                </Button>
            </div>

            <div
                class="min-h-0 flex-1 overflow-y-auto px-3 py-3 pb-[calc(1rem+var(--safe-area-bottom))] [scrollbar-width:thin]"
            >
                <div class="grid grid-cols-2 gap-1.5">
                    {#each primaryTabs as tab (tab.href)}
                        {const requiresAccount = $derived(!hasSession && isGuestBlockedHref(tab.href))}
                        <a
                            href={resolve(tab.href as "")}
                            onclick={close}
                            title={requiresAccount ? "Requires an account" : undefined}
                            aria-current={tab.active ? "page" : undefined}
                            class={cn(
                                "flex min-h-12 items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-[15px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                tab.active
                                    ? "bg-primary-soft text-primary-soft-foreground"
                                    : "bg-surface-container-low/60 text-foreground hover:bg-surface-container",
                                requiresAccount && !tab.active && "text-muted-foreground",
                            )}
                        >
                            <Icon
                                name={tab.icon}
                                fill={tab.active}
                                fontsize={18}
                                class={cn(
                                    "shrink-0",
                                    tab.active ? "text-primary-soft-foreground" : "text-muted-foreground",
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

                {#if secondaryTabs.length > 0}
                    <div class="my-3 border-t border-border/60"></div>
                    <div class="flex flex-col gap-0.5">
                        {#each secondaryTabs as tab (tab.href)}
                            {const requiresAccount = $derived(!hasSession && isGuestBlockedHref(tab.href))}
                            <a
                                href={resolve(tab.href as "")}
                                onclick={close}
                                title={requiresAccount ? "Requires an account" : undefined}
                                aria-current={tab.active ? "page" : undefined}
                                class={cn(
                                    "flex min-h-11 items-center gap-3 rounded-xl px-3.5 py-2.5 text-[15px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    tab.active
                                        ? "bg-primary-soft text-primary-soft-foreground"
                                        : "text-foreground hover:bg-muted/70",
                                    requiresAccount && !tab.active && "text-muted-foreground",
                                )}
                            >
                                <Icon
                                    name={tab.icon}
                                    fill={tab.active}
                                    fontsize={18}
                                    class={cn(
                                        "shrink-0",
                                        tab.active ? "text-primary-soft-foreground" : "text-muted-foreground",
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

                {#if accountOptions.length > 0}
                    <div class="my-3 border-t border-border/60"></div>
                    <div class="flex flex-col gap-0.5">
                        {#each accountOptions as option, idx (idx)}
                            {#if option.type === "divider"}
                                <div class="my-1.5 border-t border-border/50"></div>
                            {:else if option.type === "header"}
                                <div class="truncate px-3 py-0.5 text-xs font-medium text-muted-foreground">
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
                                        "flex min-h-11 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-[15px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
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
                                            fontsize={18}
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
        </nav>
    </div>
{/if}
