import {
    add,
    angleArc,
    arc,
    beat,
    circle,
    dashedLine,
    delay,
    dot,
    draggable,
    draw,
    dynamicPath,
    easeOutCubic,
    equation,
    fadeIn,
    fadeOut,
    fadeTo,
    group,
    hold,
    indicate,
    line,
    locusTrail,
    moveTo,
    panTo,
    parallel,
    param,
    polygon,
    popIn,
    reflectPoint,
    remove,
    resetCamera,
    rightAngle,
    sampleTime,
    scene,
    sequence,
    smoother,
    stagger,
    tickMarks,
    tween,
    write,
    type Clip,
    type ManimScene,
    type Mobject,
    type Param,
    type Point,
} from "#lib/manim/index.js";

// ============================================================================
// Pure 3Blue1Brown Blackboard Palette (Zero cards, zero boxes, zero HUD chrome)
// ============================================================================
const BG = "#0b0f17";
const INK = "#edf2fc";
const CIRCLE_STROKE = "#5b84bd";
const CIRCLE_LABEL = "#7da5db";
const CYAN = "#67d5ff";
const CORAL = "#ff766b";
const PROBE_CORAL = "#ff857b";
const GOLD = "#ffd27d";
const MINT = "#71e0bd";
const LAVENDER = "#c4b5fd";
const EXT_SIDE = "rgba(233, 238, 248, 0.38)";
const EXT_ALT = "rgba(103, 213, 255, 0.58)";
const GHOST_ALT = "rgba(103, 213, 255, 0.34)";
const PROBE_GUIDE = "rgba(148, 163, 184, 0.42)";

const O: Point = [0, 0];
const R = 2.75;
const DEG = Math.PI / 180;
const MIN_VERTEX_SEP = 18;

function normDeg(deg: number): number {
    return ((deg % 360) + 360) % 360;
}

function signedAngDiff(a: number, b: number): number {
    return (((a - b) % 360) + 540) % 360 - 180;
}

function clampAngleWithClearance(rawDeg: number, other1: number, other2: number, minSep = MIN_VERTEX_SEP): number {
    const target = normDeg(rawDeg);
    const o1 = normDeg(other1);
    const o2 = normDeg(other2);
    const isValid = (deg: number) =>
        Math.abs(signedAngDiff(deg, o1)) >= minSep - 1e-6 &&
        Math.abs(signedAngDiff(deg, o2)) >= minSep - 1e-6;

    if (isValid(target)) return target;

    const candidates = [
        normDeg(o1 - minSep),
        normDeg(o1 + minSep),
        normDeg(o2 - minSep),
        normDeg(o2 + minSep),
    ].filter(isValid);

    if (candidates.length === 0) return target;
    let best = candidates[0]!;
    let bestDist = Math.abs(signedAngDiff(best, target));
    for (let i = 1; i < candidates.length; i++) {
        const d = Math.abs(signedAngDiff(candidates[i]!, target));
        if (d < bestDist) {
            best = candidates[i]!;
            bestDist = d;
        }
    }
    return best;
}

function makeCircleDragHandler(
    selfParam: Param<number>,
    otherA: Param<number>,
    otherB: Param<number>,
) {
    return (
        pt: Point,
        { set, get }: { set<T extends number>(p: Param<T>, v: T): void; get<T extends number>(p: Param<T>): T },
    ) => {
        const raw = (Math.atan2(pt[1] - O[1], pt[0] - O[0]) * 180) / Math.PI;
        const clamped = clampAngleWithClearance(raw, get(otherA), get(otherB));
        set(selfParam, clamped);
    };
}

function onCircle(deg: number, radius = R): Point {
    const rad = deg * DEG;
    return [O[0] + radius * Math.cos(rad), O[1] + radius * Math.sin(rad)];
}

function dist(a: Point, b: Point): number {
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function unitVec(from: Point, to: Point): Point {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const len = Math.hypot(dx, dy);
    if (len <= 1e-9) return [1, 0];
    return [dx / len, dy / len];
}

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
}

function projectPointOntoLine(p: Point, a: Point, b: Point): Point {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const denom = dx * dx + dy * dy;
    if (denom <= 1e-12) return a;
    const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / denom;
    return [a[0] + t * dx, a[1] + t * dy];
}

function nearestSegmentEndpoint(p: Point, q: Point, x: Point): Point {
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const denom = dx * dx + dy * dy;
    if (denom <= 1e-12) return x;
    const t = ((x[0] - p[0]) * dx + (x[1] - p[1]) * dy) / denom;
    if (t < 0) return p;
    if (t > 1) return q;
    return x;
}

function distPointToSegment(p: Point, a: Point, b: Point): number {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const denom = dx * dx + dy * dy;
    if (denom <= 1e-12) return dist(p, a);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / denom));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function nudgeAway(pos: Point, origin: Point, obstacles: readonly Point[], minDist: number): Point {
    let [x, y] = pos;
    for (let pass = 0; pass < 3; pass++) {
        for (const obs of obstacles) {
            const dx = x - obs[0];
            const dy = y - obs[1];
            const d = Math.hypot(dx, dy);
            if (d < minDist && d > 1e-6) {
                const push = (minDist - d) * 0.85;
                x += (dx / d) * push;
                y += (dy / d) * push;
            }
        }
        const rx = x - origin[0];
        const ry = y - origin[1];
        const rl = Math.hypot(rx, ry);
        if (rl > 0.58) {
            x = origin[0] + (rx / rl) * 0.58;
            y = origin[1] + (ry / rl) * 0.58;
        }
    }
    return [x, y];
}

function vertexLabelPos(
    vertex: Point,
    clearNeighbor: Point,
    otherNeighbor: Point,
    extraAvoid: readonly Point[],
): Point {
    const [ux, uy] = unitVec(O, vertex);
    const [e1x, e1y] = unitVec(vertex, clearNeighbor);
    const [e2x, e2y] = unitVec(vertex, otherNeighbor);

    let bx = -(e1x + e2x);
    let by = -(e1y + e2y);
    const bl = Math.hypot(bx, by);
    if (bl > 1e-6) {
        bx /= bl;
        by /= bl;
    } else {
        bx = ux;
        by = uy;
    }
    let dx = ux * 0.65 + bx * 0.35;
    let dy = uy * 0.65 + by * 0.35;
    const dl = Math.hypot(dx, dy) || 1;
    dx /= dl;
    dy /= dl;

    const cosAngle = e1x * e2x + e1y * e2y;
    const obtuseWeight = smoothstep(0.16, -0.14, cosAngle);
    if (obtuseWeight > 1e-4) {
        let nx = -e1y;
        let ny = e1x;
        if (nx * e2x + ny * e2y > 0) {
            nx = -nx;
            ny = -ny;
        }
        const ex = 0.86 * e1x + 0.51 * nx;
        const ey = 0.86 * e1y + 0.51 * ny;
        const el = Math.hypot(ex, ey) || 1;
        const a0 = Math.atan2(dy, dx);
        const a1 = Math.atan2(ey / el, ex / el);
        let diff = a1 - a0;
        while (diff > Math.PI) diff -= 2 * Math.PI;
        while (diff < -Math.PI) diff += 2 * Math.PI;
        const ang = a0 + diff * obtuseWeight;
        dx = Math.cos(ang);
        dy = Math.sin(ang);
    }

    const base: Point = [vertex[0] + dx * 0.41, vertex[1] + dy * 0.41];
    return nudgeAway(base, vertex, extraAvoid, 0.44);
}

function extensionRail(
    p: () => Point,
    q: () => Point,
    target: () => Point,
    options: { stroke: string; strokeWidth: number; dash: readonly number[] },
): Mobject {
    return dynamicPath(() => {
        const t = target();
        const ep = nearestSegmentEndpoint(p(), q(), t);
        if (dist(ep, t) <= 1e-4) return "";
        return `M${ep[0].toFixed(4)} ${ep[1].toFixed(4)} L${t[0].toFixed(4)} ${t[1].toFixed(4)}`;
    }, options);
}

function clipDuration(clip: Clip): number {
    switch (clip.kind) {
        case "action":
        case "morph":
            return clip.duration;
        case "sequence":
        case "beat":
            return clip.clips.reduce((sum, c) => sum + clipDuration(c), 0);
        case "parallel":
            return clip.clips.reduce((max, c) => Math.max(max, clipDuration(c)), 0);
        case "stagger":
            return clip.clips.reduce((max, c, i) => Math.max(max, i * clip.lag + clipDuration(c)), 0);
    }
}

/**
 * 51.6-second card-free 3Blue1Brown Orthocenter Reflection proof across 5 chapters.
 * Vertices A, B, C and reflected point H' are directly draggable on the canvas at any moment.
 */
export function buildOrthocenterReflectionScene(): ManimScene {
    const degA = param(106, { id: "degA" });
    const degB = param(212, { id: "degB" });
    const degC = param(330, { id: "degC" });
    const reflectProgress = param(0, { id: "reflect" });
    const foldProgress = param(0, { id: "fold" });
    const probeT = param(0.42, { id: "probeT" });

    // Exact reactive points (acute, right, and all 3 obtuse cases)
    const A = (): Point => onCircle(degA());
    const B = (): Point => onCircle(degB());
    const C = (): Point => onCircle(degC());

    // Sylvester's vector identity: OH = OA + OB + OC
    const H = (): Point => {
        const a = A();
        const b = B();
        const c = C();
        return [
            O[0] + (a[0] - O[0]) + (b[0] - O[0]) + (c[0] - O[0]),
            O[1] + (a[1] - O[1]) + (b[1] - O[1]) + (c[1] - O[1]),
        ];
    };

    const D = (): Point => projectPointOntoLine(A(), B(), C());
    const E = (): Point => projectPointOntoLine(B(), A(), C());
    const F = (): Point => projectPointOntoLine(C(), A(), B());

    const Hp = (): Point => {
        const h = H();
        const d = D();
        return [2 * d[0] - h[0], 2 * d[1] - h[1]];
    };

    const farBCFromD = (): Point => {
        const d = D();
        const b = B();
        const c = C();
        return dist(d, c) >= dist(d, b) ? c : b;
    };

    const farACFromE = (): Point => {
        const e = E();
        const a = A();
        const c = C();
        return dist(e, c) >= dist(e, a) ? c : a;
    };

    // Rigid 180-degree compass swing of rod DH around pivot D into empty space below BC
    const Hswing = (): Point => {
        const p = reflectProgress();
        const d = D();
        const h = H();
        const vx = h[0] - d[0];
        const vy = h[1] - d[1];
        const r = Math.hypot(vx, vy);
        if (r <= 1e-9) return d;
        const [fx, fy] = unitVec(d, farBCFromD());
        const theta = Math.PI * p;
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        return [d[0] + vx * c + fx * (r * s), d[1] + vy * c + fy * (r * s)];
    };

    const Hf = (): Point => reflectPoint(H(), B(), C(), foldProgress());

    // Monotonic sliding probe point P(t) = D + t·(H' - D) along altitude ray AD for Beat 4 pinch
    const P = (): Point => {
        const d = D();
        const hp = Hp();
        const t = probeT();
        return [d[0] + t * (hp[0] - d[0]), d[1] + t * (hp[1] - d[1])];
    };

    const posLabelP = (): Point => {
        const p = P();
        const d = D();
        const hp = Hp();
        const b = B();
        const c = C();
        const [ux, uy] = unitVec(d, hp);
        let nx = -uy;
        let ny = ux;
        if (nx * (c[0] - b[0]) + ny * (c[1] - b[1]) < 0) {
            nx = -nx;
            ny = -ny;
        }
        return [p[0] + 0.36 * nx + 0.04 * ux, p[1] + 0.36 * ny + 0.04 * uy];
    };

    // Smart collision-free label placement
    const posLabelA = (): Point => vertexLabelPos(A(), C(), B(), [D(), E(), H(), Hp()]);
    const posLabelB = (): Point => vertexLabelPos(B(), C(), A(), [D(), E(), H(), Hp()]);
    const posLabelC = (): Point => {
        const c = C();
        const a = A();
        const b = B();
        const [ux, uy] = unitVec(O, c);
        const [e1x, e1y] = unitVec(c, a);
        const [e2x, e2y] = unitVec(c, b);
        let bx = -(e1x + e2x);
        let by = -(e1y + e2y);
        const bl = Math.hypot(bx, by);
        if (bl > 1e-6) {
            bx /= bl;
            by /= bl;
        } else {
            bx = ux;
            by = uy;
        }
        const mx = ux * 0.55 + bx * 0.45;
        const my = uy * 0.55 + by * 0.45;
        const ml = Math.hypot(mx, my) || 1;
        const base: Point = [c[0] + (mx / ml) * 0.40, c[1] + (my / ml) * 0.40];
        return nudgeAway(base, c, [D(), E(), H(), Hp()], 0.44);
    };

    const posLabelHp = (): Point => {
        const hp = Hp();
        const [ux, uy] = unitVec(O, hp);
        const base: Point = [hp[0] + ux * 0.43, hp[1] + uy * 0.43];
        return nudgeAway(base, hp, [A(), B(), C(), D(), posLabelA(), posLabelB(), posLabelC()], 0.46);
    };

    const posLabelD = (): Point => {
        const d = D();
        const a = A();
        const far = farBCFromD();
        const [uax, uay] = unitVec(d, a);
        const [ufx, ufy] = unitVec(d, far);
        let dx = -0.58 * uax - 0.82 * ufx;
        let dy = -0.58 * uay - 0.82 * ufy;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        const base: Point = [d[0] + dx * 0.37, d[1] + dy * 0.37];
        return nudgeAway(base, d, [B(), C(), H(), Hp(), posLabelB(), posLabelC()], 0.44);
    };

    const posLabelE = (): Point => {
        const e = E();
        const b = B();
        const far = farACFromE();
        const [ubx, uby] = unitVec(e, b);
        const [ufx, ufy] = unitVec(e, far);
        let dx = -0.78 * ubx - 0.62 * ufx;
        let dy = -0.78 * uby - 0.62 * ufy;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        const base: Point = [e[0] + dx * 0.37, e[1] + dy * 0.37];
        return nudgeAway(base, e, [A(), C(), H(), posLabelA(), posLabelC()], 0.44);
    };

    const posLabelH = (): Point => {
        const h = H();
        const a = A();
        const b = B();
        const d = D();
        const e = E();
        const [uax, uay] = unitVec(d, a);
        const [ubx, uby] = unitVec(e, b);
        let dx = uax + ubx;
        let dy = uay + uby;
        const len = Math.hypot(dx, dy);
        if (len < 0.2) {
            dx = -uay;
            dy = uax;
        } else {
            dx /= len;
            dy /= len;
        }
        const rH = dist(O, h);
        if (rH > R * 0.92) {
            const cand1: Point = [h[0] + dx * 0.40, h[1] + dy * 0.40];
            const cand2: Point = [h[0] - dx * 0.40, h[1] - dy * 0.40];
            const c = C();
            const score = (p: Point) => {
                const clear = Math.min(
                    distPointToSegment(p, a, d),
                    distPointToSegment(p, b, e),
                    distPointToSegment(p, b, c),
                    dist(p, d),
                    dist(p, e),
                );
                return clear + 0.08 * dist(p, O);
            };
            const chosen = score(cand1) >= score(cand2) ? cand1 : cand2;
            return nudgeAway(chosen, h, [a, b, c, d, e, Hp()], 0.44);
        }
        const base: Point = [h[0] + dx * 0.39, h[1] + dy * 0.39];
        return nudgeAway(base, h, [a, b, C(), d, e, Hp()], 0.44);
    };

    const posLabelOmega = (): Point => {
        const hp = Hp();
        const degHp = normDeg((Math.atan2(hp[1] - O[1], hp[0] - O[0]) * 180) / Math.PI);
        const occupied = [normDeg(degA()), normDeg(degB()), normDeg(degC()), degHp];
        const preferred = 40;
        if (occupied.every((a) => Math.abs(signedAngDiff(preferred, a)) >= 22)) {
            return onCircle(preferred, R + 0.38);
        }
        const sorted = [...occupied].sort((u, v) => u - v);
        let bestMid = preferred;
        let bestGap = -1;
        for (let i = 0; i < sorted.length; i++) {
            const a = sorted[i]!;
            const b = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + 360;
            const gap = b - a;
            if (gap > bestGap) {
                bestGap = gap;
                bestMid = normDeg(a + gap / 2);
            }
        }
        return onCircle(bestMid, R + 0.38);
    };

    // Circumcircle ω (revealed ONLY in Beat 2c — starts at A, sweeps through C -> H' -> B -> A!)
    const circumcircle = arc(O, R, 106, 106 - 360, {
        stroke: CIRCLE_STROKE,
        strokeWidth: 0.036,
        fill: "#121d33",
        fillOpacity: 0.16,
    });

    const sideAB = line(A, B, { stroke: INK, strokeWidth: 0.044 });
    const sideBC = line(B, C, { stroke: INK, strokeWidth: 0.044 });
    const sideCA = line(C, A, { stroke: INK, strokeWidth: 0.044 });

    const triBECFill = polygon([B, E, C], { stroke: "none", fill: CYAN, fillOpacity: 0.075 });
    const segEC = line(E, C, { stroke: INK, strokeWidth: 0.046 });
    const triADCFill = polygon([A, D, C], { stroke: "none", fill: CYAN, fillOpacity: 0.075 });
    const segDC = line(D, C, { stroke: INK, strokeWidth: 0.046 });

    const extBC = extensionRail(B, C, D, {
        stroke: EXT_SIDE,
        strokeWidth: 0.026,
        dash: [0.11, 0.09],
    });
    const extAC = extensionRail(A, C, E, {
        stroke: EXT_SIDE,
        strokeWidth: 0.026,
        dash: [0.11, 0.09],
    });

    const altAD = line(A, D, { stroke: CYAN, strokeWidth: 0.035 });
    const altBE = line(B, E, { stroke: CYAN, strokeWidth: 0.035 });
    const extAltA = extensionRail(A, D, H, {
        stroke: EXT_ALT,
        strokeWidth: 0.028,
        dash: [0.10, 0.08],
    });
    const extAltB = extensionRail(B, E, H, {
        stroke: EXT_ALT,
        strokeWidth: 0.028,
        dash: [0.10, 0.08],
    });

    const ghostCF = line(C, F, { stroke: GHOST_ALT, strokeWidth: 0.026, dash: [0.12, 0.09] });

    const rightAngleD = rightAngle(D, farBCFromD, A, {
        size: 0.24,
        stroke: CYAN,
        strokeWidth: 0.028,
    });
    const rightAngleDBelow = rightAngle(D, farBCFromD, Hp, {
        size: 0.24,
        stroke: MINT,
        strokeWidth: 0.026,
    });
    const rightAngleE = rightAngle(E, farACFromE, B, {
        size: 0.24,
        stroke: CYAN,
        strokeWidth: 0.028,
    });

    // Beat 2a — Rigid 180° compass swing of rod DH around pivot D into empty space
    const reflectRod = line(D, Hswing, { stroke: MINT, strokeWidth: 0.052 });
    const reflectDot = dot(Hswing, { radius: 0.082, color: MINT });
    const reflectCompassArc = dynamicPath(
        () => {
            const p = reflectProgress();
            if (p <= 1e-4) return "";
            const d = D();
            const h = H();
            const vx = h[0] - d[0];
            const vy = h[1] - d[1];
            const r = Math.hypot(vx, vy);
            if (r <= 1e-6) return "";
            const [fx, fy] = unitVec(d, farBCFromD());
            const steps = 40;
            let path = "";
            for (let i = 0; i <= steps; i++) {
                const theta = Math.PI * p * (i / steps);
                const px = d[0] + vx * Math.cos(theta) + fx * (r * Math.sin(theta));
                const py = d[1] + vy * Math.cos(theta) + fy * (r * Math.sin(theta));
                path += `${i === 0 ? "M" : "L"}${px.toFixed(4)} ${py.toFixed(4)}`;
            }
            if (p > 0.08) {
                const theta = Math.PI * p;
                const tipX = d[0] + vx * Math.cos(theta) + fx * (r * Math.sin(theta));
                const tipY = d[1] + vy * Math.cos(theta) + fy * (r * Math.sin(theta));
                const tx = (-vx * Math.sin(theta) + fx * r * Math.cos(theta)) / r;
                const ty = (-vy * Math.sin(theta) + fy * r * Math.cos(theta)) / r;
                const tipLen = Math.min(0.20, r * 0.24);
                const bx = tipX - tx * tipLen;
                const by = tipY - ty * tipLen;
                const wx = -ty * tipLen * 0.52;
                const wy = tx * tipLen * 0.52;
                path += ` M${(bx + wx).toFixed(4)} ${(by + wy).toFixed(4)} L${tipX.toFixed(4)} ${tipY.toFixed(4)} L${(bx - wx).toFixed(4)} ${(by - wy).toFixed(4)}`;
            }
            return path;
        },
        { stroke: MINT, strokeWidth: 0.028, dash: [0.10, 0.08], fill: "none" },
    );

    const segDHp = dashedLine(D, Hp, { stroke: MINT, strokeWidth: 0.040, dash: [0.13, 0.09] });
    const tickSize = () => Math.min(0.21, dist(H(), D()) * 0.42);
    const tickHD = tickMarks(H, D, 1, { size: tickSize, stroke: MINT, strokeWidth: 0.038 });
    const tickDHp = tickMarks(D, Hp, 1, { size: tickSize, stroke: MINT, strokeWidth: 0.038 });

    const segBH = line(B, H, { stroke: GOLD, strokeWidth: 0.042 });
    const segBHp = dashedLine(B, Hp, { stroke: GOLD, strokeWidth: 0.034, dash: [0.13, 0.09] });

    // Beat 4 — Inscribed-angle subtended arc CX on ω (always chooses the arc between C and H' avoiding A)
    const subtendedArcStart = (): number => normDeg(degC());
    const subtendedArcEnd = (): number => {
        const cDeg = normDeg(degC());
        const aDeg = normDeg(degA());
        const hp = Hp();
        const xDeg = normDeg((Math.atan2(hp[1] - O[1], hp[0] - O[0]) * 180) / Math.PI);
        const ccwCtoX = normDeg(xDeg - cDeg);
        const ccwCtoA = normDeg(aDeg - cDeg);
        return ccwCtoA < ccwCtoX ? cDeg - (360 - ccwCtoX) : cDeg + ccwCtoX;
    };
    const subtendedArcCX = arc(O, R, subtendedArcStart, subtendedArcEnd, {
        stroke: MINT,
        strokeWidth: 0.068,
    });

    // Beat 4 — Monotonic sliding-point pinch visuals along ray AD
    const extProbeRay = line(
        D,
        () => {
            const d = D();
            const hp = Hp();
            return [d[0] + 1.62 * (hp[0] - d[0]), d[1] + 1.62 * (hp[1] - d[1])];
        },
        { stroke: PROBE_GUIDE, strokeWidth: 0.026, dash: [0.10, 0.09] },
    );
    const targetRayBX = dashedLine(B, Hp, { stroke: GOLD, strokeWidth: 0.034, dash: [0.12, 0.09] });
    const targetArcBX = angleArc(B, C, Hp, {
        radius: 0.74,
        stroke: GOLD,
        strokeWidth: 0.038,
        dash: [0.09, 0.07],
    });
    const targetCrossDot = circle(0.072, { at: Hp, stroke: GOLD, strokeWidth: 0.028, fill: BG });

    const probeSegDP = line(D, P, { stroke: PROBE_CORAL, strokeWidth: 0.038 });
    const probeRayBP = line(B, P, { stroke: PROBE_CORAL, strokeWidth: 0.044 });
    const probeWedgeB = angleArc(B, C, P, {
        radius: 0.56,
        stroke: PROBE_CORAL,
        strokeWidth: 0.040,
        fill: PROBE_CORAL,
        fillOpacity: 0.28,
    });
    const probeDotP = dot(P, { radius: 0.088, color: PROBE_CORAL });
    const probeLabelP = equation("P", { at: posLabelP, size: 0.36, color: PROBE_CORAL });

    const foldTri = polygon([B, D, Hf], {
        stroke: GOLD,
        strokeWidth: 0.034,
        fill: GOLD,
        fillOpacity: 0.16,
    });
    const foldArc = angleArc(B, C, Hf, {
        radius: 0.58,
        stroke: GOLD,
        strokeWidth: 0.038,
        fill: GOLD,
        fillOpacity: 0.30,
    });
    const foldDot = dot(Hf, { radius: 0.075, color: GOLD });

    const arcCBH = angleArc(B, C, H, {
        radius: 0.58,
        stroke: GOLD,
        strokeWidth: 0.036,
        fill: GOLD,
        fillOpacity: 0.24,
    });
    const arcCBHp = angleArc(B, C, Hp, {
        radius: 0.58,
        stroke: GOLD,
        strokeWidth: 0.036,
        fill: GOLD,
        fillOpacity: 0.24,
    });
    const arcC = angleArc(C, A, B, {
        radius: 0.56,
        stroke: LAVENDER,
        strokeWidth: 0.036,
        fill: LAVENDER,
        fillOpacity: 0.26,
    });
    const arcCAD = angleArc(A, C, D, {
        radius: 0.62,
        stroke: GOLD,
        strokeWidth: 0.036,
        fill: GOLD,
        fillOpacity: 0.26,
    });

    // Directly draggable handles: vertices A, B, C AND reflected point H'
    const dotA = draggable(dot(A, { radius: 0.092, color: INK }), {
        id: "A",
        label: "A",
        radius: 0.48,
        color: INK,
        onDrag: makeCircleDragHandler(degA, degB, degC),
    });
    const dotB = draggable(dot(B, { radius: 0.092, color: INK }), {
        id: "B",
        label: "B",
        radius: 0.48,
        color: INK,
        onDrag: makeCircleDragHandler(degB, degA, degC),
    });
    const dotC = draggable(dot(C, { radius: 0.092, color: INK }), {
        id: "C",
        label: "C",
        radius: 0.48,
        color: INK,
        onDrag: makeCircleDragHandler(degC, degA, degB),
    });

    const dotD = dot(D, { radius: 0.068, color: CYAN });
    const dotE = dot(E, { radius: 0.068, color: CYAN });
    const dotH = dot(H, { radius: 0.095, color: CORAL });
    const dotHp = draggable(dot(Hp, { radius: 0.096, color: MINT }), {
        id: "Hp",
        label: "H'",
        radius: 0.48,
        color: MINT,
        onDrag(pt, { set, get }) {
            const targetDegHp = normDeg((Math.atan2(pt[1] - O[1], pt[0] - O[0]) * 180) / Math.PI);
            const b = get(degB);
            const c = get(degC);
            const rawDegA = normDeg(b + c + 180 - targetDegHp);
            const clampedDegA = clampAngleWithClearance(rawDegA, b, c);
            set(degA, clampedDegA);
        },
    });
    const haloHp = circle(0.18, { at: Hp, fill: MINT, fillOpacity: 0.22, stroke: MINT, strokeWidth: 0.026 });

    // Real LaTeX math-italic point labels
    const labelA = equation("A", { at: posLabelA, size: 0.42, color: INK });
    const labelB = equation("B", { at: posLabelB, size: 0.42, color: INK });
    const labelC = equation("C", { at: posLabelC, size: 0.42, color: INK });
    const labelD = equation("D", { at: posLabelD, size: 0.36, color: CYAN });
    const labelE = equation("E", { at: posLabelE, size: 0.36, color: CYAN });
    const labelH = equation("H", { at: posLabelH, size: 0.40, color: CORAL });
    const labelHp = equation("H'", { at: posLabelHp, size: 0.42, color: MINT });
    const labelOmega = equation("\\omega", { at: posLabelOmega, size: 0.40, color: CIRCLE_LABEL });

    // Naked color-coded LaTeX equations floating in open dark space on the right
    const EQ_X = 6.75;
    const eqDef = equation(
        String.raw`\text{Reflect } \textcolor{#ff766b}{H} \text{ across } BC \mapsto \textcolor{#71e0bd}{H'}`,
        {
            at: [EQ_X, 2.95],
            size: 0.37,
            color: INK,
        },
    );
    const eqLen = equation(
        String.raw`\textcolor{#71e0bd}{DH'} = \textcolor{#67d5ff}{DH} \quad (\text{by reflection})`,
        {
            at: [EQ_X, 2.22],
            size: 0.37,
            color: INK,
        },
    );
    const eq1 = equation(String.raw`\textcolor{#ffd27d}{\angle CBH'} = \textcolor{#ffd27d}{\angle CBH}`, {
        at: [EQ_X, 1.12],
        size: 0.43,
        color: INK,
    });
    const eq2 = equation(String.raw`\textcolor{#ffd27d}{\angle CBH} = 90^\circ - \textcolor{#c4b5fd}{\angle C}`, {
        at: [EQ_X, 1.25],
        size: 0.43,
        color: INK,
    });
    const eq3 = equation(String.raw`90^\circ - \textcolor{#c4b5fd}{\angle C} = \textcolor{#ffd27d}{\angle CAD}`, {
        at: [EQ_X, 0.25],
        size: 0.43,
        color: INK,
    });
    const eqPinchInside = equation(
        String.raw`\text{Inside } \omega\text{: }\; \textcolor{#ff857b}{\angle CBP} \lt \textcolor{#ffd27d}{\angle CAD}`,
        {
            at: [EQ_X, -1.15],
            size: 0.40,
            color: INK,
        },
    );
    const eqPinchOutside = equation(
        String.raw`\text{Outside } \omega\text{: }\; \textcolor{#ff857b}{\angle CBP} \gt \textcolor{#ffd27d}{\angle CAD}`,
        {
            at: [EQ_X, -1.15],
            size: 0.40,
            color: INK,
        },
    );
    const eqPinchLocked = equation(
        String.raw`\text{Only on } \omega\text{: }\; \textcolor{#ffd27d}{\angle CBH'} = \textcolor{#ffd27d}{\angle CAD} \;\Longrightarrow\; \textcolor{#71e0bd}{H' \in \omega}`,
        {
            at: [EQ_X, -1.20],
            size: 0.36,
            color: INK,
        },
    );

    // Act-by-Act 3b1b Choreography (47.4s across 4 crystal-clear beats)
    const INIT_HOLD = 0.08;

    const beat1 = beat(
        {
            id: "the-orthocenter",
            title: "The Orthocenter",
            caption: "Drop altitudes in △ABC to meet at orthocenter H",
        },
        parallel(
            stagger(0.16, popIn(dotA, 0.42), popIn(dotB, 0.42), popIn(dotC, 0.42)),
            delay(0.08, stagger(0.16, fadeIn(labelA, 0.36), fadeIn(labelB, 0.36), fadeIn(labelC, 0.36))),
        ),
        stagger(0.22, draw(sideAB, 0.68, smoother), draw(sideBC, 0.68, smoother), draw(sideCA, 0.68, smoother)),
        hold(0.35),
        indicate(dotA, { scale: 1.28, color: CYAN, seconds: 0.42 }),
        parallel(draw(altAD, 0.84, smoother), add(extBC), add(extAltA)),
        parallel(draw(rightAngleD, 0.30), popIn(dotD, 0.32), fadeIn(labelD, 0.32)),
        hold(0.26),
        indicate(dotB, { scale: 1.28, color: CYAN, seconds: 0.42 }),
        parallel(draw(altBE, 0.84, smoother), add(extAC), add(extAltB)),
        parallel(draw(rightAngleE, 0.30), popIn(dotE, 0.32), fadeIn(labelE, 0.32)),
        hold(0.26),
        parallel(popIn(dotH, 0.48), fadeIn(labelH, 0.42)),
        indicate(dotH, { scale: 1.24, color: GOLD, seconds: 0.50 }),
        hold(0.25),
        draw(ghostCF, 0.65, smoother),
        hold(0.50),
        fadeOut(ghostCF, 0.55),
        hold(0.60),
    );

    const beat2PreCircle = sequence(
        // Step 2a: Pan right, pulse mirror BC, write explicit construction definition
        parallel(
            panTo([2.85, 0], 1.15, smoother),
            indicate(sideBC, { scale: 1.0, color: MINT, seconds: 0.72 }),
            delay(0.22, write(eqDef, 1.15, smoother)),
        ),
        hold(0.20),
        // Rigid 180° compass swing of DH around pivot D into empty space below BC
        parallel(fadeIn(reflectRod, 0.22), fadeIn(reflectDot, 0.22), add(reflectCompassArc)),
        tween(reflectProgress, 1, 1.35, smoother),
        // Stamp dashed DH', mint H', congruent tick marks, symmetric right angle, and DH' = DH
        parallel(
            add(segDHp),
            popIn(dotHp, 0.42),
            popIn(haloHp, 0.45),
            fadeIn(labelHp, 0.38),
            fadeOut(reflectRod, 0.28),
            fadeOut(reflectDot, 0.25),
            delay(0.10, draw(rightAngleDBelow, 0.28)),
            delay(0.12, stagger(0.14, draw(tickHD, 0.28), draw(tickDHp, 0.28))),
            delay(0.22, write(eqLen, 1.05, smoother)),
            delay(0.45, fadeOut(reflectCompassArc, 0.65)),
        ),
        hold(0.50),
        // Step 2b: Fold right triangle △BDH across shared leg BD onto △BDH' (SAS congruence!)
        parallel(draw(segBH, 0.50, smoother), delay(0.22, fadeIn(arcCBH, 0.40))),
        hold(0.32),
        parallel(fadeIn(foldTri, 0.28), fadeIn(foldArc, 0.28), fadeIn(foldDot, 0.25)),
        tween(foldProgress, 1, 1.50, smoother),
        parallel(
            fadeIn(segBHp, 0.35),
            fadeIn(arcCBHp, 0.35),
            fadeOut(foldTri, 0.40),
            fadeOut(foldArc, 0.32),
            fadeOut(foldDot, 0.32),
            fadeOut(rightAngleDBelow, 0.40),
            fadeTo(eqDef, 0.28, 0.60),
            fadeTo(eqLen, 0.28, 0.60),
            delay(0.18, write(eq1, 1.15, smoother)),
        ),
        hold(0.45),
    );

    const CIRCLE_HITS_HP_DELAY = 0.84;
    const PULSE_START = INIT_HOLD + clipDuration(beat1) + clipDuration(beat2PreCircle) + CIRCLE_HITS_HP_DELAY;
    const PULSE_DUR = 0.92;
    const pulseRing = circle(
        () => {
            const p = Math.max(0, Math.min(1, (sampleTime() - PULSE_START) / PULSE_DUR));
            return 0.14 + 0.56 * easeOutCubic(p);
        },
        { at: Hp, stroke: MINT, strokeWidth: 0.032, fill: "none" },
    );

    const beat2 = beat(
        {
            id: "reflecting-across-bc",
            title: "Define H' by Reflecting Across BC",
            caption: "Reflect H across BC (DH' = DH), fold △BDH, then reveal ω passing through H'",
        },
        beat2PreCircle,
        // Step 2c: The Circumcircle Surprise! Draw ω through A, C — watch it thread straight through H', then B!
        parallel(
            draw(circumcircle, 1.55, smoother),
            delay(0.32, fadeIn(labelOmega, 0.50)),
            delay(CIRCLE_HITS_HP_DELAY, sequence(add(pulseRing), fadeOut(pulseRing, PULSE_DUR, easeOutCubic))),
            delay(CIRCLE_HITS_HP_DELAY, indicate(dotHp, { scale: 1.32, color: "#c2ffea", seconds: 0.72 })),
            delay(1.30, indicate(circumcircle, { scale: 1.0, color: MINT, seconds: 0.76 })),
        ),
        hold(0.90),
    );

    const beat3 = beat(
        {
            id: "two-right-triangles",
            title: "Two Right Triangles, One Shared Corner",
            caption: "∠CBH' = ∠CBH = 90° − ∠C = ∠CAD via △BEC and △ADC",
        },
        parallel(
            fadeOut(eqDef, 0.50),
            fadeOut(eqLen, 0.50),
            moveTo(eq1, [EQ_X, 2.25], 0.65, smoother),
            fadeTo(circumcircle, 0.16, 0.65),
            fadeTo(labelOmega, 0.14, 0.65),
            fadeTo(sideAB, 0.16, 0.65),
            fadeTo(sideCA, 0.16, 0.65),
            fadeTo(dotA, 0.18, 0.65),
            fadeTo(labelA, 0.16, 0.65),
            fadeTo(altAD, 0.14, 0.65),
            fadeTo(rightAngleD, 0.14, 0.65),
            fadeTo(dotD, 0.16, 0.65),
            fadeTo(labelD, 0.14, 0.65),
            fadeTo(segDHp, 0.14, 0.65),
            fadeTo(tickHD, 0.14, 0.65),
            fadeTo(tickDHp, 0.14, 0.65),
            fadeTo(dotHp, 0.16, 0.65),
            fadeTo(haloHp, 0.14, 0.65),
            fadeTo(labelHp, 0.14, 0.65),
            fadeTo(segBH, 0.0, 0.55),
            fadeTo(segBHp, 0.14, 0.65),
            fadeTo(arcCBHp, 0.15, 0.65),
            fadeIn(triBECFill, 0.65),
            fadeIn(segEC, 0.65),
            fadeIn(arcC, 0.55),
        ),
        indicate(arcC, { scale: 1.0, color: "#efe4ff", seconds: 0.46 }),
        write(eq2, 1.25, smoother),
        hold(1.05),
        parallel(
            fadeOut(triBECFill, 0.65),
            fadeOut(segEC, 0.65),
            fadeTo(sideBC, 0.16, 0.70),
            fadeTo(altBE, 0.14, 0.70),
            fadeTo(rightAngleE, 0.14, 0.70),
            fadeTo(dotE, 0.16, 0.70),
            fadeTo(labelE, 0.14, 0.70),
            fadeTo(dotB, 0.18, 0.70),
            fadeTo(labelB, 0.16, 0.70),
            fadeTo(arcCBH, 0.14, 0.70),
            fadeTo(dotH, 0.16, 0.70),
            fadeTo(labelH, 0.14, 0.70),
            fadeTo(sideCA, 1.0, 0.70),
            fadeTo(altAD, 1.0, 0.70),
            fadeTo(rightAngleD, 1.0, 0.70),
            fadeTo(dotD, 1.0, 0.70),
            fadeTo(labelD, 1.0, 0.70),
            fadeTo(dotA, 1.0, 0.70),
            fadeTo(labelA, 1.0, 0.70),
            fadeIn(triADCFill, 0.70),
            fadeIn(segDC, 0.70),
        ),
        parallel(
            fadeIn(arcCAD, 0.48),
            delay(0.12, indicate(arcCAD, { scale: 1.0, color: "#fff2c2", seconds: 0.56 })),
        ),
        write(eq3, 1.20, smoother),
        hold(1.00),
    );

    const beat4PreLock = sequence(
        parallel(
            fadeTo(eq2, 0.26, 0.55),
            fadeTo(eq3, 0.26, 0.55),
            fadeOut(triADCFill, 0.50),
            fadeOut(segDC, 0.50),
            fadeTo(arcC, 0.0, 0.45),
            fadeTo(arcCBH, 0.0, 0.45),
            fadeTo(rightAngleD, 0.22, 0.55),
            fadeTo(dotD, 0.58, 0.55),
            fadeTo(labelD, 0.48, 0.55),
            fadeTo(circumcircle, 1.0, 0.55),
            fadeTo(labelOmega, 1.0, 0.55),
            fadeTo(sideAB, 0.48, 0.55),
            fadeTo(sideBC, 1.0, 0.55),
            fadeTo(sideCA, 0.90, 0.55),
            fadeTo(altAD, 0.92, 0.55),
            fadeTo(dotA, 1.0, 0.55),
            fadeTo(labelA, 1.0, 0.55),
            fadeTo(dotB, 1.0, 0.55),
            fadeTo(labelB, 1.0, 0.55),
            fadeTo(dotC, 1.0, 0.55),
            fadeTo(labelC, 1.0, 0.55),
            fadeTo(dotHp, 0.0, 0.35),
            fadeTo(haloHp, 0.0, 0.35),
            fadeTo(labelHp, 0.0, 0.35),
            fadeTo(segDHp, 0.0, 0.35),
            fadeTo(segBHp, 0.0, 0.35),
            fadeTo(arcCBHp, 0.0, 0.35),
            fadeTo(tickHD, 0.0, 0.35),
            fadeTo(tickDHp, 0.0, 0.35),
            fadeIn(extProbeRay, 0.48),
            delay(0.15, draw(subtendedArcCX, 0.70, smoother)),
            delay(0.35, fadeIn(targetRayBX, 0.45)),
            delay(0.35, fadeIn(targetArcBX, 0.45)),
            delay(0.45, popIn(targetCrossDot, 0.32)),
        ),
        parallel(
            indicate(subtendedArcCX, { scale: 1.0, color: "#c2ffea", seconds: 0.58 }),
            indicate(arcCAD, { scale: 1.0, color: "#fff2c2", seconds: 0.58 }),
            indicate(targetArcBX, { scale: 1.0, color: "#fff2c2", seconds: 0.58 }),
        ),
        hold(0.22),
        parallel(
            fadeIn(probeSegDP, 0.36),
            fadeIn(probeRayBP, 0.36),
            fadeIn(probeWedgeB, 0.40),
            popIn(probeDotP, 0.36),
            fadeIn(probeLabelP, 0.36),
            delay(0.08, write(eqPinchInside, 0.88, smoother)),
        ),
        hold(1.05),
        parallel(
            tween(probeT, 1.44, 1.35, smoother),
            delay(0.65, fadeOut(eqPinchInside, 0.28)),
            delay(0.82, fadeIn(eqPinchOutside, 0.34)),
        ),
        hold(1.05),
        tween(probeT, 1.0, 1.15, smoother),
    );

    const PINCH_PULSE_START =
        INIT_HOLD +
        clipDuration(beat1) +
        clipDuration(beat2) +
        clipDuration(beat3) +
        clipDuration(beat4PreLock);
    const PINCH_PULSE_DUR = 0.92;
    const pinchPulseRing = circle(
        () => {
            const p = Math.max(0, Math.min(1, (sampleTime() - PINCH_PULSE_START) / PINCH_PULSE_DUR));
            return 0.14 + 0.56 * easeOutCubic(p);
        },
        { at: Hp, stroke: MINT, strokeWidth: 0.032, fill: "none" },
    );

    const beat4 = beat(
        {
            id: "pinching-onto-circle",
            title: "Pinching H' onto the Circle",
            caption: "Slide P along ray AD: ∠CBP matches ∠CAD only when P lands on ω",
        },
        beat4PreLock,
        parallel(
            fadeOut(probeSegDP, 0.30),
            fadeOut(probeRayBP, 0.30),
            fadeOut(probeWedgeB, 0.30),
            fadeOut(probeDotP, 0.28),
            fadeOut(probeLabelP, 0.28),
            fadeOut(targetRayBX, 0.32),
            fadeOut(targetArcBX, 0.32),
            fadeOut(targetCrossDot, 0.28),
            fadeOut(extProbeRay, 0.35),
            fadeOut(eqPinchOutside, 0.30),
            fadeTo(segDHp, 1.0, 0.35),
            fadeTo(segBHp, 1.0, 0.35),
            fadeTo(arcCBHp, 1.0, 0.35),
            fadeTo(dotHp, 1.0, 0.35),
            fadeTo(haloHp, 1.0, 0.35),
            fadeTo(labelHp, 1.0, 0.35),
            sequence(add(pinchPulseRing), fadeOut(pinchPulseRing, PINCH_PULSE_DUR, easeOutCubic)),
            indicate(dotHp, { scale: 1.35, color: "#c2ffea", seconds: 0.85 }),
            indicate(subtendedArcCX, { scale: 1.0, color: "#c2ffea", seconds: 0.85 }),
            delay(0.16, write(eqPinchLocked, 1.20, smoother)),
        ),
        hold(1.30),
    );

    const beat5Reset = parallel(
        resetCamera(1.25, smoother),
        fadeOut(eq1, 0.65),
        fadeOut(eq2, 0.60),
        fadeOut(eq3, 0.60),
        fadeOut(eqPinchLocked, 0.65),
        fadeOut(subtendedArcCX, 0.60),
        fadeOut(arcCBHp, 0.60),
        fadeOut(arcCAD, 0.60),
        fadeOut(segBHp, 0.60),
        fadeTo(sideAB, 1.0, 0.72),
        fadeTo(sideCA, 1.0, 0.72),
        fadeTo(altAD, 1.0, 0.72),
        fadeTo(altBE, 1.0, 0.72),
        fadeTo(rightAngleE, 1.0, 0.72),
        fadeTo(dotE, 1.0, 0.72),
        fadeTo(labelE, 1.0, 0.72),
        fadeTo(rightAngleD, 1.0, 0.72),
        fadeTo(dotD, 1.0, 0.72),
        fadeTo(labelD, 1.0, 0.72),
        fadeTo(tickHD, 1.0, 0.72),
        fadeTo(tickDHp, 1.0, 0.72),
        fadeTo(dotH, 1.0, 0.72),
        fadeTo(labelH, 1.0, 0.72),
    );

    const SWEEP_START =
        INIT_HOLD +
        clipDuration(beat1) +
        clipDuration(beat2) +
        clipDuration(beat3) +
        clipDuration(beat4) +
        clipDuration(beat5Reset);

    const hpTrail = locusTrail(Hp, {
        startTime: SWEEP_START,
        samples: 200,
        stroke: MINT,
        strokeWidth: 0.046,
    });

    const beat5 = beat(
        {
            id: "into-the-obtuse",
            title: "Into the Obtuse — Always on the Circle",
            caption: "Sweep A into an obtuse triangle: H leaves ω while H' stays glued to ω",
        },
        beat5Reset,
        add(hpTrail),
        tween(degA, 172, 3.30, smoother),
        hold(1.15),
        tween(degA, 66, 3.30, smoother),
        hold(0.55),
        tween(degA, 100, 1.75, smoother),
        hold(1.55),
    );

    // Explicit Back-to-Front Z-Order Layers
    const layerBack = group([circumcircle, hpTrail, subtendedArcCX]);
    const layerFills = group([triBECFill, triADCFill, arcCBH, arcCBHp, arcC, arcCAD, foldTri, foldArc, probeWedgeB]);
    const layerLines = group([
        extBC,
        extAC,
        extAltA,
        extAltB,
        extProbeRay,
        sideAB,
        sideBC,
        sideCA,
        segEC,
        segDC,
        altAD,
        altBE,
        ghostCF,
        rightAngleD,
        rightAngleDBelow,
        rightAngleE,
        reflectCompassArc,
        reflectRod,
        segDHp,
        tickHD,
        tickDHp,
        segBH,
        segBHp,
        probeSegDP,
        probeRayBP,
        targetRayBX,
        targetArcBX,
        pulseRing,
        pinchPulseRing,
    ]);
    const layerDots = group([haloHp, dotD, dotE, dotA, dotB, dotC, dotH, reflectDot, foldDot, targetCrossDot, probeDotP, dotHp]);
    const layerLabels = group([
        labelOmega,
        labelA,
        labelB,
        labelC,
        labelD,
        labelE,
        labelH,
        labelHp,
        probeLabelP,
        eqDef,
        eqLen,
        eq1,
        eq2,
        eq3,
        eqPinchInside,
        eqPinchOutside,
        eqPinchLocked,
    ]);

    const allLeafObjects: readonly Mobject[] = [
        circumcircle,
        hpTrail,
        subtendedArcCX,
        triBECFill,
        triADCFill,
        arcCBH,
        arcCBHp,
        arcC,
        arcCAD,
        foldTri,
        foldArc,
        probeWedgeB,
        extBC,
        extAC,
        extAltA,
        extAltB,
        extProbeRay,
        sideAB,
        sideBC,
        sideCA,
        segEC,
        segDC,
        altAD,
        altBE,
        ghostCF,
        rightAngleD,
        rightAngleDBelow,
        rightAngleE,
        reflectCompassArc,
        reflectRod,
        segDHp,
        tickHD,
        tickDHp,
        segBH,
        segBHp,
        probeSegDP,
        probeRayBP,
        targetRayBX,
        targetArcBX,
        pulseRing,
        pinchPulseRing,
        haloHp,
        dotD,
        dotE,
        dotA,
        dotB,
        dotC,
        dotH,
        reflectDot,
        foldDot,
        targetCrossDot,
        probeDotP,
        dotHp,
        labelOmega,
        labelA,
        labelB,
        labelC,
        labelD,
        labelE,
        labelH,
        labelHp,
        probeLabelP,
        eqDef,
        eqLen,
        eq1,
        eq2,
        eq3,
        eqPinchInside,
        eqPinchOutside,
        eqPinchLocked,
    ];

    return scene(
        {
            background: BG,
            params: [degA, degB, degC, reflectProgress, foldProgress, probeT],
        },
        parallel(
            add(layerBack),
            add(layerFills),
            add(layerLines),
            add(layerDots),
            add(layerLabels),
            ...allLeafObjects.map(remove),
        ),
        hold(INIT_HOLD),
        beat1,
        beat2,
        beat3,
        beat4,
        beat5,
    );
}
