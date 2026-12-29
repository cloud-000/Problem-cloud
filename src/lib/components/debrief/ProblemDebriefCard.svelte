<script lang="ts">
    import { untrack } from "svelte";
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import type { ProblemRow } from "#lib/library.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { formatPaceDuration } from "#lib/pacing.js";
    import { cn, formatElapsed } from "#lib/utils.js";
    import {
        BOTTLENECK_OPTIONS,
        DEFAULT_REQUEUE_DAYS,
        REQUEUE_PRESET_DAYS,
        canonicalProblemId,
        classifyAttempt,
        requeueDateFromDays,
        saveDebriefNotes,
        saveProblemDebrief,
        type Bottleneck,
        type DebriefAttempt,
        type ProblemDebrief,
        type RequeueReason,
    } from "#lib/debrief.js";
    import { createDebriefAutosave, type DebriefSaveStatus } from "./debrief-autosave.js";

    type DebriefDraft = {
        bottleneck: Bottleneck | null;
        takeaway: string;
        requeueAfter: string | null;
        requeueReason: RequeueReason | null;
    };

    let {
        supabase = undefined,
        userId = undefined,
        problem,
        attempt = null,
        debrief = null,
        compact = false,
        showSchedule = true,
        showOutcome = true,
        autofocus = false,
        advanceLabel = undefined,
        onadvance = undefined,
        onsaved,
        saveNotes = undefined,
        class: className = "",
    }: {
        supabase?: SupabaseClient<Database>;
        userId?: string;
        problem: ProblemRow;
        attempt?: DebriefAttempt | null;
        debrief?: ProblemDebrief | null;
        compact?: boolean;
        /** Hide the schedule picker when an outer bar (e.g. PostAnswerBar) already owns it. */
        showSchedule?: boolean;
        /** Hide outcome/pace pills when an outer bar (e.g. PostAnswerBar) already displays them. */
        showOutcome?: boolean;
        /** Focus the note input on mount or problem change. */
        autofocus?: boolean;
        /** Optional stepper action (e.g. TestResults debrief mode) that flushes pending edits and advances. */
        advanceLabel?: string;
        onadvance?: () => void;
        onsaved?: (saved: ProblemDebrief) => void;
        /** Optional custom notes saver (used by PracticeView for both online and offline v2). */
        saveNotes?: (input: { bottleneck: Bottleneck | null; takeaway: string | null }) => Promise<ProblemDebrief>;
        class?: string;
    } = $props();

    let problemCid = $derived(canonicalProblemId(problem));
    let classification = $derived(attempt ? classifyAttempt(attempt, problem) : null);

    function initialRequeueDays(existing: ProblemDebrief | null): number | null {
        if (existing?.requeue_after) {
            const diffDays = Math.ceil((new Date(existing.requeue_after).getTime() - Date.now()) / 86_400_000);
            if (diffDays <= 0) return 0;
            return REQUEUE_PRESET_DAYS.reduce((best, d) =>
                Math.abs(d - diffDays) < Math.abs(best - diffDays) ? d : best,
            );
        }
        return null;
    }

    let inputEl = $state<HTMLInputElement | null>(null);
    let selectedBottleneck = $state<Bottleneck | null>(null);
    let takeaway = $state("");
    let requeueDays = $state<number | null>(null);
    let requeueAfter = $state<string | null>(null);
    let requeueReason = $state<RequeueReason | null>(null);
    let tagsExpanded = $state(false);
    let saveStatus = $state<DebriefSaveStatus>("idle");
    let errorMsg = $state<string | null>(null);
    let advancing = $state(false);

    let autosave: ReturnType<typeof createDebriefAutosave<DebriefDraft>> | null = null;
    let lastSelfSavedAt: string | null = null;
    let activeCid: number | null = null;

    function buildDraft(includeSchedule = showSchedule): DebriefDraft {
        return {
            bottleneck: selectedBottleneck,
            takeaway: takeaway.trim(),
            requeueAfter: includeSchedule ? requeueAfter : null,
            requeueReason: includeSchedule ? requeueReason : null,
        };
    }

    // Re-seed and attach a fresh autosave controller whenever we switch problems.
    // Cleaning up the previous effect flushes any unsaved edits for the old problem.
    // Everything except `problemCid` is read inside `untrack` so editing local
    // `$state` fields never re-triggers seeding and wipes the user's input.
    $effect(() => {
        const cid = problemCid;

        const writer = untrack(() => {
            const initialDebrief = debrief;
            const includeSchedule = showSchedule;
            const initialBottleneck = initialDebrief?.bottleneck ?? null;
            const initialTakeaway = initialDebrief?.takeaway ?? "";
            const initialAfter = initialDebrief?.requeue_after ?? null;
            const initialReason = initialDebrief?.requeue_reason ?? null;

            activeCid = cid;
            lastSelfSavedAt = initialDebrief?.updated_at ?? null;
            selectedBottleneck = initialBottleneck;
            takeaway = initialTakeaway;
            requeueDays = initialRequeueDays(initialDebrief);
            requeueAfter = initialAfter;
            requeueReason = initialReason;
            tagsExpanded = false;
            saveStatus = "idle";
            errorMsg = null;

            const w = createDebriefAutosave<DebriefDraft>({
                initial: {
                    bottleneck: initialBottleneck,
                    takeaway: initialTakeaway.trim(),
                    requeueAfter: includeSchedule ? initialAfter : null,
                    requeueReason: includeSchedule ? initialReason : null,
                },
                delayMs: 1000,
                write: async (draft) => {
                    const saved =
                        !includeSchedule && saveNotes
                            ? await saveNotes({
                                  bottleneck: draft.bottleneck,
                                  takeaway: draft.takeaway,
                              })
                            : !includeSchedule
                              ? await saveDebriefNotes(supabase!, userId!, {
                                    problemId: cid,
                                    bottleneck: draft.bottleneck,
                                    takeaway: draft.takeaway,
                                })
                              : await saveProblemDebrief(supabase!, userId!, {
                                    problemId: cid,
                                    bottleneck: draft.bottleneck,
                                    takeaway: draft.takeaway,
                                    requeueAfter: draft.requeueAfter,
                                    requeueReason: draft.requeueReason,
                                    markDebriefed: true,
                                });
                    if (activeCid === cid) {
                        lastSelfSavedAt = saved.updated_at;
                    }
                    onsaved?.(saved);
                },
                onStatus: (status, err) => {
                    if (activeCid !== cid) return;
                    saveStatus = status;
                    errorMsg = err;
                },
            });

            autosave = w;
            return w;
        });

        return () => {
            writer.dispose();
            if (autosave === writer) {
                autosave = null;
            }
        };
    });

    // Keep local state in sync if the parent updates `debrief` externally (e.g.
    // loading async after mount, or toggling Re-solve in PostAnswerBar), while
    // ignoring echoes from our own saves so `Saved` stays calm and never resets.
    $effect(() => {
        const external = debrief;
        const updatedAt = external?.updated_at ?? null;
        const externalRequeue = external?.requeue_after ?? null;
        const externalReason = external?.requeue_reason ?? null;

        untrack(() => {
            if (!autosave || activeCid !== problemCid) return;
            if (updatedAt && updatedAt === lastSelfSavedAt) return;
            if (!external) return;

            if (!autosave.isDirty()) {
                selectedBottleneck = external.bottleneck ?? null;
                takeaway = external.takeaway ?? "";
                requeueDays = initialRequeueDays(external);
                requeueAfter = externalRequeue;
                requeueReason = externalReason;
                lastSelfSavedAt = updatedAt;
                autosave.syncExternal(buildDraft());
            } else if (!showSchedule) {
                requeueDays = initialRequeueDays(external);
                requeueAfter = externalRequeue;
                requeueReason = externalReason;
            }
        });
    });

    $effect(() => {
        if (!autofocus || !inputEl) return;
        const el = inputEl;
        const _cid = problemCid;
        void _cid;
        const raf = requestAnimationFrame(() => {
            el.focus({ preventScroll: true });
        });
        return () => cancelAnimationFrame(raf);
    });

    function handleTakeawayInput() {
        autosave?.update(buildDraft());
    }

    function toggleBottleneck(value: Bottleneck) {
        selectedBottleneck = selectedBottleneck === value ? null : value;
        autosave?.update(buildDraft(), { delayMs: 250 });
    }

    function selectSchedule(days: number | null) {
        requeueDays = days;
        if (days == null) {
            requeueAfter = null;
            requeueReason = null;
        } else {
            requeueAfter = requeueDateFromDays(days);
            requeueReason = classification?.defaultReason ?? debrief?.requeue_reason ?? "manual";
        }
        autosave?.update(buildDraft(), { delayMs: 250 });
    }

    function flushNow() {
        void autosave?.flush();
    }

    async function handleAdvance() {
        if (advancing || !onadvance) return;
        advancing = true;
        try {
            const ok = autosave ? await autosave.flush() : true;
            if (ok) {
                onadvance();
            }
        } finally {
            advancing = false;
        }
    }

    let showOutcomeHeader = $derived(showOutcome && Boolean(classification));
    let showTags = $derived(tagsExpanded || selectedBottleneck !== null || Boolean(classification?.needsAttention));
</script>

{#snippet saveIndicator()}
    <span class="inline-flex min-h-4 shrink-0 items-center gap-1 text-[11px] font-medium" aria-live="polite">
        {#if saveStatus === "saving"}
            <span class="text-muted-foreground">Saving…</span>
        {:else if saveStatus === "saved"}
            <span class="inline-flex items-center gap-0.5 text-correct">
                <Icon name="check" fontsize={13} />
                <span>Saved</span>
            </span>
        {:else if saveStatus === "error"}
            <span class="text-destructive">Not saved</span>
        {/if}
    </span>
{/snippet}

<div
    class={cn(
        "flex flex-col rounded-lg border border-border bg-surface-container-lowest shadow-xs",
        compact ? "gap-2.5 p-3" : "gap-3 p-3.5",
        className,
    )}
>
    {#if showOutcomeHeader && classification}
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="flex flex-wrap items-center gap-1.5">
                {#if classification.isMissed}
                    <span
                        class="rounded bg-error-container px-1.5 py-0.5 text-[11px] font-medium text-on-error-container"
                    >
                        Missed
                    </span>
                {:else if classification.isSkipped}
                    <span
                        class="rounded bg-unsure-container px-1.5 py-0.5 text-[11px] font-medium text-on-unsure-container"
                    >
                        Skipped
                    </span>
                {/if}
                {#if classification.isSlow && attempt?.elapsedMs != null}
                    <span
                        class="inline-flex items-center gap-1 rounded bg-unsure-container px-1.5 py-0.5 text-[11px] font-medium text-on-unsure-container"
                    >
                        <Icon name="schedule" fontsize={12} />
                        {formatElapsed(attempt.elapsedMs)} / {formatPaceDuration(classification.targetSeconds)}
                    </span>
                {:else if !classification.needsAttention && attempt?.elapsedMs != null}
                    <span
                        class="rounded bg-correct-container px-1.5 py-0.5 text-[11px] font-medium text-on-correct-container"
                    >
                        {formatElapsed(attempt.elapsedMs)} / {formatPaceDuration(classification.targetSeconds)}
                    </span>
                {/if}
                {#if classification.isHinted}
                    <span
                        class="rounded bg-surface-container px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground"
                    >
                        {classification.hintsUsed}
                        {classification.hintsUsed === 1 ? "hint" : "hints"}
                    </span>
                {/if}
            </div>
            {@render saveIndicator()}
        </div>
    {/if}

    <Input
        bind:ref={inputEl}
        type="text"
        bind:value={takeaway}
        aria-label="Takeaway note"
        placeholder="Key takeaway or trick to remember…"
        oninput={handleTakeawayInput}
        onblur={flushNow}
        onkeydown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (onadvance) {
                    void handleAdvance();
                } else {
                    flushNow();
                }
            } else if (e.key === "Escape") {
                inputEl?.blur();
            }
        }}
    />

    {#if showTags}
        <div class="flex flex-col gap-1.5">
            <div class="flex items-center justify-between gap-2">
                <span class="text-[11px] font-medium text-muted-foreground">What got in the way?</span>
                {#if !showOutcomeHeader}
                    {@render saveIndicator()}
                {/if}
            </div>
            <div class="flex flex-wrap gap-1.5" role="group" aria-label="What got in the way?">
                {#each BOTTLENECK_OPTIONS as opt (opt.value)}
                    {const active = $derived(selectedBottleneck === opt.value)}
                    <button
                        type="button"
                        title={opt.hint}
                        aria-pressed={active}
                        onclick={() => toggleBottleneck(opt.value)}
                        class={cn(
                            "select-none rounded-md border px-2 py-0.5 text-xs font-medium transition-colors",
                            active
                                ? "border-primary/35 bg-primary-soft text-primary-soft-foreground"
                                : "border-border bg-surface-container-low/60 text-muted-foreground hover:border-input hover:text-foreground",
                        )}
                    >
                        {opt.label}
                    </button>
                {/each}
            </div>
        </div>
    {:else}
        <div class="flex items-center justify-between gap-2">
            <button
                type="button"
                onclick={() => (tagsExpanded = true)}
                class="-ml-1.5 inline-flex select-none items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
                <Icon name="add" fontsize={14} />
                <span>Tag reason</span>
            </button>
            {#if !showOutcomeHeader}
                {@render saveIndicator()}
            {/if}
        </div>
    {/if}

    {#if showSchedule || onadvance}
        <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
            {#if showSchedule}
                <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-xs text-muted-foreground">Re-solve</span>
                    <div
                        class="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-surface-container-low p-0.5"
                    >
                        <button
                            type="button"
                            onclick={() => selectSchedule(null)}
                            class={cn(
                                "select-none rounded-sm px-2 py-0.5 text-xs font-medium transition-colors",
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
                                onclick={() => selectSchedule(days)}
                                class={cn(
                                    "select-none rounded-sm px-2 py-0.5 font-mono text-xs font-medium transition-colors",
                                    requeueDays === days
                                        ? "bg-primary-soft text-primary-soft-foreground"
                                        : "text-muted-foreground hover:text-foreground",
                                )}
                            >
                                {days}d
                            </button>
                        {/each}
                    </div>
                    {#if requeueDays === null && classification?.shouldSuggestRequeue}
                        <button
                            type="button"
                            onclick={() => selectSchedule(DEFAULT_REQUEUE_DAYS)}
                            class="text-xs font-medium text-unsure underline decoration-unsure/50 underline-offset-2 hover:text-foreground"
                        >
                            Slow — suggest {DEFAULT_REQUEUE_DAYS}d
                        </button>
                    {/if}
                </div>
            {:else}
                <span></span>
            {/if}

            {#if onadvance}
                <Button size="xs" variant="primary" disabled={advancing} onclick={() => void handleAdvance()}>
                    <span>{advancing ? "Saving…" : (advanceLabel ?? "Next")}</span>
                    <Icon name="arrow_forward" fontsize={14} />
                </Button>
            {/if}
        </div>
    {/if}

    {#if saveStatus === "error" && errorMsg}
        <div class="flex items-center justify-between gap-2 text-xs text-destructive" role="alert">
            <span>{errorMsg}</span>
            <button
                type="button"
                onclick={flushNow}
                class="shrink-0 font-medium underline underline-offset-2 hover:text-foreground"
            >
                Retry
            </button>
        </div>
    {/if}
</div>
