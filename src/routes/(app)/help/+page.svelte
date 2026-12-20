<script lang="ts">
    import { afterNavigate, goto } from "$app/navigation";
    import { onMount, tick } from "svelte";
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Modal } from "#lib/components/modal/index.js";
    import * as Page from "#lib/components/page/index.js";
    import { fetchAllSeries } from "#lib/library.js";
    import {
        buildFocusPracticeHandoff,
        completeTourStep,
        completeWelcome,
        emptyOnboarding,
        fetchOnboarding,
        hasProductHistory,
        saveOnboarding,
        skipWelcome,
        startTour,
        tourWritesWelcomeState,
        type OnboardingState,
        type TourFocusId,
    } from "#lib/onboarding/index.js";
    import { writePracticeHandoff } from "#lib/practice/handoff.js";
    import { fetchProblemStateSummary } from "#lib/progress.js";
    import type { PageData } from "./$types";
    import TourView from "../TourView.svelte";

    let { data }: { data: PageData } = $props();
    let { supabase, user } = $derived(data);
    let aiCoachEnabled = $derived(Boolean(data.aiCoachEnabled));

    let onboarding = $state<OnboardingState>(emptyOnboarding());
    let replayOpen = $state(false);
    let hasHistory = $state(false);
    let startingTourPractice = $state(false);

    const areas = [
        {
            id: "practice",
            href: "practice",
            icon: "sprint",
            title: "Practice",
            description: "Jump straight into problems. Drafts and skipped work save to Unfinished.",
        },
        {
            id: "tests",
            href: "tests",
            icon: "timer",
            title: "Tests",
            description: "Timed mock exams and custom problem sets.",
        },
        {
            id: "library",
            href: "library",
            icon: "book_5",
            title: "Library",
            description: "Search by ID, browse contests, or check series coverage.",
        },
        {
            id: "progress",
            href: "progress",
            icon: "insights",
            title: "Progress",
            description: "Recent results, due reviews, and full attempt history.",
        },
        {
            id: "goals",
            href: "goals",
            icon: "flag",
            title: "Goals",
            description: "Optional targets pinned to Home with one-tap practice.",
        },
    ] as const;

    let tools = $derived([
        ...(aiCoachEnabled
            ? [
                  {
                      href: "coach",
                      icon: "auto_awesome",
                      title: "Coach",
                      description: "Hints for the problem in front of you. BYO keys stay in the browser.",
                  },
              ]
            : []),
        {
            href: "whiteboard",
            icon: "draw",
            title: "Whiteboard",
            description: "Scratchpad beside any problem or on its own page.",
        },
        {
            href: "offline",
            icon: "download",
            title: "Downloaded content",
            description: "Save contests to this device for offline practice.",
        },
    ]);

    onMount(() => {
        if (!user) return;
        void Promise.all([
            fetchOnboarding(supabase, user.id).catch(() => emptyOnboarding()),
            fetchProblemStateSummary(supabase).catch(() => null),
        ]).then(([state, summary]) => {
            onboarding = state;
            hasHistory = hasProductHistory({
                attempted: summary?.attempted ?? 0,
                seen: summary?.seen ?? 0,
                sessionTimesSeen: 0,
            });
        });
    });

    function nowIso() {
        return new Date().toISOString();
    }

    async function persist(state: OnboardingState) {
        onboarding = state;
        if (!user) return;
        try {
            await saveOnboarding(supabase, user.id, state);
        } catch {
            // Replay persistence is best-effort.
        }
    }

    function openReplay() {
        replayOpen = true;
    }

    function scrollToHash(hash: string) {
        const id = decodeURIComponent(hash.replace(/^#/, ""));
        if (!id) return;
        document.getElementById(id)?.scrollIntoView({ block: "start" });
    }

    afterNavigate(async (navigation) => {
        if (navigation.shallow && navigation.type === "goto") return;
        const hash = navigation.to?.url.hash;
        if (!hash) return;
        await tick();
        scrollToHash(hash);
    });

    function closeReplay() {
        replayOpen = false;
    }

    function writesWelcome() {
        return tourWritesWelcomeState(onboarding.welcomeStatus, hasHistory);
    }

    function skipReplay() {
        if (writesWelcome()) {
            void persist(skipWelcome(onboarding, nowIso()));
        }
        replayOpen = false;
    }

    function advanceReplay(completedIndex: number) {
        if (!writesWelcome()) return;
        let nextState = onboarding;
        if (nextState.welcomeStatus === "unseen") {
            nextState = startTour(nextState, nowIso());
        }
        void persist(completeTourStep(nextState, completedIndex));
    }

    function finishReplay() {
        if (writesWelcome()) {
            void persist(completeWelcome(onboarding, nowIso()));
        }
        replayOpen = false;
    }

    async function startPracticeFromReplay(focusId: TourFocusId | null) {
        if (startingTourPractice) return;
        startingTourPractice = true;
        try {
            const persistTask = writesWelcome() ? persist(completeWelcome(onboarding, nowIso())) : Promise.resolve();
            if (focusId) {
                const rows = await fetchAllSeries(supabase).catch(() => []);
                const handoff = buildFocusPracticeHandoff(
                    focusId,
                    rows.map((row) => ({ value: String(row.id), label: row.name })),
                );
                if (handoff) writePracticeHandoff(handoff);
            }
            await persistTask;
            replayOpen = false;
            await goto(resolve("practice"));
        } finally {
            startingTourPractice = false;
        }
    }
</script>

<svelte:window onhashchange={() => scrollToHash(window.location.hash)} />

<svelte:head><title>Help · ProblemCloud</title></svelte:head>

<Page.Root width="narrow" class="gap-8">
    <Page.Header id="start" title="Help" description="Where things live and how to get started.">
        {#snippet actions()}
            <Button variant="outline" onclick={openReplay}>
                <Icon name="play_arrow" fontsize={18} />
                Quick setup
            </Button>
            <Button href={resolve("practice")}>
                Practice
                <Icon name="arrow_forward" fontsize={18} />
            </Button>
        {/snippet}
    </Page.Header>

    <section aria-label="Core areas" class="grid gap-3 sm:grid-cols-2">
        {#each areas as area (area.id)}
            <a
                id={area.id}
                href={resolve(area.href as "")}
                class="group flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-surface-container-low/50 p-4 transition-colors outline-none hover:border-border hover:bg-surface-container focus-visible:ring-2 focus-visible:ring-ring"
            >
                <div class="flex flex-col gap-2">
                    <div class="flex items-center justify-between gap-2">
                        <span
                            class="inline-flex size-8 items-center justify-center rounded-lg bg-surface-container text-primary-soft-foreground"
                        >
                            <Icon name={area.icon} fontsize={18} />
                        </span>
                        <Icon
                            name="arrow_forward"
                            fontsize={16}
                            class="text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                        />
                    </div>
                    <h2 class="text-sm font-semibold text-foreground">{area.title}</h2>
                    <p class="type-secondary text-muted-foreground">{area.description}</p>
                </div>
            </a>
        {/each}
    </section>

    <Page.Section id="tools" title="Tools">
        <div
            class="overflow-hidden rounded-xl border border-border/70 bg-surface-container-lowest divide-y divide-border/60"
        >
            {#each tools as tool (tool.href)}
                <a
                    href={resolve(tool.href as "")}
                    class="group flex items-center gap-3 px-4 py-3.5 transition-colors outline-none hover:bg-surface-container-low focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                    <span
                        class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-container text-muted-foreground transition-colors group-hover:text-foreground"
                    >
                        <Icon name={tool.icon} fontsize={18} />
                    </span>
                    <div class="min-w-0 flex-1">
                        <div class="text-sm font-medium text-foreground">{tool.title}</div>
                        <p class="type-secondary text-muted-foreground">{tool.description}</p>
                    </div>
                    <Icon
                        name="chevron_right"
                        fontsize={18}
                        class="shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                    />
                </a>
            {/each}
        </div>
    </Page.Section>
</Page.Root>

<Modal bind:open={replayOpen} title="Get started" size="lg" onClose={closeReplay}>
    {#if replayOpen}
        <TourView
            layout="dialog"
            username={data.profile?.username ?? null}
            {aiCoachEnabled}
            busy={startingTourPractice}
            onskip={skipReplay}
            onadvance={advanceReplay}
            onfinish={finishReplay}
            onstartpractice={startPracticeFromReplay}
        />
    {/if}
</Modal>
