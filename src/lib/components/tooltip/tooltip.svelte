<script lang="ts">
    import { onDestroy, type Snippet } from "svelte";
    import { placeFloating, type FloatingSide } from "#lib/components/floating/index.js";
    import { cn } from "#lib/utils.js";

    interface Props {
        /** Tooltip text to display on hover or keyboard focus. */
        text: string;
        /** Preferred side relative to the trigger. Flips automatically if clipped. */
        side?: FloatingSide;
        /** Delay in milliseconds before showing on hover. */
        delay?: number;
        /** Disable the tooltip without unwrapping children. */
        disabled?: boolean;
        class?: string;
        children: Snippet;
    }

    let {
        text,
        side = "top",
        delay = 150,
        disabled = false,
        class: className = "",
        children,
    }: Props = $props();

    let open = $state(false);
    let triggerEl = $state<HTMLElement | null>(null);
    let tipEl = $state<HTMLDivElement | null>(null);
    let coords = $state({ top: 0, left: 0, visibility: "hidden" as "hidden" | "visible" });

    let openTimer: ReturnType<typeof setTimeout> | null = null;

    function clearTimer() {
        if (openTimer != null) {
            clearTimeout(openTimer);
            openTimer = null;
        }
    }

    function show(immediate = false) {
        if (disabled || !text) return;
        clearTimer();
        if (immediate || delay <= 0) {
            open = true;
            return;
        }
        openTimer = setTimeout(() => {
            openTimer = null;
            open = true;
        }, delay);
    }

    function hide() {
        clearTimer();
        open = false;
    }

    function handlePointerEnter(e: PointerEvent) {
        if (e.pointerType === "touch") return;
        show(false);
    }

    function handleFocusIn() {
        if (triggerEl?.matches(":has(:focus-visible)")) {
            show(true);
        }
    }

    function handleKeydown(e: KeyboardEvent) {
        if (open && e.key === "Escape") {
            hide();
        }
    }

    function positionTooltip() {
        if (!tipEl || !triggerEl) return;
        const anchorRect = triggerEl.getBoundingClientRect();
        const tipRect = tipEl.getBoundingClientRect();
        const { top, left } = placeFloating(
            {
                top: anchorRect.top,
                left: anchorRect.left,
                width: anchorRect.width,
                height: anchorRect.height,
            },
            { width: tipRect.width, height: tipRect.height },
            { width: window.innerWidth, height: window.innerHeight },
            { side, align: "center", gap: 6, padding: 8 },
        );
        coords = { top, left, visibility: "visible" };
    }

    $effect(() => {
        if (!open) {
            coords = { top: 0, left: 0, visibility: "hidden" };
            return;
        }
        if (tipEl && triggerEl) {
            positionTooltip();
        }
        const onScrollOrResize = () => hide();
        window.addEventListener("scroll", onScrollOrResize, true);
        window.addEventListener("resize", onScrollOrResize);
        return () => {
            window.removeEventListener("scroll", onScrollOrResize, true);
            window.removeEventListener("resize", onScrollOrResize);
        };
    });

    onDestroy(clearTimer);

    function portal(node: HTMLElement) {
        document.body.appendChild(node);
        return () => {
            if (node.parentNode) node.parentNode.removeChild(node);
        };
    }
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<span
    bind:this={triggerEl}
    class={cn("inline-flex", className)}
    onpointerenter={handlePointerEnter}
    onpointerleave={hide}
    onpointerdown={hide}
    onfocusin={handleFocusIn}
    onfocusout={hide}
>
    {@render children()}
</span>

{#if open && text}
    <div
        {@attach portal}
        bind:this={tipEl}
        aria-hidden="true"
        class="pointer-events-none fixed z-100 rounded-md border border-border bg-surface-container-highest px-2 py-1 text-[11px] font-medium whitespace-nowrap text-foreground shadow-md select-none"
        style="top: {coords.top}px; left: {coords.left}px; visibility: {coords.visibility};"
    >
        {text}
    </div>
{/if}
