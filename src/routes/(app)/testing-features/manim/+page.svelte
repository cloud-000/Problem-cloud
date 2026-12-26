<script lang="ts">
    import { ManimExplainer } from "#lib/components/manim/index.js";
    import { buildOrthocenterReflectionScene } from "./demos.js";

    const orthocenterScene = buildOrthocenterReflectionScene();
</script>

<svelte:head>
    <title>Orthocenter Reflection · ProblemCloud</title>
</svelte:head>

<div class="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6 pb-12">
    <header class="flex flex-col gap-1 px-1">
        <h1 class="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            Orthocenter Reflection
        </h1>
        <p class="text-sm text-muted-foreground">
            The reflection of a triangle's orthocenter across any side always lies on its circumcircle.
        </p>
    </header>

    <ManimExplainer scene={orthocenterScene} />

    <p class="px-1 text-center text-xs text-muted-foreground">
        Tip: Grab vertices A, B, or C directly on the circle at any point during or after the proof—try dragging into an
        obtuse triangle.
    </p>
</div>
