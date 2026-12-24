<script lang="ts">
    import { settings } from "#lib/state/settings.svelte.js";
    import { ensureKaTeX, getKaTeX, isKaTeXReady } from "#lib/utils/katex-loader.js";
    import { installKaTeXCopyHandler } from "#lib/utils/katex-copy.js";
    import { hasMacroDefinition, renderMathInElementSafe } from "#lib/utils/katex-render.js";
    import { onMount, type Snippet } from "svelte";

    let { class: className = "", children }: { class?: string; children?: Snippet } = $props();

    // Svelte renders `children` into `sourceEl` (hidden); KaTeX never touches
    // it, so Svelte's reactive updates there stay intact. `renderEl` holds the
    // SSR fallback only until client takeover (`mounted = true`), after which
    // we mirror `sourceEl` into `renderEl` incrementally and run KaTeX over
    // the clone. Anything inside <LaTeX> is therefore shown as static HTML —
    // interactive Svelte components lose their handlers/bindings in the clone,
    // so put embeds *between* LaTeX instances rather than inside one.
    let sourceEl = $state<HTMLDivElement | null>(null);
    let renderEl = $state<HTMLDivElement | null>(null);
    let mounted = $state(false);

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
    });

    $effect(() => {
        if (!mounted || !sourceEl || !renderEl) return;
        const src = sourceEl;
        const target = renderEl;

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
                // Element-only containers (e.g. markdown prose during AI
                // streaming) diff block-by-block so unchanged paragraphs stay
                // untouched and large transcripts time-slice across animation
                // frames instead of blocking user input.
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

        if (!isKaTeXReady()) {
            void ensureKaTeX().then(
                () => {
                    if (active) scheduleRender();
                },
                (err) => {
                    console.error("Failed to load KaTeX", err);
                },
            );
        }

        // Observe the source only. It is never KaTeX-mutated, so there is no
        // feedback loop; coalescing mutations onto the next animation frame
        // keeps rapid updates (like AI token streaming) responsive.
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

<div bind:this={sourceEl} hidden aria-hidden="true" class="hidden">
    {@render children?.()}
</div>
<div
    bind:this={renderEl}
    class="font-serif leading-relaxed select-text min-w-0 max-w-full {className}"
    style:font-size={`${settings.readingTextScale}em`}
>
    {#if !mounted}
        {@render children?.()}
    {/if}
</div>
