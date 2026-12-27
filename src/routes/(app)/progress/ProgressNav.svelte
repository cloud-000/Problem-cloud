<script lang="ts">
    import { resolve } from "$app/paths";
    import { cn } from "#lib/utils.js";

    export type ProgressView = "overview" | "review" | "history";

    let { active }: { active: ProgressView | null | undefined } = $props();

    const tabClass =
        "inline-flex min-h-10 md:min-h-0 shrink-0 items-center justify-center border-b-2 -mb-px px-1.5 md:px-1 py-2.5 md:py-2 text-[15px] md:text-sm font-medium transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50";
</script>

<nav
    aria-label="Progress views"
    class="flex min-w-0 gap-3 sm:gap-6 overflow-x-auto overflow-y-hidden border-b border-border"
>
    <a
        href={resolve("progress")}
        aria-current={active === "overview" ? "page" : undefined}
        class={cn(
            tabClass,
            active === "overview"
                ? "border-primary text-primary-soft-foreground font-semibold"
                : "border-transparent text-muted-foreground hover:text-foreground",
        )}>Overview</a
    >
    <a
        href={resolve("progress?view=review")}
        aria-current={active === "review" ? "page" : undefined}
        class={cn(
            tabClass,
            active === "review"
                ? "border-primary text-primary-soft-foreground font-semibold"
                : "border-transparent text-muted-foreground hover:text-foreground",
        )}>Review</a
    >
    <a
        href={resolve("history")}
        aria-current={active === "history" ? "page" : undefined}
        class={cn(
            tabClass,
            active === "history"
                ? "border-primary text-primary-soft-foreground font-semibold"
                : "border-transparent text-muted-foreground hover:text-foreground",
        )}>Problem log</a
    >
</nav>
