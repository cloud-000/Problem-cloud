import type { DrawHandle } from "./drawing";
import { resolvePoint, type DragHandle, type DragHelpers, type NumberSource, type PointSource } from "./geometry";
import { withParamOverrides, type Param, type ParamOverrides, type ParamValue } from "./reactive";
import type { Mobject, Point, View } from "./scene";

export const MOVE_OVERRIDE_PREFIX = "__move:";

export interface MovableConstraint {
    readonly kind: "constraint";
    readonly onDrag: DragHandle["onDrag"];
    readonly showHalo?: boolean;
    readonly radius?: number;
    readonly color?: string;
}

export interface MovableOptions {
    readonly id?: string;
    readonly label?: string;
    readonly radius?: number;
    readonly color?: string;
    readonly opacity?: number;
    readonly at?: PointSource;
    readonly showHalo?: boolean;
    readonly constraint?: MovableConstraint;
    readonly onDrag?: DragHandle["onDrag"];
}

export interface IKDragOptions {
    readonly target: () => Point;
    readonly params: readonly (Param<number> | Param<Point>)[];
    readonly iterations?: number;
    readonly damping?: number;
    readonly maxStep?: number;
    readonly postProcess?: (helpers: DragHelpers) => void;
}

let nextMoveIndex = 0;

export function moveOverrideKey(id: string): string {
    return `${MOVE_OVERRIDE_PREFIX}${id}`;
}

export function getMoveOffset(drag: DragHandle | undefined, overrides?: ParamOverrides): Point | undefined {
    if (!drag?.moveKey || !overrides || !Object.hasOwn(overrides, drag.moveKey)) return undefined;
    const val = overrides[drag.moveKey];
    if (
        Array.isArray(val) &&
        val.length === 2 &&
        typeof val[0] === "number" &&
        typeof val[1] === "number" &&
        Number.isFinite(val[0]) &&
        Number.isFinite(val[1])
    ) {
        return [val[0], val[1]];
    }
    return undefined;
}

export function makeFreeMoveDrag(
    id: string,
    options: {
        label?: string;
        radius?: number;
        color?: string;
        opacity?: number;
        at?: PointSource;
        showHalo?: boolean;
    } = {},
): DragHandle {
    const hasExplicitRadius = options.radius !== undefined;
    const radius = options.radius ?? 0.45;
    if (!Number.isFinite(radius) || radius <= 0) {
        throw new RangeError("Movable handle radius must be finite and positive.");
    }
    return {
        id,
        ...(options.label !== undefined ? { label: options.label } : {}),
        radius,
        ...(options.color !== undefined ? { color: options.color } : {}),
        ...(options.opacity !== undefined ? { opacity: options.opacity } : {}),
        ...(options.at !== undefined ? { at: options.at } : {}),
        ...(options.showHalo !== undefined ? { showHalo: options.showHalo } : {}),
        moveKey: moveOverrideKey(id),
        autoHit: !hasExplicitRadius,
        onDrag: () => {},
    };
}

function isConstraint(value: MovableOptions | MovableConstraint | undefined): value is MovableConstraint {
    return typeof value === "object" && value !== null && "kind" in value && value.kind === "constraint";
}

export function movable<T extends Mobject>(
    target: T,
    optionsOrConstraint?: MovableOptions | MovableConstraint,
    extraOptions?: Omit<MovableOptions, "constraint">,
): T {
    const opts: MovableOptions = isConstraint(optionsOrConstraint)
        ? { ...extraOptions, constraint: optionsOrConstraint }
        : (optionsOrConstraint ?? {});

    const id = opts.id ?? `move_${++nextMoveIndex}`;
    if (typeof id !== "string" || !id.trim()) {
        throw new Error("Movable handle id must be a non-empty string.");
    }

    const handler = opts.onDrag ?? opts.constraint?.onDrag;
    if (!handler) {
        const drag = makeFreeMoveDrag(id, {
            label: opts.label,
            radius: opts.radius,
            color: opts.color,
            opacity: opts.opacity,
            at: opts.at,
            showHalo: opts.showHalo,
        });
        return { ...target, drag };
    }

    const explicitRadius = opts.radius ?? opts.constraint?.radius;
    const radius = explicitRadius ?? 0.45;
    if (!Number.isFinite(radius) || radius <= 0) {
        throw new RangeError("Movable handle radius must be finite and positive.");
    }
    const showHalo = opts.showHalo ?? opts.constraint?.showHalo;
    const color = opts.color ?? opts.constraint?.color;
    const drag: DragHandle = {
        id,
        ...(opts.label !== undefined ? { label: opts.label } : {}),
        radius,
        ...(color !== undefined ? { color } : {}),
        ...(opts.opacity !== undefined ? { opacity: opts.opacity } : {}),
        ...(opts.at !== undefined ? { at: opts.at } : {}),
        ...(showHalo !== undefined ? { showHalo } : {}),
        autoHit: explicitRadius === undefined,
        onDrag: handler,
    };
    return { ...target, drag };
}

function normDeg(deg: number): number {
    return ((deg % 360) + 360) % 360;
}

function signedAngDiff(a: number, b: number): number {
    return ((((a - b) % 360) + 540) % 360) - 180;
}

function clampAngleAvoid(rawDeg: number, avoided: readonly number[], minGapDeg: number): number {
    const target = normDeg(rawDeg);
    if (avoided.length === 0 || minGapDeg <= 0) return target;
    const normAvoid = avoided.map(normDeg);
    const isValid = (deg: number) => normAvoid.every((o) => Math.abs(signedAngDiff(deg, o)) >= minGapDeg - 1e-6);
    if (isValid(target)) return target;

    const candidates: number[] = [];
    for (const o of normAvoid) {
        candidates.push(normDeg(o - minGapDeg), normDeg(o + minGapDeg));
    }
    const valid = candidates.filter(isValid);
    if (valid.length === 0) return target;
    let best = valid[0]!;
    let bestDist = Math.abs(signedAngDiff(best, target));
    for (let i = 1; i < valid.length; i++) {
        const d = Math.abs(signedAngDiff(valid[i]!, target));
        if (d < bestDist) {
            best = valid[i]!;
            bestDist = d;
        }
    }
    return best;
}

export function onCircle(
    angleDegParam: Param<number>,
    center: PointSource,
    _radius?: NumberSource,
    options?: { readonly avoid?: readonly Param<number>[]; readonly minGapDeg?: number },
): MovableConstraint {
    const avoidParams = options?.avoid;
    const minGapDeg = options?.minGapDeg ?? 12;
    return {
        kind: "constraint",
        onDrag(scenePoint, helpers) {
            const c = resolvePoint(center);
            const rawDeg = normDeg((Math.atan2(scenePoint[1] - c[1], scenePoint[0] - c[0]) * 180) / Math.PI);
            const avoided = avoidParams ? avoidParams.map((p) => helpers.get(p)) : [];
            const angle = clampAngleAvoid(rawDeg, avoided, minGapDeg);
            helpers.set(angleDegParam, angle);
        },
    };
}

export function onSegment(
    tParam: Param<number>,
    a: PointSource,
    b: PointSource,
    options?: { readonly range?: readonly [number, number] },
): MovableConstraint {
    const [minT, maxT] = options?.range ?? [0, 1];
    return {
        kind: "constraint",
        onDrag(scenePoint, helpers) {
            const pa = resolvePoint(a);
            const pb = resolvePoint(b);
            const dx = pb[0] - pa[0];
            const dy = pb[1] - pa[1];
            const denom = dx * dx + dy * dy;
            if (denom <= 1e-12) return;
            const rawT = ((scenePoint[0] - pa[0]) * dx + (scenePoint[1] - pa[1]) * dy) / denom;
            const t = Math.max(minT, Math.min(maxT, rawT));
            helpers.set(tParam, t);
        },
    };
}

export function onLine(tParam: Param<number>, a: PointSource, b: PointSource): MovableConstraint {
    return {
        kind: "constraint",
        onDrag(scenePoint, helpers) {
            const pa = resolvePoint(a);
            const pb = resolvePoint(b);
            const dx = pb[0] - pa[0];
            const dy = pb[1] - pa[1];
            const denom = dx * dx + dy * dy;
            if (denom <= 1e-12) return;
            const t = ((scenePoint[0] - pa[0]) * dx + (scenePoint[1] - pa[1]) * dy) / denom;
            helpers.set(tParam, t);
        },
    };
}

export function freePoint(pointParam: Param<Point>, options?: { readonly bounds?: View }): MovableConstraint {
    const clampBounds = options?.bounds;
    return {
        kind: "constraint",
        onDrag(scenePoint, helpers) {
            let x = scenePoint[0];
            let y = scenePoint[1];
            if (clampBounds) {
                const [bx, by, bw, bh] = clampBounds;
                x = Math.max(bx, Math.min(bx + bw, x));
                y = Math.max(by, Math.min(by + bh, y));
            }
            helpers.set(pointParam, [x, y]);
        },
    };
}

export function ikDrag(options: IKDragOptions): MovableConstraint {
    const maxIter = options.iterations ?? 10;
    const damping = options.damping ?? 1e-2;
    const maxStep = options.maxStep ?? 35;
    const eps = 1e-3;

    return {
        kind: "constraint",
        onDrag(scenePoint, helpers) {
            const params = options.params;
            if (params.length === 0) return;

            // Flatten parameters into scalar vector u
            const u: number[] = [];
            const slots: { param: Param<number> | Param<Point>; index: number; isPoint: boolean }[] = [];
            for (const p of params) {
                if (p.kind === "point") {
                    const val = helpers.get(p as Param<Point>);
                    slots.push({ param: p, index: u.length, isPoint: true });
                    u.push(val[0], val[1]);
                } else {
                    const val = helpers.get(p as Param<number>);
                    slots.push({ param: p, index: u.length, isPoint: false });
                    u.push(val);
                }
            }
            const m = u.length;

            function buildOverrides(vec: readonly number[]): Record<string, ParamValue> {
                const ov: Record<string, ParamValue> = {};
                for (const s of slots) {
                    ov[s.param.id] = s.isPoint ? ([vec[s.index]!, vec[s.index + 1]!] as Point) : vec[s.index]!;
                }
                return ov;
            }

            function evalTarget(vec: readonly number[]): Point {
                return withParamOverrides(buildOverrides(vec), options.target);
            }

            const j0 = new Float64Array(m);
            const j1 = new Float64Array(m);
            const du = new Float64Array(m);
            const trial = new Array<number>(m);

            for (let iter = 0; iter < maxIter; iter++) {
                const p0 = evalTarget(u);
                const ex = scenePoint[0] - p0[0];
                const ey = scenePoint[1] - p0[1];
                const err = Math.hypot(ex, ey);
                if (!Number.isFinite(err) || err < 1e-5) break;

                // Central-difference 2 x m Jacobian J (O(eps^2) accurate, zero chord-curvature bias)
                let g00 = 0;
                let g01 = 0;
                let g11 = 0;
                for (let k = 0; k < m; k++) {
                    const prev = u[k]!;
                    u[k] = prev + eps;
                    const pPlus = evalTarget(u);
                    u[k] = prev - eps;
                    const pMinus = evalTarget(u);
                    u[k] = prev;
                    const dx = (pPlus[0] - pMinus[0]) / (2 * eps);
                    const dy = (pPlus[1] - pMinus[1]) / (2 * eps);
                    j0[k] = Number.isFinite(dx) ? dx : 0;
                    j1[k] = Number.isFinite(dy) ? dy : 0;
                    g00 += j0[k]! * j0[k]!;
                    g01 += j0[k]! * j1[k]!;
                    g11 += j1[k]! * j1[k]!;
                }

                // Scale-adaptive Levenberg-Marquardt damping: A = J J^T + lambda I
                const trace = g00 + g11;
                if (trace <= 1e-18) break;
                const lambda = damping * Math.max(1e-6, trace);
                const a00 = g00 + lambda;
                const a11 = g11 + lambda;
                const det = a00 * a11 - g01 * g01;
                if (!Number.isFinite(det) || Math.abs(det) <= 1e-24) break;

                const wx = (a11 * ex - g01 * ey) / det;
                const wy = (-g01 * ex + a00 * ey) / det;

                let normSq = 0;
                for (let k = 0; k < m; k++) {
                    const step = j0[k]! * wx + j1[k]! * wy;
                    du[k] = step;
                    normSq += step * step;
                }
                const norm = Math.sqrt(normSq);

                // Saddle kick (e.g. exact 180-degree antipodal jump on a circle where J^T e === 0)
                if (norm < 1e-3 && err > 1e-2) {
                    const kick = Math.min(maxStep, 30);
                    let kicked = false;
                    for (const dir of [1, -1]) {
                        for (let k = 0; k < m; k++) trial[k] = u[k]!;
                        trial[0] = u[0]! + dir * kick;
                        const pt = evalTarget(trial);
                        if (Math.hypot(scenePoint[0] - pt[0], scenePoint[1] - pt[1]) < err - 1e-6) {
                            u[0] = trial[0]!;
                            kicked = true;
                            break;
                        }
                    }
                    if (!kicked) break;
                    continue;
                }

                if (norm > maxStep) {
                    const scaleFactor = maxStep / norm;
                    for (let k = 0; k < m; k++) du[k] = du[k]! * scaleFactor;
                }

                // Backtracking line search to guarantee monotonic error decrease
                let alpha = 1;
                let accepted = false;
                for (let ls = 0; ls < 6; ls++) {
                    for (let k = 0; k < m; k++) trial[k] = u[k]! + alpha * du[k]!;
                    const pt = evalTarget(trial);
                    const nextErr = Math.hypot(scenePoint[0] - pt[0], scenePoint[1] - pt[1]);
                    if (Number.isFinite(nextErr) && nextErr < err) {
                        for (let k = 0; k < m; k++) u[k] = trial[k]!;
                        accepted = true;
                        break;
                    }
                    alpha *= 0.5;
                }
                if (!accepted) break;
            }

            for (const s of slots) {
                if (s.isPoint) {
                    helpers.set(s.param as Param<Point>, [u[s.index]!, u[s.index + 1]!]);
                } else {
                    helpers.set(s.param as Param<number>, u[s.index]!);
                }
            }
            options.postProcess?.(helpers);
        },
    };
}

function distToSegment(pt: Point, a: Point, b: Point): number {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const denom = dx * dx + dy * dy;
    if (denom <= 1e-12) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / denom));
    return Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
}

const BBOX_HIT_PAD = 0.12;

export function hitTestHandle(pt: Point, handle: DrawHandle): number | null {
    const hit = handle.hit;
    if (!hit || hit.kind === "point") {
        const r = hit ? hit.radius : handle.radius;
        const dist = Math.hypot(pt[0] - handle.at[0], pt[1] - handle.at[1]);
        return dist <= r ? dist : null;
    }
    if (hit.kind === "bbox") {
        if (
            pt[0] < hit.minX - BBOX_HIT_PAD ||
            pt[0] > hit.maxX + BBOX_HIT_PAD ||
            pt[1] < hit.minY - BBOX_HIT_PAD ||
            pt[1] > hit.maxY + BBOX_HIT_PAD
        ) {
            return null;
        }
        const ox = Math.max(hit.minX - pt[0], 0, pt[0] - hit.maxX);
        const oy = Math.max(hit.minY - pt[1], 0, pt[1] - hit.maxY);
        return Math.hypot(ox, oy);
    }
    if (hit.kind === "segments") {
        let best = Infinity;
        for (const poly of hit.polylines) {
            if (poly.length === 0) continue;
            if (poly.length === 1) {
                const d = Math.hypot(pt[0] - poly[0]![0], pt[1] - poly[0]![1]);
                if (d < best) best = d;
                continue;
            }
            for (let i = 0; i < poly.length - 1; i++) {
                const d = distToSegment(pt, poly[i]!, poly[i + 1]!);
                if (d < best) best = d;
            }
        }
        return best <= hit.tolerance ? best : null;
    }
    return null;
}

export function hitTestDrawHandles(pt: Point, handles: readonly DrawHandle[] | undefined): DrawHandle | null {
    if (!handles || handles.length === 0) return null;
    let best: DrawHandle | null = null;
    let bestScore = Infinity;
    for (const h of handles) {
        const d = hitTestHandle(pt, h);
        if (d === null) continue;
        const kindBias = !h.hit || h.hit.kind === "point" ? 0 : h.hit.kind === "segments" ? 0.05 : 0.25;
        const score = d + kindBias;
        // Use <= so later-rendered (front-most) handles win exact ties
        if (score <= bestScore) {
            best = h;
            bestScore = score;
        }
    }
    return best;
}
