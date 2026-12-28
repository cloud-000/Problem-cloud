<script lang="ts">
    import { slide } from "svelte/transition";
    import { Icon } from "#lib/components/icon/index.js";
    import LaTeX from "#lib/components/LaTeX.svelte";
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import { inputModeFor, resolveResponseKind } from "#lib/problem-response.js";
    import {
        formatInlineMathAnswer,
        hasInlineMathDelimiters,
        officialAnswerText,
        type TestBundle,
    } from "#lib/test-bundles.js";
    import { cn, formatProblemText, isMultipleChoice } from "#lib/utils.js";
    import type { PracticeHistoryEntry } from "./practice-state";

    type Props = {
        bundle: TestBundle;
        history: readonly PracticeHistoryEntry[];
        currentIndex: number;
        currentAnswer: string;
        currentSelectedChoice: number | null;
        /**
         * True ONLY when `settings.allowUpstreamReveal` is enabled AND the
         * session is untimed (never honored on timed mocks!).
         */
        canRevealUpstream?: boolean;
        /** Half-open `[start, end)` bounds when segmented pacing restricts navigation. */
        segmentBounds?: [number, number] | null;
        onSelectIndex: (index: number) => void;
        class?: string;
    };

    let {
        bundle,
        history,
        currentIndex,
        currentAnswer,
        currentSelectedChoice,
        canRevealUpstream = false,
        segmentBounds = null,
        onSelectIndex,
        class: className = "",
    }: Props = $props();

    let allOpen = $state(false);
    let revealedByProblemId = $state<Record<number, boolean>>({});

    // Official-answer reveal is strictly restricted to untimed relay chains;
    // cycles (mutually coupled simultaneous systems) and shared-context sets
    // must never spoil unsolved answers.
    let canRevealRelayUpstream = $derived(canRevealUpstream && bundle.kind === "relay");
    let allPanelId = $derived(`bundle-all-${bundle.key.replace(/[^a-zA-Z0-9_-]/g, "")}`);

    // Reset side-by-side expansion when moving into a different bundle.
    let lastBundleKey = "";
    $effect(() => {
        if (bundle.key !== lastBundleKey) {
            lastBundleKey = bundle.key;
            allOpen = false;
        }
    });

    // Clear any revealed upstream answers whenever reveal permission or session history changes.
    $effect(() => {
        void canRevealRelayUpstream;
        void history;
        revealedByProblemId = {};
    });

    let bundleIcon = $derived(
        bundle.kind === "relay" ? "route" : bundle.kind === "cycle" ? "cycle" : "link",
    );

    let bundleSubtitle = $derived(
        bundle.kind === "relay"
            ? "Solve in chain order"
            : bundle.kind === "cycle"
              ? "Mutually coupled set"
              : "Shared setup",
    );

    function isIndexDisabled(index: number): boolean {
        if (!segmentBounds) return false;
        return index < segmentBounds[0] || index >= segmentBounds[1];
    }

    function userAnswerForIndex(index: number): string | null {
        const entry = history[index];
        if (!entry) return null;
        const mode = inputModeFor(resolveResponseKind(entry.problem));
        if (mode === "unsupported") return null;
        if (mode === "choice") {
            const selected = index === currentIndex ? currentSelectedChoice : entry.selectedChoice;
            if (selected == null) return null;
            const letter = String.fromCharCode(65 + selected);
            const choiceText = entry.problem.choices?.[selected]?.trim();
            return choiceText ? `(${letter}) ${choiceText}` : `(${letter})`;
        }
        const raw = index === currentIndex ? currentAnswer : entry.answer;
        const trimmed = raw.trim();
        return trimmed.length > 0 ? trimmed : null;
    }

    let currentEntry = $derived(history[currentIndex] ?? null);

    let upstreamMembers = $derived.by(() => {
        if (!currentEntry || bundle.kind === "shared_context") return [];
        const indices = bundle.upstreamMemberByProblemId.get(currentEntry.problem.id) ?? [];
        return indices
            .map((idx) => {
                const entry = history[idx];
                if (!entry) return null;
                const rawOfficial = canRevealRelayUpstream ? officialAnswerText(entry.problem) : null;
                const formattedOfficial = rawOfficial ? formatInlineMathAnswer(rawOfficial) : null;
                return {
                    index: idx,
                    problemId: entry.problem.id,
                    problemNumber: entry.problem.n + 1,
                    userAnswer: userAnswerForIndex(idx),
                    officialAnswer: formattedOfficial,
                    officialIsMath: formattedOfficial ? hasInlineMathDelimiters(formattedOfficial) : false,
                    disabled: isIndexDisabled(idx),
                };
            })
            .filter((item): item is NonNullable<typeof item> => item !== null);
    });

    function toggleReveal(problemId: number) {
        if (!canRevealRelayUpstream) return;
        revealedByProblemId = {
            ...revealedByProblemId,
            [problemId]: !revealedByProblemId[problemId],
        };
    }
</script>

<section
    aria-label={bundle.label}
    class={cn(
        "w-full shrink-0 overflow-hidden rounded-xl border border-border/60 bg-surface-container-low/60 text-left",
        className,
    )}
>
    <!-- Header + step strip -->
    <div class="flex flex-col gap-2 px-3.5 py-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2">
                <Icon name={bundleIcon} fontsize={16} class="shrink-0 text-primary-soft-foreground" />
                <span class="truncate text-xs font-semibold text-foreground">{bundle.label}</span>
                <span class="hidden text-[11px] text-muted-foreground sm:inline">· {bundleSubtitle}</span>
            </div>

            <button
                type="button"
                onclick={() => {
                    allOpen = !allOpen;
                }}
                aria-expanded={allOpen}
                aria-controls={allPanelId}
                class="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/70 bg-surface-container-lowest px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-input hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
                <span>{allOpen ? "Hide all in set" : "View all in set"}</span>
                <Icon name={allOpen ? "expand_less" : "expand_more"} fontsize={15} class="shrink-0" />
            </button>
        </div>

        <!-- Interactive step strip in solve order -->
        <nav class="flex flex-wrap items-center gap-1" aria-label={`${bundle.label} problems`}>
            {#each bundle.members as member, pos (member.id)}
                {const isCurrent = $derived(member.testIndex === currentIndex)}
                {const answerText = $derived(userAnswerForIndex(member.testIndex))}
                {const answered = $derived(answerText !== null)}
                {const disabled = $derived(isIndexDisabled(member.testIndex))}
                <button
                    type="button"
                    {disabled}
                    aria-current={isCurrent ? "step" : undefined}
                    onclick={() => onSelectIndex(member.testIndex)}
                    title={answered
                        ? `Problem #${member.problemNumber} · your answer: ${answerText}`
                        : `Jump to Problem #${member.problemNumber}`}
                    class={cn(
                        "inline-flex h-7 items-center gap-1 rounded-md border px-2 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-40",
                        isCurrent
                            ? "border-primary/50 bg-primary-soft font-semibold text-primary-soft-foreground shadow-2xs"
                            : answered
                              ? "border-correct/40 bg-correct/10 font-medium text-foreground hover:bg-correct/15"
                              : "border-border/70 bg-surface-container-lowest text-muted-foreground hover:border-input hover:text-foreground",
                    )}
                >
                    <span>#{member.problemNumber}</span>
                    {#if answered}
                        <Icon name="check" fontsize={13} class="shrink-0 text-correct" />
                    {/if}
                </button>
                {#if pos < bundle.members.length - 1}
                    <span class="px-0.5 text-[11px] text-muted-foreground/75" aria-hidden="true">
                        {bundle.kind === "shared_context" ? "·" : "→"}
                    </span>
                {:else if bundle.kind === "cycle"}
                    <span
                        class="px-0.5 text-xs font-medium text-muted-foreground/80"
                        title="Cyclic dependency"
                        aria-hidden="true">↺</span
                    >
                {/if}
            {/each}
        </nav>

        <!-- Upstream / linked peer answers (+ optional untimed relay official reveal) -->
        {#if upstreamMembers.length > 0}
            <div class="flex flex-col gap-1.5 border-t border-border/50 pt-2">
                {#each upstreamMembers as up (up.problemId)}
                    {const isRevealed = $derived(Boolean(revealedByProblemId[up.problemId]))}
                    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                            <button
                                type="button"
                                disabled={up.disabled}
                                onclick={() => onSelectIndex(up.index)}
                                class="rounded font-medium text-muted-foreground underline decoration-border underline-offset-2 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:no-underline disabled:opacity-50"
                            >
                                {bundle.kind === "cycle" ? `Linked #${up.problemNumber}:` : `Upstream #${up.problemNumber}:`}
                            </button>
                            {#if up.userAnswer !== null}
                                <span class="text-foreground">
                                    your answer =
                                    <span
                                        class="ml-0.5 inline-flex items-center rounded bg-surface-container px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground"
                                    >
                                        {up.userAnswer}
                                    </span>
                                </span>
                            {:else}
                                <span class="italic text-muted-foreground">not answered yet</span>
                            {/if}

                            <span aria-live="polite" class="inline-flex items-center">
                                {#if canRevealRelayUpstream && isRevealed && up.officialAnswer !== null}
                                    <span
                                        class="inline-flex items-center gap-1 rounded border border-primary/30 bg-primary-soft/70 px-1.5 py-0.5 text-[11px] font-medium text-primary-soft-foreground"
                                    >
                                        <span>Official:</span>
                                        {#if up.officialIsMath}
                                            <LaTeX class="inline-block">{up.officialAnswer}</LaTeX>
                                        {:else}
                                            <span class="font-mono font-semibold">{up.officialAnswer}</span>
                                        {/if}
                                    </span>
                                {/if}
                            </span>
                        </div>

                        {#if canRevealRelayUpstream && up.officialAnswer !== null}
                            <button
                                type="button"
                                aria-pressed={isRevealed}
                                onclick={() => toggleReveal(up.problemId)}
                                class="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-surface-container hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                            >
                                <Icon name={isRevealed ? "visibility_off" : "visibility"} fontsize={13} />
                                <span>
                                    {isRevealed
                                        ? `Hide #${up.problemNumber} answer`
                                        : `Reveal #${up.problemNumber} official answer`}
                                </span>
                            </button>
                        {/if}
                    </div>
                {/each}
            </div>
        {/if}
    </div>

    <!-- Collapsible side-by-side / stacked preview of every statement in this bundle -->
    {#if allOpen}
        <div
            id={allPanelId}
            class="max-h-96 divide-y divide-border/50 overflow-y-auto border-t border-border/50 bg-surface-container-lowest/75"
            transition:slide={{ duration: 150 }}
        >
            {#each bundle.members as member (member.id)}
                {const entry = $derived(history[member.testIndex])}
                {#if entry}
                    {const isCurrent = $derived(member.testIndex === currentIndex)}
                    {const ans = $derived(userAnswerForIndex(member.testIndex))}
                    {const disabled = $derived(isIndexDisabled(member.testIndex))}
                    {const rawText = $derived(entry.problem.statement ?? "")}
                    {const displayText = $derived(
                        isMultipleChoice(entry.problem.choices) ? formatProblemText(rawText, true) : rawText,
                    )}
                    <div class={cn("flex flex-col gap-1.5 px-3.5 py-3", isCurrent && "bg-primary-soft/25")}>
                        <div class="flex items-center justify-between gap-2">
                            <div class="flex items-center gap-2">
                                <span
                                    class={cn(
                                        "inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold",
                                        isCurrent
                                            ? "border-primary/40 bg-primary-soft text-primary-soft-foreground"
                                            : "border-border/70 bg-surface-container-low text-foreground",
                                    )}
                                >
                                    #{member.problemNumber}
                                </span>
                                {#if isCurrent}
                                    <span class="text-[11px] font-medium text-primary-soft-foreground">Current</span>
                                {/if}
                                {#if ans !== null}
                                    <span class="font-mono text-[11px] text-muted-foreground">
                                        Your answer: <span class="font-semibold text-foreground">{ans}</span>
                                    </span>
                                {/if}
                            </div>

                            {#if !isCurrent && !disabled}
                                <button
                                    type="button"
                                    onclick={() => onSelectIndex(member.testIndex)}
                                    class="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-primary-soft-foreground transition-colors hover:bg-primary-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                >
                                    <span>Jump</span>
                                    <Icon name="arrow_forward" fontsize={13} />
                                </button>
                            {/if}
                        </div>
                        <MathStatement
                            text={displayText}
                            class="min-w-0 text-sm leading-relaxed font-serif text-foreground/95"
                        />
                    </div>
                {/if}
            {/each}
        </div>
    {/if}
</section>
