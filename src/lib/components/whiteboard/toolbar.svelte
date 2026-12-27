<script lang="ts" module>
    import type { WhiteboardToolKind } from "#lib/state/whiteboard.svelte.js";

    const TOOLS: { kind: WhiteboardToolKind; icon: string; title: string }[] = [
        { kind: "select", icon: "arrow_selector_tool", title: "Select / marquee" },
        { kind: "pan", icon: "pan_tool", title: "Pan canvas" },
        { kind: "pen", icon: "draw", title: "Freehand pen" },
        { kind: "line", icon: "timeline", title: "Line" },
        { kind: "rectangle", icon: "rectangle", title: "Rectangle" },
        { kind: "arc", icon: "architecture", title: "Compass / arc" },
        { kind: "point", icon: "fiber_manual_record", title: "Point" },
        { kind: "label", icon: "text_fields", title: "Label" },
        { kind: "eraser", icon: "ink_eraser", title: "Eraser" },
    ];
</script>

<script lang="ts">
    import { cn } from "#lib/utils.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Theme } from "#lib/utils/Theme.svelte.js";
    import type { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";
    import { hasWhiteboardInspector } from "./control-policy";
    import { previewSwatchColor, themeInk } from "./palette";

    let {
        store,
        class: className,
        orientation = "horizontal",
        showPan = true,
        onProperties,
        propertiesOpen = false,
    }: {
        store: WhiteboardStore;
        class?: string;
        orientation?: "horizontal" | "vertical";
        showPan?: boolean;
        onProperties?: () => void;
        propertiesOpen?: boolean;
    } = $props();

    const propertiesAvailable = $derived(hasWhiteboardInspector(store));
    // Preview the stroke color through the same ink rule the canvas paints
    // with, so the dot matches the board in both themes.
    const strokePreview = $derived(
        previewSwatchColor(
            store.strokeColor,
            themeInk(Theme.currentTheme?.theme, Theme.themes.get("light")?.theme, Theme.isDark),
        ),
    );

    let scroller = $state<HTMLDivElement | null>(null);
    let canScrollLeft = $state(false);
    let canScrollRight = $state(false);

    function updateScrollIndicators() {
        if (!scroller || orientation !== "horizontal") {
            canScrollLeft = false;
            canScrollRight = false;
            return;
        }
        canScrollLeft = scroller.scrollLeft > 2;
        canScrollRight = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 2;
    }

    function scrollByDirection(direction: -1 | 1) {
        if (!scroller) return;
        scroller.scrollBy({ left: direction * 120, behavior: "smooth" });
    }

    $effect(() => {
        if (!scroller || orientation !== "horizontal") return;
        void propertiesAvailable;
        void showPan;
        updateScrollIndicators();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(updateScrollIndicators);
        observer.observe(scroller);
        return () => observer.disconnect();
    });
</script>

<div
    class={cn(
        "relative flex items-center rounded-xl border border-border/60 bg-surface-container-lowest/95 p-1 shadow-sm backdrop-blur-(--backdrop-blur)",
        orientation === "vertical" ? "flex-col gap-0.5" : "max-w-full flex-row",
        className,
    )}
    role="toolbar"
    aria-label="Whiteboard tools"
    aria-orientation={orientation}
>
    {#if orientation === "horizontal" && canScrollLeft}
        <Button
            variant="ghost"
            size="icon-xs"
            class="mr-0.5 size-7 shrink-0"
            title="Scroll tools left"
            aria-label="Scroll tools left"
            onclick={() => scrollByDirection(-1)}
        >
            <Icon name="chevron_left" fontsize={18} aria-hidden="true" />
        </Button>
    {/if}

    <div
        bind:this={scroller}
        onscroll={updateScrollIndicators}
        class={cn(
            "flex items-center gap-0.5",
            orientation === "vertical"
                ? "flex-col"
                : "min-w-0 flex-1 flex-row overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        )}
    >
        {#each TOOLS as tool (tool.kind)}
            {#if showPan || tool.kind !== "pan"}
                <Button
                    variant={store.toolKind === tool.kind ? "default" : "ghost"}
                    size="icon-sm"
                    class={orientation === "horizontal" ? "size-9 shrink-0 md:size-8" : "shrink-0"}
                    title={tool.title}
                    aria-label={tool.title}
                    aria-pressed={store.toolKind === tool.kind}
                    onclick={() => store.setTool(tool.kind)}
                >
                    <Icon name={tool.icon} aria-hidden="true" />
                </Button>
            {/if}
        {/each}

        {#if onProperties && propertiesAvailable}
            <div
                class={orientation === "vertical" ? "my-1 h-px w-6 bg-border/60" : "mx-0.5 h-5 w-px shrink-0 bg-border/60"}
            ></div>
            <Button
                variant={propertiesOpen ? "default" : "ghost"}
                size="icon-sm"
                class={orientation === "horizontal" ? "size-9 shrink-0 md:size-8" : "shrink-0"}
                title="Properties"
                aria-label="Open properties"
                aria-expanded={propertiesOpen}
                onclick={onProperties}
            >
                <span class="relative flex size-4 items-center justify-center">
                    <Icon name="tune" aria-hidden="true" />
                    <span
                        class="absolute -bottom-1 -right-1 size-2 rounded-full border border-surface-container-lowest"
                        style:background-color={strokePreview}
                    ></span>
                </span>
            </Button>
        {/if}
    </div>

    {#if orientation === "horizontal" && canScrollRight}
        <Button
            variant="ghost"
            size="icon-xs"
            class="ml-0.5 size-7 shrink-0"
            title="Scroll tools right"
            aria-label="Scroll tools right"
            onclick={() => scrollByDirection(1)}
        >
            <Icon name="chevron_right" fontsize={18} aria-hidden="true" />
        </Button>
    {/if}
</div>
