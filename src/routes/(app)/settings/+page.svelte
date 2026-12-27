<script lang="ts">
    import { afterNavigate, invalidate } from "$app/navigation";
    import { enhance } from "$app/forms";
    import { resolve } from "$app/paths";
    import { onMount, tick } from "svelte";
    import { fromAction } from "svelte/attachments";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import * as Page from "#lib/components/page/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { StatusTag } from "#lib/components/status-tag/index.js";
    import { Switch } from "#lib/components/toggle/index.js";
    import { getAppScrollViewport } from "#lib/components/virtual-list/index.js";
    import { hostedPeriodLabel, type HostedAllowance } from "#lib/ai/hosted-allowance.js";
    import { validateUsername } from "#lib/auth.js";
    import { clearHomeSnapshot } from "#lib/home-snapshot.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import { settings, readingSizeOptions, densityOptions, type InterfaceDensity } from "#lib/state/settings.svelte.js";
    import { Theme } from "#lib/utils/Theme.svelte.js";
    import { cn } from "#lib/utils.js";
    import AIConnectionsSection from "./AIConnectionsSection.svelte";
    import FeedbackModal from "./FeedbackModal.svelte";
    import type { PageData } from "./$types";

    let { data }: { data: PageData } = $props();
    let { profile, session, user, supabase } = $derived(data);

    let scrollViewport: ReturnType<typeof getAppScrollViewport> | null = null;
    try {
        scrollViewport = getAppScrollViewport();
    } catch {
        scrollViewport = null;
    }

    let displayUsername = $state<string | null>(null);
    $effect(() => {
        displayUsername = profile?.username ?? null;
    });
    let editingUsername = $state(false);
    let usernameDraft = $state("");
    let usernameError = $state<string | null>(null);
    let savingUsername = $state(false);

    function startEditUsername() {
        usernameDraft = displayUsername ?? "";
        usernameError = null;
        editingUsername = true;
    }

    function cancelEditUsername() {
        editingUsername = false;
        usernameError = null;
    }

    async function saveUsername(event?: SubmitEvent) {
        event?.preventDefault();
        if (!user || savingUsername) return;
        const trimmed = usernameDraft.trim();
        const invalid = validateUsername(trimmed);
        if (invalid) {
            usernameError = invalid;
            return;
        }
        if (trimmed === (displayUsername ?? "")) {
            editingUsername = false;
            usernameError = null;
            return;
        }
        savingUsername = true;
        usernameError = null;
        try {
            const { error } = await supabase.from("profiles").update({ username: trimmed }).eq("id", user.id);
            if (error) {
                const msg =
                    error.code === "23505"
                        ? "That username is already taken."
                        : error.message || "Could not update username.";
                usernameError = msg;
                toasts.error(msg);
                return;
            }
            displayUsername = trimmed;
            editingUsername = false;
            toasts.success("Username updated.");
            await invalidate("supabase:auth");
        } catch {
            const msg = "Could not update username. Please try again.";
            usernameError = msg;
            toasts.error(msg);
        } finally {
            savingUsername = false;
        }
    }

    let hostedAllowance = $state<HostedAllowance | null>(null);
    $effect(() => {
        const pending = data.hostedAllowance;
        if (!pending) {
            hostedAllowance = null;
            return;
        }
        let current = true;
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

    type SectionId = "appearance" | "ai" | "account" | "feedback" | "advanced";

    const sectionItems = $derived.by<{ id: SectionId; label: string }[]>(() => {
        const items: { id: SectionId; label: string }[] = [
            { id: "appearance", label: "Appearance" },
            { id: "ai", label: "AI" },
            { id: "account", label: "Account" },
        ];
        if (session && user) {
            items.push({ id: "feedback", label: "Feedback" });
        }
        items.push({ id: "advanced", label: "Advanced" });
        return items;
    });

    let activeSection = $state<SectionId>("appearance");
    let lockedSection: SectionId | null = null;
    let lockTimer: ReturnType<typeof setTimeout> | null = null;

    const tabClass =
        "inline-flex min-h-10 md:min-h-0 shrink-0 items-center justify-center border-b-2 -mb-px px-1.5 md:px-1 py-2.5 md:py-2 text-[15px] md:text-sm font-medium transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50";

    function resolveSectionForHash(id: string): SectionId | null {
        if (id === "experimental" || id === "developer" || id === "advanced") return "advanced";
        if (id === "appearance" || id === "ai" || id === "account" || id === "feedback") {
            return id;
        }
        return null;
    }

    function openFeedback() {
        if (!user) return;
        modal.show(FeedbackModal, { supabase, user }, { title: "Send feedback", size: "md" });
    }

    function lockActiveSection(id: SectionId) {
        activeSection = id;
        lockedSection = id;
        if (lockTimer) clearTimeout(lockTimer);
        lockTimer = setTimeout(() => {
            lockedSection = null;
            lockTimer = null;
        }, 700);
    }

    function scrollToHash(hash: string) {
        const id = decodeURIComponent(hash.replace(/^#/, ""));
        if (!id) return;
        const mapped = resolveSectionForHash(id);
        if (mapped) lockActiveSection(mapped);
        document.getElementById(id)?.scrollIntoView({ block: "start" });
    }

    onMount(() => {
        const initial = decodeURIComponent(window.location.hash.replace(/^#/, ""));
        const mapped = resolveSectionForHash(initial);
        if (mapped) lockActiveSection(mapped);

        const scrollEl = scrollViewport?.getElement() ?? null;
        const ids: SectionId[] = ["appearance", "ai", "account", "feedback", "advanced"];
        const getElements = () =>
            ids.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null);
        const elements = getElements();
        if (elements.length === 0) return;

        const visibleSet = new Set<SectionId>();

        const syncFromScroll = () => {
            if (lockedSection) return;
            const currentEls = getElements();
            if (currentEls.length === 0) return;

            const containerRectTop = scrollEl ? scrollEl.getBoundingClientRect().top : 0;
            const atBottom = scrollEl
                ? scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 24
                : window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 24;

            if (atBottom) {
                activeSection = currentEls[currentEls.length - 1].id as SectionId;
                return;
            }

            // Pick the last section whose top has passed the sticky nav offset.
            const offset = containerRectTop + 88;
            let chosen: SectionId = currentEls[0].id as SectionId;
            for (const el of currentEls) {
                if (el.getBoundingClientRect().top <= offset) {
                    chosen = el.id as SectionId;
                }
            }

            if (visibleSet.size > 0 && !visibleSet.has(chosen)) {
                const firstVisible = currentEls.find((el) => visibleSet.has(el.id as SectionId));
                if (firstVisible) {
                    activeSection = firstVisible.id as SectionId;
                    return;
                }
            }
            activeSection = chosen;
        };

        const releaseLockOnManualScroll = () => {
            if (!lockedSection) return;
            lockedSection = null;
            if (lockTimer) {
                clearTimeout(lockTimer);
                lockTimer = null;
            }
        };

        const observer =
            typeof IntersectionObserver !== "undefined"
                ? new IntersectionObserver(
                      (entries) => {
                          for (const entry of entries) {
                              const id = entry.target.id as SectionId;
                              if (entry.isIntersecting) visibleSet.add(id);
                              else visibleSet.delete(id);
                          }
                          syncFromScroll();
                      },
                      { root: scrollEl, rootMargin: "-64px 0px -45% 0px", threshold: 0 },
                  )
                : null;

        if (observer) {
            for (const el of elements) observer.observe(el);
        }

        const scrollTarget: HTMLElement | Window = scrollEl ?? window;
        scrollTarget.addEventListener("scroll", syncFromScroll, { passive: true });
        scrollTarget.addEventListener("wheel", releaseLockOnManualScroll, { passive: true });
        scrollTarget.addEventListener("touchmove", releaseLockOnManualScroll, { passive: true });

        return () => {
            if (lockTimer) clearTimeout(lockTimer);
            observer?.disconnect();
            scrollTarget.removeEventListener("scroll", syncFromScroll);
            scrollTarget.removeEventListener("wheel", releaseLockOnManualScroll);
            scrollTarget.removeEventListener("touchmove", releaseLockOnManualScroll);
        };
    });

    afterNavigate(async (navigation) => {
        if (navigation.shallow && navigation.type === "goto") return;

        const hash = navigation.to?.url.hash;
        if (!hash) return;
        await tick();
        scrollToHash(hash);
    });
</script>

<svelte:window onhashchange={() => scrollToHash(window.location.hash)} />

<svelte:head>
    <title>Settings · ProblemCloud</title>
</svelte:head>

<Page.Root width="narrow" class="gap-8">
    <Page.Header title="Settings" />
    <nav
        aria-label="Settings sections"
        class="sticky top-0 z-10 -mx-4 -mt-3 flex min-w-0 gap-3 overflow-x-auto overflow-y-hidden border-b border-border bg-background/95 px-4 backdrop-blur-sm sm:-mx-6 sm:gap-6 sm:px-6 lg:-mx-8 lg:px-8"
    >
        {#each sectionItems as item (item.id)}
            {const isActive = $derived(activeSection === item.id)}
            <a
                href="#{item.id}"
                aria-current={isActive ? "true" : undefined}
                onclick={() => lockActiveSection(item.id)}
                class={cn(
                    tabClass,
                    isActive
                        ? "border-primary font-semibold text-primary-soft-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                )}
            >
                {item.label}
            </a>
        {/each}
    </nav>

    <Page.Section id="appearance" title="Appearance" class="scroll-mt-16">
        <div class="rounded-xl border border-border bg-surface-container-lowest shadow-xs divide-y divide-border/60">
            <div class="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                <div class="min-w-0">
                    <label for="theme-select" class="type-body font-medium text-foreground"> Theme </label>
                    <p id="theme-select-description" class="mt-0.5 type-secondary text-muted-foreground">
                        Math diagrams adjust automatically.
                    </p>
                </div>
                <div class="w-full shrink-0 sm:w-64">
                    <Select
                        id="theme-select"
                        aria-describedby="theme-select-description"
                        value={Theme.theme}
                        options={Theme.themeOptions}
                        searchable
                        searchPlaceholder="Search themes..."
                        onchange={(value) => Theme.setUserTheme(value)}
                    >
                        {#snippet optionItem(option, { selected })}
                            {const preset = $derived(Theme.themes.get(option.value))}
                            <span class={["min-w-0 truncate", { "font-medium": selected }]}>{option.label}</span>
                            <span class="flex shrink-0 items-center gap-2">
                                <span aria-hidden="true" class="text-xs text-muted-foreground">
                                    {option.value === "light" ? "default" : preset?.isDark ? "dark" : "light"}
                                </span>
                                {#if selected}
                                    <Icon class="h-4 w-4 shrink-0 text-muted-foreground" name="check" />
                                {/if}
                            </span>
                        {/snippet}
                    </Select>
                </div>
            </div>

            <div class="px-5 py-4">
                <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                    <div class="min-w-0">
                        <label for="reading-text-size" class="type-body font-medium text-foreground">
                            Reading text size
                        </label>
                        <p id="reading-text-size-description" class="mt-0.5 type-secondary text-muted-foreground">
                            Problem statements, solutions, and Coach.
                        </p>
                    </div>
                    <div class="w-full shrink-0 sm:w-60">
                        <Select
                            id="reading-text-size"
                            aria-describedby="reading-text-size-description"
                            value={String(settings.readingTextScale)}
                            options={readingSizeOptions}
                            onchange={(value) => (settings.readingTextScale = Number(value))}
                        />
                    </div>
                </div>
                <div class="mt-3.5 rounded-lg border border-border/70 bg-surface-container-low px-4 py-3">
                    <p class="mb-1.5 type-caption text-muted-foreground">Preview</p>
                    <MathStatement
                        text="Find the positive value of $x$ such that $x^2 + 3x = 10$."
                        class="type-problem text-foreground"
                    />
                </div>
            </div>

            <div class="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2">
                        <label for="interface-density" class="type-body font-medium text-foreground">
                            Desktop layout density
                        </label>
                        {#if settings.density !== "compact"}
                            <StatusTag status="new" icon={false} size="sm" tone="neutral" label="Experimental" />
                        {/if}
                    </div>
                    <p id="interface-density-description" class="mt-0.5 type-secondary text-muted-foreground">
                        Controls, menus, and chat on desktop.
                    </p>
                </div>
                <div class="w-full shrink-0 sm:w-60">
                    <Select
                        id="interface-density"
                        aria-describedby="interface-density-description"
                        value={settings.density}
                        options={densityOptions}
                        onchange={(value) => (settings.density = value as InterfaceDensity)}
                    />
                </div>
            </div>
        </div>
    </Page.Section>

    <AIConnectionsSection />

    <Page.Section id="account" title="Account" class="scroll-mt-16">
        <div class="rounded-xl border border-border bg-surface-container-lowest shadow-xs divide-y divide-border/60">
            {#if session && profile}
                <div class="flex flex-col gap-3 px-5 py-4">
                    <div class="flex items-center gap-3.5">
                        <span
                            class="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-soft text-base font-semibold text-primary-soft-foreground"
                            aria-hidden="true"
                        >
                            {displayUsername?.charAt(0).toUpperCase() ||
                                session.user?.email?.charAt(0).toUpperCase() ||
                                "U"}
                        </span>
                        <div class="min-w-0 flex-1">
                            <div class="flex flex-wrap items-center gap-2">
                                <p class="truncate type-body font-semibold text-foreground">
                                    {displayUsername || "Username not set"}
                                </p>
                                {#if profile.admin_rank > 0}
                                    <StatusTag
                                        status="active"
                                        icon={false}
                                        size="sm"
                                        tone="primary"
                                        label={`Admin · L${profile.admin_rank}`}
                                    />
                                {/if}
                            </div>
                            <p class="truncate type-secondary text-muted-foreground">
                                {session.user?.email || "Email not set"}
                            </p>
                        </div>
                        {#if !editingUsername}
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onclick={startEditUsername}
                                class="shrink-0"
                            >
                                <Icon name="edit" fontsize="16px" />
                                Edit username
                            </Button>
                        {/if}
                    </div>

                    {#if editingUsername}
                        <form onsubmit={saveUsername} class="flex flex-col gap-2 pt-1">
                            <label for="account-username-input" class="type-caption text-muted-foreground">
                                Username (at least 3 characters)
                            </label>
                            <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
                                <Input
                                    id="account-username-input"
                                    bind:value={usernameDraft}
                                    maxlength={40}
                                    disabled={savingUsername}
                                    aria-invalid={Boolean(usernameError)}
                                    oninput={() => (usernameError = null)}
                                    onkeydown={(e) => {
                                        if (e.key === "Escape") cancelEditUsername();
                                    }}
                                    placeholder="Choose a username"
                                    class="sm:flex-1"
                                />
                                <div class="flex shrink-0 items-center gap-2">
                                    <Button type="submit" size="sm" disabled={savingUsername}>
                                        {savingUsername ? "Saving…" : "Save"}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        onclick={cancelEditUsername}
                                        disabled={savingUsername}
                                    >
                                        Cancel
                                    </Button>
                                </div>
                            </div>
                            {#if usernameError}
                                <p role="alert" class="type-caption text-destructive">{usernameError}</p>
                            {/if}
                        </form>
                    {/if}
                </div>

                {#if profile.status}
                    <div class="flex items-center justify-between gap-6 px-5 py-3.5">
                        <p class="type-secondary text-muted-foreground">Status</p>
                        <p class="type-body text-foreground">{profile.status}</p>
                    </div>
                {/if}

                {#if hostedAllowance}
                    <div class="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                        <div class="min-w-0">
                            <p class="type-body font-medium text-foreground">Free Coach usage</p>
                            <p class="mt-0.5 type-secondary tabular-nums text-muted-foreground">
                                <span class={hostedAllowance.remainingPct === 0 ? "font-medium text-destructive" : ""}>
                                    {hostedAllowance.remainingPct}% remaining
                                </span>
                                {hostedPeriodLabel(hostedAllowance.period)}
                            </p>
                        </div>
                        <Button href={resolve("usage")} variant="outline" size="sm" class="w-fit shrink-0">
                            <Icon name="data_usage" fontsize="18px" />
                            View usage
                        </Button>
                    </div>
                {/if}

                <div class="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                    <div class="min-w-0">
                        <p class="type-body font-medium text-foreground">Downloaded content</p>
                        <p class="mt-0.5 type-secondary text-muted-foreground">
                            Manage problem packs saved on this device for offline practice.
                        </p>
                    </div>
                    <Button href={resolve("offline")} variant="outline" size="sm" class="w-fit shrink-0">
                        <Icon name="download" fontsize="18px" />
                        Manage downloads
                    </Button>
                </div>

                <div class="flex items-center justify-between gap-6 px-5 py-4">
                    <p class="type-body font-medium text-foreground">Session</p>
                    <form
                        action="/auth/logout"
                        method="POST"
                        onsubmit={() => clearHomeSnapshot()}
                        {@attach fromAction(enhance)}
                        class="shrink-0"
                    >
                        <Button
                            type="submit"
                            variant="ghost"
                            size="sm"
                            class="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        >
                            <Icon name="logout" fontsize="18px" />
                            Log out
                        </Button>
                    </form>
                </div>
            {:else}
                <div class="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                    <p class="type-body font-medium text-foreground">You are not logged in</p>
                    <Button href={resolve("auth/login")} variant="primary" class="w-fit shrink-0">Log in</Button>
                </div>
            {/if}
        </div>
    </Page.Section>

    {#if session && user}
        <Page.Section id="feedback" title="Feedback" class="scroll-mt-16">
            <div
                class="flex flex-col gap-4 rounded-xl border border-border bg-surface-container-lowest px-5 py-4 shadow-xs sm:flex-row sm:items-center sm:justify-between sm:gap-6"
            >
                <div class="min-w-0">
                    <p class="type-body font-medium text-foreground">Send feedback</p>
                    <p class="mt-0.5 type-secondary text-muted-foreground">Bug reports and feature ideas.</p>
                </div>
                <Button onclick={openFeedback} variant="outline" size="sm" class="w-fit shrink-0">
                    <Icon name="send" fontsize="16px" />
                    Send feedback
                </Button>
            </div>
        </Page.Section>
    {/if}

    <Page.Section id="advanced" title="Advanced" class="scroll-mt-16">
        <div class="rounded-xl border border-border bg-surface-container-lowest shadow-xs divide-y divide-border/60">
            <div id="experimental" class="flex scroll-mt-16 items-center justify-between gap-6 px-5 py-4">
                <div class="min-w-0">
                    <label for="beta-features-switch" class="type-body font-medium text-foreground">
                        Show beta tools
                    </label>
                    <p class="mt-0.5 type-secondary text-muted-foreground">Reveal unfinished testing areas.</p>
                </div>
                <Switch bind:checked={settings.showBetaFeatures} id="beta-features-switch" class="shrink-0" />
            </div>

            <div id="developer" class="flex scroll-mt-16 items-center justify-between gap-6 px-5 py-4">
                <div class="min-w-0">
                    <label for="debug-mode-switch" class="type-body font-medium text-foreground"> Debug mode </label>
                    <p class="mt-0.5 type-secondary text-muted-foreground">Show debug toggles in Practice and Coach.</p>
                </div>
                <Switch bind:checked={settings.debugMode} id="debug-mode-switch" class="shrink-0" />
            </div>
        </div>
    </Page.Section>
</Page.Root>
