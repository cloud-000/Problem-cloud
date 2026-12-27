<script lang="ts" module>
    import { cn, type WithElementRef } from "#lib/utils.js";
    import type { HTMLAttributes } from "svelte/elements";
    import { iconHref } from "./assets.js";

    export type IconProps = WithElementRef<Omit<HTMLAttributes<HTMLSpanElement>, "children">> & {
        name?: string;
        fill?: boolean;
        fontsize?: string | number;
        color?: string;
        weight?: number;
        grade?: number;
        opticalSize?: number;
    };
</script>

<script lang="ts">
    let {
        ref = $bindable(null),
        class: className,
        name,
        fill = false,
        fontsize = 24,
        color,
        weight = 400,
        grade = 0,
        opticalSize = 24,
        style,
        role,
        "aria-label": ariaLabel,
        "aria-labelledby": ariaLabelledby,
        "aria-hidden": ariaHidden,
        ...restProps
    }: IconProps = $props();

    let href = $derived(name ? iconHref(name, { fill, weight, grade, opticalSize }) : "");
    let isDecorative = $derived(!ariaLabel && !ariaLabelledby);
    let computedAriaHidden = $derived(ariaHidden !== undefined ? ariaHidden : isDecorative ? true : undefined);
    let computedRole = $derived(role ?? (!isDecorative ? "img" : undefined));
    let computedStyle = $derived(
        [
            color ? `color: ${color}` : "",
            fontsize !== undefined ? `font-size: ${typeof fontsize === "number" ? `${fontsize}px` : fontsize}` : "",
            style,
        ]
            .filter(Boolean)
            .join("; "),
    );
</script>

<span
    bind:this={ref}
    data-slot="icon"
    role={computedRole}
    aria-label={ariaLabel}
    aria-labelledby={ariaLabelledby}
    aria-hidden={computedAriaHidden}
    class={cn(
        "relative inline-flex items-center justify-center align-middle leading-none size-[1em] select-none",
        className,
    )}
    style={computedStyle || undefined}
    {...restProps}
>
    {#if href}
        <!-- Like the former font glyph, artwork follows fontsize independently
             of the wrapper's box and ancestor buttons' generic SVG sizing. -->
        <svg style="width: 1em; height: 1em; flex-shrink: 0;" fill="currentColor" aria-hidden="true" focusable="false">
            <use {href} />
        </svg>
    {/if}
</span>
