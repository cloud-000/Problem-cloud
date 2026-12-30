<script lang="ts" module>
    import type { AIChatController } from "./types";

    export interface AIChatComposerProps {
        controller: AIChatController;
        placeholder?: string;
        assistantLabel?: string;
        /**
         * Collapse the card to a single row — textarea, model picker, and send
         * on one line — instead of a textarea above its own toolbar. For a
         * composer standing in for a control the size of a text input, where the
         * full card is four times the height of what it replaced and the
         * difference lands as a layout jump. It still grows with the draft; only
         * the resting height changes.
         */
        compact?: boolean;
        textareaRef?: HTMLTextAreaElement | null;
        class?: string;
    }
</script>

<script lang="ts">
    import type { Attachment } from "svelte/attachments";
    import { MAX_USER_IMAGES } from "#lib/ai/images.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { cn } from "#lib/utils.js";
    import AIChatModelPicker from "./ai-chat-model-picker.svelte";

    const MAX_HEIGHT = 160;

    let {
        controller,
        placeholder = "Ask anything…",
        assistantLabel = "Assistant",
        compact = false,
        textareaRef = $bindable(null),
        class: className,
    }: AIChatComposerProps = $props();

    let fileInputRef = $state<HTMLInputElement | null>(null);
    let draggingFiles = $state(false);
    let imageNotice = $state<string | null>(null);

    let supportsImages = $derived(Boolean(controller.addDraftImages));
    let draftImages = $derived(controller.draftImages ?? []);
    let canAttachMore = $derived(supportsImages && !controller.streaming && draftImages.length < MAX_USER_IMAGES);
    let canSend = $derived(controller.draft.trim().length > 0 || draftImages.length > 0);

    // When a mid-stream failure already rendered an inline error inside the last
    // assistant bubble (which carries its own Retry action), omit the duplicate banner.
    let errorShownInTranscript = $derived.by(() => {
        const error = controller.error;
        if (!error) return false;
        const last = controller.messages.at(-1);
        return Boolean(
            last?.role === "assistant" &&
            last.parts.some((part) => part.type === "error" && part.message === error.message),
        );
    });

    function fitToContent(node: HTMLTextAreaElement) {
        // At zero content width even the placeholder wraps to about one
        // character per line, so scrollHeight overshoots and pins the box at
        // max height. That is the state on mount inside a panel whose reveal
        // transition animates width up from 0 — `trackWidth` re-measures as
        // soon as real width lands.
        if (node.clientWidth === 0) return;
        node.style.height = "auto";
        const nextHeight = Math.min(node.scrollHeight, MAX_HEIGHT);
        node.style.height = `${nextHeight}px`;
        node.style.overflowY = node.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
    }

    // Reads no reactive state, so it sets up once per mount rather than being
    // rebuilt on every keystroke. Width changes (panel reveal, panel drag,
    // viewport resize) re-wrap the draft; height changes are ignored, since
    // `fitToContent` writes height itself and would otherwise feed itself.
    const trackWidth: Attachment<HTMLTextAreaElement> = (node) => {
        let width = node.clientWidth;
        const observer = new ResizeObserver(() => {
            if (node.clientWidth === width) return;
            width = node.clientWidth;
            fitToContent(node);
        });
        observer.observe(node);
        fitToContent(node);
        return () => observer.disconnect();
    };

    // Re-runs on every draft change, covering programmatic ones like `send()`
    // clearing the draft, which raise no DOM event. Nothing to tear down, so
    // the per-keystroke re-run costs only the measurement.
    const trackDraft: Attachment<HTMLTextAreaElement> = (node) => {
        void controller.draft;
        fitToContent(node);
    };

    async function handleFiles(files: readonly File[]) {
        if (!controller.addDraftImages || files.length === 0) return;
        imageNotice = await controller.addDraftImages(files);
    }

    function handleFileInputChange(event: Event) {
        const input = event.currentTarget as HTMLInputElement;
        const files = input.files ? Array.from(input.files) : [];
        input.value = "";
        if (files.length > 0) {
            void handleFiles(files);
        }
    }

    function handlePaste(event: ClipboardEvent) {
        if (!supportsImages || controller.streaming) return;
        const clipboard = event.clipboardData;
        if (!clipboard) return;
        const imageFiles: File[] = [];
        if (clipboard.items) {
            for (const item of Array.from(clipboard.items)) {
                if (item.kind === "file" && item.type.startsWith("image/")) {
                    const file = item.getAsFile();
                    if (file) imageFiles.push(file);
                }
            }
        }
        if (imageFiles.length === 0 && clipboard.files) {
            for (const file of Array.from(clipboard.files)) {
                if (file.type.startsWith("image/")) imageFiles.push(file);
            }
        }
        if (imageFiles.length > 0) {
            event.preventDefault();
            void handleFiles(imageFiles);
        }
    }

    function hasDraggedFiles(event: DragEvent): boolean {
        const types = event.dataTransfer?.types;
        return Boolean(types && Array.from(types).includes("Files"));
    }

    function handleDragOver(event: DragEvent) {
        if (!supportsImages || controller.streaming || !hasDraggedFiles(event)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        draggingFiles = true;
    }

    function handleDragLeave(event: DragEvent) {
        if (!draggingFiles) return;
        const currentTarget = event.currentTarget as HTMLElement;
        const related = event.relatedTarget as Node | null;
        if (related && currentTarget.contains(related)) return;
        draggingFiles = false;
    }

    function handleDrop(event: DragEvent) {
        draggingFiles = false;
        if (!supportsImages || controller.streaming) return;
        if (!hasDraggedFiles(event)) return;
        event.preventDefault();
        const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
        const imageFiles = files.filter((file) => file.type.startsWith("image/"));
        if (imageFiles.length > 0) {
            void handleFiles(imageFiles);
        }
    }

    function sendOrStop() {
        if (controller.streaming) {
            controller.stop();
        } else if (canSend) {
            imageNotice = null;
            void controller.send();
        }
    }

    function keydown(event: KeyboardEvent) {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            if (canSend && !controller.streaming) {
                imageNotice = null;
                void controller.send();
            }
        }
    }
</script>

<!-- The wrapper's padding is click-through so a composer floating over the
     transcript never eats scroll gestures around its edges; the card and the
     error banner opt back in. -->
<div class={cn("pointer-events-none shrink-0 bg-transparent px-4", compact ? "pb-3 pt-1.5" : "pb-3.5 pt-2", className)}>
    {#if controller.error && !errorShownInTranscript}
        <div
            class="pointer-events-auto mb-2 flex items-start justify-between gap-2 rounded-xl bg-destructive/10 px-3.5 py-2.5 text-[13px] md:text-xs text-destructive"
        >
            <span>{controller.error.message}</span>
            {#if controller.error.retryable}
                <button class="shrink-0 font-medium hover:underline" type="button" onclick={() => controller.retry()}>
                    Retry
                </button>
            {/if}
        </div>
    {/if}
    {#if imageNotice}
        <div
            role="status"
            class="pointer-events-auto mb-2 flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-surface-container px-3 py-1.5 text-[13px] md:text-xs text-muted-foreground"
        >
            <span>{imageNotice}</span>
            <button
                type="button"
                class="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-container-high hover:text-foreground"
                onclick={() => (imageNotice = null)}
                aria-label="Dismiss notice"
            >
                <Icon name="close" fontsize={14} />
            </button>
        </div>
    {/if}
    {#if supportsImages}
        <input
            bind:this={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            class="sr-only"
            tabindex="-1"
            aria-hidden="true"
            onchange={handleFileInputChange}
        />
    {/if}
    <!-- Compact keeps every control, on one line instead of two: the picker and
         send move up beside the textarea rather than onto a toolbar of their own.
         `items-end` so they stay pinned to the last line as the draft grows. -->
    <div
        role="group"
        aria-label={`Compose message for ${assistantLabel}`}
        class={cn(
            "pointer-events-auto overflow-visible rounded-xl border border-border bg-surface-container-lowest shadow-sm transition-colors focus-within:border-ring/70 focus-within:shadow-md",
            draggingFiles && "border-primary bg-primary/5",
        )}
        ondragover={handleDragOver}
        ondragleave={handleDragLeave}
        ondrop={handleDrop}
    >
        {#if draftImages.length > 0}
            <div
                class={cn(
                    "flex flex-wrap items-center gap-2 overflow-x-auto",
                    compact ? "px-3 pt-2.5 pb-1" : "px-3.5 pt-3 pb-1",
                )}
            >
                {#each draftImages as image, index (`${image.name ?? "img"}-${index}`)}
                    <div class="relative shrink-0">
                        <img
                            src={image.dataUrl}
                            alt={image.name ?? "Attached image"}
                            class="size-14 rounded-lg border border-border/70 bg-surface-container object-cover"
                        />
                        {#if controller.removeDraftImage}
                            <button
                                type="button"
                                class="absolute -right-1.5 -top-1.5 inline-flex size-5 items-center justify-center rounded-full border border-border/70 bg-surface-container-lowest text-foreground shadow-sm transition-colors hover:bg-surface-container-high focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                onclick={() => controller.removeDraftImage?.(index)}
                                aria-label="Remove attached image"
                            >
                                <Icon name="close" fontsize={12} />
                            </button>
                        {/if}
                    </div>
                {/each}
            </div>
        {/if}
        {#if compact}
            <div class={cn("flex items-end gap-1.5 p-1.5 pl-3.5", draftImages.length > 0 && "pt-1")}>
                <textarea
                    bind:this={textareaRef}
                    bind:value={controller.draft}
                    rows="1"
                    class="block max-h-40 min-h-10 md:min-h-9 w-full min-w-0 flex-1 resize-none border-0 bg-transparent px-0 py-2 md:py-1.5 text-base md:text-[length:var(--density-text-chat,0.9375rem)] leading-6 shadow-none outline-none ring-0 placeholder:text-muted-foreground/80 focus:border-0 focus:ring-0"
                    {placeholder}
                    aria-label={`Message ${assistantLabel}`}
                    onkeydown={keydown}
                    onpaste={handlePaste}
                    {@attach trackWidth}
                    {@attach trackDraft}></textarea>
                <div class="flex h-10 md:h-9 shrink-0 items-center gap-1">
                    {#if supportsImages}
                        {@render attachImageButton()}
                    {/if}
                    <AIChatModelPicker {controller} compact />
                    {@render sendButton()}
                </div>
            </div>
        {:else}
            <textarea
                bind:this={textareaRef}
                bind:value={controller.draft}
                rows="1"
                class={cn(
                    "block max-h-40 min-h-12 w-full resize-none border-0 bg-transparent px-4 pb-1.5 text-base md:text-[length:var(--density-text-chat,0.9375rem)] leading-6 shadow-none outline-none ring-0 placeholder:text-muted-foreground/80 focus:border-0 focus:ring-0",
                    draftImages.length > 0 ? "pt-2" : "pt-3.5",
                )}
                {placeholder}
                aria-label={`Message ${assistantLabel}`}
                onkeydown={keydown}
                onpaste={handlePaste}
                {@attach trackWidth}
                {@attach trackDraft}></textarea>
            <div class="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
                <div class="flex min-w-0 items-center gap-1">
                    {#if supportsImages}
                        {@render attachImageButton()}
                    {/if}
                    <AIChatModelPicker {controller} />
                </div>
                {@render sendButton()}
            </div>
        {/if}
    </div>
</div>

{#snippet attachImageButton()}
    <button
        type="button"
        class={cn(
            "inline-flex shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-container-high hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40",
            compact ? "size-9 md:size-8" : "size-8 md:size-7",
        )}
        onclick={() => fileInputRef?.click()}
        disabled={!canAttachMore}
        aria-label="Attach image"
        title="Attach image (or paste)"
    >
        <Icon name="image" fontsize={18} />
    </button>
{/snippet}

{#snippet sendButton()}
    <Button
        variant="primary"
        size="icon-sm"
        class="size-10 md:size-8 shrink-0 rounded-full shadow-none"
        onclick={sendOrStop}
        disabled={!controller.streaming && !canSend}
        aria-label={controller.streaming ? "Stop response" : "Send message"}
    >
        <Icon name={controller.streaming ? "stop" : "arrow_upward"} fontsize={19} fill />
    </Button>
{/snippet}
