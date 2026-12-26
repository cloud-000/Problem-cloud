import {
    expressions,
    immutableResources,
    sampleDrawing,
    type Picture,
    type Resources,
    type Typesetter,
} from "./drawing";
import type { ParamOverrides } from "./reactive";
import { viewportFor, type Viewport } from "./render";
import type { Point, Scene } from "./scene";

export interface PrepareOptions {
    typeset?: Typesetter;
    resources?: Resources;
    allowMissingEquations?: boolean;
}

export async function prepareDrawing(scene: Scene, viewport: Viewport, options: PrepareOptions = {}) {
    let resources: Resources;
    if (options.resources) {
        resources = immutableResources(options.resources);
    } else {
        const needed = expressions(scene);
        if (needed.size === 0 || options.allowMissingEquations) {
            resources = immutableResources({});
        } else if (options.typeset) {
            resources = immutableResources(Object.fromEntries(await options.typeset(needed)));
        } else {
            throw new Error("Scene contains LaTeX equations; provide resources or a typeset function.");
        }
    }
    return (seconds: number, size?: Point, overrides?: ParamOverrides): Picture => {
        const drawing = sampleDrawing(scene, seconds, overrides, resources);
        const pixelSize: Point = size ?? [viewport.width, viewport.height];
        const frameViewport = viewportFor({ view: drawing.view ?? scene.view }, pixelSize);
        return {
            ...drawing,
            ...frameViewport,
            background: scene.background,
            resources,
        };
    };
}
