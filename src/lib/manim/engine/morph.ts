import type { Point } from "./scene";

export interface Subpath {
    readonly points: readonly Point[];
    readonly closed: boolean;
}

const COMMAND_RE = /[a-zA-Z]/;
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;

function formatNumber(value: number): string {
    return String(Number(value.toFixed(6)));
}

function sampleQuad(p0: Point, p1: Point, p2: Point, steps = 24): Point[] {
    const out: Point[] = [];
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        out.push([
            u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
            u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
        ]);
    }
    return out;
}

function sampleCubic(p0: Point, p1: Point, p2: Point, p3: Point, steps = 32): Point[] {
    const out: Point[] = [];
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        const u2 = u * u;
        const t2 = t * t;
        out.push([
            u2 * u * p0[0] + 3 * u2 * t * p1[0] + 3 * u * t2 * p2[0] + t2 * t * p3[0],
            u2 * u * p0[1] + 3 * u2 * t * p1[1] + 3 * u * t2 * p2[1] + t2 * t * p3[1],
        ]);
    }
    return out;
}

function vectorAngle(ux: number, uy: number, vx: number, vy: number): number {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (len === 0) return 0;
    const cos = Math.max(-1, Math.min(1, dot / len));
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    return sign * Math.acos(cos);
}

// W3C SVG 1.1 F.6.5 & F.6.6 elliptical arc conversion to center parameterization.
function sampleArc(
    p0: Point,
    rxIn: number,
    ryIn: number,
    xAxisRotationDeg: number,
    largeArcFlag: number,
    sweepFlag: number,
    p1: Point,
): Point[] {
    const [x1, y1] = p0;
    const [x2, y2] = p1;
    if (x1 === x2 && y1 === y2) return [];
    let rx = Math.abs(rxIn);
    let ry = Math.abs(ryIn);
    if (rx < 1e-10 || ry < 1e-10) return [[x2, y2]];

    const phi = (xAxisRotationDeg * Math.PI) / 180;
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);

    const dx = (x1 - x2) / 2;
    const dy = (y1 - y2) / 2;
    const x1p = cosPhi * dx + sinPhi * dy;
    const y1p = -sinPhi * dx + cosPhi * dy;

    const rx2 = rx * rx;
    const ry2 = ry * ry;
    const x1p2 = x1p * x1p;
    const y1p2 = y1p * y1p;

    const lambda = x1p2 / rx2 + y1p2 / ry2;
    if (lambda > 1) {
        const factor = Math.sqrt(lambda);
        rx *= factor;
        ry *= factor;
    }

    const rxSq = rx * rx;
    const rySq = ry * ry;
    const num = Math.max(0, rxSq * rySq - rxSq * y1p2 - rySq * x1p2);
    const den = rxSq * y1p2 + rySq * x1p2;
    const factor = den === 0 ? 0 : Math.sqrt(num / den) * (largeArcFlag === sweepFlag ? -1 : 1);
    const cxp = factor * ((rx * y1p) / ry);
    const cyp = factor * (-(ry * x1p) / rx);

    const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
    const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

    const ux = (x1p - cxp) / rx;
    const uy = (y1p - cyp) / ry;
    const vx = (-x1p - cxp) / rx;
    const vy = (-y1p - cyp) / ry;

    const theta1 = vectorAngle(1, 0, ux, uy);
    let deltaTheta = vectorAngle(ux, uy, vx, vy);
    if (!sweepFlag && deltaTheta > 0) deltaTheta -= 2 * Math.PI;
    else if (sweepFlag && deltaTheta < 0) deltaTheta += 2 * Math.PI;

    const steps = Math.max(16, Math.ceil((Math.abs(deltaTheta) / (Math.PI / 2)) * 16));
    const out: Point[] = [];
    for (let i = 1; i <= steps; i++) {
        const theta = theta1 + (deltaTheta * i) / steps;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const x = cosPhi * rx * cosT - sinPhi * ry * sinT + cx;
        const y = sinPhi * rx * cosT + cosPhi * ry * sinT + cy;
        out.push([x, y]);
    }
    return out;
}

export function parsePath(d: string): Subpath[] {
    const subpaths: Subpath[] = [];
    let index = 0;
    const length = d.length;

    function skipSeparators() {
        while (index < length && /[\s,]/.test(d[index]!)) index++;
    }

    function hasNumber(): boolean {
        skipSeparators();
        if (index >= length) return false;
        return NUMBER_RE.test(d.slice(index));
    }

    function readNumber(): number {
        skipSeparators();
        const match = NUMBER_RE.exec(d.slice(index));
        if (!match) throw new Error(`Invalid SVG path number near index ${index} in ${JSON.stringify(d)}`);
        index += match[0].length;
        return Number(match[0]);
    }

    function readFlag(): number {
        skipSeparators();
        const ch = d[index];
        if (ch !== "0" && ch !== "1") {
            throw new Error(`Invalid SVG arc flag near index ${index} in ${JSON.stringify(d)}`);
        }
        index++;
        return ch === "1" ? 1 : 0;
    }

    let currentPoints: Point[] | undefined;
    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;
    let lastCubicCtrl: Point | undefined;
    let lastQuadCtrl: Point | undefined;
    let cmd = "";

    function flush(closed: boolean) {
        if (currentPoints && currentPoints.length > 0) {
            subpaths.push({ points: currentPoints, closed });
        }
        currentPoints = undefined;
    }

    while (index < length) {
        skipSeparators();
        if (index >= length) break;
        const ch = d[index]!;
        if (COMMAND_RE.test(ch)) {
            cmd = ch;
            index++;
        } else if (!cmd) {
            throw new Error(`Expected SVG path command at index ${index}`);
        }

        const relative = cmd === cmd.toLowerCase();
        const upper = cmd.toUpperCase();

        if (upper === "Z") {
            if (currentPoints) {
                const last = currentPoints[currentPoints.length - 1]!;
                if (last[0] !== sx || last[1] !== sy) currentPoints.push([sx, sy]);
                flush(true);
            }
            cx = sx;
            cy = sy;
            lastCubicCtrl = undefined;
            lastQuadCtrl = undefined;
            cmd = "";
            continue;
        }

        if (upper === "M") {
            flush(false);
            let first = true;
            while (hasNumber()) {
                const nx = readNumber() + (relative ? cx : 0);
                const ny = readNumber() + (relative ? cy : 0);
                if (first) {
                    currentPoints = [[nx, ny]];
                    sx = nx;
                    sy = ny;
                    first = false;
                } else {
                    currentPoints!.push([nx, ny]);
                }
                cx = nx;
                cy = ny;
            }
            lastCubicCtrl = undefined;
            lastQuadCtrl = undefined;
            cmd = relative ? "l" : "L";
            continue;
        }

        if (!currentPoints) {
            currentPoints = [[cx, cy]];
            sx = cx;
            sy = cy;
        }

        if (upper === "L") {
            while (hasNumber()) {
                cx = readNumber() + (relative ? cx : 0);
                cy = readNumber() + (relative ? cy : 0);
                currentPoints.push([cx, cy]);
            }
            lastCubicCtrl = undefined;
            lastQuadCtrl = undefined;
        } else if (upper === "H") {
            while (hasNumber()) {
                cx = readNumber() + (relative ? cx : 0);
                currentPoints.push([cx, cy]);
            }
            lastCubicCtrl = undefined;
            lastQuadCtrl = undefined;
        } else if (upper === "V") {
            while (hasNumber()) {
                cy = readNumber() + (relative ? cy : 0);
                currentPoints.push([cx, cy]);
            }
            lastCubicCtrl = undefined;
            lastQuadCtrl = undefined;
        } else if (upper === "C") {
            while (hasNumber()) {
                const x1 = readNumber() + (relative ? cx : 0);
                const y1 = readNumber() + (relative ? cy : 0);
                const x2 = readNumber() + (relative ? cx : 0);
                const y2 = readNumber() + (relative ? cy : 0);
                const x = readNumber() + (relative ? cx : 0);
                const y = readNumber() + (relative ? cy : 0);
                currentPoints.push(...sampleCubic([cx, cy], [x1, y1], [x2, y2], [x, y]));
                lastCubicCtrl = [x2, y2];
                lastQuadCtrl = undefined;
                cx = x;
                cy = y;
            }
        } else if (upper === "S") {
            while (hasNumber()) {
                const x1 = lastCubicCtrl ? 2 * cx - lastCubicCtrl[0] : cx;
                const y1 = lastCubicCtrl ? 2 * cy - lastCubicCtrl[1] : cy;
                const x2 = readNumber() + (relative ? cx : 0);
                const y2 = readNumber() + (relative ? cy : 0);
                const x = readNumber() + (relative ? cx : 0);
                const y = readNumber() + (relative ? cy : 0);
                currentPoints.push(...sampleCubic([cx, cy], [x1, y1], [x2, y2], [x, y]));
                lastCubicCtrl = [x2, y2];
                lastQuadCtrl = undefined;
                cx = x;
                cy = y;
            }
        } else if (upper === "Q") {
            while (hasNumber()) {
                const x1 = readNumber() + (relative ? cx : 0);
                const y1 = readNumber() + (relative ? cy : 0);
                const x = readNumber() + (relative ? cx : 0);
                const y = readNumber() + (relative ? cy : 0);
                currentPoints.push(...sampleQuad([cx, cy], [x1, y1], [x, y]));
                lastQuadCtrl = [x1, y1];
                lastCubicCtrl = undefined;
                cx = x;
                cy = y;
            }
        } else if (upper === "T") {
            while (hasNumber()) {
                const x1 = lastQuadCtrl ? 2 * cx - lastQuadCtrl[0] : cx;
                const y1 = lastQuadCtrl ? 2 * cy - lastQuadCtrl[1] : cy;
                const x = readNumber() + (relative ? cx : 0);
                const y = readNumber() + (relative ? cy : 0);
                currentPoints.push(...sampleQuad([cx, cy], [x1, y1], [x, y]));
                lastQuadCtrl = [x1, y1];
                lastCubicCtrl = undefined;
                cx = x;
                cy = y;
            }
        } else if (upper === "A") {
            while (hasNumber()) {
                const rx = readNumber();
                const ry = readNumber();
                const rotation = readNumber();
                const largeArc = readFlag();
                const sweep = readFlag();
                const x = readNumber() + (relative ? cx : 0);
                const y = readNumber() + (relative ? cy : 0);
                currentPoints.push(...sampleArc([cx, cy], rx, ry, rotation, largeArc, sweep, [x, y]));
                lastCubicCtrl = undefined;
                lastQuadCtrl = undefined;
                cx = x;
                cy = y;
            }
        } else {
            throw new Error(`Unsupported SVG path command "${cmd}"`);
        }
    }

    flush(false);
    return subpaths;
}

export function resampleSubpath(subpath: Subpath, sampleCount = 128): Subpath {
    const pts = subpath.points;
    if (pts.length === 0) {
        return { points: Array.from({ length: sampleCount }, (): Point => [0, 0]), closed: subpath.closed };
    }
    if (pts.length === 1) {
        const p: Point = [pts[0]![0], pts[0]![1]];
        return { points: Array.from({ length: sampleCount }, (): Point => [p[0], p[1]]), closed: subpath.closed };
    }

    const cumulative = new Float64Array(pts.length);
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
        total += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
        cumulative[i] = total;
    }

    if (total < 1e-12) {
        const p: Point = [pts[0]![0], pts[0]![1]];
        return { points: Array.from({ length: sampleCount }, (): Point => [p[0], p[1]]), closed: subpath.closed };
    }

    const resampled: Point[] = [];
    let seg = 0;
    for (let i = 0; i < sampleCount; i++) {
        const target = (total * i) / (sampleCount - 1);
        while (seg < pts.length - 2 && cumulative[seg + 1]! < target) seg++;
        const startDist = cumulative[seg]!;
        const endDist = cumulative[seg + 1]!;
        const span = endDist - startDist;
        const t = span > 1e-12 ? Math.max(0, Math.min(1, (target - startDist) / span)) : 0;
        const a = pts[seg]!;
        const b = pts[seg + 1]!;
        resampled.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    return { points: resampled, closed: subpath.closed };
}

function signedArea(points: readonly Point[]): number {
    let area = 0;
    for (let i = 0; i < points.length - 1; i++) {
        const a = points[i]!;
        const b = points[i + 1]!;
        area += a[0] * b[1] - b[0] * a[1];
    }
    return area / 2;
}

function alignClosedPair(from: Subpath, to: Subpath): Subpath {
    if (!from.closed || !to.closed || from.points.length !== to.points.length || to.points.length < 4) {
        return to;
    }
    const n = to.points.length;
    const loopLen = n - 1;
    let candidates = to.points.slice(0, loopLen);
    const areaFrom = signedArea(from.points);
    const areaTo = signedArea(to.points);
    if (Math.abs(areaFrom) > 1e-9 && Math.abs(areaTo) > 1e-9 && areaFrom * areaTo < 0) {
        candidates = [...candidates].reverse();
    }

    let bestShift = 0;
    let bestCost = Infinity;
    for (let shift = 0; shift < loopLen; shift++) {
        let cost = 0;
        for (let i = 0; i < loopLen; i++) {
            const a = from.points[i]!;
            const b = candidates[(i + shift) % loopLen]!;
            const dx = a[0] - b[0];
            const dy = a[1] - b[1];
            cost += dx * dx + dy * dy;
            if (cost >= bestCost) break;
        }
        if (cost < bestCost) {
            bestCost = cost;
            bestShift = shift;
        }
    }

    const aligned: Point[] = [];
    for (let i = 0; i < loopLen; i++) {
        aligned.push(candidates[(i + bestShift) % loopLen]!);
    }
    aligned.push(aligned[0]!);
    return { points: aligned, closed: true };
}

export function alignSubpaths(
    fromPath: string,
    toPath: string,
    sampleCount = 128,
): { readonly from: readonly Subpath[]; readonly to: readonly Subpath[] } {
    const empty: Subpath = { points: [[0, 0]], closed: false };
    const rawFrom = parsePath(fromPath);
    const rawTo = parsePath(toPath);
    const sampledFrom = (rawFrom.length > 0 ? rawFrom : [empty]).map((sp) => resampleSubpath(sp, sampleCount));
    const sampledTo = (rawTo.length > 0 ? rawTo : [empty]).map((sp) => resampleSubpath(sp, sampleCount));

    const count = Math.max(sampledFrom.length, sampledTo.length);
    const matchedFrom: Subpath[] = [];
    const matchedTo: Subpath[] = [];
    for (let i = 0; i < count; i++) {
        const a = sampledFrom[i % sampledFrom.length]!;
        const b = sampledTo[i % sampledTo.length]!;
        matchedFrom.push(a);
        matchedTo.push(alignClosedPair(a, b));
    }
    return { from: matchedFrom, to: matchedTo };
}

export function interpolateSubpaths(
    from: readonly Subpath[],
    to: readonly Subpath[],
    progress: number,
): Subpath[] {
    const out: Subpath[] = [];
    for (let s = 0; s < from.length; s++) {
        const a = from[s]!;
        const b = to[s]!;
        const points: Point[] = [];
        for (let i = 0; i < a.points.length; i++) {
            const pa = a.points[i]!;
            const pb = b.points[i]!;
            points.push([pa[0] + (pb[0] - pa[0]) * progress, pa[1] + (pb[1] - pa[1]) * progress]);
        }
        out.push({ points, closed: progress < 0.5 ? a.closed : b.closed });
    }
    return out;
}

export function subpathsToSvgPath(subpaths: readonly Subpath[]): string {
    const parts: string[] = [];
    for (const subpath of subpaths) {
        if (subpath.points.length === 0) continue;
        const [first, ...rest] = subpath.points;
        let segment = `M${formatNumber(first![0])} ${formatNumber(first![1])}`;
        for (const point of rest) {
            segment += `L${formatNumber(point[0])} ${formatNumber(point[1])}`;
        }
        if (subpath.closed) segment += "Z";
        parts.push(segment);
    }
    return parts.join("");
}
