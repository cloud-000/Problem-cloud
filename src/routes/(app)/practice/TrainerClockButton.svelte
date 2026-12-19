<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import type { PaceState } from "#lib/pacing.js";
    import { cn, formatElapsed } from "#lib/utils.js";

    let {
        clockMs,
        clockLabel,
        clockLow = false,
        paceState = null,
        targetPaceSeconds = null,
        targetPaceLabel = null,
        showTarget = false,
        canTogglePause = false,
        paused = false,
        autoPaused = false,
        onTogglePause,
    }: {
        clockMs: number | null;
        clockLabel: string;
        clockLow?: boolean;
        paceState?: PaceState | null;
        targetPaceSeconds?: number | null;
        targetPaceLabel?: string | null;
        showTarget?: boolean;
        canTogglePause?: boolean;
        paused?: boolean;
        autoPaused?: boolean;
        onTogglePause?: () => void;
    } = $props();

    let clockTone = $derived(
        clockLow || paceState === "over" || paceState === "slow"
            ? "text-destructive"
            : paceState === "approaching"
              ? "text-unsure"
              : "text-muted-foreground",
    );

    let targetDisplay = $derived(
        showTarget && targetPaceSeconds != null && targetPaceSeconds > 0
            ? formatElapsed(targetPaceSeconds * 1000)
            : null,
    );

    let displayedTime = $derived(
        clockMs == null ? "--:--" : formatElapsed(clockMs),
    );

    let ariaLabel = $derived(
        `${paused || autoPaused ? "Paused" : clockLabel}: ${displayedTime}${canTogglePause ? (paused ? ". Resume practice" : ". Pause practice") : ""}`,
    );
</script>

{#if canTogglePause}
    <button
        type="button"
        onclick={onTogglePause}
        class={cn(
            "inline-flex h-10 md:h-[var(--density-control-h,2.25rem)] shrink-0 items-center gap-1.5 md:gap-1 rounded-lg md:rounded-md px-2 font-mono text-[13px] md:text-[var(--density-text-xs,0.75rem)] font-medium tabular-nums transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            clockTone,
            !paused && autoPaused && "opacity-60",
        )}
        aria-label={ariaLabel}
        title={paused
            ? "Resume practice"
            : autoPaused
              ? `Timer paused while menu is open · ${displayedTime}`
              : targetDisplay
                ? `Pause practice · ${displayedTime} / ${targetDisplay}${targetPaceLabel ? ` (${targetPaceLabel})` : ""}`
                : `Pause · ${displayedTime}`}
    >
        <Icon name={paused ? "play_arrow" : "pause"} fontsize={16} class="shrink-0" />
        <span>
            {paused ? `Paused · ${displayedTime}` : displayedTime}
            {#if !paused && targetDisplay}
                <span class="text-muted-foreground/70"> / {targetDisplay}</span>
            {/if}
        </span>
    </button>
{:else}
    <span
        class={cn(
            "inline-flex h-9 shrink-0 items-center px-2 font-mono text-xs tabular-nums",
            clockTone,
            !paused && autoPaused && "opacity-60",
        )}
        aria-label={ariaLabel}
        title={targetDisplay
            ? `${clockLabel}: ${displayedTime} / ${targetDisplay}${targetPaceLabel ? ` (${targetPaceLabel})` : ""}`
            : `${clockLabel}: ${displayedTime}`}
    >
        {paused ? `Paused · ${displayedTime}` : displayedTime}
        {#if !paused && targetDisplay}
            <span class="text-muted-foreground/70">&nbsp;/ {targetDisplay}</span>
        {/if}
    </span>
{/if}
