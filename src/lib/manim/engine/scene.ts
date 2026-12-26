import { lerpColor } from "./color";
import { sampleCurvePath, type DragHandle, type Geometry } from "./geometry";
import { bounds } from "./layout";
import { alignSubpaths, interpolateSubpaths, subpathsToSvgPath, type Subpath } from "./morph";
import { getMoveOffset, makeFreeMoveDrag } from "./movable";
import {
    cloneParamValue,
    paramDescriptor,
    withSampleContext,
    type Param,
    type ParamDescriptor,
    type ParamOverrides,
    type ParamValue,
} from "./reactive";

export type Point = readonly [number, number];
export type Easing = (progress: number) => number;
export type View = readonly [x: number, y: number, width: number, height: number];

export interface Mobject {
    readonly geometry: Geometry;
    readonly at: Point;
    readonly dynamicAt?: () => Point;
    readonly drag?: DragHandle;
}

export interface StyleOverride {
    readonly stroke?: string;
    readonly fill?: string;
    readonly color?: string;
    readonly strokeWidth?: number;
    readonly fillOpacity?: number;
    readonly tint?: { readonly color: string; readonly amount: number };
}

export interface SampledObject {
    readonly object: Mobject;
    readonly at: Point;
    readonly opacity: number;
    readonly draw: number;
    readonly scale: number;
    readonly rotation: number;
    readonly style?: StyleOverride;
    readonly children?: readonly SampledObject[];
}

export interface Beat {
    readonly id: string;
    readonly title: string;
    readonly caption?: string;
    readonly start: number;
    readonly end: number;
}

export interface Scene {
    readonly view: View;
    readonly background: string;
    readonly duration: number;
    readonly objects: readonly Mobject[];
    readonly beats: readonly Beat[];
    readonly params: readonly ParamDescriptor[];
    readonly hasHandles: boolean;
    viewAt(seconds: number): View;
    paramValuesAt(seconds: number, overrides?: ParamOverrides): Record<string, ParamValue>;
    sample(seconds: number, overrides?: ParamOverrides): readonly SampledObject[];
    drag(handleId: string, scenePoint: Point, seconds: number, overrides?: ParamOverrides): ParamOverrides;
}

type CoreProperties = {
    readonly at: Point;
    readonly opacity: number;
    readonly draw: number;
    readonly scale: number;
    readonly rotation: number;
};
type StyleProperties = {
    stroke: string | undefined;
    fill: string | undefined;
    color: string | undefined;
    strokeWidth: number | undefined;
    fillOpacity: number | undefined;
    tint: { readonly color: string; readonly amount: number } | undefined;
};
type Properties = CoreProperties & StyleProperties;
type Property = keyof Properties;
type Curve<T> = (progress: number) => T;

interface Write<T> {
    start: number;
    end: number;
    curve: (previous: T) => Curve<T>;
}

type Writes = { [K in Property]: Write<Properties[K]>[] };
type Tracks = {
    at: (seconds: number) => Point;
    opacity: (seconds: number) => number;
    draw: (seconds: number) => number;
    scale: (seconds: number) => number;
    rotation: (seconds: number) => number;
    stroke?: (seconds: number) => string | undefined;
    fill?: (seconds: number) => string | undefined;
    color?: (seconds: number) => string | undefined;
    strokeWidth?: (seconds: number) => number | undefined;
    fillOpacity?: (seconds: number) => number | undefined;
    tint?: (seconds: number) => { readonly color: string; readonly amount: number } | undefined;
};

interface Effect {
    object: Mobject;
    reveals?: boolean;
    schedule(writes: Writes, start: number, end: number): void;
}

interface ParamEffect {
    param: Param<any>;
    schedule(writes: Write<ParamValue>[], start: number, end: number): void;
}

interface CameraEffect {
    schedule(writes: Write<View>[], start: number, end: number, baseView: View): void;
}

export type Clip =
    | { readonly kind: "sequence"; readonly clips: readonly Clip[] }
    | { readonly kind: "parallel"; readonly clips: readonly Clip[] }
    | { readonly kind: "stagger"; readonly lag: number; readonly clips: readonly Clip[] }
    | {
          readonly kind: "beat";
          readonly id?: string;
          readonly title: string;
          readonly caption?: string;
          readonly clips: readonly Clip[];
      }
    | { readonly kind: "morph"; readonly from: Mobject; readonly to: Mobject; readonly duration: number; readonly ease: Easing }
    | {
          readonly kind: "action";
          readonly duration: number;
          readonly effects: readonly Effect[];
          readonly paramEffects?: readonly ParamEffect[];
          readonly cameraEffects?: readonly CameraEffect[];
      };

const ticksPerSecond = 1_000_000;

export const linear: Easing = (progress) => progress;
export const smooth: Easing = (progress) => progress * progress * (3 - 2 * progress);
export const smoother: Easing = (t) => t * t * t * (10 + t * (-15 + 6 * t));
export const easeInCubic: Easing = (t) => t * t * t;
export const easeOutCubic: Easing = (t) => 1 - (1 - t) ** 3;
export const easeOutBack: Easing = (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
};
export const thereAndBack: Easing = (t) => (t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t));

function lerp(from: number, to: number, progress: number): number {
    if (progress === 0) return from;
    if (progress === 1) return to;
    return from * (1 - progress) + to * progress;
}

function lerpView(from: View, to: View, progress: number): View {
    return [
        lerp(from[0], to[0], progress),
        lerp(from[1], to[1], progress),
        lerp(from[2], to[2], progress),
        lerp(from[3], to[3], progress),
    ];
}

function validateDuration(duration: number): void {
    if (!Number.isFinite(duration) || duration < 0) {
        throw new RangeError("Clip duration must be finite and nonnegative");
    }
}

function validateView(view: View): void {
    const [x, y, width, height] = view;
    if (
        !view.every(Number.isFinite) ||
        width <= 0 ||
        height <= 0 ||
        !Number.isFinite(x + width) ||
        !Number.isFinite(y + height)
    ) {
        throw new RangeError("Scene view needs finite coordinates and positive dimensions");
    }
}

function action(duration: number, ...effects: Effect[]): Clip {
    validateDuration(duration);
    return { kind: "action", duration, effects };
}

function paramAction(duration: number, ...paramEffects: ParamEffect[]): Clip {
    validateDuration(duration);
    return { kind: "action", duration, effects: [], paramEffects };
}

function cameraAction(duration: number, ...cameraEffects: CameraEffect[]): Clip {
    validateDuration(duration);
    return { kind: "action", duration, effects: [], cameraEffects };
}

export function sequence(...clips: Clip[]): Clip {
    return { kind: "sequence", clips };
}

export function parallel(...clips: Clip[]): Clip {
    return { kind: "parallel", clips };
}

export function stagger(lagSeconds: number, ...clips: Clip[]): Clip {
    if (!Number.isFinite(lagSeconds) || lagSeconds < 0) {
        throw new RangeError("Stagger lag must be finite and nonnegative");
    }
    return { kind: "stagger", lag: lagSeconds, clips };
}

export function delay(seconds: number, ...clips: Clip[]): Clip {
    return sequence(hold(seconds), ...clips);
}

export function beat(
    titleOrOptions: string | { id?: string; title: string; caption?: string },
    ...clips: Clip[]
): Clip {
    const opts = typeof titleOrOptions === "string" ? { title: titleOrOptions } : titleOrOptions;
    return { kind: "beat", id: opts.id, title: opts.title, caption: opts.caption, clips };
}

export function hold(seconds: number): Clip {
    return action(seconds);
}

function set<T>(writes: Write<T>[], start: number, value: T): void {
    writes.push({ start, end: start, curve: () => () => value });
}

function scheduleTween<T>(
    writes: Write<T>[],
    start: number,
    end: number,
    ease: Easing,
    curve: (previous: T) => Curve<T>,
): void {
    writes.push({
        start,
        end,
        curve: (previous) => {
            const value = curve(previous);
            return (progress) => value(ease(progress));
        },
    });
}

export function add(object: Mobject): Clip {
    return action(0, {
        object,
        reveals: true,
        schedule(writes, start) {
            set(writes.opacity, start, 1);
            set(writes.draw, start, 1);
        },
    });
}

export function remove(object: Mobject): Clip {
    return action(0, {
        object,
        schedule(writes, start) {
            set(writes.opacity, start, 0);
        },
    });
}

export function draw(object: Mobject, seconds = 1, ease: Easing = smooth): Clip {
    return action(seconds, {
        object,
        reveals: true,
        schedule(writes, start, end) {
            set(writes.opacity, start, 1);
            scheduleTween(writes.draw, start, end, ease, () => linear);
        },
    });
}

function fade(object: Mobject, opacity: 0 | 1, ease: Easing): Effect {
    return {
        object,
        reveals: opacity === 1,
        schedule(writes, start, end) {
            if (opacity === 1) set(writes.draw, start, 1);
            scheduleTween(writes.opacity, start, end, ease, (from) => (progress) => lerp(from, opacity, progress));
        },
    };
}

export function fadeIn(object: Mobject, seconds = 1, ease: Easing = smooth): Clip {
    return action(seconds, fade(object, 1, ease));
}

export function fadeOut(object: Mobject, seconds = 1, ease: Easing = smooth): Clip {
    return action(seconds, fade(object, 0, ease));
}

export function fadeTo(object: Mobject, opacity: number, seconds = 0.6, ease: Easing = smooth): Clip {
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
        throw new RangeError("Opacity must be finite and between 0 and 1");
    }
    return action(seconds, {
        object,
        reveals: opacity > 0,
        schedule(writes, start, end) {
            if (opacity > 0 && writes.draw.length === 0) set(writes.draw, start, 1);
            scheduleTween(writes.opacity, start, end, ease, (from) => (progress) => lerp(from, opacity, progress));
        },
    });
}

export function popIn(object: Mobject, seconds = 0.42, ease: Easing = easeOutBack): Clip {
    return action(seconds, {
        object,
        reveals: true,
        schedule(writes, start, end) {
            set(writes.draw, start, 1);
            scheduleTween(writes.opacity, start, end, smooth, () => linear);
            scheduleTween(writes.scale, start, end, ease, () => linear);
        },
    });
}

export function write(object: Mobject, seconds = 1, ease: Easing = smooth): Clip {
    return action(seconds, {
        object,
        reveals: true,
        schedule(writes, start, end) {
            set(writes.opacity, start, 1);
            scheduleTween(writes.draw, start, end, ease, () => linear);
        },
    });
}

export function replace(from: Mobject, to: Mobject, seconds = 1, ease: Easing = smooth): Clip {
    if (from === to) return hold(seconds);
    return action(seconds, fade(from, 0, ease), fade(to, 1, ease));
}

export function moveTo(object: Mobject, at: Point, seconds = 1, ease: Easing = smooth): Clip {
    const [x, y] = at;
    return action(seconds, {
        object,
        schedule(writes, start, end) {
            scheduleTween(writes.at, start, end, ease, ([fromX, fromY]) => (progress): Point => [
                lerp(fromX, x, progress),
                lerp(fromY, y, progress),
            ]);
        },
    });
}

export function follow(
    object: Mobject,
    position: (progress: number) => Point,
    seconds = 1,
    ease: Easing = smooth,
): Clip {
    return action(seconds, {
        object,
        schedule(writes, start, end) {
            scheduleTween(writes.at, start, end, ease, () => position);
        },
    });
}

export function scaleTo(object: Mobject, targetScale: number, seconds = 1, ease: Easing = smooth): Clip {
    return action(seconds, {
        object,
        schedule(writes, start, end) {
            scheduleTween(writes.scale, start, end, ease, (from) => (progress) => lerp(from, targetScale, progress));
        },
    });
}

export function rotateTo(object: Mobject, degrees: number, seconds = 1, ease: Easing = smooth): Clip {
    return action(seconds, {
        object,
        schedule(writes, start, end) {
            scheduleTween(writes.rotation, start, end, ease, (from) => (progress) => lerp(from, degrees, progress));
        },
    });
}

export function recolor(
    object: Mobject,
    style:
        | string
        | { stroke?: string; fill?: string; color?: string; strokeWidth?: number; fillOpacity?: number },
    seconds = 1,
    ease: Easing = smooth,
): Clip {
    return action(seconds, {
        object,
        schedule(writes, start, end) {
            const g = object.geometry;
            if (typeof style === "string") {
                if (g.kind === "path" || g.kind === "curve" || g.kind === "dynamic-path") {
                    if (g.style.stroke === "none") {
                        scheduleTween(writes.fill, start, end, ease, (from) => (p) => lerpColor(from ?? "none", style, p));
                    } else {
                        scheduleTween(writes.stroke, start, end, ease, (from) => (p) => lerpColor(from ?? "#e9eef8", style, p));
                    }
                } else if (g.kind === "text" || g.kind === "equation" || g.kind === "dynamicText" || g.kind === "axes") {
                    scheduleTween(writes.color, start, end, ease, (from) => (p) => lerpColor(from ?? "#e9eef8", style, p));
                } else {
                    scheduleTween(writes.tint, start, end, ease, (from) => (p) =>
                        from
                            ? { color: lerpColor(from.color, style, p), amount: lerp(from.amount, 1, p) }
                            : { color: style, amount: p },
                    );
                }
                return;
            }

            if (style.stroke !== undefined) {
                const target = style.stroke;
                scheduleTween(writes.stroke, start, end, ease, (from) => (p) => lerpColor(from ?? "none", target, p));
            }
            if (style.fill !== undefined) {
                const target = style.fill;
                scheduleTween(writes.fill, start, end, ease, (from) => (p) => lerpColor(from ?? "none", target, p));
            }
            if (style.color !== undefined) {
                const target = style.color;
                scheduleTween(writes.color, start, end, ease, (from) => (p) => lerpColor(from ?? "#e9eef8", target, p));
            }
            if (style.strokeWidth !== undefined) {
                const target = style.strokeWidth;
                if (!Number.isFinite(target) || target < 0) {
                    throw new RangeError("Stroke width must be finite and nonnegative");
                }
                scheduleTween(writes.strokeWidth, start, end, ease, (from) => (p) =>
                    Math.max(0, lerp(from ?? 0.045, target, p)),
                );
            }
            if (style.fillOpacity !== undefined) {
                const target = style.fillOpacity;
                if (!Number.isFinite(target) || target < 0 || target > 1) {
                    throw new RangeError("Fill opacity must be finite and between 0 and 1");
                }
                scheduleTween(writes.fillOpacity, start, end, ease, (from) => (p) =>
                    Math.max(0, Math.min(1, lerp(from ?? 1, target, p))),
                );
            }
        },
    });
}

export function indicate(
    object: Mobject,
    options: { scale?: number; color?: string; seconds?: number } = {},
): Clip {
    const targetScale = options.scale ?? 1.18;
    const targetColor = options.color ?? "#ffd27d";
    const seconds = options.seconds ?? 1;
    const pulse = (p: number) => (p <= 0 || p >= 1 ? 0 : Math.sin(Math.PI * p));

    return action(seconds, {
        object,
        schedule(writes, start, end) {
            scheduleTween(writes.scale, start, end, linear, (from) => (p) => lerp(from, from * targetScale, pulse(p)));
            const g = object.geometry;
            if (g.kind === "path" || g.kind === "curve" || g.kind === "dynamic-path") {
                const channel = g.style.stroke === "none" ? writes.fill : writes.stroke;
                scheduleTween(channel, start, end, linear, (from) => (p) => {
                    const w = pulse(p);
                    return w === 0 ? from : lerpColor(from ?? "none", targetColor, w);
                });
            } else if (g.kind === "text" || g.kind === "equation" || g.kind === "dynamicText" || g.kind === "axes") {
                scheduleTween(writes.color, start, end, linear, (from) => (p) => {
                    const w = pulse(p);
                    return w === 0 ? from : lerpColor(from ?? "#e9eef8", targetColor, w);
                });
            } else {
                scheduleTween(writes.tint, start, end, linear, (from) => (p) => {
                    const w = pulse(p);
                    if (w === 0) return from;
                    return from
                        ? { color: lerpColor(from.color, targetColor, w), amount: Math.max(from.amount, w) }
                        : { color: targetColor, amount: w };
                });
            }
        },
    });
}

export function morph(from: Mobject, to: Mobject, seconds = 1, ease: Easing = smooth): Clip {
    validateDuration(seconds);
    if (from === to) return hold(seconds);
    return { kind: "morph", from, to, duration: seconds, ease };
}

export function setParam<T extends ParamValue>(p: Param<T>, value: T): Clip {
    const stored = cloneParamValue(value);
    return paramAction(0, {
        param: p,
        schedule(writes, start) {
            set(writes, start, stored);
        },
    });
}

export function tween(p: Param<number>, to: number, seconds?: number, ease?: Easing): Clip;
export function tween(p: Param<Point>, to: Point, seconds?: number, ease?: Easing): Clip;
export function tween(p: Param<string>, to: string, seconds?: number, ease?: Easing): Clip;
export function tween<T extends number | Point | string>(
    p: Param<T>,
    to: T,
    seconds = 1,
    ease: Easing = smooth,
): Clip {
    const target = cloneParamValue(to);
    return paramAction(seconds, {
        param: p,
        schedule(writes, start, end) {
            if (p.kind === "number") {
                const endVal = target as number;
                scheduleTween(writes, start, end, ease, (from) => (progress) => lerp(from as number, endVal, progress));
            } else if (p.kind === "point") {
                const [tx, ty] = target as Point;
                scheduleTween(writes, start, end, ease, (from) => {
                    const [fx, fy] = from as Point;
                    return (progress): Point => [lerp(fx, tx, progress), lerp(fy, ty, progress)];
                });
            } else if (p.kind === "color") {
                const endColor = target as string;
                scheduleTween(writes, start, end, ease, (from) => (progress) =>
                    lerpColor(from as string, endColor, progress),
                );
            } else {
                throw new TypeError(`Cannot tween parameter "${p.id}" of kind "${p.kind}".`);
            }
        },
    });
}

export function followParam<T extends ParamValue>(
    p: Param<T>,
    curve: (progress: number) => T,
    seconds = 1,
    ease: Easing = smooth,
): Clip {
    return paramAction(seconds, {
        param: p,
        schedule(writes, start, end) {
            scheduleTween(writes, start, end, ease, () => (progress) => cloneParamValue(curve(progress)));
        },
    });
}

export function cameraTo(view: View, seconds = 1, ease: Easing = smooth): Clip {
    validateView(view);
    const target: View = [view[0], view[1], view[2], view[3]];
    return cameraAction(seconds, {
        schedule(writes, start, end) {
            scheduleTween(writes, start, end, ease, (from) => (progress) => lerpView(from, target, progress));
        },
    });
}

export function panTo(center: Point, seconds = 1, ease: Easing = smooth): Clip {
    if (!Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
        throw new RangeError("Camera center must be finite");
    }
    const [cx, cy] = center;
    return cameraAction(seconds, {
        schedule(writes, start, end) {
            scheduleTween(writes, start, end, ease, (from) => {
                const target: View = [cx - from[2] / 2, cy - from[3] / 2, from[2], from[3]];
                return (progress) => lerpView(from, target, progress);
            });
        },
    });
}

export function zoomTo(zoom: number, seconds = 1, ease: Easing = smooth): Clip {
    if (!Number.isFinite(zoom) || zoom <= 0) {
        throw new RangeError("Camera zoom must be finite and positive");
    }
    return cameraAction(seconds, {
        schedule(writes, start, end, baseView) {
            const w = baseView[2] / zoom;
            const h = baseView[3] / zoom;
            scheduleTween(writes, start, end, ease, (from) => {
                const cx = from[0] + from[2] / 2;
                const cy = from[1] + from[3] / 2;
                const target: View = [cx - w / 2, cy - h / 2, w, h];
                return (progress) => lerpView(from, target, progress);
            });
        },
    });
}

export function focusOn(center: Point, zoom = 2, seconds = 1, ease: Easing = smooth): Clip {
    if (!Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
        throw new RangeError("Camera focus center must be finite");
    }
    if (!Number.isFinite(zoom) || zoom <= 0) {
        throw new RangeError("Camera zoom must be finite and positive");
    }
    const [cx, cy] = center;
    return cameraAction(seconds, {
        schedule(writes, start, end, baseView) {
            const w = baseView[2] / zoom;
            const h = baseView[3] / zoom;
            const target: View = [cx - w / 2, cy - h / 2, w, h];
            scheduleTween(writes, start, end, ease, (from) => (progress) => lerpView(from, target, progress));
        },
    });
}

export function resetCamera(seconds = 1, ease: Easing = smooth): Clip {
    return cameraAction(seconds, {
        schedule(writes, start, end, baseView) {
            scheduleTween(writes, start, end, ease, (from) => (progress) => lerpView(from, baseView, progress));
        },
    });
}

function compileTrack<T>(writes: Write<T>[], initial: T, label: string): (seconds: number) => T {
    writes.sort((a, b) => a.start - b.start || a.end - b.end);
    let previousEnd = 0;
    for (const write of writes) {
        if (write.start < previousEnd) {
            throw new Error(`Overlapping writes to ${label} on the same object`);
        }
        previousEnd = write.end;
    }

    let previous = initial;
    const segments = writes.map(({ start, end, curve }) => {
        const value = curve(previous);
        previous = value(1);
        return { start, end, value, final: previous };
    });

    return (seconds) => {
        let low = 0;
        let high = segments.length;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if (segments[mid]!.start <= seconds) low = mid + 1;
            else high = mid;
        }
        const segment = segments[low - 1];
        if (!segment) return initial;
        if (seconds >= segment.end) return segment.final;
        return segment.value((seconds - segment.start) / (segment.end - segment.start));
    };
}

interface ObjectWrites {
    object: Mobject;
    firstAppearance: number;
    appearanceOrder: number;
    writes: Writes;
}

function emptyWrites(): Writes {
    return {
        at: [],
        opacity: [],
        draw: [],
        scale: [],
        rotation: [],
        stroke: [],
        fill: [],
        color: [],
        strokeWidth: [],
        fillOpacity: [],
        tint: [],
    };
}

function initialStyle(object: Mobject): StyleProperties {
    const g = object.geometry;
    switch (g.kind) {
        case "path":
        case "curve":
        case "dynamic-path":
            return {
                stroke: g.style.stroke,
                fill: g.style.fill,
                color: undefined,
                strokeWidth: g.style.strokeWidth,
                fillOpacity: g.style.fillOpacity,
                tint: undefined,
            };
        case "text":
        case "equation":
        case "dynamicText":
            return {
                stroke: undefined,
                fill: undefined,
                color: g.style.color,
                strokeWidth: undefined,
                fillOpacity: undefined,
                tint: undefined,
            };
        case "axes":
            return {
                stroke: g.color,
                fill: undefined,
                color: g.color,
                strokeWidth: undefined,
                fillOpacity: undefined,
                tint: undefined,
            };
        case "group":
        case "derived":
            return {
                stroke: undefined,
                fill: undefined,
                color: undefined,
                strokeWidth: undefined,
                fillOpacity: undefined,
                tint: undefined,
            };
    }
}

function slugifyBeat(title: string, index: number): string {
    const slug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    return slug || `beat-${index}`;
}

function isPathLike(object: Mobject): boolean {
    return object.geometry.kind === "path" || object.geometry.kind === "curve" || object.geometry.kind === "dynamic-path";
}

function resolvePathString(object: Mobject, seconds: number): string {
    const g = object.geometry;
    if (g.kind === "path") return g.path;
    if (g.kind === "curve") return sampleCurvePath(g, seconds);
    if (g.kind === "dynamic-path") return g.build(seconds);
    return "";
}

interface PathMorphBinding {
    morphObject: Mobject;
    from: Mobject;
    to: Mobject;
    start: number;
    end: number;
    ease: Easing;
    bind(fromTracks: Tracks, toTracks: Tracks): void;
}

interface FallbackMorphBinding {
    from: Mobject;
    start: number;
    bind(fromAt: Point): void;
}

type DragMatrix2D = readonly [a: number, b: number, c: number, d: number, tx: number, ty: number];
const DRAG_IDENTITY: DragMatrix2D = [1, 0, 0, 1, 0, 0];

function composeDragMatrix(parent: DragMatrix2D, at: Point, rotationDeg: number, scale: number): DragMatrix2D {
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

function applyDragMatrix(m: DragMatrix2D, [x, y]: Point): Point {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function resolveBaseNodeAt(object: Mobject, sampledAt?: Point): Point {
    if (object.dynamicAt) {
        const dyn = object.dynamicAt();
        return sampledAt
            ? [dyn[0] + (sampledAt[0] - object.at[0]), dyn[1] + (sampledAt[1] - object.at[1])]
            : [dyn[0], dyn[1]];
    }
    const src = sampledAt ?? object.at;
    return [src[0], src[1]];
}

export function scene(
    options: { view?: View; background?: string; params?: readonly Param<any>[]; movableAll?: boolean },
    ...clips: Clip[]
): Scene {
    const view: View = options.view
        ? [options.view[0], options.view[1], options.view[2], options.view[3]]
        : [-8, -4.5, 16, 9];
    validateView(view);

    const objectsWithWrites = new Map<Mobject, ObjectWrites>();
    const morphObjects = new Set<Mobject>();
    const paramWrites = new Map<Param<any>, Write<ParamValue>[]>();
    const registeredParams: Param<any>[] = [];
    const paramById = new Map<string, Param<any>>();
    const cameraWrites: Write<View>[] = [];
    const beatsList: Beat[] = [];
    const usedBeatIds = new Set<string>();
    const pathMorphBindings: PathMorphBinding[] = [];
    const fallbackMorphBindings: FallbackMorphBinding[] = [];
    let appearanceOrder = 0;

    function registerParam(p: Param<any>): void {
        const existing = paramById.get(p.id);
        if (existing) {
            if (existing !== p) throw new Error(`Duplicate parameter id "${p.id}"`);
            return;
        }
        paramById.set(p.id, p);
        registeredParams.push(p);
    }

    for (const p of options.params ?? []) registerParam(p);

    function ensureObject(object: Mobject): ObjectWrites {
        let entry = objectsWithWrites.get(object);
        if (!entry) {
            entry = { object, firstAppearance: Infinity, appearanceOrder: Infinity, writes: emptyWrites() };
            objectsWithWrites.set(object, entry);
        }
        return entry;
    }

    function markReveal(entry: ObjectWrites, atTick: number): void {
        if (atTick < entry.firstAppearance) {
            entry.firstAppearance = atTick;
            entry.appearanceOrder = appearanceOrder++;
        }
    }

    function schedule(clip: Clip, start: number): number {
        if (clip.kind === "sequence") {
            return clip.clips.reduce((time, child) => schedule(child, time), start);
        }
        if (clip.kind === "parallel") {
            return clip.clips.reduce((end, child) => Math.max(end, schedule(child, start)), start);
        }
        if (clip.kind === "stagger") {
            return clip.clips.reduce((maxEnd, child, index) => {
                const childStart = start + Math.round(index * clip.lag * ticksPerSecond);
                if (!Number.isSafeInteger(childStart)) throw new RangeError("Scene duration exceeds the supported time range");
                return Math.max(maxEnd, schedule(child, childStart));
            }, start);
        }
        if (clip.kind === "beat") {
            const idx = beatsList.length;
            const baseId = clip.id ?? slugifyBeat(clip.title, idx + 1);
            let id = baseId;
            if (!clip.id) {
                let suffix = 2;
                while (usedBeatIds.has(id)) id = `${baseId}-${suffix++}`;
            }
            usedBeatIds.add(id);
            beatsList.push(undefined as unknown as Beat);
            const end = clip.clips.reduce((time, child) => schedule(child, time), start);
            const entry: Beat =
                clip.caption !== undefined
                    ? { id, title: clip.title, caption: clip.caption, start: start / ticksPerSecond, end: end / ticksPerSecond }
                    : { id, title: clip.title, start: start / ticksPerSecond, end: end / ticksPerSecond };
            beatsList[idx] = Object.freeze(entry);
            return end;
        }
        if (clip.kind === "morph") {
            const end = start + Math.round(clip.duration * ticksPerSecond);
            if (!Number.isSafeInteger(end)) throw new RangeError("Scene duration exceeds the supported time range");
            const { from, to, ease } = clip;
            const fromEntry = ensureObject(from);
            const toEntry = ensureObject(to);

            if (isPathLike(from) && isPathLike(to)) {
                if (end === start) {
                    set(fromEntry.writes.opacity, start, 0);
                    markReveal(toEntry, end);
                    set(toEntry.writes.opacity, end, 1);
                    set(toEntry.writes.draw, end, 1);
                    return end;
                }

                set(fromEntry.writes.opacity, start, 0);
                markReveal(toEntry, end);
                set(toEntry.writes.opacity, end, 1);
                set(toEntry.writes.draw, end, 1);

                let aligned: { readonly from: readonly Subpath[]; readonly to: readonly Subpath[] } | undefined;
                let boundFromStyle = initialStyle(from);
                let boundToStyle = initialStyle(to);
                const fromDash =
                    from.geometry.kind === "path" || from.geometry.kind === "curve" || from.geometry.kind === "dynamic-path"
                        ? from.geometry.style.dash
                        : undefined;
                const toDash =
                    to.geometry.kind === "path" || to.geometry.kind === "curve" || to.geometry.kind === "dynamic-path"
                        ? to.geometry.style.dash
                        : undefined;

                const morphObject: Mobject = {
                    at: [0, 0],
                    geometry: {
                        kind: "derived",
                        equations: [],
                        compute(seconds: number): Mobject {
                            const rawP = Math.max(0, Math.min(1, (seconds * ticksPerSecond - start) / (end - start)));
                            const p = ease(rawP);
                            if (!aligned) {
                                aligned = alignSubpaths(
                                    resolvePathString(from, start / ticksPerSecond),
                                    resolvePathString(to, end / ticksPerSecond),
                                    128,
                                );
                            }
                            const interpolated = subpathsToSvgPath(interpolateSubpaths(aligned.from, aligned.to, p));
                            const stroke = lerpColor(boundFromStyle.stroke ?? "none", boundToStyle.stroke ?? "none", p);
                            const fill = lerpColor(boundFromStyle.fill ?? "none", boundToStyle.fill ?? "none", p);
                            const strokeWidth = Math.max(
                                0,
                                lerp(boundFromStyle.strokeWidth ?? 0.045, boundToStyle.strokeWidth ?? 0.045, p),
                            );
                            const fillOpacity = Math.max(
                                0,
                                Math.min(1, lerp(boundFromStyle.fillOpacity ?? 1, boundToStyle.fillOpacity ?? 1, p)),
                            );
                            const dash = p < 0.5 ? fromDash : toDash;
                            return {
                                at: [0, 0],
                                geometry: {
                                    kind: "path",
                                    path: interpolated,
                                    style: dash
                                        ? { stroke, fill, strokeWidth, fillOpacity, dash: [...dash] }
                                        : { stroke, fill, strokeWidth, fillOpacity },
                                },
                            };
                        },
                    },
                };

                const morphEntry = ensureObject(morphObject);
                morphObjects.add(morphObject);
                markReveal(morphEntry, start);
                set(morphEntry.writes.opacity, start, 1);
                set(morphEntry.writes.draw, start, 1);
                set(morphEntry.writes.opacity, end, 0);

                pathMorphBindings.push({
                    morphObject,
                    from,
                    to,
                    start,
                    end,
                    ease,
                    bind(fromTracks, toTracks) {
                        const fromInit = initialStyle(from);
                        const toInit = initialStyle(to);
                        boundFromStyle = {
                            stroke: fromTracks.stroke?.(start) ?? fromInit.stroke,
                            fill: fromTracks.fill?.(start) ?? fromInit.fill,
                            color: fromTracks.color?.(start) ?? fromInit.color,
                            strokeWidth: fromTracks.strokeWidth?.(start) ?? fromInit.strokeWidth,
                            fillOpacity: fromTracks.fillOpacity?.(start) ?? fromInit.fillOpacity,
                            tint: fromTracks.tint?.(start),
                        };
                        boundToStyle = {
                            stroke: toTracks.stroke?.(end) ?? toInit.stroke,
                            fill: toTracks.fill?.(end) ?? toInit.fill,
                            color: toTracks.color?.(end) ?? toInit.color,
                            strokeWidth: toTracks.strokeWidth?.(end) ?? toInit.strokeWidth,
                            fillOpacity: toTracks.fillOpacity?.(end) ?? toInit.fillOpacity,
                            tint: toTracks.tint?.(end),
                        };
                    },
                });
                return end;
            }

            // Non-path fallback: synchronized glide + scale + crossfade.
            markReveal(toEntry, start);
            set(toEntry.writes.draw, start, 1);
            scheduleTween(fromEntry.writes.opacity, start, end, ease, (op) => (p) => lerp(op, 0, p));
            scheduleTween(toEntry.writes.opacity, start, end, ease, (op) => (p) => lerp(op, 1, p));
            scheduleTween(fromEntry.writes.at, start, end, ease, ([fx, fy]) => (p): Point => [
                lerp(fx, to.at[0], p),
                lerp(fy, to.at[1], p),
            ]);
            scheduleTween(fromEntry.writes.scale, start, end, ease, (sc) => (p) => lerp(sc, sc * 0.9, p));

            let startFromAt: Point = from.at;
            fallbackMorphBindings.push({
                from,
                start,
                bind(resolvedFromAt) {
                    startFromAt = resolvedFromAt;
                },
            });
            scheduleTween(toEntry.writes.at, start, end, ease, ([tx, ty]) => (p): Point => [
                lerp(startFromAt[0], tx, p),
                lerp(startFromAt[1], ty, p),
            ]);
            scheduleTween(toEntry.writes.scale, start, end, ease, (sc) => (p) => lerp(sc * 0.9, sc, p));
            return end;
        }

        const end = start + Math.round(clip.duration * ticksPerSecond);
        if (!Number.isSafeInteger(end)) throw new RangeError("Scene duration exceeds the supported time range");
        for (const effect of clip.effects) {
            const entry = ensureObject(effect.object);
            if (effect.reveals) markReveal(entry, start);
            effect.schedule(entry.writes, start, end);
        }
        for (const paramEffect of clip.paramEffects ?? []) {
            registerParam(paramEffect.param);
            let writes = paramWrites.get(paramEffect.param);
            if (!writes) {
                writes = [];
                paramWrites.set(paramEffect.param, writes);
            }
            paramEffect.schedule(writes, start, end);
        }
        for (const cameraEffect of clip.cameraEffects ?? []) {
            cameraEffect.schedule(cameraWrites, start, end, view);
        }
        return end;
    }

    const durationTicks = clips.reduce((time, clip) => schedule(clip, time), 0);
    const entries = [...objectsWithWrites.values()].sort(
        (a, b) => a.firstAppearance - b.firstAppearance || a.appearanceOrder - b.appearanceOrder,
    );

    const children = new Set<Mobject>();
    const dragHandles = new Map<string, DragHandle>();
    const dragObjects = new Map<string, Mobject>();
    function collectChildren(object: Mobject): void {
        if (object.drag) {
            dragHandles.set(object.drag.id, object.drag);
            dragObjects.set(object.drag.id, object);
        }
        if (object.geometry.kind !== "group") return;
        for (const child of object.geometry.children) {
            if (children.has(child)) continue;
            children.add(child);
            collectChildren(child);
        }
    }
    for (const { object } of entries) collectChildren(object);

    const objects = entries.map(({ object }) => object).filter((object) => !children.has(object));
    const compiled = new Map<Mobject, Tracks>();
    for (const { object, writes } of entries) {
        const visible = children.has(object) ? 1 : 0;
        const baseStyle = initialStyle(object);
        const tracks: Tracks = {
            at: compileTrack(writes.at, object.at, "at"),
            opacity: compileTrack(writes.opacity, visible, "opacity"),
            draw: compileTrack(writes.draw, visible, "draw"),
            scale: compileTrack(writes.scale, 1, "transform-scale"),
            rotation: compileTrack(writes.rotation, 0, "rotation"),
        };
        if (writes.stroke.length > 0) tracks.stroke = compileTrack(writes.stroke, baseStyle.stroke, "stroke");
        if (writes.fill.length > 0) tracks.fill = compileTrack(writes.fill, baseStyle.fill, "fill");
        if (writes.color.length > 0) tracks.color = compileTrack(writes.color, baseStyle.color, "color");
        if (writes.strokeWidth.length > 0) {
            tracks.strokeWidth = compileTrack(writes.strokeWidth, baseStyle.strokeWidth, "strokeWidth");
        }
        if (writes.fillOpacity.length > 0) {
            tracks.fillOpacity = compileTrack(writes.fillOpacity, baseStyle.fillOpacity, "fillOpacity");
        }
        if (writes.tint.length > 0) tracks.tint = compileTrack(writes.tint, baseStyle.tint, "tint");
        compiled.set(object, tracks);
    }

    if (options.movableAll) {
        let autoIndex = 1;
        for (let i = 0; i < objects.length; i++) {
            const obj = objects[i]!;
            if (obj.drag || morphObjects.has(obj)) continue;
            while (dragHandles.has(`move_${autoIndex}`)) autoIndex++;
            const id = `move_${autoIndex++}`;
            const drag = makeFreeMoveDrag(id);
            const wrapped: Mobject = { ...obj, drag };
            const tracks = compiled.get(obj);
            if (tracks) compiled.set(wrapped, tracks);
            dragHandles.set(id, drag);
            dragObjects.set(id, wrapped);
            objects[i] = wrapped;
        }
    }

    for (const binding of fallbackMorphBindings) {
        const fromTracks = compiled.get(binding.from);
        if (fromTracks) binding.bind(fromTracks.at(binding.start));
    }

    for (const binding of pathMorphBindings) {
        const fromTracks = compiled.get(binding.from)!;
        const toTracks = compiled.get(binding.to)!;
        const morphTracks = compiled.get(binding.morphObject)!;
        const fromAt = fromTracks.at(binding.start);
        const toAt = toTracks.at(binding.end);
        const fromScale = fromTracks.scale(binding.start);
        const toScale = toTracks.scale(binding.end);
        const fromRot = fromTracks.rotation(binding.start);
        const toRot = toTracks.rotation(binding.end);
        const span = binding.end - binding.start;
        const progressAt = (ticks: number) => binding.ease(Math.max(0, Math.min(1, (ticks - binding.start) / span)));
        morphTracks.at = (ticks): Point => {
            const p = progressAt(ticks);
            return [lerp(fromAt[0], toAt[0], p), lerp(fromAt[1], toAt[1], p)];
        };
        morphTracks.scale = (ticks) => lerp(fromScale, toScale, progressAt(ticks));
        morphTracks.rotation = (ticks) => lerp(fromRot, toRot, progressAt(ticks));
        binding.bind(fromTracks, toTracks);
    }

    const cameraTrack = compileTrack(cameraWrites, view, "scene-camera");
    const compiledParams = new Map<string, (ticks: number) => ParamValue>();
    for (const p of registeredParams) {
        const writes = paramWrites.get(p);
        if (writes && writes.length > 0) {
            compiledParams.set(p.id, compileTrack(writes, p.initial, `param "${p.id}"`));
        }
    }

    const frozenBeats = Object.freeze(beatsList);
    const frozenParams = Object.freeze(registeredParams.map((p) => paramDescriptor(p)));

    function clampTicks(seconds: number): number {
        if (!Number.isFinite(seconds)) throw new RangeError("Sample time must be finite");
        return Math.max(0, Math.min(durationTicks, Math.round(seconds * ticksPerSecond)));
    }

    function evaluateScheduledParams(ticks: number): Record<string, ParamValue> {
        const values: Record<string, ParamValue> = {};
        for (const p of registeredParams) {
            const track = compiledParams.get(p.id);
            values[p.id] = cloneParamValue(track ? track(ticks) : p.initial);
        }
        return values;
    }

    function sampleStyle(tracks: Tracks | undefined, time: number): StyleOverride | undefined {
        if (!tracks) return undefined;
        if (
            !tracks.stroke &&
            !tracks.fill &&
            !tracks.color &&
            !tracks.strokeWidth &&
            !tracks.fillOpacity &&
            !tracks.tint
        ) {
            return undefined;
        }
        const stroke = tracks.stroke?.(time);
        const fill = tracks.fill?.(time);
        const color = tracks.color?.(time);
        const strokeWidth = tracks.strokeWidth?.(time);
        const fillOpacity = tracks.fillOpacity?.(time);
        const tint = tracks.tint?.(time);
        if (
            stroke === undefined &&
            fill === undefined &&
            color === undefined &&
            strokeWidth === undefined &&
            fillOpacity === undefined &&
            tint === undefined
        ) {
            return undefined;
        }
        return {
            ...(stroke !== undefined ? { stroke } : {}),
            ...(fill !== undefined ? { fill } : {}),
            ...(color !== undefined ? { color } : {}),
            ...(strokeWidth !== undefined ? { strokeWidth } : {}),
            ...(fillOpacity !== undefined ? { fillOpacity } : {}),
            ...(tint !== undefined ? { tint: { color: tint.color, amount: tint.amount } } : {}),
        };
    }

    function sampleObjects(list: readonly Mobject[], time: number): SampledObject[] {
        const sampled: SampledObject[] = [];
        for (const object of list) {
            const tracks = compiled.get(object);
            const opacity = tracks?.opacity(time) ?? 1;
            if (opacity <= 0) continue;
            const style = sampleStyle(tracks, time);
            sampled.push({
                object,
                at: tracks?.at(time) ?? object.at,
                opacity,
                draw: tracks?.draw(time) ?? 1,
                scale: tracks?.scale(time) ?? 1,
                rotation: tracks?.rotation(time) ?? 0,
                ...(style ? { style } : {}),
                children: object.geometry.kind === "group" ? sampleObjects(object.geometry.children, time) : undefined,
            });
        }
        return sampled;
    }

    interface ResolvedDragTarget {
        readonly handle: DragHandle;
        readonly object: Mobject;
        readonly baseMatrix: DragMatrix2D;
        readonly parentMatrix: DragMatrix2D;
    }

    function searchDerivedHandle(
        list: readonly Mobject[],
        handleId: string,
        timeSeconds: number,
        parentMatrix: DragMatrix2D,
        overrides?: ParamOverrides,
    ): ResolvedDragTarget | undefined {
        for (const obj of list) {
            const baseAt = resolveBaseNodeAt(obj);
            const baseMatrix = composeDragMatrix(parentMatrix, baseAt, 0, 1);
            if (obj.drag?.id === handleId) {
                return { handle: obj.drag, object: obj, baseMatrix, parentMatrix };
            }
            const move = getMoveOffset(obj.drag, overrides);
            const movedAt: Point = move ? [baseAt[0] + move[0], baseAt[1] + move[1]] : baseAt;
            const nextParent = composeDragMatrix(parentMatrix, movedAt, 0, 1);
            if (obj.geometry.kind === "group") {
                const found = searchDerivedHandle(obj.geometry.children, handleId, timeSeconds, nextParent, overrides);
                if (found) return found;
            } else if (obj.geometry.kind === "derived") {
                const inner = obj.geometry.compute(timeSeconds);
                const found = searchDerivedHandle([inner], handleId, timeSeconds, nextParent, overrides);
                if (found) return found;
            }
        }
        return undefined;
    }

    function findDragTarget(
        handleId: string,
        ticks: number,
        timeSeconds: number,
        values: Record<string, ParamValue>,
        overrides?: ParamOverrides,
    ): ResolvedDragTarget | undefined {
        const visibleTarget = withSampleContext(
            { time: timeSeconds, values, overrides, valuesAt: (t) => evaluateScheduledParams(clampTicks(t)) },
            () => {
                const visible = sampleObjects(objects, ticks);
                const check = (
                    nodes: readonly SampledObject[],
                    parentMatrix: DragMatrix2D,
                ): ResolvedDragTarget | undefined => {
                    for (const node of nodes) {
                        if (node.opacity <= 0 || node.draw <= 0 || node.scale === 0) continue;
                        const baseAt = resolveBaseNodeAt(node.object, node.at);
                        const baseMatrix = composeDragMatrix(parentMatrix, baseAt, node.rotation, node.scale);
                        if (node.object.drag?.id === handleId) {
                            return { handle: node.object.drag, object: node.object, baseMatrix, parentMatrix };
                        }
                        const move = getMoveOffset(node.object.drag, overrides);
                        const movedAt: Point = move ? [baseAt[0] + move[0], baseAt[1] + move[1]] : baseAt;
                        const nextParent = composeDragMatrix(parentMatrix, movedAt, node.rotation, node.scale);
                        if (node.object.geometry.kind === "derived") {
                            const found = searchDerivedHandle(
                                [node.object.geometry.compute(timeSeconds)],
                                handleId,
                                timeSeconds,
                                nextParent,
                                overrides,
                            );
                            if (found) return found;
                        }
                        if (node.children) {
                            const found = check(node.children, nextParent);
                            if (found) return found;
                        }
                    }
                    return undefined;
                };
                return check(visible, DRAG_IDENTITY);
            },
        );
        if (visibleTarget) return visibleTarget;
        const direct = dragHandles.get(handleId);
        const directObj = dragObjects.get(handleId);
        if (direct && directObj) {
            const baseAt = withSampleContext(
                { time: timeSeconds, values, overrides, valuesAt: (t) => evaluateScheduledParams(clampTicks(t)) },
                () => resolveBaseNodeAt(directObj, compiled.get(directObj)?.at(ticks)),
            );
            return {
                handle: direct,
                object: directObj,
                baseMatrix: composeDragMatrix(DRAG_IDENTITY, baseAt, 0, 1),
                parentMatrix: DRAG_IDENTITY,
            };
        }
        return undefined;
    }

    return {
        view,
        background: options.background ?? "#11151e",
        duration: durationTicks / ticksPerSecond,
        objects,
        beats: frozenBeats,
        params: frozenParams,
        hasHandles: dragHandles.size > 0,
        viewAt(seconds) {
            const time = clampTicks(seconds);
            const v = cameraTrack(time);
            return [v[0], v[1], v[2], v[3]] as const;
        },
        paramValuesAt(seconds, overrides) {
            const time = clampTicks(seconds);
            const values = evaluateScheduledParams(time);
            if (overrides) {
                for (const [key, val] of Object.entries(overrides)) {
                    values[key] = cloneParamValue(val);
                }
            }
            return values;
        },
        sample(seconds, overrides) {
            const time = clampTicks(seconds);
            const values = evaluateScheduledParams(time);
            return withSampleContext({ time: time / ticksPerSecond, values, overrides }, () => sampleObjects(objects, time));
        },
        drag(handleId, scenePoint, seconds, overrides) {
            const ticks = clampTicks(seconds);
            const timeSeconds = ticks / ticksPerSecond;
            const values = evaluateScheduledParams(ticks);
            const next: Record<string, ParamValue> = {};
            if (overrides) {
                for (const [k, v] of Object.entries(overrides)) {
                    next[k] = cloneParamValue(v);
                }
            }
            const target = findDragTarget(handleId, ticks, timeSeconds, values, next);
            if (!target) {
                throw new Error(`Unknown drag handle "${handleId}"`);
            }
            const { handle, object, baseMatrix, parentMatrix } = target;
            return withSampleContext(
                { time: timeSeconds, values, overrides: next, valuesAt: (t) => evaluateScheduledParams(clampTicks(t)) },
                () => {
                    if (handle.moveKey) {
                        let objOwnAt: Point = object.at;
                        if (object.dynamicAt) {
                            try {
                                objOwnAt = object.dynamicAt();
                            } catch {
                                // Fall back to static at
                            }
                        }
                        const b = bounds(object);
                        const localCenter: Point = [b.center[0] - objOwnAt[0], b.center[1] - objOwnAt[1]];
                        const baseWorldCenter = applyDragMatrix(baseMatrix, localCenter);
                        const worldDx = scenePoint[0] - baseWorldCenter[0];
                        const worldDy = scenePoint[1] - baseWorldCenter[1];
                        const [a, bM, c, d] = parentMatrix;
                        const det = a * d - bM * c;
                        const localDelta: Point =
                            Math.abs(det) > 1e-12
                                ? [(d * worldDx - c * worldDy) / det, (-bM * worldDx + a * worldDy) / det]
                                : [worldDx, worldDy];
                        next[handle.moveKey] = localDelta;
                        return next;
                    }
                    const helpers = {
                        set<T extends ParamValue>(p: Param<T>, value: T) {
                            next[p.id] = cloneParamValue(value);
                        },
                        get<T extends ParamValue>(p: Param<T>): T {
                            if (Object.hasOwn(next, p.id)) return cloneParamValue(next[p.id] as T);
                            if (Object.hasOwn(values, p.id)) return cloneParamValue(values[p.id] as T);
                            return cloneParamValue(p.initial);
                        },
                    };
                    const returned = handle.onDrag([scenePoint[0], scenePoint[1]], helpers);
                    if (returned && typeof returned === "object") {
                        for (const [k, v] of Object.entries(returned)) {
                            next[k] = cloneParamValue(v);
                        }
                    }
                    return next;
                },
            );
        },
    };
}
