<script lang="ts">
    import { onMount, tick, untrack } from "svelte";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import {
        getTourFocusOption,
        TOUR_FOCUS_OPTIONS,
        TOUR_STEPS,
        tourHeading,
        tourWorkflowItems,
        type TourFocusId,
    } from "#lib/onboarding/index.js";
    import { cn } from "#lib/utils.js";

    let {
        initialStep = 0,
        layout = "page",
        username = null,
        aiCoachEnabled = false,
        busy = false,
        onskip,
        onadvance,
        onfinish,
        onstartpractice,
    }: {
        initialStep?: number;
        layout?: "page" | "dialog";
        username?: string | null;
        aiCoachEnabled?: boolean;
        busy?: boolean;
        onskip: () => void;
        onadvance: (completedIndex: number) => void;
        onfinish: () => void;
        onstartpractice?: (focusId: TourFocusId | null) => void;
    } = $props();

    let step = $state(
        untrack(() => Math.max(0, Math.min(initialStep, TOUR_STEPS.length - 1))),
    );
    let selectedFocus = $state<TourFocusId | null>(null);
    let headingEl = $state<HTMLHeadingElement | null>(null);

    let current = $derived(TOUR_STEPS[step] ?? TOUR_STEPS[0]);
    let isFirst = $derived(step === 0);
    let isLast = $derived(step === TOUR_STEPS.length - 1);
    let stepLabel = $derived(`Step ${step + 1} of ${TOUR_STEPS.length}`);
    let heading = $derived(tourHeading(current, username));
    let workflowItems = $derived(tourWorkflowItems(aiCoachEnabled));
    let selectedOption = $derived(
        selectedFocus ? getTourFocusOption(selectedFocus) : null,
    );
    let startPracticeLabel = $derived(
        selectedOption && selectedOption.id !== "all_contests"
            ? `Start ${selectedOption.label} practice`
            : "Start practicing",
    );

    async function focusHeading() {
        await tick();
        headingEl?.focus();
    }

    onMount(() => {
        void focusHeading();
    });

    async function goNext() {
        onadvance(step);
        if (step < TOUR_STEPS.length - 1) {
            step += 1;
            await focusHeading();
            return;
        }
        onfinish();
    }

    async function goBack() {
        if (step === 0) return;
        step -= 1;
        await focusHeading();
    }

    function finishToHome() {
        onadvance(step);
        onfinish();
    }

    function startPracticing() {
        onadvance(step);
        if (onstartpractice) {
            onstartpractice(selectedFocus);
        } else {
            onfinish();
        }
    }
</script>

{#snippet tourBody()}
    <div class="flex flex-col gap-6">
        <div class="flex flex-col gap-2.5">
            <div class="flex items-center justify-between gap-3">
                <p
                    class="type-caption font-medium text-muted-foreground"
                    aria-live="polite"
                >
                    {stepLabel}
                </p>
                <Button
                    variant="ghost"
                    size="sm"
                    class="-mr-2 h-8 text-muted-foreground hover:text-foreground"
                    disabled={busy}
                    onclick={onskip}
                    aria-label="Skip setup"
                >
                    Skip
                </Button>
            </div>

            <div class="flex gap-1.5" role="group" aria-label="Setup progress">
                {#each TOUR_STEPS as item, index (item.id)}
                    <span
                        class={cn(
                            "h-1 flex-1 rounded-full bg-border transition-colors",
                            index === step && "bg-primary",
                            index < step && "bg-primary/45",
                        )}
                        aria-current={index === step ? "step" : undefined}
                    ></span>
                {/each}
            </div>
        </div>

        <div>
            <h2
                bind:this={headingEl}
                id="tour-step-title"
                tabindex="-1"
                class="type-page-title text-foreground outline-none"
            >
                {heading}
            </h2>
            <p class="mt-1.5 max-w-prose type-secondary text-muted-foreground">
                {current.body}
            </p>
        </div>

        {#if current.id === "focus"}
            <div
                role="radiogroup"
                aria-label="Starting focus"
                class="grid gap-2.5 sm:grid-cols-2"
            >
                {#each TOUR_FOCUS_OPTIONS as option (option.id)}
                    {const selected = $derived(selectedFocus === option.id)}
                    <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onclick={() => (selectedFocus = option.id)}
                        class={cn(
                            "group flex flex-col gap-1 rounded-xl border p-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            option.id === "all_contests" && "sm:col-span-2",
                            selected
                                ? "border-primary bg-primary-soft/35 ring-1 ring-primary/25"
                                : "border-border/80 bg-surface-container-lowest hover:border-border hover:bg-surface-container-low/60",
                        )}
                    >
                        <div class="flex items-center justify-between gap-2">
                            <div class="flex min-w-0 items-center gap-2">
                                <span class="text-sm font-semibold text-foreground">
                                    {option.label}
                                </span>
                                <span
                                    class={cn(
                                        "rounded-md px-1.5 py-0.5 text-[11px] font-medium",
                                        selected
                                            ? "bg-primary-soft text-primary-soft-foreground"
                                            : "bg-surface-container text-muted-foreground",
                                    )}
                                >
                                    {option.badge}
                                </span>
                            </div>
                            <Icon
                                name={selected ? "check_circle" : "circle"}
                                fill={selected}
                                fontsize={18}
                                class={cn(
                                    "shrink-0 transition-colors",
                                    selected
                                        ? "text-primary"
                                        : "text-muted-foreground/40 group-hover:text-muted-foreground/70",
                                )}
                            />
                        </div>
                        <p class="type-secondary text-muted-foreground">
                            {option.description}
                        </p>
                    </button>
                {/each}
            </div>
        {:else}
            <div class="flex flex-col gap-3">
                <ul class="flex flex-col gap-2.5">
                    {#each workflowItems as item (item.id)}
                        <li
                            class="flex items-start gap-3.5 rounded-xl border border-border/70 bg-surface-container-lowest p-4"
                        >
                            <span
                                class="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-container text-primary-soft-foreground"
                            >
                                <Icon name={item.icon} fontsize={20} />
                            </span>
                            <div class="min-w-0 flex-1">
                                <h3 class="text-sm font-semibold text-foreground">
                                    {item.title}
                                </h3>
                                <p class="mt-0.5 type-secondary text-muted-foreground">
                                    {item.description}
                                </p>
                            </div>
                        </li>
                    {/each}
                </ul>

                <p class="type-caption text-muted-foreground">
                    {#if selectedOption}
                        Starting focus: <span class="font-medium text-foreground">{selectedOption.label}</span>.
                        Browse any contest in Library or pin a target in Goals anytime.
                    {:else}
                        Browse any contest in Library or pin a target in Goals anytime.
                    {/if}
                </p>
            </div>
        {/if}

        <div
            class="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4"
        >
            <div>
                {#if !isFirst}
                    <Button
                        variant="ghost"
                        disabled={busy}
                        onclick={goBack}
                        aria-label="Back to previous step"
                    >
                        <Icon name="arrow_back" fontsize={18} />
                        Back
                    </Button>
                {/if}
            </div>

            <div class="flex flex-wrap items-center justify-end gap-2">
                {#if !isLast}
                    <Button disabled={busy} onclick={goNext}>
                        Continue
                        <Icon name="arrow_forward" fontsize={18} />
                    </Button>
                {:else if onstartpractice}
                    <Button
                        variant="outline"
                        disabled={busy}
                        onclick={finishToHome}
                    >
                        {layout === "dialog" ? "Done" : "Go to Home"}
                    </Button>
                    <Button disabled={busy} onclick={startPracticing}>
                        {startPracticeLabel}
                        <Icon name="arrow_forward" fontsize={18} />
                    </Button>
                {:else}
                    <Button disabled={busy} onclick={finishToHome}>
                        Get started
                        <Icon name="arrow_forward" fontsize={18} />
                    </Button>
                {/if}
            </div>
        </div>
    </div>
{/snippet}

<svelte:head>
    {#if layout === "page"}
        <title>Get started · ProblemCloud</title>
    {/if}
</svelte:head>

{#if layout === "dialog"}
    <div class="max-h-[75vh] overflow-y-auto pr-0.5">
        {@render tourBody()}
    </div>
{:else}
    <div class="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center px-4 py-8 md:px-6">
        <section aria-labelledby="tour-step-title">
            {@render tourBody()}
        </section>
    </div>
{/if}
