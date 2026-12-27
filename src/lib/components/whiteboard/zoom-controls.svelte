<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";

    let {
        percentage,
        onZoomIn,
        onZoomOut,
        onZoomTo,
        onFitScene,
        canFitScene = true,
        minimumPercentage = 20,
        resetViewport = false,
    }: {
        percentage: number;
        onZoomIn: () => void;
        onZoomOut: () => void;
        onZoomTo: (percentage: number) => void;
        onFitScene: () => void;
        canFitScene?: boolean;
        minimumPercentage?: number;
        resetViewport?: boolean;
    } = $props();

    function commitZoom(event: Event) {
        const input = event.currentTarget as HTMLInputElement;
        const requestedPercentage = input.valueAsNumber;
        if (Number.isFinite(requestedPercentage)) {
            onZoomTo(requestedPercentage);
        } else {
            input.value = percentage.toString();
        }
    }

    function onKeyDown(event: KeyboardEvent) {
        if (event.key === "Enter") {
            event.preventDefault();
            commitZoom(event);
            (event.currentTarget as HTMLInputElement).blur();
        }
    }
</script>

<div
    class="pointer-events-auto flex items-center gap-0.5 rounded-lg border border-border/60 bg-surface-container-lowest/95 p-1 shadow-xs backdrop-blur-(--backdrop-blur)"
    aria-label="Canvas zoom"
>
    <Button variant="ghost" size="icon-sm" title="Zoom out" aria-label="Zoom out" onclick={onZoomOut}>
        <Icon name="remove" aria-hidden="true" />
    </Button>
    <div class="flex items-center px-1">
        <Input
            type="number"
            min={minimumPercentage}
            max={1000}
            step={1}
            aria-label="Zoom percentage"
            class="h-7 w-11 appearance-none border-0 bg-transparent px-0.5 py-0 text-right text-xs font-medium tabular-nums shadow-none focus-visible:ring-0 md:h-7 md:w-11 md:px-0.5 md:py-0 md:text-xs [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            value={percentage}
            onchange={commitZoom}
            onkeydown={onKeyDown}
        />
        <span class="ml-0.5 select-none text-xs text-muted-foreground" aria-hidden="true">%</span>
    </div>
    <Button variant="ghost" size="icon-sm" title="Zoom in" aria-label="Zoom in" onclick={onZoomIn}>
        <Icon name="add" aria-hidden="true" />
    </Button>
    <div class="mx-0.5 h-5 w-px bg-border/60"></div>
    <Button
        variant="ghost"
        size="icon-sm"
        title={resetViewport ? "Reset view" : "Fit scene"}
        aria-label={resetViewport ? "Reset view" : "Fit scene"}
        disabled={!canFitScene}
        onclick={onFitScene}
    >
        <Icon name={resetViewport ? "restart_alt" : "fit_screen"} aria-hidden="true" />
    </Button>
</div>
