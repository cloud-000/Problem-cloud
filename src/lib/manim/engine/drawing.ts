import { lerpColor } from "./color";
import { axesPoint, sampleCurvePath, type Geometry, type LabelStyle, type PathStyle } from "./geometry";
import { withSampleContext, type ParamOverrides } from "./reactive";
import type { Mobject, Point, SampledObject, Scene, StyleOverride, View } from "./scene";
import type { Viewport } from "./render";

export type Formula = { readonly box: readonly [number, number, number, number]; readonly markup: string };
export type Typesetter = (
    expressions: ReadonlySet<string>,
) => Promise<ReadonlyMap<string, Formula>> | ReadonlyMap<string, Formula>;

export function number(value: number): string {
    return String(Number(value.toFixed(6)));
}

export function pair([x, y]: Point): string {
    return `${number(x)} ${number(y)}`;
}

function axesLayout(axes: Extract<Geometry, { kind: "axes" }>, override?: StyleOverride) {
    const { x, y, width, height, xStep, yStep } = axes;
    let color = override?.color ?? override?.stroke ?? axes.color;
    if (override?.tint && override.tint.amount > 0) {
        color = lerpColor(color, override.tint.color, override.tint.amount);
    }
    const left = -width / 2;
    const bottom = -height / 2;
    const [vertical, horizontal] = axesPoint(
        axes,
        Math.max(x[0], Math.min(x[1], 0)),
        Math.max(y[0], Math.min(y[1], 0)),
    );
    const grid: string[] = [];
    const lines = [`M${pair([left, horizontal])}h${width}`, `M${pair([vertical, bottom])}v${height}`];
    const labels: { value: string; point: Point; align: "middle" | "end" }[] = [];

    const ticks = (range: readonly [number, number], step: number) => {
        const start = Math.ceil(range[0] / step - 1e-10);
        const count = Math.max(0, Math.floor(range[1] / step + 1e-10) - start + 1);
        return Array.from({ length: Math.min(201, count) }, (_, index) => (start + index) * step);
    };

    for (const value of ticks(x, xStep)) {
        const [position] = axesPoint(axes, value, 0);
        grid.push(`M${pair([position, bottom])}v${height}`);
        lines.push(`M${pair([position, horizontal - 0.055])}v0.11`);
        if (axes.labels && value !== 0)
            labels.push({ value: number(value), point: [position, horizontal - 0.24], align: "middle" });
    }
    for (const value of ticks(y, yStep)) {
        const [, position] = axesPoint(axes, 0, value);
        grid.push(`M${pair([left, position])}h${width}`);
        lines.push(`M${pair([vertical - 0.055, position])}h0.11`);
        if (axes.labels && value !== 0)
            labels.push({ value: number(value), point: [vertical - 0.14, position], align: "end" });
    }

    return { grid: axes.grid ? grid.join("") : "", lines: lines.join(""), labels, color };
}

function mergeStyle(parent?: StyleOverride, child?: StyleOverride): StyleOverride | undefined {
    if (!parent) return child;
    if (!child) return parent;
    return { ...parent, ...child };
}

function resolvePathStyle(base: PathStyle, override?: StyleOverride): PathStyle {
    let stroke = override?.stroke ?? base.stroke;
    let fill = override?.fill ?? base.fill;
    const strokeWidth = override?.strokeWidth ?? base.strokeWidth;
    const fillOpacity = override?.fillOpacity ?? base.fillOpacity;
    if (override?.color !== undefined && override.stroke === undefined && override.fill === undefined) {
        if (stroke === "none") fill = override.color;
        else stroke = override.color;
    }
    if (override?.tint && override.tint.amount > 0) {
        if (stroke !== "none") stroke = lerpColor(stroke, override.tint.color, override.tint.amount);
        if (fill !== "none") fill = lerpColor(fill, override.tint.color, override.tint.amount);
    }
    return base.dash
        ? { stroke, strokeWidth, fill, fillOpacity, dash: [...base.dash] }
        : { stroke, strokeWidth, fill, fillOpacity };
}

function resolveLabelStyle(base: LabelStyle, override?: StyleOverride): LabelStyle {
    let color = override?.color ?? override?.stroke ?? base.color;
    if (override?.tint && override.tint.amount > 0) {
        color = lerpColor(color, override.tint.color, override.tint.amount);
    }
    return { color, size: base.size, align: base.align };
}

function primitive(g: Geometry, time: number, override?: StyleOverride) {
    switch (g.kind) {
        case "curve":
            return {
                kind: "path" as const,
                path: sampleCurvePath(g, time),
                style: resolvePathStyle(g.style, override),
                clip: g.clip && ([...g.clip] as Point),
            };
        case "axes":
            return { kind: "axes" as const, ...axesLayout(g, override) };
        case "equation":
            return { kind: "equation" as const, formulaId: g.value, style: resolveLabelStyle(g.style, override) };
        case "text":
            return { kind: "text" as const, value: g.value, style: resolveLabelStyle(g.style, override) };
        case "dynamicText":
            return { kind: "text" as const, value: g.compute(time), style: resolveLabelStyle(g.style, override) };
        case "path":
            return { kind: "path" as const, path: g.path, style: resolvePathStyle(g.style, override), clip: undefined };
        case "group":
        case "derived":
            return undefined;
    }
}

export type DrawNode = {
    readonly at: Point;
    readonly opacity: number;
    readonly draw: number;
    readonly scale: number;
    readonly rotation: number;
    shape?: ReturnType<typeof primitive>;
    children?: DrawNode[];
};
export type Drawing = { view?: View; nodes: DrawNode[] };
export type Resources = Readonly<Record<string, Formula>>;
export type Picture = Drawing & Viewport & { background: string; resources: Resources };

export function immutableResources(resources: Resources): Resources {
    return Object.freeze(
        Object.fromEntries(
            Object.entries(resources).map(([key, formula]) => [
                key,
                Object.freeze({ markup: formula.markup, box: Object.freeze([...formula.box] as const) }),
            ]),
        ),
    );
}

export function expressions(scene: Scene) {
    const ids = new Set<string>();
    function collect({ geometry }: Mobject) {
        if (geometry.kind === "equation") ids.add(geometry.value);
        if (geometry.kind === "group") geometry.children.forEach(collect);
        if (geometry.kind === "derived") geometry.equations.forEach((eq) => ids.add(eq));
    }
    scene.objects.forEach(collect);
    return ids;
}

function resolveMobject(object: Mobject, time: number, inheritedStyle?: StyleOverride): DrawNode {
    const g = object.geometry;
    if (g.kind === "group") {
        return {
            at: [...object.at],
            opacity: 1,
            draw: 1,
            scale: 1,
            rotation: 0,
            shape: undefined,
            children: g.children.map((child) => resolveMobject(child, time, inheritedStyle)),
        };
    }
    if (g.kind === "derived") {
        return {
            at: [...object.at],
            opacity: 1,
            draw: 1,
            scale: 1,
            rotation: 0,
            shape: undefined,
            children: [resolveMobject(g.compute(time), time, inheritedStyle)],
        };
    }
    return {
        at: [...object.at],
        opacity: 1,
        draw: 1,
        scale: 1,
        rotation: 0,
        shape: primitive(g, time, inheritedStyle),
    };
}

export function sampleDrawing(scene: Scene, seconds: number, overrides?: ParamOverrides): Drawing {
    const time = Math.min(scene.duration, Math.max(0, seconds));
    const valuesAt = scene.paramValuesAt ? (t: number) => scene.paramValuesAt(t) : undefined;
    const values = valuesAt ? valuesAt(time) : undefined;
    return withSampleContext({ time, values, overrides, valuesAt }, () => {
        function resolve(nodes: readonly SampledObject[], inheritedStyle?: StyleOverride): DrawNode[] {
            const visible: DrawNode[] = [];
            for (const { object, children, style, ...state } of nodes) {
                if (state.opacity <= 0 || state.draw <= 0 || state.scale === 0) continue;
                const effectiveStyle = mergeStyle(inheritedStyle, style);
                if (object.geometry.kind === "derived") {
                    const inner = object.geometry.compute(time);
                    visible.push({
                        ...state,
                        at: [...state.at],
                        shape: undefined,
                        children: [resolveMobject(inner, time, effectiveStyle)],
                    });
                    continue;
                }
                visible.push({
                    ...state,
                    at: [...state.at],
                    shape: primitive(object.geometry, time, effectiveStyle),
                    children: children && resolve(children, effectiveStyle),
                });
            }
            return visible;
        }
        return {
            view: [...scene.viewAt(time)] as View,
            nodes: resolve(scene.sample(time, overrides)),
        };
    });
}
