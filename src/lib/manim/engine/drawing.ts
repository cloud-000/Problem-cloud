import { lerpColor } from "./color";
import {
    axesPoint,
    resolvePoint,
    sampleCurvePath,
    type DragHandle,
    type Geometry,
    type LabelStyle,
    type PathStyle,
} from "./geometry";
import { bounds } from "./layout";
import { parsePath } from "./morph";
import { getMoveOffset } from "./movable";
import { withSampleContext, type ParamOverrides } from "./reactive";
import type { Mobject, Point, SampledObject, Scene, StyleOverride, View } from "./scene";
import type { Viewport } from "./render";

export type Formula = { readonly box: readonly [number, number, number, number]; readonly markup: string };
export type Typesetter = (
    expressions: ReadonlySet<string>,
) => Promise<ReadonlyMap<string, Formula>> | ReadonlyMap<string, Formula>;

export type DrawHandleHit =
    | { readonly kind: "point"; readonly radius: number }
    | { readonly kind: "bbox"; readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }
    | { readonly kind: "segments"; readonly polylines: readonly (readonly Point[])[]; readonly tolerance: number };

export interface DrawHandle {
    readonly id: string;
    readonly at: Point;
    readonly radius: number;
    readonly label?: string;
    readonly color?: string;
    readonly opacity?: number;
    /** Optional richer hit-test geometry for non-point objects (lines, paths, equations, groups). */
    readonly hit?: DrawHandleHit;
    /** Whether to show a circular point halo affordance (default true for point handles, false for bbox/segment handles unless requested). */
    readonly showHalo?: boolean;
}

export function number(value: number): string {
    return String(Number(value.toFixed(6)));
}

export function pair([x, y]: Point): string {
    return `${number(x)} ${number(y)}`;
}

type Matrix2D = readonly [a: number, b: number, c: number, d: number, tx: number, ty: number];
const IDENTITY: Matrix2D = [1, 0, 0, 1, 0, 0];

function composeMatrix(parent: Matrix2D, at: Point, rotationDeg: number, scale: number): Matrix2D {
    const [a, b, c, d, tx, ty] = parent;
    const rad = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const sc = scale * cos;
    const ss = scale * sin;
    return [
        a * sc + c * ss,
        b * sc + d * ss,
        -a * ss + c * sc,
        -b * ss + d * sc,
        a * at[0] + c * at[1] + tx,
        b * at[0] + d * at[1] + ty,
    ];
}

function applyMatrix(m: Matrix2D, [x, y]: Point): Point {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function deriveAutoHit(
    object: Mobject,
    shape: ReturnType<typeof primitive>,
    matrix: Matrix2D,
    worldScale: number,
    resources?: Resources,
): { at: Point; radius: number; hit: DrawHandleHit; showHalo: boolean } {
    if (shape?.kind === "path") {
        const subpaths = parsePath(shape.path);
        let lMinX = Infinity,
            lMinY = Infinity,
            lMaxX = -Infinity,
            lMaxY = -Infinity;
        let wMinX = Infinity,
            wMinY = Infinity,
            wMaxX = -Infinity,
            wMaxY = -Infinity;
        const polylines: Point[][] = [];
        for (const sp of subpaths) {
            if (sp.points.length === 0) continue;
            const worldPts: Point[] = [];
            for (const p of sp.points) {
                if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
                if (p[0] < lMinX) lMinX = p[0];
                if (p[1] < lMinY) lMinY = p[1];
                if (p[0] > lMaxX) lMaxX = p[0];
                if (p[1] > lMaxY) lMaxY = p[1];
                const wp = applyMatrix(matrix, p);
                if (wp[0] < wMinX) wMinX = wp[0];
                if (wp[1] < wMinY) wMinY = wp[1];
                if (wp[0] > wMaxX) wMaxX = wp[0];
                if (wp[1] > wMaxY) wMaxY = wp[1];
                worldPts.push(wp);
            }
            if (worldPts.length > 0) polylines.push(worldPts);
        }
        if (polylines.length === 0) {
            const r = 0.45 * worldScale;
            return { at: applyMatrix(matrix, [0, 0]), radius: r, hit: { kind: "point", radius: r }, showHalo: true };
        }
        const worldCenter: Point = [(wMinX + wMaxX) / 2, (wMinY + wMaxY) / 2];
        const localHalfW = (lMaxX - lMinX) / 2;
        const localHalfH = (lMaxY - lMinY) / 2;
        if (Math.max(localHalfW, localHalfH) <= 0.25 + 1e-6) {
            const r = 0.45 * worldScale;
            return { at: worldCenter, radius: r, hit: { kind: "point", radius: r }, showHalo: true };
        }
        const tolerance = Math.max(0.28, (shape.style.strokeWidth / 2) * worldScale);
        return {
            at: worldCenter,
            radius: tolerance,
            hit: { kind: "segments", polylines, tolerance },
            showHalo: false,
        };
    }

    if (shape?.kind === "axes") {
        const subpaths = parsePath(shape.lines);
        let wMinX = Infinity,
            wMinY = Infinity,
            wMaxX = -Infinity,
            wMaxY = -Infinity;
        const polylines: Point[][] = [];
        for (const sp of subpaths) {
            if (sp.points.length === 0) continue;
            const worldPts: Point[] = [];
            for (const p of sp.points) {
                const wp = applyMatrix(matrix, p);
                if (wp[0] < wMinX) wMinX = wp[0];
                if (wp[1] < wMinY) wMinY = wp[1];
                if (wp[0] > wMaxX) wMaxX = wp[0];
                if (wp[1] > wMaxY) wMaxY = wp[1];
                worldPts.push(wp);
            }
            if (worldPts.length > 0) polylines.push(worldPts);
        }
        const worldCenter: Point =
            polylines.length > 0 ? [(wMinX + wMaxX) / 2, (wMinY + wMaxY) / 2] : applyMatrix(matrix, [0, 0]);
        return {
            at: worldCenter,
            radius: 0.28,
            hit: { kind: "segments", polylines, tolerance: 0.28 },
            showHalo: false,
        };
    }

    // text, equation, group, derived -> world bounding box
    const b = bounds(object, resources);
    let objOwnAt: Point = object.at;
    if (object.dynamicAt) {
        try {
            objOwnAt = object.dynamicAt();
        } catch {
            // Fall back to static at when dynamicAt throws outside context
        }
    }
    const lx0 = b.minX - objOwnAt[0];
    const ly0 = b.minY - objOwnAt[1];
    const lx1 = b.maxX - objOwnAt[0];
    const ly1 = b.maxY - objOwnAt[1];
    const corners = [
        applyMatrix(matrix, [lx0, ly0]),
        applyMatrix(matrix, [lx1, ly0]),
        applyMatrix(matrix, [lx1, ly1]),
        applyMatrix(matrix, [lx0, ly1]),
    ];
    let wMinX = Infinity,
        wMinY = Infinity,
        wMaxX = -Infinity,
        wMaxY = -Infinity;
    for (const [cx, cy] of corners) {
        if (cx < wMinX) wMinX = cx;
        if (cy < wMinY) wMinY = cy;
        if (cx > wMaxX) wMaxX = cx;
        if (cy > wMaxY) wMaxY = cy;
    }
    const worldCenter: Point = [(wMinX + wMaxX) / 2, (wMinY + wMaxY) / 2];
    const radius = Math.max(0.25, Math.min(wMaxX - wMinX, wMaxY - wMinY) / 2);
    return {
        at: worldCenter,
        radius,
        hit: { kind: "bbox", minX: wMinX, minY: wMinY, maxX: wMaxX, maxY: wMaxY },
        showHalo: false,
    };
}

function recordHandle(
    object: Mobject,
    shape: ReturnType<typeof primitive>,
    matrix: Matrix2D,
    handles: DrawHandle[],
    effOpacity = 1,
    resources?: Resources,
): void {
    const drag: DragHandle | undefined = object.drag;
    if (!drag) return;
    const worldScale = Math.hypot(matrix[0], matrix[1]) || 1;
    const opacity = drag.opacity ?? effOpacity;

    if (drag.autoHit && drag.at === undefined) {
        const derived = deriveAutoHit(object, shape, matrix, worldScale, resources);
        const showHalo = drag.showHalo ?? derived.showHalo;
        handles.push({
            id: drag.id,
            at: derived.at,
            radius: derived.radius,
            hit: derived.hit,
            showHalo,
            ...(drag.label !== undefined ? { label: drag.label } : {}),
            ...(drag.color !== undefined ? { color: drag.color } : {}),
            opacity,
        });
        return;
    }

    const local: Point = drag.at !== undefined ? resolvePoint(drag.at) : [0, 0];
    if (!Number.isFinite(local[0]) || !Number.isFinite(local[1])) return;
    const worldAt = applyMatrix(matrix, local);
    const radius = drag.radius * worldScale;
    handles.push({
        id: drag.id,
        at: worldAt,
        radius,
        ...(drag.label !== undefined ? { label: drag.label } : {}),
        ...(drag.color !== undefined ? { color: drag.color } : {}),
        opacity,
        ...(drag.showHalo !== undefined ? { showHalo: drag.showHalo } : {}),
    });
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
        if (axes.labels && value !== 0) {
            labels.push({ value: number(value), point: [position, horizontal - 0.24], align: "middle" });
        }
    }
    for (const value of ticks(y, yStep)) {
        const [, position] = axesPoint(axes, 0, value);
        grid.push(`M${pair([left, position])}h${width}`);
        lines.push(`M${pair([vertical - 0.055, position])}h0.11`);
        if (axes.labels && value !== 0) {
            labels.push({ value: number(value), point: [vertical - 0.14, position], align: "end" });
        }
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
        case "dynamic-path":
            return {
                kind: "path" as const,
                path: g.build(time),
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
export type Drawing = { view?: View; nodes: DrawNode[]; handles?: DrawHandle[] };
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

export function expressions(scene: Scene): Set<string> {
    const ids = new Set<string>();
    function collect({ geometry }: Mobject) {
        if (geometry.kind === "equation") ids.add(geometry.value);
        if (geometry.kind === "group") geometry.children.forEach(collect);
        if (geometry.kind === "derived") geometry.equations.forEach((eq) => ids.add(eq));
    }
    scene.objects.forEach(collect);
    return ids;
}

function resolveNodeAt(object: Mobject, sampledAt?: Point, overrides?: ParamOverrides): Point {
    let base: Point;
    if (object.dynamicAt) {
        const dyn = object.dynamicAt();
        base = sampledAt
            ? [dyn[0] + (sampledAt[0] - object.at[0]), dyn[1] + (sampledAt[1] - object.at[1])]
            : [dyn[0], dyn[1]];
    } else {
        const src = sampledAt ?? object.at;
        base = [src[0], src[1]];
    }
    const move = getMoveOffset(object.drag, overrides);
    return move ? [base[0] + move[0], base[1] + move[1]] : base;
}

function resolveMobject(
    object: Mobject,
    time: number,
    inheritedStyle: StyleOverride | undefined,
    parentMatrix: Matrix2D,
    handles: DrawHandle[],
    effOpacity: number,
    overrides?: ParamOverrides,
    resources?: Resources,
): DrawNode {
    const at = resolveNodeAt(object, undefined, overrides);
    const matrix = composeMatrix(parentMatrix, at, 0, 1);
    const g = object.geometry;
    if (g.kind === "group") {
        recordHandle(object, undefined, matrix, handles, effOpacity, resources);
        return {
            at,
            opacity: 1,
            draw: 1,
            scale: 1,
            rotation: 0,
            shape: undefined,
            children: g.children.map((child) =>
                resolveMobject(child, time, inheritedStyle, matrix, handles, effOpacity, overrides, resources),
            ),
        };
    }
    if (g.kind === "derived") {
        recordHandle(object, undefined, matrix, handles, effOpacity, resources);
        return {
            at,
            opacity: 1,
            draw: 1,
            scale: 1,
            rotation: 0,
            shape: undefined,
            children: [
                resolveMobject(g.compute(time), time, inheritedStyle, matrix, handles, effOpacity, overrides, resources),
            ],
        };
    }
    const shape = primitive(g, time, inheritedStyle);
    recordHandle(object, shape, matrix, handles, effOpacity, resources);
    return {
        at,
        opacity: 1,
        draw: 1,
        scale: 1,
        rotation: 0,
        shape,
    };
}

export function sampleDrawing(
    scene: Scene,
    seconds: number,
    overrides?: ParamOverrides,
    resources?: Resources,
): Drawing {
    const time = Math.min(scene.duration, Math.max(0, seconds));
    const valuesAt = scene.paramValuesAt ? (t: number) => scene.paramValuesAt(t) : undefined;
    const values = valuesAt ? valuesAt(time) : undefined;
    return withSampleContext({ time, values, overrides, valuesAt }, () => {
        const handles: DrawHandle[] = [];
        function resolve(
            nodes: readonly SampledObject[],
            inheritedStyle: StyleOverride | undefined,
            parentMatrix: Matrix2D,
            parentOpacity: number,
        ): DrawNode[] {
            const visible: DrawNode[] = [];
            for (const { object, children, style, ...state } of nodes) {
                if (state.opacity <= 0 || state.draw <= 0 || state.scale === 0) continue;
                const effOpacity = parentOpacity * Math.min(1, state.opacity);
                const effectiveStyle = mergeStyle(inheritedStyle, style);
                const at = resolveNodeAt(object, state.at, overrides);
                const matrix = composeMatrix(parentMatrix, at, state.rotation, state.scale);
                if (object.geometry.kind === "derived") {
                    recordHandle(object, undefined, matrix, handles, effOpacity, resources);
                    const inner = object.geometry.compute(time);
                    visible.push({
                        ...state,
                        at,
                        shape: undefined,
                        children: [
                            resolveMobject(inner, time, effectiveStyle, matrix, handles, effOpacity, overrides, resources),
                        ],
                    });
                    continue;
                }
                const shape = primitive(object.geometry, time, effectiveStyle);
                recordHandle(object, shape, matrix, handles, effOpacity, resources);
                visible.push({
                    ...state,
                    at,
                    shape,
                    children: children && resolve(children, effectiveStyle, matrix, effOpacity),
                });
            }
            return visible;
        }
        const nodes = resolve(scene.sample(time, overrides), undefined, IDENTITY, 1);
        return {
            view: [...scene.viewAt(time)] as View,
            nodes,
            ...(handles.length > 0 ? { handles } : {}),
        };
    });
}
