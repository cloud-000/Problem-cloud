<script lang="ts" module>
    import type { NormalizedAIMessage } from "#lib/ai/types.js";

    export interface AIChatMessageProps {
        message: NormalizedAIMessage;
        assistantLabel?: string;
        /**
         * Whether the turn above this one has the same role. A run of assistant
         * turns is one speaker talking, so only the first of a run is attributed —
         * repeating the byline on every turn reads as several different coaches.
         */
        continues?: boolean;
        /** Hide the assistant speaker header when the surrounding sheet already names it. */
        showAssistantByline?: boolean;
    }
</script>

<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import { cn } from "#lib/utils.js";
    import { completionNotice } from "#lib/ai/completion.js";
    import AIChatReasoning from "./ai-chat-reasoning.svelte";

    let {
        message,
        assistantLabel = "Coach",
        continues = false,
        showAssistantByline = true,
    }: AIChatMessageProps = $props();

    let answered = $derived(
        message.parts.some((part) => part.type === "text" && part.text.trim().length > 0),
    );
    // Before the first delta there is nothing to render but the byline, which reads
    // as a turn that arrived empty. The thinking row stands in for the answer until
    // one exists, and is replaced by it rather than pushed along by it.
    let awaitingFirstToken = $derived(
        message.status === "streaming" && !answered && !message.reasoning,
    );
</script>

<article
    class={cn(
        "ai-chat-message flex min-w-0 flex-col text-base md:text-[var(--density-text-chat,0.9375rem)]",
        message.role === "user"
            ? "ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md border border-border/60 bg-surface-container-low px-4 py-2.5 text-foreground"
            : "max-w-full py-1 text-foreground",
        continues ? "mt-1.5" : "mt-5 first:mt-0",
    )}
>
    {#if message.role === "assistant" && !continues && showAssistantByline}
        <div class="mb-1.5 flex items-center gap-2 text-[13px] md:text-xs font-medium text-muted-foreground">
            <div class="flex size-5 items-center justify-center rounded-md bg-primary text-primary-foreground">
                <Icon name="auto_awesome" fontsize={13} fill />
            </div>
            <span>{assistantLabel}</span>
        </div>
    {/if}
    {#if message.reasoning}
        <AIChatReasoning trace={message.reasoning} {answered} />
    {/if}
    {#if awaitingFirstToken}
        <div class="flex items-center gap-1.5 py-1.5" aria-label="Thinking">
            {#each [0, 1, 2] as dot (dot)}
                <span
                    class="size-1.5 animate-pulse rounded-full bg-muted-foreground/60"
                    style="animation-delay: {dot * 160}ms"
                ></span>
            {/each}
        </div>
    {/if}
    {#each message.parts as part, index (`${part.type}-${index}`)}
        {#if part.type === "text" && part.text.trim().length > 0}
            {#if message.role === "assistant"}
                <MathStatement
                    text={part.text}
                    format="markdown"
                    class="leading-[1.65] text-foreground"
                />
            {:else}
                <p class="whitespace-pre-wrap leading-relaxed text-foreground break-words [overflow-wrap:anywhere]">{part.text.trim()}</p>
            {/if}
        {:else if part.type === "completion"}
            {#if completionNotice(part.reason)}
                <p class="mt-2.5 rounded-xl border border-unsure/30 bg-unsure/10 px-3 py-2 text-[13px] md:text-xs text-foreground" role="status">
                    {completionNotice(part.reason)}
                </p>
            {/if}
        {:else if part.type === "status"}
            <p class="mt-1.5 text-[13px] md:text-xs text-muted-foreground">{part.label}</p>
        {:else if part.type === "error"}
            <p
                class="mt-1.5 rounded-xl bg-destructive/10 px-3 py-2 text-[13px] md:text-xs text-destructive"
            >
                {part.message}
            </p>
        {:else if part.type === "tool"}
            <div
                class="mt-1.5 flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-surface-container px-3.5 py-2 text-[13px] md:text-xs text-muted-foreground"
            >
                <span class="truncate">{part.summary}</span>
                <span class="shrink-0 font-medium capitalize">{part.status}</span>
            </div>
        {/if}
    {/each}
    {#if message.status === "streaming" && answered}
        <!-- A caret rather than a dot on its own line: the answer is still being
             written, and the mark belongs at the end of the writing. -->
        <span
            class="ai-chat-caret mt-0.5 inline-block h-4 w-[2px] rounded-full bg-primary-foreground align-text-bottom"
            aria-hidden="true"
        ></span>
    {/if}
</article>

<style>
    .ai-chat-message {
        animation: ai-chat-message-in 160ms ease-out both;
    }

    @keyframes ai-chat-message-in {
        from {
            opacity: 0;
            transform: translateY(4px);
        }
        to {
            opacity: 1;
            transform: none;
        }
    }

    .ai-chat-caret {
        animation: ai-chat-caret-blink 1s steps(2, start) infinite;
    }

    @keyframes ai-chat-caret-blink {
        to {
            opacity: 0;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .ai-chat-message,
        .ai-chat-caret {
            animation: none;
        }
    }
</style>
