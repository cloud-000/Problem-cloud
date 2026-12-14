<script lang="ts" module>
    import { cn, type WithElementRef } from "#lib/utils.js";
    import type {
        HTMLAnchorAttributes,
        HTMLButtonAttributes,
    } from "svelte/elements";
    import { type VariantProps, tv } from "tailwind-variants";

    export const buttonVariants = tv({
        base: "focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 rounded-lg md:rounded-md border border-transparent text-[15px] md:text-[var(--density-text-sm,0.875rem)] font-medium focus-visible:ring-3 motion-safe:active:not-aria-[haspopup]:translate-y-px aria-invalid:ring-3 [&_svg:not([class*='size-'])]:size-4.5 md:[&_svg:not([class*='size-'])]:size-4 group/button inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-all outline-none select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        variants: {
            variant: {
                default:
                    "border-primary-foreground bg-primary-foreground text-secondary-foreground shadow-sm shadow-primary-foreground/20 hover:border-primary-foreground/90 hover:bg-primary-foreground/90 hover:shadow-md hover:shadow-primary-foreground/25 focus-visible:border-primary-foreground focus-visible:ring-primary-foreground/25 active:shadow-sm",
                primary:
                    "border-transparent bg-primary text-primary-foreground shadow-sm hover:bg-primary-foreground hover:text-secondary-foreground hover:shadow-md hover:shadow-primary-foreground/25 focus-visible:border-primary-foreground focus-visible:ring-primary-foreground/25 active:shadow-sm",
                outline:
                    "border-border bg-background hover:bg-muted hover:text-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50 aria-expanded:bg-muted aria-expanded:text-foreground shadow-xs",
                secondary:
                    "bg-secondary text-secondary-foreground hover:bg-secondary/80 aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
                ghost: "hover:bg-muted hover:text-foreground dark:hover:bg-muted/50 aria-expanded:bg-muted aria-expanded:text-foreground",
                destructive:
                    "bg-destructive/10 hover:bg-destructive/20 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/20 text-destructive focus-visible:border-destructive/40 dark:hover:bg-destructive/30",
                link: "text-primary-foreground underline-offset-4 hover:underline",
            },
            size: {
                default:
                    "h-11 md:h-[var(--density-control-h,2.25rem)] gap-2 md:gap-1.5 px-4 md:px-3.5 in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-3 md:has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-3 md:has-data-[icon=inline-start]:pl-2.5",
                xs: "h-8 md:h-[var(--density-control-xs-h,1.5rem)] gap-1 rounded-[min(var(--radius-md),8px)] px-2.5 md:px-2 text-[13px] md:text-[var(--density-text-xs,0.75rem)] in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-2 md:has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-2 md:has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5 md:[&_svg:not([class*='size-'])]:size-3",
                sm: "h-10 md:h-[var(--density-control-sm-h,2rem)] gap-1.5 md:gap-1 rounded-lg md:rounded-[min(var(--radius-md),10px)] px-3 md:px-2.5 text-sm md:text-[var(--density-text-sm,0.875rem)] in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-2 md:has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-2 md:has-data-[icon=inline-start]:pl-1.5",
                lg: "h-12 md:h-[var(--density-control-lg-h,2.5rem)] gap-2 md:gap-1.5 px-5 md:px-4 text-base md:text-[var(--density-text-sm,0.875rem)] has-data-[icon=inline-end]:pr-3.5 md:has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3.5 md:has-data-[icon=inline-start]:pl-3",
                icon: "size-11 md:size-[var(--density-control-h,2.25rem)]",
                "icon-xs":
                    "size-8 md:size-[var(--density-control-xs-h,1.5rem)] rounded-[min(var(--radius-md),8px)] in-data-[slot=button-group]:rounded-md [&_svg:not([class*='size-'])]:size-3.5 md:[&_svg:not([class*='size-'])]:size-3",
                "icon-sm":
                    "size-10 md:size-[var(--density-control-sm-h,2rem)] rounded-lg md:rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-md",
                "icon-lg": "size-12 md:size-[var(--density-control-lg-h,2.5rem)]",
            },
        },
        defaultVariants: {
            variant: "default",
            size: "default",
        },
    });

    export type ButtonVariant = VariantProps<typeof buttonVariants>["variant"];
    export type ButtonSize = VariantProps<typeof buttonVariants>["size"];

    export type ButtonProps = WithElementRef<HTMLButtonAttributes> &
        WithElementRef<HTMLAnchorAttributes> & {
            variant?: ButtonVariant;
            size?: ButtonSize;
        };
</script>

<script lang="ts">
    let {
        class: className,
        variant = "default",
        size = "default",
        ref = $bindable(null),
        href = undefined,
        type = "button",
        disabled,
        children,
        ...restProps
    }: ButtonProps = $props();
</script>

{#if href}
    <a
        bind:this={ref}
        data-slot="button"
        class={cn(buttonVariants({ variant, size }), className)}
        href={disabled ? undefined : href}
        aria-disabled={disabled}
        role={disabled ? "link" : undefined}
        tabindex={disabled ? -1 : undefined}
        {...restProps}
    >
        {@render children?.()}
    </a>
{:else}
    <button
        bind:this={ref}
        data-slot="button"
        class={cn(buttonVariants({ variant, size }), className)}
        {type}
        {disabled}
        {...restProps}
    >
        {@render children?.()}
    </button>
{/if}
