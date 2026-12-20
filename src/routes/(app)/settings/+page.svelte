<script lang="ts">
    import { afterNavigate } from "$app/navigation";
    import { enhance } from "$app/forms";
    import { resolve } from "$app/paths";
    import { onMount, tick } from "svelte";
    import { fromAction } from "svelte/attachments";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import * as Page from "#lib/components/page/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { StatusTag } from "#lib/components/status-tag/index.js";
    import { Switch } from "#lib/components/toggle/index.js";
    import { hostedPeriodLabel, type HostedAllowance } from "#lib/ai/hosted-allowance.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import {
        settings,
        readingSizeOptions,
        densityOptions,
        type InterfaceDensity,
    } from "#lib/state/settings.svelte.js";
    import { Theme } from "#lib/utils/Theme.svelte.js";
    import { cn } from "#lib/utils.js";
    import AIConnectionsSection from "./AIConnectionsSection.svelte";
    import FeedbackModal from "./FeedbackModal.svelte";
    import type { PageData } from "./$types";

    let { data }: { data: PageData } = $props();
    let { profile, session, user, supabase } = $derived(data);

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
        modal.show(
            FeedbackModal,
            { supabase, user },
            { title: "Send feedback", size: "md" },
        );
    }

    function scrollToHash(hash: string) {
        const id = decodeURIComponent(hash.replace(/^#/, ""));
        if (!id) return;
        const mapped = resolveSectionForHash(id);
        if (mapped) activeSection = mapped;
        document.getElementById(id)?.scrollIntoView({ block: "start" });
    }

    onMount(() => {
        const initial = decodeURIComponent(window.location.hash.replace(/^#/, ""));
        const mapped = resolveSectionForHash(initial);
        if (mapped) activeSection = mapped;

        if (typeof IntersectionObserver === "undefined") return;
        const ids: SectionId[] = ["appearance", "ai", "account", "feedback", "advanced"];
        const elements = ids
            .map((id) => document.getElementById(id))
            .filter((el): el is HTMLElement => el !== null);
        if (elements.length === 0) return;

        const observer = new IntersectionObserver(
            (entries) => {
                const visible = entries
                    .filter((e) => e.isIntersecting)
                    .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
                const top = visible[0]?.target.id as SectionId | undefined;
                if (top) activeSection = top;
            },
            { rootMargin: "-10% 0px -70% 0px", threshold: 0 },
        );

        for (const el of elements) observer.observe(el);
        return () => observer.disconnect();
    });

    afterNavigate(async (navigation) => {
        if (navigation.shallow && navigation.type === "goto") return;

        const hash = navigation.to?.url.hash;
        if (!hash) return;
        await tick();
        scrollToHash(hash);
    });
</script>

<svelte:window
    onhashchange={() => scrollToHash(window.location.hash)}
></svelte:window>

<svelte:head>
    <title>Settings · ProblemCloud</title>
</svelte:head>

<Page.Root width="narrow" class="gap-8">
    <div class="flex flex-col gap-5">
        <Page.Header title="Settings" />
        <nav
            aria-label="Settings sections"
            class="flex min-w-0 gap-3 overflow-x-auto overflow-y-hidden border-b border-border sm:gap-6"
        >
            {#each sectionItems as item (item.id)}
                {const isActive = $derived(activeSection === item.id)}
                <a
                    href="#{item.id}"
                    aria-current={isActive ? "true" : undefined}
                    onclick={() => (activeSection = item.id)}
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
    </div>

    <Page.Section id="appearance" title="Appearance">
        <div
            class="rounded-xl border border-border bg-surface-container-lowest shadow-xs divide-y divide-border/60"
        >
            <div
                class="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
            >
                <div class="min-w-0">
                    <label for="theme-select" class="type-body font-medium text-foreground">
                        Theme
                    </label>
                    <p
                        id="theme-select-description"
                        class="mt-0.5 type-secondary text-muted-foreground"
                    >
                        Asymptote diagrams adjust automatically.
                    </p>
                </div>
                <div class="w-full shrink-0 sm:w-60">
                    <Select
                        id="theme-select"
                        aria-describedby="theme-select-description"
                        value={Theme.theme}
                        options={Theme.themeOptions}
                        onchange={(value) => Theme.setUserTheme(value)}
                    />
                </div>
            </div>

            <div class="px-5 py-4">
                <div
                    class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                >
                    <div class="min-w-0">
                        <label
                            for="reading-text-size"
                            class="type-body font-medium text-foreground"
                        >
                            Reading text size
                        </label>
                        <p
                            id="reading-text-size-description"
                            class="mt-0.5 type-secondary text-muted-foreground"
                        >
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
                <div
                    class="mt-3.5 rounded-lg border border-border/70 bg-surface-container-low px-4 py-3"
                >
                    <p class="mb-1.5 type-caption text-muted-foreground">Preview</p>
                    <MathStatement
                        text="Find the positive value of $x$ such that $x^2 + 3x = 10$."
                        class="type-problem text-foreground"
                    />
                </div>
            </div>

            <div
                class="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
            >
                <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2">
                        <label
                            for="interface-density"
                            class="type-body font-medium text-foreground"
                        >
                            Interface density
                        </label>
                        <StatusTag
                            status="new"
                            icon={false}
                            size="sm"
                            tone="neutral"
                            label="Experimental"
                        />
                    </div>
                    <p
                        id="interface-density-description"
                        class="mt-0.5 type-secondary text-muted-foreground"
                    >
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

    <Page.Section id="account" title="Account">
        <div
            class="rounded-xl border border-border bg-surface-container-lowest shadow-xs divide-y divide-border/60"
        >
            {#if session && profile}
                <div class="flex items-center gap-3.5 px-5 py-4">
                    <span
                        class="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-soft text-base font-semibold text-primary-soft-foreground"
                        aria-hidden="true"
                    >
                        {profile.username?.charAt(0).toUpperCase() ||
                            session.user?.email?.charAt(0).toUpperCase() ||
                            "U"}
                    </span>
                    <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-center gap-2">
                            <p class="truncate type-body font-semibold text-foreground">
                                {profile.username || "Username not set"}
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
                </div>

                {#if profile.status}
                    <div
                        class="flex items-center justify-between gap-6 px-5 py-3.5"
                    >
                        <p class="type-secondary text-muted-foreground">Status</p>
                        <p class="type-body text-foreground">{profile.status}</p>
                    </div>
                {/if}

                {#if hostedAllowance}
                    <div
                        class="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                    >
                        <div class="min-w-0">
                            <p class="type-body font-medium text-foreground">Free Coach usage</p>
                            <p class="mt-0.5 type-secondary tabular-nums text-muted-foreground">
                                <span
                                    class={hostedAllowance.remainingPct === 0
                                        ? "font-medium text-destructive"
                                        : ""}
                                >
                                    {hostedAllowance.remainingPct}% remaining
                                </span>
                                {hostedPeriodLabel(hostedAllowance.period)}
                            </p>
                        </div>
                        <Button
                            href={resolve("usage")}
                            variant="outline"
                            size="sm"
                            class="w-fit shrink-0"
                        >
                            <Icon name="data_usage" fontsize="18px" />
                            View usage
                        </Button>
                    </div>
                {/if}

                <div
                    class="flex items-center justify-between gap-6 px-5 py-4"
                >
                    <p class="type-body font-medium text-foreground">Session</p>
                    <form action="/auth/logout" method="POST" {@attach fromAction(enhance)} class="shrink-0">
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
                <div
                    class="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                >
                    <p class="type-body font-medium text-foreground">You are not logged in</p>
                    <Button href={resolve("auth/login")} variant="primary" class="w-fit shrink-0">
                        Log in
                    </Button>
                </div>
            {/if}
        </div>
    </Page.Section>

    {#if session && user}
        <Page.Section id="feedback" title="Feedback">
            <div
                class="flex flex-col gap-4 rounded-xl border border-border bg-surface-container-lowest px-5 py-4 shadow-xs sm:flex-row sm:items-center sm:justify-between sm:gap-6"
            >
                <div class="min-w-0">
                    <p class="type-body font-medium text-foreground">Send feedback</p>
                    <p class="mt-0.5 type-secondary text-muted-foreground">
                        Bug reports and feature ideas.
                    </p>
                </div>
                <Button onclick={openFeedback} variant="outline" size="sm" class="w-fit shrink-0">
                    <Icon name="send" fontsize="16px" />
                    Send feedback
                </Button>
            </div>
        </Page.Section>
    {/if}

    <Page.Section id="advanced" title="Advanced">
        <div
            class="rounded-xl border border-border bg-surface-container-lowest shadow-xs divide-y divide-border/60"
        >
            <div
                id="experimental"
                class="flex scroll-mt-6 items-center justify-between gap-6 px-5 py-4"
            >
                <div class="min-w-0">
                    <label
                        for="beta-features-switch"
                        class="type-body font-medium text-foreground"
                    >
                        Show beta tools
                    </label>
                    <p class="mt-0.5 type-secondary text-muted-foreground">
                        Reveal unfinished testing areas.
                    </p>
                </div>
                <Switch
                    bind:checked={settings.showBetaFeatures}
                    id="beta-features-switch"
                    class="shrink-0"
                />
            </div>

            <div
                id="developer"
                class="flex scroll-mt-6 items-center justify-between gap-6 px-5 py-4"
            >
                <div class="min-w-0">
                    <label
                        for="debug-mode-switch"
                        class="type-body font-medium text-foreground"
                    >
                        Debug mode
                    </label>
                    <p class="mt-0.5 type-secondary text-muted-foreground">
                        Show debug toggles in Practice and Coach.
                    </p>
                </div>
                <Switch
                    bind:checked={settings.debugMode}
                    id="debug-mode-switch"
                    class="shrink-0"
                />
            </div>
        </div>
    </Page.Section>
</Page.Root>
