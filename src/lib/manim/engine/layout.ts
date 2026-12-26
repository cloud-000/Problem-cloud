import type { Resources } from "./drawing";
import { axesPoint, group } from "./geometry";
import { parsePath } from "./morph";
import { sampleTime } from "./reactive";
import type { Mobject, Point } from "./scene";

export interface BBox {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly width: number;
    readonly height: number;
    readonly center: Point;
}

export type Direction = "above" | "below" | "left" | "right" | "ul" | "ur" | "dl" | "dr";

export interface StackOptions {
    readonly gap?: number;
    readonly align?: "left" | "center" | "right";
    readonly at?: Point;
    readonly resources?: Resources;
}

export interface RowOptions {
    readonly gap?: number;
    readonly align?: "top" | "center" | "bottom";
    readonly at?: Point;
    readonly resources?: Resources;
}

export interface GridLayoutOptions {
    readonly columns: number;
    readonly rowGap?: number;
    readonly colGap?: number;
    readonly alignX?: "left" | "center" | "right";
    readonly alignY?: "top" | "center" | "bottom";
    readonly at?: Point;
    readonly resources?: Resources;
}

const DEFAULT_BUFF = 0.28;
const TALL_TEX_RE =
    /\\(?:frac|dfrac|tfrac|cfrac|sum|prod|int|iint|iiint|oint|lim|binom|begin\{(?:matrix|pmatrix|bmatrix|vmatrix|cases|aligned|array))/;

function makeBBox(minX: number, minY: number, maxX: number, maxY: number): BBox {
    return {
        minX,
        minY,
        maxX,
        maxY,
        width: maxX - minX,
        height: maxY - minY,
        center: [(minX + maxX) / 2, (minY + maxY) / 2],
    };
}

function shiftBBox(box: BBox, [dx, dy]: Point): BBox {
    return makeBBox(box.minX + dx, box.minY + dy, box.maxX + dx, box.maxY + dy);
}

function alignBox(at: Point, width: number, height: number, align: "start" | "middle" | "end"): BBox {
    const [ax, ay] = at;
    const minX = align === "start" ? ax : align === "end" ? ax - width : ax - width / 2;
    return makeBBox(minX, ay - height / 2, minX + width, ay + height / 2);
}

function measureText(value: string, size: number, align: "start" | "middle" | "end", at: Point): BBox {
    const lines = value.split("\n");
    let maxLen = 0;
    for (const line of lines) {
        if (line.length > maxLen) maxLen = line.length;
    }
    const width = 0.55 * size * maxLen;
    const height = size * Math.max(1, lines.length);
    return alignBox(at, width, height, align);
}

function readBraceGroup(src: string, start: number): [string, number] {
    let i = start;
    while (i < src.length && /\s/.test(src[i]!)) i++;
    if (i >= src.length) return ["", i];
    if (src[i] !== "{") {
        if (src[i] === "\\") {
            const m = /^\\(?:[a-zA-Z]+|.)/.exec(src.slice(i));
            if (m) return [m[0], i + m[0].length];
        }
        return [src[i]!, i + 1];
    }
    let depth = 0;
    const bodyStart = i + 1;
    for (; i < src.length; i++) {
        const ch = src[i]!;
        if (ch === "\\" && i + 1 < src.length) {
            i++;
            continue;
        }
        if (ch === "{") depth++;
        else if (ch === "}") {
            depth--;
            if (depth === 0) return [src.slice(bodyStart, i), i + 1];
        }
    }
    return [src.slice(bodyStart), src.length];
}

const WIDE_TEX_RE = /^(?:Long(?:right|left|leftright)arrow|long(?:right|left|leftright)arrow|implies|impliedby|iff|qquad)$/;
const MED_TEX_RE = /^(?:(?:right|left|leftright|Right|Left|Leftright)arrow|to|mapsto|quad|approx|equiv|propto|simeq|cong)$/;
const WRAP_TEX_RE =
    /^(?:math(?:rm|bf|it|sf|tt|cal|bb|frak)|text(?:bf|it|rm)?|operatorname|vec|hat|bar|tilde|ddot|dot|overline|underline|widehat|widetilde|boxed)$/;
const ZERO_TEX_RE = /^(?:left|right|[bB]igg?|(?:display|text|script)style|(?:no)?limits)$/;
const OP_TEX_RE = /^(?:sin|cos|tan|log|lim|max|min|exp|det|ln)$/;
const SPACE_TEX: Record<string, number> = { ",": 0.25, ";": 0.35, ":": 0.3, "!": -0.15, " ": 0.45 };

function estimateTexGlyphUnits(tex: string): number {
    let units = 0;
    let i = 0;
    while (i < tex.length) {
        const ch = tex[i]!;
        if (/\s/.test(ch) || ch === "{" || ch === "}") {
            i++;
            continue;
        }
        if (ch === "^" || ch === "_") {
            const [arg, next] = readBraceGroup(tex, i + 1);
            units += estimateTexGlyphUnits(arg) * 0.72;
            i = next;
            continue;
        }
        if (ch === "\\") {
            i++;
            if (i >= tex.length) break;
            const nextCh = tex[i]!;
            if (!/[a-zA-Z]/.test(nextCh)) {
                units += SPACE_TEX[nextCh] ?? 0.65;
                i++;
                continue;
            }
            let end = i;
            while (end < tex.length && /[a-zA-Z]/.test(tex[end]!)) end++;
            const cmd = tex.slice(i, end);
            i = end;

            if (/^[dtc]?frac$|^binom$/.test(cmd)) {
                const [num, a1] = readBraceGroup(tex, i);
                const [den, a2] = readBraceGroup(tex, a1);
                units += Math.max(estimateTexGlyphUnits(num), estimateTexGlyphUnits(den)) + 0.35;
                i = a2;
            } else if (cmd === "sqrt") {
                if (tex[i] === "[") {
                    const close = tex.indexOf("]", i);
                    if (close !== -1) i = close + 1;
                }
                const [rad, next] = readBraceGroup(tex, i);
                units += estimateTexGlyphUnits(rad) + 0.85;
                i = next;
            } else if (cmd === "begin" || cmd === "end" || cmd === "color" || cmd === "textcolor") {
                i = readBraceGroup(tex, i)[1];
            } else if (WRAP_TEX_RE.test(cmd)) {
                const [inner, next] = readBraceGroup(tex, i);
                units += estimateTexGlyphUnits(inner);
                i = next;
            } else if (!ZERO_TEX_RE.test(cmd)) {
                units += WIDE_TEX_RE.test(cmd)
                    ? 2.1
                    : MED_TEX_RE.test(cmd)
                      ? 1.35
                      : OP_TEX_RE.test(cmd)
                        ? cmd.length * 0.92 + 0.15
                        : 1.05;
            }
            continue;
        }
        units += "=+-<>".includes(ch) ? 1.15 : "()[]|,.'".includes(ch) ? 0.52 : 0.92;
        i++;
    }
    return units;
}

function measureEquation(
    value: string,
    size: number,
    align: "start" | "middle" | "end",
    at: Point,
    resources?: Resources,
): BBox {
    const formula = resources?.[value];
    if (formula) {
        const width = (formula.box[2] * size) / 1000;
        const height = (formula.box[3] * size) / 1000;
        return alignBox(at, width, height, align);
    }
    const units = estimateTexGlyphUnits(value);
    const width = Math.max(0.25 * size, units * 0.58 * size);
    const isTall = TALL_TEX_RE.test(value);
    const height = (isTall ? 1.85 : 1.05) * size;
    return alignBox(at, width, height, align);
}

function boundsFromPoints(points: readonly Point[]): [number, number, number, number] | undefined {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let found = false;
    for (const [x, y] of points) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        found = true;
    }
    return found ? [minX, minY, maxX, maxY] : undefined;
}

export function bounds(object: Mobject, resources?: Resources): BBox {
    let at: Point = object.at;
    if (object.dynamicAt) {
        try {
            at = object.dynamicAt();
        } catch {
            // Fall back to static anchor if dynamic callback throws outside sample context
        }
    }
    const [ax, ay] = at;
    const g = object.geometry;

    switch (g.kind) {
        case "path": {
            const pad = g.style.stroke !== "none" ? g.style.strokeWidth / 2 : 0;
            const pts: Point[] = [];
            for (const sp of parsePath(g.path)) pts.push(...sp.points);
            const ext = boundsFromPoints(pts);
            return ext
                ? makeBBox(ax + ext[0] - pad, ay + ext[1] - pad, ax + ext[2] + pad, ay + ext[3] + pad)
                : makeBBox(ax, ay, ax, ay);
        }

        case "dynamic-path": {
            const pad = g.style.stroke !== "none" ? g.style.strokeWidth / 2 : 0;
            const pts: Point[] = [];
            try {
                for (const sp of parsePath(g.build(sampleTime()))) pts.push(...sp.points);
            } catch {
                pts.length = 0;
            }
            const ext = boundsFromPoints(pts);
            return ext
                ? makeBBox(ax + ext[0] - pad, ay + ext[1] - pad, ax + ext[2] + pad, ay + ext[3] + pad)
                : makeBBox(ax, ay, ax, ay);
        }

        case "curve": {
            const pad = g.style.stroke !== "none" ? g.style.strokeWidth / 2 : 0;
            const [dMin, dMax] = g.domain;
            const t = sampleTime();
            const pts: Point[] = [];
            try {
                for (let i = 0; i <= 64; i++) {
                    pts.push(g.point(i === 64 ? dMax : dMin + ((dMax - dMin) * i) / 64, t));
                }
            } catch {
                pts.length = 0;
            }
            const ext = boundsFromPoints(pts);
            if (g.clip) {
                const [hw, hh] = [g.clip[0] / 2, g.clip[1] / 2];
                if (!ext) return makeBBox(ax - hw, ay - hh, ax + hw, ay + hh);
                const cMinX = Math.max(-hw, ext[0] - pad);
                const cMaxX = Math.min(hw, ext[2] + pad);
                const cMinY = Math.max(-hh, ext[1] - pad);
                const cMaxY = Math.min(hh, ext[3] + pad);
                return makeBBox(
                    ax + (cMinX <= cMaxX ? cMinX : -hw),
                    ay + (cMinY <= cMaxY ? cMinY : -hh),
                    ax + (cMinX <= cMaxX ? cMaxX : hw),
                    ay + (cMinY <= cMaxY ? cMaxY : hh),
                );
            }
            return ext
                ? makeBBox(ax + ext[0] - pad, ay + ext[1] - pad, ax + ext[2] + pad, ay + ext[3] + pad)
                : makeBBox(ax, ay, ax, ay);
        }

        case "axes": {
            const lp = g.labels ? 0.42 : 0;
            const bp = g.labels ? 0.36 : 0;
            return makeBBox(ax - g.width / 2 - lp, ay - g.height / 2 - bp, ax + g.width / 2, ay + g.height / 2);
        }

        case "text":
            return measureText(g.value, g.style.size, g.style.align, at);

        case "dynamicText": {
            let value = "";
            try {
                value = g.compute(sampleTime());
            } catch {
                value = "";
            }
            return measureText(value, g.style.size, g.style.align, at);
        }

        case "equation":
            return measureEquation(g.value, g.style.size, g.style.align, at, resources);

        case "group": {
            if (!g.children.length) return makeBBox(ax, ay, ax, ay);
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const child of g.children) {
                const b = bounds(child, resources);
                if (b.minX < minX) minX = b.minX;
                if (b.minY < minY) minY = b.minY;
                if (b.maxX > maxX) maxX = b.maxX;
                if (b.maxY > maxY) maxY = b.maxY;
            }
            return makeBBox(ax + minX, ay + minY, ax + maxX, ay + maxY);
        }

        case "derived": {
            try {
                return shiftBBox(bounds(g.compute(sampleTime()), resources), at);
            } catch {
                return makeBBox(ax, ay, ax, ay);
            }
        }
    }
}

export function shift<T extends Mobject>(object: T, delta: Point): T {
    if (object.dynamicAt) {
        const prev = object.dynamicAt;
        return {
            ...object,
            dynamicAt: () => {
                const p = prev();
                return [p[0] + delta[0], p[1] + delta[1]];
            },
        };
    }
    const at: Point = [object.at[0] + delta[0], object.at[1] + delta[1]];
    if (object.geometry.kind === "axes") {
        const geometry = object.geometry;
        return {
            ...object,
            at,
            point(xValue: number, yValue: number): Point {
                const [lx, ly] = axesPoint(geometry, xValue, yValue);
                return [at[0] + lx, at[1] + ly];
            },
        };
    }
    return { ...object, at };
}

export function placeAt<T extends Mobject>(object: T, center: Point, resources?: Resources): T {
    const b = bounds(object, resources);
    return shift(object, [center[0] - b.center[0], center[1] - b.center[1]]);
}

function targetBBox(target: Mobject | Point | BBox, resources?: Resources): BBox {
    if (Array.isArray(target)) return makeBBox(target[0], target[1], target[0], target[1]);
    if ("geometry" in target) return bounds(target, resources);
    return target as BBox;
}

const DIR_VEC: Record<Direction, readonly [number, number]> = {
    above: [0, 1],
    below: [0, -1],
    left: [-1, 0],
    right: [1, 0],
    ul: [-1, 1],
    ur: [1, 1],
    dl: [-1, -1],
    dr: [1, -1],
};

export function nextTo<T extends Mobject>(
    subject: T,
    target: Mobject | Point | BBox,
    direction: Direction = "below",
    buff = DEFAULT_BUFF,
    resources?: Resources,
): T {
    const sb = bounds(subject, resources);
    const tb = targetBBox(target, resources);
    const [sx, sy] = DIR_VEC[direction];
    const cx = sx === 0 ? tb.center[0] : (sx > 0 ? tb.maxX : tb.minX) + sx * (buff + sb.width / 2);
    const cy = sy === 0 ? tb.center[1] : (sy > 0 ? tb.maxY : tb.minY) + sy * (buff + sb.height / 2);
    return shift(subject, [cx - sb.center[0], cy - sb.center[1]]);
}

export const above = <T extends Mobject>(
    subject: T,
    target: Mobject | Point | BBox,
    buff = DEFAULT_BUFF,
    resources?: Resources,
): T => nextTo(subject, target, "above", buff, resources);
export const below = <T extends Mobject>(
    subject: T,
    target: Mobject | Point | BBox,
    buff = DEFAULT_BUFF,
    resources?: Resources,
): T => nextTo(subject, target, "below", buff, resources);
export const leftOf = <T extends Mobject>(
    subject: T,
    target: Mobject | Point | BBox,
    buff = DEFAULT_BUFF,
    resources?: Resources,
): T => nextTo(subject, target, "left", buff, resources);
export const rightOf = <T extends Mobject>(
    subject: T,
    target: Mobject | Point | BBox,
    buff = DEFAULT_BUFF,
    resources?: Resources,
): T => nextTo(subject, target, "right", buff, resources);

export function stack(items: readonly Mobject[], options: StackOptions = {}): Mobject {
    const { gap = DEFAULT_BUFF, align = "center", at = [0, 0] as const, resources } = options;
    if (!items.length) return group([], at);
    const boxes = items.map((item) => bounds(item, resources));
    const totalH = boxes.reduce((s, b) => s + b.height, gap * (items.length - 1));
    const maxW = Math.max(...boxes.map((b) => b.width));
    let y = totalH / 2;
    const placed = items.map((item, i) => {
        const b = boxes[i]!;
        const tx = align === "left" ? -maxW / 2 + b.width / 2 : align === "right" ? maxW / 2 - b.width / 2 : 0;
        const out = shift(item, [tx - b.center[0], y - b.height / 2 - b.center[1]]);
        y -= b.height + gap;
        return out;
    });
    return group(placed, at);
}

export function row(items: readonly Mobject[], options: RowOptions = {}): Mobject {
    const { gap = DEFAULT_BUFF, align = "center", at = [0, 0] as const, resources } = options;
    if (!items.length) return group([], at);
    const boxes = items.map((item) => bounds(item, resources));
    const totalW = boxes.reduce((s, b) => s + b.width, gap * (items.length - 1));
    const maxH = Math.max(...boxes.map((b) => b.height));
    let x = -totalW / 2;
    const placed = items.map((item, i) => {
        const b = boxes[i]!;
        const ty = align === "top" ? maxH / 2 - b.height / 2 : align === "bottom" ? -maxH / 2 + b.height / 2 : 0;
        const out = shift(item, [x + b.width / 2 - b.center[0], ty - b.center[1]]);
        x += b.width + gap;
        return out;
    });
    return group(placed, at);
}

export function gridLayout(items: readonly Mobject[], options: GridLayoutOptions): Mobject {
    const {
        columns,
        rowGap = 0.32,
        colGap = 0.36,
        alignX = "center",
        alignY = "center",
        at = [0, 0] as const,
        resources,
    } = options;
    if (!Number.isInteger(columns) || columns < 1) throw new RangeError("columns must be >= 1");
    if (!items.length) return group([], at);

    const usedCols = Math.min(columns, items.length);
    const rows = Math.ceil(items.length / columns);
    const boxes = items.map((item) => bounds(item, resources));
    const colW = new Array<number>(usedCols).fill(0);
    const rowH = new Array<number>(rows).fill(0);
    boxes.forEach((b, i) => {
        const r = Math.floor(i / columns);
        const c = i % columns;
        if (b.width > colW[c]!) colW[c] = b.width;
        if (b.height > rowH[r]!) rowH[r] = b.height;
    });

    let cx = -colW.reduce((s, w) => s + w, colGap * (usedCols - 1)) / 2;
    const colLeft = colW.map((w) => {
        const left = cx;
        cx += w + colGap;
        return left;
    });
    let cy = rowH.reduce((s, h) => s + h, rowGap * (rows - 1)) / 2;
    const rowTop = rowH.map((h) => {
        const top = cy;
        cy -= h + rowGap;
        return top;
    });

    return group(
        items.map((item, i) => {
            const r = Math.floor(i / columns);
            const c = i % columns;
            const b = boxes[i]!;
            const tx =
                colLeft[c]! +
                (alignX === "left" ? b.width / 2 : alignX === "right" ? colW[c]! - b.width / 2 : colW[c]! / 2);
            const ty =
                rowTop[r]! -
                (alignY === "top" ? b.height / 2 : alignY === "bottom" ? rowH[r]! - b.height / 2 : rowH[r]! / 2);
            return shift(item, [tx - b.center[0], ty - b.center[1]]);
        }),
        at,
    );
}
