<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { cn } from "#lib/utils.js";
    import { testSessionKindLabel, type PreparedTestLaunch } from "./test-setup";

    let {
        prepared,
        busy = false,
        rebuilding = false,
        onBroadenPool,
    }: {
        prepared: PreparedTestLaunch;
        busy?: boolean;
        rebuilding?: boolean;
        onBroadenPool?: () => void;
    } = $props();
</script>

<div class="flex flex-col gap-3.5">
    <!-- Minimal Booklet Header -->
    <div class="flex flex-col items-center gap-1 px-2 pt-1 pb-0.5 text-center">
        <span class="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Icon name="visibility_off" fontsize={13} class="shrink-0" />
            <span>Problems sealed · {testSessionKindLabel(prepared.kind)}</span>
        </span>
        <h3 class="text-lg font-semibold tracking-tight text-foreground">{prepared.title}</h3>
        <p class="text-xs text-muted-foreground">{prepared.subtitle}</p>
    </div>

    <!-- Shortfall Recovery Banner (caught before any DB session is created) -->
    {#if prepared.shortfall > 0}
        <div
            class="flex flex-col gap-2 rounded-xl border border-unsure/40 bg-unsure-container/30 px-3.5 py-2.5 text-xs text-foreground"
            role="status"
        >
            <div class="flex items-start gap-2">
                <Icon name="warning" fontsize={15} class="mt-0.5 shrink-0 text-unsure" />
                <p class="min-w-0 leading-relaxed">
                    <span class="font-medium">Pool shortfall:</span> Found
                    <span class="font-semibold tabular-nums">{prepared.problemCount}</span>
                    of
                    <span class="font-semibold tabular-nums">{prepared.requestedCount}</span>
                    matching problems.
                </p>
            </div>
            {#if prepared.canBroadenPool && onBroadenPool}
                <div class="flex flex-wrap items-center gap-2 pl-6">
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={rebuilding || busy}
                        onclick={onBroadenPool}
                        class="h-7 gap-1.5 text-xs"
                    >
                        <Icon
                            name={rebuilding ? "progress_activity" : "refresh"}
                            fontsize={14}
                            class={rebuilding ? "animate-spin" : ""}
                        />
                        {rebuilding ? "Rebuilding…" : "Broaden pool & rebuild"}
                    </Button>
                    <span class="text-[11px] text-muted-foreground">
                        or begin with {prepared.problemCount}
                    </span>
                </div>
            {/if}
        </div>
    {/if}

    <!-- Official Paper Seen Warning -->
    {#if prepared.seenWarning}
        <div
            class="flex items-start gap-2 rounded-xl border border-unsure/35 bg-unsure-container/25 px-3.5 py-2 text-xs text-foreground"
        >
            <Icon name="visibility" fontsize={15} class="mt-0.5 shrink-0 text-unsure" />
            <span>{prepared.seenWarning}</span>
        </div>
    {/if}

    <!-- Unified Exam Spec Sheet (single calm container, hairline dividers) -->
    <div
        class="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/75 bg-surface-container-low/40"
    >
        <dl class="divide-y divide-border/50 text-xs">
            <div class="flex items-baseline justify-between gap-4 px-3.5 py-2.5">
                <dt class="shrink-0 text-muted-foreground">Problems</dt>
                <dd class="text-right font-medium text-foreground tabular-nums">
                    {prepared.problemCount}
                    {prepared.problemCount === 1 ? "problem" : "problems"}
                </dd>
            </div>
            <div class="flex items-baseline justify-between gap-4 px-3.5 py-2.5">
                <dt class="shrink-0 text-muted-foreground">Time limit</dt>
                <dd class="text-right font-medium text-foreground tabular-nums">{prepared.timeLabel}</dd>
            </div>
            <div class="flex items-baseline justify-between gap-4 px-3.5 py-2.5">
                <dt class="shrink-0 text-muted-foreground">
                    {prepared.kind === "generated" ? "Topic balance" : "Scope"}
                </dt>
                <dd class="text-right font-medium text-foreground tabular-nums">{prepared.balanceLabel}</dd>
            </div>
            <div class="flex items-baseline justify-between gap-4 px-3.5 py-2.5">
                <dt class="shrink-0 text-muted-foreground">Rules</dt>
                <dd class="text-right font-medium text-foreground">{prepared.rulesLabel}</dd>
            </div>
        </dl>

        {#if prepared.curveBars && prepared.curveBars.length > 0}
            <div class="px-3.5 py-2.5">
                <div class="flex items-center justify-between gap-2 text-xs">
                    <span class="text-muted-foreground">Difficulty</span>
                    {#if prepared.curveRangeLabel}
                        <span class="font-medium text-foreground tabular-nums">{prepared.curveRangeLabel}</span>
                    {/if}
                </div>
                <div class="mt-2 flex h-6 items-end gap-0.5" aria-hidden="true">
                    {#each prepared.curveBars as pct, i (i)}
                        <span class="flex-1 rounded-t-[2px] bg-primary/65" style:height="{pct}%"></span>
                    {/each}
                </div>
            </div>
        {/if}

        {#if prepared.scoringNote}
            <div
                class={cn(
                    "flex items-start gap-2 px-3.5 py-2.5 text-xs",
                    prepared.isProofContest
                        ? "bg-unsure-container/25 text-foreground"
                        : "text-muted-foreground",
                )}
            >
                <Icon
                    name={prepared.isProofContest ? "warning" : "score"}
                    fontsize={15}
                    class={cn(
                        "mt-0.5 shrink-0",
                        prepared.isProofContest ? "text-unsure" : "text-muted-foreground",
                    )}
                />
                <span class="leading-relaxed">{prepared.scoringNote}</span>
            </div>
        {/if}
    </div>

    <p class="text-center text-[11px] text-muted-foreground">
        Clock starts at <span class="tabular-nums">0:00</span> when you begin.
    </p>
</div>
