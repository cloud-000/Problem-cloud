<script lang="ts">
    import { fade, fly, slide } from "svelte/transition";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import LazyLoadError from "#lib/components/LazyLoadError.svelte";
    import {
        ProblemAnswer,
        ProblemSolution,
        ProblemStatement,
        TestContextPanel,
    } from "#lib/components/problem/index.js";
    import { ProblemDebriefCard } from "#lib/components/debrief/index.js";
    import { canonicalProblemId } from "#lib/debrief.js";
    import { TagPill } from "#lib/components/tags/index.js";
    import LaTeX from "#lib/components/LaTeX.svelte";
    import { fetchTestContextBlocks, sourceLinkIcon, sourceLinkShortLabel } from "#lib/library.js";
    import { startSession } from "#lib/sessions.js";
    import { normalizeProblemTags } from "#lib/tags.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
    import { acknowledgePracticeSettingsOpen } from "#lib/onboarding/index.js";
    import { formatPaceDuration } from "#lib/pacing.js";
    import { practiceLaunchHref } from "#lib/practice-launch.js";
    import { couplingBadgeLabel } from "#lib/problem-response.js";
    import { formatBundleKeyLabel, isBundleableKey, type TestContextBlock } from "#lib/test-bundles.js";
    import { defaultBundleTestSettings } from "#lib/trainer.js";
    import { cn, isMultipleChoice } from "#lib/utils.js";
    import DebugInfo from "./DebugInfo.svelte";
    import PostAnswerBar from "./PostAnswerBar.svelte";
    import PauseOverlay from "./PauseOverlay.svelte";
    import type { PracticeController } from "./practice-controller.svelte";

    let { ctrl = $bindable() }: { ctrl: PracticeController } = $props();
    let coachInlineRetry = $state(0);

    let problem = $derived(ctrl.problem!);
    let displayedProblemId = $derived(problem.id);
    let problemTags = $derived(normalizeProblemTags(problem.tags));
    let couplingLabel = $derived(couplingBadgeLabel(problem.coupling_kind, problem.standalone));
    let canPracticeBundle = $derived(
        problem.standalone === false &&
            problem.test_id != null &&
            isBundleableKey(problem.bundle_key, problem.coupling_kind) &&
            Boolean(ctrl.user) &&
            ctrl.trainerSource.kind === "online",
    );
    let bundleActionLabel = $derived(
        problem.coupling_kind === "relay"
            ? "Practice this relay"
            : problem.coupling_kind === "cycle"
              ? "Practice this cycle"
              : "Practice this set",
    );
    let bundleLaunchBusy = $state(false);

    // Lazily fetch & cache test-level context blocks when a user directly opens
    // a non-standalone problem (e.g. from a Power Round or shared-preamble paper).
    let testContextCache = $state<Record<number, TestContextBlock[]>>({});
    let activeTestContextBlocks = $derived(
        problem.standalone === false && problem.test_id != null ? (testContextCache[problem.test_id] ?? []) : [],
    );

    $effect(() => {
        if (problem.standalone !== false || problem.test_id == null || ctrl.trainerSource.kind !== "online") return;
        const tid = problem.test_id;
        if (tid in testContextCache) return;
        let cancelled = false;
        fetchTestContextBlocks(ctrl.supabase, tid)
            .then((blocks) => {
                if (cancelled) return;
                testContextCache = { ...testContextCache, [tid]: blocks };
            })
            .catch(() => {
                // Leave transient network failures uncached so revisiting retries cleanly.
            });
        return () => {
            cancelled = true;
        };
    });

    async function launchFocusedBundle() {
        if (bundleLaunchBusy || !canPracticeBundle || !ctrl.user || problem.test_id == null || !problem.bundle_key) {
            return;
        }
        bundleLaunchBusy = true;
        try {
            const testTitle = problem.tests?.name ?? "Linked set";
            const bundleTitle = formatBundleKeyLabel(problem.bundle_key, problem.coupling_kind);
            const row = await startSession(ctrl.supabase, ctrl.user.id, {
                name: `${testTitle} · ${bundleTitle}`,
                settings: defaultBundleTestSettings(problem.test_id, problem.bundle_key, {
                    allowUpstreamReveal: true,
                    allowPause: true,
                }),
            });
            await goto(resolve(`practice?session=${row.id}`));
        } catch (e) {
            toasts.error((e as Error).message || "Could not start linked set session");
        } finally {
            bundleLaunchBusy = false;
        }
    }

    let tagsPeeked = $derived(ctrl.tagsPeekedForId === displayedProblemId);
    let coachCtrl = $derived(ctrl.coachCtrl);
    let answerKey = $derived(ctrl.mountedStageKey ?? problem.id);
    let isFixedLengthSession = $derived(Boolean(ctrl.activeSession?.settings.problemIds?.length) || ctrl.isReviewSession);

    // Non-disruptive inline prompt if a student clicks a hint while AI Coach is not connected.
    let hintConnectNoticeProblemId = $state<number | null>(null);
    let showHintConnectNotice = $derived(
        hintConnectNoticeProblemId === displayedProblemId && !ctrl.answerState.submitted,
    );

    // Briefly highlight the Hint pill after a wrong multi-try guess; clears on click or problem change.
    let hintFlashed = $state(false);
    $effect(() => {
        const token = coachCtrl.hintFlashToken;
        if (token <= 0) {
            hintFlashed = false;
            return;
        }
        hintFlashed = true;
        const timer = setTimeout(() => {
            hintFlashed = false;
        }, 5000);
        return () => clearTimeout(timer);
    });

    async function handleHintRequest() {
        if (ctrl.paused) return;
        hintFlashed = false;
        if (!coach.initialized) {
            await coach.initialize();
        }
        if (!coach.bootstrap || coach.connectionBlocked) {
            hintConnectNoticeProblemId = displayedProblemId;
            return;
        }
        hintConnectNoticeProblemId = null;
        await ctrl.coachCtrl.takeHint();
    }

    // Smoothly scroll the expanded solution card into view when the user toggles "See solution".
    let solutionCardEl = $state<HTMLDivElement | null>(null);
    let prevSolutionOpen = false;
    let prevSolutionProblemId: number | null = null;
    $effect(() => {
        const isOpen = ctrl.solutionOpen;
        const pid = displayedProblemId;
        const justOpenedSameProblem = isOpen && !prevSolutionOpen && prevSolutionProblemId === pid;
        prevSolutionOpen = isOpen;
        prevSolutionProblemId = pid;
        if (justOpenedSameProblem && solutionCardEl) {
            const target = solutionCardEl;
            requestAnimationFrame(() => {
                target.scrollIntoView({ behavior: "smooth", block: "nearest" });
            });
        }
    });
</script>

<div class="mx-auto flex min-h-0 w-full flex-1 flex-col animate-fade-in">
    {#if ctrl.isBlindRetry || !ctrl.focusModeActive}
        <div class={["flex shrink-0 justify-center px-4 pt-3 pb-1 sm:px-6", { invisible: ctrl.paused }]}>
            <div class="flex w-full max-w-[48rem] flex-col gap-1">
                {#if ctrl.isBlindRetry}
                    <div class="flex items-center gap-1.5 text-xs font-semibold text-primary-soft-foreground">
                        <Icon name="schedule" fontsize={14} class="shrink-0" />
                        <span>
                            {ctrl.answerState.submitted
                                ? "Retry"
                                : ctrl.isAssisted || coachCtrl.hintLevel > 0
                                  ? "Retry with help"
                                  : "Independent retry"}
                            {#if ctrl.focusModeActive && ctrl.displayPosition && ctrl.displayPosition.total > 1}
                                · {ctrl.displayPosition.index} / {ctrl.displayPosition.total}
                            {/if}
                        </span>
                    </div>
                {/if}

                {#if !ctrl.focusModeActive}
                    <div
                        class="flex min-h-9 md:min-h-7 items-center justify-between gap-2 text-[13px] md:text-xs text-muted-foreground"
                    >
                        <div class="flex min-w-0 items-center gap-1.5 sm:gap-2">
                            {#if ctrl.displayPosition}
                                <span
                                    class="shrink-0 font-mono text-xs font-medium text-foreground/85 tabular-nums"
                                    aria-label={isFixedLengthSession
                                        ? `Problem ${ctrl.displayPosition.index} of ${ctrl.displayPosition.total}`
                                        : `Problem ${ctrl.displayPosition.index}`}
                                >
                                    {#if isFixedLengthSession}
                                        {ctrl.displayPosition.index} of {ctrl.displayPosition.total}
                                    {:else}
                                        Problem {ctrl.displayPosition.index}
                                    {/if}
                                </span>
                                <span class="text-border" aria-hidden="true">·</span>
                            {/if}

                            {#if ctrl.sourceHidden}
                                <span class="hidden truncate text-muted-foreground/80 sm:inline">Source hidden</span>
                                <button
                                    type="button"
                                    onclick={() => {
                                        ctrl.sourcePeekedForId = displayedProblemId;
                                    }}
                                    class="rounded-md py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:shrink-0 sm:px-2"
                                >
                                    Reveal <span class="sm:hidden">source</span>
                                </button>
                            {:else}
                                <span class="truncate" title={ctrl.problemSourceLabel}>{ctrl.problemSourceLabel}</span>
                                {#if ctrl.solverPrefs.hideSourceUntilSolved && !ctrl.answerState.submitted}
                                    <button
                                        type="button"
                                        onclick={() => {
                                            ctrl.sourcePeekedForId = null;
                                        }}
                                        class="shrink-0 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:px-2"
                                    >
                                        Hide
                                    </button>
                                {/if}
                            {/if}
                        </div>

                        <div class="flex shrink-0 items-center gap-1">
                            {#if !ctrl.answerState.submitted && problemTags.length > 0}
                                <button
                                    type="button"
                                    aria-pressed={tagsPeeked}
                                    onclick={() => {
                                        ctrl.tagsPeekedForId = tagsPeeked ? null : displayedProblemId;
                                    }}
                                    title={tagsPeeked
                                        ? "Mask problem tags"
                                        : "Peek at technique tags (may hint at the solution method)"}
                                    class={cn(
                                        "inline-flex h-8 sm:h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                                        tagsPeeked
                                            ? "bg-primary-soft text-primary-soft-foreground"
                                            : "text-muted-foreground hover:bg-muted hover:text-foreground",
                                    )}
                                >
                                    <Icon name={tagsPeeked ? "visibility_off" : "tag"} fontsize={14} class="shrink-0" />
                                    <span class="hidden sm:inline"
                                        >{tagsPeeked ? "Tags" : `Tags (${problemTags.length})`}</span
                                    >
                                </button>
                            {/if}

                            {#if !ctrl.atLatest && !ctrl.transientOverlay && !ctrl.isReviewSession}
                                <button
                                    type="button"
                                    disabled={ctrl.drawingNext}
                                    onclick={ctrl.jumpToLatest}
                                    class="inline-flex h-9 sm:h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-primary-soft-foreground transition-colors hover:bg-primary-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-40"
                                    title="Jump to latest problem in this session"
                                >
                                    <span class="hidden sm:inline">Jump to latest</span>
                                    <span class="sm:hidden">Latest</span>
                                    {#if !ctrl.skipInHeader}
                                        <Icon name="last_page" fontsize={15} />
                                    {/if}
                                </button>
                            {/if}

                            {#if ctrl.review.isOnlineAuth}
                                <button
                                    type="button"
                                    onclick={() => void ctrl.review.toggleBookmark()}
                                    disabled={ctrl.review.bookmarkBusy}
                                    aria-pressed={ctrl.review.isBookmarked}
                                    aria-label={ctrl.review.isBookmarked ? "Remove bookmark" : "Bookmark"}
                                    title={ctrl.review.isBookmarked ? "Remove bookmark" : "Bookmark"}
                                    class={cn(
                                        "inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-40 sm:hidden",
                                        ctrl.review.isBookmarked && "text-primary-soft-foreground",
                                    )}
                                >
                                    <Icon name="bookmark" fontsize={19} fill={ctrl.review.isBookmarked} />
                                </button>
                            {/if}

                            {#if ctrl.skipInHeader}
                                <button
                                    type="button"
                                    disabled={ctrl.paused || ctrl.drawingNext}
                                    onclick={() => void ctrl.handleSkip()}
                                    aria-label={ctrl.skipAriaLabel}
                                    title={ctrl.skipTitle}
                                    class="h-9 min-w-11 shrink-0 rounded-md px-2 font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-40"
                                >
                                    Skip
                                </button>
                            {/if}

                            {#if ctrl.problemSourceLinks.length > 0}
                                {#each ctrl.problemSourceLinks as link (link.url)}
                                    <a
                                        href={link.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        class="inline-flex h-9 sm:h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                        aria-label={`Open ${link.label}`}
                                        title={link.label}
                                    >
                                        <Icon name={sourceLinkIcon(link.kind)} fontsize={15} class="shrink-0" />
                                        <span class="hidden sm:inline">{sourceLinkShortLabel(link)}</span>
                                    </a>
                                {/each}
                            {/if}
                        </div>
                    </div>

                    {#if !ctrl.answerState.submitted && tagsPeeked && problemTags.length > 0}
                        <div class="flex flex-wrap items-center gap-1.5 pt-1" transition:slide={{ duration: 140 }}>
                            {#each problemTags as slug (slug)}
                                <TagPill tag={slug} size="xs" />
                            {/each}
                        </div>
                    {/if}
                {/if}
            </div>
        </div>
    {/if}

    <div bind:clientHeight={ctrl.coachCtrl.problemRegionHeight} class="relative flex min-h-0 w-full flex-1 flex-col">
        <div
            style="height: {coachCtrl.statementShelfHeight};"
            class={cn(
                "flex w-full shrink-0 flex-col",
                coachCtrl.expanded &&
                    "relative transition-[height] duration-300 ease-out motion-reduce:transition-none",
            )}
        >
            <div
                class={cn(
                    "flex min-h-0 w-full flex-1 flex-col items-center gap-3.5 overflow-y-auto px-4 transition-opacity duration-200 sm:px-6 [scrollbar-gutter:stable_both-edges]",
                    !coachCtrl.active && (ctrl.isProblemMcq ? "pb-3" : "pb-12"),
                    coachCtrl.expanded && "overscroll-contain pb-6",
                    coachCtrl.expanded &&
                        coachCtrl.statementCollapsed &&
                        "pointer-events-none overflow-hidden pb-0 opacity-0",
                )}
                aria-hidden={coachCtrl.expanded && coachCtrl.statementCollapsed ? "true" : undefined}
            >
                {#if ctrl.debugMode && !ctrl.focusModeActive}
                    <DebugInfo
                        {problem}
                        playerRating={ctrl.ratings.playerRating}
                        problemRating={ctrl.ratings.problemRating}
                        bind:showRawLatex={ctrl.showRawLatex}
                        onClose={() => (ctrl.debugPanelOpen = false)}
                    />
                {/if}

                {#if couplingLabel}
                    <div
                        class="flex w-full max-w-[48rem] flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-surface-container-low/80 px-3 py-2 text-xs text-muted-foreground"
                        role="status"
                    >
                        <span class="inline-flex min-w-0 items-center gap-1.5">
                            <Icon name="info" fontsize={14} class="shrink-0 text-muted-foreground" />
                            <span>
                                <strong class="font-medium text-foreground">{couplingLabel}</strong
                                >{#if problem.bundle_key}<span class="font-mono text-[11px]">
                                        ({problem.bundle_key})</span
                                    >{/if}
                                — best solved in the full test.
                            </span>
                        </span>
                        {#if problem.test_id != null}
                            <div class="flex shrink-0 flex-wrap items-center gap-1.5">
                                {#if canPracticeBundle}
                                    <Button
                                        variant="primary"
                                        size="xs"
                                        disabled={bundleLaunchBusy}
                                        onclick={() => void launchFocusedBundle()}
                                        class="gap-1"
                                    >
                                        <Icon
                                            name={bundleLaunchBusy
                                                ? "progress_activity"
                                                : problem.coupling_kind === "relay"
                                                  ? "route"
                                                  : problem.coupling_kind === "cycle"
                                                    ? "cycle"
                                                    : "link"}
                                            fontsize={13}
                                            class={bundleLaunchBusy ? "animate-spin" : ""}
                                        />
                                        {bundleActionLabel}
                                    </Button>
                                {/if}
                                {#if problem.tests?.series_id != null}
                                    <Button
                                        variant="outline"
                                        size="xs"
                                        href={practiceLaunchHref(
                                            {
                                                kind: "mock-test",
                                                testId: problem.test_id,
                                                seriesId: problem.tests.series_id,
                                            },
                                            resolve("tests"),
                                        )}
                                    >
                                        Take full test
                                    </Button>
                                {/if}
                                <Button
                                    variant="ghost"
                                    size="xs"
                                    href={resolve(`library?test=${problem.test_id}` as `library?${string}`)}
                                >
                                    View paper
                                </Button>
                            </div>
                        {/if}
                    </div>
                {/if}

                {#if activeTestContextBlocks.length > 0}
                    <TestContextPanel
                        blocks={activeTestContextBlocks}
                        problemN={problem.n}
                        problemBundleKey={problem.bundle_key}
                        class="w-full max-w-[48rem]"
                    />
                {/if}

                <div
                    bind:this={ctrl.coachCtrl.statementContent}
                    bind:clientHeight={ctrl.coachCtrl.statementContentHeight}
                    style:margin-top={coachCtrl.active && !coachCtrl.expanded && !ctrl.answerState.submitted
                        ? `${coachCtrl.compactStatementMarginTop}px`
                        : undefined}
                    class={cn(
                        "practice-statement-fit flex min-h-fit w-full flex-none flex-col items-center justify-center",
                        !ctrl.answerState.submitted && "my-auto",
                    )}
                >
                    <ProblemStatement
                        {problem}
                        stripChoices={ctrl.isProblemMcq && !coachCtrl.active}
                        showRaw={ctrl.debugMode && ctrl.showRawLatex && !ctrl.focusModeActive}
                        class="w-full max-w-[48rem] pt-2 pb-1"
                        statementClass="w-full text-left font-serif"
                        rawClass="w-full border-border bg-surface-container-lowest px-4 py-4 text-left text-sm leading-relaxed"
                    />

                    {#if coachCtrl.active && ctrl.isProblemMcq && isMultipleChoice(problem.choices) && !ctrl.hasEmbeddedChoices}
                        <div
                            class="flex w-full max-w-[48rem] flex-wrap items-center gap-x-2.5 gap-y-1.5 pt-2 text-xs text-foreground sm:text-sm"
                        >
                            {#each problem.choices as choice, i}
                                <span
                                    class="inline-flex items-center gap-1 rounded-md border border-border bg-surface-container-lowest px-2.5 py-0.5"
                                >
                                    <span class="font-semibold text-muted-foreground"
                                        >{String.fromCharCode(65 + i)}.</span
                                    >
                                    <LaTeX>${choice}$</LaTeX>
                                </span>
                            {/each}
                        </div>
                    {/if}
                </div>

                {#if !coachCtrl.active}
                    <div
                        in:fly={coachCtrl.panelIntro}
                        out:fade={ctrl.answerState.submitted ? { duration: 0 } : coachCtrl.panelOutro}
                        class="solver-panel bottom-5 flex w-full max-w-[48rem] shrink-0 flex-col gap-3 [&[inert]]:w-[calc(100%-2rem)] sm:[&[inert]]:w-[calc(100%-3rem)]"
                    >
                        <div bind:clientHeight={null, coachCtrl.measureAnswerBox} class="flex w-full flex-col gap-3">
                            {#if !ctrl.answerState.submitted && ctrl.review.currentDebrief?.takeaway && !ctrl.isBlindRetry}
                                <div class="flex items-center justify-between gap-2 text-xs">
                                    {#if ctrl.notePeekedForId === displayedProblemId}
                                        <div
                                            class="flex w-full items-start justify-between gap-2 rounded-lg border border-border/60 bg-surface-container-low/70 px-3 py-2 text-foreground"
                                        >
                                            <span class="min-w-0">
                                                <span class="font-medium text-muted-foreground">Previous note: </span>
                                                {ctrl.review.currentDebrief.takeaway}
                                            </span>
                                            <button
                                                type="button"
                                                class="shrink-0 text-muted-foreground underline hover:text-foreground"
                                                onclick={() => {
                                                    ctrl.notePeekedForId = null;
                                                }}
                                            >
                                                Hide
                                            </button>
                                        </div>
                                    {:else}
                                        <button
                                            type="button"
                                            class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-surface-container-low hover:text-foreground"
                                            onclick={() => {
                                                ctrl.notePeekedForId = displayedProblemId;
                                            }}
                                        >
                                            <Icon name="lightbulb" fontsize={14} />
                                            Show note
                                        </button>
                                    {/if}
                                </div>
                            {/if}

                            {#if ctrl.showPaceCheckpoint && ctrl.activeTargetPace}
                                <div
                                    class="mb-1 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-unsure/40 bg-unsure-container/30 px-3 py-2 text-xs text-foreground"
                                    role="status"
                                    aria-live="polite"
                                >
                                    <div class="flex min-w-0 items-center gap-2">
                                        <Icon name="schedule" fontsize={15} class="shrink-0 text-unsure" />
                                        <span class="min-w-0">
                                            <span class="font-medium">
                                                {formatPaceDuration(ctrl.activeTargetPace.seconds)} reached
                                            </span>
                                            <span class="text-muted-foreground">
                                                · {ctrl.activeTargetPace.label}
                                            </span>
                                        </span>
                                    </div>
                                    <div class="flex shrink-0 flex-wrap items-center gap-1">
                                        {#if coachCtrl.modeAvailable}
                                            <Button
                                                variant="outline"
                                                size="xs"
                                                onclick={() => {
                                                    ctrl.checkpointDismissedForId = displayedProblemId;
                                                    coachCtrl.toggleMode();
                                                }}
                                            >
                                                Coach
                                            </Button>
                                        {/if}
                                        {#if ctrl.showSkip}
                                            <Button
                                                variant="ghost"
                                                size="xs"
                                                onclick={() => {
                                                    ctrl.checkpointDismissedForId = displayedProblemId;
                                                    void ctrl.handleSkip();
                                                }}
                                            >
                                                Skip
                                            </Button>
                                        {/if}
                                        <Button
                                            variant="ghost"
                                            size="xs"
                                            onclick={() => {
                                                ctrl.checkpointDismissedForId = displayedProblemId;
                                            }}
                                        >
                                            Dismiss
                                        </Button>
                                    </div>
                                </div>
                            {/if}

                            {#if !ctrl.answerState.submitted}
                                <div class="flex min-h-9 md:min-h-8 items-center justify-between gap-2">
                                    <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5" aria-live="polite">
                                        {#each ctrl.activeWrongLabels as wrongLabel, i (`${i}:${wrongLabel}`)}
                                            <span
                                                class="inline-flex h-6 max-w-full items-center gap-1 rounded-full border border-destructive/25 bg-destructive/10 px-2 text-xs font-medium text-destructive/90 tabular-nums"
                                                title={`Tried ${wrongLabel}`}
                                            >
                                                <Icon
                                                    name="close"
                                                    fontsize={13}
                                                    class="shrink-0 opacity-80"
                                                    aria-hidden="true"
                                                />
                                                <span class="truncate">{wrongLabel}</span>
                                            </span>
                                        {/each}
                                        {#if ctrl.hasAnswer && ctrl.answerState.triesUsed > 0 && ctrl.settingsForm.triesPerProblem > 1}
                                            <span
                                                class="whitespace-nowrap px-0.5 text-xs text-muted-foreground tabular-nums"
                                            >
                                                {ctrl.triesRemaining} left
                                            </span>
                                        {/if}
                                    </div>

                                    <div class="flex shrink-0 items-center gap-1.5">
                                        {#if coachCtrl.hintsAvailable}
                                            <button
                                                type="button"
                                                disabled={ctrl.paused}
                                                onclick={() => void handleHintRequest()}
                                                aria-label={coachCtrl.hintLevel > 0
                                                    ? `Ask AI Coach for another hint (${coachCtrl.hintLevel} taken)`
                                                    : "Ask AI Coach for a hint"}
                                                title={coachCtrl.hintLevel > 0
                                                    ? "Ask Coach for another hint"
                                                    : "Ask Coach for a hint"}
                                                class={cn(
                                                    "inline-flex h-9 md:h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium shadow-xs transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-40",
                                                    hintFlashed
                                                        ? "border-primary/35 bg-primary-soft text-primary-soft-foreground ring-2 ring-primary/20 animate-pulse motion-reduce:animate-none"
                                                        : "border-border bg-surface-container-lowest text-muted-foreground hover:border-input hover:text-foreground",
                                                )}
                                            >
                                                <span
                                                    class="inline-flex shrink-0 items-center gap-0.5"
                                                    aria-hidden="true"
                                                >
                                                    <Icon
                                                        name="lightbulb"
                                                        fontsize={16}
                                                        fill={coachCtrl.hintLevel > 0 || hintFlashed}
                                                    />
                                                    <Icon
                                                        name="auto_awesome"
                                                        fontsize={11}
                                                        class="text-primary-soft-foreground opacity-85"
                                                    />
                                                </span>
                                                <span>Hint</span>
                                                {#if coachCtrl.hintLevel > 0}
                                                    <span
                                                        class={cn(
                                                            "inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[11px] font-semibold tabular-nums leading-4",
                                                            hintFlashed
                                                                ? "bg-primary/15 text-primary-soft-foreground"
                                                                : "bg-surface-container text-foreground/80",
                                                        )}
                                                    >
                                                        {coachCtrl.hintLevel}
                                                    </span>
                                                {/if}
                                            </button>
                                        {/if}

                                        <button
                                            type="button"
                                            disabled={ctrl.paused}
                                            onclick={() => void ctrl.handleGiveUp()}
                                            class="inline-flex h-9 md:h-8 shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface-container-lowest px-3 text-[13px] font-medium text-muted-foreground shadow-xs transition-colors hover:border-input hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-40"
                                            title="See solution"
                                        >
                                            <Icon name="book_5" fontsize={16} class="shrink-0" />
                                            <span class="hidden sm:inline">Solution</span>
                                        </button>
                                    </div>
                                </div>

                                {#if showHintConnectNotice}
                                    <div
                                        class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-surface-container-low/80 px-3 py-2 text-xs text-muted-foreground"
                                        role="status"
                                        transition:slide={{ duration: 140 }}
                                    >
                                        <span class="inline-flex min-w-0 items-center gap-1.5">
                                            <Icon
                                                name="auto_awesome"
                                                fontsize={14}
                                                class="shrink-0 text-primary-soft-foreground"
                                            />
                                            <span>
                                                {coach.blockingMessage ??
                                                    "Connect an AI provider in Settings to unlock step-by-step hints."}
                                            </span>
                                        </span>
                                        <div class="flex shrink-0 items-center gap-1">
                                            <Button variant="outline" size="xs" href={resolve("settings#ai")}>
                                                AI settings
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                size="icon-xs"
                                                aria-label="Dismiss hint notice"
                                                onclick={() => (hintConnectNoticeProblemId = null)}
                                            >
                                                <Icon name="close" fontsize={14} />
                                            </Button>
                                        </div>
                                    </div>
                                {/if}

                                {#key answerKey}
                                    <ProblemAnswer
                                        bind:this={ctrl.answerFeedback}
                                        choices={problem.choices}
                                        answerIndex={problem.answer_index}
                                        responseKind={problem.response_kind}
                                        answerStatus={problem.answer_status}
                                        bind:answer={ctrl.answerState.answer}
                                        bind:selectedChoice={ctrl.answerState.selectedChoice}
                                        bind:eliminated={ctrl.answerState.eliminatedChoices}
                                        showAnswerState={false}
                                        disabled={ctrl.paused || !ctrl.isStageMounted}
                                        onEnter={() => void ctrl.submitAnswer()}
                                    />
                                {/key}
                            {:else}
                                {#if !ctrl.answerState.gaveUp}
                                    {#key answerKey}
                                        <ProblemAnswer
                                            choices={problem.choices}
                                            answerIndex={problem.answer_index}
                                            responseKind={problem.response_kind}
                                            answerStatus={problem.answer_status}
                                            bind:answer={ctrl.answerState.answer}
                                            bind:selectedChoice={ctrl.answerState.selectedChoice}
                                            bind:eliminated={ctrl.answerState.eliminatedChoices}
                                            showAnswerState={ctrl.isProblemMcq
                                                ? ctrl.answerState.correct === true &&
                                                  ctrl.behavior.revealAnswerState &&
                                                  ctrl.hasAnswer
                                                : false}
                                            hideOutcomeSummary={true}
                                            disabled={true}
                                        />
                                    {/key}
                                {/if}

                                <PostAnswerBar
                                    correct={ctrl.answerState.correct}
                                    gaveUp={ctrl.answerState.gaveUp}
                                    isRetry={ctrl.isBlindRetry}
                                    assisted={ctrl.isAssisted}
                                    triesUsed={ctrl.answerState.triesUsed}
                                    hintsUsed={ctrl.answerState.hintsUsed}
                                    elapsedMs={ctrl.answerState.elapsedMs}
                                    answerLabel={ctrl.resolvedAnswerLabel}
                                    problemRating={ctrl.ratings.problemRating}
                                    canReview={ctrl.review.isOnlineAuth}
                                    inReview={ctrl.review.isInReview}
                                    reviewLabel={ctrl.review.currentReviewLabel}
                                    reviewDays={ctrl.review.currentReviewDays}
                                    suggestSlowRequeue={ctrl.suggestSlowRequeue}
                                    isPastAttempt={ctrl.isViewingPastAttempt}
                                    reviewSaving={ctrl.review.reviewSaving}
                                    onSelectReviewDays={(days) =>
                                        ctrl.review.setReviewScheduleForCurrent(days, {
                                            gaveUp: ctrl.answerState.gaveUp,
                                            correct: ctrl.answerState.correct,
                                            isSlow: ctrl.suggestSlowRequeue,
                                        })}
                                    hasSolutions={ctrl.hasSolutions}
                                    solutionOpen={ctrl.solutionOpen}
                                    onToggleSolution={() => {
                                        ctrl.solutionOpen = !ctrl.solutionOpen;
                                    }}
                                    hasNote={Boolean(
                                        ctrl.review.currentDebrief?.takeaway || ctrl.review.currentDebrief?.bottleneck,
                                    )}
                                    noteOpen={ctrl.debriefExpandedForId === displayedProblemId}
                                    onToggleNote={ctrl.review.isOnlineAuth && ctrl.submittedDebriefAttempt
                                        ? () => {
                                              ctrl.debriefExpandedForId =
                                                  ctrl.debriefExpandedForId === displayedProblemId
                                                      ? null
                                                      : displayedProblemId;
                                          }
                                        : undefined}
                                    steerOptions={ctrl.steerOptions}
                                    onSteer={ctrl.handleSteer}
                                    tags={problemTags}
                                />
                            {/if}
                        </div>

                        {#if ctrl.answerState.submitted}
                            {#if ctrl.review.isOnlineAuth && ctrl.submittedDebriefAttempt && ctrl.debriefExpandedForId === displayedProblemId}
                                <div class="w-full max-w-[48rem]" transition:slide={{ duration: 150 }}>
                                    <ProblemDebriefCard
                                        class="w-full"
                                        compact
                                        showSchedule={false}
                                        showOutcome={false}
                                        autofocus
                                        supabase={ctrl.supabase}
                                        userId={ctrl.user?.id}
                                        {problem}
                                        attempt={ctrl.submittedDebriefAttempt}
                                        debrief={ctrl.review.currentDebrief}
                                        saveNotes={(input) => ctrl.review.saveNotes(canonicalProblemId(problem), input)}
                                        onsaved={(saved) => ctrl.review.upsertSavedDebrief(saved)}
                                    />
                                </div>
                            {/if}

                            {#if ctrl.solutionOpen && ctrl.hasSolutions}
                                {#key `${answerKey}:sol`}
                                    <div
                                        bind:this={solutionCardEl}
                                        class="w-full max-w-[48rem] rounded-lg border border-border bg-surface-container-lowest p-4 shadow-xs sm:p-5"
                                        transition:slide={{ duration: 180 }}
                                    >
                                        <ProblemSolution
                                            class="w-full"
                                            problemId={problem.id}
                                            solutions={problem.official_solutions}
                                            defaultOpen={true}
                                            hideHeader={true}
                                        />
                                    </div>
                                {/key}
                            {/if}
                        {/if}
                    </div>
                {/if}
            </div>

            {#if coachCtrl.expanded && coachCtrl.statementCollapsed}
                <button
                    type="button"
                    onclick={() => (coachCtrl.statementCollapsed = false)}
                    class="absolute inset-0 flex w-full items-center justify-center px-4 text-sm font-medium text-muted-foreground transition-colors hover:bg-surface-container-low/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 sm:px-6"
                    aria-label="Show problem statement"
                >
                    <span class="flex w-full max-w-[48rem] items-center justify-between gap-2">
                        <span class="truncate">Show problem</span>
                        <Icon name="expand_more" fontsize={20} class="shrink-0" />
                    </span>
                </button>
            {:else if coachCtrl.expanded}
                <div
                    class="pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-gradient-to-t from-background via-background/70 to-transparent"
                    aria-hidden="true"
                ></div>
            {/if}
        </div>

        {#if coachCtrl.active}
            <div
                bind:clientHeight={null, coachCtrl.measureCompactCoach}
                in:fly={coachCtrl.panelIntro}
                out:fade={coachCtrl.panelOutro}
                style:min-height={!coachCtrl.expanded && coachCtrl.emptyCoachFootprint > 0
                    ? `${coachCtrl.emptyCoachFootprint}px`
                    : undefined}
                class={cn(
                    "solver-panel bottom-0 flex w-full flex-col",
                    coachCtrl.expanded ? "min-h-0 flex-1" : "shrink-0 justify-end",
                )}
            >
                {#key coachInlineRetry}
                    {#await import("#lib/components/coach/coach-inline.svelte") then { default: CoachInline }}
                        <CoachInline
                            compact={!coachCtrl.expanded}
                            quickActions={coachCtrl.quickActions}
                            onQuickAction={(action) => coachCtrl.selectQuickAction(action)}
                            bind:composerRef={ctrl.coachCtrl.coachComposer}
                            bind:chromeHeight={ctrl.coachCtrl.coachChromeHeight}
                            statementCollapsed={coachCtrl.statementCollapsed}
                            onToggleStatement={() =>
                                (ctrl.coachCtrl.statementCollapsed = !ctrl.coachCtrl.statementCollapsed)}
                            onSetStatementCollapsed={(collapsed) => (ctrl.coachCtrl.statementCollapsed = collapsed)}
                            closeLabel={ctrl.answerState.submitted ? "Problem" : "Answer"}
                            onClose={() => void coachCtrl.setMode(false)}
                        />
                    {:catch}
                        <LazyLoadError
                            title="Couldn't load AI Coach"
                            compact
                            onRetry={() => (coachInlineRetry += 1)}
                            onClose={() => void coachCtrl.setMode(false)}
                        />
                    {/await}
                {/key}
            </div>
        {/if}

        {#if ctrl.paused}
            <PauseOverlay
                timeMs={ctrl.pauseTimeMs}
                isTest={false}
                canEndSession={false}
                endingSession={ctrl.sessionBusy}
                onResume={ctrl.togglePause}
                onOpenSettings={() => {
                    if (ctrl.hasSessionUI) {
                        ctrl.preferencesOpen = true;
                    } else {
                        acknowledgePracticeSettingsOpen();
                        utilityPanel.open("practice-settings");
                    }
                }}
                onEndSession={() => void ctrl.finishSession()}
            />
        {/if}
    </div>
</div>

<style>
    /* Keep problem diagrams compact so MCQ choices A-E stay above the fold on desktop viewports. */
    .practice-statement-fit :global(img) {
        max-height: min(30vh, 260px);
    }

    /* Svelte marks the outgoing panel inert while it fades. */
    .solver-panel:global([inert]) {
        position: absolute;
    }

    @media (prefers-reduced-motion: reduce) {
        .solver-panel:global([inert]) {
            display: none;
        }
    }
</style>
