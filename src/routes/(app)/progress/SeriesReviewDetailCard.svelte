<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import { resolve } from "$app/paths";
    import type { Database } from "#lib/types/database.types.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { cn } from "#lib/utils.js";
    import { untrack } from "svelte";
    import { fly } from "svelte/transition";
    import { cubicOut } from "svelte/easing";
    import {
        BOTTLENECK_LABELS,
        DEFAULT_REQUEUE_DAYS,
        PROBLEM_STATUS_LABELS,
        REQUEUE_PRESET_DAYS,
        schedulePracticeRetry,
        setProblemBookmark,
        type ProblemDebrief,
    } from "#lib/debrief.js";
    import {
        reviewIsDue,
        seriesProblemStatus,
        type SeriesReviewProblem,
        type SeriesReviewTest,
    } from "#lib/series-review.js";

    interface Props {
        supabase: SupabaseClient<Database>;
        userId?: string;
        selected: { test: SeriesReviewTest; problem: SeriesReviewProblem };
        openingProblemId: number | null;
        onOpenProblem: (problemId: number) => void;
        onProblemDebriefChange: (saved: ProblemDebrief) => void;
        onClose: () => void;
        position?: { x: number; y: number };
    }

    let {
        supabase,
        userId,
        selected,
        openingProblemId,
        onOpenProblem,
        onProblemDebriefChange,
        onClose,
        position = $bindable({ x: 0, y: 0 }),
    }: Props = $props();

    let progress = $derived(selected.problem.progress);
    let debrief = $derived(selected.problem.debrief);
    let status = $derived(seriesProblemStatus(selected.problem));
    let isDue = $derived(reviewIsDue(debrief));
    let bookmarked = $derived(Boolean(debrief?.bookmarked));
    let saving = $state(false);

    let activeRequeueDays = $derived.by((): number | null => {
        const iso = debrief?.requeue_after;
        if (!iso) return null;
        const diffMs = Date.parse(iso) - Date.now();
        if (!Number.isFinite(diffMs)) return null;
        if (diffMs <= 0) return 0;
        const diffDays = Math.ceil(diffMs / 86_400_000);
        return REQUEUE_PRESET_DAYS.reduce((best, d) =>
            Math.abs(d - diffDays) < Math.abs(best - diffDays) ? d : best,
        );
    });

    function reviewTimingLabel(iso: string | null | undefined): string {
        if (!iso) return "Off";
        const diffMs = Date.parse(iso) - Date.now();
        if (!Number.isFinite(diffMs)) return "Off";
        if (diffMs <= 0) return "Due now";
        const days = Math.max(1, Math.ceil(diffMs / 86_400_000));
        return days === 1 ? "In 1d" : `In ${days}d`;
    }

    async function setSchedule(days: number | null) {
        if (!userId || saving) return;
        saving = true;
        try {
            const saved = await schedulePracticeRetry(
                supabase,
                userId,
                selected.problem.stateProblemId,
                days == null ? null : (debrief?.requeue_reason ?? "manual"),
                days ?? DEFAULT_REQUEUE_DAYS,
            );
            onProblemDebriefChange(saved);
        } catch (e) {
            toasts.error((e as Error).message || "Could not update review schedule.");
        } finally {
            saving = false;
        }
    }

    async function toggleBookmark() {
        if (!userId || saving) return;
        saving = true;
        try {
            const saved = await setProblemBookmark(supabase, userId, selected.problem.stateProblemId, !bookmarked);
            onProblemDebriefChange(saved);
        } catch (e) {
            toasts.error((e as Error).message || "Could not update bookmark.");
        } finally {
            saving = false;
        }
    }

    // Draggable functionality
    let cardElement = $state<HTMLDivElement | null>(null);
    let isDragging = $state(false);
    let dragStart = { x: 0, y: 0 };
    let initialPosition = { x: 0, y: 0 };
    let limits = {
        minX: -Infinity,
        maxX: Infinity,
        minY: -Infinity,
        maxY: Infinity,
    };

    function computeLimits() {
        if (!cardElement) return null;
        const rect = cardElement.getBoundingClientRect();
        const winWidth = window.innerWidth;
        const winHeight = window.innerHeight;

        const layoutLeft = rect.left - position.x;
        const layoutTop = rect.top - position.y;
        const minX = 8 - layoutLeft;
        const maxX = Math.max(minX, winWidth - 8 - layoutLeft - rect.width);
        const minY = 8 - layoutTop;
        const maxY = Math.max(minY, winHeight - 8 - layoutTop - rect.height);
        return { minX, maxX, minY, maxY };
    }

    function clampPositionToViewport() {
        const bounds = computeLimits();
        if (!bounds) return;
        const clampedX = Math.max(bounds.minX, Math.min(bounds.maxX, position.x));
        const clampedY = Math.max(bounds.minY, Math.min(bounds.maxY, position.y));
        if (clampedX !== position.x || clampedY !== position.y) {
            position = { x: clampedX, y: clampedY };
        }
    }

    function startDrag(e: MouseEvent | TouchEvent) {
        const target = e.target as HTMLElement;
        if (
            target.closest("button") ||
            target.closest("details") ||
            target.closest("a") ||
            target.closest("select") ||
            target.closest("input")
        ) {
            return;
        }

        isDragging = true;
        const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
        const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;

        dragStart = { x: clientX, y: clientY };
        initialPosition = { x: position.x, y: position.y };

        const bounds = computeLimits();
        if (bounds) limits = bounds;

        if (e.cancelable) {
            e.preventDefault();
        }

        window.addEventListener("mousemove", handleDrag);
        window.addEventListener("touchmove", handleDrag, { passive: false });
        window.addEventListener("mouseup", endDrag);
        window.addEventListener("touchend", endDrag);
        window.addEventListener("touchcancel", endDrag);
    }

    function handleDrag(e: MouseEvent | TouchEvent) {
        if (!isDragging) return;

        const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
        const clientY = "touches" in e ? e.touches[0].clientY : e.clientY;

        const deltaX = clientX - dragStart.x;
        const deltaY = clientY - dragStart.y;

        let newX = initialPosition.x + deltaX;
        let newY = initialPosition.y + deltaY;

        newX = Math.max(limits.minX, Math.min(limits.maxX, newX));
        newY = Math.max(limits.minY, Math.min(limits.maxY, newY));

        position = { x: newX, y: newY };
    }

    function endDrag() {
        isDragging = false;
        window.removeEventListener("mousemove", handleDrag);
        window.removeEventListener("touchmove", handleDrag);
        window.removeEventListener("mouseup", endDrag);
        window.removeEventListener("touchend", endDrag);
        window.removeEventListener("touchcancel", endDrag);
    }

    // Re-clamp dragged card on viewport resize and guarantee drag listeners are cleaned up on unmount.
    $effect(() => {
        window.addEventListener("resize", clampPositionToViewport);
        return () => {
            window.removeEventListener("resize", clampPositionToViewport);
            endDrag();
        };
    });

    $effect(() => {
        void selected.problem.id;
        void cardElement;
        untrack(() => {
            if (isDragging) return;
            if (position.x === 0 && position.y === 0) return;
            clampPositionToViewport();
        });
    });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    bind:this={cardElement}
    class="series-detail-card fixed bottom-24 md:bottom-20 right-4 sm:right-6 md:right-8 z-40 w-[calc(100%-2rem)] sm:w-[460px] rounded-2xl border border-primary/20 bg-surface-container-lowest/95 backdrop-blur-md p-5 shadow-2xl transition-colors duration-200 select-none touch-none"
    style="transform: translate({position.x}px, {position.y}px);"
    onmousedown={startDrag}
    ontouchstart={startDrag}
    transition:fly={{ y: 24, duration: 220, easing: cubicOut }}
    aria-live="polite"
>
    <div
        class="mx-auto w-12 h-1.5 rounded-full bg-border/80 mb-3 cursor-grab active:cursor-grabbing"
        aria-hidden="true"
    ></div>

    <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
            <h4 class="truncate font-semibold text-base text-foreground leading-snug">
                {selected.test.name} · #{selected.problem.n + 1}
            </h4>
            <p class="text-xs text-muted-foreground mt-0.5">
                {PROBLEM_STATUS_LABELS[status]}
                {#if isDue}
                    · <span class="text-primary-soft-foreground font-semibold">Re-solve due</span>
                {/if}
            </p>
        </div>
        <div class="flex items-center gap-1 shrink-0 -mr-1.5 -mt-1">
            {#if userId}
                <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={saving}
                    aria-pressed={bookmarked}
                    aria-label={bookmarked ? "Remove bookmark" : "Bookmark"}
                    title={bookmarked ? "Remove bookmark" : "Bookmark"}
                    class={cn(
                        "rounded-full text-muted-foreground hover:text-foreground",
                        bookmarked && "text-primary-soft-foreground",
                    )}
                    onclick={() => void toggleBookmark()}
                >
                    <Icon name="bookmark" fill={bookmarked} />
                </Button>
            {/if}
            <Button
                variant="ghost"
                size="icon-sm"
                class="text-muted-foreground hover:text-foreground rounded-full"
                onclick={onClose}
                aria-label="Close details"
            >
                <Icon name="close" />
            </Button>
        </div>
    </div>

    <div
        class="grid grid-cols-3 gap-3 text-center my-3.5 bg-surface-container-low/50 rounded-xl p-3 border border-border/40"
    >
        <div>
            <div class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Correct</div>
            <div class="mt-1 font-mono text-sm font-semibold text-foreground">
                {progress?.times_correct ?? 0}/{progress?.times_reviewed ?? 0}
            </div>
        </div>
        <div>
            <div class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Last result</div>
            <div class="mt-1 text-sm font-semibold text-foreground">
                {progress?.last_correct == null ? "—" : progress.last_correct ? "Correct" : "Incorrect"}
            </div>
        </div>
        <div>
            <div class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Re-solve</div>
            <div class="mt-1 text-sm font-semibold text-foreground">
                {reviewTimingLabel(debrief?.requeue_after)}
            </div>
        </div>
    </div>

    {#if debrief?.bottleneck || debrief?.takeaway}
        <div
            class="mb-3.5 flex flex-wrap items-center gap-1.5 rounded-lg border border-border/50 bg-surface-container-low/50 px-3 py-2 text-xs"
        >
            {#if debrief.bottleneck}
                <span class="rounded bg-surface-container px-1.5 py-0.5 font-medium text-foreground">
                    {BOTTLENECK_LABELS[debrief.bottleneck]}
                </span>
            {/if}
            {#if debrief.takeaway}
                <span class="min-w-0 text-foreground/90">{debrief.takeaway}</span>
            {/if}
        </div>
    {/if}

    {#if userId}
        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/40">
            <div
                class="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-surface-container-low p-0.5"
            >
                <button
                    type="button"
                    disabled={saving}
                    onclick={() => void setSchedule(null)}
                    class={cn(
                        "rounded-sm px-2 py-1 text-xs font-medium transition-colors",
                        activeRequeueDays === null
                            ? "bg-primary-soft text-primary-soft-foreground"
                            : "text-muted-foreground hover:text-foreground",
                    )}
                >
                    Off
                </button>
                {#if activeRequeueDays === 0}
                    <span
                        class="rounded-sm bg-primary-soft px-2 py-1 text-xs font-medium text-primary-soft-foreground"
                        title="Currently due for re-solve; pick a preset to snooze or Off to clear"
                    >
                        Due
                    </span>
                {/if}
                {#each REQUEUE_PRESET_DAYS as days (days)}
                    <button
                        type="button"
                        disabled={saving}
                        onclick={() => void setSchedule(days)}
                        class={cn(
                            "rounded-sm px-2 py-1 font-mono text-xs font-medium transition-colors",
                            activeRequeueDays === days
                                ? "bg-primary-soft text-primary-soft-foreground"
                                : "text-muted-foreground hover:text-foreground",
                        )}
                    >
                        {days}d
                    </button>
                {/each}
            </div>

            <div class="flex items-center gap-1.5">
                <Button variant="outline" size="sm" href={resolve(`practice?retry=${selected.problem.id}`)}>
                    Re-solve
                </Button>
                <Button
                    size="sm"
                    class="gap-1.5"
                    disabled={openingProblemId === selected.problem.id}
                    onclick={() => onOpenProblem(selected.problem.id)}
                    title="View problem & solution"
                >
                    <Icon
                        name={openingProblemId === selected.problem.id ? "progress_activity" : "open_in_new"}
                        class={openingProblemId === selected.problem.id ? "animate-spin" : undefined}
                        fontsize="0.95rem"
                    />
                    <span>Open</span>
                </Button>
            </div>
        </div>
    {/if}
</div>

<style>
    @media (max-width: 767px) {
        .series-detail-card {
            bottom: calc(var(--mobile-nav-height) + 4.75rem);
        }
    }
</style>
