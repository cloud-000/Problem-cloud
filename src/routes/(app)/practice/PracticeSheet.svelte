<script module lang="ts">
    let activeSheetLocks = 0;
    let savedBodyOverflow = "";
</script>

<script lang="ts">
    import type { Snippet } from "svelte";
    import type { Attachment } from "svelte/attachments";
    import { fade, fly } from "svelte/transition";
    import { cubicOut } from "svelte/easing";
    import { MediaQuery } from "svelte/reactivity";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { hasOpenModal } from "#lib/components/modal/index.js";
    import { cn } from "#lib/utils.js";

    let {
        open = $bindable(false),
        title,
        align = "right",
        anchorEl = null,
        widthPx = 400,
        onClose,
        class: className,
        bodyClass,
        subheader,
        footer,
        children,
    }: {
        open?: boolean;
        title: string;
        align?: "left" | "right" | "center";
        anchorEl?: HTMLElement | null;
        /** Desired desktop sheet width in px (clamped to viewport). */
        widthPx?: number;
        onClose?: () => void;
        class?: string;
        bodyClass?: string;
        subheader?: Snippet;
        footer?: Snippet;
        children?: Snippet;
    } = $props();

    const desktopQuery = new MediaQuery("(min-width: 640px)", false);
    let isDesktop = $derived(desktopQuery.current);

    let desktopStyle = $state("");
    let dialogEl = $state<HTMLDivElement | null>(null);

    function computeDesktopPosition() {
        if (typeof window === "undefined") return;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const margin = 12;
        const clampedWidth = Math.min(widthPx, vw - margin * 2);

        if (align === "center" || !anchorEl || !anchorEl.isConnected) {
            const top = 56;
            const left = Math.max(margin, Math.round((vw - clampedWidth) / 2));
            const maxHeight = Math.max(240, vh - top - 20);
            desktopStyle = `top: ${top}px; left: ${left}px; width: ${clampedWidth}px; max-height: ${maxHeight}px;`;
            return;
        }

        const rect = anchorEl.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
            const top = 56;
            const left = Math.max(margin, Math.round((vw - clampedWidth) / 2));
            const maxHeight = Math.max(240, vh - top - 20);
            desktopStyle = `top: ${top}px; left: ${left}px; width: ${clampedWidth}px; max-height: ${maxHeight}px;`;
            return;
        }
        const top = Math.max(52, Math.min(vh - 260, Math.round(rect.bottom + 8)));
        const maxHeight = Math.max(240, vh - top - 16);

        if (align === "left") {
            const left = Math.max(margin, Math.min(vw - clampedWidth - margin, Math.round(rect.left)));
            desktopStyle = `top: ${top}px; left: ${left}px; width: ${clampedWidth}px; max-height: ${maxHeight}px;`;
        } else {
            const right = Math.max(margin, Math.min(vw - clampedWidth - margin, Math.round(vw - rect.right)));
            desktopStyle = `top: ${top}px; right: ${right}px; width: ${clampedWidth}px; max-height: ${maxHeight}px;`;
        }
    }

    $effect(() => {
        if (!open || !isDesktop) return;
        // Recompute whenever anchor, align, or widthPx changes (e.g. Sessions list → New session)
        void anchorEl;
        void align;
        void widthPx;
        computeDesktopPosition();
        const onResize = () => computeDesktopPosition();
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    });

    function close() {
        open = false;
        onClose?.();
    }

    function handleBackdropClick(event: MouseEvent) {
        if (event.target === event.currentTarget) {
            close();
        }
    }

    function handleKeydown(event: KeyboardEvent) {
        if (open && event.key === "Escape" && !event.defaultPrevented && !hasOpenModal()) {
            event.preventDefault();
            close();
        }
    }

    const portal: Attachment<HTMLDivElement> = (node) => {
        document.body.appendChild(node);
        return () => node.remove();
    };

    $effect(() => {
        if (!open) return;
        if (activeSheetLocks === 0) {
            savedBodyOverflow = document.body.style.overflow;
            document.body.style.overflow = "hidden";
        }
        activeSheetLocks += 1;
        return () => {
            activeSheetLocks = Math.max(0, activeSheetLocks - 1);
            if (activeSheetLocks === 0 && !hasOpenModal()) {
                document.body.style.overflow = savedBodyOverflow;
            }
        };
    });

    $effect(() => {
        if (!open) return;
        const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        dialogEl?.focus({ preventScroll: true });
        return () => {
            if (previousFocus && previousFocus.isConnected && activeSheetLocks === 0) {
                previousFocus.focus({ preventScroll: true });
            }
        };
    });
</script>

<svelte:window onkeydown={handleKeydown} />

{#if open}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
        bind:this={dialogEl}
        {@attach portal}
        class={cn(
            "fixed inset-0 z-70 bg-black/35 backdrop-blur-[2px]",
            !isDesktop && "flex items-center justify-center p-3",
        )}
        transition:fade={{ duration: 150, easing: cubicOut }}
        onclick={handleBackdropClick}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabindex="-1"
    >
        <section
            style={isDesktop ? desktopStyle : undefined}
            class={cn(
                "flex flex-col overflow-hidden rounded-xl border border-border bg-surface-container-lowest shadow-xl",
                isDesktop
                    ? "fixed transition-[width] duration-150 ease-out motion-reduce:transition-none"
                    : "max-h-[86dvh] w-full max-w-[26rem]",
                className,
            )}
            transition:fly={{ y: -4, duration: 150, easing: cubicOut }}
        >
            <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
                <h2 class="text-base md:text-[15px] font-semibold tracking-tight text-foreground">
                    {title}
                </h2>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    class="text-muted-foreground hover:text-foreground"
                    onclick={close}
                    aria-label="Close"
                >
                    <Icon name="close" fontsize={19} />
                </Button>
            </div>

            {#if subheader}
                <div class="shrink-0 border-b border-border/60 px-4 py-2.5">
                    {@render subheader()}
                </div>
            {/if}

            <div
                class={cn(
                    "min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[15px] md:text-sm text-foreground [scrollbar-width:thin]",
                    bodyClass,
                )}
            >
                {@render children?.()}
            </div>

            {#if footer}
                <div class="shrink-0 border-t border-border/70 px-4 py-3">
                    {@render footer()}
                </div>
            {/if}
        </section>
    </div>
{/if}
