<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { TagPill } from "#lib/components/tags/index.js";
    import { difficultyAnchorFromElo, formatDifficultyFromElo } from "#lib/difficulty-scale.js";
    import { normalizeProblemTags } from "#lib/tags.js";
    import {
        ratingIsProvisional,
        resolveProblemSourceLinks,
        resolveTestSourceLinks,
        sourceLinkIcon,
        topicLabel,
        type ProblemRating,
        type ProblemRow,
    } from "#lib/library.js";
    import type { ProblemProgress } from "#lib/trainer.js";

    interface Props {
        problem: ProblemRow;
        problemRating: ProblemRating | null;
        showLiveFeedback: boolean;
        focusModeActive: boolean;
        currentSource: string;
        currentProgress: ProblemProgress | null;
        isTest: boolean;
        historyIndex: number;
        historyLength: number;
        revealLinks?: boolean;
    }

    let {
        problem,
        problemRating,
        showLiveFeedback,
        focusModeActive,
        currentSource,
        currentProgress,
        isTest,
        historyIndex,
        historyLength,
        revealLinks = false,
    }: Props = $props();

    let detailsOpen = $state(false);
    let topicName = $derived(topicLabel(problem.topic));
    let normalizedTags = $derived(normalizeProblemTags(problem.tags));
    let problemLinks = $derived(revealLinks ? resolveProblemSourceLinks(problem) : []);
    let testLinks = $derived(revealLinks ? resolveTestSourceLinks(problem.tests) : []);
    let sourceLabel = $derived(
        problem.tests?.name ? `${problem.tests.name} · Problem ${problem.n + 1}` : `Problem ${problem.n + 1}`,
    );
    let difficultyText = $derived(problemRating ? formatDifficultyFromElo(problemRating.rating) : null);
    let difficultyAnchor = $derived(problemRating ? difficultyAnchorFromElo(problemRating.rating) : "");
    let isProvisional = $derived(problemRating ? ratingIsProvisional(problemRating) : false);

    function formatReviewDate(iso: string | null) {
        if (!iso) return null;
        const then = new Date(iso);
        const days = Math.floor((Date.now() - then.getTime()) / 86400000);
        if (days <= 0) return "today";
        if (days === 1) return "yesterday";
        if (days < 30) return `${days}d ago`;
        return then.toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
        });
    }

    let lastReviewedLabel = $derived(formatReviewDate(currentProgress?.last_submission_at ?? null));
</script>

<div class="w-full max-w-full border-b border-border/60">
    <div class="flex min-h-11 items-center justify-between gap-4 py-2">
        <p class="min-w-0 truncate type-caption text-muted-foreground" title={sourceLabel}>
            {sourceLabel}
        </p>
        {#if !focusModeActive}
            <Button
                variant="ghost"
                size="icon-sm"
                class="size-9 shrink-0 text-muted-foreground"
                onclick={() => (detailsOpen = !detailsOpen)}
                aria-expanded={detailsOpen}
                aria-label={detailsOpen ? "Hide problem details" : "Show problem details"}
                title={detailsOpen ? "Hide details" : "Show details"}
            >
                <Icon name={detailsOpen ? "expand_less" : "expand_more"} />
            </Button>
        {/if}
    </div>

    {#if detailsOpen && !focusModeActive}
        <div
            class="grid gap-x-6 gap-y-3 border-t border-border/50 py-4 type-caption text-muted-foreground sm:grid-cols-2"
        >
            {#if topicName}
                <p><span class="text-foreground">Topic</span> · {topicName}</p>
            {/if}
            {#if revealLinks && normalizedTags.length > 0}
                <div class="flex flex-wrap items-center gap-1.5 sm:col-span-2">
                    <span class="text-foreground">Tags</span>
                    {#each normalizedTags as slug (slug)}
                        <TagPill tag={slug} size="xs" />
                    {/each}
                </div>
            {/if}
            {#if problemRating && difficultyText}
                <p class="tabular-nums">
                    <span class="text-foreground">Difficulty</span> ·
                    <span class="font-mono">{difficultyText} / 10</span>{#if difficultyAnchor}{" "}· {difficultyAnchor}{/if}{" "}<span
                        class="font-mono text-muted-foreground/80"
                        >(Elo {Math.round(problemRating.rating)} ± {Math.round(problemRating.rd)})</span
                    >{#if isProvisional}{" "}· provisional{/if}
                </p>
            {/if}
            {#if showLiveFeedback}
                <p>
                    <span class="text-foreground">Queue</span> ·
                    {currentSource === "review" ? "Review" : "New problem"}
                    {#if currentProgress}
                        · Seen {currentProgress.times_seen}×{#if lastReviewedLabel}
                            · {lastReviewedLabel}
                        {/if}
                    {/if}
                </p>
            {:else if isTest}
                <p class="font-mono tabular-nums">
                    <span class="font-sans text-foreground">Test position</span> ·
                    {historyIndex + 1} of {historyLength}
                </p>
            {/if}
            {#if problemLinks.length > 0 || testLinks.length > 0}
                <div class="flex flex-wrap items-center gap-x-4 gap-y-2 sm:col-span-2">
                    {#each problemLinks as link (link.url)}
                        <a
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            class="inline-flex items-center gap-1 text-foreground hover:underline"
                            title={`Problem: ${link.label}`}
                        >
                            <Icon name={sourceLinkIcon(link.kind)} class="size-[1em]" />
                            {link.label}
                        </a>
                    {/each}
                    {#each testLinks as link (link.url)}
                        <a
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            class="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
                            title={`Test: ${link.label}`}
                        >
                            <Icon name={sourceLinkIcon(link.kind)} class="size-[1em]" />
                            {link.label}
                        </a>
                    {/each}
                </div>
            {/if}
        </div>
    {/if}
</div>
