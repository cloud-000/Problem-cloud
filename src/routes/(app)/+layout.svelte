<script lang="ts">
   import * as Sidebar from "#lib/components/sidebar/index.js";
   import { Button } from "#lib/components/button/index.js";
   import { ToastContainer } from "#lib/components/toast/index.js";
   import { ModalContainer } from "#lib/components/modal/index.js";
   import { page } from "$app/state";
   import { enhance } from "$app/forms";
   import { Icon } from "#lib/components/icon/index.js";
   import { cn } from "#lib/utils.js";
   import { toasts, type Toast } from "#lib/state/toast.svelte.js";
   import {
      fetchUnread,
      subscribeToNotifications,
      markRead,
      toToast,
   } from "#lib/notifications.js";
   import {
      DropdownMenu,
      type DropdownOption,
   } from "#lib/components/dropdown-menu/index.js";
   import { deviceDetails } from "#lib/mobile.svelte.js";
   import { afterNavigate, goto } from "$app/navigation";
   import { topbar } from "#lib/state/topbar.svelte.js";
   import { shell } from "#lib/state/shell.svelte.js";
   import { settings } from "#lib/state/settings.svelte.js";
   import { CoachLauncher, CoachPanel, CoachQuickAsk } from "#lib/components/coach/index.js";
   import {
      UtilityPanel,
      UtilityPanelRegister,
   } from "#lib/components/utility-panel/index.js";
   import { coach } from "#lib/state/coach.svelte.js";
   import { configureOnboardingAck } from "#lib/onboarding/index.js";
   import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
   import { resolve } from "$app/paths";
   import { MediaQuery } from "svelte/reactivity";
   import { onMount } from "svelte";
   import { browser } from '$app/env';
   import { setAppScrollViewport } from "#lib/components/virtual-list/index.js";
   import {
      loadSidebarExpanded,
      saveSidebarExpanded,
   } from "#lib/sidebar-persistence.js";
   import { modal } from "#lib/state/modal.svelte.js";
   import FeedbackModal from "./settings/FeedbackModal.svelte";
   import MobileNavSheet from "./MobileNavSheet.svelte";
   import { offlineSyncStatus, startForegroundOfflineSync } from "#lib/offline/sync.js";
   import OfflineModeChip from "#lib/offline/OfflineModeChip.svelte";
   import { offlineMode } from "#lib/state/offline-mode.svelte.js";
   import { hostedUsageMenuLabel } from "#lib/ai/hosted-allowance.js";
   import type { HostedAllowance } from "#lib/ai/hosted-allowance.js";

   let { data, children } = $props();
   let { supabase, session, user, profile } = $derived(data);
   let hostedAllowance = $state<HostedAllowance | null>(null);
   $effect(() => {
      const pending = data.hostedAllowance;
      let current = true;
      hostedAllowance = null;
      Promise.resolve(pending).then(
         (value) => { if (current) hostedAllowance = value ?? null; },
         () => { if (current) hostedAllowance = null; },
      );
      return () => { current = false; };
   });
   let aiCoachEnabled = $derived(Boolean(data.aiCoachEnabled));
   let coachFabVisible = $derived(
      aiCoachEnabled &&
         coach.enabled &&
         shell.coachLauncherVisible &&
         utilityPanel.activeView === null,
   );
   let appScrollViewport = $state<HTMLElement | null>(null);
   const syncStatus = offlineSyncStatus();
   setAppScrollViewport({ getElement: () => appScrollViewport });

   $effect(() => {
      coach.configure(aiCoachEnabled);
      coach.configureContextResolver(supabase);
      configureOnboardingAck(supabase, user?.id ?? null);
   });

   // Surface notifications as toasts for authenticated users: replay unread ones on
   // load, then stream new inserts in real time. Auto-dismiss leaves them unread; only
   // an explicit close persists a read record (see markRead below).
   $effect(() => {
      if (!user) return;
      const userId = user.id;

      fetchUnread(supabase, userId).then((rows) => {
         for (const row of rows) toasts.add(toToast(row));
      }).catch(() => undefined);

      const channel = subscribeToNotifications(supabase, userId, (row) => {
         toasts.add(toToast(row));
      });

      return () => {
         supabase.removeChannel(channel);
      };
   });

   // Only DB-backed toasts (with a notificationId) get a persisted read record;
   // client-only toasts dismiss purely on the client.
   function onToastClose(toast: Toast) {
      if (user && toast.notificationId != null)
         markRead(supabase, user.id, toast.notificationId);
   }

   const basePrimaryTabs = [
      { href: "", icon: "home", label: "Home" },
      { href: "practice", icon: "sprint", label: "Practice" },
      { href: "library", icon: "book_5", label: "Library" },
      { href: "progress", icon: "insights", label: "Progress" },
      { href: "goals", icon: "flag", label: "Goals" },
   ] as const;

   // The Coach's full-screen surface. Deliberately the *only* way in: nothing
   // inside the app escalates into the route, so if Coach is disabled the tab is
   // absent rather than landing on an explanation.
   const coachTab = { href: "coach", icon: "auto_awesome", label: "Coach" } as const;

   let primaryTabs = $derived(
      aiCoachEnabled ? [...basePrimaryTabs, coachTab] : [...basePrimaryTabs],
   );

   const secondaryTabs = [
      { href: "tests", icon: "timer", label: "Tests" },
      { href: "whiteboard", icon: "draw", label: "Whiteboard" },
      { href: "leaderboard", icon: "leaderboard", label: "Leaderboard" },
      { href: "roadmap", icon: "map", label: "Product roadmap" },
   ] as const;

   function routeMatches(pathname: string, href: string) {
      const normalizedHref = href === "" ? "/" : (href.startsWith("/") ? href : `/${href}`);
      return normalizedHref === "/"
         ? pathname === "/"
         : pathname === normalizedHref || pathname.startsWith(`${normalizedHref}/`);
   }

   function primaryIsActive(href: string) {
      if (href === "progress" || href === "/progress") {
         return routeMatches(page.url.pathname, href) || routeMatches(page.url.pathname, "/history");
      }
      if (href === "library" || href === "/library") {
         return routeMatches(page.url.pathname, href) || routeMatches(page.url.pathname, "/find");
      }
      return routeMatches(page.url.pathname, href);
   }
   // Sidebar state
   let expanded = $state(browser ? loadSidebarExpanded(localStorage) : true);
   let sidebarPreferenceLoaded = browser;

   onMount(() => {
      sidebarPreferenceLoaded = true;
      if (!user) return;
      const now = Date.now();
      const activityCutoff = now - 15 * 60 * 1000;
      if (profile && new Date(profile.last_active_at).getTime() < activityCutoff) {
         supabase.from("profiles")
            .update({ last_active_at: new Date(now).toISOString() })
            .eq("id", user.id)
            .lt("last_active_at", new Date(activityCutoff).toISOString())
            .then(() => undefined, () => undefined);
      }
      return startForegroundOfflineSync({
         userId: user.id,
         label: profile?.username ?? session?.user?.email ?? null,
         supabase,
      });
   });

   function setSidebarExpanded(value: boolean) {
      expanded = value;
      saveSidebarExpanded(localStorage, value);
   }

   const portraitQuery = new MediaQuery("(orientation: portrait)", false);
   let isPortrait = $derived(portraitQuery.current);

   const isMobilePortrait = $derived(deviceDetails.isMobile && isPortrait);

   // A route with its own mobile bottom bar (the trainer) takes the nav's place
   // rather than stacking on top of it.
   const showNav = $derived(!isMobilePortrait || shell.mobileNavVisible);

   // Reference to the logout form so we can programmatically submit it on mobile portrait dropdown clicks
   let logoutForm = $state<HTMLFormElement | null>(null);

   function openFeedback() {
      if (!user) return;
      modal.show(
         FeedbackModal,
         { supabase, user },
         { title: "Send feedback", size: "md" },
      );
   }

   function addAccountOptions(list: DropdownOption[]) {
      if (profile) {
         list.push({ label: profile.username || "User", type: "header" });
      }
      if (session?.user?.email) {
         list.push({ label: session.user.email, type: "header" });
      }
      if (profile || session?.user?.email) list.push({ type: "divider" });

      list.push({
         label: "Settings",
         icon: "settings",
         onclick: () => goto(resolve('settings'))
      });
      if (hostedAllowance) {
         list.push({
            label: hostedUsageMenuLabel(hostedAllowance.remainingPct),
            icon: "data_usage",
            color: hostedAllowance.remainingPct === 0 ? "text-destructive" : undefined,
            onclick: () => goto(resolve('usage'))
         });
      }
      list.push({
         label: "Help",
         icon: "help",
         onclick: () => goto(resolve('help'))
      });
      list.push({
         label: "Downloaded content",
         icon: "download",
         onclick: () => goto(resolve('offline'))
      });
      if (user) {
         list.push({
            label: "Send feedback",
            icon: "feedback",
            onclick: openFeedback,
         });
      }
      if ((profile?.admin_rank ?? 0) > 0) {
         list.push({ type: "divider" });
         list.push({
            label: "Admin tools",
            icon: "admin_panel_settings",
            onclick: () => goto(resolve('admin'))
         });
      }
      if (settings.showBetaFeatures) {
         list.push({
            label: "Developer tools",
            icon: "labs",
            onclick: () => goto(resolve('testing-features'))
         });
      }
      if (session) {
         list.push({ type: "divider" });
         list.push({
            label: "Log out",
            icon: "logout",
            color: "text-destructive",
            onclick: () => logoutForm?.requestSubmit(),
         });
      }
   }

   let secondaryOptions = $derived.by<DropdownOption[]>(() =>
      secondaryTabs.map((tab) => ({
         label: tab.label,
         icon: tab.icon,
         onclick: () => goto(resolve(tab.href)),
      })),
   );

   // Mobile More also owns account access because there is no separate profile
   // control in the compact bottom navigation.
   let mobileMoreOptions = $derived.by<DropdownOption[]>(() => {
      const list: DropdownOption[] = [];
      list.push(...secondaryOptions, { type: "divider" });
      addAccountOptions(list);
      return list;
   });

   let isMoreActive = $derived(
      secondaryTabs.some((tab) => routeMatches(page.url.pathname, tab.href)),
   );
   let isProfileActive = $derived(
      routeMatches(page.url.pathname, "/settings") ||
         routeMatches(page.url.pathname, "/help") ||
         routeMatches(page.url.pathname, "/offline") ||
         routeMatches(page.url.pathname, "/usage") ||
         routeMatches(page.url.pathname, "/admin") ||
         routeMatches(page.url.pathname, "/testing-features"),
   );
   let isGuestMenuActive = $derived(
      isProfileActive || routeMatches(page.url.pathname, "/auth/login"),
   );

   let profileOptions = $derived.by<DropdownOption[]>(() => {
      const list: DropdownOption[] = [];
      addAccountOptions(list);
      return list;
   });

   let guestOptions = $derived.by<DropdownOption[]>(() => {
      const list: DropdownOption[] = [];
      addAccountOptions(list);
      list.push({ type: "divider" });
      list.push({
         label: "Log in",
         icon: "login",
         onclick: () => goto(resolve('auth/login'))
      });
      return list;
   });

   let navSheetPrimaryTabs = $derived(
      primaryTabs.map((tab) => ({
         ...tab,
         active: primaryIsActive(tab.href),
      })),
   );

   let navSheetSecondaryTabs = $derived(
      secondaryTabs.map((tab) => ({
         ...tab,
         active: routeMatches(page.url.pathname, tab.href),
      })),
   );

   let navSheetAccountOptions = $derived(session ? profileOptions : guestOptions);

   afterNavigate(() => {
      shell.closeMobileNavSheet();
   });

   $effect(() => {
      if (showNav && shell.mobileNavSheetOpen) {
         shell.closeMobileNavSheet();
      }
   });

   const guestOnlyAccountRoutes = [
      "/progress", "/goals", "/history", "/offline", "/usage", "/leaderboard",
      "/admin", "/testing-features",
   ];
   let guestRouteBlocked = $derived(
      !user && guestOnlyAccountRoutes.some((route) => routeMatches(page.url.pathname, route)),
   );

   // The Coach's chord lives here rather than on a launcher, so suppressing the
   // button on one route can't kill the shortcut there. `shell.coachAvailable`
   // carries route-local rules the layout can't see (the trainer's mid-test lock).
   function handleCoachShortcut(event: KeyboardEvent) {
      if (!aiCoachEnabled || event.defaultPrevented) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "j")
         return;
      if (!shell.coachAvailable) return;
      event.preventDefault();
      coach.toggleQuickAsk(document.activeElement as HTMLElement | null);
   }

   // Owner-mismatch is re-published on every focus/visibility sync, so toast
   // once per episode rather than leaving a sticky banner on screen.
   let toastedOwnerMismatch = false;
   $effect(() => {
      if ($syncStatus.state === "owner-mismatch") {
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

<svelte:window onkeydown={handleCoachShortcut}></svelte:window>

{#if $syncStatus.state === "auth-required" || $syncStatus.state === "overlap" || $syncStatus.state === "failed"}
   <div class="pointer-events-none fixed inset-x-4 bottom-4 z-[70] mx-auto max-w-xl rounded-lg bg-surface-container-high px-4 py-2 text-center text-xs shadow-sm" role="status">
      {#if $syncStatus.state === "auth-required"}
         {$syncStatus.pending} offline change{$syncStatus.pending === 1 ? "" : "s"} remain on this device. Sign in again to sync.
      {:else if $syncStatus.state === "overlap"}
         Offline work synced. {$syncStatus.overlaps.length} item{$syncStatus.overlaps.length === 1 ? "" : "s"} also changed online; the server applied offline answers in receipt order.
      {:else}
         Offline changes are still on this device, but need attention before later work can sync: {$syncStatus.message}
      {/if}
   </div>
{/if}

{#snippet sidebarLink(href: string, icon: string, label: string, isActive: boolean)}
   <Sidebar.Item active={isActive} activeClass="" label={label}>
      {#snippet child({ props })}
         <a
            href={resolve(href as "")}
            {...props}
            aria-current={isActive ? "page" : undefined}
            class={cn(
               "type-secondary relative flex min-h-10 w-full items-center gap-3 rounded-md px-3 py-2 transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring",
               isActive
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
               expanded ? "justify-start" : "justify-center px-0 w-10 h-10",
            )}
         >
            <Icon
               fill={isActive}
               class={cn(
                  "shrink-0 transition-colors",
                  isActive && "text-primary-foreground",
               )} name={icon} />
            {#if expanded}
               <span class="truncate transition-opacity duration-200"
                  >{label}</span
               >
            {/if}
         </a>
      {/snippet}
   </Sidebar.Item>
{/snippet}

<div
   class="app-container flex flex-row w-full h-dvh bg-background text-foreground overflow-hidden"
>
   {#if showNav}
      <Sidebar.Root
         bind:expanded={() => expanded, setSidebarExpanded}
         resizable={!isMobilePortrait}
      >
         <Sidebar.Header
            class={cn(
               "border-b-0 px-3 py-3",
               expanded ? "justify-between" : "justify-center",
            )}
         >
            {#if expanded}
               <a
                  href={resolve("")}
                  class="type-secondary flex min-h-10 items-center gap-2 rounded-md px-1 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label="ProblemCloud home"
               >
                  <Icon
                     name="cloud"
                     class={offlineMode.isLocal ? "text-muted-foreground transition-colors" : "text-primary-foreground transition-colors"}
                     fontsize="24px"
                  />
                  <span class="font-semibold">ProblemCloud</span>
                  {#if offlineMode.isLocal}
                     <span class="rounded-full bg-surface-container-high px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        Offline
                     </span>
                  {/if}
               </a>
            {/if}
            <Sidebar.Trigger />
         </Sidebar.Header>

         <Sidebar.Group class="gap-1 px-2 py-3">
            {#if isMobilePortrait}
               {#each primaryTabs as tab (tab.href)}
                  {@const isActive = primaryIsActive(tab.href)}
                  {@render sidebarLink(tab.href, tab.icon, tab.label, isActive)}
               {/each}
               <Sidebar.Item
                  active={isMoreActive || isProfileActive}
                  activeClass=""
                  label="More"
               >
                  {#snippet child({ props })}
                     <DropdownMenu
                        options={mobileMoreOptions}
                        class="w-full h-full"
                        triggerClass="w-full h-full flex items-center justify-center"
                     >
                        <button
                           type="button"
                           {...props}
                           class={cn(
                              props.class,
                              isMoreActive || isProfileActive
                                 ? "bg-primary text-primary-foreground"
                                 : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
                              "justify-center px-0 w-10 h-10",
                           )}
                           aria-label="More"
                        >
                           <Icon
                              fill={isMoreActive || isProfileActive}
                              class="shrink-0 transition-colors" name="more_horiz" />
                        </button>
                     </DropdownMenu>
                  {/snippet}
               </Sidebar.Item>
            {:else}
               {#each primaryTabs as tab (tab.href)}
                  {@const isActive = primaryIsActive(tab.href)}
                  {@render sidebarLink(tab.href, tab.icon, tab.label, isActive)}
               {/each}
               <Sidebar.Item active={isMoreActive} activeClass="" label="More">
                  {#snippet child({ props })}
                     <DropdownMenu
                        options={secondaryOptions}
                        class="w-full"
                        triggerClass="w-full"
                     >
                        <button
                           type="button"
                           {...props}
                           class={cn(
                              props.class,
                              "type-secondary relative flex min-h-10 w-full items-center gap-3 rounded-md px-3 py-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              isMoreActive
                                 ? "bg-primary text-primary-foreground"
                                 : "text-muted-foreground hover:bg-surface-container hover:text-foreground",
                              expanded
                                 ? "justify-start"
                                 : "h-10 w-10 justify-center px-0",
                           )}
                           aria-label="More"
                        >
                           <Icon
                              name="more_horiz"
                              fill={isMoreActive}
                              class={cn(
                                 isMoreActive && "text-primary-foreground",
                              )}
                           />
                           {#if expanded}<span>More</span>{/if}
                        </button>
                     </DropdownMenu>
                  {/snippet}
               </Sidebar.Item>
            {/if}
         </Sidebar.Group>

         <Sidebar.Footer class="border-t border-border/50 p-2">
            {#if session}
               {#if !isMobilePortrait}
                  <DropdownMenu
                     options={profileOptions}
                     class="w-full"
                     triggerClass="w-full"
                  >
                     <button
                        type="button"
                        class={cn(
                           "flex min-h-11 w-full items-center gap-3 rounded-md p-2 text-left outline-none transition-colors hover:bg-surface-container focus-visible:ring-2 focus-visible:ring-ring",
                           expanded ? "justify-start" : "justify-center",
                           isProfileActive && "bg-surface-container-high",
                        )}
                        aria-label="Profile menu"
                     >
                        <span
                           class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground font-semibold"
                        >
                           {profile?.username?.charAt(0).toUpperCase() || "U"}
                        </span>
                        {#if expanded}
                           <span class="min-w-0 flex-1">
                              <span
                                 class="type-secondary block truncate font-medium text-foreground"
                              >
                                 {profile?.username || "Your profile"}
                              </span>
                              <span
                                 class="type-caption block truncate text-muted-foreground"
                              >Account and settings</span>
                           </span>
                           <Icon name="more_horiz" class="text-muted-foreground" />
                        {/if}
                     </button>
                  </DropdownMenu>
               {/if}
            {:else}
               <DropdownMenu
                  options={guestOptions}
                  class="w-full"
                  triggerClass="w-full"
               >
                  <button
                     type="button"
                     class={cn(
                        "flex min-h-11 w-full items-center gap-3 rounded-md p-2 text-left outline-none transition-colors hover:bg-surface-container focus-visible:ring-2 focus-visible:ring-ring",
                        expanded ? "justify-start" : "justify-center",
                        isGuestMenuActive && "bg-surface-container-high",
                     )}
                     aria-label="ProblemCloud menu"
                  >
                     <span
                        class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
                     >
                        <Icon name="cloud" fontsize="20px" />
                     </span>
                     {#if expanded}
                        <span class="min-w-0 flex-1">
                           <span class="type-secondary block truncate font-medium text-foreground">
                              ProblemCloud
                           </span>
                           <span class="type-caption block truncate text-muted-foreground">
                              Guest settings and help
                           </span>
                        </span>
                        <Icon name="more_horiz" class="text-muted-foreground" />
                     {/if}
                  </button>
               </DropdownMenu>
            {/if}
         </Sidebar.Footer>
      </Sidebar.Root>
   {/if}

   {#if session}
      <form
         bind:this={logoutForm}
         action="/auth/logout"
         method="POST"
         use:enhance
         class="hidden"
      ></form>
   {/if}

   <div class="flex flex-col flex-1 h-full overflow-hidden">
      {#if topbar.visible}
         <div
            class="relative z-40 flex h-14 md:h-[var(--density-topbar-h,3rem)] shrink-0 items-center justify-between gap-x-3 gap-y-2 border-b border-border/50 px-3 md:px-2 select-none"
         >
            <div
               class="absolute inset-0 bg-background backdrop-blur-(--backdrop-blur) -z-10"
            ></div>
            {#if topbar.leftSnippet}
               {@render topbar.leftSnippet()}
            {:else}
               <div class="flex items-center gap-2">
                  {#if topbar.backHref}
                     <a
                        href={resolve(topbar.backHref.replace(/^\//, "") as "")}
                        class="inline-flex items-center justify-center rounded-lg md:rounded-md size-10 md:h-8 md:w-auto md:px-1 text-sm md:text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                        aria-label={topbar.backLabel || "Back"}
                     >
                        <Icon name="arrow_back" fontsize={20} class="size-5" />
                     </a>
                  {/if}
                  {#if topbar.title}
                     <h1 class="text-base md:text-sm font-semibold">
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
                  <p class="mt-2 type-secondary text-muted-foreground">Guest practice is saved only in this browser. An account adds progress, goals, history, Coach, and sync across devices.</p>
                  <div class="mt-5 flex flex-wrap gap-2"><Button href="/auth/signup">Create account</Button><Button href="/practice" variant="outline">Continue practicing</Button></div>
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
         <CoachPanel />
      </UtilityPanelRegister>
      <!-- Mounted once, hidden while any utility view is open (§6.4). -->
      <CoachQuickAsk />
      <CoachLauncher />
   {/if}
   <UtilityPanel />

   <ToastContainer
      onDismiss={onToastClose}
      class={cn(
         utilityPanel.activeView && "utility-panel-toast-offset z-70",
         coachFabVisible && "coach-fab-toast-offset",
      )}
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
      accountOptions={navSheetAccountOptions}
   />
</div>

<style>
   @media (display-mode: standalone) {
      /* iOS standalone dynamic viewport sizing can omit the status inset.
         Use the full screen height; the shell reserves the top inset below. */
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

   @media (orientation: portrait) {
      @scope (.is-mobile) {
         .app-container {
            flex-direction: column-reverse !important;
            /* `viewport-fit=cover` deliberately extends a Home Screen app
               behind the translucent iOS status bar. Reserve that inset in
               the shell so the page header and content start below it. The
               bottom navigation already owns the matching bottom inset. */
            padding-top: var(--safe-area-top);
         }

         :global([data-slot="sidebar-root"]) {
            flex-direction: row !important;
            align-items: center !important;
            width: 100% !important;
            height: var(--mobile-nav-height) !important;
            border-right-width: 0px !important;
            border-top: 1px solid var(--color-border) !important;
            overflow-x: auto !important;
            scrollbar-width: none !important;
            padding: 0 8px calc(var(--safe-area-bottom) + var(--mobile-nav-bottom-space)) !important;
            background-color: var(--color-surface-container-low) !important;
         }

         :global([data-slot="sidebar-root"])::-webkit-scrollbar {
            display: none !important;
         }

         :global([data-slot="sidebar-root"] > button[title*="Resize"]),
         :global([data-slot="sidebar-root"] > button[aria-label*="Resize"]) {
            display: none !important;
         }

         :global([data-slot="sidebar-header"]) {
            display: none !important;
         }

         :global([data-slot="sidebar-group"]) {
            flex-direction: row !important;
            padding: 0 !important;
            margin: 0 !important;
            width: auto !important;
            flex-shrink: 0 !important;
         }

         :global([data-slot="sidebar-group-content"]) {
            flex-direction: row !important;
            align-items: center !important;
            gap: 4px !important;
            flex-shrink: 0 !important;
         }

         :global([data-slot="sidebar-footer"]) {
            flex-direction: row !important;
            margin-top: 0 !important;
            border-top-width: 0px !important;
            padding: 0 8px 0 0 !important;
            align-items: center !important;
            gap: 4px !important;
            flex-shrink: 0 !important;
            margin-left: auto !important;
         }

         :global([data-slot="sidebar-item"]) span {
            display: none !important;
         }

         :global([data-slot="sidebar-item"]) {
            width: 44px !important;
            height: 44px !important;
            padding: 0 !important;
            justify-content: center !important;
            align-items: center !important;
            flex-shrink: 0 !important;
         }

         :global([data-slot="sidebar-item"] a) {
            width: 40px !important;
            height: 40px !important;
            padding: 0 !important;
            justify-content: center !important;
            align-items: center !important;
            flex-shrink: 0 !important;
         }
      }
   }
</style>
