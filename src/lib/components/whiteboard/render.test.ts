import { describe, expect, test } from "bun:test";
import { makePath, type Pair, type Scene } from "#lib/asy/scene/index.js";
import {
    gridLines,
    isRotationHandleAt,
    isArcGuideAt,
    isScreenPointInRect,
    dotRadius,
    penStroke,
    projectedArc,
    projectedEllipseArc,
    projectedPath,
    renderWhiteboard,
    resizeHandleAt,
    type WhiteboardPalette,
    type WhiteboardRenderSnapshot,
} from "./render";

const palette: WhiteboardPalette = {
    background: "#fff",
    foreground: "#111",
    inverseInk: "#191c1e",
    border: "#ddd",
    primary: "#36c",
    isDark: false,
};

const project = (point: Pair): Pair => [100 + point[0] * 10, 100 - point[1] * 10];

class RecordingContext {
    calls: string[] = [];
    strokeStyle: string | CanvasGradient | CanvasPattern = "";
    fillStyle: string | CanvasGradient | CanvasPattern = "";
    lineWidth = 1;
    globalAlpha = 1;
    lineJoin: CanvasLineJoin = "miter";
    lineCap: CanvasLineCap = "butt";
    font = "";
    textAlign: CanvasTextAlign = "start";
    textBaseline: CanvasTextBaseline = "alphabetic";

    save() {
        this.calls.push("save");
    }
    restore() {
        this.calls.push("restore");
    }
    beginPath() {
        this.calls.push("beginPath");
    }
    closePath() {
        this.calls.push("closePath");
    }
    moveTo(x: number, y: number) {
        this.calls.push(`moveTo:${x},${y}`);
    }
    lineTo(x: number, y: number) {
        this.calls.push(`lineTo:${x},${y}`);
    }
    bezierCurveTo() {
        this.calls.push("bezierCurveTo");
    }
    arc(_x: number, _y: number, radius: number) {
        this.calls.push(`arc:${radius}`);
    }
    fill() {
        this.calls.push("fill");
    }
    stroke() {
        this.calls.push("stroke");
    }
    fillRect() {
        this.calls.push("fillRect");
    }
    strokeRect() {
        this.calls.push("strokeRect");
    }
    clearRect() {
        this.calls.push("clearRect");
    }
    roundRect() {
        this.calls.push("roundRect");
    }
    fillText(text: string) {
        this.calls.push(`fillText:${text}`);
    }
    setLineDash(dash: number[]) {
        this.calls.push(`dash:${dash.join(",")}`);
    }
    setTransform(a: number) {
        this.calls.push(`setTransform:${a}`);
    }
}

describe("projected geometry", () => {
    test("straight, closed, and spline paths become reusable commands", () => {
        const straight = projectedPath(
            makePath([
                [0, 0],
                [1, 0],
                [1, 1],
            ]),
            project,
        );
        expect(straight.map((command) => command.kind)).toEqual(["move", "line", "line"]);
        expect(straight[1]).toEqual({ kind: "line", point: [110, 100] });

        const closed = projectedPath(
            makePath(
                [
                    [0, 0],
                    [1, 0],
                    [0, 1],
                ],
                { cyclic: true },
            ),
            project,
        );
        expect(closed.at(-1)?.kind).toBe("close");

        const spline = projectedPath(
            makePath(
                [
                    [0, 0],
                    [1, 1],
                    [2, 0],
                ],
                { join: ".." },
            ),
            project,
        );
        expect(spline.some((command) => command.kind === "curve")).toBe(true);
    });

    test("a full compass arc covers the full circle", () => {
        const points = projectedArc([0, 0], 1, 0, 360, project, 4);
        expect(points).toHaveLength(5);
        expect(points[0]).toEqual([110, 100]);
        expect(points[2]).toEqual([90, 100]);
    });

    test("projects affine ellipse basis vectors", () => {
        const points = projectedEllipseArc([1, 1], [2, 1], [-1, 2], 0, 360, project, 4);
        expect(points).toHaveLength(5);
        expect(points[0]).toEqual(project([3, 2]));
        expect(points[1][0]).toBeCloseTo(project([0, 3])[0]);
        expect(points[1][1]).toBeCloseTo(project([0, 3])[1]);
    });

    test("grid adapts to the current camera", () => {
        const lines = gridLines({ width: 200, height: 200, scale: 40, origin: [100, 100] });
        expect(lines.vertical).toContain(0);
        expect(lines.horizontal).toContain(0);
    });

    test("selection controls expose their canvas hit regions", () => {
        const handles = [{ screen: [20, 30] as Pair, corner: "nw" }];
        expect(resizeHandleAt([29, 39], handles)?.corner).toBe("nw");
        expect(resizeHandleAt([31, 30], handles)).toBeUndefined();
        expect(isRotationHandleAt([50, 59], { stemStart: [50, 70], screen: [50, 50] })).toBe(true);
        expect(isRotationHandleAt([50, 61], { stemStart: [50, 70], screen: [50, 50] })).toBe(false);
        expect(isArcGuideAt([80, 50], { center: [50, 50], radius: 30 })).toBe(true);
        expect(isArcGuideAt([70, 50], { center: [50, 50], radius: 30 })).toBe(false);
        expect(
            isArcGuideAt([50, 30], {
                center: [50, 50],
                points: [
                    [20, 50],
                    [50, 20],
                    [80, 50],
                    [50, 80],
                    [20, 50],
                ],
            }),
        ).toBe(true);
        expect(isScreenPointInRect([30, 40], { x: 20, y: 30, width: 20, height: 20 })).toBe(true);
        expect(isScreenPointInRect([41, 40], { x: 20, y: 30, width: 20, height: 20 })).toBe(false);
    });
});

describe("adaptive pen styles", () => {
    test("default and black ink use the theme foreground", () => {
        expect(penStroke(undefined, palette, 40).color).toBe("#111");
        expect(penStroke({ namedColor: "black" }, palette, 40).color).toBe("#111");
    });

    test("white ink becomes dark ink only in dark mode and colors remain authored", () => {
        const dark = { ...palette, isDark: true, foreground: "#eee" };
        expect(penStroke({ namedColor: "white" }, dark, 40).color).toBe("#191c1e");
        expect(penStroke({ namedColor: "red" }, dark, 40).color).toBe("rgb(255,0,0)");
        expect(penStroke({ dash: "dashed", opacity: 0.5, lineWidth: 0.075 }, dark, 40)).toMatchObject({
            dash: [6, 4],
            opacity: 0.5,
        });
        expect(penStroke({ lineWidth: 0.075 }, dark, 40).width).toBeCloseTo(3, 9);
    });

    test("stroke widths scale with the viewport around the 100% reference", () => {
        expect(penStroke({ lineWidth: 0.075 }, palette, 40).width).toBeCloseTo(3, 9);
        expect(penStroke({ lineWidth: 0.075 }, palette, 80).width).toBeCloseTo(6, 9);
        expect(penStroke({ lineWidth: 0.075 }, palette, 8).width).toBeCloseTo(0.6, 9);
    });

    test("dots scale linearly from the default pen baseline", () => {
        expect(dotRadius(penStroke({ lineWidth: 0.025 }, palette, 40))).toBe(3.5);
        expect(dotRadius(penStroke({ lineWidth: 0.05 }, palette, 40))).toBe(7);
        expect(dotRadius(penStroke({ lineWidth: 0.1 }, palette, 40))).toBe(14);
    });
});

describe("Canvas 2D rendering", () => {
    test("reuses cached Path2D geometry until the path or viewport changes", () => {
        const originalPath2D = Object.getOwnPropertyDescriptor(globalThis, "Path2D");
        let constructions = 0;
        class MockPath2D {
            constructor() {
                constructions++;
            }
            moveTo() {}
            lineTo() {}
            bezierCurveTo() {}
            closePath() {}
        }
        Object.defineProperty(globalThis, "Path2D", { configurable: true, value: MockPath2D });
        try {
            const path = makePath(
                [
                    [0, 0],
                    [1, 0],
                    [0, 1],
                ],
                { cyclic: true },
            );
            const snapshot: WhiteboardRenderSnapshot = {
                scene: { elements: [{ id: "path-cache-test", kind: "fill", path }] },
                viewport: { width: 200, height: 200, scale: 40, origin: [100, 100] },
                showGrid: false,
                transparent: false,
                palette,
            };
            const context = new RecordingContext();
            renderWhiteboard(context as unknown as CanvasRenderingContext2D, snapshot);
            renderWhiteboard(context as unknown as CanvasRenderingContext2D, snapshot);
            expect(constructions).toBe(1);

            path.nodes[1] = [2, 0];
            renderWhiteboard(context as unknown as CanvasRenderingContext2D, snapshot);
            expect(constructions).toBe(2);
        } finally {
            if (originalPath2D) Object.defineProperty(globalThis, "Path2D", originalPath2D);
            else Reflect.deleteProperty(globalThis, "Path2D");
        }
    });

    test("renders every editable element and high-DPI overlay in order", () => {
        const path = makePath(
            [
                [0, 0],
                [1, 1],
                [2, 0],
            ],
            { join: ".." },
        );
        const scene: Scene = {
            elements: [
                { id: "path", kind: "path", path, pen: { dash: "dashed" } },
                {
                    id: "fill",
                    kind: "fill",
                    path: makePath(
                        [
                            [0, 0],
                            [1, 0],
                            [0, 1],
                        ],
                        { cyclic: true },
                    ),
                },
                { id: "circle", kind: "circle", center: [0, 0], radius: 1 },
                { id: "arc", kind: "arc", center: [0, 0], radius: 1, angle1: 0, angle2: 90 },
                { id: "ellipse", kind: "ellipse", center: [0, 0], axisX: [2, 0], axisY: [0, 1] },
                {
                    id: "elliptical-arc",
                    kind: "elliptical-arc",
                    center: [0, 0],
                    axisX: [2, 0],
                    axisY: [0, 1],
                    angle1: 0,
                    angle2: 90,
                },
                { id: "dot", kind: "dot", at: [0, 0] },
                { id: "label", kind: "label", at: [0, 0], text: "$A$" },
            ],
        };
        const snapshot: WhiteboardRenderSnapshot = {
            scene,
            viewport: { width: 200, height: 200, scale: 40, origin: [100, 100] },
            showGrid: true,
            transparent: false,
            palette,
        };
        const context = new RecordingContext();
        renderWhiteboard(
            context as unknown as CanvasRenderingContext2D,
            snapshot,
            {
                selectedIds: new Set(["path"]),
                selectionIsPreview: false,
                previewElementRects: [{ x: 1, y: 1, width: 5, height: 5 }],
                marqueeRect: { x: 2, y: 2, width: 8, height: 8 },
                selectionRect: { x: 3, y: 3, width: 10, height: 10 },
                rotationControl: { stemStart: [8, 3], screen: [8, 0] },
                resizeHandles: [{ screen: [3, 3] }],
                vertexHandles: [{ screen: [13, 13], state: "selected" }],
                arcGuide: {
                    center: [50, 50],
                    radius: 25,
                    measurements: {
                        axes: [
                            {
                                start: [25, 50],
                                end: [75, 50],
                                label: "a 2",
                                labelAt: [65, 45],
                            },
                        ],
                        angleRays: [
                            [75, 50],
                            [50, 25],
                        ],
                        angleLabel: "θ 90°",
                        angleLabelAt: [60, 40],
                    },
                    handles: [
                        { control: "center", screen: [50, 50] },
                        { control: "focus1", screen: [40, 50] },
                        { control: "focus2", screen: [60, 50], state: "selected" },
                        { control: "start", screen: [75, 50] },
                        { control: "end", screen: [50, 25], state: "selected" },
                    ],
                },
            },
            2,
        );

        expect(context.calls[0]).toBe("setTransform:2");
        expect(context.calls.indexOf("fillRect")).toBeLessThan(context.calls.indexOf("bezierCurveTo"));
        expect(context.calls).toContain("closePath");
        expect(context.calls.filter((call) => call.startsWith("arc:")).length).toBeGreaterThanOrEqual(4);
        expect(context.calls).toContain("fillText:A");
        expect(context.calls).toContain("roundRect");
        expect(context.calls).toContain("arc:25");
        expect(context.calls).toContain("fillText:a 2");
        expect(context.calls).toContain("fillText:θ 90°");
        expect(context.calls).toContain("dash:5,4");
        expect(context.calls.at(-1)).toBe("setTransform:1");
    });

    test("sizes an unselected dot from its pen width", () => {
        const context = new RecordingContext();
        const snapshot: WhiteboardRenderSnapshot = {
            scene: {
                elements: [
                    {
                        id: "tap",
                        kind: "dot",
                        at: [0, 0],
                        pen: { namedColor: "blue", lineWidth: 0.15, opacity: 0.4 },
                    },
                ],
            },
            viewport: { width: 200, height: 200, scale: 40, origin: [100, 100] },
            showGrid: false,
            transparent: false,
            palette,
        };

        renderWhiteboard(context as unknown as CanvasRenderingContext2D, snapshot);

        expect(context.calls).toContain("arc:21");
        expect(context.fillStyle).toBe("rgb(0,0,255)");
        expect(context.globalAlpha).toBe(0.4);
    });
});
