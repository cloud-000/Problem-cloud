import type { Resources } from "./drawing";
import {
    axesPoint,
    buildPathStyle,
    circle,
    derived,
    dynamicPath,
    equation,
    formatCoord,
    group,
    isDynamicNumber,
    isDynamicPoint,
    line,
    polyline,
    rectangle,
    resolveNumber,
    resolvePoint,
    text,
    type Axes,
    type NumberSource,
    type PathOptions,
    type PointSource,
} from "./geometry";
import { bounds, shift, type BBox } from "./layout";
import { withSampleTime } from "./reactive";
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

function positive(v: number, name: string): number {
    if (!Number.isFinite(v) || v <= 0) throw new RangeError(`${name} must be positive`);
    return v;
}

function makePath(d: string, options: PathOptions = {}): Mobject {
    const style = buildPathStyle(options);
    if (isDynamicPoint(options.at ?? ORIGIN)) {
        return { at: ORIGIN, dynamicAt: options.at as () => Point, geometry: { kind: "path", path: d, style } };
    }
    return {
        at: (options.at as Point | undefined) ?? ORIGIN,
        geometry: { kind: "path", path: d, style },
    };
}

function unitSeg(from: Point, to: Point): [dx: number, dy: number, len: number, ux: number, uy: number] {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const len = positive(Math.hypot(dx, dy), "Length");
    return [dx, dy, len, dx / len, dy / len];
}

function tryUnitSeg(from: Point, to: Point): [dx: number, dy: number, len: number, ux: number, uy: number] | undefined {
    if (!Number.isFinite(from[0]) || !Number.isFinite(from[1]) || !Number.isFinite(to[0]) || !Number.isFinite(to[1])) {
        return undefined;
    }
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const len = Math.hypot(dx, dy);
    if (!Number.isFinite(len) || len <= 1e-9) return undefined;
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
    const hw = width / 2;
    const hh = height / 2;
    const rs = formatCoord(r);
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
    const nx = -uy * dir || 0;
    const ny = ux * dir || 0;
    const depth = positive(options.depth ?? Math.min(0.32, length * 0.22), "Depth");
    const half = length / 2;
    const midW = depth * 0.5;
    const r = Math.min(midW, length * 0.14);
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
    const bx = tipPoint[0] - ux * tip;
    const by = tipPoint[1] - uy * tip;
    const wx = (-uy * tip) / 2;
    const wy = (ux * tip) / 2;
    return `M ${pt(bx + wx, by + wy)} L ${pt(tipPoint[0], tipPoint[1])} L ${pt(bx - wx, by - wy)}`;
}

function curvedArrowPath(from: Point, to: Point, angle: number, rawTip: number, strict: boolean): string {
    const seg = strict ? unitSeg(from, to) : tryUnitSeg(from, to);
    if (!seg) return "";
    const [, , length, ux0, uy0] = seg;
    if (!Number.isFinite(angle) || !Number.isFinite(rawTip) || rawTip <= 0) {
        if (strict) positive(rawTip, "Tip");
        return "";
    }
    const tip = Math.min(rawTip, length / 2);
    const offset = (length / 2) * Math.tan(Math.max(-1.35, Math.min(1.35, angle)));
    const cx = (from[0] + to[0]) / 2 - uy0 * offset;
    const cy = (from[1] + to[1]) / 2 + ux0 * offset;
    const tx = to[0] - cx;
    const ty = to[1] - cy;
    const tLen = Math.hypot(tx, ty) || 1;
    return `M ${pt(from[0], from[1])} Q ${pt(cx, cy)} ${pt(to[0], to[1])} ${chevronPath(to, tx / tLen, ty / tLen, tip)}`;
}

export function curvedArrow(
    from: PointSource,
    to: PointSource,
    options: PathOptions & { angle?: NumberSource; tip?: NumberSource } = {},
): Mobject {
    const angleSrc = options.angle ?? 0.45;
    const tipSrc = options.tip ?? 0.25;
    if (!isDynamicPoint(from) && !isDynamicPoint(to) && !isDynamicNumber(angleSrc) && !isDynamicNumber(tipSrc)) {
        return makePath(curvedArrowPath(from, to, angleSrc, tipSrc, true), options);
    }
    return dynamicPath(
        () => curvedArrowPath(resolvePoint(from), resolvePoint(to), resolveNumber(angleSrc), resolveNumber(tipSrc), false),
        options,
    );
}

export function doubleArrow(
    from: Point,
    to: Point,
    options: PathOptions & { tip?: number } = {},
): Mobject {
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

export function polygon(vertices: readonly PointSource[], options: PathOptions = {}): Mobject {
    if (vertices.length < 3) throw new RangeError("Need >=3 vertices");
    return polyline(vertices, { ...options, closed: true });
}

export function regularPolygon(
    sides: number,
    radius: number,
    options: PathOptions & { startAngle?: number } = {},
): Mobject {
    if (!Number.isInteger(sides) || sides < 3) throw new RangeError("Need >=3 sides");
    positive(radius, "Radius");
    const a0 = options.startAngle ?? Math.PI / 2;
    const vertices = Array.from({ length: sides }, (_, i): Point => {
        const t = a0 + (2 * Math.PI * i) / sides;
        return [radius * Math.cos(t), radius * Math.sin(t)];
    });
    return polygon(vertices, options);
}

function arcSegments(
    center: Point,
    radius: number,
    startDeg: number,
    endDeg: number,
    strict = true,
): { start: Point; arcCmd: string; full: boolean } | undefined {
    if (!Number.isFinite(radius) || radius <= 0) {
        if (strict) positive(radius, "Arc radius");
        return undefined;
    }
    const [cx, cy] = center;
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(startDeg) || !Number.isFinite(endDeg)) {
        return undefined;
    }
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
    center: PointSource,
    radius: NumberSource,
    startDeg: NumberSource,
    endDeg: NumberSource,
    options: PathOptions = {},
): Mobject {
    if (!isDynamicPoint(center) && !isDynamicNumber(radius) && !isDynamicNumber(startDeg) && !isDynamicNumber(endDeg)) {
        const seg = arcSegments(center, radius, startDeg, endDeg, true)!;
        return makePath(`M ${pt(seg.start[0], seg.start[1])} ${seg.arcCmd}`, options);
    }
    return dynamicPath(() => {
        const seg = arcSegments(
            resolvePoint(center),
            resolveNumber(radius),
            resolveNumber(startDeg),
            resolveNumber(endDeg),
            false,
        );
        return seg ? `M ${pt(seg.start[0], seg.start[1])} ${seg.arcCmd}` : "";
    }, options);
}

export function sector(
    center: PointSource,
    radius: NumberSource,
    startDeg: NumberSource,
    endDeg: NumberSource,
    options: PathOptions = {},
): Mobject {
    const sectorOpts: PathOptions = {
        ...options,
        fill: options.fill ?? "#76b7ff",
        fillOpacity: options.fillOpacity ?? 0.3,
    };
    if (!isDynamicPoint(center) && !isDynamicNumber(radius) && !isDynamicNumber(startDeg) && !isDynamicNumber(endDeg)) {
        const seg = arcSegments(center, radius, startDeg, endDeg, true)!;
        const d = seg.full
            ? `M ${pt(seg.start[0], seg.start[1])} ${seg.arcCmd} Z`
            : `M ${pt(center[0], center[1])} L ${pt(seg.start[0], seg.start[1])} ${seg.arcCmd} Z`;
        return makePath(d, sectorOpts);
    }
    return dynamicPath(() => {
        const c = resolvePoint(center);
        const seg = arcSegments(c, resolveNumber(radius), resolveNumber(startDeg), resolveNumber(endDeg), false);
        if (!seg) return "";
        return seg.full
            ? `M ${pt(seg.start[0], seg.start[1])} ${seg.arcCmd} Z`
            : `M ${pt(c[0], c[1])} L ${pt(seg.start[0], seg.start[1])} ${seg.arcCmd} Z`;
    }, sectorOpts);
}

export function dashedLine(from: PointSource, to: PointSource, options: PathOptions = {}): Mobject {
    return line(from, to, { ...options, dash: options.dash ?? [0.16, 0.11] });
}

function computeAngleSpan(
    vertex: Point,
    rayA: Point,
    rayB: Point,
    reflex?: boolean,
): { aDeg: number; delta: number } | undefined {
    const ax = rayA[0] - vertex[0];
    const ay = rayA[1] - vertex[1];
    const bx = rayB[0] - vertex[0];
    const by = rayB[1] - vertex[1];
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by)) return undefined;
    if (Math.hypot(ax, ay) <= 1e-12 || Math.hypot(bx, by) <= 1e-12) return undefined;
    const aDeg = (Math.atan2(ay, ax) * 180) / Math.PI;
    const bDeg = (Math.atan2(by, bx) * 180) / Math.PI;
    let delta = (((bDeg - aDeg) % 360) + 540) % 360 - 180;
    if (reflex) {
        delta = delta >= 0 ? delta - 360 : delta + 360;
    }
    return { aDeg, delta };
}

export function angleSector(
    vertex: PointSource,
    rayA: PointSource,
    rayB: PointSource,
    options: PathOptions & { radius?: NumberSource; reflex?: boolean } = {},
): Mobject {
    const radiusSrc = options.radius ?? 0.45;
    const { reflex, radius: _rad, ...rest } = options;
    const sectorOpts: PathOptions = {
        stroke: "none",
        fill: "#76b7ff",
        fillOpacity: 0.25,
        ...rest,
    };
    if (!isDynamicPoint(vertex) && !isDynamicPoint(rayA) && !isDynamicPoint(rayB) && !isDynamicNumber(radiusSrc)) {
        const r = positive(radiusSrc, "Angle sector radius");
        const span = computeAngleSpan(vertex, rayA, rayB, reflex);
        if (!span) return makePath("", sectorOpts);
        return sector(vertex, r, span.aDeg, span.aDeg + span.delta, sectorOpts);
    }
    return dynamicPath(() => {
        const v = resolvePoint(vertex);
        const a = resolvePoint(rayA);
        const b = resolvePoint(rayB);
        const r = resolveNumber(radiusSrc);
        const span = computeAngleSpan(v, a, b, reflex);
        if (!span) return "";
        const seg = arcSegments(v, r, span.aDeg, span.aDeg + span.delta, false);
        if (!seg) return "";
        return seg.full
            ? `M ${pt(seg.start[0], seg.start[1])} ${seg.arcCmd} Z`
            : `M ${pt(v[0], v[1])} L ${pt(seg.start[0], seg.start[1])} ${seg.arcCmd} Z`;
    }, sectorOpts);
}

export function angleArc(
    vertex: PointSource,
    rayA: PointSource,
    rayB: PointSource,
    options: PathOptions & {
        radius?: NumberSource;
        label?: string;
        labelSize?: number;
        labelColor?: string;
        labelOffset?: number;
        reflex?: boolean;
    } = {},
): Mobject {
    const radiusSrc = options.radius ?? 0.45;
    const { at, label: labelValue, labelSize, labelColor, labelOffset, reflex, radius: _rad, ...pathOpts } = options;
    const hasFill = pathOpts.fill !== undefined && pathOpts.fill !== "none";
    const rimOpts: PathOptions = hasFill ? { ...pathOpts, fill: "none" } : pathOpts;
    const isDynamic =
        isDynamicPoint(vertex) || isDynamicPoint(rayA) || isDynamicPoint(rayB) || isDynamicNumber(radiusSrc);

    let arcObj: Mobject;
    let wedgeObj: Mobject | undefined;

    if (!isDynamic) {
        const v = vertex as Point;
        const a = rayA as Point;
        const b = rayB as Point;
        const r = positive(radiusSrc as number, "Angle arc radius");
        const aDeg = (Math.atan2(a[1] - v[1], a[0] - v[0]) * 180) / Math.PI;
        const bDeg = (Math.atan2(b[1] - v[1], b[0] - v[0]) * 180) / Math.PI;
        let delta = (((bDeg - aDeg) % 360) + 540) % 360 - 180;
        if (reflex) {
            delta = delta >= 0 ? delta - 360 : delta + 360;
        }
        arcObj = arc(v, r, aDeg, aDeg + delta, labelValue === undefined && !hasFill && at ? { ...rimOpts, at } : rimOpts);
        if (hasFill) {
            wedgeObj = sector(v, r, aDeg, aDeg + delta, {
                stroke: "none",
                fill: pathOpts.fill,
                fillOpacity: pathOpts.fillOpacity ?? 0.25,
            });
        }

        if (labelValue === undefined) {
            if (wedgeObj) return group([wedgeObj, arcObj], at ?? ORIGIN);
            return arcObj;
        }

        const midRad = ((aDeg + delta / 2) * Math.PI) / 180;
        const dist = r + (labelOffset ?? 0.28);
        const labelAt: Point = [v[0] + Math.cos(midRad) * dist, v[1] + Math.sin(midRad) * dist];
        const labelOpts = {
            at: labelAt,
            size: labelSize ?? 0.34,
            color: labelColor ?? options.stroke ?? INK,
            align: "middle" as const,
        };
        const labelObj = labelValue.includes("\\") ? equation(labelValue, labelOpts) : text(labelValue, labelOpts);
        return group(wedgeObj ? [wedgeObj, arcObj, labelObj] : [arcObj, labelObj], at ?? ORIGIN);
    }

    arcObj = dynamicPath(() => {
        const v = resolvePoint(vertex);
        const a = resolvePoint(rayA);
        const b = resolvePoint(rayB);
        const r = resolveNumber(radiusSrc);
        const span = computeAngleSpan(v, a, b, reflex);
        if (!span) return "";
        const seg = arcSegments(v, r, span.aDeg, span.aDeg + span.delta, false);
        return seg ? `M ${pt(seg.start[0], seg.start[1])} ${seg.arcCmd}` : "";
    }, labelValue === undefined && !hasFill && at ? { ...rimOpts, at } : rimOpts);

    if (hasFill) {
        wedgeObj = angleSector(vertex, rayA, rayB, {
            radius: radiusSrc,
            reflex,
            stroke: "none",
            fill: pathOpts.fill,
            fillOpacity: pathOpts.fillOpacity ?? 0.25,
        });
    }

    if (labelValue === undefined) {
        if (wedgeObj) return group([wedgeObj, arcObj], at ?? ORIGIN);
        return arcObj;
    }

    const labelAtFn = (): Point => {
        const v = resolvePoint(vertex);
        const a = resolvePoint(rayA);
        const b = resolvePoint(rayB);
        const r = resolveNumber(radiusSrc);
        const span = computeAngleSpan(v, a, b, reflex);
        if (!span || !Number.isFinite(r)) return v;
        const midRad = ((span.aDeg + span.delta / 2) * Math.PI) / 180;
        const dist = r + (labelOffset ?? 0.28);
        return [v[0] + Math.cos(midRad) * dist, v[1] + Math.sin(midRad) * dist];
    };
    const labelOpts = {
        at: labelAtFn,
        size: labelSize ?? 0.34,
        color: labelColor ?? options.stroke ?? INK,
        align: "middle" as const,
    };
    const labelObj = labelValue.includes("\\") ? equation(labelValue, labelOpts) : text(labelValue, labelOpts);
    return group(wedgeObj ? [wedgeObj, arcObj, labelObj] : [arcObj, labelObj], at ?? ORIGIN);
}

export function rightAngle(
    vertex: PointSource,
    rayA: PointSource,
    rayB: PointSource,
    options: PathOptions & { size?: NumberSource } = {},
): Mobject {
    const sizeSrc = options.size ?? 0.28;
    if (!isDynamicPoint(vertex) && !isDynamicPoint(rayA) && !isDynamicPoint(rayB) && !isDynamicNumber(sizeSrc)) {
        const [, , , ux, uy] = unitSeg(vertex, rayA);
        const [, , , vx, vy] = unitSeg(vertex, rayB);
        const s = positive(sizeSrc, "Size");
        return polyline(
            [
                [vertex[0] + ux * s, vertex[1] + uy * s],
                [vertex[0] + (ux + vx) * s, vertex[1] + (uy + vy) * s],
                [vertex[0] + vx * s, vertex[1] + vy * s],
            ],
            options,
        );
    }
    return dynamicPath(() => {
        const v = resolvePoint(vertex);
        const a = resolvePoint(rayA);
        const b = resolvePoint(rayB);
        const s = resolveNumber(sizeSrc);
        if (!Number.isFinite(s) || s <= 0) return "";
        const segA = tryUnitSeg(v, a);
        const segB = tryUnitSeg(v, b);
        if (!segA || !segB) return "";
        const [, , , ux, uy] = segA;
        const [, , , vx, vy] = segB;
        return `M ${pt(v[0] + ux * s, v[1] + uy * s)} L ${pt(v[0] + (ux + vx) * s, v[1] + (uy + vy) * s)} L ${pt(v[0] + vx * s, v[1] + vy * s)}`;
    }, options);
}

function buildTickMarksPath(
    from: Point,
    to: Point,
    count: number,
    size: number,
    spacing: number,
    strict: boolean,
): string {
    const seg = strict ? unitSeg(from, to) : tryUnitSeg(from, to);
    if (!seg) return "";
    if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(spacing) || spacing <= 0) {
        if (strict) {
            positive(size, "Size");
            positive(spacing, "Spacing");
        }
        return "";
    }
    const [, , , ux, uy] = seg;
    const half = size / 2;
    const nx = -uy;
    const ny = ux;
    const mx = (from[0] + to[0]) / 2;
    const my = (from[1] + to[1]) / 2;
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
        const off = (i - (count - 1) / 2) * spacing;
        const cx = mx + ux * off;
        const cy = my + uy * off;
        parts.push(`M ${pt(cx - nx * half, cy - ny * half)} L ${pt(cx + nx * half, cy + ny * half)}`);
    }
    return parts.join(" ");
}

export function tickMarks(
    from: PointSource,
    to: PointSource,
    count = 1,
    options: PathOptions & { size?: NumberSource; spacing?: NumberSource } = {},
): Mobject {
    if (!Number.isInteger(count) || count < 1) throw new RangeError("Invalid count");
    const sizeSrc = options.size ?? 0.22;
    const spacingSrc = options.spacing ?? 0.11;
    if (!isDynamicPoint(from) && !isDynamicPoint(to) && !isDynamicNumber(sizeSrc) && !isDynamicNumber(spacingSrc)) {
        return makePath(buildTickMarksPath(from, to, count, sizeSrc, spacingSrc, true), options);
    }
    return dynamicPath(
        () =>
            buildTickMarksPath(
                resolvePoint(from),
                resolvePoint(to),
                count,
                resolveNumber(sizeSrc),
                resolveNumber(spacingSrc),
                false,
            ),
        options,
    );
}

export function reflectPoint(point: Point, axisA: Point, axisB: Point, progress = 1): Point {
    const dx = axisB[0] - axisA[0];
    const dy = axisB[1] - axisA[1];
    const len = Math.hypot(dx, dy);
    if (!Number.isFinite(len) || len <= 1e-12) return [point[0], point[1]];
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const rx = point[0] - axisA[0];
    const ry = point[1] - axisA[1];
    const along = rx * ux + ry * uy;
    const perp = rx * nx + ry * ny;
    const rawCos = Math.cos(Math.PI * progress);
    const scale = Math.abs(rawCos) < 1e-15 ? 0 : rawCos;
    const perpScaled = perp * scale;
    return [axisA[0] + ux * along + nx * perpScaled, axisA[1] + uy * along + ny * perpScaled];
}

export function locusTrail(
    point: () => Point,
    options: PathOptions & { startTime?: number; samples?: number } = {},
): Mobject {
    const startTime = options.startTime ?? 0;
    const samples = options.samples ?? 120;
    if (!Number.isFinite(startTime)) throw new RangeError("Locus startTime must be finite");
    if (!Number.isInteger(samples) || samples < 2) throw new RangeError("Locus samples must be an integer >= 2");
    const { startTime: _st, samples: _s, ...pathOpts } = options;
    return dynamicPath((seconds) => {
        if (seconds <= startTime) return "";
        let d = "";
        let drawing = false;
        let lastX = NaN;
        let lastY = NaN;
        let count = 0;
        for (let i = 0; i <= samples; i++) {
            const t = i === samples ? seconds : startTime + ((seconds - startTime) * i) / samples;
            const p = withSampleTime(t, point);
            if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
                drawing = false;
                lastX = NaN;
                lastY = NaN;
                continue;
            }
            if (drawing && Math.hypot(p[0] - lastX, p[1] - lastY) < 1e-4) {
                continue;
            }
            d += `${drawing ? "L" : "M"}${formatCoord(p[0])} ${formatCoord(p[1])}`;
            lastX = p[0];
            lastY = p[1];
            drawing = true;
            count++;
        }
        return count >= 2 ? d : "";
    }, pathOpts);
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
