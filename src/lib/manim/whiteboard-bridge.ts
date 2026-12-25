import type { Pair } from "../asy/scene/types";
import { resolveWhiteboardDocument } from "../whiteboard/model/resolve";
import { solveWhiteboardDocument, type DocumentSolveRequest } from "../whiteboard/model/solver-adapter";
import {
    WHITEBOARD_SCHEMA_VERSION,
    type PointFeatureRef,
    type WhiteboardDocument,
} from "../whiteboard/model/types";
import { DampedLeastSquaresSolver } from "../whiteboard/solver";
import { fromAsyScene, type AsyTransform } from "./asy-bridge";
import { derived, group, polyline } from "./engine/geometry";
import { sampleTime, withSampleTime } from "./engine/reactive";
import type { Mobject, Point, View } from "./engine/scene";

export interface WhiteboardSolveStep {
    readonly drivers: DocumentSolveRequest["drivers"];
    readonly affected?: PointFeatureRef[];
    readonly parameters?: Readonly<Record<string, number>>;
}

export interface TracePointConfig {
    readonly pointId: string;
    readonly stroke?: string;
    readonly strokeWidth?: number;
}

export interface AnimateWhiteboardOptions {
    readonly tracePoints?: readonly TracePointConfig[];
    readonly fitTransform?: AsyTransform;
    readonly fitView?: View;
    readonly traceStepSeconds?: number;
    readonly defaultColor?: string;
}

export interface AnimatedWhiteboardSketch {
    readonly sketchMobject: Mobject;
    pointAt(pointId: string): Point;
    documentAt(seconds: number): WhiteboardDocument;
    resetCache(): void;
}

function snapshotPoints(doc: WhiteboardDocument): Record<string, Pair> {
    const out: Record<string, Pair> = {};
    for (const [id, pt] of Object.entries(doc.sketch.points)) {
        out[id] = [pt.at[0], pt.at[1]];
    }
    return out;
}

function applyScalarParameters(
    doc: WhiteboardDocument,
    parameters: Readonly<Record<string, number>> | undefined,
): WhiteboardDocument {
    if (!parameters) return doc;
    let changed = false;
    const nextParams = { ...doc.sketch.parameters };
    for (const [id, value] of Object.entries(parameters)) {
        const existing = nextParams[id];
        if (existing && Number.isFinite(value) && existing.value !== value) {
            nextParams[id] = { ...existing, value };
            changed = true;
        }
    }
    if (!changed) return doc;
    return {
        ...doc,
        sketch: {
            ...doc.sketch,
            parameters: nextParams,
        },
    };
}

function allPointRefs(doc: WhiteboardDocument): PointFeatureRef[] {
    return Object.keys(doc.sketch.points)
        .sort()
        .map((pointId) => ({ kind: "point" as const, pointId }));
}

function mapPoint(pt: Pair, transform: AsyTransform | undefined): Point {
    if (!transform) return [pt[0], pt[1]];
    return [pt[0] * transform.scale + transform.offset[0], pt[1] * transform.scale + transform.offset[1]];
}

export function animateWhiteboardSketch(
    initialDoc: WhiteboardDocument,
    solveStep: (seconds: number) => WhiteboardSolveStep,
    options: AnimateWhiteboardOptions = {},
): AnimatedWhiteboardSketch {
    const solver = new DampedLeastSquaresSolver();
    const traceDt = Math.max(0.02, options.traceStepSeconds ?? 0.08);
    const allRefs = allPointRefs(initialDoc);

    let lastTime = -Infinity;
    let lastDoc: WhiteboardDocument = initialDoc;
    let lastPoints: Record<string, Pair> | undefined;
    let lastTransform: AsyTransform | undefined = options.fitTransform;
    let lastSignature = "";
    const traceCache: Array<{ t: number; doc: WhiteboardDocument }> = [];

    function resetCache(): void {
        lastTime = -Infinity;
        lastDoc = initialDoc;
        lastPoints = undefined;
        lastSignature = "";
        traceCache.length = 0;
    }

    function computeSignature(): string {
        const probe = withSampleTime(0, () => solveStep(0));
        return JSON.stringify({
            p: probe.parameters ?? null,
            d: probe.drivers.map((dr) => [dr.feature, dr.target]),
        });
    }

    function solveOne(
        baseDoc: WhiteboardDocument,
        seconds: number,
        initialPoints?: Readonly<Record<string, Pair>>,
    ): WhiteboardDocument {
        const step = withSampleTime(seconds, () => solveStep(seconds));
        const withParams = applyScalarParameters(baseDoc, step.parameters);
        const res = solveWhiteboardDocument(
            withParams,
            {
                affected: step.affected ?? allRefs,
                drivers: step.drivers,
                initialPoints,
                mode: "preview",
            },
            solver,
        );
        return res.document ?? withParams;
    }

    function solveAt(rawSeconds: number): WhiteboardDocument {
        const seconds = Math.max(0, rawSeconds);
        const sig = computeSignature();
        if (sig !== lastSignature) {
            resetCache();
            lastSignature = sig;
        }

        if (Math.abs(seconds - lastTime) < 1e-6) {
            return lastDoc;
        }

        let currentDoc: WhiteboardDocument;
        if (seconds > lastTime && seconds - lastTime <= 0.15 && lastTime >= 0) {
            currentDoc = solveOne(lastDoc, seconds, lastPoints);
        } else {
            // Deterministic clean multi-step solve from initialDoc on backward seeks or large jumps
            const steps = seconds <= 1e-6 ? 1 : Math.max(1, Math.min(48, Math.ceil(seconds / 0.12)));
            currentDoc = initialDoc;
            let warm: Record<string, Pair> | undefined = snapshotPoints(initialDoc);
            for (let i = 1; i <= steps; i++) {
                const t = (seconds * i) / steps;
                currentDoc = solveOne(currentDoc, t, warm);
                warm = snapshotPoints(currentDoc);
            }
        }

        lastTime = seconds;
        lastDoc = currentDoc;
        lastPoints = snapshotPoints(currentDoc);
        return currentDoc;
    }

    function ensureTraceUpTo(seconds: number): void {
        const sig = computeSignature();
        if (sig !== lastSignature) {
            resetCache();
            lastSignature = sig;
        }
        if (traceCache.length === 0) {
            const doc0 = solveOne(initialDoc, 0, snapshotPoints(initialDoc));
            traceCache.push({ t: 0, doc: doc0 });
        }
        while (traceCache[traceCache.length - 1]!.t + 1e-6 < seconds) {
            const prev = traceCache[traceCache.length - 1]!;
            const nextT = Math.min(seconds, prev.t + traceDt);
            const nextDoc = solveOne(prev.doc, nextT, snapshotPoints(prev.doc));
            traceCache.push({ t: nextT, doc: nextDoc });
        }
    }

    function resolveTransform(doc: WhiteboardDocument): AsyTransform | undefined {
        if (options.fitTransform) return options.fitTransform;
        if (options.fitView) {
            const converted = fromAsyScene(resolveWhiteboardDocument(doc), { fitView: options.fitView });
            lastTransform = converted.transform;
            return converted.transform;
        }
        return lastTransform;
    }

    const sketchMobject = derived((seconds) => {
        const doc = solveAt(seconds);
        const asyScene = resolveWhiteboardDocument(doc);
        const converted = fromAsyScene(asyScene, {
            transform: options.fitTransform,
            fitView: options.fitTransform ? undefined : options.fitView,
            defaultColor: options.defaultColor,
        });
        lastTransform = converted.transform;

        const children: Mobject[] = [];

        if (options.tracePoints && options.tracePoints.length > 0 && seconds > 1e-4) {
            ensureTraceUpTo(seconds);
            for (const trace of options.tracePoints) {
                const pts: Point[] = [];
                for (const sample of traceCache) {
                    if (sample.t > seconds + 1e-6) break;
                    const p = sample.doc.sketch.points[trace.pointId]?.at;
                    if (!p) continue;
                    const mapped = mapPoint(p, converted.transform);
                    const prev = pts[pts.length - 1];
                    if (!prev || Math.hypot(prev[0] - mapped[0], prev[1] - mapped[1]) > 1e-3) {
                        pts.push(mapped);
                    }
                }
                const currentPt = doc.sketch.points[trace.pointId]?.at;
                if (currentPt) {
                    const mappedCurrent = mapPoint(currentPt, converted.transform);
                    const prev = pts[pts.length - 1];
                    if (!prev || Math.hypot(prev[0] - mappedCurrent[0], prev[1] - mappedCurrent[1]) > 1e-3) {
                        pts.push(mappedCurrent);
                    }
                }
                if (pts.length >= 2) {
                    children.push(
                        polyline(pts, {
                            stroke: trace.stroke ?? "#ffd27d",
                            strokeWidth: trace.strokeWidth ?? 0.045,
                        }),
                    );
                }
            }
        }

        children.push(converted.root);
        return group(children);
    });

    return {
        sketchMobject,
        pointAt(pointId: string): Point {
            const doc = solveAt(sampleTime());
            const pt = doc.sketch.points[pointId]?.at;
            if (!pt) return [0, 0];
            return mapPoint(pt, resolveTransform(doc));
        },
        documentAt(seconds: number): WhiteboardDocument {
            return solveAt(seconds);
        },
        resetCache,
    };
}

/**
 * Build a ready-to-solve constrained sliding ladder mechanism:
 * - Fixed perpendicular rails: vertical wall `O--W` and horizontal floor `O--F`.
 * - Ladder `A--B` of fixed distance `L` (`ladder-length`), with `A` on the wall and `B` on the floor.
 * - Midpoint `M` constrained to lie on `A--B` at distance `L/2` from both `A` and `B`,
 *   tracing a quarter-circle arc of radius `L/2` centered at `O`.
 */
export function createSlidingLadderDocument(
    options: { length?: number; initialFootX?: number } = {},
): WhiteboardDocument {
    const length = options.length ?? 4;
    const footX = Math.min(length - 0.2, Math.max(0.2, options.initialFootX ?? 0.8));
    const wallY = Math.sqrt(Math.max(0.01, length * length - footX * footX));
    const railLen = Math.max(5.2, length + 1.2);

    return {
        schemaVersion: WHITEBOARD_SCHEMA_VERSION,
        items: [
            {
                id: "item-wall",
                kind: "sketch-curve",
                curveId: "rail-wall",
                pen: { color: { r: 0.48, g: 0.57, b: 0.72 }, lineWidth: 0.05 },
            },
            {
                id: "item-floor",
                kind: "sketch-curve",
                curveId: "rail-floor",
                pen: { color: { r: 0.48, g: 0.57, b: 0.72 }, lineWidth: 0.05 },
            },
            {
                id: "item-ladder",
                kind: "sketch-curve",
                curveId: "seg-ladder",
                pen: { color: { r: 0.46, g: 0.72, b: 1 }, lineWidth: 0.07 },
            },
            {
                id: "item-origin-dot",
                kind: "sketch-point-marker",
                pointId: "O",
                pen: { color: { r: 0.75, g: 0.82, b: 0.92 }, lineWidth: 0.032 },
            },
            {
                id: "item-top-dot",
                kind: "sketch-point-marker",
                pointId: "A",
                pen: { color: { r: 0.44, g: 0.88, b: 0.74 }, lineWidth: 0.042 },
            },
            {
                id: "item-foot-dot",
                kind: "sketch-point-marker",
                pointId: "B",
                pen: { color: { r: 0.99, g: 0.55, b: 0.49 }, lineWidth: 0.042 },
            },
            {
                id: "item-mid-dot",
                kind: "sketch-point-marker",
                pointId: "M",
                pen: { color: { r: 1, g: 0.82, b: 0.49 }, lineWidth: 0.045 },
            },
        ],
        sketch: {
            points: {
                O: { id: "O", at: [0, 0] },
                W: { id: "W", at: [0, railLen] },
                F: { id: "F", at: [railLen, 0] },
                A: { id: "A", at: [0, wallY] },
                B: { id: "B", at: [footX, 0] },
                M: { id: "M", at: [footX / 2, wallY / 2] },
            },
            parameters: {
                "ladder-length": { id: "ladder-length", name: "L", value: length, unit: "length" },
                "half-length": { id: "half-length", name: "L/2", value: length / 2, unit: "length" },
            },
            curves: {
                "rail-wall": { id: "rail-wall", kind: "segment", start: "O", end: "W" },
                "rail-floor": { id: "rail-floor", kind: "segment", start: "O", end: "F" },
                "seg-ladder": { id: "seg-ladder", kind: "segment", start: "A", end: "B" },
            },
            constraints: {
                "fix-O": { id: "fix-O", kind: "fixed-point", point: { kind: "point", pointId: "O" }, at: [0, 0], enabled: true, origin: "explicit" },
                "fix-W": { id: "fix-W", kind: "fixed-point", point: { kind: "point", pointId: "W" }, at: [0, railLen], enabled: true, origin: "explicit" },
                "fix-F": { id: "fix-F", kind: "fixed-point", point: { kind: "point", pointId: "F" }, at: [railLen, 0], enabled: true, origin: "explicit" },
                "A-on-wall": { id: "A-on-wall", kind: "point-on-curve", point: { kind: "point", pointId: "A" }, curveId: "rail-wall", enabled: true, origin: "explicit" },
                "B-on-floor": { id: "B-on-floor", kind: "point-on-curve", point: { kind: "point", pointId: "B" }, curveId: "rail-floor", enabled: true, origin: "explicit" },
                "len-AB": {
                    id: "len-AB",
                    kind: "distance",
                    a: { kind: "point", pointId: "A" },
                    b: { kind: "point", pointId: "B" },
                    value: "ladder-length",
                    enabled: true,
                    origin: "explicit",
                },
                "M-on-ladder": { id: "M-on-ladder", kind: "point-on-curve", point: { kind: "point", pointId: "M" }, curveId: "seg-ladder", enabled: true, origin: "explicit" },
                "len-AM": {
                    id: "len-AM",
                    kind: "distance",
                    a: { kind: "point", pointId: "A" },
                    b: { kind: "point", pointId: "M" },
                    value: "half-length",
                    enabled: true,
                    origin: "explicit",
                },
                "len-BM": {
                    id: "len-BM",
                    kind: "distance",
                    a: { kind: "point", pointId: "B" },
                    b: { kind: "point", pointId: "M" },
                    value: "half-length",
                    enabled: true,
                    origin: "explicit",
                },
            },
        },
    };
}
