<script lang="ts">
    import { page } from "$app/state";
    import { enhance } from "$app/forms";
    import { afterNavigate, beforeNavigate, goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { browser } from "$app/env";
    import { PUBLIC_SUPABASE_URL } from "$app/env/public";
    import { onMount } from "svelte";
    import { fromAction } from "svelte/attachments";
    import { MediaQuery } from "svelte/reactivity";
    import { Button } from "#lib/components/button/index.js";
    import LazyLoadError from "#lib/components/LazyLoadError.svelte";
    import { ToastContainer } from "#lib/components/toast/index.js";
    import { ModalContainer } from "#lib/components/modal/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
    import CoachLauncher from "#lib/components/coach/coach-launcher.svelte";
    import type { Component } from "svelte";
    import { UtilityPanel, UtilityPanelRegister } from "#lib/components/utility-panel/index.js";
    import { setAppScrollViewport } from "#lib/components/virtual-list/context.js";
    import { cn } from "#lib/utils.js";
    import { toasts, type Toast } from "#lib/state/toast.svelte.js";
    import { fetchUnread, subscribeToNotifications, markRead, toToast } from "#lib/notifications.js";
    import { deviceDetails } from "#lib/mobile.svelte.js";
    import { topbar } from "#lib/state/topbar.svelte.js";
    import { shell } from "#lib/state/shell.svelte.js";
    import { activeNavState } from "#lib/state/active-nav.svelte.js";
    import { settings } from "#lib/state/settings.svelte.js";
    import { coachShell } from "#lib/state/coach-shell.svelte.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import { Theme } from "#lib/utils/Theme.svelte.js";
    import { configureOnboardingAck } from "#lib/onboarding/index.js";
    import { clearHomeSnapshot } from "#lib/home-snapshot.js";
    import {
        GUEST_APP_SHELL_COOKIE,
        evaluateGuestAppNavigation,
        markGuestSeenAppShell,
    } from "#lib/guest-app-shell.js";
    import { hostedAllowanceStore } from "#lib/state/hosted-allowance.svelte.js";
    import { loadSidebarExpanded, saveSidebarExpanded } from "#lib/sidebar-persistence.js";
    import type { OfflineSyncStatus } from "#lib/offline/sync.js";
    import MobileNavSheet from "./MobileNavSheet.svelte";
    import AppSidebar from "./AppSidebar.svelte";
    import MobileBottomNav from "./MobileBottomNav.svelte";
    import {
        BASE_PRIMARY_TABS,
        COACH_TAB,
        GUEST_ONLY_ACCOUNT_ROUTES,
        SECONDARY_TABS,
        buildAccountOptions,
        isGuestBlockedHref,
        isProfileRoute,
        primaryTabActive,
        routeMatches,
        type AccountMenuOption,
    } from "./app-nav";

    let { data, children } = $props();
    let { supabase, session, user, profile } = $derived(data);

    let hostedAllowance = $derived(hostedAllowanceStore.forUser(user?.id ?? null));

    let aiCoachEnabled = $derived(Boolean(data.aiCoachEnabled));
    let coachFabVisible = $derived(
        aiCoachEnabled && coachShell.enabled && shell.coachLauncherVisible && utilityPanel.activeView === null,
    );
    let appScrollViewport = $state<HTMLElement | null>(null);
    let hydrated = $state(false);
    let syncStatus = $state<OfflineSyncStatus>({ state: "idle", pending: 0 });
    let CoachPanelComponent = $state<Component | null>(null);
    let coachPanelLoadError = $state(false);
    let coachPanelRetry = $state(0);
    setAppScrollViewport({ getElement: () => appScrollViewport });

    $effect(() => {
        void coachPanelRetry;
        if (!aiCoachEnabled || utilityPanel.activeView !== "coach" || CoachPanelComponent || coachPanelLoadError) {
            return;
        }
        void import("#lib/components/coach/coach-panel.svelte")
            .then((mod) => {
                CoachPanelComponent = mod.default;
            })
            .catch(() => {
                coachPanelLoadError = true;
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

        const win =
            typeof window !== "undefined"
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
        aiCoachEnabled ? [SECONDARY_TABS[0], COACH_TAB, ...SECONDARY_TABS.slice(1)] : [...SECONDARY_TABS],
    );

    let expanded = $state(browser ? loadSidebarExpanded(localStorage) : true);

    onMount(() => {
        hydrated = true;
        if (!user) return;
        const now = Date.now();
        const activityCutoff = now - 15 * 60 * 1000;
        const pingKey = `pc:last-active-ping:${user.id}`;
        let lastPinged = 0;
        try {
            lastPinged = Number(sessionStorage.getItem(pingKey) ?? "0") || 0;
        } catch {
            lastPinged = 0;
        }
        if (
            lastPinged < activityCutoff &&
            profile &&
            new Date(profile.last_active_at).getTime() < activityCutoff
        ) {
            try {
                sessionStorage.setItem(pingKey, String(now));
            } catch {
                // Ignore storage errors.
            }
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
        let idleId: number | null = null;
        let timerId: ReturnType<typeof setTimeout> | null = null;
        const userId = user.id;
        const label = profile?.username ?? session?.user?.email ?? null;
        const client = supabase;

        // Defer importing the 81 KB offline sync + IndexedDB stack until idle so
        // cold page loads never pay its parse/open cost before first interaction.
        const startOfflineSync = () => {
            if (disposed) return;
            void import("#lib/offline/sync.js")
                .then(({ offlineSyncStatus, startForegroundOfflineSync }) => {
                    if (disposed) return;
                    unsubscribeStatus = offlineSyncStatus().subscribe((value) => {
                        syncStatus = value;
                    });
                    stopSync = startForegroundOfflineSync({
                        userId,
                        label,
                        supabase: client,
                    });
                })
                .catch(() => undefined);
        };

        const win =
            typeof window !== "undefined"
                ? (window as Window & {
                      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
                      cancelIdleCallback?: (id: number) => void;
                  })
                : null;
        if (win && typeof win.requestIdleCallback === "function") {
            idleId = win.requestIdleCallback(startOfflineSync, { timeout: 3000 });
        } else {
            timerId = setTimeout(startOfflineSync, 2000);
        }

        return () => {
            disposed = true;
            if (idleId !== null && win?.cancelIdleCallback) {
                win.cancelIdleCallback(idleId);
            }
            if (timerId !== null) clearTimeout(timerId);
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
        void import("./settings/FeedbackModal.svelte")
            .then(({ default: FeedbackModal }) => {
                modal.show(FeedbackModal, { supabase: client, user: currentUser }, { title: "Send feedback", size: "md" });
            })
            .catch(() => {
                toasts.error("Couldn't open feedback form. Check your connection and try again.");
            });
    }

    const navigateTo = (href: string) => {
        void goto(resolve(href as ""));
    };

    let secondaryOptions = $derived.by<DropdownOption[]>(() =>
        secondaryTabs.map((tab) => ({
            label: tab.label,
            icon: tab.icon,
            color: !session && isGuestBlockedHref(tab.href) ? "text-muted-foreground" : undefined,
            onclick: () => navigateTo(tab.href),
        })),
    );

    let accountOptions = $derived.by<AccountMenuOption[]>(() =>
        buildAccountOptions({
            profile,
            session,
            user,
            hostedAllowance,
            showBetaFeatures: settings.showBetaFeatures,
            pathname: page.url.pathname,
            isDark: Theme.isDark,
            onToggleTheme: () => Theme.setUserTheme(Theme.isDark ? "light" : "dark"),
            navigate: navigateTo,
            onFeedback: openFeedback,
            onLogout: () => {
                clearHomeSnapshot();
                logoutForm?.requestSubmit();
            },
        }),
    );

    let isMoreActive = $derived(secondaryTabs.some((tab) => routeMatches(page.url.pathname, tab.href)));
    let isProfileActive = $derived(isProfileRoute(page.url.pathname));
    let isGuestMenuActive = $derived(
        isProfileActive ||
            routeMatches(page.url.pathname, "/auth/login") ||
            routeMatches(page.url.pathname, "/auth/signup"),
    );

    let navSheetPrimaryTabs = $derived(
        primaryTabs.map((tab) => ({
            ...tab,
            active: primaryTabActive(page.url.pathname, tab.href, activeNavState.override),
        })),
    );
    let navSheetSecondaryTabs = $derived(
        secondaryTabs.map((tab) => ({
            ...tab,
            active: routeMatches(page.url.pathname, tab.href),
        })),
    );

    beforeNavigate((navigation) => {
        if (user) return;
        const target = navigation.to?.url;
        if (!target || target.origin !== location.origin) return;
        const hasGuestCookie = document.cookie
            .split(";")
            .some((part) => part.trim() === `${GUEST_APP_SHELL_COOKIE}=1`);
        const decision = evaluateGuestAppNavigation(target, hasGuestCookie);
        if (decision === "allow-and-mark") {
            markGuestSeenAppShell();
        } else if (decision === "redirect-welcome") {
            navigation.cancel();
            void goto(resolve("welcome"));
        }
    });

    afterNavigate(() => {
        shell.closeMobileNavSheet();
    });

    $effect(() => {
        if (showNav && shell.mobileNavSheetOpen) {
            shell.closeMobileNavSheet();
        }
    });

    let guestRouteBlocked = $derived(
        !user && GUEST_ONLY_ACCOUNT_ROUTES.some((route) => routeMatches(page.url.pathname, route)),
    );

    function handleCoachShortcut(event: KeyboardEvent) {
        if (!aiCoachEnabled || event.defaultPrevented) return;
        if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "j") {
            return;
        }
        if (!shell.coachAvailable) return;
        event.preventDefault();
        coachShell.toggleCoach(document.activeElement as HTMLElement | null);
    }

    let toastedOwnerMismatch = false;
    $effect(() => {
        if (syncStatus.state === "owner-mismatch") {
            if (toastedOwnerMismatch) return;
            toastedOwnerMismatch = true;
            toasts.warning("Offline data belongs to another account on this device. Switch back to sync or open it.");
            return;
        }
        toastedOwnerMismatch = false;
    });
</script>

<svelte:window onkeydown={handleCoachShortcut} />

<svelte:head>
    <link rel="preconnect" href={PUBLIC_SUPABASE_URL} crossorigin="anonymous" />
    {#if guestRouteBlocked}
        <title>Sign in required · ProblemCloud</title>
    {/if}
</svelte:head>

{#if syncStatus.state === "auth-required" || syncStatus.state === "overlap" || syncStatus.state === "failed"}
    <div
        class="pointer-events-none fixed inset-x-4 bottom-4 z-[70] mx-auto max-w-xl rounded-lg bg-surface-container-high px-4 py-2 text-center text-xs shadow-sm"
        role="status"
    >
        {#if syncStatus.state === "auth-required"}
            {syncStatus.pending} offline change{syncStatus.pending === 1 ? "" : "s"} remain on this device. Sign in again
            to sync.
        {:else if syncStatus.state === "overlap"}
            Offline work synced. {syncStatus.overlaps.length} item{syncStatus.overlaps.length === 1 ? "" : "s"} also changed
            online; the server applied offline answers in receipt order.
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
                hasSession={Boolean(session)}
                username={profile?.username ?? null}
                email={session?.user?.email ?? null}
                isPrimaryActive={(href) => primaryTabActive(page.url.pathname, href, activeNavState.override)}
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
                isPrimaryActive={(href) => primaryTabActive(page.url.pathname, href, activeNavState.override)}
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
                <div class="absolute inset-0 -z-10 bg-background/85 backdrop-blur-md"></div>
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
            class="relative flex-1 overflow-y-auto overscroll-contain p-0 [scrollbar-gutter:stable]"
        >
            {#if guestRouteBlocked}
                <main class="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center p-6">
                    <div class="rounded-xl border border-border bg-surface-container-lowest p-6">
                        <h1 class="type-section-title">Create an account to use this area</h1>
                        <p class="mt-2 type-secondary text-muted-foreground">
                            An account adds progress tracking, goals, history, Coach, and sync across devices.
                        </p>
                        <div class="mt-5 flex flex-wrap gap-2">
                            <Button href="/auth/signup">Create account</Button>
                            <Button href="/auth/login" variant="outline">Log in</Button>
                            <Button href="/practice" variant="ghost">Continue practicing</Button>
                        </div>
                        <p class="mt-4 type-caption text-muted-foreground">
                            Guest practice progress stays saved on this browser only.
                        </p>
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
            {:else if coachPanelLoadError}
                <LazyLoadError
                    title="Couldn't load AI Coach"
                    fullHeight
                    onRetry={() => {
                        coachPanelLoadError = false;
                        coachPanelRetry += 1;
                    }}
                    onClose={() => utilityPanel.close()}
                />
            {/if}
        </UtilityPanelRegister>
        <CoachLauncher />
    {/if}
    <UtilityPanel />

    <ToastContainer
        onDismiss={onToastClose}
        class={cn(utilityPanel.activeView && "utility-panel-toast-offset", coachFabVisible && "coach-fab-toast-offset")}
        style={`--utility-panel-width: ${utilityPanel.renderedWidth}px; --utility-panel-height: ${utilityPanel.renderedHeight}px`}
    />
    <ModalContainer />
    <MobileNavSheet
        bind:open={
            () => shell.mobileNavSheetOpen,
            (value) => (value ? shell.openMobileNavSheet() : shell.closeMobileNavSheet())
        }
        primaryTabs={navSheetPrimaryTabs}
        secondaryTabs={navSheetSecondaryTabs}
        {accountOptions}
        hasSession={Boolean(session)}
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
