<script lang="ts">
    import { afterNavigate } from "$app/navigation";
    import { tick } from "svelte";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import * as Page from "#lib/components/page/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { Switch } from "#lib/components/toggle/index.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import { settings, readingSizeOptions, densityOptions, type InterfaceDensity } from "#lib/state/settings.svelte.js";
    import { Theme } from "#lib/utils/Theme.svelte.js";
    import AIConnectionsSection from "./AIConnectionsSection.svelte";
    import FeedbackModal from "./FeedbackModal.svelte";
    import type { PageData } from "./$types";

    let { data }: { data: PageData } = $props();
    let { profile, session, user, supabase } = $derived(data);

    const sectionLinkClass =
        "type-secondary text-muted-foreground transition-colors hover:text-foreground hover:underline";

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
        document.getElementById(id)?.scrollIntoView({ block: "start" });
    }

    afterNavigate(async (navigation) => {
        if (navigation.shallow && navigation.type === 'goto') return;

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

<Page.Root width="narrow" class="gap-10">
    <div class="flex flex-col gap-4">
        <Page.Header
            title="Settings"
        />
        <nav aria-label="Settings sections" class="flex flex-wrap gap-x-4 gap-y-1">
            <a href="#appearance" class={sectionLinkClass}>Appearance</a>
            <a href="#experimental" class={sectionLinkClass}>Experimental</a>
            <a href="#developer" class={sectionLinkClass}>Developer</a>
            <a href="#account" class={sectionLinkClass}>Account</a>
            <a href="#ai" class={sectionLinkClass}>AI</a>
            {#if session && user}
                <a href="#feedback" class={sectionLinkClass}>Feedback</a>
            {/if}
        </nav>
    </div>

    <Page.Section
        id="appearance"
        title="Appearance"
        description="Asymptote diagrams adjust their contrast automatically."
    >
        <div class="border-y border-border/60">
            <div
                class="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-8"
            >
                <div class="min-w-0">
                    <p class="type-body font-medium text-foreground">Theme</p>
                    <p class="mt-0.5 type-secondary text-muted-foreground">
                        Select a light or dark appearance.
                    </p>
                </div>
                <div class="w-full shrink-0 sm:w-56">
                    <Select
                        value={Theme.theme}
                        options={Theme.themeOptions}
                        onchange={(value) => Theme.setUserTheme(value)}
                    />
                </div>
            </div>
            <div class="border-t border-border/60 py-4">
                <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
                    <div class="min-w-0">
                        <label for="reading-text-size" class="type-body font-medium text-foreground">
                            Reading text size
                        </label>
                        <p id="reading-text-size-description" class="mt-0.5 type-secondary text-muted-foreground">
                            Resize problem statements, answer choices, solutions, and Coach text on this device.
                        </p>
                    </div>
                    <div class="w-full shrink-0 sm:w-56">
                        <Select
                            id="reading-text-size"
                            aria-describedby="reading-text-size-description"
                            value={String(settings.readingTextScale)}
                            options={readingSizeOptions}
                            onchange={(value) => settings.readingTextScale = Number(value)}
                        />
                    </div>
                </div>
                <div class="mt-4 rounded-lg border border-border/60 bg-surface-container-low p-4">
                    <p class="mb-2 type-caption text-muted-foreground">Preview</p>
                    <MathStatement
                        text="Find the positive value of $x$ such that $x^2 + 3x = 10$."
                        class="type-problem text-foreground"
                    />
                </div>
            </div>
            <div class="flex flex-col gap-3 border-t border-border/60 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
                <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2">
                        <label for="interface-density" class="type-body font-medium text-foreground">
                            Interface density
                        </label>
                        <span class="rounded-full bg-surface-container px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                            Experimental
                        </span>
                    </div>
                    <p id="interface-density-description" class="mt-0.5 type-secondary text-muted-foreground">
                        Switch desktop controls, menus, and chat between Compact and a roomier Comfortable scale on this device.
                    </p>
                </div>
                <div class="w-full shrink-0 sm:w-56">
                    <Select
                        id="interface-density"
                        aria-describedby="interface-density-description"
                        value={settings.density}
                        options={densityOptions}
                        onchange={(value) => settings.density = value as InterfaceDensity}
                    />
                </div>
            </div>
        </div>
    </Page.Section>

    <Page.Section
        id="experimental"
        title="Experimental features"
        description="Control access to unfinished tools on this device."
    >
        <div class="border-y border-border/60">
            <div class="flex items-center justify-between gap-6 py-4">
                <div class="min-w-0">
                    <label
                        for="beta-features-switch"
                        class="type-body font-medium text-foreground"
                    >
                        Show beta tools
                    </label>
                    <p class="mt-0.5 type-secondary text-muted-foreground">
                        Reveal developer and feature-testing areas that may change without notice.
                    </p>
                </div>
                <Switch
                    bind:checked={settings.showBetaFeatures}
                    id="beta-features-switch"
                    class="shrink-0"
                />
            </div>
        </div>
    </Page.Section>

    <Page.Section
        id="developer"
        title="Developer"
    >
        <div class="border-y border-border/60">
            <div class="flex items-center justify-between gap-6 py-4">
                <div class="min-w-0">
                    <label for="debug-mode-switch" class="type-body font-medium text-foreground">
                        Debug mode
                    </label>
                    <p class="mt-0.5 type-secondary text-muted-foreground">
                        Offer debug controls where they exist — the trainer's problem and rating
                        panel, and a switch in the Coach that reveals its system message immediately
                        and the finalized message list after each send. Each one still has its own toggle.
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

    <Page.Section
        id="account"
        title="Account"
    >
        {#if session && profile}
            <dl class="border-y border-border/60 divide-y divide-border/60">
                <div class="grid gap-1 py-4 sm:grid-cols-[11rem_1fr] sm:gap-6">
                    <dt class="type-secondary text-muted-foreground">Username</dt>
                    <dd class="type-body text-foreground sm:text-right">
                        {profile.username || "Not set"}
                    </dd>
                </div>
                <div class="grid gap-1 py-4 sm:grid-cols-[11rem_1fr] sm:gap-6">
                    <dt class="type-secondary text-muted-foreground">Email address</dt>
                    <dd class="type-body break-words text-foreground sm:text-right">
                        {session.user?.email || "Not set"}
                    </dd>
                </div>
                <div class="grid gap-1 py-4 sm:grid-cols-[11rem_1fr] sm:gap-6">
                    <dt class="type-secondary text-muted-foreground">Account role</dt>
                    <dd class="type-body text-foreground sm:text-right">
                        {profile.admin_rank > 0
                            ? `Admin (level ${profile.admin_rank})`
                            : "Standard user"}
                    </dd>
                </div>
                <div class="grid gap-1 py-4 sm:grid-cols-[11rem_1fr] sm:gap-6">
                    <dt class="type-secondary text-muted-foreground">Status</dt>
                    <dd class="type-body text-foreground sm:text-right">
                        {profile.status || "None"}
                    </dd>
                </div>
            </dl>
        {:else}
            <div
                class="flex flex-col gap-4 border-y border-border/60 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-8"
            >
                <div>
                    <p class="type-body font-medium text-foreground">You are not logged in</p>
                    <p class="mt-0.5 type-secondary text-muted-foreground">
                        Log in to view your account details and connected services.
                    </p>
                </div>
                <Button href="/auth/login" variant="primary" class="shrink-0">Log in</Button>
            </div>
        {/if}
    </Page.Section>

    <AIConnectionsSection />

    {#if session && user}
        <Page.Section
            id="feedback"
            title="Feedback"
        >
            <div
                class="flex flex-col gap-4 border-y border-border/60 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-8"
            >
                <div>
                    <p class="type-body font-medium text-foreground">Send feedback</p>
                    <p class="mt-0.5 type-secondary text-muted-foreground">
                        Your message goes directly to the ProblemCloud team for review.
                    </p>
                </div>
                <Button onclick={openFeedback} variant="outline" class="shrink-0">
                    <Icon name="send" fontsize="1.1rem" />
                    Send feedback
                </Button>
            </div>
        </Page.Section>
    {/if}
</Page.Root>
