<script lang="ts">
    import { onDestroy } from "svelte";
    import { Icon } from "#lib/components/icon/index.js";
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import { cn, formatProblemText } from "#lib/utils.js";
    import { formatProblemForCopy, type CopyableProblem } from "./problem-copy";

    type Props = {
        problem: CopyableProblem;
        /**
         * Strip trailing AoPS embedded `\textbf{(A)}...` choices from the displayed
         * statement (e.g. when choices are rendered separately below). Copying
         * always formats statement + MCQ choices cleanly regardless of this flag.
         */
        stripChoices?: boolean;
        /** Show the raw statement source instead of rendered math. */
        showRaw?: boolean;
        /** Classes for the outer `group/statement` container. */
        class?: string;
        /** Classes for the rendered `<MathStatement>`. */
        statementClass?: string;
        /** Classes for the raw `<pre>` element when `showRaw` is true. */
        rawClass?: string;
        /** Classes for the hover-reveal action row beneath the statement. */
        actionsClass?: string;
    };

    let {
        problem,
        stripChoices = false,
        showRaw = false,
        class: className = "",
        statementClass = "",
        rawClass = "",
        actionsClass = "",
    }: Props = $props();

    let copied = $state(false);
    let copyTimer: ReturnType<typeof setTimeout> | null = null;

    let rawStatement = $derived(problem.statement ?? "");
    let displayText = $derived(stripChoices ? formatProblemText(rawStatement, true) : rawStatement);
    let copyText = $derived(formatProblemForCopy(problem));

    $effect(() => {
        void copyText;
        copied = false;
        if (copyTimer) {
            clearTimeout(copyTimer);
            copyTimer = null;
        }
    });

    onDestroy(() => {
        if (copyTimer) clearTimeout(copyTimer);
    });

    async function copyProblem() {
        if (!copyText) return;
        try {
            await navigator.clipboard.writeText(copyText);
            copied = true;
            if (copyTimer) clearTimeout(copyTimer);
            copyTimer = setTimeout(() => {
                copied = false;
                copyTimer = null;
            }, 1800);
        } catch {
            // Clipboard access may be blocked in insecure contexts.
        }
    }
</script>

<div class={cn("group/statement flex min-w-0 flex-col", className)}>
    {#if showRaw}
        <pre
            class={cn(
                "min-w-0 overflow-x-auto rounded-lg border border-border/60 bg-surface-container-low p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-words text-foreground",
                rawClass,
            )}>{rawStatement}</pre>
    {:else}
        <MathStatement text={displayText} class={cn("min-w-0 type-problem text-foreground", statementClass)} />
    {/if}

    {#if copyText.length > 0}
        <div class={cn("mt-1.5 flex items-center gap-1", actionsClass)}>
            <button
                type="button"
                class={cn(
                    "-ml-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-muted-foreground transition-opacity hover:bg-surface-container hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                    copied
                        ? "opacity-100 text-correct hover:text-correct"
                        : "opacity-100 md:opacity-0 [@media(hover:none)]:opacity-100 group-hover/statement:opacity-100",
                )}
                onclick={copyProblem}
                aria-label={copied ? "Copied problem" : "Copy problem"}
                title={copied ? "Copied" : "Copy problem"}
            >
                <Icon name={copied ? "check" : "content_copy"} fontsize={13} />
                <span>{copied ? "Copied" : "Copy"}</span>
            </button>
        </div>
    {/if}
</div>
