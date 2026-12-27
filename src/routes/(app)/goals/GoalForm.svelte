<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { Button } from "#lib/components/button/index.js";
    import { DatePicker } from "#lib/components/date-picker/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Modal } from "#lib/components/modal/index.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import { Select } from "#lib/components/select/index.js";
    import {
        createGoal,
        describeTarget,
        evaluateGoals,
        fetchGoalProgress,
        fetchScopeTotals,
        planGoalRequests,
        scopeKey,
        targetOf,
        updateGoal,
        validateTarget,
        type Goal,
        type GoalScope,
        type GoalTargetType,
        type GoalProgressResult,
    } from "#lib/goals/index.js";
    import { acknowledgeSetGoal } from "#lib/onboarding/index.js";
    import Track from "../practice/Track.svelte";
    import { createTrackValue, type TrackValue } from "../practice/practice-settings";
    import {
        describeScope,
        goalCommitmentSentence,
        isMaterialEdit,
        progressSummary,
        type SeriesNames,
    } from "#lib/goals/presentation.js";
    import GoalTargetFields from "./GoalTargetFields.svelte";
    import {
        GOAL_INTENTS,
        GOAL_TYPE_OPTIONS,
        SERIES_MATERIAL_OPTIONS,
        TOPIC_MATERIAL_OPTIONS,
        activeGoalFieldError,
        buildGoalTarget,
        cloneGoalScope,
        defaultGoalFields,
        defaultTypeForIntent,
        goalFieldsFromTarget,
        intentForTarget,
        isCountTargetType,
        isSetFamilyTarget,
        trackFromGoalScope,
        validateGoalFields,
        type GoalFormFields,
        type GoalIntent,
        type MaterialChoice,
    } from "./goal-form-model";

    type Supabase = SupabaseClient<Database>;

    let {
        open = $bindable(false),
        supabase,
        userId,
        seriesOptions = [],
        seriesNames,
        goal = null,
        onsaved,
        onstart,
    }: {
        open?: boolean;
        supabase: Supabase;
        userId: string;
        seriesOptions?: { value: string; label: string }[];
        seriesNames: SeriesNames;
        goal?: Goal | null;
        onsaved: (goal: Goal, kind: "created" | "updated") => void;
        onstart?: (goal: Goal) => void | Promise<void>;
    } = $props();

    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const WIZARD_STEPS = [
        { number: 1, label: "Intent" },
        { number: 2, label: "Material" },
        { number: 3, label: "Finish line" },
        { number: 4, label: "Date" },
        { number: 5, label: "Review" },
    ] as const;

    let title = $state("");
    let type = $state<GoalTargetType>("solved_count");
    let intent = $state<GoalIntent>("solve");
    let materialChoice = $state<MaterialChoice>("all");
    let step = $state(1);
    let maxStepVisited = $state(1);
    let step2Touched = $state(false);
    let titleEdited = $state(false);
    let fields = $state<GoalFormFields>(defaultGoalFields());
    let deadline = $state("");
    let track = $state<TrackValue>(createTrackValue());
    let busy = $state(false);
    let saveError = $state<string | null>(null);
    let totals = $state<{
        attempted: number;
        solved: number;
        eligibleTotal: number;
    } | null>(null);
    let totalsScopeKey = $state<string | null>(null);
    let totalsError = $state(false);
    let totalsLoading = $state(false);
    let draftProgress = $state<GoalProgressResult | null>(null);
    let draftProgressLoading = $state(false);
    let hydratedKey: string | null = null;

    function chooseIntent(nextIntent: GoalIntent) {
        intent = nextIntent;
        if (intentForTarget(type) !== nextIntent) {
            type = defaultTypeForIntent(nextIntent);
        }
    }

    function chooseMaterial(next: MaterialChoice) {
        materialChoice = next;
        step2Touched = false;
        if (next === "all") track = createTrackValue();
        else if (next === "series" || next === "topic") {
            track = { topic: [], seriesIds: [], seriesScopes: {} };
        }
    }

    $effect(() => {
        if (!open) {
            hydratedKey = null;
            return;
        }
        const source = goal;
        const key = source ? `edit:${source.id}` : "create";
        if (hydratedKey === key) return;
        hydratedKey = key;
        busy = false;
        saveError = null;
        if (source) {
            const known = targetOf(source.target);
            title = source.title;
            type = known?.type ?? "solved_count";
            intent = intentForTarget(type);
            materialChoice = "custom";
            step = 1;
            maxStepVisited = 1;
            step2Touched = false;
            titleEdited = true;
            fields = known ? goalFieldsFromTarget(known) : defaultGoalFields();
            deadline = source.deadline ?? "";
            track = trackFromGoalScope(source.scope);
        } else {
            title = "";
            type = "solved_count";
            intent = "solve";
            materialChoice = "all";
            step = 1;
            maxStepVisited = 1;
            step2Touched = false;
            titleEdited = false;
            fields = defaultGoalFields();
            deadline = "";
            track = createTrackValue();
        }
        totals = null;
        totalsScopeKey = null;
        totalsError = false;
    });

    let scope = $derived<GoalScope>({
        topic: track.topic,
        seriesIds: track.seriesIds,
        seriesScopes: track.seriesScopes,
    });
    let currentScopeKey = $derived(scopeKey(scope));
    let target = $derived(buildGoalTarget(type, fields, timeZone));
    let isSetFamily = $derived(isSetFamilyTarget(type));
    let isCountTarget = $derived(isCountTargetType(type));
    let materialSelectionError = $derived.by<string | null>(() => {
        if (goal) return null;
        if (materialChoice === "series" && track.seriesIds.length === 0) {
            return "Choose a competition series, or switch to Everything eligible.";
        }
        if (materialChoice === "topic" && track.topic.length === 0) {
            return "Choose a topic, or switch to Everything eligible.";
        }
        return null;
    });

    $effect(() => {
        if (!open) return;
        const requestKey = currentScopeKey;
        const request = cloneGoalScope(scope);
        let cancelled = false;
        totalsLoading = true;
        totalsError = false;
        const timer = setTimeout(() => {
            fetchScopeTotals(supabase, request)
                .then((result) => {
                    if (cancelled) return;
                    totals = result;
                    totalsScopeKey = requestKey;
                    totalsError = false;
                })
                .catch(() => {
                    if (cancelled) return;
                    totals = null;
                    totalsScopeKey = requestKey;
                    totalsError = true;
                })
                .finally(() => {
                    if (!cancelled) totalsLoading = false;
                });
        }, 250);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    });

    let freshTotals = $derived(totalsScopeKey === currentScopeKey ? totals : null);
    let totalsPending = $derived(totalsLoading || (!totalsError && totalsScopeKey !== currentScopeKey));
    let fieldErrors = $derived(validateGoalFields(fields, isCountTarget ? freshTotals?.eligibleTotal : undefined));
    let currentFieldError = $derived(activeGoalFieldError(type, fieldErrors));
    let targetInvalid = $derived(
        validateTarget(target, {
            eligibleTotal: isCountTarget ? freshTotals?.eligibleTotal : undefined,
        }),
    );
    let invalid = $derived(currentFieldError || targetInvalid);

    let scopeText = $derived(describeScope(scope, seriesNames));
    let reviewedCommitment = $derived(goalCommitmentSentence(target, scope, seriesNames, deadline || null));
    let immediatelyAchieved = $derived(draftProgress?.isTargetMet ?? false);
    let canStartPracticing = $derived(
        !invalid &&
            !draftProgressLoading &&
            draftProgress !== null &&
            !immediatelyAchieved &&
            (totalsPending || freshTotals?.eligibleTotal !== 0),
    );
    let alreadyCounts = $derived.by(() => {
        if (!isSetFamily || !freshTotals) return null;
        const done = type === "attempted_count" || type === "attempted_percent" ? freshTotals.attempted : freshTotals.solved;
        const verb = type === "attempted_count" || type === "attempted_percent" ? "attempted" : "solved";
        return `You have already ${verb} ${done} of ${freshTotals.eligibleTotal}.`;
    });
    let material = $derived(goal ? isMaterialEdit(goal, { scope, target }) : false);

    let intentTypeOptions = $derived.by(() => {
        if (intent === "work") {
            return GOAL_TYPE_OPTIONS.filter((o) => o.value.startsWith("attempted"));
        }
        if (intent === "solve") {
            return GOAL_TYPE_OPTIONS.filter((o) => o.value.startsWith("solved"));
        }
        if (intent === "improve") {
            return GOAL_TYPE_OPTIONS.filter((o) => o.value === "accuracy" || o.value === "speed");
        }
        return GOAL_TYPE_OPTIONS.filter((o) => o.value === "volume" || o.value === "streak");
    });

    $effect(() => {
        if (goal || !open || step !== 5 || invalid) {
            draftProgress = null;
            draftProgressLoading = false;
            return;
        }
        void scopeKey(scope);
        const draft: Goal = {
            id: -1,
            userId,
            title: "Draft goal",
            scope: cloneGoalScope(scope),
            target,
            deadline: deadline || null,
            achievedAt: null,
            archivedAt: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const plan = planGoalRequests([draft], { now: new Date() });
        let cancelled = false;
        draftProgressLoading = true;
        void fetchGoalProgress(supabase, plan)
            .then((results) => {
                if (cancelled) return;
                draftProgress = evaluateGoals([draft], plan, results).get(draft.id) ?? null;
            })
            .catch(() => {
                if (!cancelled) draftProgress = null;
            })
            .finally(() => {
                if (!cancelled) draftProgressLoading = false;
            });
        return () => {
            cancelled = true;
        };
    });

    function setStep(nextStep: number) {
        if (nextStep === 5) {
            if (!titleEdited) title = reviewedCommitment.slice(0, 120);
        }
        step = nextStep;
        if (nextStep > maxStepVisited) maxStepVisited = nextStep;
    }

    function openReview() {
        setStep(5);
    }

    function skipPlanningDate() {
        deadline = "";
        openReview();
    }

    function advanceStep() {
        if (step === 2) {
            if (materialSelectionError) {
                step2Touched = true;
                return;
            }
            if (totalsPending) return;
            setStep(3);
            return;
        }
        if (step === 3) {
            if (invalid || (isCountTarget && totalsPending)) return;
            setStep(4);
            return;
        }
        if (step === 4) {
            openReview();
            return;
        }
        setStep(step + 1);
    }

    function canJumpToStep(targetStep: number): boolean {
        if (busy || targetStep > maxStepVisited) return false;
        if (targetStep === step) return true;
        if (targetStep > 2 && (materialSelectionError || totalsPending)) return false;
        if (targetStep > 3 && (invalid || (isCountTarget && totalsPending))) return false;
        return true;
    }

    function jumpToStep(targetStep: number) {
        if (!canJumpToStep(targetStep) || targetStep === step) return;
        setStep(targetStep);
    }

    async function save(startPracticing = false) {
        if (busy || invalid || materialSelectionError || (isCountTarget && totalsPending)) return;
        const name = title.trim() || describeTarget(target).slice(0, 120);
        busy = true;
        saveError = null;
        try {
            if (goal) {
                let reopen = false;
                if (material && goal.achievedAt) {
                    reopen = await modal.confirm({
                        title: "Reopen goal",
                        message:
                            "This goal is already achieved. Changing its scope or finish line reopens it and clears the achievement date. Continue?",
                        confirmLabel: "Continue",
                    });
                    if (!reopen) {
                        busy = false;
                        return;
                    }
                }
                const saved = await updateGoal(
                    supabase,
                    goal.id,
                    {
                        title: name,
                        scope: cloneGoalScope(scope),
                        target,
                        deadline: deadline || null,
                    },
                    { reopen },
                );
                open = false;
                onsaved(saved, "updated");
            } else {
                const created = await createGoal(
                    supabase,
                    userId,
                    {
                        title: name,
                        scope: cloneGoalScope(scope),
                        target,
                        deadline: deadline || null,
                    },
                    { eligibleTotal: isCountTarget ? freshTotals?.eligibleTotal : undefined },
                );
                acknowledgeSetGoal();
                open = false;
                onsaved(created, "created");
                if (startPracticing && onstart) await onstart(created);
            }
        } catch (error) {
            saveError = (error as Error).message || "Failed to save the goal";
        } finally {
            busy = false;
        }
    }
</script>

<Modal bind:open title={goal ? "Edit goal" : "New goal"} size="md" class="flex flex-col min-h-120">
    {#if goal}
        <div class="flex w-full flex-col gap-4">
            <div class="flex flex-col gap-1.5">
                <span class="text-xs font-medium text-muted-foreground">Title</span>
                <Input bind:value={title} maxlength={120} placeholder={describeTarget(target)} />
            </div>

            <div class="flex flex-col gap-1.5">
                <span class="text-xs font-medium text-muted-foreground">Finish line</span>
                <Select
                    options={GOAL_TYPE_OPTIONS}
                    value={type}
                    onchange={(value: string) => (type = value as GoalTargetType)}
                />
            </div>

            <GoalTargetFields
                {type}
                bind:fields
                errors={fieldErrors}
                eligibleTotal={freshTotals?.eligibleTotal ?? null}
                {timeZone}
                mode="edit"
            />

            <div class="flex flex-col gap-4">
                <span class="text-xs font-medium text-muted-foreground">Scope</span>
                <Track bind:value={track} {seriesOptions} {supabase} />
            </div>

            <div class="flex flex-col gap-1.5">
                <span class="text-xs font-medium text-muted-foreground"> Deadline (optional) </span>
                <DatePicker bind:value={deadline} placeholder="No deadline" />
                <p class="text-xxs text-muted-foreground">
                    A horizon, not a second finish line — passing it never fails the goal.
                </p>
            </div>

            <div class="flex flex-col gap-1 rounded-lg border border-border/60 bg-surface-container-low/50 p-3">
                <p class="type-secondary text-foreground">
                    {describeTarget(target)} in {scopeText}.
                </p>
                {#if totalsPending}
                    <p class="text-xxs text-muted-foreground">Counting the scope…</p>
                {:else if totalsError}
                    <p class="text-xxs text-muted-foreground">Could not count this scope right now.</p>
                {:else if alreadyCounts}
                    <p class="text-xxs text-muted-foreground">{alreadyCounts}</p>
                {:else if freshTotals}
                    <p class="text-xxs text-muted-foreground">
                        {freshTotals.eligibleTotal} problems in this scope can be graded.
                    </p>
                {/if}
                {#if invalid && !currentFieldError}
                    <p class="text-xxs text-destructive">{invalid}</p>
                {/if}
                {#if material && goal.achievedAt}
                    <p class="text-xxs text-unsure">This changes what the goal means, so saving reopens it.</p>
                {/if}
            </div>

            {#if saveError}
                <p class="rounded-lg bg-destructive/10 p-3 text-xs text-destructive">
                    {saveError}
                </p>
            {/if}
        </div>
    {:else}
        <div class="flex w-full flex-col gap-5">
            <div class="flex flex-col gap-2">
                <p class="text-xs text-muted-foreground">Step {step} of 5</p>
                <nav aria-label="Goal creation steps" class="flex flex-wrap items-center gap-1.5">
                    {#each WIZARD_STEPS as item (item.number)}
                        {const active = $derived(step === item.number)}
                        {const visited = $derived(item.number <= maxStepVisited)}
                        {const clickable = $derived(visited && canJumpToStep(item.number))}
                        <button
                            type="button"
                            disabled={!clickable}
                            aria-current={active ? "step" : undefined}
                            onclick={() => jumpToStep(item.number)}
                            class={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xxs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${
                                active
                                    ? "bg-primary-soft text-primary-soft-foreground"
                                    : clickable
                                      ? "bg-surface-container text-foreground hover:bg-surface-container-high cursor-pointer"
                                      : "bg-surface-container-low text-muted-foreground/60 cursor-default"
                            }`}
                        >
                            <span class="tabular-nums">{item.number}</span>
                            <span>{item.label}</span>
                        </button>
                    {/each}
                </nav>
            </div>

            {#if step === 1}
                <div class="flex flex-col gap-2">
                    <h3 class="type-section-title">What do you want to do?</h3>
                    {#each GOAL_INTENTS as choice (choice.value)}
                        <button
                            type="button"
                            class={`rounded-lg border border-border/60 p-3 text-left transition-colors hover:bg-surface-container-low focus-visible:ring-2 focus-visible:ring-ring/50 ${intent === choice.value ? "border-primary bg-primary/10 ring-1 ring-primary/50" : ""}`}
                            aria-pressed={intent === choice.value}
                            onclick={() => chooseIntent(choice.value)}
                        >
                            <span class="flex items-center justify-between gap-3">
                                <span class="text-sm font-medium text-foreground">{choice.title}</span>
                                {#if intent === choice.value}
                                    <span
                                        class="rounded-full bg-primary-soft px-2 py-0.5 text-xxs font-semibold text-primary-soft-foreground"
                                    >
                                        ✓ Selected
                                    </span>
                                {/if}
                            </span>
                            <span class="mt-0.5 block text-xs text-muted-foreground">
                                {choice.description}
                            </span>
                        </button>
                    {/each}
                </div>
            {:else if step === 2}
                <div class="flex flex-col gap-3">
                    <h3 class="type-section-title">Choose the material</h3>
                    <div class="grid gap-2 sm:grid-cols-2">
                        <Button
                            variant={materialChoice === "all" ? "primary" : "outline"}
                            onclick={() => chooseMaterial("all")}
                        >
                            Everything eligible
                        </Button>
                        <Button
                            variant={materialChoice === "series" ? "primary" : "outline"}
                            onclick={() => chooseMaterial("series")}
                        >
                            A competition series
                        </Button>
                        <Button
                            variant={materialChoice === "topic" ? "primary" : "outline"}
                            onclick={() => chooseMaterial("topic")}
                        >
                            A topic
                        </Button>
                        <Button
                            variant={materialChoice === "custom" ? "primary" : "outline"}
                            onclick={() => chooseMaterial("custom")}
                        >
                            Customize selection
                        </Button>
                    </div>
                    {#if materialChoice === "series"}
                        <Select
                            options={[...SERIES_MATERIAL_OPTIONS, ...seriesOptions]}
                            value={track.seriesIds[0] ?? ""}
                            aria-invalid={Boolean(step2Touched && materialSelectionError)}
                            onchange={(value: string) => {
                                step2Touched = false;
                                track = {
                                    topic: [],
                                    seriesIds: value ? [value] : [],
                                    seriesScopes: {},
                                };
                            }}
                        />
                    {:else if materialChoice === "topic"}
                        <Select
                            options={TOPIC_MATERIAL_OPTIONS}
                            value={track.topic[0] ?? ""}
                            aria-invalid={Boolean(step2Touched && materialSelectionError)}
                            onchange={(value: string) => {
                                step2Touched = false;
                                track = {
                                    topic: value ? [value] : [],
                                    seriesIds: [],
                                    seriesScopes: {},
                                };
                            }}
                        />
                    {:else if materialChoice === "custom"}
                        <Track bind:value={track} {seriesOptions} {supabase} />
                    {/if}
                    {#if step2Touched && materialSelectionError}
                        <p role="alert" class="text-xs text-destructive">{materialSelectionError}</p>
                    {:else if !materialSelectionError}
                        {#if totalsPending}
                            <p class="text-xs text-muted-foreground">Counting the material…</p>
                        {:else if freshTotals}
                            <p class="text-xs text-muted-foreground">
                                {scopeText} · {freshTotals.eligibleTotal} gradeable problems
                            </p>
                        {/if}
                    {/if}
                </div>
            {:else if step === 3}
                <div class="flex flex-col gap-3">
                    <h3 class="type-section-title">Set the finish line</h3>
                    <Select
                        options={intentTypeOptions}
                        value={type}
                        onchange={(value: string) => (type = value as GoalTargetType)}
                    />
                    <GoalTargetFields
                        {type}
                        bind:fields
                        errors={fieldErrors}
                        eligibleTotal={freshTotals?.eligibleTotal ?? null}
                        {timeZone}
                        mode="create"
                    />
                    {#if invalid && !currentFieldError}
                        <p class="text-xs text-destructive">{invalid}</p>
                    {/if}
                </div>
            {:else if step === 4}
                <div class="flex flex-col gap-3">
                    <h3 class="type-section-title">Add a planning date?</h3>
                    <p class="type-secondary text-muted-foreground">
                        Optional. Passing this date does not erase the goal or your progress.
                    </p>
                    <DatePicker bind:value={deadline} placeholder="No planning date" />
                </div>
            {:else}
                <div class="flex flex-col gap-3">
                    <h3 class="type-section-title" tabindex="-1">Review your commitment</h3>
                    <div class="flex flex-col gap-1.5">
                        <span class="text-xs font-medium text-muted-foreground"> Your commitment </span>
                        <Input bind:value={title} oninput={() => (titleEdited = true)} maxlength={120} />
                        <p class="text-xxs text-muted-foreground">
                            Editing these words changes the label, not what counts toward the goal.
                        </p>
                    </div>
                    <div class="rounded-lg border border-border/60 bg-surface-container-low/50 p-3">
                        <p class="type-secondary text-foreground">{reviewedCommitment}</p>
                        {#if draftProgressLoading || totalsPending}
                            <p class="mt-1 text-xs text-muted-foreground">Counting current work…</p>
                        {:else if alreadyCounts}
                            <p class="mt-1 text-xs text-muted-foreground">{alreadyCounts}</p>
                        {:else if draftProgress}
                            <p class="mt-1 text-xs text-muted-foreground">
                                So far: {progressSummary(draftProgress)}.
                            </p>
                        {:else if freshTotals}
                            <p class="mt-1 text-xs text-muted-foreground">
                                {freshTotals.eligibleTotal} gradeable problems are in this material.
                            </p>
                        {/if}
                        {#if immediatelyAchieved}
                            <p class="mt-2 text-xs text-correct">
                                Your existing work already completes this goal. It will be marked achieved when you
                                create it.
                            </p>
                        {/if}
                    </div>
                    {#if saveError}
                        <p class="rounded-lg bg-destructive/10 p-3 text-xs text-destructive">
                            {saveError}
                        </p>
                    {/if}
                </div>
            {/if}
        </div>
    {/if}

    {#snippet footer()}
        <Button variant="ghost" size="sm" onclick={() => (open = false)}>Cancel</Button>
        {#if goal}
            <Button
                size="sm"
                variant="primary"
                onclick={() => save()}
                disabled={busy || Boolean(invalid) || (isCountTarget && totalsPending)}
            >
                Save
            </Button>
        {:else if step < 5}
            {#if step > 1}
                <Button size="sm" variant="outline" onclick={() => (step -= 1)}>Back</Button>
            {/if}
            {#if step === 4}
                <Button size="sm" variant="outline" onclick={skipPlanningDate}>Skip</Button>
            {/if}
            <Button
                size="sm"
                variant="primary"
                onclick={advanceStep}
                disabled={(step === 2 && !materialSelectionError && totalsPending) ||
                    (step === 3 && (Boolean(invalid) || (isCountTarget && totalsPending)))}
            >
                Continue
            </Button>
        {:else}
            <Button size="sm" variant="outline" onclick={() => (step = 4)} disabled={busy}>Back</Button>
            {#if canStartPracticing}
                <Button size="sm" variant="outline" onclick={() => save(true)} disabled={busy}>
                    Create and start practicing
                </Button>
            {/if}
            <Button
                size="sm"
                variant="primary"
                onclick={() => save()}
                disabled={busy || Boolean(invalid) || (isCountTarget && totalsPending)}
            >
                Create goal
            </Button>
        {/if}
    {/snippet}
</Modal>
