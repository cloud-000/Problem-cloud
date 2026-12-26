// AUTO-SYNCED from manim-clone/src/core/prepare.ts — do not edit directly; run `bun run manim:sync`.
import {
  expressions,
  immutableResources,
  sampleDrawing,
  type Picture,
  type Resources,
  type Typesetter,
} from "./drawing.ts"
import type { ParamOverrides } from "./reactive.ts"
import { viewportFor, type Viewport } from "./render.ts"
import type { Point, Scene } from "./scene.ts"

export interface PrepareOptions {
  typeset?: Typesetter
  resources?: Resources
}

export async function prepareDrawing(scene: Scene, viewport: Viewport, options: PrepareOptions = {}) {
  let resources: Resources
  if (options.resources) {
    resources = immutableResources(options.resources)
  } else {
    const needed = expressions(scene)
    if (needed.size === 0) {
      resources = immutableResources({})
    } else if (options.typeset) {
      resources = immutableResources(Object.fromEntries(await options.typeset(needed)))
    } else {
      throw new Error("Scene contains LaTeX equations; provide resources or a typeset function.")
    }
  }
  return (seconds: number, size?: Point, overrides?: ParamOverrides): Picture => {
    const drawing = sampleDrawing(scene, seconds, overrides, resources)
    const pixelSize: Point = size ?? [viewport.width, viewport.height]
    const frameViewport = viewportFor({ view: drawing.view ?? scene.view }, pixelSize)
    return {
      ...drawing,
      ...frameViewport,
      background: scene.background,
      resources,
    }
  }
}
