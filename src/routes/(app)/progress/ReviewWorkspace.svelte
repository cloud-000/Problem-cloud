<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import { topicLabel } from "#lib/library.js";
    import { formatPaceDuration, resolveTargetPace } from "#lib/pacing.js";
    import { startSession } from "#lib/sessions.js";
    import { writePracticeHandoff } from "#lib/practice/handoff.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { defaultTimedSetSettings } from "#lib/trainer.js";
    import { problemLabel } from "#lib/utils.js";
    import {
        BOTTLENECK_LABELS,
        REQUEUE_REASON_LABELS,
        deriveReviewQueues,
        fetchReviewWorkspace,
        groupSubmissionsByProblem,
        schedulePracticeRetry,
        type ProblemDebrief,
        type ProblemLogItem,
        type SubmissionWithPace,
    } from "#lib/debrief.js";

    let {
        supabase,
        userId,
        onDueCountChange,
    }: {
        supabase: SupabaseClient<Database>;
        userId: string;
        onDueCountChange?: (count: number) => void;
    } = $props();

    let loading = $state(true);
    let errorMsg = $state<string | null>(null);
    let submissions = $state<SubmissionWithPace[]>([]);
    let debriefs = $state<ProblemDebrief[]>([]);
    let extraProblems = $state<Map<number, ProblemLogItem["problem"]>>(new Map());
    let startingSession = $state(false);
    let busyProblemId = $state<number | null>(null);
    let confirmingRemoveId = $state<number | null>(null);

    let items = $derived(groupSubmissionsByProblem(submissions, debriefs, extraProblems));
    let queues = $derived(deriveReviewQueues(items));

    $effect(() => {
        if (!loading) {
            onDueCountChange?.(queues.dueResolve.length);
        }
    });

    async function load() {
        loading = true;
        errorMsg = null;
        try {
            const ws = await fetchReviewWorkspace(supabase, userId, 300);
            submissions = ws.submissions;
            debriefs = ws.debriefs;
            const extras = new Map<number, ProblemLogItem["problem"]>();
            for (const item of ws.items) {
                if (item.attempts.length === 0) extras.set(item.canonicalId, item.problem);
            }
            extraProblems = extras;
        } catch (e) {
            errorMsg = (e as Error).message || "Failed to load review queue";
        } finally {
            loading = false;
        }
    }

    $effect(() => {
        if (userId) void load();
    });

    function mergeSavedDebrief(saved: ProblemDebrief) {
        const idx = debriefs.findIndex((d) => d.problem_id === saved.problem_id);
        if (idx >= 0) {
            debriefs = debriefs.map((d, i) => (i === idx ? saved : d));
        } else {
            debriefs = [saved, ...debriefs];
        }
    }

    async function removeFromQueue(item: ProblemLogItem) {
        if (busyProblemId != null) return;
        busyProblemId = item.canonicalId;
        try {
            const saved = await schedulePracticeRetry(supabase, userId, item.canonicalId, null);
            mergeSavedDebrief(saved);
            confirmingRemoveId = null;
        } catch (e) {
            toasts.error((e as Error).message || "Could not update queue.");
        } finally {
            busyProblemId = null;
        }
    }

    async function startBlindResolve(targetItems: ProblemLogItem[], mode: "practice" | "timed", customName?: string) {
        if (startingSession || targetItems.length === 0) return;
        startingSession = true;
        try {
            if (mode === "practice") {
                if (targetItems.length === 1) {
                    await goto(resolve(`practice?retry=${targetItems[0]!.problem.id}`));
                } else {
                    const problemIds = targetItems.map((item) => item.problem.id);
                    writePracticeHandoff({
                        kind: "review-queue",
                        name: customName ?? `Blind re-solve (${problemIds.length})`,
                        problemIds,
                    });
                    await goto(resolve("practice"));
                }
                return;
            }
            const problemIds = targetItems.map((item) => item.problem.id);
            const totalTargetSeconds = targetItems.reduce(
                (sum, item) => sum + resolveTargetPace(item.problem).seconds,
                0,
            );
            const pooledSeconds = Math.max(300, Math.round(totalTargetSeconds / 300) * 300);
            const settings = defaultTimedSetSettings(problemIds, pooledSeconds, {
                allowPause: false,
                targetPaceMode: "auto",
            });
            const name = customName ?? `Timed re-solve (${problemIds.length})`;
            const session = await startSession(supabase, userId, { name, settings });
            await goto(resolve(`practice?session=${session.id}`));
        } catch (e) {
            toasts.error((e as Error).message || "Failed to start re-solve.");
        } finally {
            startingSession = false;
        }
    }

    function relativeDueLabel(iso: string | null | undefined): string {
        if (!iso) return "";
        const diffMs = Date.parse(iso) - Date.now();
        if (!Number.isFinite(diffMs)) return "";
        if (diffMs <= 0) {
            const overdue = Math.floor(-diffMs / 86_400_000);
            return overdue <= 0 ? "Due today" : `Due ${overdue}d ago`;
        }
        const days = Math.max(1, Math.ceil(diffMs / 86_400_000));
        return days === 1 ? "In 1 day" : `In ${days} days`;
    }
</script>

<div class="space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="type-caption text-muted-foreground">
            Missed, hinted, or revealed problems cool down for 5 days, then return for a blind re-solve. Clean cold
            solves graduate automatically.
        </p>
        <a
            href={resolve("history")}
            class="type-secondary shrink-0 text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
        >
            Open Problem Log
        </a>
    </div>

    {#if loading}
        <div class="space-y-4" role="status" aria-label="Loading review queue">
            <Skeleton class="h-12 w-full rounded-xl" />
            <Skeleton class="h-48 w-full rounded-xl" />
            <span class="sr-only">Loading review queue…</span>
        </div>
    {:else if errorMsg}
        <div class="rounded-lg bg-destructive/10 p-4 text-sm text-destructive">
            <p>{errorMsg}</p>
            <Button variant="ghost" size="sm" class="mt-2" onclick={() => void load()}>Retry</Button>
        </div>
    {:else}
        <div class="space-y-8 animate-fade-in">
            <section class="space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <div class="flex items-center gap-2">
                        <h2 class="type-section-title text-foreground">Due now</h2>
                        {#if queues.dueResolve.length > 0}
                            <span
                                class="rounded-full bg-primary-soft px-2 py-0.5 font-mono text-xs font-semibold text-primary-soft-foreground tabular-nums"
                            >
                                {queues.dueResolve.length}
                            </span>
                        {/if}
                    </div>
                    {#if queues.dueResolve.length > 0}
                        <div class="flex flex-wrap items-center gap-2">
                            <Button
                                variant="primary"
                                disabled={startingSession}
                                onclick={() => void startBlindResolve(queues.dueResolve, "practice")}
                            >
                                {startingSession ? "Starting…" : `Re-solve (${queues.dueResolve.length})`}
                            </Button>
                            <Button
                                variant="outline"
                                disabled={startingSession}
                                onclick={() => void startBlindResolve(queues.dueResolve, "timed")}
                            >
                                Timed set
                            </Button>
                        </div>
                    {/if}
                </div>

                {#if queues.dueResolve.length === 0}
                    <div
                        class="flex flex-col items-center gap-2 rounded-xl border border-border/60 bg-surface-container-lowest px-6 py-10 text-center"
                    >
                        <Icon name="task_alt" class="text-correct" fontsize={26} />
                        <h3 class="type-body font-medium text-foreground">Nothing due</h3>
                        {#if queues.upcomingResolve.length > 0}
                            <p class="type-secondary text-muted-foreground">
                                {queues.upcomingResolve.length} cooling down below.
                            </p>
                        {:else}
                            <p class="type-secondary text-muted-foreground">
                                Problems you miss or solve with help will queue here automatically.
                            </p>
                            <div class="pt-2">
                                <Button href="/practice">Practice</Button>
                            </div>
                        {/if}
                    </div>
                {:else}
                    <div class="divide-y divide-border border-y border-border">
                        {#each queues.dueResolve as item (item.canonicalId)}
                            {const reason = $derived(item.debrief?.requeue_reason)}
                            {const latest = $derived(item.latestSubmission)}
                            {const targetSec = $derived(
                                item.latestClassification?.targetSeconds ?? resolveTargetPace(item.problem).seconds,
                            )}
                            <div class="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6">
                                <div class="min-w-0 space-y-1">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="type-body font-medium text-foreground">
                                            {problemLabel(item.problem)}
                                        </span>
                                        {#if reason}
                                            <span
                                                class="rounded bg-unsure-container/70 px-1.5 py-0.5 text-[11px] font-medium text-on-unsure-container"
                                            >
                                                {REQUEUE_REASON_LABELS[reason]}
                                            </span>
                                        {/if}
                                        {#if item.debrief?.bottleneck}
                                            <span
                                                class="rounded bg-surface-container px-1.5 py-0.5 text-[11px] text-muted-foreground"
                                            >
                                                {BOTTLENECK_LABELS[item.debrief.bottleneck]}
                                            </span>
                                        {/if}
                                    </div>
                                    <div
                                        class="flex flex-wrap items-center gap-x-3 gap-y-0.5 type-caption text-muted-foreground"
                                    >
                                        <span>{relativeDueLabel(item.debrief?.requeue_after)}</span>
                                        {#if item.problem.topic}
                                            <span>{topicLabel(item.problem.topic)}</span>
                                        {/if}
                                        {#if latest?.elapsed_ms != null}
                                            <span class="font-mono">
                                                Last: {formatPaceDuration(latest.elapsed_ms / 1000)} / {formatPaceDuration(
                                                    targetSec,
                                                )}
                                            </span>
                                        {/if}
                                    </div>
                                    {#if item.debrief?.takeaway?.trim()}
                                        <p class="line-clamp-2 text-xs text-foreground/80">
                                            {item.debrief.takeaway.trim()}
                                        </p>
                                    {/if}
                                </div>
                                <div class="flex items-center gap-2 shrink-0">
                                    {#if confirmingRemoveId === item.canonicalId}
                                        <Button
                                            variant="destructive"
                                            size="sm"
                                            disabled={busyProblemId === item.canonicalId}
                                            onclick={() => void removeFromQueue(item)}
                                        >
                                            {busyProblemId === item.canonicalId ? "Removing…" : "Confirm"}
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            disabled={busyProblemId === item.canonicalId}
                                            onclick={() => (confirmingRemoveId = null)}
                                        >
                                            Cancel
                                        </Button>
                                    {:else}
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={startingSession}
                                            onclick={() =>
                                                void startBlindResolve(
                                                    [item],
                                                    "practice",
                                                    `Re-solve: ${problemLabel(item.problem)}`,
                                                )}
                                        >
                                            Re-solve
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            disabled={busyProblemId === item.canonicalId}
                                            onclick={() => (confirmingRemoveId = item.canonicalId)}
                                        >
                                            Remove
                                        </Button>
                                    {/if}
                                </div>
                            </div>
                        {/each}
                    </div>
                {/if}
            </section>

            {#if queues.upcomingResolve.length > 0}
                <section class="space-y-3">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <h3 class="type-section-title text-foreground">
                            Cooling down ({queues.upcomingResolve.length})
                        </h3>
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={startingSession}
                            onclick={() =>
                                void startBlindResolve(
                                    queues.upcomingResolve,
                                    "practice",
                                    `Early re-solve (${queues.upcomingResolve.length})`,
                                )}
                        >
                            Re-solve all early
                        </Button>
                    </div>
                    <div class="divide-y divide-border border-y border-border">
                        {#each queues.upcomingResolve as item (item.canonicalId)}
                            {const reason = $derived(item.debrief?.requeue_reason)}
                            <div class="grid gap-3 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6">
                                <div class="min-w-0 space-y-1">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="type-body text-foreground">
                                            {problemLabel(item.problem)}
                                        </span>
                                        {#if reason}
                                            <span
                                                class="rounded bg-surface-container px-1.5 py-0.5 text-[11px] text-muted-foreground"
                                            >
                                                {REQUEUE_REASON_LABELS[reason]}
                                            </span>
                                        {/if}
                                        {#if item.debrief?.bottleneck}
                                            <span
                                                class="rounded bg-surface-container px-1.5 py-0.5 text-[11px] text-muted-foreground"
                                            >
                                                {BOTTLENECK_LABELS[item.debrief.bottleneck]}
                                            </span>
                                        {/if}
                                        <span class="font-mono text-xs text-muted-foreground">
                                            {relativeDueLabel(item.debrief?.requeue_after)}
                                        </span>
                                    </div>
                                    {#if item.debrief?.takeaway?.trim()}
                                        <p class="line-clamp-2 text-xs text-foreground/80">
                                            {item.debrief.takeaway.trim()}
                                        </p>
                                    {/if}
                                </div>
                                <div class="flex items-center gap-2 shrink-0">
                                    {#if confirmingRemoveId === item.canonicalId}
                                        <Button
                                            variant="destructive"
                                            size="sm"
                                            disabled={busyProblemId === item.canonicalId}
                                            onclick={() => void removeFromQueue(item)}
                                        >
                                            {busyProblemId === item.canonicalId ? "Removing…" : "Confirm"}
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            disabled={busyProblemId === item.canonicalId}
                                            onclick={() => (confirmingRemoveId = null)}
                                        >
                                            Cancel
                                        </Button>
                                    {:else}
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            disabled={startingSession}
                                            onclick={() =>
                                                void startBlindResolve(
                                                    [item],
                                                    "practice",
                                                    `Re-solve: ${problemLabel(item.problem)}`,
                                                )}
                                        >
                                            Re-solve early
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            disabled={busyProblemId === item.canonicalId}
                                            onclick={() => (confirmingRemoveId = item.canonicalId)}
                                        >
                                            Remove
                                        </Button>
                                    {/if}
                                </div>
                            </div>
                        {/each}
                    </div>
                </section>
            {/if}
        </div>
    {/if}
</div>
