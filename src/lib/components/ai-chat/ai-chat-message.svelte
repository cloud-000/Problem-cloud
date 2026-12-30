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
        /** Retry handler for the latest retryable inline error part. */
        onretry?: () => void;
    }
</script>

<script lang="ts">
    import { onDestroy } from "svelte";
    import { Icon } from "#lib/components/icon/index.js";
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import { cn } from "#lib/utils.js";
    import { completionNotice } from "#lib/ai/completion.js";
    import { AI_PROVIDER_PRESETS, humanizeModelId } from "#lib/ai/presets.js";
    import { displayPromptFor } from "#lib/ai/quick-actions.js";
    import { HOSTED_PROVIDER_ID, type AIImagePart } from "#lib/ai/types.js";
    import { MATH_REGION_REGEX } from "#lib/utils/math-parser.js";
    import AIChatReasoning from "./ai-chat-reasoning.svelte";

    let {
        message,
        assistantLabel = "Coach",
        continues = false,
        showAssistantByline = true,
        onretry,
    }: AIChatMessageProps = $props();

    let copied = $state(false);
    let copyTimer: ReturnType<typeof setTimeout> | null = null;
    onDestroy(() => {
        if (copyTimer) clearTimeout(copyTimer);
    });

    let assistantText = $derived(
        message.role === "assistant"
            ? message.parts
                  .filter((part) => part.type === "text")
                  .map((part) => part.text)
                  .join("\n")
                  .trim()
            : "",
    );
    let answered = $derived(message.parts.some((part) => part.type === "text" && part.text.trim().length > 0));
    let activeTool = $derived(
        message.parts.some((part) => part.type === "tool" && (part.status === "proposed" || part.status === "running")),
    );
    // Before the first delta there is nothing to render but the byline, which reads
    // as a turn that arrived empty. The thinking row stands in for the answer until
    // one exists, and is replaced by it rather than pushed along by it.
    let awaitingFirstToken = $derived(message.status === "streaming" && !answered && !message.reasoning && !activeTool);

    function formatResolvedModel(resolvedModel?: string): string | null {
        const value = resolvedModel?.trim();
        if (!value) return null;
        if (value === `${HOSTED_PROVIDER_ID}:auto` || value.startsWith(`${HOSTED_PROVIDER_ID}:`)) {
            return "ProblemCloud";
        }
        const sep = value.indexOf(":");
        const providerId = sep > 0 ? value.slice(0, sep) : "";
        const modelId = sep > 0 ? value.slice(sep + 1) : value;
        if (!modelId) return value;
        if (providerId in AI_PROVIDER_PRESETS) {
            const preset = AI_PROVIDER_PRESETS[providerId as keyof typeof AI_PROVIDER_PRESETS];
            if (preset.models[modelId]?.label) return preset.models[modelId].label;
        }
        for (const preset of Object.values(AI_PROVIDER_PRESETS)) {
            if (preset.models[modelId]?.label) return preset.models[modelId].label;
        }
        return humanizeModelId(modelId);
    }

    let modelAttribution = $derived(message.role === "assistant" ? formatResolvedModel(message.resolvedModel) : null);

    const MATH_TEST = new RegExp(MATH_REGION_REGEX.source);

    function hasMath(text: string): boolean {
        return MATH_TEST.test(text);
    }

    function imageGroupAt(startIndex: number): AIImagePart[] {
        const group: AIImagePart[] = [];
        for (let i = startIndex; i < message.parts.length; i += 1) {
            const candidate = message.parts[i];
            if (candidate.type !== "image") break;
            group.push(candidate);
        }
        return group;
    }

    async function copyAssistantText() {
        if (!assistantText) return;
        try {
            await navigator.clipboard.writeText(assistantText);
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

<article
    class={cn(
        "ai-chat-message group/message flex min-w-0 flex-col text-base md:text-[length:var(--density-text-chat,0.9375rem)]",
        message.role === "user"
            ? "ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md border border-border/60 bg-surface-container-low px-4 py-2.5 text-foreground"
            : "max-w-full py-1 text-foreground",
        continues ? "mt-1.5" : "mt-5 first:mt-0",
    )}
>
    {#if message.role === "assistant" && !continues && showAssistantByline}
        <div class="mb-1.5 flex items-center gap-2 text-[13px] md:text-xs font-medium text-muted-foreground">
            <div
                class="flex size-5 items-center justify-center rounded-sm bg-primary-soft text-primary-soft-foreground"
            >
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
        {#if part.type === "image"}
            {#if index === 0 || message.parts[index - 1]?.type !== "image"}
                {const group = $derived(imageGroupAt(index))}
                <div class="mb-2 flex flex-wrap gap-2 last:mb-0">
                    {#each group as image, imageIndex (`${image.name ?? "image"}-${imageIndex}`)}
                        <img
                            src={image.dataUrl}
                            alt={image.name ?? "Attached image"}
                            class={cn(
                                "max-w-full rounded-xl border border-border/50 bg-background/50 object-contain",
                                group.length > 1 ? "max-h-36" : "max-h-48",
                            )}
                        />
                    {/each}
                </div>
            {/if}
        {:else if part.type === "text" && part.text.trim().length > 0}
            {#if message.role === "assistant"}
                <MathStatement text={part.text} format="markdown" class="leading-[1.65] text-foreground" />
            {:else}
                {const displayed = $derived(displayPromptFor(part.text))}
                {#if hasMath(displayed)}
                    <MathStatement
                        text={displayed}
                        format="markdown"
                        class="leading-relaxed text-foreground break-words [overflow-wrap:anywhere]"
                    />
                {:else}
                    <p class="whitespace-pre-wrap leading-relaxed text-foreground break-words [overflow-wrap:anywhere]">
                        {displayed}
                    </p>
                {/if}
            {/if}
        {:else if part.type === "completion"}
            {#if completionNotice(part.reason)}
                <p
                    class="mt-2.5 rounded-xl border border-unsure/30 bg-unsure/10 px-3 py-2 text-[13px] md:text-xs text-foreground"
                    role="status"
                >
                    {completionNotice(part.reason)}
                </p>
            {/if}
        {:else if part.type === "status"}
            <p class="mt-1.5 text-[13px] md:text-xs text-muted-foreground">{part.label}</p>
        {:else if part.type === "error"}
            <div
                class="mt-1.5 flex items-start justify-between gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-[13px] md:text-xs text-destructive"
            >
                <span>{part.message}</span>
                {#if part.retryable && onretry}
                    <button type="button" class="shrink-0 font-medium hover:underline" onclick={onretry}>
                        Retry
                    </button>
                {/if}
            </div>
        {:else if part.type === "tool"}
            {const active = $derived(part.status === "proposed" || part.status === "running")}
            {const failed = $derived(part.status === "failed" || part.status === "cancelled")}
            <div
                class="my-1 inline-flex w-fit max-w-full items-center gap-1.5 rounded-full bg-surface-container/70 px-2.5 py-0.5 text-xs text-muted-foreground"
                role="status"
            >
                {#if active}
                    <Icon
                        name="progress_activity"
                        fontsize={13}
                        class="shrink-0 animate-spin text-muted-foreground/80"
                    />
                {:else if failed}
                    <Icon name="error" fontsize={13} class="shrink-0 text-destructive/80" />
                {:else}
                    <Icon name="menu_book" fontsize={13} class="shrink-0 text-muted-foreground/80" />
                {/if}
                <span class="truncate">{part.summary}</span>
            </div>
        {/if}
    {/each}
    {#if message.status === "streaming" && answered}
        <div class="mt-1 flex items-center gap-1 py-0.5" aria-hidden="true">
            {#each [0, 1, 2] as dot (dot)}
                <span class="size-1 animate-pulse rounded-full bg-primary/70" style="animation-delay: {dot * 160}ms"
                ></span>
            {/each}
        </div>
    {:else if message.role === "assistant" && message.status !== "streaming" && (message.status === "cancelled" || assistantText.length > 0)}
        <div class="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
            {#if message.status === "cancelled"}
                <span class="inline-flex items-center gap-1 rounded-full bg-surface-container px-2 py-0.5 text-[11px]">
                    Response stopped
                </span>
            {/if}
            {#if modelAttribution}
                <span class="max-w-44 truncate text-[11px] text-muted-foreground/75" title={message.resolvedModel}>
                    {modelAttribution}
                </span>
            {/if}
            {#if assistantText.length > 0}
                <button
                    type="button"
                    class={cn(
                        "inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-muted-foreground transition-opacity hover:bg-surface-container hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                        copied
                            ? "opacity-100 text-correct hover:text-correct"
                            : "opacity-100 md:opacity-0 [@media(hover:none)]:opacity-100 group-hover/message:opacity-100",
                    )}
                    onclick={copyAssistantText}
                    aria-label={copied ? "Copied response" : "Copy response"}
                    title={copied ? "Copied" : "Copy response"}
                >
                    <Icon name={copied ? "check" : "content_copy"} fontsize={13} />
                    <span>{copied ? "Copied" : "Copy"}</span>
                </button>
            {/if}
        </div>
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

    @media (prefers-reduced-motion: reduce) {
        .ai-chat-message {
            animation: none;
        }
    }
</style>
