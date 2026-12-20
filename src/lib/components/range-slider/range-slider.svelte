<script lang="ts" module>
    import { cn, type WithElementRef } from "#lib/utils.js";
    import type { HTMLAttributes } from "svelte/elements";
    import { tv } from "tailwind-variants";
    import {
        applyPush,
        clamp,
        percentToValue,
        type RangeValue,
        snapToStep,
        valueToPercent,
    } from "./range-slider.js";

    export const rangeSliderVariants = tv({
        base: "w-full touch-none select-none",
        variants: {
            disabled: {
                true: "pointer-events-none opacity-50",
                false: "",
            },
        },
        defaultVariants: {
            disabled: false,
        },
    });

    export type RangeSliderProps = WithElementRef<
        HTMLAttributes<HTMLDivElement>,
        HTMLDivElement
    > & {
        /**
         * Single-value mode: render one handle and bind `singleValue` instead of
         * `value`. The fill runs from `min` to the handle (a plain slider). Bar
         * drag is disabled; track taps and the handle both move `singleValue`.
         */
        single?: boolean;
        /** The selected value in single mode. Two-way bindable. */
        singleValue?: number;
        /** The selected `[low, high]` range (range mode). Two-way bindable. */
        value?: RangeValue;
        /** Lower bound of the scale. */
        min?: number;
        /** Upper bound of the scale. */
        max?: number;
        /** Granularity the handles snap to. `<= 0` disables snapping. */
        step?: number;
        /** Minimum distance kept between the two handles (the "push" gap). */
        minGap?: number;
        /** Disable all interaction and dim the control. */
        disabled?: boolean;
        /** Show a value bubble above the active/focused handle. */
        showTooltip?: boolean;
        /** Show the min/max bound labels beneath the track. */
        showBounds?: boolean;
        /** Format a value for the tooltip, bound labels, and `aria-valuetext`. */
        formatValue?: (v: number) => string;
        /** Accessible name prefix for the handles (e.g. "Difficulty"). */
        label?: string;
        /**
         * Fired when a drag or track tap starts (before the first value
         * change). Pair with `onCommit` to coalesce a gesture into one
         * undo step.
         */
        onBegin?: () => void;
        /** Fired when a drag ends or a keyboard step lands. */
        onCommit?: () => void;
        /** Fired when the focused handle receives Escape. */
        onCancel?: () => void;
        /**
         * Fired with the new value on every single-mode change (pointer or
         * keyboard), alongside the `singleValue` bindable — the controlled
         * escape hatch for callers that mirror the value in a store instead
         * of binding local state.
         */
        onSingleInput?: (value: number) => void;
    };
</script>

<script lang="ts">
    let {
        ref = $bindable(null),
        min = 0,
        max = 100,
        step = 1,
        minGap = 0,
        single = false,
        singleValue = $bindable(min),
        value = $bindable([min, max]),
        disabled = false,
        showTooltip = true,
        showBounds = true,
        formatValue = (v: number) => String(v),
        label = "Range",
        onBegin,
        onCommit,
        onCancel,
        onSingleInput,
        class: className,
        ...restProps
    }: RangeSliderProps = $props();

    let trackEl = $state<HTMLDivElement | null>(null);
    let dragMode = $state<"thumb" | "bar" | null>(null);
    let activeThumb = $state<0 | 1 | null>(null);
    let focusedThumb = $state<0 | 1 | null>(null);

    // Transient bar-drag anchors (no UI dependency, so plain `let`).
    let barStartValue = 0;
    let barStartLow = 0;
    let barStartHigh = 0;

    // Unified `[low, high]` pair for positioning: in single mode the low handle is
    // pinned to `min` (and hidden) so the fill renders as a plain left-anchored bar.
    const pair = $derived<RangeValue>(single ? [min, singleValue] : value);
    const lowPct = $derived(valueToPercent(pair[0], min, max));
    const highPct = $derived(valueToPercent(pair[1], min, max));

    function clientXToRawValue(clientX: number): number {
        if (!trackEl) return min;
        const rect = trackEl.getBoundingClientRect();
        const pct = ((clientX - rect.left) / rect.width) * 100;
        return percentToValue(pct, min, max);
    }

    function clientXToValue(clientX: number): number {
        return snapToStep(clientXToRawValue(clientX), min, max, step);
    }

    function setThumb(i: 0 | 1, v: number) {
        if (single) {
            singleValue = clamp(v, min, max);
            onSingleInput?.(singleValue);
            return;
        }
        const next: RangeValue = i === 0 ? [v, value[1]] : [value[0], v];
        value = applyPush(next, i, min, max, minGap);
    }

    // Tap on the bare track: move the nearest handle there, then drag it. In
    // single mode there is only one handle, so it always wins.
    function onTrackPointerDown(e: PointerEvent) {
        if (disabled || !trackEl) return;
        e.preventDefault();
        onBegin?.();
        const v = clientXToValue(e.clientX);
        const i: 0 | 1 = single
            ? 1
            : Math.abs(v - value[0]) <= Math.abs(v - value[1])
              ? 0
              : 1;
        setThumb(i, v);
        trackEl.setPointerCapture(e.pointerId);
        dragMode = "thumb";
        activeThumb = i;
    }

    function startThumbDrag(e: PointerEvent, i: 0 | 1) {
        if (disabled || !trackEl) return;
        e.preventDefault();
        e.stopPropagation();
        onBegin?.();
        trackEl.setPointerCapture(e.pointerId);
        dragMode = "thumb";
        activeThumb = i;
    }

    function startBarDrag(e: PointerEvent) {
        if (disabled || !trackEl) return;
        // No sliding-window in single mode — treat the fill like the bare track.
        if (single) {
            onTrackPointerDown(e);
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        onBegin?.();
        trackEl.setPointerCapture(e.pointerId);
        dragMode = "bar";
        activeThumb = null;
        barStartValue = clientXToRawValue(e.clientX);
        barStartLow = value[0];
        barStartHigh = value[1];
    }

    // All gestures capture the pointer on `trackEl`, so move/up retarget here.
    function onPointerMove(e: PointerEvent) {
        if (!dragMode) return;
        if (dragMode === "thumb" && activeThumb !== null) {
            setThumb(activeThumb, clientXToValue(e.clientX));
        } else if (dragMode === "bar") {
            const delta = clientXToRawValue(e.clientX) - barStartValue;
            const width = barStartHigh - barStartLow;
            const lo = clamp(
                snapToStep(barStartLow + delta, min, max, step),
                min,
                max - width,
            );
            value = [lo, lo + width];
        }
    }

    function onPointerUp(e: PointerEvent) {
        if (trackEl?.hasPointerCapture(e.pointerId)) {
            trackEl.releasePointerCapture(e.pointerId);
        }
        if (dragMode !== null) onCommit?.();
        dragMode = null;
        activeThumb = null;
    }

    function onThumbKeyDown(e: KeyboardEvent, i: 0 | 1) {
        if (disabled) return;
        if (e.key === "Escape") {
            e.preventDefault();
            onCancel?.();
            return;
        }
        const fine = step > 0 ? step : (max - min) / 100;
        const coarse = step > 0 ? step * 10 : (max - min) / 10;
        let v = pair[i];
        switch (e.key) {
            case "ArrowRight":
            case "ArrowUp":
                v += fine;
                break;
            case "ArrowLeft":
            case "ArrowDown":
                v -= fine;
                break;
            case "PageUp":
                v += coarse;
                break;
            case "PageDown":
                v -= coarse;
                break;
            case "Home":
                v = min;
                break;
            case "End":
                v = max;
                break;
            default:
                return;
        }
        e.preventDefault();
        onBegin?.();
        setThumb(i, snapToStep(v, min, max, step));
        onCommit?.();
    }

    function tooltipVisible(i: 0 | 1): boolean {
        if (!showTooltip) return false;
        if (dragMode === "bar") return true;
        return (dragMode === "thumb" && activeThumb === i) || focusedThumb === i;
    }
</script>

{#snippet thumb(i: 0 | 1)}
    {const pct = $derived(i === 0 ? lowPct : highPct)}
    <button
        type="button"
        role="slider"
        tabindex={disabled ? -1 : 0}
        aria-label={single
            ? label
            : `${label} ${i === 0 ? "minimum" : "maximum"}`}
        aria-orientation="horizontal"
        aria-valuemin={i === 0 || single ? min : pair[0]}
        aria-valuemax={i === 0 && !single ? pair[1] : max}
        aria-valuenow={pair[i]}
        aria-valuetext={formatValue(pair[i])}
        aria-disabled={disabled}
        class="absolute top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-input bg-surface-container-lowest shadow-sm transition-[color,box-shadow] outline-none not-disabled:cursor-grab focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-disabled:cursor-grabbing"
        style="left: {pct}%"
        {disabled}
        onpointerdown={(e) => startThumbDrag(e, i)}
        onkeydown={(e) => onThumbKeyDown(e, i)}
        onfocus={() => (focusedThumb = i)}
        onblur={() => (focusedThumb === i && (focusedThumb = null))}
    >
        {#if tooltipVisible(i)}
            <span
                class="pointer-events-none absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 rounded-md bg-inverse-surface px-1.5 py-0.5 text-label-caps whitespace-nowrap text-inverse-on-surface"
            >
                {formatValue(pair[i])}
            </span>
        {/if}
    </button>
{/snippet}

<div
    bind:this={ref}
    data-slot="range-slider"
    class={cn(rangeSliderVariants({ disabled }), className)}
    {...restProps}
>
    <div class="relative flex h-5 items-center">
        <div
            bind:this={trackEl}
            role="presentation"
            class="relative h-1.5 w-full rounded-full bg-surface-container-high"
            onpointerdown={onTrackPointerDown}
            onpointermove={onPointerMove}
            onpointerup={onPointerUp}
            onpointercancel={onPointerUp}
        >
            <div
                role="presentation"
                class={cn(
                    "absolute inset-y-0 rounded-full bg-primary",
                    single
                        ? "cursor-pointer"
                        : "cursor-grab active:cursor-grabbing",
                )}
                style="left: {single ? 0 : lowPct}%; right: {100 - highPct}%"
                onpointerdown={startBarDrag}
            ></div>
            {#if !single}
                {@render thumb(0)}
            {/if}
            {@render thumb(1)}
        </div>
    </div>
    <div
        class="mt-xs flex justify-between text-label-caps text-muted-foreground"
        hidden={!showBounds}
    >
        <span>{formatValue(min)}</span>
        <span>{formatValue(max)}</span>
    </div>
</div>
