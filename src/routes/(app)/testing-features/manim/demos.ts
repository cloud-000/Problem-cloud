import {
    add,
    angleArc,
    arc,
    beat,
    circle,
    dashedLine,
    delay,
    dot,
    draw,
    dynamicPath,
    easeOutCubic,
    equation,
    fadeIn,
    fadeOut,
    fadeTo,
    group,
    hold,
    ikDrag,
    indicate,
    line,
    locusTrail,
    movable,
    onCircle,
    panTo,
    parallel,
    param,
    polygon,
    popIn,
    reflectPoint,
    remove,
    replace,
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
const GOLD = "#ffd27d";
const MINT = "#71e0bd";
const LAVENDER = "#c4b5fd";
const EXT_SIDE = "rgba(233, 238, 248, 0.38)";
const EXT_ALT = "rgba(103, 213, 255, 0.58)";
const GHOST_ALT = "rgba(103, 213, 255, 0.34)";

const O: Point = [0, 0];
const R = 2.75;
const DEG = Math.PI / 180;
const MIN_VERTEX_SEP = 18;

function normDeg(deg: number): number {
    return ((deg % 360) + 360) % 360;
}

function signedAngDiff(a: number, b: number): number {
    return ((((a - b) % 360) + 540) % 360) - 180;
}

function clampAngleWithClearance(rawDeg: number, other1: number, other2: number, minSep = MIN_VERTEX_SEP): number {
    const target = normDeg(rawDeg);
    const o1 = normDeg(other1);
    const o2 = normDeg(other2);
    const isValid = (deg: number) =>
        Math.abs(signedAngDiff(deg, o1)) >= minSep - 1e-6 && Math.abs(signedAngDiff(deg, o2)) >= minSep - 1e-6;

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

function ptOnCircle(deg: number, radius = R): Point {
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
 * 49.79-second reverse-direction 3Blue1Brown Orthocenter Reflection proof across 5 beats:
 * Beat 1: Altitudes -> H & circle crossing X
 * Beat 2: Inscribed angles on glowing arc CX
 * Beat 3: Two right triangles matching ∠CBX = ∠CBH
 * Beat 4: ASA 3D fold of △BDH onto △BDX proving DH = DX (X = H')
 * Beat 5: Obtuse sweep (H leaves ω while H' stays glued to ω)
 * Vertices A, B, C (onCircle) and circle crossing X / H' (ikDrag) are directly draggable at any moment.
 */
export function buildOrthocenterReflectionScene(): ManimScene {
    const degA = param(106, { id: "degA" });
    const degB = param(212, { id: "degB" });
    const degC = param(330, { id: "degC" });
    const foldProgress = param(0, { id: "fold" });

    // Exact reactive points (acute, right, and all 3 obtuse cases)
    const A = (): Point => ptOnCircle(degA());
    const B = (): Point => ptOnCircle(degB());
    const C = (): Point => ptOnCircle(degC());

    // Sylvester's vector identity: OH = OA + OB + OC (never divides by zero!)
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

    // X = second intersection of altitude line AD with circumcircle ω (proved equal to reflection H' of H across BC)
    const Hp = (): Point => {
        const h = H();
        const d = D();
        return [2 * d[0] - h[0], 2 * d[1] - h[1]];
    };
    const X = Hp;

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

    // Folding apex during Beat 4 physical 3D fold of right triangle △BDH across shared leg BD onto △BDX
    const Hf = (): Point => reflectPoint(H(), B(), C(), foldProgress());

    // Smart collision-free label placement (Acute + ALL 3 Obtuse Cases!)
    const posLabelA = (): Point => vertexLabelPos(A(), C(), B(), [D(), E(), H(), X()]);
    const posLabelB = (): Point => vertexLabelPos(B(), C(), A(), [D(), E(), H(), X()]);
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
        return nudgeAway(base, c, [D(), E(), H(), X()], 0.44);
    };

    const posLabelX = (): Point => {
        const x = X();
        const [ux, uy] = unitVec(O, x);
        const base: Point = [x[0] + ux * 0.43, x[1] + uy * 0.43];
        return nudgeAway(base, x, [A(), B(), C(), D(), posLabelA(), posLabelB(), posLabelC()], 0.46);
    };

    const posLabelD = (): Point => {
        const d = D();
        const a = A();
        const b = B();
        const c = C();
        const far = farBCFromD();
        const [uax, uay] = unitVec(d, a);
        const [ufx, ufy] = unitVec(d, far);
        const insideBC = (d[0] - b[0]) * (c[0] - d[0]) + (d[1] - b[1]) * (c[1] - d[1]) > 0;
        const sideSign = insideBC ? 1 : -1;
        let dx = -0.68 * uax + sideSign * 0.73 * ufx;
        let dy = -0.68 * uay + sideSign * 0.73 * ufy;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        const base: Point = [d[0] + dx * 0.39, d[1] + dy * 0.39];
        return nudgeAway(base, d, [b, c, H(), X(), posLabelB(), posLabelC()], 0.44);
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
            return nudgeAway(chosen, h, [a, b, c, d, e, X()], 0.44);
        }
        const base: Point = [h[0] + dx * 0.39, h[1] + dy * 0.39];
        return nudgeAway(base, h, [a, b, C(), d, e, X()], 0.44);
    };

    const posLabelOmega = (): Point => {
        const x = X();
        const degX = normDeg((Math.atan2(x[1] - O[1], x[0] - O[0]) * 180) / Math.PI);
        const occupied = [normDeg(degA()), normDeg(degB()), normDeg(degC()), degX];
        const preferred = 40;
        if (occupied.every((a) => Math.abs(signedAngDiff(preferred, a)) >= 22)) {
            return ptOnCircle(preferred, R + 0.38);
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
        return ptOnCircle(bestMid, R + 0.38);
    };

    // Circumcircle ω (drawn right in Beat 1 so X is clearly defined where altitude AD hits ω!)
    const circumcircle = arc(O, R, 106, 106 - 360, {
        stroke: CIRCLE_STROKE,
        strokeWidth: 0.036,
        fill: "#121d33",
        fillOpacity: 0.16,
    });

    // Triangle sides
    const sideAB = line(A, B, { stroke: INK, strokeWidth: 0.044 });
    const sideBC = line(B, C, { stroke: INK, strokeWidth: 0.044 });
    const sideCA = line(C, A, { stroke: INK, strokeWidth: 0.044 });

    // Precision right-triangle spotlight overlays for Beat 3 (△ADC & △BEC) and Beat 4 (△BDH & △BDX)
    const triADCFill = polygon([A, D, C], { stroke: "none", fill: CYAN, fillOpacity: 0.08 });
    const segDC = line(D, C, { stroke: INK, strokeWidth: 0.046 });
    const triBECFill = polygon([B, E, C], { stroke: "none", fill: CYAN, fillOpacity: 0.08 });
    const segEC = line(E, C, { stroke: INK, strokeWidth: 0.046 });
    const triBDHFill = polygon([B, D, H], { stroke: "none", fill: GOLD, fillOpacity: 0.085 });
    const triBDXFill = polygon([B, D, X], { stroke: "none", fill: MINT, fillOpacity: 0.085 });
    const segBD = line(B, D, { stroke: INK, strokeWidth: 0.056 });

    // Obtuse side-extension & altitude-extension dashed rails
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
    const segDX = dashedLine(D, X, { stroke: MINT, strokeWidth: 0.042, dash: [0.13, 0.09] });

    // Right-angle markers at D (inside △ADC + symmetric pair inside △BDH / △BDX) and E (inside △BEC)
    const rightAngleD = rightAngle(D, farBCFromD, A, {
        size: 0.24,
        stroke: CYAN,
        strokeWidth: 0.028,
    });
    const rightAngleBDH = rightAngle(D, B, H, {
        size: 0.22,
        stroke: GOLD,
        strokeWidth: 0.028,
    });
    const rightAngleBDX = rightAngle(D, B, X, {
        size: 0.22,
        stroke: MINT,
        strokeWidth: 0.028,
    });
    const rightAngleE = rightAngle(E, farACFromE, B, {
        size: 0.24,
        stroke: CYAN,
        strokeWidth: 0.028,
    });

    // Congruent tick marks stamped on impact in Beat 4 (proving DH = DX -> X = H'!)
    const tickSize = () => Math.min(0.21, dist(H(), D()) * 0.42);
    const tickHD = tickMarks(H, D, 1, { size: tickSize, stroke: MINT, strokeWidth: 0.038 });
    const tickDX = tickMarks(D, X, 1, { size: tickSize, stroke: MINT, strokeWidth: 0.038 });

    // Dashed golden chord BX (Beat 2 inscribed angle) & solid gold BH (Beat 4 mirror congruence)
    const segBX = dashedLine(B, X, { stroke: GOLD, strokeWidth: 0.036, dash: [0.13, 0.09] });
    const segBH = line(B, H, { stroke: GOLD, strokeWidth: 0.042 });

    // Beat 2 — Glowing mint subtended arc CX on ω (always selects the arc between C and X avoiding A)
    const subtendedArcStart = (): number => normDeg(degC());
    const subtendedArcEnd = (): number => {
        const cDeg = normDeg(degC());
        const aDeg = normDeg(degA());
        const x = X();
        const xDeg = normDeg((Math.atan2(x[1] - O[1], x[0] - O[0]) * 180) / Math.PI);
        const ccwCtoX = normDeg(xDeg - cDeg);
        const ccwCtoA = normDeg(aDeg - cDeg);
        return ccwCtoA < ccwCtoX ? cDeg - (360 - ccwCtoX) : cDeg + ccwCtoX;
    };
    const subtendedArcCX = arc(O, R, subtendedArcStart, subtendedArcEnd, {
        stroke: MINT,
        strokeWidth: 0.068,
    });

    // Beat 4 — Physical 3D fold of right triangle △BDH across BC onto △BDX
    const foldTri = polygon([B, D, Hf], {
        stroke: GOLD,
        strokeWidth: 0.034,
        fill: GOLD,
        fillOpacity: 0.17,
    });
    const foldArc = angleArc(B, C, Hf, {
        radius: 0.58,
        stroke: GOLD,
        strokeWidth: 0.038,
        fill: GOLD,
        fillOpacity: 0.30,
    });
    const foldDot = dot(Hf, { radius: 0.075, color: GOLD });

    // Proof angle wedges
    const arcCBX = angleArc(B, C, X, {
        radius: 0.58,
        stroke: GOLD,
        strokeWidth: 0.036,
        fill: GOLD,
        fillOpacity: 0.25,
    });
    const arcCAX = angleArc(A, C, X, {
        radius: 0.62,
        stroke: GOLD,
        strokeWidth: 0.036,
        fill: GOLD,
        fillOpacity: 0.25,
    });
    const arcC = angleArc(C, A, B, {
        radius: 0.56,
        stroke: LAVENDER,
        strokeWidth: 0.036,
        fill: LAVENDER,
        fillOpacity: 0.26,
    });
    const arcCBH = angleArc(B, C, H, {
        radius: 0.58,
        stroke: GOLD,
        strokeWidth: 0.036,
        fill: GOLD,
        fillOpacity: 0.25,
    });

    // Directly draggable handles powered by movable() + onCircle() + automatic ikDrag()!
    const dotA = movable(
        dot(A, { radius: 0.092, color: INK }),
        onCircle(degA, O, R, { avoid: [degB, degC], minGapDeg: MIN_VERTEX_SEP }),
        { id: "A", label: "A", radius: 0.48, color: INK },
    );
    const dotB = movable(
        dot(B, { radius: 0.092, color: INK }),
        onCircle(degB, O, R, { avoid: [degA, degC], minGapDeg: MIN_VERTEX_SEP }),
        { id: "B", label: "B", radius: 0.48, color: INK },
    );
    const dotC = movable(
        dot(C, { radius: 0.092, color: INK }),
        onCircle(degC, O, R, { avoid: [degA, degB], minGapDeg: MIN_VERTEX_SEP }),
        { id: "C", label: "C", radius: 0.48, color: INK },
    );

    const dotD = dot(D, { radius: 0.068, color: CYAN });
    const dotE = dot(E, { radius: 0.068, color: CYAN });
    const dotH = dot(H, { radius: 0.095, color: CORAL });
    const dotX = movable(
        dot(X, { radius: 0.096, color: MINT }),
        ikDrag({
            target: Hp,
            params: [degA],
            postProcess({ get, set }) {
                const clamped = clampAngleWithClearance(get(degA), get(degB), get(degC));
                set(degA, clamped);
            },
        }),
        { id: "X", label: "X / H'", radius: 0.48, color: MINT },
    );
    const haloX = circle(0.18, { at: X, fill: MINT, fillOpacity: 0.22, stroke: MINT, strokeWidth: 0.026 });

    // Real LaTeX Math Italic Point Labels (NEVER text()!)
    const labelA = equation("A", { at: posLabelA, size: 0.42, color: INK });
    const labelB = equation("B", { at: posLabelB, size: 0.42, color: INK });
    const labelC = equation("C", { at: posLabelC, size: 0.42, color: INK });
    const labelD = equation("D", { at: posLabelD, size: 0.36, color: CYAN });
    const labelE = equation("E", { at: posLabelE, size: 0.36, color: CYAN });
    const labelH = equation("H", { at: posLabelH, size: 0.40, color: CORAL });
    const labelX = equation("X", { at: posLabelX, size: 0.42, color: MINT });
    const labelHp = equation("H'", { at: posLabelX, size: 0.42, color: MINT });
    const labelOmega = equation("\\omega", { at: posLabelOmega, size: 0.40, color: CIRCLE_LABEL });

    // Naked Color-Coded LaTeX Equations Floating in Open Dark Space on the Right
    const EQ_X = 6.75;
    const eq1 = equation(
        String.raw`\textcolor{#ffd27d}{\angle CBX} = \textcolor{#ffd27d}{\angle CAX} \quad (\text{arc } \textcolor{#71e0bd}{\widehat{CX}})`,
        {
            at: [EQ_X, 2.15],
            size: 0.39,
            color: INK,
        },
    );
    const eq2 = equation(String.raw`\textcolor{#ffd27d}{\angle CAX} = 90^\circ - \textcolor{#c4b5fd}{\angle C}`, {
        at: [EQ_X, 1.05],
        size: 0.43,
        color: INK,
    });
    const eq3 = equation(String.raw`90^\circ - \textcolor{#c4b5fd}{\angle C} = \textcolor{#ffd27d}{\angle CBH}`, {
        at: [EQ_X, 0.05],
        size: 0.43,
        color: INK,
    });
    const eq4 = equation(String.raw`\Longrightarrow\; \textcolor{#ffd27d}{\angle CBX} = \textcolor{#ffd27d}{\angle CBH}`, {
        at: [EQ_X, -1.00],
        size: 0.43,
        color: INK,
    });
    const eq5 = equation(
        String.raw`\triangle BDH \cong \triangle BDX \;\Longrightarrow\; \textcolor{#71e0bd}{DH = DX} \;\;(\textcolor{#71e0bd}{X = H'})`,
        {
            at: [EQ_X, -2.15],
            size: 0.345,
            color: INK,
        },
    );

    // ============================================================================
    // Act-by-Act 3b1b Reverse-Direction Choreography (49.79s across 5 clean beats)
    // ============================================================================
    const INIT_HOLD = 0.08;

    const beat1PreCross = sequence(
        parallel(
            stagger(0.15, popIn(dotA, 0.40), popIn(dotB, 0.40), popIn(dotC, 0.40)),
            delay(0.08, stagger(0.15, fadeIn(labelA, 0.34), fadeIn(labelB, 0.34), fadeIn(labelC, 0.34))),
        ),
        stagger(0.20, draw(sideAB, 0.62, smoother), draw(sideBC, 0.62, smoother), draw(sideCA, 0.62, smoother)),
        parallel(draw(circumcircle, 1.30, smoother), delay(0.32, fadeIn(labelOmega, 0.48))),
        hold(0.24),
        indicate(dotA, { scale: 1.28, color: CYAN, seconds: 0.40 }),
        parallel(draw(altAD, 0.78, smoother), add(extBC), add(extAltA)),
        parallel(draw(rightAngleD, 0.28), popIn(dotD, 0.30), fadeIn(labelD, 0.30)),
        hold(0.22),
        indicate(dotB, { scale: 1.28, color: CYAN, seconds: 0.40 }),
        parallel(draw(altBE, 0.78, smoother), add(extAC), add(extAltB)),
        parallel(draw(rightAngleE, 0.28), popIn(dotE, 0.30), fadeIn(labelE, 0.30)),
        hold(0.22),
        parallel(popIn(dotH, 0.45), fadeIn(labelH, 0.40)),
        indicate(dotH, { scale: 1.24, color: GOLD, seconds: 0.46 }),
        draw(ghostCF, 0.56, smoother),
        hold(0.36),
        fadeOut(ghostCF, 0.46),
        hold(0.20),
        draw(segDX, 0.85, smoother),
    );

    const CROSS_PULSE_START = INIT_HOLD + clipDuration(beat1PreCross);
    const CROSS_PULSE_DUR = 0.90;
    const crossPulseRing = circle(
        () => {
            const p = Math.max(0, Math.min(1, (sampleTime() - CROSS_PULSE_START) / CROSS_PULSE_DUR));
            return 0.14 + 0.56 * easeOutCubic(p);
        },
        { at: X, stroke: MINT, strokeWidth: 0.032, fill: "none" },
    );

    const beat1 = beat(
        {
            id: "orthocenter-and-crossing-x",
            title: "Orthocenter & Circle Crossing X",
            caption: "Drop altitudes to orthocenter H, then extend AD to meet ω at X",
        },
        beat1PreCross,
        parallel(
            popIn(dotX, 0.42),
            popIn(haloX, 0.45),
            fadeIn(labelX, 0.38),
            sequence(add(crossPulseRing), fadeOut(crossPulseRing, CROSS_PULSE_DUR, easeOutCubic)),
            delay(0.44, indicate(dotX, { scale: 1.28, color: "#c2ffea", seconds: 0.56 })),
        ),
        hold(0.85),
    );

    const beat2 = beat(
        {
            id: "inscribed-angles-on-arc-cx",
            title: "Inscribed Angles on Arc CX",
            caption: "A, B, X, C all lie on ω, so ∠CBX and ∠CAX subtend the same arc CX",
        },
        parallel(panTo([2.85, 0], 1.25, smoother), delay(0.55, draw(subtendedArcCX, 1.05, smoother))),
        hold(0.45),
        draw(segBX, 0.90, smoother),
        hold(0.25),
        parallel(fadeIn(arcCBX, 0.55), delay(0.24, fadeIn(arcCAX, 0.55))),
        hold(0.45),
        parallel(
            indicate(subtendedArcCX, { scale: 1.0, color: "#c2ffea", seconds: 0.85 }),
            indicate(arcCBX, { scale: 1.0, color: "#fff2c2", seconds: 0.85 }),
            indicate(arcCAX, { scale: 1.0, color: "#fff2c2", seconds: 0.85 }),
            delay(0.15, write(eq1, 1.60, smoother)),
        ),
        hold(1.75),
    );

    const beat3 = beat(
        {
            id: "chasing-right-triangles",
            title: "Chasing Through Two Right Triangles",
            caption: "∠CAX = 90° − ∠C = ∠CBH via △ADC and △BEC, so ∠CBX = ∠CBH",
        },
        parallel(
            fadeTo(circumcircle, 0.16, 0.65),
            fadeTo(labelOmega, 0.14, 0.65),
            fadeTo(subtendedArcCX, 0.14, 0.65),
            fadeTo(sideAB, 0.16, 0.65),
            fadeTo(sideBC, 0.16, 0.65),
            fadeTo(dotB, 0.18, 0.65),
            fadeTo(labelB, 0.16, 0.65),
            fadeTo(altBE, 0.14, 0.65),
            fadeTo(rightAngleE, 0.14, 0.65),
            fadeTo(dotE, 0.16, 0.65),
            fadeTo(labelE, 0.14, 0.65),
            fadeTo(dotH, 0.16, 0.65),
            fadeTo(labelH, 0.14, 0.65),
            fadeTo(segDX, 0.14, 0.65),
            fadeTo(segBX, 0.14, 0.65),
            fadeTo(arcCBX, 0.14, 0.65),
            fadeTo(dotX, 0.16, 0.65),
            fadeTo(haloX, 0.14, 0.65),
            fadeTo(labelX, 0.14, 0.65),
            fadeIn(triADCFill, 0.65),
            fadeIn(segDC, 0.65),
            fadeIn(arcC, 0.55),
        ),
        indicate(arcC, { scale: 1.0, color: "#efe4ff", seconds: 0.48 }),
        write(eq2, 1.25, smoother),
        hold(1.05),
        parallel(
            fadeOut(triADCFill, 0.65),
            fadeOut(segDC, 0.65),
            fadeTo(sideCA, 0.16, 0.70),
            fadeTo(altAD, 0.14, 0.70),
            fadeTo(rightAngleD, 0.14, 0.70),
            fadeTo(dotD, 0.16, 0.70),
            fadeTo(labelD, 0.14, 0.70),
            fadeTo(dotA, 0.18, 0.70),
            fadeTo(labelA, 0.16, 0.70),
            fadeTo(arcCAX, 0.14, 0.70),
            fadeTo(sideBC, 1.0, 0.70),
            fadeTo(altBE, 1.0, 0.70),
            fadeTo(rightAngleE, 1.0, 0.70),
            fadeTo(dotE, 1.0, 0.70),
            fadeTo(labelE, 1.0, 0.70),
            fadeTo(dotB, 1.0, 0.70),
            fadeTo(labelB, 1.0, 0.70),
            fadeTo(dotH, 1.0, 0.70),
            fadeTo(labelH, 1.0, 0.70),
            fadeIn(triBECFill, 0.70),
            fadeIn(segEC, 0.70),
        ),
        parallel(fadeIn(arcCBH, 0.48), delay(0.12, indicate(arcCBH, { scale: 1.0, color: "#fff2c2", seconds: 0.52 }))),
        write(eq3, 1.25, smoother),
        hold(1.05),
        parallel(
            fadeOut(triBECFill, 0.55),
            fadeOut(segEC, 0.55),
            fadeOut(arcC, 0.50),
            fadeTo(eq2, 0.26, 0.60),
            fadeTo(eq3, 0.26, 0.60),
            fadeTo(circumcircle, 0.85, 0.65),
            fadeTo(labelOmega, 0.85, 0.65),
            fadeTo(subtendedArcCX, 0.28, 0.65),
            fadeTo(sideAB, 0.72, 0.65),
            fadeTo(sideCA, 0.72, 0.65),
            fadeTo(altAD, 0.90, 0.65),
            fadeTo(rightAngleD, 0.75, 0.65),
            fadeTo(dotD, 1.0, 0.65),
            fadeTo(labelD, 1.0, 0.65),
            fadeTo(dotA, 0.90, 0.65),
            fadeTo(labelA, 0.85, 0.65),
            fadeTo(segDX, 1.0, 0.65),
            fadeTo(segBX, 1.0, 0.65),
            fadeTo(arcCBX, 1.0, 0.65),
            fadeTo(dotX, 1.0, 0.65),
            fadeTo(haloX, 1.0, 0.65),
            fadeTo(labelX, 1.0, 0.65),
            fadeTo(arcCAX, 0.0, 0.55),
        ),
        parallel(
            indicate(arcCBH, { scale: 1.0, color: "#fff2c2", seconds: 0.65 }),
            indicate(arcCBX, { scale: 1.0, color: "#fff2c2", seconds: 0.65 }),
            delay(0.12, write(eq4, 1.30, smoother)),
        ),
        hold(1.20),
    );

    const beat4PreImpact = sequence(
        parallel(
            fadeTo(subtendedArcCX, 0.0, 0.45),
            fadeTo(altBE, 0.22, 0.55),
            fadeTo(rightAngleE, 0.16, 0.55),
            fadeTo(dotE, 0.20, 0.55),
            fadeTo(labelE, 0.16, 0.55),
            fadeTo(rightAngleD, 0.0, 0.45),
            fadeIn(triBDHFill, 0.55),
            fadeIn(triBDXFill, 0.55),
            fadeIn(segBD, 0.50),
            draw(segBH, 0.65, smoother),
            delay(0.18, draw(rightAngleBDH, 0.32)),
            delay(0.18, draw(rightAngleBDX, 0.32)),
        ),
        hold(0.35),
        parallel(
            indicate(segBD, { scale: 1.0, color: MINT, seconds: 0.65 }),
            indicate(arcCBH, { scale: 1.0, color: "#fff2c2", seconds: 0.65 }),
            indicate(arcCBX, { scale: 1.0, color: "#fff2c2", seconds: 0.65 }),
        ),
        hold(0.45),
        parallel(fadeIn(foldTri, 0.30), fadeIn(foldArc, 0.30), fadeIn(foldDot, 0.26)),
        tween(foldProgress, 1, 1.65, smoother),
    );

    const FOLD_PULSE_START =
        INIT_HOLD +
        clipDuration(beat1) +
        clipDuration(beat2) +
        clipDuration(beat3) +
        clipDuration(beat4PreImpact);
    const FOLD_PULSE_DUR = 0.92;
    const foldPulseRing = circle(
        () => {
            const p = Math.max(0, Math.min(1, (sampleTime() - FOLD_PULSE_START) / FOLD_PULSE_DUR));
            return 0.14 + 0.56 * easeOutCubic(p);
        },
        { at: X, stroke: MINT, strokeWidth: 0.032, fill: "none" },
    );

    const beat4 = beat(
        {
            id: "mirror-congruence-proves-reflection",
            title: "Mirror Congruence Proves DH = DX (X = H')",
            caption: "Fold △BDH across BD onto △BDX: ASA congruence forces DH = DX, so X = H'",
        },
        beat4PreImpact,
        parallel(
            draw(tickHD, 0.32),
            draw(tickDX, 0.32),
            sequence(add(foldPulseRing), fadeOut(foldPulseRing, FOLD_PULSE_DUR, easeOutCubic)),
            indicate(dotX, { scale: 1.35, color: "#c2ffea", seconds: 0.85 }),
            replace(labelX, labelHp, 0.65, smoother),
            fadeOut(foldTri, 0.42),
            fadeOut(foldArc, 0.34),
            fadeOut(foldDot, 0.34),
            fadeOut(triBDHFill, 0.55),
            fadeOut(triBDXFill, 0.55),
            fadeOut(segBD, 0.50),
            delay(0.16, write(eq5, 1.40, smoother)),
        ),
        hold(1.90),
    );

    const beat5Reset = parallel(
        resetCamera(1.20, smoother),
        fadeOut(eq1, 0.60),
        fadeOut(eq2, 0.55),
        fadeOut(eq3, 0.55),
        fadeOut(eq4, 0.60),
        fadeOut(eq5, 0.65),
        fadeOut(arcCBH, 0.55),
        fadeOut(arcCBX, 0.55),
        fadeOut(segBX, 0.55),
        fadeOut(segBH, 0.55),
        fadeOut(rightAngleBDH, 0.50),
        fadeOut(rightAngleBDX, 0.50),
        fadeTo(circumcircle, 1.0, 0.70),
        fadeTo(labelOmega, 1.0, 0.70),
        fadeTo(sideAB, 1.0, 0.70),
        fadeTo(sideBC, 1.0, 0.70),
        fadeTo(sideCA, 1.0, 0.70),
        fadeTo(altAD, 1.0, 0.70),
        fadeTo(altBE, 1.0, 0.70),
        fadeTo(rightAngleD, 1.0, 0.70),
        fadeTo(rightAngleE, 1.0, 0.70),
        fadeTo(dotA, 1.0, 0.70),
        fadeTo(labelA, 1.0, 0.70),
        fadeTo(dotE, 1.0, 0.70),
        fadeTo(labelE, 1.0, 0.70),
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
        tween(degA, 172, 3.15, smoother),
        hold(1.10),
        tween(degA, 66, 3.15, smoother),
        hold(0.50),
        tween(degA, 100, 1.65, smoother),
        hold(1.30),
    );

    // Explicit Back-to-Front Z-Order Layers (Dots & Labels ALWAYS Above Lines & Wedges)
    const layerBack = group([circumcircle, hpTrail, subtendedArcCX]);
    const layerFills = group([
        triADCFill,
        triBECFill,
        triBDHFill,
        triBDXFill,
        arcCBX,
        arcCAX,
        arcC,
        arcCBH,
        foldTri,
        foldArc,
    ]);
    const layerLines = group([
        extBC,
        extAC,
        extAltA,
        extAltB,
        sideAB,
        sideBC,
        sideCA,
        segDC,
        segEC,
        segBD,
        altAD,
        altBE,
        ghostCF,
        rightAngleD,
        rightAngleBDH,
        rightAngleBDX,
        rightAngleE,
        segDX,
        tickHD,
        tickDX,
        segBH,
        segBX,
        crossPulseRing,
        foldPulseRing,
    ]);
    const layerDots = group([haloX, dotD, dotE, dotA, dotB, dotC, dotH, foldDot, dotX]);
    const layerLabels = group([
        labelOmega,
        labelA,
        labelB,
        labelC,
        labelD,
        labelE,
        labelH,
        labelX,
        labelHp,
        eq1,
        eq2,
        eq3,
        eq4,
        eq5,
    ]);

    const allLeafObjects: readonly Mobject[] = [
        circumcircle,
        hpTrail,
        subtendedArcCX,
        triADCFill,
        triBECFill,
        triBDHFill,
        triBDXFill,
        arcCBX,
        arcCAX,
        arcC,
        arcCBH,
        foldTri,
        foldArc,
        extBC,
        extAC,
        extAltA,
        extAltB,
        sideAB,
        sideBC,
        sideCA,
        segDC,
        segEC,
        segBD,
        altAD,
        altBE,
        ghostCF,
        rightAngleD,
        rightAngleBDH,
        rightAngleBDX,
        rightAngleE,
        segDX,
        tickHD,
        tickDX,
        segBH,
        segBX,
        crossPulseRing,
        foldPulseRing,
        haloX,
        dotD,
        dotE,
        dotA,
        dotB,
        dotC,
        dotH,
        foldDot,
        dotX,
        labelOmega,
        labelA,
        labelB,
        labelC,
        labelD,
        labelE,
        labelH,
        labelX,
        labelHp,
        eq1,
        eq2,
        eq3,
        eq4,
        eq5,
    ];

    return scene(
        {
            background: BG,
            params: [degA, degB, degC, foldProgress],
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
