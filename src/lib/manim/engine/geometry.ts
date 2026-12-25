import type { Mobject, Point } from "./scene";

type Range = readonly [min: number, max: number];
export type PathOptions = {
    at?: Point;
    stroke?: string;
    strokeWidth?: number;
    fill?: string;
    dash?: readonly number[];
    fillOpacity?: number;
};
export type PathStyle = {
    stroke: string;
    strokeWidth: number;
    fill: string;
    dash?: readonly number[];
    fillOpacity: number;
};
export type LabelOptions = { at?: Point; color?: string; size?: number; align?: "start" | "middle" | "end" };
export type LabelStyle = Required<Omit<LabelOptions, "at">>;
type Curve = (parameter: number, seconds: number) => Point;

export type Geometry =
    | { kind: "path"; path: string; style: PathStyle }
    | { kind: "curve"; point: Curve; domain: Range; samples: number; breaks: readonly number[]; style: PathStyle; clip?: Point }
    | {
          kind: "axes";
          x: Range;
          y: Range;
          width: number;
          height: number;
          xStep: number;
          yStep: number;
          grid: boolean;
          labels: boolean;
          color: string;
      }
    | { kind: "text" | "equation"; value: string; style: LabelStyle }
    | { kind: "dynamicText"; compute: (seconds: number) => string; style: LabelStyle }
    | { kind: "derived"; compute: (seconds: number) => Mobject; equations: readonly string[] }
    | { kind: "group"; children: readonly Mobject[] };

export type Axes = Mobject & {
    readonly geometry: Extract<Geometry, { kind: "axes" }>;
    point(x: number, y: number): Point;
};

const ink = "#e9eef8";
const origin: Point = [0, 0];

export function formatCoord(value: number): string {
    return String(Number(value.toFixed(6)));
}

export function sampleCurvePath(geometry: Extract<Geometry, { kind: "curve" }>, seconds: number): string {
    const [min, max] = geometry.domain;
    let d = "";
    let drawing = false;
    let nextBreak = 0;
    for (let i = 0; i <= geometry.samples; i++) {
        const parameter = i === geometry.samples ? max : min + ((max - min) * i) / geometry.samples;
        while (nextBreak < geometry.breaks.length && parameter >= geometry.breaks[nextBreak]!) {
            drawing = false;
            nextBreak++;
        }
        const point = geometry.point(parameter, seconds);
        if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
            drawing = false;
            continue;
        }
        d += `${drawing ? "L" : "M"}${formatCoord(point[0])} ${formatCoord(point[1])}`;
        drawing = true;
    }
    return d;
}

function pathStyle({ stroke = ink, strokeWidth = 0.045, fill = "none", dash, fillOpacity = 1 }: PathOptions): PathStyle {
    if (!Number.isFinite(strokeWidth) || strokeWidth < 0) throw new Error("Stroke width must be nonnegative.");
    if (!Number.isFinite(fillOpacity) || fillOpacity < 0 || fillOpacity > 1) {
        throw new Error("Fill opacity must be finite and between 0 and 1.");
    }
    let copiedDash: readonly number[] | undefined;
    if (dash !== undefined) {
        if (!Array.isArray(dash) || dash.some((value) => !Number.isFinite(value) || value < 0)) {
            throw new Error("Dash pattern values must be finite and nonnegative.");
        }
        if (dash.length > 0) copiedDash = [...dash];
    }
    return copiedDash !== undefined
        ? { stroke, strokeWidth, fill, dash: copiedDash, fillOpacity }
        : { stroke, strokeWidth, fill, fillOpacity };
}

export function svgPath(d: string, options: PathOptions = {}): Mobject {
    return { at: options.at ?? origin, geometry: { kind: "path", path: d, style: pathStyle(options) } };
}

function positive(value: number, name: string): number {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive.`);
    return value;
}

function interval([min, max]: Range, name: string): Range {
    if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(max - min) || min >= max) {
        throw new Error(`${name} must be an increasing finite interval.`);
    }
    return [min, max];
}

export function circle(radius: number, options: PathOptions = {}): Mobject {
    positive(radius, "Radius");
    return svgPath(
        `M ${-radius} 0 A ${radius} ${radius} 0 1 1 ${radius} 0 A ${radius} ${radius} 0 1 1 ${-radius} 0 Z`,
        options,
    );
}

export function dot(at: Point, options: { radius?: number; color?: string } = {}): Mobject {
    return circle(options.radius ?? 0.09, { at, fill: options.color ?? ink, stroke: "none" });
}

export function rectangle(width: number, height: number, options: PathOptions = {}): Mobject {
    positive(width, "Width");
    positive(height, "Height");
    return svgPath(`M ${-width / 2} ${-height / 2} h ${width} v ${height} h ${-width} Z`, options);
}

export function polyline(points: readonly Point[], options: PathOptions & { closed?: boolean } = {}): Mobject {
    if (points.length < 2 || points.some((point) => point.some((coordinate) => !Number.isFinite(coordinate)))) {
        throw new Error("A polyline needs at least two finite points.");
    }
    return svgPath(`M ${points.map(([x, y]) => `${x} ${y}`).join(" L ")}${options.closed ? " Z" : ""}`, options);
}

export function line(from: Point, to: Point, options: PathOptions = {}): Mobject {
    return polyline([from, to], options);
}

export function arrow(from: Point, to: Point, options: PathOptions & { tip?: number } = {}): Mobject {
    const [x, y] = to;
    const dx = x - from[0];
    const dy = y - from[1];
    const length = positive(Math.hypot(dx, dy), "Arrow length");
    const tip = Math.min(positive(options.tip ?? 0.25, "Arrow tip"), length / 2);
    const ux = dx / length;
    const uy = dy / length;
    const backX = x - ux * tip;
    const backY = y - uy * tip;
    return svgPath(
        `M ${from[0]} ${from[1]} L ${x} ${y} M ${backX - (uy * tip) / 2} ${backY + (ux * tip) / 2} L ${x} ${y} L ${backX + (uy * tip) / 2} ${backY - (ux * tip) / 2}`,
        options,
    );
}

function labelStyle(options: LabelOptions): LabelStyle {
    const { color = ink, size = 0.45, align = "middle" } = options;
    positive(size, "Label size");
    return { color, size, align };
}

function label(kind: "text" | "equation", value: string, options: LabelOptions): Mobject {
    return { at: options.at ?? origin, geometry: { kind, value, style: labelStyle(options) } };
}

export function text(value: string, options: LabelOptions = {}): Mobject {
    return label("text", value, options);
}

export function equation(latex: string, options: LabelOptions = {}): Mobject {
    return label("equation", latex, options);
}

export function dynamicText(compute: (seconds: number) => string, options: LabelOptions = {}): Mobject {
    return { at: options.at ?? origin, geometry: { kind: "dynamicText", compute, style: labelStyle(options) } };
}

function collectEquations(items: readonly (string | Mobject)[] = []): readonly string[] {
    const equations: string[] = [];
    const visit = (item: Mobject) => {
        if (item.geometry.kind === "equation") equations.push(item.geometry.value);
        else if (item.geometry.kind === "group") item.geometry.children.forEach(visit);
        else if (item.geometry.kind === "derived") equations.push(...item.geometry.equations);
    };
    for (const item of items) {
        if (typeof item === "string") equations.push(item);
        else visit(item);
    }
    return equations;
}

export function derived(
    compute: (seconds: number) => Mobject,
    options: { at?: Point; equations?: readonly (string | Mobject)[] } = {},
): Mobject {
    return {
        at: options.at ?? origin,
        geometry: {
            kind: "derived",
            compute,
            equations: collectEquations(options.equations),
        },
    };
}

export function group(children: readonly Mobject[], at: Point = origin): Mobject {
    return { at, geometry: { kind: "group", children: [...children] } };
}

export function axes(
    options: {
        at?: Point;
        x?: Range;
        y?: Range;
        width?: number;
        height?: number;
        xStep?: number;
        yStep?: number;
        grid?: boolean;
        labels?: boolean;
        color?: string;
    } = {},
): Axes {
    const {
        at = origin,
        width = 9,
        height = 5,
        xStep = 1,
        yStep = 1,
        grid = true,
        labels = true,
        color = "#8290a8",
    } = options;
    const x = interval(options.x ?? [-4, 4], "Horizontal range");
    const y = interval(options.y ?? [-2, 2], "Vertical range");
    positive(width, "Axes width");
    positive(height, "Axes height");
    positive(xStep, "Horizontal tick step");
    positive(yStep, "Vertical tick step");
    if ((x[1] - x[0]) / xStep > 200 || (y[1] - y[0]) / yStep > 200) {
        throw new Error("Axes support at most 201 ticks per dimension. Increase the tick step.");
    }
    const geometry = { kind: "axes", x, y, width, height, xStep, yStep, grid, labels, color } as const;
    return {
        at,
        geometry,
        point(xValue, yValue) {
            const [localX, localY] = axesPoint(geometry, xValue, yValue);
            return [at[0] + localX, at[1] + localY];
        },
    };
}

export function axesPoint({ x, y, width, height }: Axes["geometry"], xValue: number, yValue: number): Point {
    return [((xValue - x[0]) / (x[1] - x[0]) - 0.5) * width, ((yValue - y[0]) / (y[1] - y[0]) - 0.5) * height];
}

type CurveOptions = PathOptions & { domain?: Range; samples?: number; breaks?: readonly number[] };

function curve(point: Curve, options: CurveOptions, fallback: Range, clip?: Point): Mobject {
    const { at = origin, samples = 240, breaks = [] } = options;
    const domain = interval(options.domain ?? fallback, "Curve domain");
    if (!Number.isInteger(samples) || samples < 2 || samples > 10_000) {
        throw new Error("Curve samples must be an integer between 2 and 10,000.");
    }
    if (breaks.some((value) => !Number.isFinite(value))) throw new Error("Curve breaks must be finite.");
    return {
        at,
        geometry: {
            kind: "curve",
            point,
            domain,
            samples,
            clip,
            style: pathStyle(options),
            breaks: [...new Set(breaks)].filter((value) => value > domain[0] && value < domain[1]).sort((a, b) => a - b),
        },
    };
}

export function parametric(point: Curve, options: CurveOptions = {}): Mobject {
    return curve(point, options, [0, 1]);
}

export function plot(plane: Axes, fn: (x: number, seconds: number) => number, options: CurveOptions = {}): Mobject {
    const { width, height, x } = plane.geometry;
    return curve(
        (parameter, seconds) => axesPoint(plane.geometry, parameter, fn(parameter, seconds)),
        { ...options, at: options.at ?? plane.at },
        x,
        [width, height],
    );
}
