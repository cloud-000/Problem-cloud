<script lang="ts">
    import { onMount } from "svelte";
    import { onDestroy } from "svelte";
    import type { Attachment } from "svelte/attachments";
    import { resolve } from "$app/paths";
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { StatusTag } from "#lib/components/status-tag/index.js";
    import {
        ProblemReview,
        ProblemAnswer,
        ProblemSolution,
        ProblemStatement,
        TestContextPanel,
    } from "#lib/components/problem/index.js";
    import LaTeX from "#lib/components/LaTeX.svelte";
    import { CoachContextRegister, CoachInline } from "#lib/components/coach/index.js";
    import { type ProblemGridCell } from "#lib/components/problem-grid/index.js";
    import ReviewProblemNavigation from "./ReviewProblemNavigation.svelte";
    import { recordedTime, selectTimeEndpoint, summarizeTimeRange, type TimeRangeSelection } from "./test-time-range";
    import { SegmentBar } from "#lib/components/segment-bar/index.js";
    import { Graph } from "#lib/components/graph/index.js";
    import { formatElapsed, isMultipleChoice, cn, problemLabel } from "#lib/utils.js";
    import { formatPaceDuration, isSlowSolve, resolveSessionTargetPace, type TargetPaceMode } from "#lib/pacing.js";
    import { BOTTLENECK_LABELS, canonicalProblemId, fetchUserDebriefs, type ProblemDebrief } from "#lib/debrief.js";
    import { ProblemDebriefCard } from "#lib/components/debrief/index.js";
    import {
        difficultyAnchorFromElo,
        formatDifficultyBadgeFromElo,
        formatDifficultyFromElo,
    } from "#lib/difficulty-scale.js";
    import {
        mergeProblemAndTestSourceLinks,
        ratingIsProvisional,
        sourceLinkIcon,
        sourceLinkShortLabel,
        topicLabel,
    } from "#lib/library.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { shell } from "#lib/state/shell.svelte.js";
    import { anchorFor } from "#lib/ai/session/anchor.js";
    import { problemContextLayer } from "#lib/ai/context/surfaces.js";
    import { PROBLEM_REVIEW_ACTIONS } from "#lib/ai/quick-actions.js";
    import { computeContestScore } from "./contest-scoring";
    import type { PracticeHistoryEntry } from "./practice-state";
    import type { TestResultSummary } from "./test-state";
    import { submissionOutcome } from "#lib/problem-response.js";
    import {
        findRelayCascadeInfo,
        formatInlineMathAnswer,
        groupTestBundles,
        hasInlineMathDelimiters,
        type TestBundle,
        type TestContextBlock,
    } from "#lib/test-bundles.js";

    let {
        history,
        contextBlocks = [],
        summary,
        elapsedMs,
        sessionId = null,
        isCustomSet = false,
        mockTemplateId = null,
        targetPaceMode = "auto",
        targetPaceSeconds = null,
        supabase = null,
        userId = null,
        onRetake,
        onPracticeMissed,
        onPracticeBundle,
        retakeBusy = false,
        syncState = null,
        syncBusy = false,
        onSyncToAccount,
        isLocalGuest = false,
    }: {
        history: PracticeHistoryEntry[];
        contextBlocks?: readonly TestContextBlock[];
        summary: TestResultSummary;
        elapsedMs: number;
        sessionId?: number | null;
        isCustomSet?: boolean;
        mockTemplateId?: import("#lib/trainer.js").MockTemplateId | null;
        targetPaceMode?: TargetPaceMode;
        targetPaceSeconds?: number | null;
        supabase?: SupabaseClient<Database> | null;
        userId?: string | null;
        onRetake?: () => void;
        onPracticeMissed?: (problemIds: number[]) => void;
        onPracticeBundle?: (bundle: TestBundle) => void;
        retakeBusy?: boolean;
        syncState?: "local" | "queued" | "synced" | null;
        syncBusy?: boolean;
        onSyncToAccount?: () => void;
        isLocalGuest?: boolean;
    } = $props();

    let contestScore = $derived(
        computeContestScore({
            correct: summary.correct,
            incorrect: summary.incorrect,
            skipped: summary.skipped,
            ungraded: summary.ungraded,
            total: history.length,
            seriesName: history[0]?.problem.tests?.series?.name ?? null,
            testName: history[0]?.problem.tests?.name ?? null,
            isCustomSet,
            mockTemplateId,
        }),
    );

    let timeSelection = $state<TimeRangeSelection>(null);
    let timeRange = $derived(summarizeTimeRange(history, timeSelection));

    function markTimeEndpoint(index: number) {
        timeSelection = selectTimeEndpoint(timeSelection, index);
    }

    function handleWindowKeydown(event: KeyboardEvent) {
        if (reviewOpen) {
            if (event.key === "Escape") {
                event.preventDefault();
                closeReview();
                return;
            }
            const target = event.target as HTMLElement | null;
            const isInput =
                target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
            if (!isInput) {
                if (event.key === "ArrowLeft" && reviewStepper.hasPrev) {
                    event.preventDefault();
                    stepReview(-1);
                } else if (event.key === "ArrowRight" && reviewStepper.hasNext) {
                    event.preventDefault();
                    stepReview(1);
                }
            }
            return;
        }
        if (event.key === "Escape" && timeSelection) {
            event.preventDefault();
            timeSelection = null;
        }
    }

    let activeProblemIndex = $state<number | null>(null);
    let userExpandedPreference = $state<boolean | null>(null);
    let isSmallScreen = $state(false);

    onMount(() => {
        const mq = window.matchMedia("(max-width: 639px)");
        isSmallScreen = mq.matches;
        const handler = (e: MediaQueryListEvent) => {
            isSmallScreen = e.matches;
        };
        mq.addEventListener("change", handler);
        return () => mq.removeEventListener("change", handler);
    });

    let isExpanded = $derived(userExpandedPreference !== null ? userExpandedPreference : !isSmallScreen);

    function outcomeFor(entry: PracticeHistoryEntry) {
        const mcq = isMultipleChoice(entry.problem.choices);
        const skipped = entry.skipped ?? (mcq ? entry.selectedChoice == null : !entry.answer || !entry.answer.trim());
        return submissionOutcome({ skipped, is_correct: entry.correct });
    }

    let cells = $derived<ProblemGridCell[]>(
        history.map((entry, index) => ({
            label: isCustomSet ? index + 1 : entry.problem.n + 1,
            state: outcomeFor(entry),
            flagged: entry.flagged,
            current: activeProblemIndex === index,
        })),
    );

    let focusedIndex = $state(0);
    let reviewOpen = $state(false);
    let debriefOnly = $state(false);
    let debriefsByProblem = $state<Record<number, ProblemDebrief>>({});
    let focusedEntry = $derived(history[focusedIndex]);
    let focusedOutcome = $derived(focusedEntry ? outcomeFor(focusedEntry) : null);
    let focusedDebrief = $derived(
        focusedEntry ? (debriefsByProblem[canonicalProblemId(focusedEntry.problem)] ?? null) : null,
    );

    $effect(() => {
        if (!supabase || !userId) return;
        let cancelled = false;
        fetchUserDebriefs(supabase, userId)
            .then((rows) => {
                if (cancelled) return;
                const map: Record<number, ProblemDebrief> = {};
                for (const row of rows) map[row.problem_id] = row;
                debriefsByProblem = map;
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    });

    let coachComposer = $state<HTMLTextAreaElement | null>(null);
    let coachStatementCollapsed = $state(false);
    let coachExpanded = $derived(coach.enabled && (coach.messages.length > 0 || coach.historyViewOpen));

    let draftAnswer = $state("");
    let draftChoice = $state<number | null>(null);
    let draftEliminated = $state<number[]>([]);

    $effect.pre(() => {
        draftAnswer = focusedEntry?.answer ?? "";
        draftChoice = focusedEntry?.selectedChoice ?? null;
        draftEliminated = [];
    });

    let focusedSourceLinks = $derived(focusedEntry ? mergeProblemAndTestSourceLinks(focusedEntry.problem) : []);
    let topicName = $derived(focusedEntry ? topicLabel(focusedEntry.problem.topic) : null);
    let focusedDifficultyBadge = $derived(
        focusedEntry?.problem.rating ? formatDifficultyBadgeFromElo(focusedEntry.problem.rating.rating) : null,
    );
    let focusedDifficultyTooltip = $derived.by(() => {
        const rating = focusedEntry?.problem.rating;
        if (!rating) return "";
        const level = formatDifficultyFromElo(rating.rating);
        const anchor = difficultyAnchorFromElo(rating.rating);
        const provisional = ratingIsProvisional(rating);
        return `Difficulty ${level}/10${anchor ? ` (${anchor})` : ""}${provisional ? " · provisional" : ""}`;
    });

    const portal: Attachment<HTMLDivElement> = (node) => {
        document.body.appendChild(node);
        return () => node.remove();
    };

    $effect(() => {
        if (reviewOpen) {
            const originalOverflow = document.body.style.overflow;
            document.body.style.overflow = "hidden";
            const releaseNav = shell.suppressMobileNav();
            return () => {
                document.body.style.overflow = originalOverflow;
                releaseNav();
            };
        }
    });

    function openProblem(index: number) {
        debriefOnly = false;
        showProblem(index);
        reviewOpen = true;
    }

    function startGuidedDebrief() {
        if (attentionIndices.length === 0) return;
        debriefOnly = true;
        showProblem(attentionIndices[0]);
        reviewOpen = true;
    }

    function releaseReviewAnchor() {
        if (!coach.workAnchor) return;
        void coach.releaseWorkAnchor({
            submitted: true,
            skipped: Boolean(focusedEntry?.skipped),
        });
    }

    function closeReview() {
        reviewOpen = false;
        debriefOnly = false;
        releaseReviewAnchor();
    }

    onDestroy(() => {
        if (reviewOpen) releaseReviewAnchor();
    });

    function stepReview(delta: -1 | 1) {
        const list = debriefOnly ? attentionIndices : history.map((_, i) => i);
        const pos = list.indexOf(focusedIndex);
        if (pos === -1) return;
        const nextPos = pos + delta;
        if (nextPos >= 0 && nextPos < list.length) {
            showProblem(list[nextPos]);
        }
    }

    let reviewStepper = $derived.by(() => {
        const list = debriefOnly ? attentionIndices : history.map((_, i) => i);
        const pos = list.indexOf(focusedIndex);
        return {
            pos: pos >= 0 ? pos : 0,
            total: list.length,
            hasPrev: pos > 0,
            hasNext: pos >= 0 && pos < list.length - 1,
        };
    });

    function showProblem(index: number) {
        if (index < 0 || index >= history.length) return;
        focusedIndex = index;
        coachStatementCollapsed = false;
        const entry = history[index];
        if (entry && coach.enabled) {
            void coach.openWorkThread(anchorFor(entry.problem, sessionId), {
                submitted: true,
                skipped: Boolean(entry.skipped),
            });
            void coach.initialize();
        }
    }

    // Graph states
    let graphHoverIndex = $state<number | null>(null);

    let processedHistory = $derived(
        history.map((entry, index) => {
            const mcq = isMultipleChoice(entry.problem.choices);
            const skipped = entry.skipped ?? (mcq ? entry.selectedChoice == null : !entry.answer.trim());
            const state = submissionOutcome({
                skipped,
                is_correct: entry.correct,
            });
            const ms = recordedTime(entry.elapsedMs);
            const seconds = ms / 1000;
            const targetPace = resolveSessionTargetPace(entry.problem, targetPaceMode, targetPaceSeconds);
            const slow = Boolean(targetPace && !skipped && isSlowSolve(ms, targetPace.seconds));
            return {
                entry,
                index,
                skipped,
                correct: entry.correct,
                state,
                seconds,
                targetPace,
                slow,
                displayLabel: isCustomSet
                    ? `${index + 1}. ${problemLabel(entry.problem)}`
                    : `Problem ${entry.problem.n + 1}`,
            };
        }),
    );

    let bundles = $derived(groupTestBundles(history.map((e) => e.problem)));
    let bundleByProblemId = $derived(
        new Map<number, TestBundle>(bundles.flatMap((b) => b.members.map((m) => [m.id, b] as const))),
    );
    let cascadeByProblemId = $derived(findRelayCascadeInfo(history, bundles));
    let focusedCascade = $derived(focusedEntry ? (cascadeByProblemId.get(focusedEntry.problem.id) ?? []) : []);
    let focusedBundle = $derived(focusedEntry ? (bundleByProblemId.get(focusedEntry.problem.id) ?? null) : null);

    let slowCount = $derived(processedHistory.filter((item) => item.slow).length);
    let focusedItem = $derived(processedHistory[focusedIndex] ?? null);
    let attentionIndices = $derived(
        processedHistory
            .filter((item) => item.state === "incorrect" || item.state === "skipped" || item.slow)
            .map((item) => item.index),
    );
    // Only standalone problems can be practiced 1-by-1 in the blind retry queue;
    // coupled relay/cycle/shared-context misses are offered as bundle reviews below.
    let missedProblemIds = $derived(
        processedHistory
            .filter(
                (item) =>
                    (item.state === "incorrect" || item.state === "skipped") && item.entry.problem.standalone !== false,
            )
            .map((item) => item.entry.problem.id),
    );
    let missedBundles = $derived.by<TestBundle[]>(() => {
        const seen = new Set<string>();
        const out: TestBundle[] = [];
        for (const item of processedHistory) {
            if (item.state !== "incorrect" && item.state !== "skipped") continue;
            const bundle = bundleByProblemId.get(item.entry.problem.id);
            if (!bundle || seen.has(bundle.key)) continue;
            seen.add(bundle.key);
            out.push(bundle);
        }
        return out;
    });

    function formattedAnswer(raw: string): { text: string; isMath: boolean } {
        const text = formatInlineMathAnswer(raw);
        return { text, isMath: hasInlineMathDelimiters(text) };
    }

    let yMax = $derived(Math.max(...processedHistory.map((h) => h.seconds), 30));

    let activeEntry = $derived(graphHoverIndex !== null ? processedHistory[graphHoverIndex] : null);

    let labelInterval = $derived.by(() => {
        const n = history.length;
        if (n <= 15) return 1;
        if (n <= 30) return 2;
        return 5;
    });

    function scrollToProblem(index: number) {
        activeProblemIndex = index;
        const target = document.getElementById(`test-review-${index}`);
        const scrollContainer = target?.closest<HTMLElement>("[data-test-results-scroll]");
        const summaryPanel = scrollContainer?.querySelector<HTMLElement>("[data-test-results-summary]");
        if (!target || !scrollContainer || !summaryPanel) return;
        const targetTop = target.getBoundingClientRect().top;
        const containerTop = scrollContainer.getBoundingClientRect().top;
        scrollContainer.scrollTo({
            top: scrollContainer.scrollTop + targetTop - containerTop - summaryPanel.offsetHeight - 16,
            behavior: "smooth",
        });
    }

    let scrollRafId: number | null = null;
    function handleScroll(e: Event) {
        if (scrollRafId !== null) return;
        scrollRafId = requestAnimationFrame(() => {
            scrollRafId = null;
            const container = e.currentTarget as HTMLElement;
            if (!container) return;
            const summaryPanel = container.querySelector<HTMLElement>("[data-test-results-summary]");
            const threshold = (summaryPanel ? summaryPanel.offsetHeight : 0) + 32;
            const containerTop = container.getBoundingClientRect().top;

            for (let i = 0; i < history.length; i++) {
                const el = document.getElementById(`test-review-${i}`);
                if (!el) continue;
                const rect = el.getBoundingClientRect();
                const bottomRelativeToContainer = rect.bottom - containerTop;
                if (bottomRelativeToContainer > threshold) {
                    activeProblemIndex = i;
                    break;
                }
            }
        });
    }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#snippet statChip(value: number, color: string, label: string)}
    <span
        class="inline-flex h-6 sm:h-7 items-center gap-1.5 rounded-md bg-surface-container-low px-2 font-mono text-xs tabular-nums"
        title={`${value} ${label}`}
    >
        <span class="font-semibold" style:color>{value}</span>
        <span class="font-sans text-[11px] font-medium text-muted-foreground">{label}</span>
    </span>
{/snippet}

<div data-test-results-scroll onscroll={handleScroll} class="flex-1 overflow-y-auto px-3 sm:px-6 pb-10">
    <div class="mx-auto flex w-full max-w-3xl flex-col gap-4 sm:gap-6 pt-2 sm:pt-4">
        <div
            data-test-results-summary
            class="sticky top-0 z-20 flex flex-col gap-2.5 sm:gap-3 rounded-xl border border-border/60 bg-surface-container-lowest/95 backdrop-blur-md p-3.5 sm:p-5 shadow-sm transition-all"
        >
            <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 min-w-0">
                    <Icon name="task_alt" class="text-primary-soft-foreground shrink-0" fontsize={20} />
                    <h2 class="text-base sm:text-lg font-semibold truncate">
                        {isCustomSet ? "Timed set complete" : "Test complete"}
                    </h2>
                </div>
                <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
                    {#if onSyncToAccount && syncState !== "synced"}
                        <Button variant="primary" size="sm" disabled={syncBusy} onclick={onSyncToAccount} class="gap-1.5">
                            <Icon name={syncBusy ? "progress_activity" : "cloud"} fontsize={15} class={syncBusy ? "animate-spin" : ""} />
                            {syncBusy ? "Syncing…" : syncState === "queued" ? "Sync now" : "Sync to account"}
                        </Button>
                    {:else if syncState === "synced"}
                        <span
                            class="inline-flex items-center gap-1 rounded-md bg-correct/15 px-2 py-0.5 text-xs font-medium text-correct"
                        >
                            <Icon name="check_circle" fontsize={14} />
                            Synced
                        </span>
                    {:else if isLocalGuest}
                        <span
                            class="inline-flex items-center gap-1 rounded-md bg-surface-container px-2 py-0.5 text-xs text-muted-foreground"
                        >
                            Saved in browser
                        </span>
                    {/if}
                    {#if supabase && userId && attentionIndices.length > 0}
                        <Button variant="primary" size="sm" onclick={startGuidedDebrief}>
                            Debrief ({attentionIndices.length})
                        </Button>
                    {/if}
                    <div
                        class="flex items-center gap-1 rounded-md bg-surface-container-low px-2 py-0.5 text-xs font-mono text-muted-foreground"
                        title={`Total time: ${formatElapsed(elapsedMs)}`}
                    >
                        <Icon name="timer" fontsize={14} class="text-muted-foreground" />
                        <span>{formatElapsed(elapsedMs)}</span>
                    </div>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        onclick={() => (userExpandedPreference = !isExpanded)}
                        aria-label={isExpanded ? "Collapse to compact strip" : "Expand to full grid"}
                        title={isExpanded ? "Collapse to compact strip" : "Expand to full grid"}
                        class="h-7 w-7 text-muted-foreground hover:text-foreground"
                    >
                        <Icon name={isExpanded ? "expand_less" : "expand_more"} fontsize={18} />
                    </Button>
                </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-muted-foreground">
                <div class="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <span
                        class="inline-flex h-6 sm:h-7 items-center gap-1.5 rounded-md border border-primary/25 bg-primary-soft/75 px-2.5 font-mono text-xs font-semibold tabular-nums text-primary-soft-foreground"
                        title={contestScore.ruleSummary ?? contestScore.label}
                    >
                        <span>{contestScore.formatted}</span>
                        {#if contestScore.kind !== "plain"}
                            <span class="font-sans text-[11px] font-medium opacity-85">{contestScore.label}</span>
                        {/if}
                    </span>
                    {@render statChip(summary.correct, "var(--color-correct)", "Correct")}
                    {@render statChip(summary.incorrect, "var(--color-destructive)", "Incorrect")}
                    {#if summary.ungraded > 0}
                        {@render statChip(summary.ungraded, "var(--color-muted-foreground)", "Ungraded")}
                    {/if}
                    {@render statChip(summary.skipped, "var(--color-unsure)", "Blank")}
                    {#if slowCount > 0}
                        <span
                            class="inline-flex h-6 sm:h-7 items-center gap-1 rounded-md bg-unsure-container/60 px-2 font-mono text-xs tabular-nums font-semibold text-on-unsure-container"
                            title="Attempted at ≥1.5× target pace"
                        >
                            <Icon name="schedule" fontsize={13} />
                            {slowCount} slow
                        </span>
                    {/if}
                </div>
            </div>

            <SegmentBar
                class="h-1.5 sm:h-2 min-w-0"
                segments={[
                    { value: summary.correct, color: "var(--color-correct)", label: "Correct" },
                    { value: summary.incorrect, color: "var(--color-destructive)", label: "Incorrect" },
                    { value: summary.ungraded, color: "var(--color-muted-foreground)", label: "Ungraded" },
                    { value: summary.skipped, color: "var(--color-unsure)", label: "Blank" },
                ]}
            />

            <div class="relative mt-0.5">
                <ReviewProblemNavigation
                    variant={isExpanded ? "grid" : "strip"}
                    {cells}
                    onSelect={scrollToProblem}
                    selection={timeSelection}
                    onEndpoint={markTimeEndpoint}
                />
                {#if !isExpanded && cells.length > 5}
                    <div
                        class="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-surface-container-lowest via-surface-container-lowest/75 to-transparent"
                        aria-hidden="true"
                    ></div>
                {/if}
            </div>
            <div aria-live="polite" aria-atomic="true">
                {#if timeRange}
                    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                        <span class="font-semibold">
                            Problems {isCustomSet
                                ? timeRange.from + 1
                                : history[timeRange.from].problem.n + 1}–{isCustomSet
                                ? timeRange.to + 1
                                : history[timeRange.to].problem.n + 1}
                        </span>
                        <span class="text-muted-foreground"
                            >{timeRange.count} {timeRange.count === 1 ? "problem" : "problems"}</span
                        >
                        <span
                            class="font-mono font-semibold"
                            title="Sum of recorded problem time, excluding pauses and idle time"
                            >{formatElapsed(timeRange.totalMs)} recorded time</span
                        >
                        <button
                            type="button"
                            class="ml-auto rounded px-2 py-1 text-muted-foreground underline hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                            onclick={() => (timeSelection = null)}>Clear range</button
                        >
                    </div>
                {/if}
            </div>
        </div>

        <!-- Time per Problem Graph Card -->
        {#if history.length > 0}
            <div
                class="rounded-xl border border-border/60 bg-surface-container-lowest p-3.5 sm:p-5 shadow-sm flex flex-col gap-2.5 sm:gap-3"
            >
                <div class="flex items-center justify-between gap-2 border-b border-border/40 pb-3">
                    <div class="flex items-center gap-2 shrink-0">
                        <Icon name="bar_chart" class="text-primary-soft-foreground" fontsize={20} />
                        <h3 class="font-semibold text-foreground text-sm">Time per Problem</h3>
                    </div>
                    <div class="text-xs font-mono text-muted-foreground min-h-5 flex items-center min-w-0">
                        {#if activeEntry}
                            <span class="font-semibold text-foreground mr-1.5 shrink-0 truncate max-w-[14rem]"
                                >{activeEntry.displayLabel}</span
                            >
                            <span
                                class={[
                                    "inline-flex items-center rounded px-1.5 py-0.5 text-[9px] font-bold mr-1.5 uppercase tracking-wide shrink-0",
                                    {
                                        "bg-correct-container text-on-correct-container":
                                            activeEntry.state === "correct",
                                        "bg-error-container text-on-error-container": activeEntry.state === "incorrect",
                                        "bg-unsure-container text-on-unsure-container": activeEntry.state === "skipped",
                                        "bg-surface-container text-muted-foreground": activeEntry.state === "ungraded",
                                    },
                                ]}
                            >
                                {activeEntry.state}
                            </span>
                            {#if activeEntry.slow}
                                <span
                                    class="inline-flex items-center rounded px-1.5 py-0.5 text-[9px] font-bold mr-1.5 uppercase tracking-wide shrink-0 bg-unsure-container text-on-unsure-container"
                                >
                                    slow
                                </span>
                            {/if}
                            <span class="font-semibold text-foreground flex items-center gap-0.5 shrink-0">
                                <Icon name="timer" fontsize={14} class="text-muted-foreground" />
                                {formatElapsed(activeEntry.entry.elapsedMs)}
                                {#if activeEntry.targetPace}
                                    <span class="font-normal text-muted-foreground">
                                        / {formatPaceDuration(activeEntry.targetPace.seconds)}
                                    </span>
                                {/if}
                            </span>
                        {:else}
                            <span class="text-muted-foreground/85 italic flex items-center gap-1 truncate">
                                <Icon name="info" fontsize={14} class="shrink-0" />
                                <span class="hidden sm:inline">Hover to inspect · Click to scroll</span>
                                <span class="sm:hidden">Tap to inspect</span>
                            </span>
                        {/if}
                    </div>
                </div>

                <div class="test-time-graph bg-surface-container-low/40 border border-border/40 rounded-lg p-3 sm:p-4">
                    <Graph
                        xCount={processedHistory.length}
                        yMin={0}
                        {yMax}
                        height={160}
                        padding={{ t: 10, r: 20, b: 20, l: 56 }}
                        xInset={24}
                        bind:hover={graphHoverIndex}
                        formatY={(v) => formatElapsed(v * 1000)}
                        class="cursor-pointer"
                        onclick={() => {
                            if (graphHoverIndex !== null) scrollToProblem(graphHoverIndex);
                        }}
                    >
                        {#snippet children(geo)}
                            {const colWidth = $derived(geo.n <= 1 ? geo.plotW : geo.x(1) - geo.x(0))}
                            {const barWidth = $derived(Math.min(28, Math.max(4, colWidth * 0.55)))}
                            {const plotLeft = $derived(geo.plotLeft)}
                            {const plotRight = $derived(geo.plotRight)}
                            {#each processedHistory as item, i (item.entry.problem.id)}
                                {const rangeEndpoint = $derived(
                                    timeSelection !== null && (i === timeSelection.start || i === timeSelection.end),
                                )}
                                {const cx = $derived(geo.x(i))}
                                {const colLeft = $derived(Math.max(plotLeft, cx - colWidth / 2))}
                                {const colRight = $derived(Math.min(plotRight, cx + colWidth / 2))}
                                {const x = $derived(cx - barWidth / 2)}
                                {const y = $derived(geo.y(item.seconds))}
                                {const h = $derived(geo.y(0) - y)}
                                {const color = $derived(
                                    item.state === "correct"
                                        ? "var(--color-correct)"
                                        : item.state === "incorrect"
                                          ? "var(--color-destructive)"
                                          : item.state === "ungraded"
                                            ? "var(--color-muted-foreground)"
                                            : "var(--color-unsure)",
                                )}

                                {#if timeRange && i >= timeRange.from && i <= timeRange.to}
                                    <rect
                                        x={colLeft}
                                        y={geo.y(yMax)}
                                        width={colRight - colLeft}
                                        height={geo.y(0) - geo.y(yMax)}
                                        fill="var(--color-primary)"
                                        fill-opacity={rangeEndpoint ? 0.22 : 0.12}
                                        stroke="var(--color-primary)"
                                        stroke-width={rangeEndpoint ? 3 : 1}
                                        stroke-opacity={rangeEndpoint ? 1 : 0.65}
                                        class="pointer-events-none"
                                    />
                                {/if}
                                <!-- Highlight column background on hover -->
                                {#if graphHoverIndex === i}
                                    <rect
                                        x={colLeft}
                                        y={geo.y(yMax)}
                                        width={colRight - colLeft}
                                        height={geo.y(0) - geo.y(yMax)}
                                        fill="var(--color-primary)"
                                        opacity="0.06"
                                        class="pointer-events-none"
                                    />
                                {/if}

                                <!-- Draw bar -->
                                <rect
                                    {x}
                                    {y}
                                    width={barWidth}
                                    height={Math.max(h, 2)}
                                    rx="3"
                                    fill={color}
                                    class="transition-opacity duration-150 cursor-pointer"
                                    opacity={graphHoverIndex === null || graphHoverIndex === i ? 1.0 : 0.45}
                                >
                                    <title
                                        >{item.displayLabel}: {formatElapsed(
                                            recordedTime(item.entry.elapsedMs),
                                        )}{item.targetPace
                                            ? ` (target ${formatPaceDuration(item.targetPace.seconds)})`
                                            : ""}</title
                                    >
                                </rect>

                                <!-- X Axis label -->
                                {#if i % labelInterval === 0}
                                    <text
                                        x={cx}
                                        y={geo.height - 4}
                                        text-anchor="middle"
                                        fill="var(--color-muted-foreground)"
                                        class="font-mono text-[9px] sm:text-[10px]"
                                    >
                                        {isCustomSet ? i + 1 : item.entry.problem.n + 1}
                                    </text>
                                {/if}
                            {/each}
                        {/snippet}
                    </Graph>
                </div>
                {#if timeRange}
                    <div
                        class="flex flex-wrap gap-x-4 gap-y-1 text-xs font-mono text-muted-foreground"
                        aria-label="Recorded times for selected problems"
                    >
                        {#each history.slice(timeRange.from, timeRange.to + 1) as entry (entry.problem.id)}
                            <span
                                >#{entry.problem.n + 1}:
                                <span class="text-foreground">{formatElapsed(recordedTime(entry.elapsedMs))}</span
                                ></span
                            >
                        {/each}
                    </div>
                {/if}
            </div>
        {/if}

        <div class="flex flex-col gap-3">
            {#each history as entry, index (entry.problem.id)}
                {const savedDebrief = $derived(debriefsByProblem[canonicalProblemId(entry.problem)])}
                {const cascadeUpstreams = $derived(cascadeByProblemId.get(entry.problem.id) ?? [])}
                <div id={`test-review-${index}`} class="scroll-mt-4 flex flex-col gap-1.5">
                    <ProblemReview {entry} elapsedMs={entry.elapsedMs}>
                        {#snippet actions()}
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                onclick={() => openProblem(index)}
                                aria-label={`Open problem ${entry.problem.n + 1} in fullscreen review`}
                                title="Open in fullscreen review"
                                class="text-muted-foreground hover:text-foreground"
                            >
                                <Icon name="open_in_full" />
                            </Button>
                        {/snippet}
                    </ProblemReview>
                    {#if cascadeUpstreams.length > 0}
                        <div
                            class="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/60 bg-surface-container-low/70 px-3 py-1.5 text-xs text-muted-foreground"
                        >
                            <Icon name="route" fontsize={14} class="shrink-0 text-primary-soft-foreground" />
                            <span>
                                {#each cascadeUpstreams as up, i (up.problemId)}
                                    {#if i > 0};
                                    {/if}Upstream Problem #{up.problemNumber} was
                                    {up.status === "missed" ? "missed" : "skipped"}{#if up.officialAnswer}
                                        {const ans = $derived(formattedAnswer(up.officialAnswer))}
                                        (official answer:
                                        <span class="font-medium text-foreground">
                                            {#if ans.isMath}
                                                <LaTeX class="inline-block">{ans.text}</LaTeX>
                                            {:else}
                                                <span class="font-mono">{ans.text}</span>
                                            {/if}
                                        </span>){/if}
                                {/each}
                                — that value feeds into this problem.
                            </span>
                        </div>
                    {/if}
                    {#if savedDebrief && (savedDebrief.bottleneck || savedDebrief.takeaway)}
                        <div
                            class="flex flex-wrap items-center gap-2 rounded-lg border border-border/50 bg-surface-container-low/50 px-3 py-1.5 text-xs text-muted-foreground"
                        >
                            {#if savedDebrief.bottleneck}
                                <span class="rounded bg-surface-container px-1.5 py-0.5 font-medium text-foreground">
                                    {BOTTLENECK_LABELS[savedDebrief.bottleneck]}
                                </span>
                            {/if}
                            {#if savedDebrief.takeaway}
                                <span class="min-w-0 truncate text-foreground/90">{savedDebrief.takeaway}</span>
                            {/if}
                        </div>
                    {/if}
                </div>
            {/each}
        </div>
        <div class="flex flex-wrap items-center justify-center gap-2 pt-2">
            <Button variant="outline" href={resolve("tests")}>All tests</Button>
            {#if onRetake}
                <Button variant="outline" disabled={retakeBusy} onclick={onRetake} class="gap-1.5">
                    <Icon name={retakeBusy ? "progress_activity" : "replay"} fontsize={16} />
                    Retake test
                </Button>
            {/if}
            {#if onPracticeMissed && missedProblemIds.length > 0}
                <Button variant="primary" onclick={() => onPracticeMissed(missedProblemIds)} class="gap-1.5">
                    <Icon name="play_arrow" fontsize={16} />
                    Practice missed ({missedProblemIds.length})
                </Button>
            {/if}
            {#if onPracticeBundle && missedBundles.length > 0}
                {#each missedBundles as bundle, i (bundle.key)}
                    <Button
                        variant={missedProblemIds.length === 0 && i === 0 ? "primary" : "outline"}
                        disabled={retakeBusy}
                        onclick={() => onPracticeBundle(bundle)}
                        class="gap-1.5"
                    >
                        <Icon
                            name={bundle.kind === "relay" ? "route" : bundle.kind === "cycle" ? "cycle" : "link"}
                            fontsize={16}
                        />
                        Review {bundle.label}
                    </Button>
                {/each}
            {/if}
            {#if (!onPracticeMissed || missedProblemIds.length === 0) && (!onPracticeBundle || missedBundles.length === 0)}
                <Button variant="primary" href={resolve("practice")}>Resume practice</Button>
            {/if}
        </div>
    </div>
</div>

{#if reviewOpen && focusedEntry}
    <div
        {@attach portal}
        class="fixed inset-0 z-80 flex flex-col bg-background pb-[env(safe-area-inset-bottom,0px)]"
        role="dialog"
        aria-modal="true"
        aria-label={`Problem ${focusedEntry.problem.n + 1} review`}
        tabindex="-1"
    >
        <!-- Header -->
        <header
            class="flex shrink-0 items-center justify-between border-b border-border/60 bg-surface-container-low/95 px-3 pb-2 pt-[max(0.5rem,var(--safe-area-top))] sm:px-6 sm:py-2 backdrop-blur-xs gap-2"
        >
            <div class="flex items-center gap-1.5 sm:gap-2 min-w-0">
                <Button
                    variant="ghost"
                    size="sm"
                    class="gap-1 sm:gap-1.5 -ml-1 text-muted-foreground hover:text-foreground shrink-0"
                    onclick={closeReview}
                    aria-label="Back to test results"
                >
                    <Icon name="arrow_back" />
                    <span class="font-medium text-xs sm:text-sm hidden sm:inline">Back to Results</span>
                    <span class="font-medium text-xs sm:hidden">Back</span>
                </Button>

                <div class="hidden sm:block h-4 w-px bg-border/60 shrink-0"></div>

                <span
                    class="inline-flex shrink-0 items-center justify-center rounded-md border border-border/70 bg-surface-container-lowest px-1.5 py-0.5 sm:px-2 font-mono type-caption font-semibold tabular-nums text-foreground shadow-xs"
                    aria-label={`Problem ${focusedEntry.problem.n + 1}`}
                >
                    #{focusedEntry.problem.n + 1}
                </span>

                {#if focusedOutcome}
                    <StatusTag status={focusedOutcome} size="sm" />
                {/if}

                {#if focusedEntry.flagged}
                    <Icon name="flag" class="size-[1.1em] text-unsure shrink-0" fill />
                {/if}

                {#if focusedEntry.elapsedMs != null}
                    <span
                        class="hidden sm:inline-flex shrink-0 items-center gap-1 font-mono tabular-nums text-muted-foreground type-caption"
                        title="Time spent on this problem"
                    >
                        <Icon name="schedule" class="size-[1em]" />
                        {formatElapsed(focusedEntry.elapsedMs)}
                    </span>
                {/if}

                {#if focusedEntry.problem.tests?.name}
                    <span class="hidden md:inline text-xs text-muted-foreground truncate">
                        · {focusedEntry.problem.tests.name}
                    </span>
                {/if}

                {#if topicName}
                    <span
                        class="hidden sm:inline-flex items-center rounded-full border border-border/60 bg-surface-container-lowest px-2 py-0.5 type-caption text-muted-foreground"
                    >
                        {topicName}
                    </span>
                {/if}

                {#if focusedDifficultyBadge}
                    <span
                        class="hidden sm:inline-flex items-center rounded-full border border-border/60 bg-surface-container-lowest px-2 py-0.5 font-mono type-caption tabular-nums text-muted-foreground"
                        title={focusedDifficultyTooltip}
                    >
                        {focusedDifficultyBadge}
                    </span>
                {/if}

                {#if focusedSourceLinks.length > 0}
                    {#each focusedSourceLinks as link (link.url)}
                        <Button
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            variant="ghost"
                            size="xs"
                            class="hidden md:inline-flex items-center gap-1 px-2 text-muted-foreground hover:text-foreground"
                            title={link.label}
                        >
                            <Icon name={sourceLinkIcon(link.kind)} fontsize={15} class="shrink-0" />
                            <span class="text-xs">{sourceLinkShortLabel(link)}</span>
                        </Button>
                    {/each}
                {/if}
            </div>

            <div class="flex items-center gap-1 sm:gap-2 shrink-0">
                {#if focusedBundle && onPracticeBundle}
                    <Button
                        variant="outline"
                        size="xs"
                        disabled={retakeBusy}
                        onclick={() => onPracticeBundle(focusedBundle)}
                        class="inline-flex gap-1 mr-1"
                    >
                        <Icon
                            name={focusedBundle.kind === "relay"
                                ? "route"
                                : focusedBundle.kind === "cycle"
                                  ? "cycle"
                                  : "link"}
                            fontsize={14}
                        />
                        <span>Review {focusedBundle.label}</span>
                    </Button>
                {/if}
                <span class="hidden sm:inline text-xs font-mono tabular-nums text-muted-foreground mr-1">
                    {debriefOnly ? "Debrief " : ""}{reviewStepper.pos + 1} of {reviewStepper.total}
                </span>

                <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={!reviewStepper.hasPrev}
                    onclick={() => stepReview(-1)}
                    aria-label="Previous problem"
                    title="Previous problem (←)"
                >
                    <Icon name="chevron_left" />
                </Button>

                <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={!reviewStepper.hasNext}
                    onclick={() => stepReview(1)}
                    aria-label="Next problem"
                    title="Next problem (→)"
                >
                    <Icon name="chevron_right" />
                </Button>

                <Button
                    variant="ghost"
                    size="icon-sm"
                    onclick={closeReview}
                    aria-label="Close review"
                    title="Close review (Esc)"
                    class="rounded-full text-muted-foreground hover:text-foreground ml-1"
                >
                    <Icon name="close" />
                </Button>
            </div>
        </header>

        <!-- Main Body -->
        <CoachContextRegister
            {...problemContextLayer({
                ownerId: "test-results.focused",
                source: "route",
                problem: focusedEntry.problem,
                policy: "reviewing",
                quickActions: PROBLEM_REVIEW_ACTIONS,
            })}
        />

        <div class="relative flex-1 flex flex-col min-h-0 w-full overflow-hidden">
            <!-- Problem Statement & Solutions Shelf (Unboxed, Dynamic Height) -->
            <div
                class={cn(
                    "relative flex w-full flex-col transition-all duration-300 ease-out",
                    coachExpanded && coachStatementCollapsed
                        ? "h-11 shrink-0 overflow-hidden border-b border-border/60"
                        : coachExpanded
                          ? "flex-1 min-h-[30%] overflow-y-auto px-4 sm:px-6 border-b border-border/60"
                          : "flex-1 min-h-0 overflow-y-auto px-4 sm:px-6",
                )}
            >
                {#if coachExpanded && coachStatementCollapsed}
                    <button
                        type="button"
                        onclick={() => (coachStatementCollapsed = false)}
                        class="flex h-full w-full items-center justify-center px-4 text-sm font-medium text-muted-foreground transition-colors hover:bg-surface-container-low/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:px-6"
                        aria-label="Show problem statement"
                    >
                        <span class="flex w-full max-w-[48rem] items-center justify-between gap-2">
                            <span class="truncate">Show problem</span>
                            <Icon name="expand_more" fontsize={20} class="shrink-0" />
                        </span>
                    </button>
                {:else}
                    <div class="mx-auto flex w-full max-w-[48rem] flex-col gap-6 pt-6 pb-14">
                        {#if focusedCascade.length > 0}
                            <div
                                class="flex items-start gap-2 rounded-xl border border-border/70 bg-surface-container-low/75 px-3.5 py-2.5 text-xs text-muted-foreground"
                            >
                                <Icon name="route" fontsize={16} class="mt-0.5 shrink-0 text-primary-soft-foreground" />
                                <div class="leading-relaxed">
                                    {#each focusedCascade as up, i (up.problemId)}
                                        {#if i > 0};
                                        {/if}Upstream
                                        <button
                                            type="button"
                                            onclick={() => showProblem(up.historyIndex)}
                                            class="rounded font-semibold text-foreground underline decoration-border underline-offset-2 hover:text-primary-soft-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                        >
                                            Problem #{up.problemNumber}
                                        </button>
                                        was {up.status === "missed" ? "missed" : "skipped"}{#if up.officialAnswer}
                                            {const ans = $derived(formattedAnswer(up.officialAnswer))}
                                            (official answer:
                                            <span class="font-medium text-foreground">
                                                {#if ans.isMath}
                                                    <LaTeX class="inline-block">{ans.text}</LaTeX>
                                                {:else}
                                                    <span class="font-mono">{ans.text}</span>
                                                {/if}
                                            </span>){/if}
                                    {/each}
                                    — that value feeds into this problem.
                                </div>
                            </div>
                        {/if}

                        {#if contextBlocks.length > 0}
                            <TestContextPanel
                                blocks={contextBlocks}
                                problemN={focusedEntry.problem.n}
                                problemBundleKey={focusedEntry.problem.bundle_key}
                                class="w-full"
                            />
                        {/if}

                        <!-- Problem Statement -->
                        <ProblemStatement
                            problem={focusedEntry.problem}
                            stripChoices={isMultipleChoice(focusedEntry.problem.choices)}
                            class="w-full"
                            statementClass="w-full text-left font-serif leading-relaxed"
                        />

                        <!-- Graded Response / Choices -->
                        <div class="flex flex-col gap-2.5 border-t border-border/60 pt-4" aria-label="Your response">
                            <ProblemAnswer
                                choices={focusedEntry.problem.choices}
                                answerIndex={focusedEntry.problem.answer_index}
                                responseKind={focusedEntry.problem.response_kind}
                                answerStatus={focusedEntry.problem.answer_status}
                                bind:answer={draftAnswer}
                                bind:selectedChoice={draftChoice}
                                bind:eliminated={draftEliminated}
                                showAnswerState={true}
                                disabled={false}
                                isInstantFeedback={true}
                                gradedResponse={{
                                    selectedChoice: focusedEntry.selectedChoice,
                                    answer: focusedEntry.answer ?? "",
                                }}
                            />
                        </div>

                        {#if supabase && userId}
                            <ProblemDebriefCard
                                {supabase}
                                {userId}
                                problem={focusedEntry.problem}
                                attempt={{
                                    isCorrect: focusedEntry.correct,
                                    skipped: Boolean(focusedItem?.skipped),
                                    elapsedMs: recordedTime(focusedEntry.elapsedMs),
                                    hintsUsed: 0,
                                    targetMs: focusedItem?.targetPace ? focusedItem.targetPace.seconds * 1000 : null,
                                }}
                                debrief={focusedDebrief}
                                advanceLabel={debriefOnly && reviewStepper.hasNext ? "Next" : undefined}
                                onadvance={debriefOnly && reviewStepper.hasNext ? () => stepReview(1) : undefined}
                                onsaved={(saved) => {
                                    debriefsByProblem = {
                                        ...debriefsByProblem,
                                        [saved.problem_id]: saved,
                                    };
                                }}
                            />
                        {/if}

                        <!-- Worked Solutions -->
                        {#if focusedEntry.problem.official_solutions && focusedEntry.problem.official_solutions.length > 0}
                            <div class="border-t border-border/60 pt-4">
                                {#key focusedEntry.problem.id}
                                    <ProblemSolution
                                        problemId={focusedEntry.problem.id}
                                        solutions={focusedEntry.problem.official_solutions}
                                        defaultOpen={focusedEntry.correct === false}
                                    />
                                {/key}
                            </div>
                        {/if}
                    </div>
                {/if}
            </div>

            <!-- Integrated CoachInline -->
            {#if coach.enabled}
                <div
                    class={cn(
                        "flex w-full flex-col transition-all duration-300 ease-out",
                        coachExpanded ? "flex-1 min-h-[30%] overflow-hidden" : "shrink-0 justify-end",
                    )}
                >
                    <CoachInline
                        compact={!coachExpanded}
                        quickActions={PROBLEM_REVIEW_ACTIONS}
                        statementCollapsed={coachStatementCollapsed}
                        onToggleStatement={() => (coachStatementCollapsed = !coachStatementCollapsed)}
                        onSetStatementCollapsed={(collapsed) => (coachStatementCollapsed = collapsed)}
                        bind:composerRef={coachComposer}
                    />
                </div>
            {/if}
        </div>
    </div>
{/if}

<style>
    /* Graph defaults to touch-none for interactive charts. Review must allow page scrolling. */
    .test-time-graph :global(svg) {
        touch-action: auto;
    }
</style>
