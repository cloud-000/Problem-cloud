<script lang="ts">
    import { onMount } from "svelte";
    import { Icon } from "#lib/components/icon/index.js";
    import { Button } from "#lib/components/button/index.js";
    import * as Page from "#lib/components/page/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { DatePicker } from "#lib/components/date-picker/index.js";
    import { Modal } from "#lib/components/modal/index.js";
    import LaTeX from "#lib/components/LaTeX.svelte";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { cn } from "#lib/utils.js";
    import {
        fetchRoadmap,
        voteGoal,
        unvoteGoal,
        createGoal,
        updateGoal,
        deleteGoal,
        type RoadmapGoalWithVotes,
        type RoadmapStatus,
    } from "#lib/roadmap.js";
    import type { PageData } from "./$types";

    let { data }: { data: PageData } = $props();
    let { supabase, session, profile } = $derived(data);

    // User auth variables
    let userId = $derived(session?.user?.id);
    let isAdmin = $derived((profile?.admin_rank ?? 0) > 10);

    // Roadmap items state
    let goals = $state<RoadmapGoalWithVotes[]>([]);
    let loading = $state(true);
    let errorMsg = $state<string | null>(null);
    let votingIds = $state<Record<number, boolean>>({});
    let movingIds = $state<Record<number, boolean>>({});

    // Modal forms states
    let showAddModal = $state(false);
    let showEditModal = $state(false);
    let showDeleteConfirmModal = $state(false);

    // Form inputs for creating/editing
    let selectedGoal = $state<RoadmapGoalWithVotes | null>(null);
    let formTitle = $state("");
    let formDescription = $state("");
    let formStatus = $state<RoadmapStatus>("future");
    let formPlannedDate = $state(""); // YYYY-MM-DD
    let isSubmitting = $state(false);

    // Load data from Supabase
    async function loadData() {
        loading = true;
        errorMsg = null;
        try {
            goals = await fetchRoadmap(supabase);
        } catch (error) {
            console.error(error);
            errorMsg = (error as Error).message || "Failed to load roadmap items.";
        } finally {
            loading = false;
        }
    }

    onMount(() => {
        loadData();
    });

    // Helper: compute counts and aggregate votes for each goal
    let processedGoals = $derived.by(() => {
        return goals.map((goal) => {
            let upvotes = 0;
            let downvotes = 0;
            let userVoteValue: number | null = null;

            for (const v of goal.roadmap_votes) {
                if (v.vote_value === 1) upvotes++;
                else if (v.vote_value === -1) downvotes++;

                if (userId && v.profile_id === userId) {
                    userVoteValue = v.vote_value;
                }
            }

            return {
                ...goal,
                upvotes,
                downvotes,
                net_score: upvotes - downvotes,
                user_vote: userVoteValue,
            };
        });
    });

    // Grouping by columns for the Kanban board
    let columns = $derived.by(() => {
        const futureItems = processedGoals
            .filter((g) => g.status === "future")
            .sort(
                (a, b) =>
                    b.net_score - a.net_score || new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
            );
        const activeItems = processedGoals
            .filter((g) => g.status === "active")
            .sort(
                (a, b) =>
                    b.net_score - a.net_score || new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
            );
        const doneItems = processedGoals
            .filter((g) => g.status === "done")
            .sort(
                (a, b) =>
                    b.net_score - a.net_score || new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
            );

        return [
            {
                id: "future" as const,
                title: "Future",
                items: futureItems,
            },
            {
                id: "active" as const,
                title: "Active",
                items: activeItems,
            },
            {
                id: "done" as const,
                title: "Done",
                items: doneItems,
            },
        ];
    });

    async function handleVote(goalId: number, currentVote: number | null, voteVal: 1 | -1) {
        if (!userId || votingIds[goalId]) return;

        votingIds = { ...votingIds, [goalId]: true };
        try {
            if (currentVote === voteVal) {
                // Clicking the active vote button again: retract the vote
                // Optimistic update
                goals = goals.map((g) => {
                    if (g.id === goalId) {
                        return {
                            ...g,
                            roadmap_votes: g.roadmap_votes.filter((v) => v.profile_id !== userId),
                        };
                    }
                    return g;
                });
                await unvoteGoal(supabase, goalId, userId);
            } else {
                // Upsert/change vote
                // Optimistic update
                goals = goals.map((g) => {
                    if (g.id === goalId) {
                        const otherVotes = g.roadmap_votes.filter((v) => v.profile_id !== userId);
                        return {
                            ...g,
                            roadmap_votes: [
                                ...otherVotes,
                                {
                                    goal_id: goalId,
                                    profile_id: userId,
                                    vote_value: voteVal,
                                },
                            ],
                        };
                    }
                    return g;
                });
                await voteGoal(supabase, goalId, userId, voteVal);
            }
        } catch (error) {
            console.error(error);
            toasts.error("Failed to register your vote.");
            // Revert changes by refetching
            void loadData();
        } finally {
            const next = { ...votingIds };
            delete next[goalId];
            votingIds = next;
        }
    }

    function openAddModal() {
        formTitle = "";
        formDescription = "";
        formStatus = "future";
        formPlannedDate = "";
        showAddModal = true;
    }

    async function handleAddGoal() {
        if (isSubmitting) return;
        if (!formTitle.trim() || !formDescription.trim()) {
            toasts.error("Please fill in the title and description.");
            return;
        }
        isSubmitting = true;
        try {
            const newGoal = await createGoal(supabase, {
                title: formTitle.trim(),
                description: formDescription.trim(),
                status: formStatus,
                planned_date: formPlannedDate || null,
            });

            const goalWithVotes: RoadmapGoalWithVotes = {
                ...newGoal,
                roadmap_votes: [],
            };

            goals = [goalWithVotes, ...goals];
            showAddModal = false;
            toasts.success("Roadmap item created.");
        } catch (error) {
            console.error(error);
            toasts.error("Failed to create item.");
        } finally {
            isSubmitting = false;
        }
    }

    function openEditModal(goal: RoadmapGoalWithVotes) {
        selectedGoal = goal;
        formTitle = goal.title;
        formDescription = goal.description;
        formStatus = goal.status as RoadmapStatus;
        formPlannedDate = goal.planned_date || "";
        showEditModal = true;
    }

    async function handleEditGoal() {
        if (isSubmitting || !selectedGoal) return;
        if (!formTitle.trim() || !formDescription.trim()) {
            toasts.error("Title and description are required.");
            return;
        }
        isSubmitting = true;
        try {
            const updated = await updateGoal(supabase, selectedGoal.id, {
                title: formTitle.trim(),
                description: formDescription.trim(),
                status: formStatus,
                planned_date: formPlannedDate || null,
            });

            goals = goals.map((g) => {
                if (g.id === selectedGoal!.id) {
                    return {
                        ...g,
                        ...updated,
                    };
                }
                return g;
            });

            showEditModal = false;
            toasts.success("Item updated.");
        } catch (error) {
            console.error(error);
            toasts.error("Failed to update item.");
        } finally {
            isSubmitting = false;
        }
    }

    function openDeleteConfirm(goal: RoadmapGoalWithVotes) {
        selectedGoal = goal;
        showDeleteConfirmModal = true;
    }

    async function handleDeleteGoal() {
        if (isSubmitting || !selectedGoal) return;
        isSubmitting = true;
        try {
            await deleteGoal(supabase, selectedGoal.id);
            goals = goals.filter((g) => g.id !== selectedGoal!.id);
            showDeleteConfirmModal = false;
            toasts.success("Item deleted.");
        } catch (error) {
            console.error(error);
            toasts.error("Failed to delete item.");
        } finally {
            isSubmitting = false;
        }
    }

    const STAGE_ORDER: RoadmapStatus[] = ["future", "active", "done"];

    async function moveStage(goal: RoadmapGoalWithVotes, direction: 1 | -1) {
        if (movingIds[goal.id]) return;
        const currentIndex = STAGE_ORDER.indexOf(goal.status as RoadmapStatus);
        const nextIndex = currentIndex + direction;
        if (nextIndex < 0 || nextIndex >= STAGE_ORDER.length) return;

        const nextStatus = STAGE_ORDER[nextIndex];
        movingIds = { ...movingIds, [goal.id]: true };

        // Optimistic update
        goals = goals.map((g) => {
            if (g.id === goal.id) {
                return {
                    ...g,
                    status: nextStatus,
                    updated_at: new Date().toISOString(),
                };
            }
            return g;
        });

        try {
            await updateGoal(supabase, goal.id, {
                title: goal.title,
                description: goal.description,
                status: nextStatus,
                planned_date: goal.planned_date,
            });
            toasts.success(`Moved item to "${nextStatus.charAt(0).toUpperCase() + nextStatus.slice(1)}".`);
        } catch (error) {
            console.error(error);
            toasts.error("Failed to update item stage.");
            // Revert on error
            void loadData();
        } finally {
            const next = { ...movingIds };
            delete next[goal.id];
            movingIds = next;
        }
    }

    function formatDate(dateStr: string | null) {
        if (!dateStr) return "TBD";
        const parts = dateStr.split("-");
        if (parts.length < 3) return dateStr;
        const year = parts[0];
        const monthIndex = parseInt(parts[1], 10) - 1;
        const day = parseInt(parts[2], 10);

        const date = new Date(Date.UTC(parseInt(year, 10), monthIndex, day));
        const monthName = date.toLocaleString("en-US", {
            month: "short",
            timeZone: "UTC",
        });
        return `${monthName} ${day}, ${year}`;
    }
</script>

<svelte:head>
    <title>Product roadmap · ProblemCloud</title>
</svelte:head>

<Page.Root width="wide">
    <Page.Header title="Product roadmap" description="Vote for the work that matters most to you.">
        {#snippet actions()}
            {#if !userId}
                <Button href="/auth/login" variant="outline" size="sm">Log in to vote</Button>
            {/if}
            {#if isAdmin}
                <Button onclick={openAddModal} class="gap-1.5">
                    <Icon name="add" />
                    Add item
                </Button>
            {/if}
        {/snippet}
    </Page.Header>

    {#if loading && goals.length === 0}
        <div class="flex min-h-64 items-center justify-center" aria-live="polite">
            <p class="type-secondary text-muted-foreground">Loading roadmap…</p>
        </div>
    {:else if errorMsg && goals.length === 0}
        <div
            class="flex flex-col gap-4 rounded-xl border border-destructive/30 bg-destructive/10 p-5 sm:flex-row sm:items-center sm:justify-between"
            role="alert"
        >
            <p class="type-secondary text-destructive">{errorMsg}</p>
            <Button variant="outline" size="sm" onclick={loadData} class="w-fit shrink-0">Retry</Button>
        </div>
    {:else}
        {#if errorMsg}
            <div
                class="flex flex-col gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-4 sm:flex-row sm:items-center sm:justify-between"
                role="alert"
            >
                <p class="type-secondary text-destructive">{errorMsg}</p>
                <Button variant="outline" size="sm" onclick={loadData} class="w-fit shrink-0">Retry</Button>
            </div>
        {/if}

        <section aria-label="Roadmap stages" class="grid grid-cols-1 lg:grid-cols-3 lg:divide-x lg:divide-border">
            {#each columns as col (col.id)}
                <section class="min-w-0 py-8 first:pt-0 lg:px-8 lg:py-0 lg:first:pl-0 lg:last:pr-0">
                    <header class="flex items-baseline justify-between gap-4 border-b border-border pb-3">
                        <h2 class="type-section-title text-foreground">{col.title}</h2>
                        <span class="type-caption shrink-0 text-muted-foreground">
                            {col.items.length}
                            {col.items.length === 1 ? "item" : "items"}
                        </span>
                    </header>

                    {#if col.items.length === 0}
                        <p class="type-secondary py-8 text-muted-foreground">No items in this stage yet.</p>
                    {:else}
                        <div>
                            {#each col.items as goal (goal.id)}
                                {const isVoting = $derived(Boolean(votingIds[goal.id]))}
                                {const isMoving = $derived(Boolean(movingIds[goal.id]))}
                                <article class="group border-b border-border py-5 last:border-b-0">
                                    <div class="flex items-start justify-between gap-4">
                                        <h3 class="type-body font-semibold text-foreground">
                                            {goal.title}
                                        </h3>

                                        {#if isAdmin}
                                            <div class="flex shrink-0 items-center gap-1">
                                                {#if goal.status !== "future"}
                                                    <button
                                                        type="button"
                                                        disabled={isMoving}
                                                        onclick={() => moveStage(goal, -1)}
                                                        class="flex size-10 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-container hover:text-foreground disabled:opacity-50"
                                                        aria-label="Move {goal.title} backward"
                                                    >
                                                        <Icon name="arrow_back" fontsize="16px" />
                                                    </button>
                                                {/if}
                                                {#if goal.status !== "done"}
                                                    <button
                                                        type="button"
                                                        disabled={isMoving}
                                                        onclick={() => moveStage(goal, 1)}
                                                        class="flex size-10 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-container hover:text-foreground disabled:opacity-50"
                                                        aria-label="Move {goal.title} forward"
                                                    >
                                                        <Icon name="arrow_forward" fontsize="16px" />
                                                    </button>
                                                {/if}
                                                <button
                                                    type="button"
                                                    onclick={() => openEditModal(goal)}
                                                    class="flex size-10 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-container hover:text-foreground"
                                                    aria-label="Edit {goal.title}"
                                                >
                                                    <Icon name="edit" fontsize="16px" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onclick={() => openDeleteConfirm(goal)}
                                                    class="flex size-10 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                                    aria-label="Delete {goal.title}"
                                                >
                                                    <Icon name="delete" fontsize="16px" />
                                                </button>
                                            </div>
                                        {/if}
                                    </div>

                                    <div class="type-secondary mt-2 break-words text-muted-foreground">
                                        <LaTeX class="whitespace-pre-wrap">{goal.description}</LaTeX>
                                    </div>

                                    <div class="mt-4 flex items-center justify-between gap-3">
                                        <span class="type-caption text-muted-foreground">
                                            {goal.planned_date
                                                ? `Planned ${formatDate(goal.planned_date)}`
                                                : "Timing to be decided"}
                                        </span>

                                        {#if userId}
                                            <div
                                                class="flex min-h-10 shrink-0 items-center"
                                                aria-label={`Votes for ${goal.title}`}
                                            >
                                                <button
                                                    type="button"
                                                    disabled={isVoting}
                                                    onclick={() => handleVote(goal.id, goal.user_vote, 1)}
                                                    class={cn(
                                                        "flex size-10 items-center justify-center rounded-md hover:bg-surface-container disabled:opacity-50",
                                                        goal.user_vote === 1
                                                            ? "text-primary-soft-foreground"
                                                            : "text-muted-foreground hover:text-foreground",
                                                    )}
                                                    aria-label={goal.user_vote === 1 ? "Retract upvote" : "Upvote"}
                                                >
                                                    <Icon
                                                        name="keyboard_arrow_up"
                                                        fontsize="18px"
                                                        fill={goal.user_vote === 1}
                                                    />
                                                </button>

                                                <span
                                                    class={cn(
                                                        "type-code min-w-8 text-center",
                                                        goal.net_score > 0
                                                            ? "text-primary-soft-foreground"
                                                            : goal.net_score < 0
                                                              ? "text-destructive"
                                                              : "text-muted-foreground",
                                                    )}
                                                >
                                                    {goal.net_score > 0 ? `+${goal.net_score}` : goal.net_score}
                                                </span>

                                                <button
                                                    type="button"
                                                    disabled={isVoting}
                                                    onclick={() => handleVote(goal.id, goal.user_vote, -1)}
                                                    class={cn(
                                                        "flex size-10 items-center justify-center rounded-md hover:bg-surface-container disabled:opacity-50",
                                                        goal.user_vote === -1
                                                            ? "text-destructive"
                                                            : "text-muted-foreground hover:text-foreground",
                                                    )}
                                                    aria-label={goal.user_vote === -1 ? "Retract downvote" : "Downvote"}
                                                >
                                                    <Icon
                                                        name="keyboard_arrow_down"
                                                        fontsize="18px"
                                                        fill={goal.user_vote === -1}
                                                    />
                                                </button>
                                            </div>
                                        {:else}
                                            <div
                                                class="flex min-h-10 shrink-0 items-center gap-2.5"
                                                aria-label={`Votes for ${goal.title}`}
                                            >
                                                <span
                                                    class={cn(
                                                        "type-code",
                                                        goal.net_score > 0
                                                            ? "text-primary-soft-foreground"
                                                            : goal.net_score < 0
                                                              ? "text-destructive"
                                                              : "text-muted-foreground",
                                                    )}
                                                >
                                                    {goal.net_score > 0 ? `+${goal.net_score}` : goal.net_score}
                                                </span>
                                                <a
                                                    href="/auth/login"
                                                    class="type-caption text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground"
                                                >
                                                    Log in to vote
                                                </a>
                                            </div>
                                        {/if}
                                    </div>
                                </article>
                            {/each}
                        </div>
                    {/if}
                </section>
            {/each}
        </section>
    {/if}
</Page.Root>

<!-- Add Item Modal -->
<Modal bind:open={showAddModal} title="Create roadmap item" size="md">
    <form
        onsubmit={(e) => {
            e.preventDefault();
            handleAddGoal();
        }}
        class="space-y-4 py-2"
    >
        <div class="flex flex-col gap-1.5">
            <label for="add-title" class="text-xs font-medium text-foreground">Title</label>
            <Input id="add-title" placeholder="Feature title..." bind:value={formTitle} required />
        </div>

        <div class="flex flex-col gap-1.5">
            <label for="add-desc" class="text-xs font-medium text-foreground"
                >Description (Supports LaTeX, e.g. $x^2$)</label
            >
            <textarea
                id="add-desc"
                placeholder="Describe the feature in detail..."
                bind:value={formDescription}
                required
                class="dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 h-24 rounded-md border bg-transparent px-2.5 py-2 text-sm shadow-xs transition-[color,box-shadow] focus-visible:ring-3 aria-invalid:ring-3 placeholder:text-muted-foreground w-full min-w-0 outline-none resize-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50"
            ></textarea>
        </div>

        <div class="grid grid-cols-2 gap-4">
            <div class="flex flex-col gap-1.5">
                <label for="add-status" class="text-xs font-medium text-foreground">Status</label>
                <Select
                    id="add-status"
                    value={formStatus}
                    options={[
                        { value: "future", label: "Future" },
                        { value: "active", label: "Active" },
                        { value: "done", label: "Done" },
                    ]}
                    onchange={(val) => (formStatus = val as RoadmapStatus)}
                />
            </div>

            <div class="flex flex-col gap-1.5">
                <span id="add-date-label" class="text-xs font-medium text-foreground">Planned Date</span>
                <DatePicker
                    aria-labelledby="add-date-label"
                    bind:value={formPlannedDate}
                    placeholder="Target date..."
                />
            </div>
        </div>
    </form>

    {#snippet footer()}
        <Button variant="outline" onclick={() => (showAddModal = false)} disabled={isSubmitting}>Cancel</Button>
        <Button onclick={handleAddGoal} disabled={isSubmitting}>
            {#if isSubmitting}Creating…{:else}Create{/if}
        </Button>
    {/snippet}
</Modal>

<!-- Edit Item Modal -->
<Modal bind:open={showEditModal} title="Edit roadmap item" size="md">
    {#if selectedGoal}
        <form
            onsubmit={(e) => {
                e.preventDefault();
                handleEditGoal();
            }}
            class="space-y-4 py-2"
        >
            <div class="flex flex-col gap-1.5">
                <label for="edit-title" class="text-xs font-medium text-foreground">Title</label>
                <Input id="edit-title" placeholder="Feature title..." bind:value={formTitle} required />
            </div>

            <div class="flex flex-col gap-1.5">
                <label for="edit-desc" class="text-xs font-medium text-foreground"
                    >Description (Supports LaTeX, e.g. $x^2$)</label
                >
                <textarea
                    id="edit-desc"
                    placeholder="Describe the feature in detail..."
                    bind:value={formDescription}
                    required
                    class="dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 h-24 rounded-md border bg-transparent px-2.5 py-2 text-sm shadow-xs transition-[color,box-shadow] focus-visible:ring-3 aria-invalid:ring-3 placeholder:text-muted-foreground w-full min-w-0 outline-none resize-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50"
                ></textarea>
            </div>

            <div class="grid grid-cols-2 gap-4">
                <div class="flex flex-col gap-1.5">
                    <label for="edit-status" class="text-xs font-medium text-foreground">Status</label>
                    <Select
                        id="edit-status"
                        value={formStatus}
                        options={[
                            { value: "future", label: "Future" },
                            { value: "active", label: "Active" },
                            { value: "done", label: "Done" },
                        ]}
                        onchange={(val) => (formStatus = val as RoadmapStatus)}
                    />
                </div>

                <div class="flex flex-col gap-1.5">
                    <span id="edit-date-label" class="text-xs font-medium text-foreground">Planned Date</span>
                    <DatePicker
                        aria-labelledby="edit-date-label"
                        bind:value={formPlannedDate}
                        placeholder="Target date..."
                    />
                </div>
            </div>
        </form>
    {/if}

    {#snippet footer()}
        <Button variant="outline" onclick={() => (showEditModal = false)} disabled={isSubmitting}>Cancel</Button>
        <Button onclick={handleEditGoal} disabled={isSubmitting}>
            {#if isSubmitting}Saving…{:else}Save Changes{/if}
        </Button>
    {/snippet}
</Modal>

<!-- Delete Confirm Modal -->
<Modal
    bind:open={showDeleteConfirmModal}
    title="Delete roadmap item"
    description="This action cannot be undone and will delete all associated votes."
    size="sm"
>
    {#if selectedGoal}
        <div
            class="p-3 bg-destructive/10 border border-destructive/20 rounded-lg text-xs text-destructive flex items-start gap-2"
        >
            <Icon name="warning" class="shrink-0 mt-0.5" />
            <div>
                <strong>Warning:</strong> Deleting "<strong>{selectedGoal.title}</strong>" will permanently erase it and
                its votes.
            </div>
        </div>
    {/if}
    {#snippet footer()}
        <Button variant="outline" onclick={() => (showDeleteConfirmModal = false)} disabled={isSubmitting}
            >Cancel</Button
        >
        <Button variant="destructive" onclick={handleDeleteGoal} disabled={isSubmitting}>
            {#if isSubmitting}Deleting…{:else}Delete item{/if}
        </Button>
    {/snippet}
</Modal>
