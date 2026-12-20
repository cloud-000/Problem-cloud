import { describe, expect, test } from "bun:test";
import { createTool, type ToolCommit, type ToolContext } from "./index";
import { History } from "../history";
import { DEFAULT_STROKE_PROCESSING_OPTIONS } from "../simplify";
import { emptyScene } from "../../scene/factory";
import { createArc, createCircle, createEllipticalArc, createPath, makePath } from "../../scene/factory";
import { elementBounds } from "../../scene/bounds";
import { pathCommands } from "../../scene/path-geometry";
import type { Pair, Scene, SceneElement } from "../../scene/types";

/**
 * Tools now describe their commit as a `ToolCommit` delta rather than a whole
 * Scene. `committed` extracts the elements
 * an add/replace gesture carries (the only kinds these assertions inspect), and
 * `sceneAfter` reconstructs the resulting Scene so multi-step tests can keep
 * feeding each committed state into the next gesture.
 */
function committed(commit: ToolCommit | undefined): SceneElement[] {
    if (commit?.kind === "add" || commit?.kind === "replace") return [...commit.elements];
    throw new Error(`expected an add/replace commit, got ${commit?.kind ?? "none"}`);
}

function sceneAfter(before: Scene, commit: ToolCommit | undefined): Scene {
    if (!commit) return before;
    switch (commit.kind) {
        case "add":
            return { ...before, elements: [...before.elements, ...commit.elements] };
        case "replace": {
            const byId = new Map(commit.elements.map((element) => [element.id, element]));
            return { ...before, elements: before.elements.map((element) => byId.get(element.id) ?? element) };
        }
        case "erase": {
            const removed = new Set(commit.elementIds);
            return { ...before, elements: before.elements.filter((element) => !removed.has(element.id)) };
        }
        case "extend-path":
            return {
                ...before,
                elements: before.elements.map((element) =>
                    element.id === commit.elementId && element.kind === "path"
                        ? {
                              ...element,
                              path: {
                                  ...element.path,
                                  nodes: [...element.path.nodes, commit.node],
                                  joins: [...element.path.joins, "--" as const],
                              },
                          }
                        : element,
                ),
            };
        case "close-path":
            return {
                ...before,
                elements: before.elements.map((element) =>
                    element.id === commit.elementId && element.kind === "path"
                        ? {
                              ...element,
                              path: { ...element.path, cyclic: true, joins: [...element.path.joins, "--" as const] },
                          }
                        : element,
                ),
            };
    }
}

const ctx: ToolContext = {
    pen: { namedColor: "red" },
    eraserRadius: 8,
    tolerance: 0.5,
    penTapTolerance: 0.05,
    strokeProcessing: { ...DEFAULT_STROKE_PROCESSING_OPTIONS },
    sceneUnitsPerPixel: 0.025,
    suppressSnap: false,
    selection: [],
    lineContinuation: null,
    promptLabel: () => "$P$",
};

describe("PointTool", () => {
    test("commits a dot on click", () => {
        const tool = createTool("point");
        const r = tool.onPointerDown(emptyScene(), [1, 2], ctx);
        expect(committed(r.commit)).toMatchObject([{ kind: "dot", at: [1, 2], pen: { namedColor: "red" } }]);
        expect(r.selection).toHaveLength(1);
    });
});

describe("LineTool", () => {
    test("drag creates a two-node path; preview during drag is not committed", () => {
        const tool = createTool("line");
        const s = emptyScene();
        expect(tool.onPointerDown(s, [0, 0], ctx).commit).toBeUndefined();
        const mv = tool.onPointerMove(s, [3, 3], ctx);
        expect(mv.preview?.elements).toHaveLength(1);
        expect(mv.commit).toBeUndefined();
        const up = tool.onPointerUp(s, [3, 3], ctx);
        expect(committed(up.commit)).toMatchObject([
            {
                kind: "path",
                path: {
                    nodes: [
                        [0, 0],
                        [3, 3],
                    ],
                    cyclic: false,
                },
            },
        ]);
        expect(up.nextTool).toBe("select");
        expect(up.lineContinuation).toEqual({
            elementId: committed(up.commit)[0].id,
            nodeIndex: 1,
        });
    });

    test("a click anchors the first point and previews the first segment before placement", () => {
        const tool = createTool("line");
        const s = emptyScene();
        tool.onPointerDown(s, [0, 0], ctx);
        const up = tool.onPointerUp(s, [0.1, 0], ctx);
        expect(up.commit).toBeUndefined();
        expect(up.preview).toBe(s);

        const preview = tool.onPointerMove(s, [3, 2], ctx);
        expect(preview.preview?.elements).toMatchObject([
            {
                kind: "path",
                path: {
                    nodes: [
                        [0, 0],
                        [3, 2],
                    ],
                    cyclic: false,
                },
            },
        ]);

        const placed = tool.onPointerDown(s, [3, 2], ctx);
        expect(committed(placed.commit)).toMatchObject([
            {
                kind: "path",
                path: {
                    nodes: [
                        [0, 0],
                        [3, 2],
                    ],
                    cyclic: false,
                },
            },
        ]);
        expect(placed.nextTool).toBe("select");
        expect(placed.lineContinuation).toEqual({
            elementId: committed(placed.commit)[0].id,
            nodeIndex: 1,
        });
    });
});

describe("RectangleTool", () => {
    test("drag creates a closed four-corner path with a live preview", () => {
        const tool = createTool("rectangle");
        const scene = emptyScene();
        tool.onPointerDown(scene, [1, 2], ctx);

        const preview = tool.onPointerMove(scene, [4, 6], ctx);
        expect(preview.preview?.elements).toMatchObject([
            {
                kind: "path",
                path: {
                    nodes: [
                        [1, 2],
                        [4, 2],
                        [4, 6],
                        [1, 6],
                    ],
                    cyclic: true,
                },
            },
        ]);

        const up = tool.onPointerUp(scene, [4, 6], ctx);
        expect(committed(up.commit)).toMatchObject([
            {
                kind: "path",
                path: {
                    nodes: [
                        [1, 2],
                        [4, 2],
                        [4, 6],
                        [1, 6],
                    ],
                    joins: ["--", "--", "--", "--"],
                    cyclic: true,
                },
                pen: { namedColor: "red" },
            },
        ]);
        expect(up.selection).toEqual([committed(up.commit)[0].id]);
        expect(up.nextTool).toBe("select");
    });

    test("applies the rectangle tool's optional fill pen", () => {
        const tool = createTool("rectangle");
        const fillCtx = { ...ctx, fillPen: { namedColor: "yellow", opacity: 0.25 } };
        tool.onPointerDown(emptyScene(), [0, 0], fillCtx);
        const result = tool.onPointerUp(emptyScene(), [2, 1], fillCtx);
        expect(committed(result.commit)[0]).toMatchObject({
            kind: "path",
            fillPen: { namedColor: "yellow", opacity: 0.25 },
        });
    });

    test("a drag with either dimension shorter than tolerance commits nothing", () => {
        const scene = emptyScene();
        const tool = createTool("rectangle");
        tool.onPointerDown(scene, [0, 0], ctx);
        expect(tool.onPointerUp(scene, [0.1, 4], ctx).commit).toBeUndefined();
    });
});

describe("PenTool", () => {
    test("a tap commits exactly one pen-aware dot", () => {
        const tool = createTool("pen");
        const scene = emptyScene();
        const styled = {
            ...ctx,
            pen: { namedColor: "blue", lineWidth: 6, opacity: 0.4 },
        };
        tool.onPointerDown(scene, [1, 2], styled);

        const up = tool.onPointerUp(scene, [1, 2], styled);

        expect(committed(up.commit)).toHaveLength(1);
        expect(committed(up.commit)).toMatchObject([
            {
                kind: "dot",
                at: [1, 2],
                pen: styled.pen,
            },
        ]);
        expect(up.selection).toEqual([]);
    });

    test("small drags resolve to either one tap or one stroke, never both", () => {
        const scene = emptyScene();
        const tap = createTool("pen");
        tap.onPointerDown(scene, [0, 0], ctx);
        const tapCommit = tap.onPointerUp(scene, [0.04, 0], ctx, [[0.02, 0.01]]).commit;

        const stroke = createTool("pen");
        stroke.onPointerDown(scene, [0, 0], ctx);
        const strokeCommit = stroke.onPointerUp(scene, [0.06, 0], ctx, [[0.03, 0]]).commit;

        expect(committed(tapCommit)).toHaveLength(1);
        expect(committed(tapCommit)[0].kind).toBe("dot");
        expect(committed(strokeCommit)).toHaveLength(1);
        expect(committed(strokeCommit)[0].kind).toBe("path");
    });

    test("a tap commit is one undoable history step", () => {
        const before = emptyScene();
        const tool = createTool("pen");
        tool.onPointerDown(before, [0, 0], ctx);
        const after = sceneAfter(before, tool.onPointerUp(before, [0, 0], ctx).commit);
        const history = new History<Scene>();
        history.push(before);

        expect(history.undo(after)).toEqual(before);
        expect(history.redo(before)?.elements).toHaveLength(1);
    });

    test("live preview uses the current pen style", () => {
        const tool = createTool("pen");
        const scene = emptyScene();
        const styled = {
            ...ctx,
            pen: { namedColor: "blue", lineWidth: 4, dash: "dashed" as const },
        };
        tool.onPointerDown(scene, [0, 0], styled);

        const preview = tool.onPointerMove(scene, [1, 1], styled);

        expect(preview.preview?.elements).toMatchObject([{ kind: "path", pen: styled.pen }]);
    });

    test("solid freehand commits a compact smooth centerline path", () => {
        const tool = createTool("pen");
        const s: Scene = emptyScene();
        tool.onPointerDown(s, [0, 0], ctx);
        for (const x of [1, 2, 3, 4]) tool.onPointerMove(s, [x, 0.01], ctx);
        const up = tool.onPointerUp(s, [5, 0], ctx);
        const el = committed(up.commit)[0];
        expect(el.kind).toBe("path");
        if (el.kind !== "path") return;
        expect(el.path.cyclic).toBe(false);
        expect(el.path.joins).toHaveLength(el.path.nodes.length - 1);
        expect(el.path.nodes.length).toBeGreaterThanOrEqual(2);
        expect(el.path.nodes.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
        expect(el.pen).toEqual(ctx.pen);
    });

    test("processes a sample batch into one preview with the same raw geometry", () => {
        const scene = emptyScene();
        const samples: Pair[] = [
            [1, 0.2],
            [2, 0.1],
            [3, 1],
        ];
        const batched = createTool("pen");
        batched.onPointerDown(scene, [0, 0], ctx);
        const preview = batched.onPointerMoves?.(scene, samples, ctx);

        const individual = createTool("pen");
        individual.onPointerDown(scene, [0, 0], ctx);
        let last;
        for (const sample of samples) last = individual.onPointerMove(scene, sample, ctx);

        const batchedElement = preview?.preview?.elements[0];
        const individualElement = last?.preview?.elements[0];
        expect(batchedElement).toMatchObject({ kind: "path" });
        expect(batchedElement?.kind === "path" ? batchedElement.path : null).toEqual(
            individualElement?.kind === "path" ? individualElement.path : null,
        );
    });

    test("pointer-up incorporates a pending frame batch before committing", () => {
        const tool = createTool("pen");
        const scene = emptyScene();
        tool.onPointerDown(scene, [0, 0], ctx);
        const commit = tool.onPointerUp(scene, [3, 1], ctx, [
            [1, 0.2],
            [2, 0.1],
        ]);
        const committedElement = committed(commit.commit)[0];

        const reference = createTool("pen");
        reference.onPointerDown(scene, [0, 0], ctx);
        reference.onPointerMoves?.(
            scene,
            [
                [1, 0.2],
                [2, 0.1],
            ],
            ctx,
        );
        const expected = committed(reference.onPointerUp(scene, [3, 1], ctx).commit)[0];
        expect(committedElement?.kind).toBe("path");
        expect(committedElement?.kind === "path" ? committedElement.path : null).toEqual(
            expected?.kind === "path" ? expected.path : null,
        );
    });

    test("cancel clears the active draft and ignores later buffered release", () => {
        const tool = createTool("pen");
        const scene = emptyScene();
        tool.onPointerDown(scene, [0, 0], ctx);
        tool.onPointerMoves?.(
            scene,
            [
                [1, 1],
                [2, 1],
            ],
            ctx,
        );
        expect(tool.onCancel().preview).toBeNull();
        expect(tool.onPointerUp(scene, [3, 1], ctx, [[2.5, 1]])).toEqual({});
    });

    test("live and committed solid strokes use the same centerline geometry", () => {
        const tool = createTool("pen");
        const scene = emptyScene();
        tool.onPointerDown(scene, [0, 0], ctx);
        tool.onPointerMove(scene, [1, 0.25], ctx);
        tool.onPointerMove(scene, [2, 0], ctx);
        const preview = tool.onPointerMove(scene, [3, 1], ctx);
        const commit = tool.onPointerUp(scene, [3, 1], ctx);
        const previewElement = preview.preview?.elements[0];
        const commitElement = committed(commit.commit)[0];

        expect(previewElement?.kind).toBe("path");
        expect(commitElement?.kind).toBe("path");
        if (previewElement?.kind !== "path" || commitElement?.kind !== "path") return;
        expect(commitElement.id).toBe(previewElement.id);
        expect(commitElement.path).toEqual(previewElement.path);
    });

    test("custom processing options remain identical across batched preview and commit", () => {
        const tool = createTool("pen");
        const scene = emptyScene();
        const custom: ToolContext = {
            ...ctx,
            strokeProcessing: {
                sampleSpacing: 0.3,
                simplifyTolerance: 0.05,
                smoothing: 0.8,
                cornerThresholdDegrees: 75,
            },
        };
        tool.onPointerDown(scene, [0, 0], custom);
        const preview = tool.onPointerMoves?.(
            scene,
            [
                [0.4, 0.2],
                [1, -0.1],
                [1.6, 0.8],
                [2, 1],
            ],
            custom,
        );
        const commit = tool.onPointerUp(scene, [2, 1], custom);
        const previewElement = preview?.preview?.elements[0];
        const commitElement = committed(commit.commit)[0];

        expect(previewElement?.kind).toBe("path");
        expect(commitElement?.kind).toBe("path");
        if (previewElement?.kind !== "path" || commitElement?.kind !== "path") return;
        expect(commitElement.path).toEqual(previewElement.path);
    });

    test("passes the explicit corner threshold into join classification", () => {
        const scene = emptyScene();
        const draw = (cornerThresholdDegrees: number) => {
            const tool = createTool("pen");
            const options: ToolContext = {
                ...ctx,
                pen: { ...ctx.pen, dash: "dashed" },
                strokeProcessing: {
                    sampleSpacing: 0,
                    simplifyTolerance: 0,
                    smoothing: 0,
                    cornerThresholdDegrees,
                },
            };
            tool.onPointerDown(scene, [0, 0], options);
            tool.onPointerMoves?.(
                scene,
                [
                    [1, 0],
                    [1, 1],
                ],
                options,
            );
            return committed(tool.onPointerUp(scene, [1, 1], options).commit)[0];
        };

        const smooth = draw(91);
        const cusp = draw(90);
        expect(smooth?.kind === "path" ? smooth.path.joins : null).toEqual(["..", ".."]);
        expect(cusp?.kind === "path" ? cusp.path.joins : null).toEqual(["--", "--"]);
    });

    test("a deliberate corner becomes a cusp while gentle segments remain curved", () => {
        const tool = createTool("pen");
        const scene = emptyScene();
        const exact = {
            ...ctx,
            pen: { ...ctx.pen, dash: "dashed" as const },
            strokeProcessing: {
                ...ctx.strokeProcessing,
                sampleSpacing: 0,
                simplifyTolerance: 0,
            },
        };
        tool.onPointerDown(scene, [0, 0], exact);
        tool.onPointerMoves?.(
            scene,
            [
                [1, 0],
                [2, 0],
                [2, 1],
                [2, 2],
                [3, 2.5],
            ],
            exact,
        );
        const preview = tool.onPointerMove(scene, [4, 2.7], exact);
        const commit = tool.onPointerUp(scene, [4, 2.7], exact);
        const previewElement = preview.preview?.elements[0];
        const commitElement = committed(commit.commit)[0];

        expect(previewElement?.kind).toBe("path");
        expect(commitElement?.kind).toBe("path");
        if (previewElement?.kind !== "path" || commitElement?.kind !== "path") return;
        expect(commitElement.path).toEqual(previewElement.path);
        expect(commitElement.path.joins).toContain("--");
        expect(commitElement.path.joins).toContain("..");
        const commands = pathCommands(commitElement.path);
        expect(commands.some(({ kind }) => kind === "line")).toBe(true);
        expect(commands.some(({ kind }) => kind === "curve")).toBe(true);
    });
});

describe("ArcTool", () => {
    test("radius construction snaps to an integer and stays sticky", () => {
        const tool = createTool("arc");
        const scene = emptyScene();
        tool.onPointerDown(scene, [0, 0], ctx);

        expect(tool.onPointerMove(scene, [0.8, 0], ctx).arcGuide?.radius).toBe(0.8);
        expect(tool.onPointerMove(scene, [0.92, 0], ctx).arcGuide?.radius).toBe(1);
        expect(tool.onPointerMove(scene, [0.94, 0], ctx).arcGuide?.radius).toBe(1);
        expect(tool.onPointerMove(scene, [0.92, 0], ctx).arcGuide?.radius).toBe(0.92);
    });

    test("four clicks preview each construction phase and produce an arc", () => {
        const tool = createTool("arc");
        const s = emptyScene();
        const center = tool.onPointerDown(s, [0, 0], ctx);
        expect(center.arcGuide).toEqual({ center: [0, 0], radius: 0, radiusPoint: [0, 0] });

        const radiusPreview = tool.onPointerMove(s, [2, 0], ctx);
        expect(radiusPreview.arcGuide).toEqual({
            center: [0, 0],
            radius: 2,
            radiusPoint: [2, 0],
        });
        expect(tool.onPointerDown(s, [2, 0], ctx).commit).toBeUndefined();

        const startPreview = tool.onPointerMove(s, [0, 3], ctx);
        expect(startPreview.arcGuide).toMatchObject({ radius: 2, angle1: 90 });
        expect(tool.onPointerDown(s, [0, 3], ctx).commit).toBeUndefined();

        const endPreview = tool.onPointerMove(s, [-4, 0], ctx);
        expect(endPreview.preview?.elements).toMatchObject([
            { kind: "arc", center: [0, 0], radius: 2, angle1: 90, angle2: 180 },
        ]);
        const commit = tool.onPointerDown(s, [-4, 0], ctx);
        expect(committed(commit.commit)).toMatchObject([
            { kind: "arc", center: [0, 0], radius: 2, angle1: 90, angle2: 180 },
        ]);
        expect(commit.selection).toEqual([committed(commit.commit)[0].id]);
        expect(commit.nextTool).toBe("select");
        expect(commit.arcGuide).toBeNull();
    });

    test("clicking the start point again produces a full compass circle", () => {
        const tool = createTool("arc");
        const s = emptyScene();
        tool.onPointerDown(s, [0, 0], ctx);
        tool.onPointerDown(s, [2, 0], ctx);
        tool.onPointerDown(s, [2, 0], ctx);
        const commit = tool.onPointerDown(s, [2, 0], ctx);
        expect(committed(commit.commit)).toMatchObject([
            { kind: "arc", center: [0, 0], radius: 2, angle1: 0, angle2: 360 },
        ]);
    });

    test("snaps a nearly complete arc to a visible full circle during preview and commit", () => {
        const tool = createTool("arc");
        const scene = emptyScene();
        const onRim = (degrees: number): Pair => [
            2 * Math.cos((degrees * Math.PI) / 180),
            2 * Math.sin((degrees * Math.PI) / 180),
        ];
        tool.onPointerDown(scene, [0, 0], ctx);
        tool.onPointerDown(scene, [2, 0], ctx);
        tool.onPointerDown(scene, [2, 0], ctx);

        const preview = tool.onPointerMove(scene, onRim(-5), ctx);
        expect(preview.preview?.elements[0]).toMatchObject({
            kind: "arc",
            angle1: 0,
            angle2: 360,
        });
        expect(preview.arcGuide).toMatchObject({ angle1: 0, angle2: 360 });

        const result = tool.onPointerDown(scene, onRim(-5), ctx);
        expect(committed(result.commit)[0]).toMatchObject({
            kind: "arc",
            angle1: 0,
            angle2: 360,
        });
    });

    test("shows the closed preview when the endpoint approaches from the short-sweep side", () => {
        const tool = createTool("arc");
        const scene = emptyScene();
        const onRim = (degrees: number): Pair => [
            2 * Math.cos((degrees * Math.PI) / 180),
            2 * Math.sin((degrees * Math.PI) / 180),
        ];
        tool.onPointerDown(scene, [0, 0], ctx);
        tool.onPointerDown(scene, [2, 0], ctx);
        tool.onPointerDown(scene, [2, 0], ctx);

        const preview = tool.onPointerMove(scene, onRim(0.2), ctx);
        expect(preview.arcGuide).toMatchObject({ angle1: 0, angle2: 360 });
        expect(preview.preview?.elements[0]).toMatchObject({ angle1: 0, angle2: 360 });
    });

    test("uses 10px/14px closure hysteresis and Alt suppresses it", () => {
        const scene = emptyScene();
        const onRim = (degrees: number): Pair => [
            2 * Math.cos((degrees * Math.PI) / 180),
            2 * Math.sin((degrees * Math.PI) / 180),
        ];
        const tool = createTool("arc");
        tool.onPointerDown(scene, [0, 0], ctx);
        tool.onPointerDown(scene, [2, 0], ctx);
        tool.onPointerDown(scene, [2, 0], ctx);

        expect(tool.onPointerMove(scene, onRim(5), ctx).arcGuide?.angle2).toBe(360);
        // About 12.6px apart: outside acquisition, inside sticky release.
        expect(tool.onPointerMove(scene, onRim(9), ctx).arcGuide?.angle2).toBe(360);
        // About 15.3px apart: beyond release.
        expect(tool.onPointerMove(scene, onRim(11), ctx).arcGuide?.angle2).toBeCloseTo(11, 9);
        expect(tool.onPointerMove(scene, onRim(5), { ...ctx, suppressSnap: true }).arcGuide?.angle2).toBeCloseTo(5, 9);
    });

    test("a tiny radius cancels construction and Escape clears its guide", () => {
        const s = emptyScene();
        const tiny = createTool("arc");
        tiny.onPointerDown(s, [0, 0], ctx);
        expect(tiny.onPointerDown(s, [0.1, 0], ctx)).toEqual({
            preview: null,
            arcGuide: null,
        });

        const cancelled = createTool("arc");
        cancelled.onPointerDown(s, [0, 0], ctx);
        expect(cancelled.onCancel()).toEqual({ preview: null, arcGuide: null });
    });
});

describe("LabelTool", () => {
    test("uses promptLabel text", () => {
        const tool = createTool("label");
        const r = tool.onPointerDown(emptyScene(), [1, 1], ctx);
        expect(committed(r.commit)).toMatchObject([{ kind: "label", text: "$P$", at: [1, 1] }]);
    });

    test("no text -> no element", () => {
        const tool = createTool("label");
        const r = tool.onPointerDown(emptyScene(), [1, 1], { ...ctx, promptLabel: () => null });
        expect(r.commit).toBeUndefined();
    });
});

describe("EraserTool", () => {
    test("drag erases hit elements, committed as one edit", () => {
        const point = createTool("point");
        const empty = emptyScene();
        let scene = sceneAfter(empty, point.onPointerDown(empty, [0, 0], ctx).commit);
        scene = sceneAfter(scene, createTool("point").onPointerDown(scene, [5, 5], ctx).commit);
        expect(scene.elements).toHaveLength(2);

        const eraser = createTool("eraser");
        eraser.onPointerDown(scene, [0, 0], ctx); // erase first dot
        eraser.onPointerMove(scene, [5, 5], ctx); // erase second dot
        const up = eraser.onPointerUp(scene, [5, 5], ctx);
        expect(up.commit).toEqual({
            kind: "erase",
            elementIds: [scene.elements[0].id, scene.elements[1].id],
        });
    });

    test("erasing empty space commits nothing", () => {
        const eraser = createTool("eraser");
        const s = emptyScene();
        eraser.onPointerDown(s, [0, 0], ctx);
        expect(eraser.onPointerUp(s, [0, 0], ctx).commit).toBeUndefined();
    });

    test("uses the configured visual eraser radius", () => {
        const eraser = createTool("eraser");
        const point = createCircle([0, 0], 0.05);
        const radiusCtx: ToolContext = {
            ...ctx,
            tolerance: 0.01,
            eraserRadius: 8,
            sceneUnitsPerPixel: 0.1,
        };
        eraser.onPointerDown({ elements: [point] }, [0.6, 0], radiusCtx);
        expect(eraser.onPointerUp({ elements: [point] }, [0.6, 0], radiusCtx).commit).toEqual({
            kind: "erase",
            elementIds: [point.id],
        });
    });
});

describe("SelectTool", () => {
    function sceneWithDot(at: Pair) {
        const scene = emptyScene();
        return sceneAfter(scene, createTool("point").onPointerDown(scene, at, ctx).commit);
    }

    function sceneWithMixedPath() {
        const path = createPath(
            makePath(
                [
                    [0, 0],
                    [1, 1],
                    [2, 1],
                    [3, 0],
                ],
                { joins: ["..", "--", ".."] },
            ),
        );
        return { scene: { elements: [path] } as Scene, path };
    }

    test("click selects the element under the pointer", () => {
        const scene = sceneWithDot([1, 1]);
        const tool = createTool("select");
        const down = tool.onPointerDown(scene, [1, 1], ctx);
        expect(down.selection).toEqual([scene.elements[0].id]);
        // A pure click (no move) commits nothing.
        expect(tool.onPointerUp(scene, [1, 1], ctx).commit).toBeUndefined();
    });

    test("previews and appends repeated line continuations to the same path", () => {
        const scene = {
            elements: [
                createPath(
                    makePath([
                        [0, 0],
                        [2, 1],
                    ]),
                    ctx.pen,
                ),
            ],
        };
        const line = scene.elements[0];
        const continuationCtx: ToolContext = {
            ...ctx,
            selection: [line.id],
            lineContinuation: { elementId: line.id, nodeIndex: 1 },
        };
        const tool = createTool("select");
        const preview = tool.onPointerMove(scene, [4, 3], continuationCtx);
        expect(preview.preview?.elements).toHaveLength(1);
        expect(preview.preview?.elements).toMatchObject([
            {
                id: line.id,
                kind: "path",
                path: {
                    nodes: [
                        [0, 0],
                        [2, 1],
                        [4, 3],
                    ],
                },
            },
        ]);

        const result = tool.onPointerDown(scene, [4, 3], continuationCtx);
        expect(result.commit).toEqual({ kind: "extend-path", elementId: line.id, node: [4, 3] });
        expect(sceneAfter(scene, result.commit).elements).toMatchObject([
            {
                id: line.id,
                kind: "path",
                path: {
                    nodes: [
                        [0, 0],
                        [2, 1],
                        [4, 3],
                    ],
                },
            },
        ]);
        expect(result.selection).toEqual([line.id]);
        expect(result.lineContinuation).toEqual({ elementId: line.id, nodeIndex: 2 });

        const afterFirst = sceneAfter(scene, result.commit);
        const extended = tool.onPointerDown(afterFirst, [5, 4], {
            ...continuationCtx,
            lineContinuation: result.lineContinuation!,
        });
        expect(extended.commit).toEqual({ kind: "extend-path", elementId: line.id, node: [5, 4] });
        expect(sceneAfter(afterFirst, extended.commit).elements).toMatchObject([
            {
                id: line.id,
                kind: "path",
                path: {
                    nodes: [
                        [0, 0],
                        [2, 1],
                        [4, 3],
                        [5, 4],
                    ],
                },
            },
        ]);
        expect(extended.lineContinuation).toEqual({ elementId: line.id, nodeIndex: 3 });
    });

    test("clicking the start of a multi-segment path closes it without repeating the node", () => {
        const scene = {
            elements: [
                createPath(
                    makePath([
                        [0, 0],
                        [2, 1],
                        [4, 3],
                    ]),
                ),
            ],
        };
        const path = scene.elements[0];
        const tool = createTool("select");
        const continuationCtx: ToolContext = {
            ...ctx,
            selection: [path.id],
            lineContinuation: { elementId: path.id, nodeIndex: 2 },
        };
        const preview = tool.onPointerMove(scene, [0.2, 0.1], continuationCtx);
        expect(preview.preview?.elements).toMatchObject([
            {
                id: path.id,
                kind: "path",
                path: {
                    nodes: [
                        [0, 0],
                        [2, 1],
                        [4, 3],
                        [0, 0],
                    ],
                    cyclic: false,
                },
            },
        ]);

        const result = tool.onPointerDown(scene, [0.2, 0.1], continuationCtx);
        expect(result.commit).toEqual({ kind: "close-path", elementId: path.id });
        expect(sceneAfter(scene, result.commit).elements).toMatchObject([
            {
                id: path.id,
                kind: "path",
                path: {
                    nodes: [
                        [0, 0],
                        [2, 1],
                        [4, 3],
                    ],
                    joins: ["--", "--", "--"],
                    cyclic: true,
                },
            },
        ]);
        expect(result.lineContinuation).toBeNull();
        expect(result.consoleMessage).toBe("[Whiteboard] Closed path at its starting vertex.");
    });

    test("clicking near an endpoint of a single segment only cancels continuation", () => {
        const scene = {
            elements: [
                createPath(
                    makePath([
                        [0, 0],
                        [2, 1],
                    ]),
                ),
            ],
        };
        const line = scene.elements[0];
        const tool = createTool("select");
        const continuationCtx: ToolContext = {
            ...ctx,
            selection: [line.id],
            lineContinuation: { elementId: line.id, nodeIndex: 1 },
        };
        const preview = tool.onPointerMove(scene, [0.2, 0.1], continuationCtx);
        expect(preview.preview?.elements).toMatchObject([
            {
                id: line.id,
                kind: "path",
                path: {
                    nodes: [
                        [0, 0],
                        [2, 1],
                        [0, 0],
                    ],
                    cyclic: false,
                },
            },
        ]);

        const result = tool.onPointerDown(scene, [0.2, 0.1], continuationCtx);
        expect(result.commit).toBeUndefined();
        expect(result.lineContinuation).toBeNull();
        expect(result.preview).toBeNull();
    });

    test("previewing cancellation at the current endpoint draws no zero-length segment", () => {
        const scene = {
            elements: [
                createPath(
                    makePath([
                        [0, 0],
                        [2, 1],
                        [4, 3],
                    ]),
                ),
            ],
        };
        const path = scene.elements[0];
        const preview = createTool("select").onPointerMove(scene, [4.2, 3.1], {
            ...ctx,
            selection: [path.id],
            lineContinuation: { elementId: path.id, nodeIndex: 2 },
        });

        expect(preview.preview).toBe(scene);
        expect(preview.preview?.elements[0]).toBe(path);
    });

    test("clicking empty space clears the selection", () => {
        const scene = sceneWithDot([1, 1]);
        const tool = createTool("select");
        expect(tool.onPointerDown(scene, [8, 8], ctx).selection).toEqual([]);
    });

    test("drag moves the selected element, committed once", () => {
        const scene = sceneWithDot([1, 1]);
        const tool = createTool("select");
        tool.onPointerDown(scene, [1, 1], ctx);
        tool.onPointerMove(scene, [4, 5], ctx);
        const up = tool.onPointerUp(scene, [4, 5], ctx);
        expect(committed(up.commit)).toMatchObject([{ kind: "dot", at: [4, 5] }]);
    });

    test("whole-object move, resize, and rotation preserve mixed joins", () => {
        const originalJoins = ["..", "--", ".."];

        const movedSource = sceneWithMixedPath();
        const move = createTool("select");
        move.onPointerDown(movedSource.scene, [0, 0], {
            ...ctx,
            selection: [movedSource.path.id],
        });
        move.onPointerMove(movedSource.scene, [2, 3], ctx);
        const moved = committed(move.onPointerUp(movedSource.scene, [2, 3], ctx).commit)[0];
        expect(moved?.kind === "path" ? moved.path.joins : []).toEqual(originalJoins);
        expect(moved?.kind === "path" ? moved.path.nodes[0] : null).toEqual([2, 3]);

        const resizedSource = sceneWithMixedPath();
        const resize = createTool("select");
        const resizeCtx: ToolContext = {
            ...ctx,
            selection: [resizedSource.path.id],
            selectionTransform: {
                kind: "resize",
                anchor: [0, 0],
                handle: [3, 1],
                axes: { x: true, y: true },
                minimumScale: [0.1, 0.1],
            },
        };
        resize.onPointerDown(resizedSource.scene, [3, 1], resizeCtx);
        const resized = committed(resize.onPointerUp(resizedSource.scene, [6, 2], resizeCtx).commit)[0];
        expect(resized?.kind === "path" ? resized.path.joins : []).toEqual(originalJoins);
        expect(resized?.kind === "path" ? resized.path.nodes.at(-1) : null).toEqual([6, 0]);

        const rotatedSource = sceneWithMixedPath();
        const rotate = createTool("select");
        const rotateCtx: ToolContext = {
            ...ctx,
            selection: [rotatedSource.path.id],
            selectionTransform: { kind: "rotate", pivot: [0, 0] },
        };
        rotate.onPointerDown(rotatedSource.scene, [1, 0], rotateCtx);
        const rotated = committed(rotate.onPointerUp(rotatedSource.scene, [0, 1], rotateCtx).commit)[0];
        expect(rotated?.kind === "path" ? rotated.path.joins : []).toEqual(originalJoins);
        if (rotated?.kind !== "path") return;
        expect(rotated.path.nodes[1][0]).toBeCloseTo(-1);
        expect(rotated.path.nodes[1][1]).toBeCloseTo(1);
    });

    test("dragging empty space marquee-selects elements whose bounds it contains", () => {
        const point = createTool("point");
        const empty = emptyScene();
        let scene = sceneAfter(empty, point.onPointerDown(empty, [1, 1], ctx).commit);
        scene = sceneAfter(scene, createTool("point").onPointerDown(scene, [6, 6], ctx).commit);
        const tool = createTool("select");
        tool.onPointerDown(scene, [0, 0], ctx);
        const preview = tool.onPointerMove(scene, [3, 3], ctx);
        expect(preview.marquee).toEqual({ start: [0, 0], end: [3, 3] });
        expect(preview.selectionPreview).toEqual([scene.elements[0].id]);
        const result = tool.onPointerUp(scene, [3, 3], ctx);
        expect(result.selection).toEqual([scene.elements[0].id]);
        expect(result.selectionPreview).toBeNull();
    });

    test("marquee selection excludes partial overlaps and includes fully covered bounds", () => {
        const rectangle = createTool("rectangle");
        rectangle.onPointerDown(emptyScene(), [1, 1], ctx);
        const scene = sceneAfter(emptyScene(), rectangle.onPointerUp(emptyScene(), [5, 5], ctx).commit);

        const overlapping = createTool("select");
        overlapping.onPointerDown(scene, [0, 0], ctx);
        expect(overlapping.onPointerMove(scene, [3, 3], ctx).selectionPreview).toEqual([]);

        const touching = createTool("select");
        touching.onPointerDown(scene, [0, 0], ctx);
        expect(touching.onPointerMove(scene, [1, 1], ctx).selectionPreview).toEqual([]);

        const covered = createTool("select");
        covered.onPointerDown(scene, [6, 6], ctx);
        expect(covered.onPointerMove(scene, [0, 0], ctx).selectionPreview).toEqual([scene.elements[0].id]);
    });

    test("dragging one member of a selection moves the whole group", () => {
        const empty = emptyScene();
        let scene = sceneAfter(empty, createTool("point").onPointerDown(empty, [1, 1], ctx).commit);
        scene = sceneAfter(scene, createTool("point").onPointerDown(scene, [2, 2], ctx).commit);
        const selection = scene.elements.map((element) => element.id);
        const tool = createTool("select");
        tool.onPointerDown(scene, [1, 1], { ...ctx, selection });
        tool.onPointerMove(scene, [4, 5], { ...ctx, selection });
        const up = tool.onPointerUp(scene, [4, 5], { ...ctx, selection });
        expect(committed(up.commit)).toMatchObject([
            { kind: "dot", at: [4, 5] },
            { kind: "dot", at: [5, 6] },
        ]);
    });

    test("dragging from empty space inside the selection bounds moves the whole selection", () => {
        const empty = emptyScene();
        let scene = sceneAfter(empty, createTool("point").onPointerDown(empty, [0, 0], ctx).commit);
        scene = sceneAfter(scene, createTool("point").onPointerDown(scene, [4, 4], ctx).commit);
        const selection = scene.elements.map((element) => element.id);
        const tool = createTool("select");
        const moveCtx: ToolContext = {
            ...ctx,
            selection,
            selectionTransform: { kind: "move" },
        };

        const down = tool.onPointerDown(scene, [2, 2], moveCtx);
        expect(down.selection).toEqual(selection);
        tool.onPointerMove(scene, [5, 6], moveCtx);
        const up = tool.onPointerUp(scene, [5, 6], moveCtx);
        expect(committed(up.commit)).toMatchObject([
            { kind: "dot", at: [3, 4] },
            { kind: "dot", at: [7, 8] },
        ]);
    });

    const resizeCornerCases: Array<{
        handle: Pair;
        anchor: Pair;
        target: Pair;
        expected: { min: Pair; max: Pair };
    }> = [
        {
            handle: [0, 0] as Pair,
            anchor: [2, 2] as Pair,
            target: [-2, -2] as Pair,
            expected: { min: [-2, -2], max: [2, 2] },
        },
        {
            handle: [2, 0] as Pair,
            anchor: [0, 2] as Pair,
            target: [4, -2] as Pair,
            expected: { min: [0, -2], max: [4, 2] },
        },
        {
            handle: [2, 2] as Pair,
            anchor: [0, 0] as Pair,
            target: [4, 4] as Pair,
            expected: { min: [0, 0], max: [4, 4] },
        },
        {
            handle: [0, 2] as Pair,
            anchor: [2, 0] as Pair,
            target: [-2, 4] as Pair,
            expected: { min: [-2, 0], max: [2, 4] },
        },
    ];

    for (const [index, { handle, anchor, target, expected }] of resizeCornerCases.entries()) {
        test(`proportionally resizes from corner ${index + 1} while fixing its opposite corner`, () => {
            const scene = {
                elements: [
                    createPath(
                        makePath(
                            [
                                [0, 0],
                                [2, 0],
                                [2, 2],
                                [0, 2],
                            ],
                            { cyclic: true },
                        ),
                    ),
                ],
            };
            const selection = [scene.elements[0].id];
            const tool = createTool("select");
            const transformCtx: ToolContext = {
                ...ctx,
                selection,
                lockAspectRatio: true,
                selectionTransform: {
                    kind: "resize",
                    anchor,
                    handle,
                    axes: { x: true, y: true },
                    minimumScale: [0.1, 0.1],
                },
            };
            tool.onPointerDown(scene, handle, transformCtx);
            expect(tool.onPointerMove(scene, target, transformCtx).commit).toBeUndefined();
            const result = tool.onPointerUp(scene, target, transformCtx);
            expect(elementBounds(committed(result.commit)[0])).toEqual(expected);
        });
    }

    test("corner resize changes width and height independently", () => {
        const shape = createPath(
            makePath(
                [
                    [0, 0],
                    [2, 0],
                    [2, 2],
                    [0, 2],
                ],
                { cyclic: true },
            ),
        );
        const scene = { elements: [shape] };
        const tool = createTool("select");
        const transformCtx: ToolContext = {
            ...ctx,
            selection: [shape.id],
            selectionTransform: {
                kind: "resize",
                anchor: [0, 0],
                handle: [2, 2],
                axes: { x: true, y: true },
                minimumScale: [0.1, 0.1],
            },
        };
        tool.onPointerDown(scene, [2, 2], transformCtx);
        const result = tool.onPointerUp(scene, [4, 6], transformCtx);
        expect(elementBounds(committed(result.commit)[0])).toEqual({ min: [0, 0], max: [4, 6] });
    });

    test("edge resize changes one dimension and Shift preserves the original ratio", () => {
        const shape = createPath(
            makePath(
                [
                    [0, 0],
                    [2, 0],
                    [2, 2],
                    [0, 2],
                ],
                { cyclic: true },
            ),
        );
        const scene = { elements: [shape] };
        const gesture = {
            kind: "resize" as const,
            anchor: [0, 1] as Pair,
            handle: [2, 1] as Pair,
            axes: { x: true, y: false },
            minimumScale: [0.1, 0.1] as Pair,
        };

        const free = createTool("select");
        const freeCtx: ToolContext = { ...ctx, selection: [shape.id], selectionTransform: gesture };
        free.onPointerDown(scene, [2, 1], freeCtx);
        const freeResult = free.onPointerUp(scene, [4, 3], freeCtx);
        expect(elementBounds(committed(freeResult.commit)[0])).toEqual({ min: [0, 0], max: [4, 2] });

        const locked = createTool("select");
        const lockedCtx: ToolContext = { ...freeCtx, lockAspectRatio: true };
        locked.onPointerDown(scene, [2, 1], lockedCtx);
        const lockedResult = locked.onPointerUp(scene, [4, 1], lockedCtx);
        expect(elementBounds(committed(lockedResult.commit)[0])).toEqual({ min: [0, -1], max: [4, 3] });
    });

    test("aspect locking can be toggled during an active corner drag", () => {
        const shape = createPath(
            makePath(
                [
                    [0, 0],
                    [2, 0],
                    [2, 2],
                    [0, 2],
                ],
                { cyclic: true },
            ),
        );
        const scene = { elements: [shape] };
        const freeCtx: ToolContext = {
            ...ctx,
            selection: [shape.id],
            selectionTransform: {
                kind: "resize",
                anchor: [0, 0],
                handle: [2, 2],
                axes: { x: true, y: true },
                minimumScale: [0.1, 0.1],
            },
        };
        const tool = createTool("select");
        tool.onPointerDown(scene, [2, 2], freeCtx);
        const freePreview = tool.onPointerMove(scene, [4, 6], freeCtx).preview!;
        expect(elementBounds(freePreview.elements[0])).toEqual({ min: [0, 0], max: [4, 6] });
        const lockedPreview = tool.onPointerMove(scene, [4, 6], {
            ...freeCtx,
            lockAspectRatio: true,
        }).preview!;
        expect(elementBounds(lockedPreview.elements[0])).toEqual({ min: [0, 0], max: [5, 5] });
        const result = tool.onPointerUp(scene, [4, 6], freeCtx);
        expect(elementBounds(committed(result.commit)[0])).toEqual({ min: [0, 0], max: [4, 6] });
    });

    test("anisotropic resize converts circles to editable ellipses", () => {
        const circle = createCircle([1, 1], 1);
        const scene = { elements: [circle] };
        const transformCtx: ToolContext = {
            ...ctx,
            selection: [circle.id],
            selectionTransform: {
                kind: "resize",
                anchor: [0, 0],
                handle: [2, 2],
                axes: { x: true, y: true },
                minimumScale: [0.1, 0.1],
            },
        };
        const tool = createTool("select");
        tool.onPointerDown(scene, [2, 2], transformCtx);
        expect(committed(tool.onPointerUp(scene, [4, 6], transformCtx).commit)[0]).toMatchObject({
            kind: "ellipse",
            center: [2, 3],
            axisX: [2, 0],
            axisY: [0, 3],
        });
    });

    test("resize keeps the UI handle offset and clamps before mirroring", () => {
        const scene = {
            elements: [
                createPath(
                    makePath([
                        [0, 0],
                        [2, 0],
                    ]),
                ),
            ],
        };
        const selection = [scene.elements[0].id];
        const tool = createTool("select");
        const transformCtx: ToolContext = {
            ...ctx,
            selection,
            selectionTransform: {
                kind: "resize",
                anchor: [0, 0],
                handle: [2, 0],
                axes: { x: true, y: false },
                minimumScale: [0.25, 0],
            },
        };
        tool.onPointerDown(scene, [2.2, 0.1], transformCtx);
        const result = tool.onPointerUp(scene, [-2 + 0.2, 0.1], transformCtx);
        expect(committed(result.commit)).toMatchObject([
            {
                kind: "path",
                path: {
                    nodes: [
                        [0, 0],
                        [0.5, 0],
                    ],
                },
            },
        ]);
    });

    test("dragging a line vertex moves only that endpoint and keeps the pointer offset", () => {
        const scene = {
            elements: [
                createPath(
                    makePath([
                        [0, 0],
                        [2, 1],
                    ]),
                ),
            ],
        };
        const line = scene.elements[0];
        const selection = [line.id];
        const transformCtx: ToolContext = {
            ...ctx,
            selection,
            selectionTransform: {
                kind: "vertex",
                elementId: line.id,
                nodeIndex: 1,
                handle: [2, 1],
            },
        };
        const tool = createTool("select");
        tool.onPointerDown(scene, [2.1, 1.2], transformCtx);
        const result = tool.onPointerUp(scene, [4.1, 3.2], transformCtx);
        const element = committed(result.commit)[0];
        const nodes = element.kind === "path" ? element.path.nodes : [];
        expect(nodes[0]).toEqual([0, 0]);
        expect(nodes[1][0]).toBeCloseTo(4);
        expect(nodes[1][1]).toBeCloseTo(3);
    });

    test("a forged vertex transform cannot edit a mixed-join path", () => {
        const { scene, path } = sceneWithMixedPath();
        const transformCtx: ToolContext = {
            ...ctx,
            selection: [path.id],
            selectionTransform: {
                kind: "vertex",
                elementId: path.id,
                nodeIndex: 1,
                handle: path.path.nodes[1],
            },
        };
        const tool = createTool("select");
        tool.onPointerDown(scene, path.path.nodes[1], transformCtx);
        const result = tool.onPointerUp(scene, [5, 5], transformCtx);
        expect(result.commit).toBeUndefined();
        expect(result.preview).toBeNull();
        expect(scene.elements[0]).toEqual(path);
    });

    test("a transform handle wins over move hit-testing and transforms the whole selection", () => {
        const empty = emptyScene();
        let scene = sceneAfter(empty, createTool("point").onPointerDown(empty, [0, 0], ctx).commit);
        scene = sceneAfter(scene, createTool("point").onPointerDown(scene, [2, 2], ctx).commit);
        scene = sceneAfter(scene, createTool("point").onPointerDown(scene, [8, 8], ctx).commit);
        const selection = scene.elements.slice(0, 2).map((element) => element.id);
        const transformCtx: ToolContext = {
            ...ctx,
            selection,
            selectionTransform: {
                kind: "resize",
                anchor: [0, 0],
                handle: [2, 2],
                axes: { x: true, y: true },
                minimumScale: [0.1, 0.1],
            },
        };
        const tool = createTool("select");
        // The handle lies directly on a selected dot; transform routing must win.
        tool.onPointerDown(scene, [2, 2], transformCtx);
        const result = tool.onPointerUp(scene, [4, 4], transformCtx);
        // The commit is a delta: only the two selected dots are re-emitted.
        expect(committed(result.commit)).toMatchObject([
            { kind: "dot", at: [0, 0] },
            { kind: "dot", at: [4, 4] },
        ]);
        // The unselected third dot is untouched by the gesture.
        expect(sceneAfter(scene, result.commit).elements).toMatchObject([
            { kind: "dot", at: [0, 0] },
            { kind: "dot", at: [4, 4] },
            { kind: "dot", at: [8, 8] },
        ]);
    });

    test("rotation previews continuously and commits once around the selection center", () => {
        const scene = {
            elements: [
                createPath(
                    makePath([
                        [0, 0],
                        [2, 0],
                    ]),
                ),
            ],
        };
        const selection = [scene.elements[0].id];
        const tool = createTool("select");
        const transformCtx: ToolContext = {
            ...ctx,
            selection,
            selectionTransform: { kind: "rotate", pivot: [1, 0] },
        };
        tool.onPointerDown(scene, [1, 2], transformCtx);
        const preview = tool.onPointerMove(scene, [-1, 0], transformCtx);
        expect(preview.preview?.elements[0].kind).toBe("path");
        expect(preview.commit).toBeUndefined();
        const result = tool.onPointerUp(scene, [-1, 0], transformCtx);
        const element = committed(result.commit)[0];
        const nodes = element.kind === "path" ? element.path.nodes : [];
        expect(nodes[0][0]).toBeCloseTo(1);
        expect(nodes[0][1]).toBeCloseTo(-1);
        expect(nodes[1][0]).toBeCloseTo(1);
        expect(nodes[1][1]).toBeCloseTo(1);
    });

    test("Shift snaps rotation to 15-degree increments", () => {
        const scene = {
            elements: [
                createPath(
                    makePath([
                        [1, 0],
                        [2, 0],
                    ]),
                ),
            ],
        };
        const selection = [scene.elements[0].id];
        const tool = createTool("select");
        const transformCtx: ToolContext = {
            ...ctx,
            selection,
            selectionTransform: { kind: "rotate", pivot: [0, 0] },
            snapRotation: true,
        };
        tool.onPointerDown(scene, [2, 0], transformCtx);
        const angle = (20 * Math.PI) / 180;
        const result = tool.onPointerUp(scene, [2 * Math.cos(angle), 2 * Math.sin(angle)], transformCtx);
        const rotatedElement = committed(result.commit)[0];
        const first = rotatedElement.kind === "path" ? rotatedElement.path.nodes[0] : [0, 0];
        expect(first[0]).toBeCloseTo(Math.cos(Math.PI / 12));
        expect(first[1]).toBeCloseTo(Math.sin(Math.PI / 12));
    });

    test("arc center control translates the whole arc and keeps the pointer offset", () => {
        const arc = createArc([1, 1], 2, 10, 100);
        const scene = { elements: [arc] };
        const transformCtx: ToolContext = {
            ...ctx,
            selection: [arc.id],
            selectionTransform: {
                kind: "arc",
                elementId: arc.id,
                control: "center",
                handle: arc.center,
                minimumRadius: 0.25,
            },
        };
        const tool = createTool("select");
        tool.onPointerDown(scene, [1.2, 1.1], transformCtx);
        expect(tool.onPointerMove(scene, [4.2, 5.1], transformCtx).commit).toBeUndefined();
        expect(committed(tool.onPointerUp(scene, [4.2, 5.1], transformCtx).commit)[0]).toMatchObject({
            kind: "arc",
            center: [4, 5],
            radius: 2,
            angle1: 10,
            angle2: 100,
        });
    });

    test("arc endpoint controls preserve radius and use counterclockwise sweep semantics", () => {
        const arc = createArc([0, 0], 2, 0, 90);
        const scene = { elements: [arc] };
        const startCtx: ToolContext = {
            ...ctx,
            selection: [arc.id],
            selectionTransform: {
                kind: "arc",
                elementId: arc.id,
                control: "start",
                handle: [2, 0],
                minimumRadius: 0.25,
            },
        };
        const startTool = createTool("select");
        startTool.onPointerDown(scene, [2, 0], startCtx);
        const startResult = startTool.onPointerUp(scene, [Math.SQRT2, Math.SQRT2], startCtx);
        expect(committed(startResult.commit)[0]).toMatchObject({
            kind: "arc",
            radius: 2,
            angle1: 45,
            angle2: 90,
        });

        const endCtx: ToolContext = {
            ...startCtx,
            selectionTransform: {
                kind: "arc",
                elementId: arc.id,
                control: "end",
                handle: [0, 2],
                minimumRadius: 0.25,
            },
        };
        const endTool = createTool("select");
        endTool.onPointerDown(scene, [0, 2], endCtx);
        const crossing = endTool.onPointerUp(scene, [Math.SQRT2, -Math.SQRT2], endCtx);
        expect(committed(crossing.commit)[0]).toMatchObject({
            kind: "arc",
            radius: 2,
            angle1: 0,
            angle2: 315,
        });
    });

    test("arc endpoint control closes and reopens with pixel hysteresis", () => {
        /** Point on the radius-2 rim at `degrees`, so the snap window reads in degrees. */
        const onRim = (degrees: number): Pair => [
            2 * Math.cos((degrees * Math.PI) / 180),
            2 * Math.sin((degrees * Math.PI) / 180),
        ];
        const endHandleCtx = (element: SceneElement, handle: Pair): ToolContext => ({
            ...ctx,
            selection: [element.id],
            selectionTransform: {
                kind: "arc",
                elementId: element.id,
                control: "end",
                handle,
                minimumRadius: 0.25,
            },
        });

        // Dragging the end handle inside the shared 10px acquisition radius
        // closes the open arc into a full circle.
        const arc = createArc([0, 0], 2, 0, 90);
        const scene = { elements: [arc] };
        const snapCtx = endHandleCtx(arc, [0, 2]);
        const snapTool = createTool("select");
        snapTool.onPointerDown(scene, [0, 2], snapCtx);
        const snapped = snapTool.onPointerUp(scene, onRim(-3), snapCtx);
        expect(committed(snapped.commit)[0]).toMatchObject({
            kind: "arc",
            radius: 2,
            angle1: 0,
            angle2: 360,
        });

        // A closed arc stays latched inside the 14px release radius, then opens.
        const fullCircle = createArc([0, 0], 2, 0, 360);
        const fullScene = { elements: [fullCircle] };
        const exitCtx = endHandleCtx(fullCircle, [2, 0]);
        const exitTool = createTool("select");
        exitTool.onPointerDown(fullScene, [2, 0], exitCtx);
        expect(exitTool.onPointerMove(fullScene, onRim(-12), exitCtx).commit).toBeUndefined();
        const reopened = exitTool.onPointerUp(fullScene, onRim(-12), exitCtx);
        expect(committed(reopened.commit)[0]).toMatchObject({
            kind: "arc",
            radius: 2,
            angle1: 0,
            angle2: 348,
        });
    });

    test("Alt suppresses baked arc endpoint closure", () => {
        const arc = createArc([0, 0], 2, 0, 90);
        const scene = { elements: [arc] };
        const transformCtx: ToolContext = {
            ...ctx,
            suppressSnap: true,
            selection: [arc.id],
            selectionTransform: {
                kind: "arc",
                elementId: arc.id,
                control: "end",
                handle: [0, 2],
                minimumRadius: 0.25,
            },
        };
        const tool = createTool("select");
        tool.onPointerDown(scene, [0, 2], transformCtx);
        const angle = (-5 * Math.PI) / 180;
        const result = tool.onPointerUp(scene, [2 * Math.cos(angle), 2 * Math.sin(angle)], transformCtx);
        expect(committed(result.commit)[0]).toMatchObject({ angle1: 0, angle2: 355 });
    });

    test("arc radius control preserves angles and clamps to its visible minimum", () => {
        const arc = createArc([0, 0], 2, 20, 200);
        const scene = { elements: [arc] };
        const transformCtx: ToolContext = {
            ...ctx,
            selection: [arc.id],
            selectionTransform: {
                kind: "arc",
                elementId: arc.id,
                control: "radius",
                handle: [2, 0],
                minimumRadius: 0.5,
            },
        };
        const tool = createTool("select");
        tool.onPointerDown(scene, [2, 0], transformCtx);
        const preview = tool.onPointerMove(scene, [0.1, 0], transformCtx);
        expect(preview.commit).toBeUndefined();
        expect(preview.preview?.elements[0]).toMatchObject({
            kind: "arc",
            radius: 0.5,
            angle1: 20,
            angle2: 200,
        });
        expect(committed(tool.onPointerUp(scene, [0.1, 0], transformCtx).commit)[0]).toMatchObject({
            kind: "arc",
            radius: 0.5,
            angle1: 20,
            angle2: 200,
        });
    });

    test("arc radius editing snaps near construction-friendly values", () => {
        const arc = createArc([0, 0], 2, 20, 200);
        const scene = { elements: [arc] };
        const transformCtx: ToolContext = {
            ...ctx,
            selection: [arc.id],
            selectionTransform: {
                kind: "arc",
                elementId: arc.id,
                control: "radius",
                handle: [2, 0],
                minimumRadius: 0.1,
            },
        };
        const tool = createTool("select");
        tool.onPointerDown(scene, [2, 0], transformCtx);
        tool.onPointerMove(scene, [0.8, 0], transformCtx);
        expect(tool.onPointerMove(scene, [0.92, 0], transformCtx).preview?.elements[0]).toMatchObject({
            kind: "arc",
            radius: 1,
        });
        expect(committed(tool.onPointerUp(scene, [0.94, 0], transformCtx).commit)[0]).toMatchObject({
            kind: "arc",
            radius: 1,
        });
    });

    test("anisotropic bounding-box resize converts an arc to an editable elliptical arc", () => {
        const arc = createArc([0, 0], 1, 0, 90);
        const scene = { elements: [arc] };
        const resizeCtx: ToolContext = {
            ...ctx,
            selection: [arc.id],
            selectionTransform: {
                kind: "resize",
                anchor: [-1, -1],
                handle: [1, 1],
                axes: { x: true, y: true },
                minimumScale: [0.1, 0.1],
            },
        };
        const resize = createTool("select");
        resize.onPointerDown(scene, [1, 1], resizeCtx);
        const resized = sceneAfter(scene, resize.onPointerUp(scene, [3, 1], resizeCtx).commit);
        expect(resized.elements[0]).toMatchObject({
            kind: "elliptical-arc",
            center: [1, 0],
            axisX: [2, 0],
            axisY: [0, 1],
            angle1: 0,
            angle2: 90,
        });

        const elliptical = resized.elements[0];
        const endpointCtx: ToolContext = {
            ...ctx,
            selection: [elliptical.id],
            selectionTransform: {
                kind: "arc",
                elementId: elliptical.id,
                control: "end",
                handle: [1, 1],
                minimumRadius: 0.25,
            },
        };
        const endpoint = createTool("select");
        endpoint.onPointerDown(resized, [1, 1], endpointCtx);
        expect(committed(endpoint.onPointerUp(resized, [-1, 0], endpointCtx).commit)[0]).toMatchObject({
            kind: "elliptical-arc",
            center: [1, 0],
            axisX: [2, 0],
            axisY: [0, 1],
            angle1: 0,
            angle2: 180,
        });
    });

    test("elliptical arc center and endpoint controls use affine parameter space", () => {
        const arc = createEllipticalArc([2, 3], [3, 1], [-1, 2], 0, 180);
        const scene = { elements: [arc] };
        const centerCtx: ToolContext = {
            ...ctx,
            selection: [arc.id],
            selectionTransform: {
                kind: "arc",
                elementId: arc.id,
                control: "center",
                handle: arc.center,
                minimumRadius: 0.25,
            },
        };
        const center = createTool("select");
        center.onPointerDown(scene, [2, 3], centerCtx);
        expect(committed(center.onPointerUp(scene, [4, 6], centerCtx).commit)[0]).toMatchObject({
            kind: "elliptical-arc",
            center: [4, 6],
            axisX: [3, 1],
            axisY: [-1, 2],
        });

        const startCtx: ToolContext = {
            ...centerCtx,
            selectionTransform: {
                kind: "arc",
                elementId: arc.id,
                control: "start",
                handle: [5, 4],
                minimumRadius: 0.25,
            },
        };
        const start = createTool("select");
        start.onPointerDown(scene, [5, 4], startCtx);
        expect(committed(start.onPointerUp(scene, [1, 5], startCtx).commit)[0]).toMatchObject({
            kind: "elliptical-arc",
            angle1: 90,
            angle2: 180,
        });
    });

    test("elliptical arc focus controls update eccentricity and rotate the focal axis", () => {
        const arc = createEllipticalArc([0, 0], [4, 0], [0, 3], 0, 180);
        const scene = { elements: [arc] };
        const focalDistance = Math.sqrt(7);
        const focusCtx: ToolContext = {
            ...ctx,
            selection: [arc.id],
            selectionTransform: {
                kind: "arc",
                elementId: arc.id,
                control: "focus2",
                handle: [focalDistance, 0],
                minimumRadius: 0.25,
            },
        };
        const focus = createTool("select");
        focus.onPointerDown(scene, [focalDistance, 0], focusCtx);
        expect(committed(focus.onPointerUp(scene, [0, 3], focusCtx).commit)[0]).toMatchObject({
            kind: "elliptical-arc",
            axisX: [0, 4],
            axisY: [-Math.sqrt(7), 0],
            angle1: 0,
            angle2: 180,
        });

        const noOp = createTool("select");
        noOp.onPointerDown(scene, [focalDistance, 0], focusCtx);
        expect(noOp.onPointerUp(scene, [focalDistance, 0], focusCtx).commit).toBeUndefined();
    });

    test("no-op and cancelled transforms do not commit", () => {
        const scene = {
            elements: [
                createPath(
                    makePath([
                        [0, 0],
                        [2, 0],
                    ]),
                ),
            ],
        };
        const selection = [scene.elements[0].id];
        const transformCtx: ToolContext = {
            ...ctx,
            selection,
            selectionTransform: {
                kind: "resize",
                anchor: [0, 0],
                handle: [2, 0],
                axes: { x: true, y: false },
                minimumScale: [0.1, 0],
            },
        };
        const noOp = createTool("select");
        noOp.onPointerDown(scene, [2, 0], transformCtx);
        expect(noOp.onPointerUp(scene, [2, 0], transformCtx).commit).toBeUndefined();

        const cancelled = createTool("select");
        cancelled.onPointerDown(scene, [2, 0], transformCtx);
        cancelled.onPointerMove(scene, [4, 0], transformCtx);
        expect(cancelled.onCancel()).toMatchObject({ preview: null });
        expect(cancelled.onPointerUp(scene, [4, 0], transformCtx).commit).toBeUndefined();
    });
});
