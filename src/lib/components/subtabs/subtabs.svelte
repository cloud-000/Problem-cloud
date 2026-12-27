<script lang="ts" module>
    import { cn, type WithElementRef } from "#lib/utils.js";
    import type { HTMLAttributes } from "svelte/elements";
    import { setContext, getContext } from "svelte";

    export const SUBTABS_CONTEXT_KEY = Symbol("subtabs");

    export type SubtabsSize = "sm" | "md";

    export interface SubtabsContext {
        value: string;
        variant: "line" | "pill" | "card";
        orientation: "horizontal" | "vertical";
        size: SubtabsSize;
    }

    export function useSubtabs() {
        const context = getContext<SubtabsContext | undefined>(SUBTABS_CONTEXT_KEY);
        if (!context) {
            throw new Error("Subtabs child components must be used within a <Subtabs.Root>");
        }
        return context;
    }

    export type SubtabsProps = WithElementRef<HTMLAttributes<HTMLDivElement>> & {
        value: string;
        variant?: "line" | "pill" | "card";
        orientation?: "horizontal" | "vertical";
        size?: SubtabsSize;
        /** Render as an inline toolbar control (no full-width column wrapper or gap). */
        inline?: boolean;
        onchange?: (value: string) => void;
    };
</script>

<script lang="ts">
    let {
        ref = $bindable(null),
        class: className,
        value = $bindable(),
        variant = "line",
        orientation = "horizontal",
        size = "md",
        inline = false,
        onchange,
        children,
        ...restProps
    }: SubtabsProps = $props();

    // Establish context with getters and setters to bind back to the props
    setContext<SubtabsContext>(SUBTABS_CONTEXT_KEY, {
        get value() {
            return value;
        },
        set value(val: string) {
            if (value !== val) {
                value = val;
                onchange?.(val);
            }
        },
        get variant() {
            return variant;
        },
        get orientation() {
            return orientation;
        },
        get size() {
            return size;
        },
    });
</script>

<div
    bind:this={ref}
    data-slot="subtabs-root"
    data-variant={variant}
    data-orientation={orientation}
    data-size={size}
    class={cn(
        inline
            ? "inline-flex shrink-0"
            : ["flex w-full", orientation === "vertical" ? "flex-row gap-6" : "flex-col gap-4"],
        className,
    )}
    {...restProps}
>
    {@render children?.()}
</div>
