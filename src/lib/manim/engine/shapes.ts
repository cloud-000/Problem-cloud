import type { Resources } from "./drawing";
import {
    axesPoint,
    circle,
    derived,
    equation,
    formatCoord,
    group,
    line,
    polyline,
    rectangle,
    text,
    type Axes,
    type PathOptions,
    type PathStyle,
} from "./geometry";
import { bounds, shift, type BBox } from "./layout";
import { draw, fadeOut, hold, sequence, type Clip, type Mobject, type Point } from "./scene";

const INK = "#e9eef8";
const ORIGIN: Point = [0, 0];

export type Brace = Mobject & {
    readonly tip: Point;
    readonly normal: Point;
};

export type NumberLine = Mobject & {
    point(value: number): Point;
};

function positive(value: number, name: string): number {
    if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be positive`);
    return value;
}

function buildPathStyle({ stroke = INK, strokeWidth = 0.045, fill = "none", dash, fillOpacity = 1 }: PathOptions): PathStyle {
    if (!Number.isFinite(strokeWidth) || strokeWidth < 0) throw new RangeError("Invalid strokeWidth");
    if (!Number.isFinite(fillOpacity) || fillOpacity < 0 || fillOpacity > 1) throw new RangeError("Invalid fillOpacity");
    const style: PathStyle = { stroke, strokeWidth, fill, fillOpacity };
    if (dash && dash.length > 0) {
        if (dash.some((v) => !Number.isFinite(v) || v < 0)) throw new RangeError("Invalid dash");
        style.dash = [...dash];
    }
    return style;
}

function makePath(d: string, options: PathOptions = {}): Mobject {
    return {
        at: options.at ?? ORIGIN,
        geometry: { kind: "path", path: d, style: buildPathStyle(options) },
    };
}

function unitSeg(from: Point, to: Point): [dx: number, dy: number, len: number, ux: number, uy: number] {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const len = positive(Math.hypot(dx, dy), "Length");
    return [dx, dy, len, dx / len, dy / len];
}

function pt(x: number, y: number): string {
    return `${formatCoord(x)} ${formatCoord(y)}`;
}

export function roundedRect(width: number, height: number, options: PathOptions & { radius?: number } = {}): Mobject {
    positive(width, "Width");
    positive(height, "Height");
    const rawR = options.radius ?? 0.18;
    if (!Number.isFinite(rawR) || rawR < 0) throw new RangeError("Invalid radius");
    const r = Math.min(rawR, Math.min(width, height) / 2);
    if (r <= 1e-9) return rectangle(width, height, options);
    const hw = width / 2,
        hh = height / 2,
        rs = formatCoord(r);
    const a = `A ${rs} ${rs} 0 0 1`;
    return makePath(
        `M ${pt(-hw + r, -hh)} L ${pt(hw - r, -hh)} ${a} ${pt(hw, -hh + r)} ` +
            `L ${pt(hw, hh - r)} ${a} ${pt(hw - r, hh)} ` +
            `L ${pt(-hw + r, hh)} ${a} ${pt(-hw, hh - r)} ` +
            `L ${pt(-hw, -hh + r)} ${a} ${pt(-hw + r, -hh)} Z`,
        options,
    );
}

export function card(
    content: Mobject | readonly Mobject[],
    options: PathOptions & { padding?: number | Point; radius?: number; at?: Point; resources?: Resources } = {},
): Mobject {
    const items = Array.isArray(content) ? content : [content];
    const inner = items.length === 1 ? items[0]! : group(items);
    const b = bounds(inner, options.resources);
    const [padX, padY]: Point =
        options.padding === undefined
            ? [0.38, 0.28]
            : typeof options.padding === "number"
              ? [options.padding, options.padding]
              : options.padding;

    const width = Math.max(0.2, b.width + 2 * padX);
    const height = Math.max(0.2, b.height + 2 * padY);
    const bg = roundedRect(width, height, {
        radius: options.radius ?? 0.18,
        fill: options.fill ?? "#182234",
        fillOpacity: options.fillOpacity ?? 0.92,
        stroke: options.stroke ?? "#3b4f70",
        strokeWidth: options.strokeWidth ?? 0.035,
        dash: options.dash,
    });
    const centered = shift(inner, [-b.center[0], -b.center[1]]);
    return group([bg, centered], options.at ?? b.center);
}

export function brace(
    from: Point,
    to: Point,
    options: PathOptions & { depth?: number; direction?: 1 | -1 } = {},
): Brace {
    const [, , length, ux, uy] = unitSeg(from, to);
    const dir = options.direction ?? 1;
    const nx = -uy * dir || 0,
        ny = ux * dir || 0;
    const depth = positive(options.depth ?? Math.min(0.32, length * 0.22), "Depth");
    const half = length / 2,
        midW = depth * 0.5,
        r = Math.min(midW, length * 0.14);
    const map = (s: number, w: number): Point => [from[0] + ux * s + nx * w, from[1] + uy * s + ny * w];
    const mp = (s: number, w: number) => {
        const [x, y] = map(s, w);
        return pt(x, y);
    };
    const d =
        `M ${mp(0, 0)} C ${mp(0, midW)} ${mp(r * 0.5, midW)} ${mp(r, midW)} ` +
        `L ${mp(half - r, midW)} C ${mp(half - r * 0.4, midW)} ${mp(half, midW)} ${mp(half, depth)} ` +
        `C ${mp(half, midW)} ${mp(half + r * 0.4, midW)} ${mp(half + r, midW)} ` +
        `L ${mp(length - r, midW)} C ${mp(length - r * 0.5, midW)} ${mp(length, midW)} ${mp(length, 0)}`;
    const base = makePath(d, options);
    const lt = map(half, depth);
    return { ...base, tip: [base.at[0] + lt[0], base.at[1] + lt[1]], normal: [nx, ny] };
}

function chevronPath(tipPoint: Point, ux: number, uy: number, tip: number): string {
    const bx = tipPoint[0] - ux * tip,
        by = tipPoint[1] - uy * tip;
    const wx = (-uy * tip) / 2,
        wy = (ux * tip) / 2;
    return `M ${pt(bx + wx, by + wy)} L ${pt(tipPoint[0], tipPoint[1])} L ${pt(bx - wx, by - wy)}`;
}

export function curvedArrow(
    from: Point,
    to: Point,
    options: PathOptions & { angle?: number; tip?: number } = {},
): Mobject {
    const [, , length, ux0, uy0] = unitSeg(from, to);
    const tip = Math.min(positive(options.tip ?? 0.25, "Tip"), length / 2);
    const offset = (length / 2) * Math.tan(Math.max(-1.35, Math.min(1.35, options.angle ?? 0.45)));
    const cx = (from[0] + to[0]) / 2 - uy0 * offset;
    const cy = (from[1] + to[1]) / 2 + ux0 * offset;
    const tx = to[0] - cx,
        ty = to[1] - cy;
    const tLen = Math.hypot(tx, ty) || 1;
    return makePath(
        `M ${pt(from[0], from[1])} Q ${pt(cx, cy)} ${pt(to[0], to[1])} ${chevronPath(to, tx / tLen, ty / tLen, tip)}`,
        options,
    );
}

export function doubleArrow(from: Point, to: Point, options: PathOptions & { tip?: number } = {}): Mobject {
    const [, , length, ux, uy] = unitSeg(from, to);
    const tip = Math.min(positive(options.tip ?? 0.25, "Tip"), length / 2);
    return makePath(
        `M ${pt(from[0], from[1])} L ${pt(to[0], to[1])} ${chevronPath(to, ux, uy, tip)} ${chevronPath(from, -ux, -uy, tip)}`,
        options,
    );
}

export function circumscribe(
    target: Mobject | BBox,
    options: {
        color?: string;
        buff?: number;
        radius?: number;
        seconds?: number;
        shape?: "rect" | "circle";
        strokeWidth?: number;
        resources?: Resources;
    } = {},
): Clip {
    const b = "geometry" in target ? bounds(target, options.resources) : target;
    const color = options.color ?? "#ffd27d";
    const buff = options.buff ?? 0.14;
    const seconds = options.seconds ?? 1.2;
    const strokeWidth = options.strokeWidth ?? 0.055;
    const shape = options.shape ?? "rect";

    const frame =
        shape === "circle"
            ? circle(Math.max(0.1, Math.hypot(b.width / 2, b.height / 2) + buff), {
                  at: b.center,
                  stroke: color,
                  strokeWidth,
                  fill: "none",
              })
            : roundedRect(Math.max(0.1, b.width + 2 * buff), Math.max(0.1, b.height + 2 * buff), {
                  at: b.center,
                  radius: options.radius ?? 0.14,
                  stroke: color,
                  strokeWidth,
                  fill: "none",
              });

    return sequence(draw(frame, seconds * 0.55), hold(seconds * 0.15), fadeOut(frame, seconds * 0.3));
}

export function polygon(vertices: readonly Point[], options: PathOptions = {}): Mobject {
    if (vertices.length < 3) throw new RangeError("A polygon needs at least three vertices.");
    return polyline(vertices, { ...options, closed: true });
}

export function regularPolygon(
    sides: number,
    radius: number,
    options: PathOptions & { startAngle?: number } = {},
): Mobject {
    if (!Number.isInteger(sides) || sides < 3) throw new RangeError("A regular polygon needs at least 3 sides.");
    positive(radius, "Polygon radius");
    const startAngle = options.startAngle ?? Math.PI / 2;
    const vertices: Point[] = [];
    for (let i = 0; i < sides; i++) {
        const theta = startAngle + (2 * Math.PI * i) / sides;
        vertices.push([radius * Math.cos(theta), radius * Math.sin(theta)]);
    }
    return polygon(vertices, options);
}

function arcSegments(
    center: Point,
    radius: number,
    startDeg: number,
    endDeg: number,
): {
    start: Point;
    arcCmd: string;
    full: boolean;
} {
    positive(radius, "Arc radius");
    const [cx, cy] = center;
    const sweep = endDeg - startDeg;
    const startRad = (startDeg * Math.PI) / 180;
    const start: Point = [cx + radius * Math.cos(startRad), cy + radius * Math.sin(startRad)];
    const rs = formatCoord(radius);

    if (Math.abs(sweep) < 1e-9) {
        return { start, arcCmd: `L ${pt(start[0], start[1])}`, full: false };
    }
    if (Math.abs(sweep) >= 360 - 1e-6) {
        const sweepFlag = sweep >= 0 ? 1 : 0;
        const midRad = startRad + (sweep >= 0 ? Math.PI : -Math.PI);
        const mid: Point = [cx + radius * Math.cos(midRad), cy + radius * Math.sin(midRad)];
        return {
            start,
            arcCmd: `A ${rs} ${rs} 0 1 ${sweepFlag} ${pt(mid[0], mid[1])} A ${rs} ${rs} 0 1 ${sweepFlag} ${pt(start[0], start[1])}`,
            full: true,
        };
    }
    const endRad = (endDeg * Math.PI) / 180;
    const end: Point = [cx + radius * Math.cos(endRad), cy + radius * Math.sin(endRad)];
    const largeArc = Math.abs(sweep) > 180 ? 1 : 0;
    const sweepFlag = sweep > 0 ? 1 : 0;
    return {
        start,
        arcCmd: `A ${rs} ${rs} 0 ${largeArc} ${sweepFlag} ${pt(end[0], end[1])}`,
        full: false,
    };
}

export function arc(
    center: Point,
    radius: number,
    startDeg: number,
    endDeg: number,
    options: PathOptions = {},
): Mobject {
    const { start, arcCmd } = arcSegments(center, radius, startDeg, endDeg);
    return makePath(`M ${pt(start[0], start[1])} ${arcCmd}`, options);
}

export function sector(
    center: Point,
    radius: number,
    startDeg: number,
    endDeg: number,
    options: PathOptions = {},
): Mobject {
    const { start, arcCmd, full } = arcSegments(center, radius, startDeg, endDeg);
    const d = full
        ? `M ${pt(start[0], start[1])} ${arcCmd} Z`
        : `M ${pt(center[0], center[1])} L ${pt(start[0], start[1])} ${arcCmd} Z`;
    return makePath(d, {
        ...options,
        fill: options.fill ?? "#76b7ff",
        fillOpacity: options.fillOpacity ?? 0.3,
    });
}

export function dashedLine(from: Point, to: Point, options: PathOptions = {}): Mobject {
    return line(from, to, { ...options, dash: options.dash ?? [0.16, 0.11] });
}

export function angleArc(
    vertex: Point,
    rayA: Point,
    rayB: Point,
    options: PathOptions & {
        radius?: number;
        label?: string;
        labelSize?: number;
        labelColor?: string;
        labelOffset?: number;
        reflex?: boolean;
    } = {},
): Mobject {
    const aDeg = (Math.atan2(rayA[1] - vertex[1], rayA[0] - vertex[0]) * 180) / Math.PI;
    const bDeg = (Math.atan2(rayB[1] - vertex[1], rayB[0] - vertex[0]) * 180) / Math.PI;
    let delta = ((((bDeg - aDeg) % 360) + 540) % 360) - 180;
    if (options.reflex) {
        delta = delta >= 0 ? delta - 360 : delta + 360;
    }
    const radius = positive(options.radius ?? 0.45, "Angle arc radius");
    const { at, label: labelValue, labelSize, labelColor, labelOffset, reflex: _r, radius: _rad, ...pathOpts } = options;
    const arcObj = arc(vertex, radius, aDeg, aDeg + delta, pathOpts);

    if (labelValue === undefined) {
        return at ? { ...arcObj, at } : arcObj;
    }

    const midRad = ((aDeg + delta / 2) * Math.PI) / 180;
    const dist = radius + (labelOffset ?? 0.28);
    const labelAt: Point = [vertex[0] + Math.cos(midRad) * dist, vertex[1] + Math.sin(midRad) * dist];
    const labelOpts = {
        at: labelAt,
        size: labelSize ?? 0.34,
        color: labelColor ?? options.stroke ?? INK,
        align: "middle" as const,
    };
    const labelObj = labelValue.includes("\\") ? equation(labelValue, labelOpts) : text(labelValue, labelOpts);
    return group([arcObj, labelObj], at ?? ORIGIN);
}

export function rightAngle(
    vertex: Point,
    rayA: Point,
    rayB: Point,
    options: PathOptions & { size?: number } = {},
): Mobject {
    const [, , , ux, uy] = unitSeg(vertex, rayA);
    const [, , , vx, vy] = unitSeg(vertex, rayB);
    const s = positive(options.size ?? 0.28, "Size");
    return polyline(
        [
            [vertex[0] + ux * s, vertex[1] + uy * s],
            [vertex[0] + (ux + vx) * s, vertex[1] + (uy + vy) * s],
            [vertex[0] + vx * s, vertex[1] + vy * s],
        ],
        options,
    );
}

export function tickMarks(
    from: Point,
    to: Point,
    count = 1,
    options: PathOptions & { size?: number; spacing?: number } = {},
): Mobject {
    if (!Number.isInteger(count) || count < 1) throw new RangeError("Invalid count");
    const [, , , ux, uy] = unitSeg(from, to);
    const half = positive(options.size ?? 0.22, "Size") / 2;
    const spacing = positive(options.spacing ?? 0.11, "Spacing");
    const nx = -uy,
        ny = ux;
    const mx = (from[0] + to[0]) / 2,
        my = (from[1] + to[1]) / 2;
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
        const off = (i - (count - 1) / 2) * spacing;
        const cx = mx + ux * off,
            cy = my + uy * off;
        parts.push(`M ${pt(cx - nx * half, cy - ny * half)} L ${pt(cx + nx * half, cy + ny * half)}`);
    }
    return makePath(parts.join(" "), options);
}

function validateDomain([min, max]: readonly [number, number]): readonly [number, number] {
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) throw new RangeError("Invalid range");
    return [min, max];
}

export function numberLine(
    options: {
        at?: Point;
        range?: readonly [number, number];
        length?: number;
        step?: number;
        labels?: boolean;
        color?: string;
        tips?: boolean;
    } = {},
): NumberLine {
    const {
        at = ORIGIN,
        range = [-5, 5] as const,
        length = 10,
        step = 1,
        labels = true,
        color = "#8290a8",
        tips = true,
    } = options;
    const [min, max] = validateDomain(range);
    positive(length, "Length");
    positive(step, "Step");
    if ((max - min) / step > 200) throw new RangeError("Too many ticks");

    const localX = (v: number) => ((v - min) / (max - min) - 0.5) * length;
    const half = length / 2;
    const parts: string[] = [`M ${pt(-half, 0)} L ${pt(half, 0)}`];
    if (tips) {
        const tip = Math.min(0.18, length * 0.08);
        parts.push(chevronPath([half, 0], 1, 0, tip), chevronPath([-half, 0], -1, 0, tip));
    }

    const children: Mobject[] = [];
    for (let idx = Math.ceil(min / step - 1e-10), end = Math.floor(max / step + 1e-10); idx <= end; idx++) {
        const value = Math.abs(idx * step) < 1e-12 ? 0 : idx * step;
        const x = localX(value);
        parts.push(`M ${pt(x, -0.085)} L ${pt(x, 0.085)}`);
        if (labels) children.push(text(formatCoord(value), { at: [x, -0.29], size: 0.21, color, align: "middle" }));
    }

    return {
        ...group([makePath(parts.join(" "), { stroke: color, strokeWidth: 0.035 }), ...children], at),
        point: (value: number): Point => [at[0] + localX(value), at[1]],
    };
}

type DomainInput = readonly [number, number] | ((seconds: number) => readonly [number, number]);

function parseDomain(
    input: DomainInput | undefined,
    fallback: readonly [number, number],
): (seconds: number) => readonly [number, number] | undefined {
    if (typeof input === "function") {
        return (s) => {
            const d = input(s);
            return Number.isFinite(d[0]) && Number.isFinite(d[1]) && d[1] > d[0] ? d : undefined;
        };
    }
    const fixed = validateDomain(input ?? fallback);
    return () => fixed;
}

export function areaUnder(
    plane: Axes,
    fn: (x: number, seconds: number) => number,
    options: PathOptions & {
        domain?: DomainInput;
        samples?: number;
        baseline?: number | ((x: number, seconds: number) => number);
    } = {},
): Mobject {
    const getDomain = parseDomain(options.domain, plane.geometry.x);
    const samples = options.samples ?? 96;
    if (!Number.isInteger(samples) || samples < 2) throw new RangeError("Invalid samples");
    const baseline = options.baseline ?? 0;
    const style: PathOptions = {
        stroke: options.stroke ?? "none",
        strokeWidth: options.strokeWidth ?? 0.035,
        fill: options.fill ?? "#76b7ff",
        fillOpacity: options.fillOpacity ?? 0.26,
        dash: options.dash,
    };

    return derived(
        (seconds) => {
            const dom = getDomain(seconds);
            if (!dom) return makePath("", style);
            const [min, max] = dom;
            const segments: string[] = [];
            let top: Point[] = [];
            let bot: Point[] = [];
            const flush = () => {
                if (top.length >= 2) {
                    let d = `M ${pt(top[0]![0], top[0]![1])}`;
                    for (let i = 1; i < top.length; i++) d += ` L ${pt(top[i]![0], top[i]![1])}`;
                    for (let i = bot.length - 1; i >= 0; i--) d += ` L ${pt(bot[i]![0], bot[i]![1])}`;
                    segments.push(`${d} Z`);
                }
                top = [];
                bot = [];
            };
            for (let i = 0; i <= samples; i++) {
                const x = i === samples ? max : min + ((max - min) * i) / samples;
                const yTop = fn(x, seconds);
                const yBot = typeof baseline === "function" ? baseline(x, seconds) : baseline;
                if (!Number.isFinite(yTop) || !Number.isFinite(yBot)) {
                    flush();
                    continue;
                }
                top.push(axesPoint(plane.geometry, x, yTop));
                bot.push(axesPoint(plane.geometry, x, yBot));
            }
            flush();
            return makePath(segments.join(" "), style);
        },
        { at: options.at ?? plane.at },
    );
}

export function riemannRects(
    plane: Axes,
    fn: (x: number, seconds: number) => number,
    options: PathOptions & {
        domain?: DomainInput;
        count?: number | ((seconds: number) => number);
        method?: "left" | "midpoint" | "right";
    } = {},
): Mobject {
    const getDomain = parseDomain(options.domain, plane.geometry.x);
    const countOpt = options.count ?? 8;
    if (typeof countOpt !== "function" && (!Number.isInteger(countOpt) || countOpt < 1)) {
        throw new RangeError("Invalid count");
    }
    const method = options.method ?? "midpoint";
    const style: PathOptions = {
        stroke: options.stroke ?? "#a8d1ff",
        strokeWidth: options.strokeWidth ?? 0.025,
        fill: options.fill ?? "#76b7ff",
        fillOpacity: options.fillOpacity ?? 0.35,
        dash: options.dash,
    };

    return derived(
        (seconds) => {
            const dom = getDomain(seconds);
            const rawCount = typeof countOpt === "function" ? countOpt(seconds) : countOpt;
            if (!dom || !Number.isFinite(rawCount)) return makePath("", style);
            const [min, max] = dom;
            const count = Math.max(1, Math.round(rawCount));
            const dx = (max - min) / count;
            const parts: string[] = [];
            for (let i = 0; i < count; i++) {
                const x0 = min + i * dx;
                const x1 = x0 + dx;
                const yVal = fn(method === "left" ? x0 : method === "right" ? x1 : (x0 + x1) / 2, seconds);
                if (!Number.isFinite(yVal)) continue;
                const [px0, py0] = axesPoint(plane.geometry, x0, 0);
                const [px1, py1] = axesPoint(plane.geometry, x1, yVal);
                parts.push(`M ${pt(px0, py0)} L ${pt(px1, py0)} L ${pt(px1, py1)} L ${pt(px0, py1)} Z`);
            }
            return makePath(parts.join(" "), style);
        },
        { at: options.at ?? plane.at },
    );
}
