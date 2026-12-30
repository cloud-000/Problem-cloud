<script lang="ts">
    import { settings } from "#lib/state/settings.svelte.js";
    import { ensureKaTeX, getKaTeX, isKaTeXReady } from "#lib/utils/katex-loader.js";
    import { installKaTeXCopyHandler } from "#lib/utils/katex-copy.js";
    import { hasMacroDefinition, renderMathInElementSafe } from "#lib/utils/katex-render.js";
    import { onMount, type Snippet } from "svelte";

    let {
        class: className = "",
        html: htmlProp = undefined,
        children,
    }: {
        class?: string;
        /**
         * Direct HTML string fast-path (used by MathStatement). Avoids rendering
         * a duplicate hidden `sourceEl`, avoids double SSR HTML, and skips
         * `MutationObserver` altogether.
         */
        html?: string;
        children?: Snippet;
    } = $props();

    let sourceEl = $state<HTMLDivElement | null>(null);
    let renderEl = $state<HTMLDivElement | null>(null);
    let mounted = $state(false);
    let katexVersion = $state(0);

    const FRAME_BUDGET_MS = 16;

    interface RenderedBlockState {
        html: string;
        katex: boolean;
    }

    function canDiffBlocks(el: HTMLElement): boolean {
        if (el.children.length === 0) return false;
        for (const node of el.childNodes) {
            if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.COMMENT_NODE) {
                return false;
            }
        }
        return true;
    }

    onMount(() => {
        mounted = true;
        installKaTeXCopyHandler();
        if (!isKaTeXReady()) {
            void ensureKaTeX().then(
                () => {
                    katexVersion += 1;
                },
                (err) => {
                    console.error("Failed to load KaTeX", err);
                },
            );
        }
    });

    // Fast path: direct `html` prop (no hidden sourceEl, no MutationObserver,
    // no double SSR output). Still supports incremental block diffing when
    // streaming markdown updates `htmlProp` rapidly.
    let directRenderMode: "none" | "blocks" | "full" = "none";
    let directBlocks: RenderedBlockState[] = [];
    let directLastFull: RenderedBlockState | null = null;
    let directScratch: HTMLDivElement | null = null;

    $effect(() => {
        if (htmlProp === undefined || !mounted || !renderEl) return;
        const target = renderEl;
        const currentHtml = htmlProp;
        // Subscribe to KaTeX readiness transitions.
        void katexVersion;

        let active = true;
        let frameId: number | null = null;

        const scheduleFrame = (cb: () => void): number =>
            typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : window.setTimeout(cb, 16);
        const cancelFrame = (id: number): void => {
            if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
            else window.clearTimeout(id);
        };

        const renderDirect = () => {
            if (typeof window === "undefined" || !active) return;
            const katex = getKaTeX();
            const hasKaTeX = katex !== null;

            try {
                // Fast check for flat/non-streaming content: if we already rendered
                // this exact HTML at this KaTeX readiness, do nothing!
                if (
                    directRenderMode === "full" &&
                    directLastFull?.html === currentHtml &&
                    directLastFull.katex === hasKaTeX
                ) {
                    return;
                }

                // Only pay block-diff scratch parsing when the HTML actually has
                // multiple top-level block elements (e.g. streamed markdown prose).
                if (currentHtml.startsWith("<") && !hasMacroDefinition(currentHtml)) {
                    directScratch ??= document.createElement("div");
                    directScratch.innerHTML = currentHtml;
                    if (directScratch.children.length > 1 && canDiffBlocks(directScratch)) {
                        if (directRenderMode !== "blocks") {
                            target.textContent = "";
                            directBlocks = [];
                            directLastFull = null;
                            directRenderMode = "blocks";
                        }

                        const sourceChildren = directScratch.children;
                        const count = sourceChildren.length;
                        while (target.children.length > count) {
                            target.lastElementChild?.remove();
                        }
                        directBlocks.length = Math.min(directBlocks.length, count);

                        const frameStart = performance.now();
                        let renderedCount = 0;
                        let hasPending = false;

                        for (let i = 0; i < count; i++) {
                            const sourceChild = sourceChildren[i];
                            const rawHtml = sourceChild.outerHTML;
                            const existing = target.children[i];
                            const prev = directBlocks[i];

                            if (existing && prev?.html === rawHtml && prev.katex === hasKaTeX) {
                                continue;
                            }

                            const withinBudget = renderedCount === 0 || performance.now() - frameStart < FRAME_BUDGET_MS;
                            if (hasKaTeX && !withinBudget && existing && prev?.html === rawHtml) {
                                hasPending = true;
                                continue;
                            }

                            const clone = sourceChild.cloneNode(true) as Element;
                            if (katex && withinBudget) {
                                renderMathInElementSafe(clone, katex);
                                directBlocks[i] = { html: rawHtml, katex: true };
                                renderedCount++;
                            } else {
                                directBlocks[i] = { html: rawHtml, katex: false };
                                if (katex) hasPending = true;
                            }

                            if (existing) {
                                target.replaceChild(clone, existing);
                            } else {
                                target.appendChild(clone);
                            }
                        }

                        directScratch.textContent = "";
                        if (hasPending && frameId === null) {
                            frameId = scheduleFrame(() => {
                                frameId = null;
                                if (active) renderDirect();
                            });
                        }
                        return;
                    }
                    directScratch.textContent = "";
                }

                directRenderMode = "full";
                directBlocks = [];
                target.innerHTML = currentHtml;
                if (katex) {
                    renderMathInElementSafe(target, katex);
                }
                directLastFull = { html: currentHtml, katex: hasKaTeX };
            } catch (err) {
                console.error("KaTeX failed to render", err);
            }
        };

        renderDirect();

        return () => {
            active = false;
            if (frameId !== null) {
                cancelFrame(frameId);
                frameId = null;
            }
        };
    });

    // Slot-based children path: preserves Svelte reactivity inside `sourceEl`.
    $effect(() => {
        if (htmlProp !== undefined || !mounted || !sourceEl || !renderEl) return;
        const src = sourceEl;
        const target = renderEl;
        void katexVersion;

        let active = true;
        let frameId: number | null = null;
        let renderMode: "none" | "blocks" | "full" = "none";
        let renderedBlocks: RenderedBlockState[] = [];
        let lastFullState: RenderedBlockState | null = null;

        const scheduleFrame = (cb: () => void): number =>
            typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : window.setTimeout(cb, 16);

        const cancelFrame = (id: number): void => {
            if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
            else window.clearTimeout(id);
        };

        const scheduleRender = () => {
            if (!active || frameId !== null) return;
            frameId = scheduleFrame(() => {
                frameId = null;
                if (active) syncAndRender();
            });
        };

        const syncAndRender = () => {
            if (typeof window === "undefined" || !active) return;

            const katex = getKaTeX();
            const hasKaTeX = katex !== null;

            try {
                if (canDiffBlocks(src) && !hasMacroDefinition(src.textContent ?? "")) {
                    if (renderMode !== "blocks") {
                        target.textContent = "";
                        renderedBlocks = [];
                        lastFullState = null;
                        renderMode = "blocks";
                    }

                    const sourceChildren = src.children;
                    const count = sourceChildren.length;
                    while (target.children.length > count) {
                        target.lastElementChild?.remove();
                    }
                    renderedBlocks.length = Math.min(renderedBlocks.length, count);

                    const frameStart = performance.now();
                    let renderedCount = 0;
                    let hasPending = false;

                    for (let i = 0; i < count; i++) {
                        const sourceChild = sourceChildren[i];
                        const rawHtml = sourceChild.outerHTML;
                        const existing = target.children[i];
                        const prev = renderedBlocks[i];

                        if (existing && prev?.html === rawHtml && prev.katex === hasKaTeX) {
                            continue;
                        }

                        const withinBudget = renderedCount === 0 || performance.now() - frameStart < FRAME_BUDGET_MS;

                        if (hasKaTeX && !withinBudget && existing && prev?.html === rawHtml) {
                            hasPending = true;
                            continue;
                        }

                        const clone = sourceChild.cloneNode(true) as Element;
                        if (katex && withinBudget) {
                            renderMathInElementSafe(clone, katex);
                            renderedBlocks[i] = { html: rawHtml, katex: true };
                            renderedCount++;
                        } else if (katex) {
                            renderedBlocks[i] = { html: rawHtml, katex: false };
                            hasPending = true;
                        } else {
                            renderedBlocks[i] = { html: rawHtml, katex: false };
                        }

                        if (existing) {
                            target.replaceChild(clone, existing);
                        } else {
                            target.appendChild(clone);
                        }
                    }

                    if (hasPending) scheduleRender();
                    return;
                }

                const html = src.innerHTML;
                if (renderMode === "full" && lastFullState?.html === html && lastFullState.katex === hasKaTeX) {
                    return;
                }

                renderMode = "full";
                renderedBlocks = [];
                target.innerHTML = html;
                if (katex) {
                    renderMathInElementSafe(target, katex);
                }
                lastFullState = { html, katex: hasKaTeX };
            } catch (err) {
                console.error("KaTeX failed to render", err);
            }
        };

        syncAndRender();

        const observer = new MutationObserver(scheduleRender);
        observer.observe(src, {
            childList: true,
            subtree: true,
            characterData: true,
        });

        return () => {
            active = false;
            if (frameId !== null) {
                cancelFrame(frameId);
                frameId = null;
            }
            observer.disconnect();
        };
    });
</script>

{#if htmlProp === undefined}
    <div bind:this={sourceEl} hidden aria-hidden="true" class="hidden">
        {@render children?.()}
    </div>
{/if}
<div
    bind:this={renderEl}
    class="font-serif leading-relaxed select-text min-w-0 max-w-full {className}"
    style:font-size={`${settings.readingTextScale}em`}
>
    {#if !mounted}
        {#if htmlProp !== undefined}
            {@html htmlProp}
        {:else}
            {@render children?.()}
        {/if}
    {/if}
</div>
