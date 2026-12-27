<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import type { PaceState } from "#lib/pacing.js";
    import { cn, formatElapsed } from "#lib/utils.js";

    let {
        clockMs,
        clockLabel,
        mode = "practice",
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
        mode?: "practice" | "test";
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

    let actionNoun = $derived(mode === "test" ? "test" : "practice");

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

    let displayedTime = $derived(clockMs == null ? "--:--" : formatElapsed(clockMs));

    let ariaLabel = $derived(
        `${paused || autoPaused ? "Paused" : clockLabel}: ${displayedTime}${canTogglePause ? (paused ? `. Resume ${actionNoun}` : `. Pause ${actionNoun}`) : ""}`,
    );
</script>

{#if canTogglePause}
    <button
        type="button"
        onclick={onTogglePause}
        class={cn(
            "inline-flex h-10 md:h-8 shrink-0 items-center gap-1.5 md:gap-1 rounded-md px-2 font-mono text-[13px] font-medium tabular-nums transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            clockTone,
            !paused && autoPaused && "opacity-60",
        )}
        aria-label={ariaLabel}
        title={paused
            ? `Resume ${actionNoun}`
            : autoPaused
              ? `Timer paused while menu is open · ${displayedTime}`
              : targetDisplay
                ? `Pause ${actionNoun} · ${displayedTime} / ${targetDisplay}${targetPaceLabel ? ` (${targetPaceLabel})` : ""}`
                : `Pause ${actionNoun} · ${displayedTime}`}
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
            "inline-flex h-8 shrink-0 items-center px-2 font-mono text-[13px] tabular-nums",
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
