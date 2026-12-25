import { lerpColor } from "./color";
import { derived, formatCoord, group, type PathStyle } from "./geometry";
import type { Mobject, Point } from "./scene";

const DEFAULT_FIELD_PALETTE: readonly string[] = ["#5d7fa8", "#6fd4ff", "#71e0bd", "#ffd27d", "#ff857b"];
const PALETTE_BUCKETS = 12;
const SINGULARITY_CLAMP = 1e6;

export interface VectorFieldOptions {
    readonly x?: readonly [number, number];
    readonly y?: readonly [number, number];
    readonly step?: number;
    readonly xStep?: number;
    readonly yStep?: number;
    readonly maxLength?: number;
    readonly scale?: number;
    readonly color?: string | ((magnitude: number) => string);
    readonly palette?: readonly string[];
    readonly strokeWidth?: number;
    readonly tip?: number;
    readonly minMagnitude?: number;
    readonly at?: Point;
}

export interface ContourPlotOptions {
    readonly x?: readonly [number, number];
    readonly y?: readonly [number, number];
    readonly levels: readonly number[];
    readonly resolution?: number | readonly [number, number];
    readonly stroke?: string | ((level: number, index: number) => string);
    readonly strokeWidth?: number | ((level: number) => number);
    readonly dash?: readonly number[] | ((level: number) => readonly number[] | undefined);
    readonly at?: Point;
}

export interface StreamlinesOptions {
    readonly seeds: readonly Point[];
    readonly steps?: number;
    readonly stepSize?: number;
    readonly bounds?: readonly [minX: number, minY: number, maxX: number, maxY: number];
    readonly sinks?: readonly Point[];
    readonly stopRadius?: number;
    readonly stroke?: string;
    readonly strokeWidth?: number;
    readonly dash?: readonly number[];
    readonly arrows?: boolean;
    readonly arrowEvery?: number;
    readonly tip?: number;
    readonly at?: Point;
}

function pt(x: number, y: number): string {
    return `${formatCoord(x)} ${formatCoord(y)}`;
}

function chevron(x: number, y: number, ux: number, uy: number, size: number): string {
    const bx = x - ux * size;
    const by = y - uy * size;
    const wx = -uy * size * 0.52;
    const wy = ux * size * 0.52;
    return `M ${pt(bx + wx, by + wy)} L ${pt(x, y)} L ${pt(bx - wx, by - wy)}`;
}

function strokePath(d: string, stroke: string, strokeWidth: number, dash?: readonly number[]): Mobject {
    const style: PathStyle =
        dash && dash.length > 0
            ? { stroke, strokeWidth, fill: "none", fillOpacity: 1, dash: [...dash] }
            : { stroke, strokeWidth, fill: "none", fillOpacity: 1 };
    return { at: [0, 0], geometry: { kind: "path", path: d, style } };
}

function samplePalette(palette: readonly string[], t: number): string {
    if (palette.length === 0) return "#6fd4ff";
    if (palette.length === 1) return palette[0]!;
    const clamped = Math.max(0, Math.min(1, t));
    const scaled = clamped * (palette.length - 1);
    const idx = Math.min(palette.length - 2, Math.floor(scaled));
    return lerpColor(palette[idx]!, palette[idx + 1]!, scaled - idx);
}

export function vectorField(
    fn: (x: number, y: number, seconds: number) => Point,
    options: VectorFieldOptions = {},
): Mobject {
    const [xMin, xMax] = options.x ?? [-7, 7];
    const [yMin, yMax] = options.y ?? [-3.8, 3.8];
    const step = options.step ?? 0.85;
    const xStep = options.xStep ?? step;
    const yStep = options.yStep ?? step;
    const maxLength = options.maxLength ?? 0.62;
    const fieldScale = options.scale ?? 0.35;
    const strokeWidth = options.strokeWidth ?? 0.032;
    const tip = options.tip ?? 0.14;
    const minMagnitude = options.minMagnitude ?? 1e-6;
    const palette = options.palette && options.palette.length > 0 ? options.palette : DEFAULT_FIELD_PALETTE;
    const paletteColors = Array.from({ length: PALETTE_BUCKETS }, (_, i) =>
        samplePalette(palette, (i + 0.5) / PALETTE_BUCKETS),
    );

    return derived(
        (seconds) => {
            const buckets = new Map<string, string[]>();
            const push = (color: string, segment: string) => {
                let list = buckets.get(color);
                if (!list) {
                    list = [];
                    buckets.set(color, list);
                }
                list.push(segment);
            };

            for (let gx = xMin; gx <= xMax + 1e-9; gx += xStep) {
                for (let gy = yMin; gy <= yMax + 1e-9; gy += yStep) {
                    const [vx, vy] = fn(gx, gy, seconds);
                    if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
                    const mag = Math.hypot(vx, vy);
                    if (mag < minMagnitude) continue;
                    const norm = Math.tanh((mag * fieldScale) / maxLength);
                    const len = maxLength * norm;
                    if (len < 1e-4) continue;

                    const ux = vx / mag;
                    const uy = vy / mag;
                    const half = len * 0.5;
                    const x0 = gx - ux * half;
                    const y0 = gy - uy * half;
                    const x1 = gx + ux * half;
                    const y1 = gy + uy * half;
                    const head = Math.min(tip, len * 0.45);

                    const color =
                        typeof options.color === "string"
                            ? options.color
                            : typeof options.color === "function"
                              ? options.color(mag)
                              : paletteColors[Math.min(PALETTE_BUCKETS - 1, Math.floor(norm * PALETTE_BUCKETS))]!;

                    push(color, `M ${pt(x0, y0)} L ${pt(x1, y1)} ${chevron(x1, y1, ux, uy, head)}`);
                }
            }

            const paths: Mobject[] = [];
            for (const [color, segments] of buckets) {
                paths.push(strokePath(segments.join(" "), color, strokeWidth));
            }
            return group(paths);
        },
        { at: options.at },
    );
}

const PROBE_OFFSETS: readonly Point[] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
];

function clampFieldValue(v: number): number {
    return Math.max(-SINGULARITY_CLAMP, Math.min(SINGULARITY_CLAMP, v));
}

function safeSampleScalar(
    fn: (x: number, y: number, seconds: number) => number,
    x: number,
    y: number,
    seconds: number,
    epsX: number,
    epsY: number,
): number {
    const v = fn(x, y, seconds);
    if (!Number.isNaN(v)) return clampFieldValue(v);
    let sum = 0,
        count = 0;
    for (const [ox, oy] of PROBE_OFFSETS) {
        const s = fn(x + ox * epsX, y + oy * epsY, seconds);
        if (!Number.isNaN(s)) {
            sum += clampFieldValue(s);
            count++;
        }
    }
    return count ? sum / count : 0;
}

function interpEdge(va: number, vb: number, level: number): number {
    const denom = vb - va;
    if (Math.abs(denom) < 1e-12) return 0.5;
    return Math.max(0, Math.min(1, (level - va) / denom));
}

const MS_PAIR = [255, 12, 1, 13, 6, 255, 2, 14, 11, 2, 255, 6, 7, 1, 12, 255] as const;

function chainSegments(
    segments: readonly { readonly aKey: number; readonly bKey: number; readonly a: Point; readonly b: Point }[],
): string {
    if (segments.length === 0) return "";
    const adj = new Map<number, number[]>();
    const addAdj = (key: number, segIdx: number) => {
        let list = adj.get(key);
        if (!list) {
            list = [];
            adj.set(key, list);
        }
        list.push(segIdx);
    };
    for (let i = 0; i < segments.length; i++) {
        addAdj(segments[i]!.aKey, i);
        addAdj(segments[i]!.bKey, i);
    }

    const visited = new Uint8Array(segments.length);
    const parts: string[] = [];

    const trace = (startSeg: number, startKey: number) => {
        const seg0 = segments[startSeg]!;
        visited[startSeg] = 1;
        let currentKey = seg0.aKey === startKey ? seg0.bKey : seg0.aKey;
        const pts: Point[] = seg0.aKey === startKey ? [seg0.a, seg0.b] : [seg0.b, seg0.a];

        while (true) {
            const incident = adj.get(currentKey);
            if (!incident) break;
            let nextSeg = -1;
            for (const candidate of incident) {
                if (!visited[candidate]) {
                    nextSeg = candidate;
                    break;
                }
            }
            if (nextSeg === -1) break;
            visited[nextSeg] = 1;
            const seg = segments[nextSeg]!;
            if (seg.aKey === currentKey) {
                pts.push(seg.b);
                currentKey = seg.bKey;
            } else {
                pts.push(seg.a);
                currentKey = seg.aKey;
            }
        }

        const closed = currentKey === startKey && pts.length > 2;
        const lastIdx = closed ? pts.length - 1 : pts.length;
        let d = `M ${pt(pts[0]![0], pts[0]![1])}`;
        for (let i = 1; i < lastIdx; i++) {
            d += ` L ${pt(pts[i]![0], pts[i]![1])}`;
        }
        if (closed) d += " Z";
        parts.push(d);
    };

    for (const [key, incident] of adj) {
        if (incident.length === 1 && !visited[incident[0]!]) {
            trace(incident[0]!, key);
        }
    }
    for (let i = 0; i < segments.length; i++) {
        if (!visited[i]) trace(i, segments[i]!.aKey);
    }
    return parts.join(" ");
}

export function contourPlot(
    fn: (x: number, y: number, seconds: number) => number,
    options: ContourPlotOptions,
): Mobject {
    const [xMin, xMax] = options.x ?? [-7.5, 7.5];
    const [yMin, yMax] = options.y ?? [-4.2, 4.2];
    const [nx, ny]: readonly [number, number] =
        options.resolution === undefined
            ? [72, 42]
            : typeof options.resolution === "number"
              ? [options.resolution, Math.max(2, Math.round(options.resolution * ((yMax - yMin) / (xMax - xMin))))]
              : options.resolution;

    if (nx < 2 || ny < 2) throw new RangeError("Contour resolution must be at least 2 in each dimension.");
    const levels = [...options.levels];

    return derived(
        (seconds) => {
            const cols = nx + 1;
            const rows = ny + 1;
            const dx = (xMax - xMin) / nx;
            const dy = (yMax - yMin) / ny;
            const epsX = dx * 1e-4;
            const epsY = dy * 1e-4;
            const grid = new Float64Array(cols * rows);

            for (let iy = 0; iy < rows; iy++) {
                const y = yMin + iy * dy;
                const rowOffset = iy * cols;
                for (let ix = 0; ix < cols; ix++) {
                    const x = xMin + ix * dx;
                    grid[rowOffset + ix] = safeSampleScalar(fn, x, y, seconds, epsX, epsY);
                }
            }

            const hEdgeOffset = cols * rows;
            const levelPaths: Mobject[] = [];

            for (let li = 0; li < levels.length; li++) {
                const level = levels[li]!;
                const segments: { aKey: number; bKey: number; a: Point; b: Point }[] = [];

                for (let iy = 0; iy < ny; iy++) {
                    const y0 = yMin + iy * dy;
                    const y1 = y0 + dy;
                    const r0 = iy * cols;
                    const r1 = (iy + 1) * cols;

                    for (let ix = 0; ix < nx; ix++) {
                        const v0 = grid[r0 + ix]!;
                        const v1 = grid[r0 + ix + 1]!;
                        const v2 = grid[r1 + ix + 1]!;
                        const v3 = grid[r1 + ix]!;

                        const mask =
                            (v0 >= level ? 1 : 0) |
                            (v1 >= level ? 2 : 0) |
                            (v2 >= level ? 4 : 0) |
                            (v3 >= level ? 8 : 0);
                        if (mask === 0 || mask === 15) continue;

                        const x0 = xMin + ix * dx;
                        const x1 = x0 + dx;

                        const edgePoint = (edge: number): { key: number; point: Point } => {
                            switch (edge) {
                                case 0:
                                    return { key: r0 + ix, point: [x0 + interpEdge(v0, v1, level) * dx, y0] };
                                case 1:
                                    return {
                                        key: hEdgeOffset + r0 + ix + 1,
                                        point: [x1, y0 + interpEdge(v1, v2, level) * dy],
                                    };
                                case 2:
                                    return { key: r1 + ix, point: [x0 + interpEdge(v3, v2, level) * dx, y1] };
                                default:
                                    return {
                                        key: hEdgeOffset + r0 + ix,
                                        point: [x0, y0 + interpEdge(v0, v3, level) * dy],
                                    };
                            }
                        };

                        const emit = (eA: number, eB: number) => {
                            const pA = edgePoint(eA);
                            const pB = edgePoint(eB);
                            segments.push({ aKey: pA.key, bKey: pB.key, a: pA.point, b: pB.point });
                        };

                        if (mask === 5 || mask === 10) {
                            const high = (v0 + v1 + v2 + v3) * 0.25 >= level;
                            if (mask === 5) {
                                emit(3, high ? 2 : 0);
                                emit(high ? 0 : 1, high ? 1 : 2);
                            } else {
                                emit(0, high ? 3 : 1);
                                emit(2, high ? 1 : 3);
                            }
                        } else {
                            const code = MS_PAIR[mask]!;
                            emit(code >> 2, code & 3);
                        }
                    }
                }

                const d = chainSegments(segments);
                if (!d) continue;

                const stroke =
                    typeof options.stroke === "function"
                        ? options.stroke(level, li)
                        : (options.stroke ?? (level > 0 ? "#ff9c8a" : level < 0 ? "#76b7ff" : "#d8e2f0"));
                const strokeWidth =
                    typeof options.strokeWidth === "function"
                        ? options.strokeWidth(level)
                        : (options.strokeWidth ?? 0.032);
                const dash = typeof options.dash === "function" ? options.dash(level) : options.dash;

                levelPaths.push(strokePath(d, stroke, strokeWidth, dash));
            }

            return group(levelPaths);
        },
        { at: options.at },
    );
}

export function streamlines(
    fn: (x: number, y: number, seconds: number) => Point,
    options: StreamlinesOptions,
): Mobject {
    const seeds = options.seeds.map(([x, y]): Point => [x, y]);
    const steps = options.steps ?? 180;
    const h = options.stepSize ?? 0.08;
    const [minX, minY, maxX, maxY] = options.bounds ?? [-8, -4.5, 8, 4.5];
    const sinks = options.sinks?.map(([x, y]): Point => [x, y]) ?? [];
    const stopRadiusSq = (options.stopRadius ?? 0.22) ** 2;
    const stroke = options.stroke ?? "#76b7ff";
    const strokeWidth = options.strokeWidth ?? 0.032;
    const arrows = options.arrows ?? true;
    const arrowEvery = Math.max(2, options.arrowEvery ?? 24);
    const tip = options.tip ?? 0.14;

    return derived(
        (seconds) => {
            const unitField = (x: number, y: number): Point | undefined => {
                const [vx, vy] = fn(x, y, seconds);
                if (!Number.isFinite(vx) || !Number.isFinite(vy)) return undefined;
                const mag = Math.hypot(vx, vy);
                if (mag < 1e-7) return undefined;
                return [vx / mag, vy / mag];
            };

            const parts: string[] = [];

            for (const seed of seeds) {
                let x = seed[0];
                let y = seed[1];
                if (x < minX || x > maxX || y < minY || y > maxY) continue;
                const pts: Point[] = [[x, y]];

                for (let step = 0; step < steps; step++) {
                    const k1 = unitField(x, y);
                    if (!k1) break;
                    const k2 = unitField(x + 0.5 * h * k1[0], y + 0.5 * h * k1[1]);
                    if (!k2) break;
                    const k3 = unitField(x + 0.5 * h * k2[0], y + 0.5 * h * k2[1]);
                    if (!k3) break;
                    const k4 = unitField(x + h * k3[0], y + h * k3[1]);
                    if (!k4) break;

                    const nx = x + (h / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
                    const ny = y + (h / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
                    if (!Number.isFinite(nx) || !Number.isFinite(ny)) break;
                    if (Math.hypot(nx - x, ny - y) < 1e-6) break;

                    if (nx < minX || nx > maxX || ny < minY || ny > maxY) {
                        let t = 1;
                        if (nx < minX && nx !== x) t = Math.min(t, (minX - x) / (nx - x));
                        if (nx > maxX && nx !== x) t = Math.min(t, (maxX - x) / (nx - x));
                        if (ny < minY && ny !== y) t = Math.min(t, (minY - y) / (ny - y));
                        if (ny > maxY && ny !== y) t = Math.min(t, (maxY - y) / (ny - y));
                        if (t > 1e-4) pts.push([x + (nx - x) * t, y + (ny - y) * t]);
                        break;
                    }

                    pts.push([nx, ny]);
                    x = nx;
                    y = ny;

                    let hitSink = false;
                    for (const [kx, ky] of sinks) {
                        const dx = x - kx;
                        const dy = y - ky;
                        if (dx * dx + dy * dy <= stopRadiusSq) {
                            hitSink = true;
                            break;
                        }
                    }
                    if (hitSink) break;
                }

                if (pts.length < 2) continue;
                let d = `M ${pt(pts[0]![0], pts[0]![1])}`;
                for (let i = 1; i < pts.length; i++) {
                    d += ` L ${pt(pts[i]![0], pts[i]![1])}`;
                }
                parts.push(d);

                if (arrows) {
                    const indices: number[] = [];
                    for (let i = Math.floor(arrowEvery / 2); i < pts.length - 1; i += arrowEvery) {
                        indices.push(i);
                    }
                    if (indices.length === 0 && pts.length >= 4) {
                        indices.push(Math.floor(pts.length / 2));
                    }
                    for (const idx of indices) {
                        const prev = pts[Math.max(0, idx - 1)]!;
                        const curr = pts[idx]!;
                        const next = pts[Math.min(pts.length - 1, idx + 1)]!;
                        const tx = next[0] - prev[0];
                        const ty = next[1] - prev[1];
                        const tLen = Math.hypot(tx, ty);
                        if (tLen < 1e-6) continue;
                        parts.push(chevron(curr[0], curr[1], tx / tLen, ty / tLen, tip));
                    }
                }
            }

            return strokePath(parts.join(" "), stroke, strokeWidth, options.dash);
        },
        { at: options.at },
    );
}
