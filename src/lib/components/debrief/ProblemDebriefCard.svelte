<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import type { ProblemRow } from "#lib/library.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { formatPaceDuration } from "#lib/pacing.js";
    import { setProblemMastery, type Mastery } from "#lib/progress.js";
    import { cn, formatElapsed } from "#lib/utils.js";
    import {
        BOTTLENECK_OPTIONS,
        REQUEUE_PRESET_DAYS,
        canonicalProblemId,
        classifyAttempt,
        masteryFromBottleneck,
        requeueDateFromDays,
        saveProblemDebrief,
        type Bottleneck,
        type DebriefAttempt,
        type ProblemDebrief,
        type RequeueReason,
    } from "#lib/debrief.js";

    let {
        supabase,
        userId,
        problem,
        attempt = null,
        debrief = null,
        compact = false,
        saveLabel = "Save",
        onsaved,
        onmasterysync,
        class: className = "",
    }: {
        supabase: SupabaseClient<Database>;
        userId: string;
        problem: ProblemRow;
        attempt?: DebriefAttempt | null;
        debrief?: ProblemDebrief | null;
        compact?: boolean;
        saveLabel?: string;
        onsaved?: (saved: ProblemDebrief) => void;
        onmasterysync?: (mastery: Mastery) => void;
        class?: string;
    } = $props();

    let classification = $derived(
        attempt ? classifyAttempt(attempt, problem) : null,
    );

    function initialRequeueDays(
        existing: ProblemDebrief | null,
        cls: ReturnType<typeof classifyAttempt> | null,
    ): number | null {
        if (existing?.requeue_after) {
            const diffDays = Math.ceil(
                (new Date(existing.requeue_after).getTime() - Date.now()) / 86_400_000,
            );
            if (diffDays <= 0) return 0;
            return REQUEUE_PRESET_DAYS.reduce((best, d) =>
                Math.abs(d - diffDays) < Math.abs(best - diffDays) ? d : best,
            );
        }
        if (existing?.last_debriefed_at && !cls?.needsAttention) return null;
        return cls?.suggestedRequeueDays ?? null;
    }

    let selectedBottleneck = $state<Bottleneck | null>(null);
    let takeaway = $state("");
    let requeueDays = $state<number | null>(null);
    let requeueTouched = $state(false);
    let saving = $state(false);
    let savedFlash = $state(false);
    let errorMsg = $state<string | null>(null);

    let seedKey = $derived(
        `${canonicalProblemId(problem)}:${debrief?.updated_at ?? "none"}:${attempt?.elapsedMs ?? "na"}:${attempt?.isCorrect ?? "na"}:${attempt?.skipped ?? "na"}`,
    );
    let lastSeedKey = "";
    $effect(() => {
        const key = seedKey;
        if (key === lastSeedKey) return;
        lastSeedKey = key;
        selectedBottleneck = debrief?.bottleneck ?? classification?.suggestedBottleneck ?? null;
        takeaway = debrief?.takeaway ?? "";
        requeueDays = initialRequeueDays(debrief, classification);
        requeueTouched = false;
        savedFlash = false;
        errorMsg = null;
    });

    function toggleBottleneck(value: Bottleneck) {
        selectedBottleneck = selectedBottleneck === value ? null : value;
        savedFlash = false;
    }

    async function handleSave() {
        if (saving) return;
        saving = true;
        errorMsg = null;
        try {
            const requeueAfter =
                requeueDays == null
                    ? null
                    : !requeueTouched && debrief?.requeue_after
                      ? debrief.requeue_after
                      : requeueDays === 0 && debrief?.requeue_after
                        ? debrief.requeue_after
                        : requeueDateFromDays(requeueDays);
            const requeueReason: RequeueReason | null = requeueAfter
                ? (classification?.defaultReason ?? debrief?.requeue_reason ?? "manual")
                : null;

            const cid = canonicalProblemId(problem);
            const saved = await saveProblemDebrief(supabase, userId, {
                problemId: cid,
                bottleneck: selectedBottleneck,
                takeaway,
                requeueAfter,
                requeueReason,
                markDebriefed: true,
            });
            // Keep mastery aligned with the chosen bottleneck so the user is never
            // asked both "How familiar?" and debrief on the same problem.
            const syncedMastery = masteryFromBottleneck(selectedBottleneck);
            if (syncedMastery) {
                void setProblemMastery(supabase, cid, syncedMastery)
                    .then(() => onmasterysync?.(syncedMastery))
                    .catch(() => undefined);
            }
            savedFlash = true;
            onsaved?.(saved);
        } catch (e) {
            errorMsg = (e as Error).message || "Failed to save";
        } finally {
            saving = false;
        }
    }
</script>

<div
    class={cn(
        "flex flex-col gap-3 rounded-lg border border-border bg-surface-container-lowest shadow-xs",
        compact ? "p-3.5" : "p-4",
        className,
    )}
>
    {#if classification || savedFlash}
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="flex flex-wrap items-center gap-1.5">
                {#if classification}
                    {#if classification.isMissed}
                        <span class="rounded bg-error-container px-1.5 py-0.5 text-[11px] font-medium text-on-error-container">
                            Missed
                        </span>
                    {:else if classification.isSkipped}
                        <span class="rounded bg-unsure-container px-1.5 py-0.5 text-[11px] font-medium text-on-unsure-container">
                            Skipped
                        </span>
                    {/if}
                    {#if classification.isSlow && attempt?.elapsedMs != null}
                        <span class="inline-flex items-center gap-1 rounded bg-unsure-container px-1.5 py-0.5 text-[11px] font-medium text-on-unsure-container">
                            <Icon name="schedule" fontsize={12} />
                            {formatElapsed(attempt.elapsedMs)} / {formatPaceDuration(classification.targetSeconds)}
                        </span>
                    {:else if !classification.needsAttention && attempt?.elapsedMs != null}
                        <span class="rounded bg-correct-container px-1.5 py-0.5 text-[11px] font-medium text-on-correct-container">
                            {formatElapsed(attempt.elapsedMs)} / {formatPaceDuration(classification.targetSeconds)}
                        </span>
                    {/if}
                    {#if classification.isHinted}
                        <span class="rounded bg-surface-container px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                            {classification.hintsUsed} {classification.hintsUsed === 1 ? "hint" : "hints"}
                        </span>
                    {/if}
                {/if}
            </div>
            {#if savedFlash}
                <span class="inline-flex items-center gap-1 text-xs font-medium text-correct">
                    <Icon name="task_alt" fontsize={14} />
                    Saved
                </span>
            {/if}
        </div>
    {/if}

    <div class="flex flex-wrap gap-1.5" role="group" aria-label="Bottleneck">
        {#each BOTTLENECK_OPTIONS as opt (opt.value)}
            {const active = $derived(selectedBottleneck === opt.value)}
            <button
                type="button"
                title={opt.hint}
                aria-pressed={active}
                onclick={() => toggleBottleneck(opt.value)}
                class={cn(
                    "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                    active
                        ? "border-primary/35 bg-primary-soft text-primary-soft-foreground"
                        : "border-border bg-surface-container-low/70 text-muted-foreground hover:border-input hover:text-foreground",
                )}
            >
                {opt.label}
            </button>
        {/each}
    </div>

    <Input
        type="text"
        bind:value={takeaway}
        aria-label="Takeaway note"
        placeholder="Trigger → idea"
        onkeydown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSave();
            }
        }}
    />

    <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-xs text-muted-foreground">Re-solve</span>
            <div class="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-surface-container-low p-0.5">
                <button
                    type="button"
                    onclick={() => { requeueDays = null; requeueTouched = true; savedFlash = false; }}
                    class={cn(
                        "rounded-sm px-2 py-0.5 text-xs font-medium transition-colors",
                        requeueDays === null
                            ? "bg-primary-soft text-primary-soft-foreground"
                            : "text-muted-foreground hover:text-foreground",
                    )}
                >
                    Off
                </button>
                {#each REQUEUE_PRESET_DAYS as days (days)}
                    <button
                        type="button"
                        onclick={() => { requeueDays = days; requeueTouched = true; savedFlash = false; }}
                        class={cn(
                            "rounded-sm px-2 py-0.5 font-mono text-xs font-medium transition-colors",
                            requeueDays === days
                                ? "bg-primary-soft text-primary-soft-foreground"
                                : "text-muted-foreground hover:text-foreground",
                        )}
                    >
                        {days}d
                    </button>
                {/each}
            </div>
        </div>

        <Button
            size="sm"
            variant="primary"
            disabled={saving}
            onclick={() => void handleSave()}
        >
            {saving ? "Saving…" : saveLabel}
        </Button>
    </div>

    {#if errorMsg}
        <p class="text-xs text-destructive" role="alert">{errorMsg}</p>
    {/if}
</div>
