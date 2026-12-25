<script lang="ts">
    import { browser } from "$app/env";
    import { serialize } from "#lib/asy/codec/index.js";
    import type { Scene as AsyScene } from "#lib/asy/scene/types.js";
    import { Icon } from "#lib/components/icon/index.js";
    import {
        canvasPainter,
        renderSvg,
        sampleDrawing,
        toAsyScene,
        viewportFor,
        type Beat,
        type ManimScene,
        type ParamDescriptor,
        type ParamOverrides,
        type ParamValue,
        type Picture,
    } from "#lib/manim/index.js";
    import { ensureKaTeX, getKaTeX, isKaTeXReady } from "#lib/utils/katex-loader.js";
    import { onMount, untrack } from "svelte";
    import { collectEquationOverlays, type EquationOverlayItem } from "./overlay.js";

    interface Props {
        scene: ManimScene;
        title?: string;
        initialRenderer?: "canvas" | "svg";
        autoplay?: boolean;
        loop?: boolean;
        onOpenInWhiteboard?: (payload: { asyCode: string; asyScene: AsyScene; time: number }) => void;
        class?: string;
    }

    let {
        scene,
        title = "",
        initialRenderer = "canvas",
        autoplay = false,
        loop = false,
        onOpenInWhiteboard,
        class: className = "",
    }: Props = $props();

    const SPEEDS = [0.5, 1, 1.5, 2] as const;

    let renderer = $state<"canvas" | "svg">(untrack(() => initialRenderer));
    let currentTime = $state(0);
    let playing = $state(untrack(() => autoplay));
    let repeatPlayback = $state(untrack(() => loop));
    let speed = $state<(typeof SPEEDS)[number]>(1);
    let paramOverrides = $state<Record<string, ParamValue>>({});
    let katexReady = $state(browser ? isKaTeXReady() : false);

    let stageEl = $state<HTMLDivElement | null>(null);
    let canvasEl = $state<HTMLCanvasElement | null>(null);
    let stageWidth = $state(960);
    let stageHeight = $state(540);

    const katexCache = new Map<string, string>();
    let paintFrame: ReturnType<typeof canvasPainter> | null = null;
    let renderToken = 0;

    // Reset timeline & overrides cleanly when a different scene object is passed in.
    let previousScene: ManimScene | undefined;
    $effect(() => {
        const nextScene = scene;
        if (previousScene && previousScene !== nextScene) {
            currentTime = 0;
            paramOverrides = {};
            playing = autoplay;
        }
        previousScene = nextScene;
    });

    const interactiveParams = $derived(scene.params.filter((p) => p.interactive));
    const hasOverrides = $derived(Object.keys(paramOverrides).length > 0);
    const activeOverrides = $derived<ParamOverrides | undefined>(hasOverrides ? paramOverrides : undefined);

    const activeBeatIndex = $derived.by(() => {
        const beats = scene.beats;
        if (beats.length === 0) return -1;
        for (let i = 0; i < beats.length; i++) {
            const b = beats[i]!;
            const isLast = i === beats.length - 1;
            if (currentTime >= b.start - 1e-4 && (currentTime < b.end - 1e-4 || (isLast && currentTime <= b.end + 1e-4))) {
                return i;
            }
        }
        return beats.length - 1;
    });

    const activeBeat = $derived<Beat | null>(activeBeatIndex >= 0 ? (scene.beats[activeBeatIndex] ?? null) : null);

    const currentParamValues = $derived(scene.paramValuesAt(currentTime, activeOverrides));

    const frameState = $derived.by(() => {
        const drawing = sampleDrawing(scene, currentTime, activeOverrides);
        const pixelW = Math.max(320, Math.min(2560, Math.round(stageWidth)));
        const pixelH = Math.max(180, Math.min(1440, Math.round(stageHeight)));
        const vp = viewportFor({ view: drawing.view ?? scene.view }, [pixelW, pixelH]);
        const picture: Picture = {
            ...drawing,
            ...vp,
            background: scene.background,
            resources: {},
        };
        const equations = collectEquationOverlays(drawing, vp.view, picture.resources);
        return { drawing, picture, equations };
    });

    const svgMarkup = $derived(
        renderer === "svg" ? renderSvg(frameState.picture, { skipMissingEquations: true }) : "",
    );

    // Load vendored KaTeX lazily on mount & observe stage size for crisp HiDPI canvas sizing.
    onMount(() => {
        if (!katexReady) {
            void ensureKaTeX().then(
                () => {
                    katexReady = true;
                },
                () => {
                    // Fallback renders raw LaTeX text if KaTeX fails to load
                },
            );
        }

        if (!stageEl || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (!entry) return;
            const { width, height } = entry.contentRect;
            if (width > 0 && height > 0) {
                stageWidth = width;
                stageHeight = height;
            }
        });
        observer.observe(stageEl);
        return () => observer.disconnect();
    });

    // Animation playback loop driven by requestAnimationFrame.
    $effect(() => {
        if (!browser || !playing) return;
        if (scene.duration <= 0) {
            playing = false;
            return;
        }
        let rafId = 0;
        let lastTs = performance.now();

        const tick = (now: number) => {
            const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000)) * speed;
            lastTs = now;
            const next = currentTime + dt;
            if (next >= scene.duration) {
                if (repeatPlayback) {
                    currentTime = scene.duration > 0 ? next % scene.duration : 0;
                } else {
                    currentTime = scene.duration;
                    playing = false;
                    return;
                }
            } else {
                currentTime = next;
            }
            rafId = requestAnimationFrame(tick);
        };

        rafId = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(rafId);
    });

    // Paint frame onto <canvas> whenever picture or stage size changes in canvas mode.
    $effect(() => {
        if (!browser || renderer !== "canvas" || !canvasEl) return;
        const picture = frameState.picture;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const targetW = Math.max(1, Math.min(8192, Math.round(stageWidth * dpr)));
        const targetH = Math.max(1, Math.min(8192, Math.round(stageHeight * dpr)));
        if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
            canvasEl.width = targetW;
            canvasEl.height = targetH;
        }
        const ctx = canvasEl.getContext("2d");
        if (!ctx) return;

        if (!paintFrame) {
            paintFrame = canvasPainter({ skipMissingEquations: true });
        }
        const hiResVp = viewportFor({ view: picture.view }, [targetW, targetH]);
        const hiResPicture: Picture = { ...picture, ...hiResVp };
        const token = ++renderToken;
        void paintFrame(ctx, hiResPicture).catch(() => {
            if (token === renderToken) {
                // Ignore transient canvas decode errors during fast scrubs
            }
        });
    });

    function renderEquationHtml(formulaId: string): string {
        if (!katexReady) return "";
        const cached = katexCache.get(formulaId);
        if (cached !== undefined) return cached;
        const katex = getKaTeX();
        if (!katex) return "";
        try {
            const html = katex.renderToString(formulaId, {
                displayMode: true,
                throwOnError: false,
            });
            katexCache.set(formulaId, html);
            return html;
        } catch {
            return "";
        }
    }

    function overlayTransform(eq: EquationOverlayItem): string {
        const tx = eq.align === "start" ? "0%" : eq.align === "end" ? "-100%" : "-50%";
        const rot = Math.abs(eq.rotationDeg) > 1e-3 ? ` rotate(${eq.rotationDeg.toFixed(2)}deg)` : "";
        return `translate(${tx}, -50%)${rot}`;
    }

    function overlayClipPath(drawProgress: number): string | undefined {
        if (drawProgress >= 0.999) return undefined;
        const rightInset = Math.max(0, Math.min(100, (1 - drawProgress) * 100));
        return `inset(0 ${rightInset.toFixed(2)}% 0 0)`;
    }

    function togglePlay() {
        if (scene.duration <= 0) return;
        if (!playing && currentTime >= scene.duration - 1e-3) {
            currentTime = 0;
        }
        playing = !playing;
    }

    function jumpToBeat(index: number) {
        const target = scene.beats[index];
        if (!target) return;
        currentTime = target.start;
    }

    function prevBeat() {
        if (scene.beats.length === 0) return;
        const idx = activeBeatIndex;
        if (idx > 0) {
            const current = scene.beats[idx]!;
            if (currentTime - current.start > 0.45) {
                currentTime = current.start;
            } else {
                jumpToBeat(idx - 1);
            }
        } else {
            currentTime = 0;
        }
    }

    function nextBeat() {
        if (scene.beats.length === 0) return;
        const idx = activeBeatIndex;
        if (idx >= 0 && idx < scene.beats.length - 1) {
            jumpToBeat(idx + 1);
        }
    }

    function updateNumericParam(descriptor: ParamDescriptor, value: number) {
        if (!Number.isFinite(value)) return;
        paramOverrides = { ...paramOverrides, [descriptor.id]: value };
    }

    function updateBooleanParam(descriptor: ParamDescriptor, checked: boolean) {
        paramOverrides = { ...paramOverrides, [descriptor.id]: checked };
    }

    function clearOverrides() {
        paramOverrides = {};
    }

    function handleOpenInWhiteboard() {
        if (!onOpenInWhiteboard) return;
        const asyScene = toAsyScene(frameState.drawing, { adaptLightBackground: true });
        const asyCode = serialize(asyScene, { precision: 4 });
        onOpenInWhiteboard({ asyCode, asyScene, time: currentTime });
    }

    function formatClock(seconds: number): string {
        return seconds.toFixed(2).padStart(5, "0");
    }

    function formatParamValue(descriptor: ParamDescriptor, value: ParamValue | undefined): string {
        if (typeof value === "number") {
            const step = descriptor.step ?? 0.1;
            const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
            return value.toFixed(decimals);
        }
        if (typeof value === "boolean") return value ? "On" : "Off";
        if (Array.isArray(value)) return `(${value[0].toFixed(1)}, ${value[1].toFixed(1)})`;
        return String(value ?? "");
    }

    const equationRows = $derived(
        frameState.equations.map((eq) => ({
            eq,
            html: katexReady ? renderEquationHtml(eq.formulaId) : "",
        })),
    );

    const interactiveParamRows = $derived(
        interactiveParams.map((p) => ({
            p,
            val: currentParamValues[p.id] ?? p.initial,
        })),
    );

    const isAtEnd = $derived(scene.duration > 0 && currentTime >= scene.duration - 1e-3);
</script>

<div class="flex flex-col gap-3 rounded-xl border border-border/80 bg-surface-container-lowest p-3 shadow-xs {className}">
    {#if title}
        <div class="flex items-center justify-between gap-2 px-1">
            <h2 class="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
            <span class="font-mono text-xs text-muted-foreground">
                {renderer === "canvas" ? "Canvas 2D" : "Inline SVG"} · KaTeX Overlay
            </span>
        </div>
    {/if}

    <!-- 16:9 Stage with dark mathematical canvas + KaTeX HTML overlay -->
    <div
        bind:this={stageEl}
        class="manim-stage relative aspect-video w-full overflow-hidden rounded-lg border border-slate-700/70 bg-[#111725] select-none"
    >
        {#if renderer === "canvas"}
            <canvas bind:this={canvasEl} class="block h-full w-full"></canvas>
        {:else}
            <div class="h-full w-full [&>svg]:block [&>svg]:h-full [&>svg]:w-full">
                <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                {@html svgMarkup}
            </div>
        {/if}

        <!-- Synchronized KaTeX HTML Overlay for equation Mobjects -->
        <div class="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
            {#each equationRows as { eq, html } (eq.key)}
                <div
                    class="manim-katex-node absolute whitespace-nowrap leading-none"
                    style:left="{eq.leftPct}%"
                    style:top="{eq.topPct}%"
                    style:font-size="{eq.fontSizeCqh}cqh"
                    style:color={eq.color}
                    style:opacity={eq.opacity}
                    style:transform={overlayTransform(eq)}
                    style:clip-path={overlayClipPath(eq.draw)}
                >
                    {#if html}
                        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                        {@html html}
                    {:else}
                        <span class="font-serif italic">{eq.formulaId}</span>
                    {/if}
                </div>
            {/each}
        </div>
    </div>

    <!-- Beat Caption Strip (placed cleanly below stage so it never obscures animation artwork) -->
    {#if activeBeat && (activeBeat.title || activeBeat.caption)}
        <div
            class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-lg border border-border/60 bg-surface-container-low/70 px-3 py-1.5"
        >
            <span class="text-xs font-semibold tracking-wide text-primary">
                {activeBeatIndex + 1}. {activeBeat.title}
            </span>
            {#if activeBeat.caption}
                <span class="text-xs text-muted-foreground">
                    {activeBeat.caption}
                </span>
            {/if}
        </div>
    {/if}

    <!-- Transport Bar -->
    <div class="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-surface-container-low/60 px-2.5 py-2">
        <button
            type="button"
            onclick={togglePlay}
            class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary/90"
            title={playing ? "Pause" : isAtEnd ? "Replay" : "Play"}
            aria-label={playing ? "Pause" : isAtEnd ? "Replay" : "Play"}
        >
            <Icon name={playing ? "pause" : isAtEnd ? "replay" : "play_arrow"} fontsize="1.15rem" />
        </button>

        <input
            type="range"
            min="0"
            max={Math.max(0.01, scene.duration)}
            step="0.01"
            value={currentTime}
            oninput={(e) => {
                playing = false;
                currentTime = Number(e.currentTarget.value);
            }}
            aria-label="Animation timeline"
            class="h-1.5 min-w-[120px] flex-1 cursor-pointer accent-primary"
        />

        <span class="font-mono text-xs tabular-nums text-muted-foreground">
            {formatClock(currentTime)} / {formatClock(scene.duration)}s
        </span>

        <!-- Speed selector -->
        <div class="flex items-center rounded-md border border-border/60 bg-surface-container-lowest p-0.5">
            {#each SPEEDS as s (s)}
                <button
                    type="button"
                    onclick={() => (speed = s)}
                    class="rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors {speed === s
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground'}"
                >
                    {s}×
                </button>
            {/each}
        </div>

        <!-- Repeat toggle -->
        <button
            type="button"
            onclick={() => (repeatPlayback = !repeatPlayback)}
            class="inline-flex h-8 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors {repeatPlayback
                ? 'border-primary/60 bg-primary/10 text-primary'
                : 'border-border/60 text-muted-foreground hover:bg-muted'}"
            title="Toggle repeat playback"
        >
            <Icon name="replay" fontsize="0.95rem" />
            <span>Repeat</span>
        </button>

        <!-- Canvas / SVG Toggle -->
        <div class="flex items-center rounded-md border border-border/60 bg-surface-container-lowest p-0.5">
            <button
                type="button"
                onclick={() => (renderer = "canvas")}
                class="rounded px-2 py-0.5 text-xs font-medium transition-colors {renderer === 'canvas'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'}"
            >
                Canvas
            </button>
            <button
                type="button"
                onclick={() => (renderer = "svg")}
                class="rounded px-2 py-0.5 text-xs font-medium transition-colors {renderer === 'svg'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'}"
            >
                SVG
            </button>
        </div>

        {#if onOpenInWhiteboard}
            <button
                type="button"
                onclick={handleOpenInWhiteboard}
                class="inline-flex h-8 items-center gap-1.5 rounded-md border border-primary/50 bg-primary/10 px-2.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20"
            >
                <Icon name="shapes" fontsize="0.95rem" />
                <span>Open in Whiteboard</span>
            </button>
        {/if}
    </div>

    <!-- Beat Stepper Pill Rail -->
    {#if scene.beats.length > 0}
        <div class="flex flex-wrap items-center gap-1.5">
            <button
                type="button"
                onclick={prevBeat}
                class="inline-flex h-7 items-center gap-0.5 rounded-md border border-border/60 px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                title="Previous beat"
            >
                <Icon name="chevron_left" fontsize="1rem" />
                <span>Prev</span>
            </button>

            <div class="flex flex-1 flex-wrap items-center gap-1.5">
                {#each scene.beats as b, idx (b.id)}
                    <button
                        type="button"
                        onclick={() => jumpToBeat(idx)}
                        class="rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors {activeBeatIndex === idx
                            ? 'border-primary bg-primary text-primary-foreground'
                            : 'border-border/70 bg-surface-container-low text-muted-foreground hover:border-border hover:text-foreground'}"
                    >
                        {idx + 1}. {b.title}
                    </button>
                {/each}
            </div>

            <button
                type="button"
                onclick={nextBeat}
                disabled={activeBeatIndex >= scene.beats.length - 1}
                class="inline-flex h-7 items-center gap-0.5 rounded-md border border-border/60 px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
                title="Next beat"
            >
                <span>Next</span>
                <Icon name="chevron_right" fontsize="1rem" />
            </button>
        </div>
    {/if}

    <!-- Interactive Parameters Panel (Inkling mode) -->
    {#if interactiveParams.length > 0}
        <div class="rounded-lg border border-border/70 bg-surface-container-low/50 p-3">
            <div class="mb-2 flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Icon name="tune" fontsize="0.95rem" class="text-primary" />
                    <span>Interactive Parameters</span>
                    {#if hasOverrides}
                        <span class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                            Manual Override
                        </span>
                    {/if}
                </div>
                {#if hasOverrides}
                    <button
                        type="button"
                        onclick={clearOverrides}
                        class="inline-flex items-center gap-1 rounded-md border border-border/70 bg-surface-container-lowest px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                    >
                        <Icon name="restart_alt" fontsize="0.9rem" />
                        <span>Follow Timeline</span>
                    </button>
                {/if}
            </div>

            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {#each interactiveParamRows as { p, val } (p.id)}
                    {#if p.kind === "number"}
                        <label class="flex flex-col gap-1">
                            <div class="flex items-center justify-between text-xs">
                                <span class="font-medium text-foreground">{p.label ?? p.id}</span>
                                <span class="rounded bg-surface-container px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-foreground">
                                    {formatParamValue(p, val)}
                                </span>
                            </div>
                            <input
                                type="range"
                                min={p.min ?? -5}
                                max={p.max ?? 5}
                                step={p.step ?? 0.05}
                                value={typeof val === "number" ? val : Number(p.initial)}
                                oninput={(e) => updateNumericParam(p, Number(e.currentTarget.value))}
                                class="h-1.5 w-full cursor-pointer accent-primary"
                            />
                        </label>
                    {:else if p.kind === "boolean"}
                        <label class="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-border/60 bg-surface-container-lowest px-2.5 py-1.5 text-xs">
                            <span class="font-medium text-foreground">{p.label ?? p.id}</span>
                            <input
                                type="checkbox"
                                checked={Boolean(val)}
                                onchange={(e) => updateBooleanParam(p, e.currentTarget.checked)}
                                class="h-4 w-4 rounded border-border accent-primary"
                            />
                        </label>
                    {/if}
                {/each}
            </div>
        </div>
    {/if}
</div>

<style>
    .manim-stage {
        container-type: size;
    }

    .manim-katex-node :global(.katex-display) {
        margin: 0;
    }

    .manim-katex-node :global(.katex) {
        font-size: 1em;
    }
</style>
