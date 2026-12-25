import {
    createDot,
    createFill,
    createLabel,
    createPath,
    ellipsePointAt,
    makePath,
    pathCommands,
    positiveArcSweep,
    resolvePenColor,
    rgbToNamedColor,
    sceneBounds,
} from "../asy/scene/index";
import type {
    Dash,
    Pair,
    Pen,
    RGB,
    Scene as AsyScene,
    SceneElement,
} from "../asy/scene/types";
import { formatColor, parseColor } from "./engine/color";
import type { Drawing, DrawNode } from "./engine/drawing";
import {
    circle,
    dot,
    equation,
    formatCoord,
    group,
    svgPath,
    text,
    type PathOptions,
} from "./engine/geometry";
import { parsePath, type Subpath } from "./engine/morph";
import type { Mobject, Point, View } from "./engine/scene";
import { arc } from "./engine/shapes";

export interface AsyTransform {
    readonly scale: number;
    readonly offset: Point;
}

export interface FromAsySceneOptions {
    readonly fitView?: View;
    readonly padding?: number;
    readonly transform?: AsyTransform;
    readonly defaultColor?: string;
}

export interface FromAsySceneResult {
    readonly root: Mobject;
    readonly byId: ReadonlyMap<string, Mobject>;
    readonly elements: readonly Mobject[];
    readonly transform: AsyTransform;
}

export interface ToAsySceneOptions {
    /** When true, convert very bright near-white ink (e.g. `#e9eef8`) to dark ink for light whiteboard surfaces. */
    readonly adaptLightBackground?: boolean;
}

const DEFAULT_FIT_VIEW: View = [-6.8, -3.6, 13.6, 7.2];
const DEFAULT_INK = "#e9eef8";

function rgbToManimColor(rgb: RGB, opacity = 1): string {
    return formatColor({
        r: rgb.r * 255,
        g: rgb.g * 255,
        b: rgb.b * 255,
        a: opacity,
    });
}

function penStrokeColor(pen: Pen | undefined, defaultColor: string): string {
    const rgb = resolvePenColor(pen);
    const alpha = pen?.opacity ?? 1;
    if (!rgb) {
        if (alpha >= 1 - 1e-6) return defaultColor;
        const parsed = parseColor(defaultColor);
        return parsed ? formatColor({ ...parsed, a: parsed.a * alpha }) : defaultColor;
    }
    return rgbToManimColor(rgb, alpha);
}

function penFillColor(pen: Pen | undefined, defaultColor: string): { fill: string; fillOpacity: number } {
    const rgb = resolvePenColor(pen);
    const fillOpacity = Math.max(0, Math.min(1, pen?.opacity ?? 1));
    if (!rgb) return { fill: defaultColor, fillOpacity };
    return { fill: rgbToManimColor(rgb, 1), fillOpacity };
}

function penDashToManim(dash: Dash | undefined, scaleFactor: number): readonly number[] | undefined {
    if (!dash || dash === "solid") return undefined;
    const s = Math.max(0.4, Math.min(2.5, scaleFactor));
    if (dash === "dashed") return [0.16 * s, 0.11 * s];
    if (dash === "dotted") return [0.04 * s, 0.08 * s];
    if (dash === "longdashed") return [0.28 * s, 0.14 * s];
    const nums = dash.pattern.match(/\d+(?:\.\d+)?/g)?.map(Number).filter((n) => Number.isFinite(n) && n >= 0);
    if (nums && nums.length > 0) return nums.map((n) => Math.max(0.02, (n / 40) * s));
    return [0.16 * s, 0.11 * s];
}

function penLineWidth(pen: Pen | undefined, scaleFactor: number): number {
    if (pen?.lineWidth !== undefined) {
        return Math.max(0.012, pen.lineWidth * scaleFactor);
    }
    return 0.045;
}

function computeTransform(asyScene: AsyScene, options: FromAsySceneOptions): AsyTransform {
    if (options.transform) {
        return {
            scale: options.transform.scale,
            offset: [options.transform.offset[0], options.transform.offset[1]],
        };
    }

    const bounds = sceneBounds(asyScene);
    if (!bounds) return { scale: 1, offset: [0, 0] };

    const [vx, vy, vw, vh] = options.fitView ?? DEFAULT_FIT_VIEW;
    const exceedsDefault =
        bounds.min[0] < vx ||
        bounds.max[0] > vx + vw ||
        bounds.min[1] < vy ||
        bounds.max[1] > vy + vh;

    if (!options.fitView && !exceedsDefault) {
        return { scale: 1, offset: [0, 0] };
    }

    const padding = options.padding ?? 0.35;
    const availW = Math.max(0.1, vw - 2 * padding);
    const availH = Math.max(0.1, vh - 2 * padding);
    const bw = bounds.max[0] - bounds.min[0];
    const bh = bounds.max[1] - bounds.min[1];

    let scaleFactor = 1;
    if (bw > 1e-6 || bh > 1e-6) {
        const sx = bw > 1e-6 ? availW / bw : Infinity;
        const sy = bh > 1e-6 ? availH / bh : Infinity;
        scaleFactor = Math.min(sx, sy);
    }

    const tcx = vx + vw / 2;
    const tcy = vy + vh / 2;
    const bcx = (bounds.min[0] + bounds.max[0]) / 2;
    const bcy = (bounds.min[1] + bounds.max[1]) / 2;

    return {
        scale: scaleFactor,
        offset: [tcx - bcx * scaleFactor, tcy - bcy * scaleFactor],
    };
}

function mapPair(p: Pair, transform: AsyTransform): Point {
    return [p[0] * transform.scale + transform.offset[0], p[1] * transform.scale + transform.offset[1]];
}

function formatPt(x: number, y: number): string {
    return `${formatCoord(x)} ${formatCoord(y)}`;
}

function buildLocalPath(
    commands: ReturnType<typeof pathCommands>,
    transform: AsyTransform,
): { at: Point; d: string } | null {
    if (commands.length === 0) return null;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const visit = (p: Pair) => {
        const [mx, my] = mapPair(p, transform);
        if (mx < minX) minX = mx;
        if (my < minY) minY = my;
        if (mx > maxX) maxX = mx;
        if (my > maxY) maxY = my;
    };

    for (const cmd of commands) {
        if (cmd.kind === "move" || cmd.kind === "line") visit(cmd.point);
        else if (cmd.kind === "curve") {
            visit(cmd.c1);
            visit(cmd.c2);
            visit(cmd.point);
        }
    }
    if (!Number.isFinite(minX)) return null;

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const local = (p: Pair): string => {
        const [mx, my] = mapPair(p, transform);
        return formatPt(mx - cx, my - cy);
    };

    const parts: string[] = [];
    for (const cmd of commands) {
        if (cmd.kind === "move") parts.push(`M ${local(cmd.point)}`);
        else if (cmd.kind === "line") parts.push(`L ${local(cmd.point)}`);
        else if (cmd.kind === "curve") {
            parts.push(`C ${local(cmd.c1)} ${local(cmd.c2)} ${local(cmd.point)}`);
        } else if (cmd.kind === "close") {
            parts.push("Z");
        }
    }

    return { at: [cx, cy], d: parts.join(" ") };
}

function buildEllipsePath(
    center: Pair,
    axisX: Pair,
    axisY: Pair,
    startDeg: number,
    sweepDeg: number,
    closed: boolean,
    transform: AsyTransform,
): { at: Point; d: string } {
    const mappedCenter = mapPair(center, transform);
    const steps = closed ? 72 : Math.max(24, Math.ceil(Math.abs(sweepDeg) / 5));
    const parts: string[] = [];
    for (let i = 0; i <= steps; i++) {
        const deg = startDeg + (sweepDeg * i) / steps;
        const p = ellipsePointAt(center, axisX, axisY, deg);
        const mp = mapPair(p, transform);
        const lx = mp[0] - mappedCenter[0];
        const ly = mp[1] - mappedCenter[1];
        parts.push(`${i === 0 ? "M" : "L"} ${formatPt(lx, ly)}`);
    }
    if (closed) parts.push("Z");
    return { at: mappedCenter, d: parts.join(" ") };
}

function convertElement(el: SceneElement, transform: AsyTransform, defaultColor: string): Mobject | null {
    const s = transform.scale;
    switch (el.kind) {
        case "dot": {
            const color = penStrokeColor(el.pen, defaultColor);
            const radius = el.pen?.lineWidth !== undefined ? Math.max(0.045, el.pen.lineWidth * 2.4 * s) : 0.085;
            return dot(mapPair(el.at, transform), { color, radius });
        }

        case "path": {
            const local = buildLocalPath(pathCommands(el.path), transform);
            if (!local) return null;
            const strokeDisabled = el.strokeEnabled === false;
            const opts: PathOptions = {
                at: local.at,
                stroke: strokeDisabled ? "none" : penStrokeColor(el.pen, defaultColor),
                strokeWidth: strokeDisabled ? 0 : penLineWidth(el.pen, s),
                dash: strokeDisabled ? undefined : penDashToManim(el.pen?.dash, s),
            };
            if (el.fillPen) {
                const { fill, fillOpacity } = penFillColor(el.fillPen, defaultColor);
                opts.fill = fill;
                opts.fillOpacity = fillOpacity;
            }
            return svgPath(local.d, opts);
        }

        case "fill": {
            const local = buildLocalPath(pathCommands(el.path), transform);
            if (!local) return null;
            const { fill, fillOpacity } = penFillColor(el.pen, defaultColor);
            const hasStroke = el.drawPen !== undefined;
            return svgPath(local.d, {
                at: local.at,
                fill,
                fillOpacity,
                stroke: hasStroke ? penStrokeColor(el.drawPen, defaultColor) : "none",
                strokeWidth: hasStroke ? penLineWidth(el.drawPen, s) : 0,
                dash: hasStroke ? penDashToManim(el.drawPen?.dash, s) : undefined,
            });
        }

        case "circle": {
            const radius = Math.max(1e-4, Math.abs(el.radius) * s);
            const strokeDisabled = el.strokeEnabled === false;
            const opts: PathOptions = {
                at: mapPair(el.center, transform),
                stroke: strokeDisabled ? "none" : penStrokeColor(el.pen, defaultColor),
                strokeWidth: strokeDisabled ? 0 : penLineWidth(el.pen, s),
                dash: strokeDisabled ? undefined : penDashToManim(el.pen?.dash, s),
            };
            if (el.fillPen) {
                const { fill, fillOpacity } = penFillColor(el.fillPen, defaultColor);
                opts.fill = fill;
                opts.fillOpacity = fillOpacity;
            }
            return circle(radius, opts);
        }

        case "arc": {
            const radius = Math.max(1e-4, Math.abs(el.radius) * s);
            const sweep = positiveArcSweep(el.angle1, el.angle2);
            const strokeDisabled = el.strokeEnabled === false;
            return arc([0, 0], radius, el.angle1, el.angle1 + sweep, {
                at: mapPair(el.center, transform),
                stroke: strokeDisabled ? "none" : penStrokeColor(el.pen, defaultColor),
                strokeWidth: strokeDisabled ? 0 : penLineWidth(el.pen, s),
                dash: strokeDisabled ? undefined : penDashToManim(el.pen?.dash, s),
            });
        }

        case "ellipse": {
            const local = buildEllipsePath(el.center, el.axisX, el.axisY, 0, 360, true, transform);
            const strokeDisabled = el.strokeEnabled === false;
            const opts: PathOptions = {
                at: local.at,
                stroke: strokeDisabled ? "none" : penStrokeColor(el.pen, defaultColor),
                strokeWidth: strokeDisabled ? 0 : penLineWidth(el.pen, s),
                dash: strokeDisabled ? undefined : penDashToManim(el.pen?.dash, s),
            };
            if (el.fillPen) {
                const { fill, fillOpacity } = penFillColor(el.fillPen, defaultColor);
                opts.fill = fill;
                opts.fillOpacity = fillOpacity;
            }
            return svgPath(local.d, opts);
        }

        case "elliptical-arc": {
            const sweep = positiveArcSweep(el.angle1, el.angle2);
            const local = buildEllipsePath(el.center, el.axisX, el.axisY, el.angle1, sweep, false, transform);
            const strokeDisabled = el.strokeEnabled === false;
            return svgPath(local.d, {
                at: local.at,
                stroke: strokeDisabled ? "none" : penStrokeColor(el.pen, defaultColor),
                strokeWidth: strokeDisabled ? 0 : penLineWidth(el.pen, s),
                dash: strokeDisabled ? undefined : penDashToManim(el.pen?.dash, s),
            });
        }

        case "label": {
            const base = mapPair(el.at, transform);
            let at: Point = base;
            let align: "start" | "middle" | "end" = "middle";
            if (el.align) {
                const [ax, ay] = el.align;
                const len = Math.hypot(ax, ay);
                if (len > 1e-6) {
                    const ux = ax / len;
                    const uy = ay / len;
                    const offsetDist = 0.24 * Math.max(0.75, Math.min(1.4, s));
                    at = [base[0] + ux * offsetDist, base[1] + uy * offsetDist];
                    if (ux > 0.35) align = "start";
                    else if (ux < -0.35) align = "end";
                }
            }
            const color = penStrokeColor(el.pen, defaultColor);
            const size = el.pen?.fontSize !== undefined ? Math.max(0.2, el.pen.fontSize * s) : 0.36;
            const mathMatch = /^\s*\$\$?([\s\S]+?)\$\$?\s*$/.exec(el.text);
            if (mathMatch) {
                return equation(mathMatch[1]!.trim(), { at, color, size, align });
            }
            return text(el.text, { at, color, size, align });
        }

        case "raw":
            return null;
    }
}

export function fromAsyScene(asyScene: AsyScene, options: FromAsySceneOptions = {}): FromAsySceneResult {
    const defaultColor = options.defaultColor ?? DEFAULT_INK;
    const transform = computeTransform(asyScene, options);
    const byId = new Map<string, Mobject>();
    const elements: Mobject[] = [];

    for (const el of asyScene.elements) {
        const mob = convertElement(el, transform, defaultColor);
        if (!mob) continue;
        byId.set(el.id, mob);
        elements.push(mob);
    }

    return {
        root: group(elements),
        byId,
        elements,
        transform,
    };
}

// ---------------------------------------------------------------------------
// Manim Drawing -> Asymptote Scene
// ---------------------------------------------------------------------------

interface Affine2D {
    readonly a: number;
    readonly b: number;
    readonly c: number;
    readonly d: number;
    readonly tx: number;
    readonly ty: number;
}

const IDENTITY_MATRIX: Affine2D = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

function composeTransform(parent: Affine2D, at: Point, rotationDeg: number, scaleFactor: number): Affine2D {
    const rad = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad) * scaleFactor;
    const sin = Math.sin(rad) * scaleFactor;
    return {
        a: parent.a * cos + parent.c * sin,
        b: parent.b * cos + parent.d * sin,
        c: -parent.a * sin + parent.c * cos,
        d: -parent.b * sin + parent.d * cos,
        tx: parent.a * at[0] + parent.c * at[1] + parent.tx,
        ty: parent.b * at[0] + parent.d * at[1] + parent.ty,
    };
}

function applyMatrix(m: Affine2D, p: Point): Pair {
    return [m.a * p[0] + m.c * p[1] + m.tx, m.b * p[0] + m.d * p[1] + m.ty];
}

function matrixScale(m: Affine2D): number {
    return Math.hypot(m.a, m.b);
}

function manimDashToAsy(dash: readonly number[] | undefined): Dash | undefined {
    if (!dash || dash.length === 0) return undefined;
    const first = dash[0] ?? 0;
    if (first <= 0.06) return "dotted";
    if (first >= 0.24) return "longdashed";
    return "dashed";
}

function manimColorToPen(
    colorStr: string,
    extraOpacity: number,
    options: {
        lineWidth?: number;
        dash?: readonly number[];
        fontSize?: number;
        adaptLightBackground?: boolean;
        isFill?: boolean;
    } = {},
): Pen {
    const pen: Pen = {};
    const parsed = parseColor(colorStr);
    if (parsed && !parsed.none) {
        let r = parsed.r / 255;
        let g = parsed.g / 255;
        let b = parsed.b / 255;
        if (options.adaptLightBackground) {
            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            const saturation = maxC > 1e-6 ? (maxC - minC) / maxC : 0;
            const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            if (options.isFill && luminance < 0.22) {
                // Dark-mode slate cards become clean light panels on a light Whiteboard surface.
                r = 0.94;
                g = 0.96;
                b = 0.99;
            } else if (luminance > 0.8 && saturation < 0.28) {
                // Near-white ink converts to crisp dark slate ink.
                r = 0.1;
                g = 0.13;
                b = 0.2;
            } else if (luminance > 0.72) {
                // Bright pastel accents (e.g. gold/mint) deepen slightly so they stay legible on white.
                r *= 0.68;
                g *= 0.62;
                b *= 0.45;
            }
        }
        const rgb: RGB = { r, g, b };
        const named = rgbToNamedColor(rgb);
        if (named) pen.namedColor = named;
        pen.color = rgb;
        const opacity = Math.max(0, Math.min(1, parsed.a * extraOpacity));
        if (opacity < 1 - 1e-4) pen.opacity = opacity;
    } else if (extraOpacity < 1 - 1e-4) {
        pen.opacity = Math.max(0, Math.min(1, extraOpacity));
    }

    if (options.lineWidth !== undefined && Number.isFinite(options.lineWidth) && options.lineWidth > 0) {
        pen.lineWidth = options.lineWidth;
    }
    const asyDash = manimDashToAsy(options.dash);
    if (asyDash) pen.dash = asyDash;
    if (options.fontSize !== undefined && Number.isFinite(options.fontSize) && options.fontSize > 0) {
        pen.fontSize = options.fontSize;
    }
    return pen;
}

function truncatePolyline(points: readonly Pair[], fraction: number): Pair[] {
    if (fraction >= 1 - 1e-6 || points.length < 2) return [...points];
    const lengths: number[] = [0];
    let total = 0;
    for (let i = 1; i < points.length; i++) {
        total += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
        lengths.push(total);
    }
    if (total <= 1e-9) return [points[0]!];
    const target = total * Math.max(0, Math.min(1, fraction));
    const out: Pair[] = [points[0]!];
    for (let i = 1; i < points.length; i++) {
        if (lengths[i]! <= target) {
            out.push(points[i]!);
        } else {
            const span = lengths[i]! - lengths[i - 1]!;
            const t = span > 1e-9 ? (target - lengths[i - 1]!) / span : 0;
            const prev = points[i - 1]!;
            const curr = points[i]!;
            out.push([prev[0] + (curr[0] - prev[0]) * t, prev[1] + (curr[1] - prev[1]) * t]);
            break;
        }
    }
    return out;
}

function detectDotSubpath(pts: readonly Pair[], closed: boolean): Pair | null {
    if (!closed || pts.length < 8) return null;
    let cx = 0;
    let cy = 0;
    for (const [x, y] of pts) {
        cx += x;
        cy += y;
    }
    cx /= pts.length;
    cy /= pts.length;
    let minR = Infinity;
    let maxR = 0;
    for (const [x, y] of pts) {
        const r = Math.hypot(x - cx, y - cy);
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
    }
    if (maxR > 0.14 || maxR < 1e-4) return null;
    if (maxR - minR <= maxR * 0.22) return [cx, cy];
    return null;
}

function emitSubpathElements(
    subpaths: readonly Subpath[],
    matrix: Affine2D,
    drawProgress: number,
    opacity: number,
    style: { stroke: string; strokeWidth: number; fill: string; dash?: readonly number[]; fillOpacity: number },
    out: SceneElement[],
    adaptLightBackground: boolean,
): void {
    const scaleFactor = matrixScale(matrix);
    const hasStroke = style.stroke !== "none" && style.strokeWidth > 0;
    const hasFill = style.fill !== "none" && style.fillOpacity > 0;
    if (!hasStroke && !hasFill) return;

    const strokePen = hasStroke
        ? manimColorToPen(style.stroke, opacity, {
              lineWidth: Math.max(0.01, style.strokeWidth * scaleFactor),
              dash: style.dash,
              adaptLightBackground,
          })
        : undefined;
    const drawFillFactor = drawProgress < 1 && hasStroke ? Math.max(0, (drawProgress - 0.8) * 5) : drawProgress;
    const fillPen =
        hasFill && drawFillFactor > 1e-4
            ? manimColorToPen(style.fill, opacity * style.fillOpacity * drawFillFactor, {
                  adaptLightBackground,
                  isFill: true,
              })
            : undefined;

    for (const sp of subpaths) {
        if (sp.points.length === 0) continue;
        let transformed = sp.points.map((pt) => applyMatrix(matrix, pt));
        let closed = sp.closed;

        if (drawProgress < 1 - 1e-5) {
            transformed = truncatePolyline(transformed, drawProgress);
            closed = false;
        }

        if (closed && transformed.length > 2) {
            const first = transformed[0]!;
            const last = transformed[transformed.length - 1]!;
            if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-5) {
                transformed = transformed.slice(0, -1);
            }
        }

        if (transformed.length === 1) {
            out.push(createDot(transformed[0]!, fillPen ?? strokePen));
            continue;
        }

        if (!hasStroke && fillPen) {
            const dotCenter = detectDotSubpath(transformed, closed);
            if (dotCenter) {
                out.push(createDot(dotCenter, fillPen));
                continue;
            }
        }

        const asyPath = makePath(transformed, { cyclic: closed && transformed.length >= 3 });
        if (fillPen && strokePen) {
            out.push(createFill(asyPath, fillPen, strokePen));
        } else if (fillPen) {
            out.push(createFill(asyPath, fillPen));
        } else if (strokePen) {
            out.push(createPath(asyPath, strokePen));
        }
    }
}

function flattenNode(
    node: DrawNode,
    parentMatrix: Affine2D,
    parentOpacity: number,
    parentDraw: number,
    out: SceneElement[],
    adaptLightBackground: boolean,
): void {
    const effOpacity = parentOpacity * Math.min(1, node.opacity);
    const effDraw = parentDraw * Math.min(1, node.draw);
    if (effOpacity <= 0 || effDraw <= 0 || node.scale === 0) return;

    const matrix = composeTransform(parentMatrix, node.at, node.rotation, node.scale);

    if (node.children) {
        for (const child of node.children) {
            flattenNode(child, matrix, effOpacity, effDraw, out, adaptLightBackground);
        }
    }

    const shape = node.shape;
    if (!shape) return;

    switch (shape.kind) {
        case "path": {
            if (!shape.path) return;
            const subpaths = parsePath(shape.path);
            emitSubpathElements(subpaths, matrix, effDraw, effOpacity, shape.style, out, adaptLightBackground);
            break;
        }

        case "axes": {
            if (shape.grid) {
                emitSubpathElements(
                    parsePath(shape.grid),
                    matrix,
                    effDraw,
                    effOpacity * 0.23,
                    { stroke: shape.color, strokeWidth: 0.018, fill: "none", fillOpacity: 1 },
                    out,
                    adaptLightBackground,
                );
            }
            if (shape.lines) {
                emitSubpathElements(
                    parsePath(shape.lines),
                    matrix,
                    effDraw,
                    effOpacity,
                    { stroke: shape.color, strokeWidth: 0.031, fill: "none", fillOpacity: 1 },
                    out,
                    adaptLightBackground,
                );
            }
            const scaleFactor = matrixScale(matrix);
            const labelPen = manimColorToPen(shape.color, effOpacity * effDraw, {
                fontSize: 0.19 * scaleFactor,
                adaptLightBackground,
            });
            for (const l of shape.labels) {
                out.push(createLabel(l.value, applyMatrix(matrix, l.point), undefined, labelPen));
            }
            break;
        }

        case "equation": {
            const scaleFactor = matrixScale(matrix);
            const pen = manimColorToPen(shape.style.color, effOpacity * effDraw, {
                fontSize: shape.style.size * scaleFactor,
                adaptLightBackground,
            });
            out.push(createLabel(`$${shape.formulaId}$`, applyMatrix(matrix, [0, 0]), undefined, pen));
            break;
        }

        case "text": {
            const scaleFactor = matrixScale(matrix);
            const pen = manimColorToPen(shape.style.color, effOpacity * effDraw, {
                fontSize: shape.style.size * scaleFactor,
                adaptLightBackground,
            });
            out.push(createLabel(shape.value, applyMatrix(matrix, [0, 0]), undefined, pen));
            break;
        }
    }
}

export function toAsyScene(drawing: Drawing, options: ToAsySceneOptions = {}): AsyScene {
    const adaptLightBackground = options.adaptLightBackground ?? false;
    const elements: SceneElement[] = [];
    for (const node of drawing.nodes) {
        flattenNode(node, IDENTITY_MATRIX, 1, 1, elements, adaptLightBackground);
    }
    return {
        elements,
        meta: { source: "authored" },
    };
}
