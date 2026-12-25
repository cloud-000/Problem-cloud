<script lang="ts">
    import type { Scene as AsyScene } from "#lib/asy/scene/types.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { ManimExplainer } from "#lib/components/manim/index.js";
    import {
        Whiteboard,
        WhiteboardCommandCard,
        WhiteboardPropertyCard,
        WhiteboardToolbar,
    } from "#lib/components/whiteboard/index.js";
    import { WhiteboardStore } from "#lib/state/whiteboard.svelte.js";
    import {
        buildAsyProofScene,
        buildElectrostaticsScene,
        buildSolverStudioScene,
        DEFAULT_ORTHOCENTER_ASY,
    } from "./demos.js";

    type DemoTab = "asy-proof" | "electrostatics" | "solver-studio";

    let activeTab = $state<DemoTab>("asy-proof");
    let asyInput = $state(DEFAULT_ORTHOCENTER_ASY);
    let frozenAsyCode = $state("");
    let frozenBanner = $state("");

    const wbStore = new WhiteboardStore();
    wbStore.loadAsy(DEFAULT_ORTHOCENTER_ASY);

    const asyProofResult = $derived(buildAsyProofScene(asyInput));
    const electrostaticsScene = buildElectrostaticsScene();
    const solverStudioScene = buildSolverStudioScene();

    const tabs: ReadonlyArray<{ id: DemoTab; label: string; icon: string; subtitle: string }> = [
        {
            id: "asy-proof",
            label: "Asymptote → 3b1b Proof",
            icon: "functions",
            subtitle: "Parse AoPS Asymptote into Manim Mobjects & animate a reactive orthocenter proof.",
        },
        {
            id: "electrostatics",
            label: "Electrostatics Explorer",
            icon: "bolt",
            subtitle: "Live vector fields, marching-squares equipotentials, and interactive charge sliders.",
        },
        {
            id: "solver-studio",
            label: "Whiteboard Solver Studio",
            icon: "shapes",
            subtitle: "Real DampedLeastSquaresSolver animation paired live with an interactive Whiteboard.",
        },
    ];

    function handleOpenInWhiteboard(sourceLabel: string) {
        return (payload: { asyCode: string; asyScene: AsyScene; time: number }) => {
            frozenAsyCode = payload.asyCode;
            frozenBanner = `Frozen from "${sourceLabel}" at t = ${payload.time.toFixed(2)}s (${payload.asyScene.elements.length} Asymptote elements)`;
            wbStore.loadAsy(payload.asyCode);
            activeTab = "solver-studio";
        };
    }

    function refreshAsyFromWhiteboard() {
        frozenAsyCode = wbStore.toAsy();
        frozenBanner = "Serialized current interactive Whiteboard edits back to Asymptote.";
    }
</script>

<svelte:head>
    <title>Manim Visualizer · ProblemCloud</title>
</svelte:head>

<div class="mx-auto flex max-w-7xl flex-col gap-5 p-4 pb-10">
    <!-- Header -->
    <div class="flex flex-wrap items-end justify-between gap-3 border-b border-border/80 pb-4">
        <div>
            <h1 class="flex items-center gap-2 text-2xl font-semibold tracking-tight text-foreground">
                <Icon name="insights" fontsize="1.75rem" class="text-primary" />
                Manim Visualizer Showcase
            </h1>
            <p class="mt-1 text-sm text-muted-foreground">
                100% offline pure-TS Manim engine + KaTeX overlay + bidirectional Asymptote &amp; Whiteboard solver bridges.
            </p>
        </div>
        <span class="rounded-full border border-border/70 bg-surface-container-low px-3 py-1 font-mono text-xs text-muted-foreground">
            0 MathJax · 0 Network · Cloudflare-Ready
        </span>
    </div>

    <!-- Tab Selector -->
    <div class="grid grid-cols-1 gap-2.5 md:grid-cols-3">
        {#each tabs as tab (tab.id)}
            <button
                type="button"
                onclick={() => (activeTab = tab.id)}
                class="flex flex-col items-start gap-1 rounded-xl border p-3.5 text-left transition-colors {activeTab === tab.id
                    ? 'border-primary bg-primary/8 shadow-xs'
                    : 'border-border/70 bg-surface-container-lowest hover:bg-surface-container-low'}"
            >
                <div class="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <Icon name={tab.icon} fontsize="1.15rem" class="text-primary" />
                    <span>{tab.label}</span>
                </div>
                <p class="text-xs leading-relaxed text-muted-foreground">{tab.subtitle}</p>
            </button>
        {/each}
    </div>

    <!-- Tab 1: Asymptote -> 3b1b Proof -->
    {#if activeTab === "asy-proof"}
        <div class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
            <ManimExplainer
                scene={asyProofResult.scene}
                title="Orthocenter Reflection Proof (Live Asymptote Import)"
                onOpenInWhiteboard={handleOpenInWhiteboard("Asymptote → 3b1b Proof")}
            />

            <div class="flex flex-col overflow-hidden rounded-xl border border-border/80 bg-surface-container-lowest">
                <div class="flex items-center justify-between border-b border-border/70 bg-surface-container-low/60 px-3 py-2">
                    <div class="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <Icon name="code" fontsize="1rem" class="text-primary" />
                        <span>Live AoPS Asymptote Source</span>
                    </div>
                    <button
                        type="button"
                        onclick={() => (asyInput = DEFAULT_ORTHOCENTER_ASY)}
                        class="rounded border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                        Reset
                    </button>
                </div>
                <textarea
                    bind:value={asyInput}
                    spellcheck="false"
                    class="min-h-[320px] flex-1 resize-none border-0 bg-transparent p-3 font-mono text-xs leading-relaxed text-foreground focus:ring-0"
                ></textarea>
                <div class="flex items-center justify-between border-t border-border/70 bg-surface-container-low/50 px-3 py-2 text-xs text-muted-foreground">
                    <span>Converted {asyProofResult.elementCount} Mobjects</span>
                    <span class="font-mono">
                        {asyProofResult.diagnostics.length === 0
                            ? "Parse OK"
                            : `${asyProofResult.diagnostics.length} diagnostic(s)`}
                    </span>
                </div>
            </div>
        </div>
    {/if}

    <!-- Tab 2: Electrostatics Field & Potential Explorer -->
    {#if activeTab === "electrostatics"}
        <ManimExplainer
            scene={electrostaticsScene}
            title="Electrostatics Field, Equipotentials & 2×2 Potential Bridge"
            onOpenInWhiteboard={handleOpenInWhiteboard("Electrostatics Explorer")}
        />
    {/if}

    <!-- Tab 3: Whiteboard Solver <-> Animation Studio -->
    {#if activeTab === "solver-studio"}
        <div class="flex flex-col gap-4">
            <ManimExplainer
                scene={solverStudioScene}
                title="Sliding Ladder Mechanism (DampedLeastSquaresSolver + Locus Trace)"
                onOpenInWhiteboard={handleOpenInWhiteboard("Whiteboard Solver Studio")}
            />

            <div class="flex flex-col gap-3 rounded-xl border border-border/80 bg-surface-container-lowest p-3">
                <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
                    <div>
                        <h2 class="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                            <Icon name="shapes" fontsize="1.05rem" class="text-primary" />
                            Interactive Whiteboard Inspector
                        </h2>
                        <p class="text-xs text-muted-foreground">
                            {frozenBanner ||
                                'Click "Open in Whiteboard" on any tab above to freeze that exact animation frame and edit it here.'}
                        </p>
                    </div>
                    <button
                        type="button"
                        onclick={refreshAsyFromWhiteboard}
                        class="inline-flex items-center gap-1.5 rounded-md border border-border/70 px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
                    >
                        <Icon name="code" fontsize="0.95rem" />
                        <span>Dump Whiteboard → .asy</span>
                    </button>
                </div>

                <div class="flex flex-wrap items-start gap-2">
                    <WhiteboardToolbar store={wbStore} />
                    <WhiteboardCommandCard store={wbStore} />
                    <WhiteboardPropertyCard store={wbStore} />
                </div>

                <div class="grid h-[460px] grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
                    <div class="min-h-0 overflow-hidden rounded-xl border border-border/70">
                        <Whiteboard store={wbStore} />
                    </div>
                    <div class="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border/70 bg-surface-container-low/50">
                        <div class="border-b border-border/60 px-3 py-2 text-xs font-semibold text-muted-foreground">
                            Serialized Asymptote Frame
                        </div>
                        <pre class="flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">{frozenAsyCode ||
                                wbStore.toAsy()}</pre>
                    </div>
                </div>
            </div>
        </div>
    {/if}
</div>
