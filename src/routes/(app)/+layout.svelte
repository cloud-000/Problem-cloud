<script lang="ts">
    import { page } from "$app/state";
    import { enhance } from "$app/forms";
    import { afterNavigate, goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { browser } from "$app/env";
    import { onMount } from "svelte";
    import { fromAction } from "svelte/attachments";
    import { MediaQuery } from "svelte/reactivity";
    import { Button } from "#lib/components/button/index.js";
    import { ToastContainer } from "#lib/components/toast/index.js";
    import { ModalContainer } from "#lib/components/modal/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
    import CoachLauncher from "#lib/components/coach/coach-launcher.svelte";
    import type { Component } from "svelte";
    import {
        UtilityPanel,
        UtilityPanelRegister,
    } from "#lib/components/utility-panel/index.js";
    import { setAppScrollViewport } from "#lib/components/virtual-list/index.js";
    import { cn } from "#lib/utils.js";
    import { toasts, type Toast } from "#lib/state/toast.svelte.js";
    import {
        fetchUnread,
        subscribeToNotifications,
        markRead,
        toToast,
    } from "#lib/notifications.js";
    import { deviceDetails } from "#lib/mobile.svelte.js";
    import { topbar } from "#lib/state/topbar.svelte.js";
    import { shell } from "#lib/state/shell.svelte.js";
    import { settings } from "#lib/state/settings.svelte.js";
    import { coachShell } from "#lib/state/coach-shell.svelte.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import { configureOnboardingAck } from "#lib/onboarding/index.js";
    import { clearHomeSnapshot } from "#lib/home-snapshot.js";
    import {
        loadSidebarExpanded,
        saveSidebarExpanded,
    } from "#lib/sidebar-persistence.js";
    import type { OfflineSyncStatus } from "#lib/offline/sync.js";
    import type { HostedAllowance } from "#lib/ai/hosted-allowance.js";
    import MobileNavSheet from "./MobileNavSheet.svelte";
    import AppSidebar from "./AppSidebar.svelte";
    import MobileBottomNav from "./MobileBottomNav.svelte";
    import {
        BASE_PRIMARY_TABS,
        COACH_TAB,
        GUEST_ONLY_ACCOUNT_ROUTES,
        SECONDARY_TABS,
        buildAccountOptions,
        isProfileRoute,
        primaryTabActive,
        routeMatches,
    } from "./app-nav";

    let { data, children } = $props();
    let { supabase, session, user, profile } = $derived(data);

    let hostedAllowance = $state<HostedAllowance | null>(null);
    $effect(() => {
        const pending = data.hostedAllowance;
        let current = true;
        hostedAllowance = null;
        Promise.resolve(pending).then(
            (value) => {
                if (current) hostedAllowance = value ?? null;
            },
            () => {
                if (current) hostedAllowance = null;
            },
        );
        return () => {
            current = false;
        };
    });

    let aiCoachEnabled = $derived(Boolean(data.aiCoachEnabled));
    let coachFabVisible = $derived(
        aiCoachEnabled &&
            coachShell.enabled &&
            shell.coachLauncherVisible &&
            utilityPanel.activeView === null,
    );
    let appScrollViewport = $state<HTMLElement | null>(null);
    let hydrated = $state(false);
    let syncStatus = $state<OfflineSyncStatus>({ state: "idle", pending: 0 });
    let CoachPanelComponent = $state<Component | null>(null);
    let CoachQuickAskComponent = $state<Component | null>(null);
    setAppScrollViewport({ getElement: () => appScrollViewport });

    $effect(() => {
        if (!aiCoachEnabled || utilityPanel.activeView !== "coach" || CoachPanelComponent) {
            return;
        }
        void import("#lib/components/coach/coach-panel.svelte").then((mod) => {
            CoachPanelComponent = mod.default;
        });
    });

    $effect(() => {
        if (!aiCoachEnabled || !coachShell.quickAskOpen || CoachQuickAskComponent) {
            return;
        }
        void import("#lib/components/coach/coach-quick-ask.svelte").then((mod) => {
            CoachQuickAskComponent = mod.default;
        });
    });

    $effect(() => {
        coachShell.configure(aiCoachEnabled, supabase);
        configureOnboardingAck(supabase, user?.id ?? null);
    });

    $effect(() => {
        if (!user) {
            if (browser) clearHomeSnapshot();
            return;
        }
        const userId = user.id;
        const client = supabase;
        let cancelled = false;
        let channel: ReturnType<typeof subscribeToNotifications> | null = null;
        let idleId: number | null = null;
        let timerId: ReturnType<typeof setTimeout> | null = null;

        const startNotifications = () => {
            if (cancelled) return;
            fetchUnread(client, userId)
                .then((rows) => {
                    if (cancelled) return;
                    for (const row of rows) toasts.add(toToast(row));
                })
                .catch(() => undefined);

            channel = subscribeToNotifications(client, userId, (row) => {
                toasts.add(toToast(row));
            });
        };

        const win = typeof window !== "undefined"
            ? (window as Window & {
                  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
                  cancelIdleCallback?: (id: number) => void;
              })
            : null;
        if (win && typeof win.requestIdleCallback === "function") {
            idleId = win.requestIdleCallback(startNotifications, { timeout: 1500 });
        } else {
            timerId = setTimeout(startNotifications, 1200);
        }

        return () => {
            cancelled = true;
            if (idleId !== null && win?.cancelIdleCallback) {
                win.cancelIdleCallback(idleId);
            }
            if (timerId !== null) clearTimeout(timerId);
            if (channel) client.removeChannel(channel);
        };
    });

    function onToastClose(toast: Toast) {
        if (user && toast.notificationId != null) {
            markRead(supabase, user.id, toast.notificationId);
        }
    }

    let primaryTabs = $derived([...BASE_PRIMARY_TABS]);
    let secondaryTabs = $derived(
        aiCoachEnabled
            ? [SECONDARY_TABS[0], COACH_TAB, ...SECONDARY_TABS.slice(1)]
            : [...SECONDARY_TABS],
    );

    let expanded = $state(browser ? loadSidebarExpanded(localStorage) : true);

    onMount(() => {
        hydrated = true;
        if (!user) return;
        const now = Date.now();
        const activityCutoff = now - 15 * 60 * 1000;
        if (profile && new Date(profile.last_active_at).getTime() < activityCutoff) {
            supabase
                .from("profiles")
                .update({ last_active_at: new Date(now).toISOString() })
                .eq("id", user.id)
                .lt("last_active_at", new Date(activityCutoff).toISOString())
                .then(
                    () => undefined,
                    () => undefined,
                );
        }

        let disposed = false;
        let stopSync: (() => void) | null = null;
        let unsubscribeStatus: (() => void) | null = null;
        const userId = user.id;
        const label = profile?.username ?? session?.user?.email ?? null;
        const client = supabase;

        void import("#lib/offline/sync.js").then(({ offlineSyncStatus, startForegroundOfflineSync }) => {
            if (disposed) return;
            unsubscribeStatus = offlineSyncStatus().subscribe((value) => {
                syncStatus = value;
            });
            stopSync = startForegroundOfflineSync({
                userId,
                label,
                supabase: client,
            });
        });

        return () => {
            disposed = true;
            stopSync?.();
            unsubscribeStatus?.();
        };
    });

    function setSidebarExpanded(value: boolean) {
        expanded = value;
        saveSidebarExpanded(localStorage, value);
    }

    const portraitQuery = new MediaQuery("(orientation: portrait)", false);
    const isMobilePortrait = $derived(deviceDetails.isMobile && portraitQuery.current);
    const showNav = $derived(!isMobilePortrait || shell.mobileNavVisible);

    let logoutForm = $state<HTMLFormElement | null>(null);

    function openFeedback() {
        if (!user) return;
        const currentUser = user;
        const client = supabase;
        void import("./settings/FeedbackModal.svelte").then(({ default: FeedbackModal }) => {
            modal.show(
                FeedbackModal,
                { supabase: client, user: currentUser },
                { title: "Send feedback", size: "md" },
            );
        });
    }

    const navigateTo = (href: string) => {
        void goto(resolve(href as ""));
    };

    let secondaryOptions = $derived.by<DropdownOption[]>(() =>
        secondaryTabs.map((tab) => ({
            label: tab.label,
            icon: tab.icon,
            onclick: () => navigateTo(tab.href),
        })),
    );

    let profileOptions = $derived.by<DropdownOption[]>(() =>
        buildAccountOptions({
            profile,
            session,
            user,
            hostedAllowance,
            showBetaFeatures: settings.showBetaFeatures,
            navigate: navigateTo,
            onFeedback: openFeedback,
            onLogout: () => {
                clearHomeSnapshot();
                logoutForm?.requestSubmit();
            },
        }),
    );

    let guestOptions = $derived.by<DropdownOption[]>(() => [
        ...profileOptions,
        { type: "divider" },
        {
            label: "Log in",
            icon: "login",
            onclick: () => navigateTo("auth/login"),
        },
    ]);

    let accountOptions = $derived(session ? profileOptions : guestOptions);

    let isMoreActive = $derived(
        secondaryTabs.some((tab) => routeMatches(page.url.pathname, tab.href)),
    );
    let isProfileActive = $derived(isProfileRoute(page.url.pathname));
    let isGuestMenuActive = $derived(
        isProfileActive || routeMatches(page.url.pathname, "/auth/login"),
    );

    let navSheetPrimaryTabs = $derived(
        primaryTabs.map((tab) => ({
            ...tab,
            active: primaryTabActive(page.url.pathname, tab.href),
        })),
    );
    let navSheetSecondaryTabs = $derived(
        secondaryTabs.map((tab) => ({
            ...tab,
            active: routeMatches(page.url.pathname, tab.href),
        })),
    );

    afterNavigate(() => {
        shell.closeMobileNavSheet();
    });

    $effect(() => {
        if (showNav && shell.mobileNavSheetOpen) {
            shell.closeMobileNavSheet();
        }
    });

    let guestRouteBlocked = $derived(
        !user &&
            GUEST_ONLY_ACCOUNT_ROUTES.some((route) =>
                routeMatches(page.url.pathname, route),
            ),
    );

    function handleCoachShortcut(event: KeyboardEvent) {
        if (!aiCoachEnabled || event.defaultPrevented) return;
        if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "j") {
            return;
        }
        if (!shell.coachAvailable) return;
        event.preventDefault();
        coachShell.toggleQuickAsk(document.activeElement as HTMLElement | null);
    }

    let toastedOwnerMismatch = false;
    $effect(() => {
        if (syncStatus.state === "owner-mismatch") {
            if (toastedOwnerMismatch) return;
            toastedOwnerMismatch = true;
            toasts.warning(
                "Offline data belongs to another account on this device. Switch back to sync or open it.",
            );
            return;
        }
        toastedOwnerMismatch = false;
    });
</script>

<svelte:window onkeydown={handleCoachShortcut} />

{#if syncStatus.state === "auth-required" || syncStatus.state === "overlap" || syncStatus.state === "failed"}
    <div
        class="pointer-events-none fixed inset-x-4 bottom-4 z-[70] mx-auto max-w-xl rounded-lg bg-surface-container-high px-4 py-2 text-center text-xs shadow-sm"
        role="status"
    >
        {#if syncStatus.state === "auth-required"}
            {syncStatus.pending} offline change{syncStatus.pending === 1 ? "" : "s"} remain on this device. Sign in again to sync.
        {:else if syncStatus.state === "overlap"}
            Offline work synced. {syncStatus.overlaps.length} item{syncStatus.overlaps.length === 1 ? "" : "s"} also changed online; the server applied offline answers in receipt order.
        {:else}
            Offline changes are still on this device, but need attention before later work can sync: {syncStatus.message}
        {/if}
    </div>
{/if}

<div
    data-hydrated={hydrated ? "true" : undefined}
    class={cn(
        "app-container flex h-dvh w-full overflow-hidden bg-background text-foreground",
        isMobilePortrait ? "flex-col-reverse pt-[var(--safe-area-top)]" : "flex-row",
    )}
>
    {#if showNav}
        {#if isMobilePortrait}
            <MobileBottomNav
                {primaryTabs}
                {secondaryTabs}
                {accountOptions}
                username={profile?.username ?? null}
                email={session?.user?.email ?? null}
                isPrimaryActive={(href) => primaryTabActive(page.url.pathname, href)}
                isSecondaryActive={(href) => routeMatches(page.url.pathname, href)}
                isMoreActive={isMoreActive || isProfileActive}
            />
        {:else}
            <AppSidebar
                bind:expanded
                onExpandedChange={setSidebarExpanded}
                {primaryTabs}
                {secondaryOptions}
                {accountOptions}
                isPrimaryActive={(href) => primaryTabActive(page.url.pathname, href)}
                {isMoreActive}
                isAccountActive={session ? isProfileActive : isGuestMenuActive}
                hasSession={Boolean(session)}
                username={profile?.username ?? null}
            />
        {/if}
    {/if}

    {#if session}
        <form
            bind:this={logoutForm}
            action="/auth/logout"
            method="POST"
            {@attach fromAction(enhance)}
            class="hidden"
        ></form>
    {/if}

    <div class="flex h-full flex-1 flex-col overflow-hidden">
        {#if topbar.visible}
            <div
                class="relative z-30 flex h-14 md:h-[var(--density-topbar-h,3rem)] shrink-0 items-center justify-between gap-x-3 gap-y-2 border-b border-border/70 px-3 md:px-4 select-none"
            >
                <div
                    class="absolute inset-0 -z-10 bg-background/85 backdrop-blur-md"
                ></div>
                {#if topbar.leftSnippet}
                    {@render topbar.leftSnippet()}
                {:else}
                    <div class="flex items-center gap-2">
                        {#if topbar.backHref}
                            <a
                                href={resolve(topbar.backHref.replace(/^\//, "") as "")}
                                class="inline-flex size-10 items-center justify-center rounded-lg text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground md:h-8 md:w-auto md:rounded-md md:px-1 md:text-xs"
                                aria-label={topbar.backLabel || "Back"}
                            >
                                <Icon name="arrow_back" fontsize={20} class="size-5" />
                            </a>
                        {/if}
                        {#if topbar.title}
                            <h1 class="text-base font-semibold md:text-sm">
                                {topbar.title}
                            </h1>
                        {/if}
                    </div>
                {/if}

                <div class="flex items-center gap-3">
                    {#if topbar.rightSnippet}
                        {@render topbar.rightSnippet()}
                    {/if}
                </div>
            </div>
        {/if}
        <div
            bind:this={appScrollViewport}
            class="flex-1 overflow-y-auto overscroll-contain p-0 [scrollbar-gutter:stable]"
        >
            {#if guestRouteBlocked}
                <main class="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center p-6">
                    <div class="rounded-xl border border-border bg-surface-container-lowest p-6">
                        <h1 class="type-section-title">Create an account to use this area</h1>
                        <p class="mt-2 type-secondary text-muted-foreground">
                            Guest practice is saved only in this browser. An account adds progress, goals, history, Coach, and sync across devices.
                        </p>
                        <div class="mt-5 flex flex-wrap gap-2">
                            <Button href="/auth/signup">Create account</Button>
                            <Button href="/practice" variant="outline">Continue practicing</Button>
                        </div>
                    </div>
                </main>
            {:else}
                {@render children()}
            {/if}
        </div>
    </div>

    {#if aiCoachEnabled}
        <UtilityPanelRegister
            view="coach"
            ownerId="app-shell:coach"
            label="Coach"
            sizing={{
                width: {
                    default: 400,
                    min: 320,
                    max: Number.POSITIVE_INFINITY,
                },
                mobileHeight: {
                    defaultRatio: 0.5,
                    minRatio: 0.35,
                    maxRatio: 0.9,
                },
            }}
        >
            {#if CoachPanelComponent}
                <CoachPanelComponent />
            {/if}
        </UtilityPanelRegister>
        {#if CoachQuickAskComponent}
            <CoachQuickAskComponent />
        {/if}
        <CoachLauncher />
    {/if}
    <UtilityPanel />

    <ToastContainer
        onDismiss={onToastClose}
        class={cn(
            utilityPanel.activeView && "utility-panel-toast-offset",
            coachFabVisible && "coach-fab-toast-offset",
        )}
        style={`--utility-panel-width: ${utilityPanel.renderedWidth}px; --utility-panel-height: ${utilityPanel.renderedHeight}px`}
    />
    <ModalContainer />
    <MobileNavSheet
        bind:open={
            () => shell.mobileNavSheetOpen,
            (value) =>
                value ? shell.openMobileNavSheet() : shell.closeMobileNavSheet()
        }
        primaryTabs={navSheetPrimaryTabs}
        secondaryTabs={navSheetSecondaryTabs}
        accountOptions={accountOptions}
    />
</div>

<style>
    @media (display-mode: standalone) {
        .app-container {
            height: 100vh;
        }
    }

    @media (min-width: 1280px) {
        :global(.utility-panel-toast-offset) {
            right: calc(var(--utility-panel-width) + 1rem);
        }
    }

    :global(.coach-fab-toast-offset) {
        bottom: 4.5rem;
    }

    @media (max-width: 767px) and (orientation: portrait) {
        :global(.utility-panel-toast-offset) {
            bottom: calc(var(--utility-panel-height) + 1rem);
        }

        :global(.coach-fab-toast-offset) {
            bottom: 10rem;
        }
    }
</style>
