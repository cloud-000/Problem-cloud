<script lang="ts" module>
    import { type WithElementRef } from "#lib/utils.js";
    import type { HTMLAttributes } from "svelte/elements";
    import type { Snippet } from "svelte";

    export type ModalSize = "sm" | "md" | "lg" | "xl" | "full";

    /**
     * `panel` (default): the standard centered dialog with chrome (surface panel,
     * header + close button, optional footer). `bare`: backdrop + `children` only —
     * no chrome — for full-bleed content like image lightboxes. In `bare` mode the
     * `class` prop styles the backdrop (there is no panel to receive it).
     */
    export type ModalVariant = "panel" | "bare";

    // Stack of open modal tokens so nested modals only handle Escape on the
    // topmost dialog and release body scroll lock only when the last closes.
    const openModalStack: symbol[] = [];
    let savedBodyOverflow: string | null = null;

    export function hasOpenModal(): boolean {
        return openModalStack.length > 0;
    }

    export type ModalProps = WithElementRef<HTMLAttributes<HTMLDivElement>> & {
        open: boolean;
        title?: string;
        description?: string;
        size?: ModalSize;
        variant?: ModalVariant;
        closeOnOutsideClick?: boolean;
        closeOnEscape?: boolean;
        overflowVisible?: boolean;
        onClose?: () => void;
        leading?: Snippet;
        children?: Snippet;
        footer?: Snippet;
    };
</script>

<script lang="ts">
    import { cn } from "#lib/utils.js";
    import type { Attachment } from "svelte/attachments";
    import { fade, scale } from "svelte/transition";
    import { cubicOut } from "svelte/easing";
    import { Icon } from "#lib/components/icon/index.js";
    import { Button } from "#lib/components/button/index.js";

    let {
        ref = $bindable(null),
        class: className,
        open = $bindable(),
        title,
        description,
        size = "md",
        variant = "panel",
        closeOnOutsideClick = true,
        closeOnEscape = true,
        overflowVisible = false,
        onClose,
        leading,
        children,
        footer,
        ...restProps
    }: ModalProps = $props();

    const modalToken = Symbol("modal");
    const uid = $props.id();
    const titleId = `${uid}-title`;
    const descId = `${uid}-desc`;

    function close() {
        open = false;
        onClose?.();
    }

    function handleOutsideClick(event: MouseEvent) {
        if (event.target === event.currentTarget && closeOnOutsideClick) {
            close();
        }
    }

    function handleKeyDown(event: KeyboardEvent) {
        if (
            closeOnEscape &&
            event.key === "Escape" &&
            open &&
            openModalStack[openModalStack.length - 1] === modalToken
        ) {
            event.stopPropagation();
            close();
        }
    }

    // Render overlays at the document root so transformed, clipped, or
    // hover-composited ancestors can never trap them below app chrome.
    const portal: Attachment<HTMLDivElement> = (node) => {
        document.body.appendChild(node);
        return () => node.remove();
    };

    // Track modal stacking & lock background scroll while any modal is open
    $effect(() => {
        if (!open) return;
        if (openModalStack.length === 0) {
            savedBodyOverflow = window.getComputedStyle(document.body).overflow;
            document.body.style.overflow = "hidden";
        }
        openModalStack.push(modalToken);
        return () => {
            const idx = openModalStack.lastIndexOf(modalToken);
            if (idx >= 0) openModalStack.splice(idx, 1);
            if (openModalStack.length === 0) {
                document.body.style.overflow = savedBodyOverflow ?? "";
                savedBodyOverflow = null;
            }
        };
    });

    const sizeClasses: Record<ModalSize, string> = {
        sm: "max-w-[24rem] w-full mx-4",
        md: "max-w-[32rem] w-full mx-4",
        lg: "max-w-[48rem] w-full mx-4",
        xl: "max-w-[64rem] w-full mx-4",
        full: "w-full h-full max-w-none rounded-none",
    };
</script>

<svelte:window onkeydown={handleKeyDown} />

{#if open}
    <div
        {@attach portal}
        bind:this={ref}
        class={cn(
            "fixed inset-0 z-70 flex items-center justify-center",
            variant === "bare"
                ? "bg-background/70 backdrop-blur-(--backdrop-blur) p-6"
                : "bg-black/35 backdrop-blur-[2px] p-md",
            // In bare mode there is no panel, so the consumer's `class` styles the backdrop.
            variant === "bare" && className,
        )}
        transition:fade={{ duration: 150, easing: cubicOut }}
        onclick={handleOutsideClick}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={description ? descId : undefined}
        {...restProps}
    >
        {#if variant === "bare"}
            {@render children?.()}
        {:else}
            <!-- Modal panel -->
            <div
                class={cn(
                    "flex flex-col bg-surface-container-lowest border border-border shadow-xl transition-all",
                    overflowVisible ? "overflow-visible" : "overflow-hidden",
                    size === "full" ? "h-full" : "rounded-xl max-h-[90vh]",
                    sizeClasses[size],
                    className,
                )}
                transition:scale={{ duration: 150, start: 0.97, easing: cubicOut }}
            >
                <!-- Header -->
                <div
                    class={cn(
                        "flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-5 py-3.5 md:px-md md:py-3",
                        size !== "full" && "rounded-t-xl",
                    )}
                >
                    <div class="flex min-w-0 items-center gap-2">
                        {#if leading}
                            {@render leading()}
                        {/if}
                        <div class="flex min-w-0 flex-col gap-0.5">
                            {#if title}
                                <h2
                                    id={titleId}
                                    class="truncate text-base md:text-[17px] font-semibold text-foreground leading-tight tracking-tight"
                                >
                                    {title}
                                </h2>
                            {/if}
                            {#if description}
                                <p id={descId} class="truncate text-sm md:text-xs text-muted-foreground">
                                    {description}
                                </p>
                            {/if}
                        </div>
                    </div>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        class="text-muted-foreground hover:text-foreground animate-none"
                        onclick={close}
                        aria-label="Close dialog"
                    >
                        <Icon name="close" fontsize={20} />
                    </Button>
                </div>

                <!-- Body -->
                <div
                    class={cn(
                        "min-h-0 min-w-0 flex-1 px-5 py-4 md:px-md md:py-md text-[15px] md:text-sm text-foreground",
                        overflowVisible
                            ? "overflow-visible"
                            : "overflow-auto [scrollbar-gutter:stable] [scrollbar-width:thin]",
                    )}
                >
                    {@render children?.()}
                </div>

                <!-- Footer -->
                {#if footer}
                    <div
                        class={cn(
                            "flex shrink-0 items-center justify-end gap-sm border-t border-border/60 px-md py-sm bg-surface-container-low/40",
                            size !== "full" && "rounded-b-xl",
                        )}
                    >
                        {@render footer()}
                    </div>
                {/if}
            </div>
        {/if}
    </div>
{/if}
