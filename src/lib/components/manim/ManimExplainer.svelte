<script lang="ts">
    import { browser } from "$app/env";
    import { Icon } from "#lib/components/icon/index.js";
    import {
        canvasPainter,
        renderSvg,
        sampleDrawing,
        viewportFor,
        type Beat,
        type ManimScene,
        type ParamDescriptor,
        type ParamOverrides,
        type ParamValue,
        type Picture,
        type Point,
    } from "#lib/manim/index.js";
    import { ensureKaTeX, getKaTeX, isKaTeXReady } from "#lib/utils/katex-loader.js";
    import { onMount, untrack } from "svelte";
    import {
        collectEquationOverlays,
        hitTestHandles,
        projectHandleOverlays,
        stageNormalizedToScene,
        type EquationOverlayItem,
    } from "./overlay.js";

    interface Props {
        scene: ManimScene;
        title?: string;
        initialRenderer?: "canvas" | "svg";
        autoplay?: boolean;
        loop?: boolean;
        currentTime?: number;
        class?: string;
    }

    let {
        scene,
        title = "",
        initialRenderer = "canvas",
        autoplay = false,
        loop = false,
        currentTime = $bindable(0),
        class: className = "",
    }: Props = $props();

    const SPEEDS = [0.5, 1, 1.5, 2] as const;

    let renderer = $state<"canvas" | "svg">(untrack(() => initialRenderer));
    let playing = $state(untrack(() => autoplay));
    let repeatPlayback = $state(untrack(() => loop));
    let speedIndex = $state(1);
    let paramOverrides = $state<Record<string, ParamValue>>({});
    let katexReady = $state(browser ? isKaTeXReady() : false);

    let stageEl = $state<HTMLDivElement | null>(null);
    let canvasEl = $state<HTMLCanvasElement | null>(null);
    let stageWidth = $state(960);
    let stageHeight = $state(540);

    // Direct on-canvas pointer interaction state
    let pointerOverStage = $state(false);
    let hoveredHandleId = $state<string | null>(null);
    let draggingHandleId = $state<string | null>(null);
    let activePointerId: number | null = null;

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
            hoveredHandleId = null;
            draggingHandleId = null;
            activePointerId = null;
            playing = autoplay;
        }
        previousScene = nextScene;
    });

    const speed = $derived(SPEEDS[speedIndex] ?? 1);
    const sliderParams = $derived(scene.params.filter((p) => p.slider === true));
    const hasOverrides = $derived(Object.keys(paramOverrides).length > 0);
    const activeOverrides = $derived<ParamOverrides | undefined>(hasOverrides ? paramOverrides : undefined);

    const activeBeatIndex = $derived.by(() => {
        const beats = scene.beats;
        if (beats.length === 0) return -1;
        for (let i = 0; i < beats.length; i++) {
            const b = beats[i]!;
            const isLast = i === beats.length - 1;
            if (
                currentTime >= b.start - 1e-4 &&
                (currentTime < b.end - 1e-4 || (isLast && currentTime <= b.end + 1e-4))
            ) {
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
        const handles = projectHandleOverlays(drawing.handles, vp.view);
        return { drawing, picture, equations, handles };
    });

    const svgMarkup = $derived(
        renderer === "svg" ? renderSvg(frameState.picture, { skipMissingEquations: true }) : "",
    );

    const progressPct = $derived(
        scene.duration > 0 ? Math.max(0, Math.min(100, (currentTime / scene.duration) * 100)) : 0,
    );

    const chapterDividers = $derived.by(() => {
        if (scene.duration <= 0 || scene.beats.length <= 1) return [];
        return scene.beats.slice(1).map((b) => ({
            id: b.id,
            title: b.title,
            pct: Math.max(0, Math.min(100, (b.start / scene.duration) * 100)),
        }));
    });

    const stageCursor = $derived(
        draggingHandleId !== null ? "grabbing" : hoveredHandleId !== null ? "grab" : "default",
    );

    const stageTouchAction = $derived(
        draggingHandleId !== null || hoveredHandleId !== null ? "none" : "auto",
    );

    // Load vendored KaTeX lazily on mount & observe stage size for crisp HiDPI canvas sizing.
    onMount(() => {
        if (!katexReady) {
            void ensureKaTeX().then(
                () => {
                    katexReady = true;
                },
                () => {
                    // Fallback renders plain math text if KaTeX fails to load
                },
            );
        }

        if (!stageEl || typeof ResizeObserver === "undefined") return;
        const rect = stageEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
            stageWidth = rect.width;
            stageHeight = rect.height;
        }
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

    function pointerToScene(event: PointerEvent): Point | null {
        if (!stageEl) return null;
        const rect = stageEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const nx = (event.clientX - rect.left) / rect.width;
        const ny = (event.clientY - rect.top) / rect.height;
        return stageNormalizedToScene(nx, ny, frameState.picture.view);
    }

    function handleStagePointerDown(event: PointerEvent) {
        if (event.button !== 0 && event.pointerType === "mouse") return;
        const pt = pointerToScene(event);
        if (!pt) return;
        const hit = hitTestHandles(pt, frameState.drawing.handles);
        if (!hit) return;

        event.preventDefault();
        if (playing) playing = false;
        draggingHandleId = hit.id;
        hoveredHandleId = hit.id;
        activePointerId = event.pointerId;
        try {
            stageEl?.setPointerCapture(event.pointerId);
        } catch {
            // Synthetic pointer events without active OS capture may throw
        }
        const updated = scene.drag(hit.id, pt, currentTime, activeOverrides);
        paramOverrides = { ...updated };
    }

    function handleStagePointerMove(event: PointerEvent) {
        pointerOverStage = true;
        const pt = pointerToScene(event);
        if (!pt) return;

        if (draggingHandleId !== null && (activePointerId === null || event.pointerId === activePointerId)) {
            event.preventDefault();
            const updated = scene.drag(draggingHandleId, pt, currentTime, activeOverrides);
            paramOverrides = { ...updated };
            return;
        }

        const hit = hitTestHandles(pt, frameState.drawing.handles);
        hoveredHandleId = hit ? hit.id : null;
    }

    function finishDrag(event: PointerEvent) {
        if (draggingHandleId === null) return;
        if (activePointerId !== null && event.pointerId !== activePointerId) return;
        if (activePointerId !== null) {
            try {
                if (stageEl?.hasPointerCapture(activePointerId)) {
                    stageEl.releasePointerCapture(activePointerId);
                }
            } catch {
                // Ignore capture release errors
            }
        }
        draggingHandleId = null;
        activePointerId = null;

        const pt = pointerToScene(event);
        if (pt) {
            const hit = hitTestHandles(pt, frameState.drawing.handles);
            hoveredHandleId = hit ? hit.id : null;
        } else {
            hoveredHandleId = null;
        }
    }

    function handleStagePointerLeave() {
        pointerOverStage = false;
        if (draggingHandleId === null) {
            hoveredHandleId = null;
        }
    }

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

    function overlayMaskImage(drawProgress: number): string | undefined {
        if (drawProgress >= 0.999) return undefined;
        const p = Math.max(0, Math.min(1, drawProgress));
        const feather = 14;
        const leadPct = p * (100 + feather);
        const solidEnd = Math.max(0, leadPct - feather);
        const midPct = Math.max(0, leadPct - feather * 0.45);
        const fadeEnd = Math.min(100, leadPct);
        return `linear-gradient(90deg, #000 0%, #000 ${solidEnd.toFixed(2)}%, rgba(0, 0, 0, 0.35) ${midPct.toFixed(2)}%, transparent ${fadeEnd.toFixed(2)}%)`;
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

    function cycleSpeed() {
        speedIndex = (speedIndex + 1) % SPEEDS.length;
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

    function formatClock(seconds: number): string {
        return `${seconds.toFixed(1)}s`;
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
            mask: overlayMaskImage(eq.draw),
        })),
    );

    const handleRows = $derived(
        frameState.handles.map((h) => ({
            h,
            isDragging: draggingHandleId === h.id,
            isHovered: hoveredHandleId === h.id,
        })),
    );

    const sliderParamRows = $derived(
        sliderParams.map((p) => ({
            p,
            val: currentParamValues[p.id] ?? p.initial,
        })),
    );

    const isAtEnd = $derived(scene.duration > 0 && currentTime >= scene.duration - 1e-3);
</script>

<div
    class="w-full min-w-0 overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0b0f17] shadow-xl shadow-black/25 {className}"
>
    {#if title}
        <div class="flex items-center justify-between gap-2 border-b border-slate-800/70 bg-[#0d121c] px-4 py-2">
            <h2 class="text-sm font-medium tracking-tight text-slate-200">{title}</h2>
        </div>
    {/if}

    <!-- 16:9 Cinema Stage: Dark Mathematical Canvas + Interactive Handle Rings + KaTeX Overlay -->
    <div
        bind:this={stageEl}
        role="application"
        aria-label={title || "Interactive mathematical animation stage"}
        onpointerdown={handleStagePointerDown}
        onpointermove={handleStagePointerMove}
        onpointerup={finishDrag}
        onpointercancel={finishDrag}
        onpointerleave={handleStagePointerLeave}
        style:cursor={stageCursor}
        style:touch-action={stageTouchAction}
        style:background-color={scene.background}
        class="manim-stage relative aspect-video w-full overflow-hidden select-none"
    >
        {#if renderer === "canvas"}
            <canvas bind:this={canvasEl} class="block h-full w-full"></canvas>
        {:else}
            <div class="h-full w-full [&>svg]:block [&>svg]:h-full [&>svg]:w-full">
                <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                {@html svgMarkup}
            </div>
        {/if}

        <!-- Subtle Direct-Manipulation Handle Affordance Rings -->
        {#if handleRows.length > 0}
            <div class="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
                {#each handleRows as { h, isDragging, isHovered } (h.id)}
                    <div
                        data-handle-id={h.id}
                        class="manim-handle-ring absolute rounded-full transition-[width,height,opacity,background-color,box-shadow] duration-150 {pointerOverStage &&
                        !isHovered &&
                        !isDragging
                            ? 'manim-handle-pulse'
                            : ''}"
                        style:left="{h.leftPct}%"
                        style:top="{h.topPct}%"
                        style:width={isDragging ? "34px" : isHovered ? "30px" : "24px"}
                        style:height={isDragging ? "34px" : isHovered ? "30px" : "24px"}
                        style:border="1.5px solid {h.color}"
                        style:background-color={isDragging
                            ? "rgba(237, 242, 252, 0.18)"
                            : isHovered
                              ? "rgba(237, 242, 252, 0.10)"
                              : "transparent"}
                        style:opacity={isDragging
                            ? 0.96
                            : isHovered
                              ? 0.88
                              : (pointerOverStage ? 0.42 : 0.16) * Math.max(0.25, h.opacity)}
                        style:box-shadow={isDragging
                            ? `0 0 14px ${h.color}55`
                            : isHovered
                              ? `0 0 10px ${h.color}38`
                              : "none"}
                    ></div>
                {/each}
            </div>
        {/if}

        <!-- Synchronized KaTeX HTML Overlay for equation Mobjects -->
        <div class="manim-katex-layer pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
            {#each equationRows as { eq, html, mask } (eq.key)}
                <div
                    class="manim-katex-node absolute whitespace-nowrap leading-none"
                    style:left="{eq.leftPct}%"
                    style:top="{eq.topPct}%"
                    style:font-size="{eq.fontSizeCqh}cqh"
                    style:color={eq.color}
                    style:opacity={eq.opacity}
                    style:transform={overlayTransform(eq)}
                    style:mask-image={mask}
                    style:-webkit-mask-image={mask}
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

    <!-- Minimalist Cinema Transport Bar (Single Row + Integrated Chapter-Ticked Scrub Track) -->
    <div class="border-t border-slate-800/80 bg-[#0d121c] text-slate-200">
        <!-- Thin Refined Timeline Scrub Track with Embedded Chapter Divider Tick Marks -->
        <div class="group relative flex h-4 w-full items-center px-3 pt-1">
            <div class="relative h-1 w-full rounded-full bg-slate-800 transition-all group-hover:h-1.5">
                <div
                    class="pointer-events-none absolute inset-y-0 left-0 rounded-full bg-sky-400/90"
                    style:width="{progressPct}%"
                ></div>

                {#each chapterDividers as divider (divider.id)}
                    <div
                        class="pointer-events-none absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-slate-400/65"
                        style:left="{divider.pct}%"
                        title={divider.title}
                    ></div>
                {/each}

                <div
                    class="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-sky-200 bg-sky-400 opacity-0 shadow-sm transition-opacity group-hover:opacity-100"
                    style:left="{progressPct}%"
                ></div>
            </div>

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
                class="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
        </div>

        <!-- Single-Row Transport Controls -->
        <div class="flex h-11 items-center gap-2 px-3 pb-1.5">
            <!-- Play / Pause -->
            <button
                type="button"
                onclick={togglePlay}
                class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-950 transition-colors hover:bg-white"
                title={playing ? "Pause" : isAtEnd ? "Replay" : "Play"}
                aria-label={playing ? "Pause" : isAtEnd ? "Replay" : "Play"}
            >
                <Icon name={playing ? "pause" : isAtEnd ? "replay" : "play_arrow"} fontsize="1.1rem" />
            </button>

            <!-- Inline Chapter Step Buttons -->
            {#if scene.beats.length > 1}
                <div class="flex shrink-0 items-center">
                    <button
                        type="button"
                        onclick={prevBeat}
                        class="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800/80 hover:text-slate-100"
                        title="Previous chapter"
                        aria-label="Previous chapter"
                    >
                        <Icon name="chevron_left" fontsize="1.05rem" />
                    </button>
                    <button
                        type="button"
                        onclick={nextBeat}
                        disabled={activeBeatIndex >= scene.beats.length - 1}
                        class="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800/80 hover:text-slate-100 disabled:opacity-30"
                        title="Next chapter"
                        aria-label="Next chapter"
                    >
                        <Icon name="chevron_right" fontsize="1.05rem" />
                    </button>
                </div>
            {/if}

            <!-- Current Chapter Title & Subtle Caption -->
            <div class="flex min-w-0 flex-1 items-baseline gap-2.5 overflow-hidden px-1">
                {#if activeBeat}
                    <span class="max-w-full shrink-0 truncate text-xs font-medium tracking-tight text-slate-100">
                        {activeBeatIndex + 1}. {activeBeat.title}
                    </span>
                    {#if activeBeat.caption}
                        <span class="hidden min-w-0 flex-1 truncate text-xs text-slate-400 md:inline">
                            {activeBeat.caption}
                        </span>
                    {/if}
                {/if}
            </div>

            <!-- Right Cluster: Discrete Reset (only when dragged), Speed Cycle, Tabular Timestamp -->
            <div class="flex shrink-0 items-center gap-2">
                {#if hasOverrides}
                    <button
                        type="button"
                        onclick={clearOverrides}
                        class="inline-flex h-7 items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-400/12 px-2.5 text-xs font-medium text-emerald-200 transition-colors hover:border-emerald-300/60 hover:bg-emerald-400/20"
                        title="Reset dragged vertices to timeline"
                    >
                        <Icon name="restart_alt" fontsize="0.9rem" />
                        <span>Reset</span>
                    </button>
                {/if}

                <button
                    type="button"
                    onclick={cycleSpeed}
                    class="inline-flex h-7 min-w-[2.4rem] items-center justify-center rounded-md border border-slate-700/80 bg-slate-900/70 px-1.5 font-mono text-[11px] tabular-nums text-slate-300 transition-colors hover:border-slate-600 hover:text-white"
                    title="Cycle playback speed"
                    aria-label="Cycle playback speed"
                >
                    {speed}×
                </button>

                <span class="min-w-[6.75rem] text-right font-mono text-xs tabular-nums text-slate-400">
                    {formatClock(currentTime)} / {formatClock(scene.duration)}
                </span>
            </div>
        </div>
    </div>

    <!-- Optional External Parameter Sliders (ONLY when scene explicitly declares param.slider === true) -->
    {#if sliderParams.length > 0}
        <div class="border-t border-slate-800/80 bg-[#0b1019] px-4 py-3 text-slate-200">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {#each sliderParamRows as { p, val } (p.id)}
                    {#if p.kind === "number"}
                        <label class="flex flex-col gap-1">
                            <div class="flex items-center justify-between text-xs">
                                <span class="font-medium text-slate-300">{p.label ?? p.id}</span>
                                <span class="font-mono text-[11px] tabular-nums text-slate-400">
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
                                class="h-1.5 w-full cursor-pointer accent-sky-400"
                            />
                        </label>
                    {:else if p.kind === "boolean"}
                        <label class="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-xs">
                            <span class="font-medium text-slate-300">{p.label ?? p.id}</span>
                            <input
                                type="checkbox"
                                checked={Boolean(val)}
                                onchange={(e) => updateBooleanParam(p, e.currentTarget.checked)}
                                class="h-4 w-4 rounded border-slate-700 accent-sky-400"
                            />
                        </label>
                    {/if}
                {/each}
            </div>
        </div>
    {/if}
</div>

<style>
    .manim-katex-layer {
        container-type: size;
    }

    .manim-katex-node :global(.katex-display) {
        margin: 0;
    }

    .manim-katex-node :global(.katex) {
        font-size: 1em;
    }

    .manim-handle-ring {
        transform: translate(-50%, -50%);
    }

    @keyframes manim-handle-breathe {
        0%,
        100% {
            transform: translate(-50%, -50%) scale(1);
        }
        50% {
            transform: translate(-50%, -50%) scale(1.12);
        }
    }

    .manim-handle-pulse {
        animation: manim-handle-breathe 2.4s ease-in-out infinite;
    }
</style>
