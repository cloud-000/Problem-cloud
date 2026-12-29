<script lang="ts">
    import { cn } from "#lib/utils.js";
    import type { HTMLAttributes } from "svelte/elements";
    import { Graph } from "#lib/components/graph/index.js";
    import { eloRdToLevelRd, eloToLevel, formatLevelRd, formatPlayerLevel } from "#lib/difficulty-scale.js";

    /** One point on the climb: a rated match's post-match rating (+ uncertainty) in internal Elo. */
    export type RatingPoint = { at: string; rating: number; rd: number };

    let {
        points,
        height = 240,
        baseline = 1500,
        color = "var(--color-primary)",
        bandColor = "var(--color-primary-soft)",
        bandOpacity = 0.12,
        class: className,
        ...restProps
    }: {
        /** Rating snapshots, oldest first (see `fetchPlayerRatingHistory`). */
        points: RatingPoint[];
        /** Plot height in px. Width fills the container. */
        height?: number;
        /** Reference line for the starting rating in Elo (dashed; 1500 = level 5.0). `null` to hide. */
        baseline?: number | null;
        /** Color of the rating line and active marker. */
        color?: string;
        /** Color of the RD confidence band area. */
        bandColor?: string;
        /** Opacity of the RD confidence band area (0 to 1). */
        bandOpacity?: number;
    } & HTMLAttributes<HTMLDivElement> = $props();

    let levelPoints = $derived(
        points.map((p) => ({
            at: p.at,
            level: eloToLevel(p.rating),
            rdLevel: Math.max(0, eloRdToLevelRd(p.rd)),
        })),
    );

    let baselineLevel = $derived(baseline != null ? eloToLevel(baseline) : null);

    // Compute yMin, yMax, and clean difficulty-scale ticks from points + uncertainty band + baseline
    let bounds = $derived.by(() => {
        if (levelPoints.length === 0) {
            return { yMin: 3.5, yMax: 6.5, ticks: [4, 5, 6] };
        }
        let lo = Infinity;
        let hi = -Infinity;
        for (const p of levelPoints) {
            lo = Math.min(lo, p.level - p.rdLevel);
            hi = Math.max(hi, p.level + p.rdLevel);
        }
        if (baselineLevel != null) {
            lo = Math.min(lo, baselineLevel);
            hi = Math.max(hi, baselineLevel);
        }
        // Pad the domain a touch so the band never kisses the edges.
        const span = Math.max(hi - lo, 0.4);
        lo -= span * 0.08;
        hi += span * 0.08;

        const step = [0.2, 0.5, 1, 2].find((s) => (hi - lo) / s <= 5) ?? 2;
        const ticks: number[] = [];
        const start = Math.ceil(lo / step) * step;
        for (let t = start; t <= hi + 1e-9; t += step) {
            ticks.push(Number(t.toFixed(4)));
        }
        return { yMin: lo, yMax: hi, ticks };
    });

    let hoverIndex = $state<number | null>(null);
    let activeIndex = $state(0);

    const fmtDate = (iso: string) =>
        new Date(iso).toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
            year: "numeric",
        });

    // Default the readout to the latest point when not hovering.
    let activePt = $derived(points[activeIndex] ?? null);
    let activeLevelPt = $derived(levelPoints[activeIndex] ?? null);
</script>

<div class={cn("relative w-full", className)} {...restProps}>
    {#if activePt}
        <!-- Floating readout for the active point -->
        <div class="pointer-events-none absolute right-0 top-0 flex items-baseline gap-2 text-right z-10">
            <span class="font-mono text-2xl font-bold text-foreground tabular-nums">
                {formatPlayerLevel(activePt.rating)}
            </span>
            <span class="text-xs text-muted-foreground tabular-nums">
                ± {formatLevelRd(activePt.rd)} · {fmtDate(activePt.at)}
            </span>
        </div>
    {/if}

    {#if levelPoints.length > 0}
        <Graph
            xCount={levelPoints.length}
            yMin={bounds.yMin}
            yMax={bounds.yMax}
            ticks={bounds.ticks}
            formatY={(v) => v.toFixed(1)}
            {height}
            baseline={baselineLevel}
            bind:hover={hoverIndex}
            bind:active={activeIndex}
        >
            {#snippet children(geo)}
                <!-- Filled confidence band: upper edge (level+rdLevel) then lower edge reversed -->
                {#if levelPoints.length >= 2}
                    {const up = $derived(
                        levelPoints
                            .map((p, i) => `${i === 0 ? "M" : "L"}${geo.x(i)} ${geo.y(p.level + p.rdLevel)}`)
                            .join(" "),
                    )}
                    {const down = $derived(
                        levelPoints
                            .slice()
                            .reverse()
                            .map((p, i) => `L${geo.x(levelPoints.length - 1 - i)} ${geo.y(p.level - p.rdLevel)}`)
                            .join(" "),
                    )}
                    {const bandD = $derived(`${up} ${down} Z`)}
                    <path d={bandD} fill={bandColor} opacity={bandOpacity} />
                {/if}

                <!-- Level line -->
                {const lineD = $derived(
                    levelPoints.map((p, i) => `${i === 0 ? "M" : "L"}${geo.x(i)} ${geo.y(p.level)}`).join(" "),
                )}
                <path
                    d={lineD}
                    fill="none"
                    stroke={color}
                    stroke-width="2"
                    stroke-linejoin="round"
                    stroke-linecap="round"
                />

                <!-- Active point marker -->
                {#if activeLevelPt}
                    <circle
                        cx={geo.x(activeIndex)}
                        cy={geo.y(activeLevelPt.level)}
                        r="4"
                        fill={color}
                        stroke="var(--color-surface-container-low)"
                        stroke-width="2"
                    />
                {/if}

                <!-- X-axis endpoints -->
                {#if levelPoints.length > 1}
                    <text
                        x={geo.x(0)}
                        y={height - 8}
                        text-anchor="start"
                        fill="var(--color-muted-foreground)"
                        font-size="10"
                    >
                        {fmtDate(levelPoints[0].at)}
                    </text>
                    <text
                        x={geo.x(levelPoints.length - 1)}
                        y={height - 8}
                        text-anchor="end"
                        fill="var(--color-muted-foreground)"
                        font-size="10"
                    >
                        {fmtDate(levelPoints[levelPoints.length - 1].at)}
                    </text>
                {/if}
            {/snippet}
        </Graph>
    {/if}
</div>
