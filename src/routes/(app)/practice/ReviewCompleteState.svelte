<script lang="ts">
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import type { SessionEntrySummary } from "#lib/practice/session-model.js";

    export type ReviewCompleteSummary = SessionEntrySummary & {
        remainingDueIds: number[];
        upcomingCount: number;
        returnLabel: string;
    };

    let {
        summary,
        onReviewRemaining,
        onOpenUpcoming,
        onExit,
    }: {
        summary: ReviewCompleteSummary;
        onReviewRemaining: (ids: readonly number[]) => void;
        onOpenUpcoming: () => void;
        onExit: () => void;
    } = $props();

    let caughtUp = $derived(summary.remainingDueIds.length === 0);
    let passParts = $derived(
        [
            summary.solved > 0 ? `${summary.solved} solved` : null,
            summary.incorrect > 0 ? `${summary.incorrect} incorrect` : null,
            summary.revealed > 0 ? `${summary.revealed} viewed` : null,
            summary.remainingDueIds.length > 0 ? `${summary.remainingDueIds.length} still due` : null,
        ].filter((part): part is string => part != null),
    );
</script>

<div class="flex flex-1 flex-col items-center justify-center gap-4 px-4 text-center">
    <div class="flex size-10 items-center justify-center rounded-full bg-primary-soft text-primary-soft-foreground">
        <Icon name={caughtUp ? "check_circle" : "replay"} fontsize={20} fill={caughtUp} />
    </div>
    <div class="flex max-w-md flex-col gap-1">
        <h2 class="text-sm font-semibold">
            {caughtUp ? "All caught up" : "Review pass complete"}
        </h2>
        <p class="text-xs text-muted-foreground">
            {#if summary.total === 0}
                {#if summary.upcomingCount > 0}
                    No problems are due right now. {summary.upcomingCount}
                    {summary.upcomingCount === 1 ? "problem is" : "problems are"} cooling down in Upcoming.
                {:else}
                    No problems are queued for blind re-solve right now.
                {/if}
            {:else}
                {passParts.join(" · ") || "No problems remain due right now."}
            {/if}
        </p>
    </div>
    <div class="flex flex-wrap items-center justify-center gap-2">
        {#if !caughtUp}
            <Button size="sm" onclick={() => onReviewRemaining(summary.remainingDueIds)}>
                Review remaining ({summary.remainingDueIds.length})
            </Button>
            <Button variant="outline" size="sm" onclick={onExit}>
                Back to {summary.returnLabel}
            </Button>
        {:else}
            <Button size="sm" onclick={onExit}>
                Back to {summary.returnLabel}
            </Button>
            {#if summary.upcomingCount > 0}
                <Button variant="outline" size="sm" onclick={onOpenUpcoming}>
                    Upcoming ({summary.upcomingCount})
                </Button>
            {:else}
                <Button variant="outline" size="sm" href={resolve("progress?view=review")}>
                    All reviews
                </Button>
            {/if}
        {/if}
    </div>
</div>
