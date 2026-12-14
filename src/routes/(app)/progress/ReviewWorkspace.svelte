<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import { ProblemAnswer, ProblemSolution } from "#lib/components/problem/index.js";
    import { ProblemDebriefCard } from "#lib/components/debrief/index.js";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import { StatusTag } from "#lib/components/status-tag/index.js";
    import { topicLabel } from "#lib/library.js";
    import { submissionOutcome } from "#lib/problem-response.js";
    import { formatPaceDuration, resolveTargetPace } from "#lib/pacing.js";
    import { startSession } from "#lib/sessions.js";
    import { writePracticeHandoff } from "#lib/practice/workspace.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { defaultPracticeSettings, defaultTimedSetSettings } from "#lib/trainer.js";
    import { cn, formatElapsed, formatProblemText, isMultipleChoice, problemLabel } from "#lib/utils.js";
    import {
        BOTTLENECK_LABELS,
        REQUEUE_REASON_LABELS,
        deriveReviewQueues,
        fetchReviewWorkspace,
        groupSubmissionsByProblem,
        saveProblemDebrief,
        type ProblemDebrief,
        type ProblemLogItem,
        type SubmissionWithPace,
    } from "#lib/debrief.js";

    let {
        supabase,
        userId,
    }: {
        supabase: SupabaseClient<Database>;
        userId: string;
    } = $props();

    let loading = $state(true);
    let errorMsg = $state<string | null>(null);
    let submissions = $state<SubmissionWithPace[]>([]);
    let debriefs = $state<ProblemDebrief[]>([]);
    let extraProblems = $state<Map<number, ProblemLogItem["problem"]>>(new Map());
    let activeTab = $state<"debrief" | "resolve">("debrief");
    let tabInitialized = $state(false);
    let deckIndex = $state(0);
    let startingSession = $state(false);
    let busyProblemId = $state<number | null>(null);

    let items = $derived(groupSubmissionsByProblem(submissions, debriefs, extraProblems));
    let queues = $derived(deriveReviewQueues(items));
    let clampedDeckIndex = $derived(
        queues.needsDebrief.length === 0
            ? 0
            : Math.min(deckIndex, queues.needsDebrief.length - 1),
    );
    let activeCard = $derived<ProblemLogItem | null>(
        queues.needsDebrief[clampedDeckIndex] ?? null,
    );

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
            if (!tabInitialized) {
                tabInitialized = true;
                activeTab =
                    ws.queues.needsDebrief.length > 0
                        ? "debrief"
                        : "resolve";
            }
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

    async function dismissDebriefCard(item: ProblemLogItem) {
        if (busyProblemId != null) return;
        busyProblemId = item.canonicalId;
        try {
            const saved = await saveProblemDebrief(supabase, userId, {
                problemId: item.canonicalId,
                bottleneck: item.debrief?.bottleneck ?? null,
                takeaway: item.debrief?.takeaway ?? null,
                requeueAfter: item.debrief?.requeue_after ?? null,
                requeueReason: item.debrief?.requeue_reason ?? null,
                markDebriefed: true,
            });
            mergeSavedDebrief(saved);
        } catch (e) {
            toasts.error((e as Error).message || "Could not dismiss item.");
        } finally {
            busyProblemId = null;
        }
    }

    async function removeFromQueue(item: ProblemLogItem) {
        if (busyProblemId != null) return;
        busyProblemId = item.canonicalId;
        try {
            const saved = await saveProblemDebrief(supabase, userId, {
                problemId: item.canonicalId,
                bottleneck: item.debrief?.bottleneck ?? null,
                takeaway: item.debrief?.takeaway ?? null,
                requeueAfter: null,
                requeueReason: null,
                markDebriefed: false,
            });
            mergeSavedDebrief(saved);
        } catch (e) {
            toasts.error((e as Error).message || "Could not update queue.");
        } finally {
            busyProblemId = null;
        }
    }

    async function startBlindResolve(
        targetItems: ProblemLogItem[],
        mode: "practice" | "timed",
        customName?: string,
    ) {
        if (startingSession || targetItems.length === 0) return;
        startingSession = true;
        try {
            if (mode === "practice") {
                if (targetItems.length === 1) {
                    await goto(resolve(`practice?retry=${targetItems[0]!.problem.id}`));
                } else {
                    const problemIds = targetItems.map((item) => item.problem.id);
                    writePracticeHandoff({
                        name: customName ?? `Blind re-solve (${problemIds.length})`,
                        settings: {
                            ...defaultPracticeSettings(),
                            problemIds,
                            targetPaceMode: "auto",
                        },
                        reviewProblemIds: problemIds,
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
            startingSession = false;
        }
    }

    function relativeDueLabel(iso: string | null | undefined): string {
        if (!iso) return "";
        const diffMs = new Date(iso).getTime() - Date.now();
        const days = Math.round(diffMs / 86_400_000);
        if (diffMs <= 0) {
            const overdue = Math.abs(days);
            return overdue <= 0 ? "Due today" : `Due ${overdue}d ago`;
        }
        return days <= 1 ? "In 1 day" : `In ${days} days`;
    }

    function handleDeckKeydown(event: KeyboardEvent) {
        if (activeTab !== "debrief" || queues.needsDebrief.length <= 1) return;
        const target = event.target as HTMLElement | null;
        if (
            target &&
            (target.tagName === "INPUT" ||
                target.tagName === "TEXTAREA" ||
                target.isContentEditable)
        ) {
            return;
        }
        if (event.key === "ArrowLeft" && clampedDeckIndex > 0) {
            event.preventDefault();
            deckIndex = clampedDeckIndex - 1;
        } else if (event.key === "ArrowRight" && clampedDeckIndex < queues.needsDebrief.length - 1) {
            event.preventDefault();
            deckIndex = clampedDeckIndex + 1;
        }
    }
</script>

<svelte:window onkeydown={handleDeckKeydown} />

<div class="space-y-6">
    <!-- Mode switcher -->
    <div class="flex flex-wrap items-center justify-between gap-3">
        <div
            class="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-surface-container-low p-1"
            role="tablist"
            aria-label="Review workflow"
        >
            <button
                type="button"
                role="tab"
                aria-selected={activeTab === "debrief"}
                onclick={() => (activeTab = "debrief")}
                class={cn(
                    "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                    activeTab === "debrief"
                        ? "bg-surface-container-lowest text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                )}
            >
                <span>Needs debrief</span>
                <span class="rounded-full bg-surface-container px-1.5 py-0.5 font-mono text-[11px] tabular-nums">
                    {queues.needsDebrief.length}
                </span>
            </button>
            <button
                type="button"
                role="tab"
                aria-selected={activeTab === "resolve"}
                onclick={() => (activeTab = "resolve")}
                class={cn(
                    "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                    activeTab === "resolve"
                        ? "bg-surface-container-lowest text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                )}
            >
                <span>Re-solve queue</span>
                <span class="rounded-full bg-surface-container px-1.5 py-0.5 font-mono text-[11px] tabular-nums">
                    {queues.dueResolve.length}
                </span>
            </button>
        </div>

        <a
            href={resolve("history")}
            class="type-secondary text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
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
            <Button variant="ghost" size="sm" class="mt-2" onclick={() => void load()}>
                Retry
            </Button>
        </div>
    {:else if activeTab === "debrief"}
        {#if !activeCard}
            <div class="flex flex-col items-center gap-3 rounded-xl border border-border/60 bg-surface-container-lowest px-6 py-12 text-center">
                <Icon name="task_alt" class="text-correct" fontsize={28} />
                <h2 class="type-section-title text-foreground">All caught up</h2>
                <div class="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {#if queues.dueResolve.length > 0}
                        <Button onclick={() => (activeTab = "resolve")}>
                            Re-solve ({queues.dueResolve.length})
                        </Button>
                    {:else}
                        <Button href="/practice">Practice</Button>
                    {/if}
                </div>
            </div>
        {:else}
            {@const latest = activeCard.latestSubmission}
            {@const cls = activeCard.latestClassification}
            <div class="flex flex-col gap-4 animate-fade-in">
                <!-- Deck navigation header -->
                <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-surface-container-lowest px-4 py-3">
                    <div class="flex flex-wrap items-center gap-2 min-w-0">
                        <span class="font-mono text-xs text-muted-foreground tabular-nums">
                            {clampedDeckIndex + 1} / {queues.needsDebrief.length}
                        </span>
                        <span class="font-semibold text-sm text-foreground truncate">
                            {problemLabel(activeCard.problem)}
                        </span>
                        {#if activeCard.problem.topic}
                            <span class="rounded-full border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                                {topicLabel(activeCard.problem.topic)}
                            </span>
                        {/if}
                        {#if latest}
                            <StatusTag status={submissionOutcome(latest)} size="sm" />
                        {/if}
                        {#if latest?.elapsed_ms != null && cls}
                            <span class="font-mono text-xs text-muted-foreground tabular-nums">
                                {formatElapsed(latest.elapsed_ms)} / {formatPaceDuration(cls.targetSeconds)}
                            </span>
                        {/if}
                    </div>
                    <div class="flex items-center gap-1 shrink-0">
                        <Button
                            variant="ghost"
                            size="xs"
                            disabled={busyProblemId === activeCard.canonicalId}
                            onclick={() => void dismissDebriefCard(activeCard)}
                        >
                            Skip debrief
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={clampedDeckIndex === 0}
                            onclick={() => (deckIndex = clampedDeckIndex - 1)}
                            aria-label="Previous problem"
                            title="Previous (←)"
                        >
                            <Icon name="chevron_left" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={clampedDeckIndex >= queues.needsDebrief.length - 1}
                            onclick={() => (deckIndex = clampedDeckIndex + 1)}
                            aria-label="Next problem"
                            title="Next (→)"
                        >
                            <Icon name="chevron_right" />
                        </Button>
                    </div>
                </div>

                <!-- Problem statement + recorded attempt + solution -->
                <div class="flex flex-col gap-5 rounded-xl border border-border/60 bg-surface-container-lowest p-4 sm:p-6">
                    <MathStatement
                        text={formatProblemText(
                            activeCard.problem.statement ?? "",
                            isMultipleChoice(activeCard.problem.choices),
                        )}
                        class="type-problem w-full text-left font-serif text-foreground"
                    />

                    {#if latest}
                        <div class="border-t border-border/50 pt-4">
                            <ProblemAnswer
                                choices={activeCard.problem.choices}
                                answerIndex={activeCard.problem.answer_index}
                                responseKind={activeCard.problem.response_kind}
                                answerStatus={activeCard.problem.answer_status}
                                answer={latest.answer ?? ""}
                                selectedChoice={latest.selected_choice}
                                showAnswerState={true}
                                disabled={true}
                                gradedResponse={{
                                    selectedChoice: latest.selected_choice,
                                    answer: latest.answer ?? "",
                                }}
                            />
                        </div>
                    {/if}

                    {#if activeCard.problem.official_solutions && activeCard.problem.official_solutions.length > 0}
                        <div class="border-t border-border/50 pt-4">
                            {#key activeCard.canonicalId}
                                <ProblemSolution
                                    solutions={activeCard.problem.official_solutions}
                                    defaultOpen={latest?.is_correct === false}
                                />
                            {/key}
                        </div>
                    {/if}
                </div>

                <!-- 10-second Debrief Card -->
                <ProblemDebriefCard
                    {supabase}
                    {userId}
                    problem={activeCard.problem}
                    attempt={latest
                        ? {
                              isCorrect: latest.is_correct,
                              skipped: latest.skipped,
                              elapsedMs: latest.elapsed_ms,
                              hintsUsed: latest.hints_used ?? 0,
                              targetMs: latest.target_ms ?? null,
                          }
                        : null}
                    debrief={activeCard.debrief}
                    saveLabel={queues.needsDebrief.length > 1 ? "Save & next" : "Save debrief"}
                    onsaved={(saved) => {
                        mergeSavedDebrief(saved);
                    }}
                />
            </div>
        {/if}
    {:else}
        <!-- Re-solve Queue tab -->
        <div class="space-y-8 animate-fade-in">
            <section class="space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h2 class="type-section-title text-foreground">Due now</h2>
                        <p class="mt-0.5 type-caption text-muted-foreground">
                            Clears automatically on a cold, on-pace solve.
                        </p>
                    </div>
                    {#if queues.dueResolve.length > 0}
                        <div class="flex flex-wrap items-center gap-2">
                            <Button
                                variant="primary"
                                disabled={startingSession}
                                onclick={() => void startBlindResolve(queues.dueResolve, "practice")}
                            >
                                {startingSession
                                    ? "Starting…"
                                    : `Re-solve (${queues.dueResolve.length})`}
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
                    <div class="rounded-xl border border-border/60 bg-surface-container-lowest px-6 py-10 text-center">
                        <h3 class="type-body font-medium text-foreground">Nothing due</h3>
                        {#if queues.upcomingResolve.length > 0}
                            <p class="mt-1 type-secondary text-muted-foreground">
                                {queues.upcomingResolve.length} cooling down below.
                            </p>
                        {/if}
                    </div>
                {:else}
                    <div class="divide-y divide-border border-y border-border">
                        {#each queues.dueResolve as item (item.canonicalId)}
                            {@const reason = item.debrief?.requeue_reason}
                            {@const latest = item.latestSubmission}
                            {@const targetSec = item.latestClassification?.targetSeconds ?? resolveTargetPace(item.problem).seconds}
                            <div class="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6">
                                <div class="min-w-0 space-y-1">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="type-body font-medium text-foreground">
                                            {problemLabel(item.problem)}
                                        </span>
                                        {#if reason}
                                            <span class="rounded bg-unsure-container/70 px-1.5 py-0.5 text-[11px] font-medium text-on-unsure-container">
                                                {REQUEUE_REASON_LABELS[reason]}
                                            </span>
                                        {/if}
                                        {#if item.debrief?.bottleneck}
                                            <span class="rounded bg-surface-container px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                                {BOTTLENECK_LABELS[item.debrief.bottleneck]}
                                            </span>
                                        {/if}
                                    </div>
                                    <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 type-caption text-muted-foreground">
                                        <span>{relativeDueLabel(item.debrief?.requeue_after)}</span>
                                        {#if item.problem.topic}
                                            <span>{topicLabel(item.problem.topic)}</span>
                                        {/if}
                                        {#if latest?.elapsed_ms != null}
                                            <span class="font-mono">
                                                Last: {formatElapsed(latest.elapsed_ms)} / {formatPaceDuration(targetSec)}
                                            </span>
                                        {/if}
                                    </div>
                                </div>
                                <div class="flex items-center gap-2 shrink-0">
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
                                        onclick={() => void removeFromQueue(item)}
                                    >
                                        Remove
                                    </Button>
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
                            {@const reason = item.debrief?.requeue_reason}
                            <div class="grid gap-3 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6">
                                <div class="min-w-0">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <span class="type-body text-foreground">
                                            {problemLabel(item.problem)}
                                        </span>
                                        {#if reason}
                                            <span class="rounded bg-surface-container px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                                {REQUEUE_REASON_LABELS[reason]}
                                            </span>
                                        {/if}
                                        <span class="font-mono text-xs text-muted-foreground">
                                            {relativeDueLabel(item.debrief?.requeue_after)}
                                        </span>
                                    </div>
                                </div>
                                <div class="flex items-center gap-2 shrink-0">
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
                                        onclick={() => void removeFromQueue(item)}
                                    >
                                        Remove
                                    </Button>
                                </div>
                            </div>
                        {/each}
                    </div>
                </section>
            {/if}
        </div>
    {/if}
</div>
