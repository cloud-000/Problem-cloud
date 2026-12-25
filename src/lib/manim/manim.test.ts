import { describe, expect, test } from "bun:test";
import { parse, serialize } from "../asy/codec/index";
import { createEllipse, createEllipticalArc, createFill, makePath } from "../asy/scene/index";
import type { Scene as AsyScene } from "../asy/scene/types";
import { collectEquationOverlays } from "../components/manim/overlay";
import {
    add,
    angleArc,
    animateWhiteboardSketch,
    areaUnder,
    axes,
    beat,
    below,
    bounds,
    card,
    circle,
    contourPlot,
    createSlidingLadderDocument,
    derived,
    dot,
    draw,
    equation,
    fadeIn,
    focusOn,
    fromAsyScene,
    group,
    indicate,
    line,
    linear,
    morph,
    param,
    parallel,
    polygon,
    recolor,
    rectangle,
    regularPolygon,
    renderSvg,
    resetCamera,
    riemannRects,
    rightAngle,
    row,
    sampleDrawing,
    scene,
    stack,
    streamlines,
    text,
    toAsyScene,
    tween,
    vectorField,
    viewportFor,
} from "./index";

describe("Manim pure-TS engine inside problem-cloud", () => {
    test("reactive params, beats, overrides, and camera tracks", () => {
        const theta = param(0, { id: "theta", label: "Angle", min: 0, max: 90, step: 1 });
        const probe = derived(() => {
            const rad = (theta() * Math.PI) / 180;
            return dot([Math.cos(rad) * 2, Math.sin(rad) * 2], { color: "#ffd27d" });
        });

        const s = scene(
            { view: [-8, -4.5, 16, 9], params: [theta] },
            beat(
                { title: "Sweep", caption: "Rotate probe from 0° to 90°" },
                parallel(add(probe), tween(theta, 90, 2, linear), focusOn([1, 1], 2, 2, linear)),
            ),
            beat("Reset", resetCamera(1, linear)),
        );

        expect(s.duration).toBeCloseTo(3, 5);
        expect(s.beats).toHaveLength(2);
        expect(s.beats[0]?.title).toBe("Sweep");
        expect(s.beats[0]?.start).toBeCloseTo(0, 5);
        expect(s.beats[0]?.end).toBeCloseTo(2, 5);
        expect(s.params).toHaveLength(1);
        expect(s.params[0]?.interactive).toBe(true);

        // Midpoint of sweep (t = 1s => theta = 45 deg)
        expect(s.paramValuesAt(1).theta).toBeCloseTo(45, 5);
        const midDrawing = sampleDrawing(s, 1);
        const midDotNode = midDrawing.nodes[0]?.children?.[0];
        expect(midDotNode?.at[0]).toBeCloseTo(Math.SQRT2, 3);
        expect(midDotNode?.at[1]).toBeCloseTo(Math.SQRT2, 3);

        // Override beats timeline
        const overrideDrawing = sampleDrawing(s, 1, { theta: 90 });
        const overrideDot = overrideDrawing.nodes[0]?.children?.[0];
        expect(overrideDot?.at[0]).toBeCloseTo(0, 4);
        expect(overrideDot?.at[1]).toBeCloseTo(2, 4);

        // Camera zoom at t = 2s is 2x (width 8, height 4.5) and resets at t = 3s
        const zoomedView = s.viewAt(2);
        expect(zoomedView[2]).toBeCloseTo(8, 4);
        expect(zoomedView[3]).toBeCloseTo(4.5, 4);
        const resetView = s.viewAt(3);
        expect(resetView[2]).toBeCloseTo(16, 4);
        expect(resetView[3]).toBeCloseTo(9, 4);
    });

    test("morphing, layout, shapes, and vector/scalar fields produce valid geometry", () => {
        const tri = regularPolygon(3, 1.5, { stroke: "#76b7ff" });
        const sq = rectangle(2.5, 2.5, { stroke: "#ff857b" });
        const title = text("Fields & Layout", { size: 0.4 });
        const eq = below(equation("E = -\\nabla V", { size: 0.4 }), title, 0.25);
        const boxed = card(stack([title, eq], { gap: 0.2 }), { at: [0, 2.5] });
        const pairRow = row([circle(0.4), polygon([[-0.4, -0.4], [0.4, -0.4], [0, 0.4]])], { gap: 0.3 });

        expect(bounds(boxed).height).toBeGreaterThan(bounds(title).height);
        expect(bounds(pairRow).width).toBeGreaterThan(1.5);

        const plane = axes({ x: [-2, 2], y: [-1, 2], width: 4, height: 3 });
        const rects = riemannRects(plane, (x) => x * x * 0.25 + 0.2, { count: 6 });
        const ang = angleArc([0, 0], [1, 0], [0, 1], { label: "\\theta" });
        const ra = rightAngle([0, 0], [1, 0], [0, 1]);

        const vf = vectorField((x, y) => [-y, x], { x: [-2, 2], y: [-2, 2], step: 1 });
        const cp = contourPlot((x, y) => x * x + y * y, { x: [-2, 2], y: [-2, 2], levels: [1, 2], resolution: 16 });
        const sl = streamlines((x, y) => [-y, x], { seeds: [[1, 0], [0, 1]], steps: 20, bounds: [-3, -3, 3, 3] });

        const s = scene(
            {},
            parallel(
                add(tri),
                add(boxed),
                add(rects),
                add(ang),
                add(ra),
                add(vf),
                add(cp),
                add(sl),
            ),
            morph(tri, sq, 1, linear),
            recolor(sq, "#71e0bd", 0.5),
            indicate(sq, { seconds: 0.5 }),
        );

        const midMorph = sampleDrawing(s, 0.5);
        expect(midMorph.nodes.length).toBeGreaterThanOrEqual(8);

        // SVG rendering with skipMissingEquations succeeds offline without MathJax resources
        const vp = viewportFor(s, [640, 360]);
        const svg = renderSvg(
            { ...midMorph, ...vp, background: s.background, resources: {} },
            { skipMissingEquations: true },
        );
        expect(svg).toContain("<svg");
        expect(svg).toContain("<path");

        // KaTeX overlay extractor picks up equations cleanly
        const overlays = collectEquationOverlays(midMorph, vp.view, {});
        expect(overlays.some((o) => o.formulaId === "E = -\\nabla V")).toBe(true);
        expect(overlays.some((o) => o.formulaId === "\\theta")).toBe(true);
    });
});

describe("Bidirectional Asymptote <-> Manim bridge", () => {
    test("parse(asy) -> fromAsyScene -> sampleDrawing -> toAsyScene -> serialize round-trip", () => {
        const source = `
pair A = (-2, -1);
pair B = (2, -1);
pair C = (0, 2);
draw(A--B--C--cycle, blue+linewidth(1.5));
draw((-2,0)..(0,1.5)..(2,0), red+dashed);
draw(circle((0,0), 1.5), green);
draw(arc((0,0), 1.2, 0, 90), orange);
dot(A, red);
label("$A$", A, SW);
label("Origin", (0,0), N);
`;
        const parsed = parse(source);
        expect(parsed.diagnostics).toHaveLength(0);

        // Also add an ellipse, elliptical-arc, and fill element to exercise every SceneElement kind
        const augmented: AsyScene = {
            elements: [
                ...parsed.scene.elements,
                createEllipse([1, 1], [0.8, 0], [0, 0.4], { color: { r: 0.5, g: 0.2, b: 0.9 } }),
                createEllipticalArc([-1, 1], [0.6, 0], [0, 0.3], 0, 180, { color: { r: 0.2, g: 0.8, b: 0.8 } }),
                createFill(makePath([[-0.5, -0.5], [0.5, -0.5], [0, 0.3]], { cyclic: true }), {
                    color: { r: 0.2, g: 0.5, b: 1 },
                    opacity: 0.4,
                }),
            ],
        };

        const imported = fromAsyScene(augmented);
        expect(imported.elements.length).toBe(augmented.elements.length);
        expect(imported.byId.size).toBe(augmented.elements.length);

        // Verify label "$A$" became an equation and "Origin" became plain text
        const labelMobs = imported.elements.filter(
            (m) => m.geometry.kind === "equation" || m.geometry.kind === "text",
        );
        expect(labelMobs.some((m) => m.geometry.kind === "equation" && m.geometry.value === "A")).toBe(true);
        expect(labelMobs.some((m) => m.geometry.kind === "text" && m.geometry.value === "Origin")).toBe(true);

        // Animate imported diagram & sample at completion
        const animScene = scene(
            {},
            parallel(...imported.elements.map((m) => draw(m, 1))),
        );
        const drawing = sampleDrawing(animScene, 1);
        const exportedScene = toAsyScene(drawing);

        expect(exportedScene.elements.some((el) => el.kind === "path")).toBe(true);
        expect(exportedScene.elements.some((el) => el.kind === "fill")).toBe(true);
        expect(exportedScene.elements.some((el) => el.kind === "dot")).toBe(true);
        expect(exportedScene.elements.some((el) => el.kind === "label" && el.text === "$A$")).toBe(true);
        expect(exportedScene.elements.some((el) => el.kind === "label" && el.text === "Origin")).toBe(true);

        // Serialize exported AsyScene and re-parse cleanly with zero diagnostics!
        const asyOut = serialize(exportedScene, { precision: 4 });
        expect(asyOut).toContain('label("$A$"');
        expect(asyOut).toContain('label("Origin"');
        const reparsed = parse(asyOut);
        expect(reparsed.diagnostics).toHaveLength(0);
        expect(reparsed.scene.elements.length).toBeGreaterThanOrEqual(8);
    });

    test("fromAsyScene auto-fits oversized Asymptote coordinates into view", () => {
        const bigAsy = parse("draw((0,0)--(100,0)--(100,50)--(0,50)--cycle);");
        const imported = fromAsyScene(bigAsy.scene);
        expect(imported.transform.scale).toBeLessThan(0.2);
        const box = bounds(imported.root);
        expect(box.minX).toBeGreaterThanOrEqual(-7);
        expect(box.maxX).toBeLessThanOrEqual(7);
        expect(box.minY).toBeGreaterThanOrEqual(-4);
        expect(box.maxY).toBeLessThanOrEqual(4);
    });

    test("toAsyScene converts axes and nested group transforms accurately", () => {
        const plane = axes({ x: [-2, 2], y: [-1, 1], width: 4, height: 2, grid: true, labels: true });
        const shifted = group([line([0, 0], [1, 0], { stroke: "#ff0000" })], [2, 3]);
        const s = scene({}, parallel(fadeIn(plane, 0.5), add(shifted)));
        const drawing = sampleDrawing(s, 0.5);
        const asyScene = toAsyScene(drawing);

        expect(asyScene.elements.some((el) => el.kind === "label")).toBe(true);
        const redLine = asyScene.elements.find(
            (el) => el.kind === "path" && el.pen?.namedColor === "red",
        );
        expect(redLine?.kind).toBe("path");
        if (redLine?.kind === "path") {
            expect(redLine.path.nodes[0]?.[0]).toBeCloseTo(2, 4);
            expect(redLine.path.nodes[0]?.[1]).toBeCloseTo(3, 4);
            expect(redLine.path.nodes[1]?.[0]).toBeCloseTo(3, 4);
            expect(redLine.path.nodes[1]?.[1]).toBeCloseTo(3, 4);
        }
    });
});

describe("Whiteboard constraint-solver animation bridge", () => {
    test("animateWhiteboardSketch solves sliding ladder constraints and traces quarter-circle midpoint locus", () => {
        const initialDoc = createSlidingLadderDocument({ length: 4.0, initialFootX: 0.8 });
        const ladderLen = param(4.0, { id: "L", min: 3, max: 5 });

        const animated = animateWhiteboardSketch(
            initialDoc,
            (seconds) => {
                const len = ladderLen();
                const frac = 0.2 + 0.7 * Math.max(0, Math.min(1, seconds));
                return {
                    parameters: {
                        "ladder-length": len,
                        "half-length": len / 2,
                    },
                    drivers: [
                        {
                            feature: { kind: "point", pointId: "B" },
                            target: [len * frac, 0],
                            weight: 10,
                        },
                    ],
                };
            },
            {
                tracePoints: [{ pointId: "M", stroke: "#ffd27d", strokeWidth: 0.05 }],
                traceStepSeconds: 0.1,
            },
        );

        const animScene = scene(
            { params: [ladderLen] },
            add(animated.sketchMobject),
            tween(ladderLen, 4.0, 1, linear),
        );

        // Verify constraint satisfaction across t in [0, 1]
        for (const t of [0, 0.25, 0.5, 0.75, 1.0]) {
            const doc = animated.documentAt(t);
            const ptA = doc.sketch.points.A!.at;
            const ptB = doc.sketch.points.B!.at;
            const ptM = doc.sketch.points.M!.at;

            // A stays on vertical wall (x ≈ 0), B stays on horizontal floor (y ≈ 0)
            expect(ptA[0]).toBeCloseTo(0, 2);
            expect(ptB[1]).toBeCloseTo(0, 2);

            // Rigid ladder length |AB| == 4.0
            const abLen = Math.hypot(ptB[0] - ptA[0], ptB[1] - ptA[1]);
            expect(abLen).toBeCloseTo(4.0, 2);

            // Midpoint M sits at distance L/2 = 2.0 from origin O(0,0) (quarter-circle locus!)
            const omLen = Math.hypot(ptM[0], ptM[1]);
            expect(omLen).toBeCloseTo(2.0, 2);
            expect(ptM[0]).toBeCloseTo(ptB[0] / 2, 2);
            expect(ptM[1]).toBeCloseTo(ptA[1] / 2, 2);
        }

        // Backward scrub determinism: seeking back from t=1.0 to t=0.25 matches clean solve
        const forwardQuarter = animated.documentAt(0.25).sketch.points.M!.at;
        animated.documentAt(1.0);
        const backwardQuarter = animated.documentAt(0.25).sketch.points.M!.at;
        expect(backwardQuarter[0]).toBeCloseTo(forwardQuarter[0], 3);
        expect(backwardQuarter[1]).toBeCloseTo(forwardQuarter[1], 3);

        // Sampled drawing at t = 1.0 includes the golden midpoint locus polyline
        const drawingEnd = sampleDrawing(animScene, 1.0);
        const exported = toAsyScene(drawingEnd);
        expect(exported.elements.length).toBeGreaterThanOrEqual(7);
        const locusStroke = drawingEnd.nodes[0]?.children?.[0]?.children?.[0];
        expect(locusStroke?.shape?.kind).toBe("path");
        if (locusStroke?.shape?.kind === "path") {
            expect(locusStroke.shape.style.stroke).toBe("#ffd27d");
        }
    });

    test("animateWhiteboardSketch evaluates reactive tween params across trace history", () => {
        const initialDoc = createSlidingLadderDocument({ length: 4.0, initialFootX: 0.8 });
        const slideFrac = param(0.2, { id: "frac", min: 0.1, max: 0.95 });

        const animated = animateWhiteboardSketch(
            initialDoc,
            () => ({
                drivers: [{ feature: { kind: "point", pointId: "B" }, target: [4.0 * slideFrac(), 0], weight: 10 }],
            }),
            { tracePoints: [{ pointId: "M", stroke: "#ffd27d" }], traceStepSeconds: 0.2 },
        );

        const s = scene({ params: [slideFrac] }, add(animated.sketchMobject), tween(slideFrac, 0.9, 1.0, linear));
        const drawing = sampleDrawing(s, 1.0);
        const locusNode = drawing.nodes[0]?.children?.[0]?.children?.[0];
        expect(locusNode?.shape?.kind).toBe("path");
        if (locusNode?.shape?.kind === "path") {
            const cmds = locusNode.shape.path.match(/[ML]\s*[-\d.]+\s+[-\d.]+/g) ?? [];
            expect(cmds.length).toBeGreaterThanOrEqual(5);
            // Distinct start and end points along the quarter-circle arc
            expect(cmds[0]).not.toBe(cmds[cmds.length - 1]);
        }
    });

    test("reactive areaUnder domain and riemannRects count + adaptLightBackground card fills", () => {
        const plane = axes({ x: [0, 4], y: [0, 4], width: 6, height: 4 });
        const upper = param(1, { id: "upper", min: 0.5, max: 4 });
        const rectN = param(2, { id: "rectN", min: 1, max: 10 });
        const area = areaUnder(plane, (x) => x, { domain: () => [0, upper()] });
        const rects = riemannRects(plane, (x) => x, { domain: [0, 2], count: () => rectN() });
        const darkCard = card(text("Note", { color: "#f8fafc" }), { fill: "#172133", stroke: "#3b4f70" });

        const s = scene(
            { params: [upper, rectN] },
            add(plane),
            add(area),
            add(rects),
            add(darkCard),
            tween(upper, 3, 1, linear),
            tween(rectN, 6, 1, linear),
        );

        const dStart = sampleDrawing(s, 0);
        const dEnd = sampleDrawing(s, 2);
        const rectPathStart = dStart.nodes[2]?.children?.[0]?.shape;
        const rectPathEnd = dEnd.nodes[2]?.children?.[0]?.shape;
        expect(rectPathStart?.kind).toBe("path");
        expect(rectPathEnd?.kind).toBe("path");
        if (rectPathStart?.kind === "path" && rectPathEnd?.kind === "path") {
            expect((rectPathStart.path.match(/Z/g) ?? []).length).toBe(2);
            expect((rectPathEnd.path.match(/Z/g) ?? []).length).toBe(6);
        }

        const adapted = toAsyScene(dEnd, { adaptLightBackground: true });
        const fills = adapted.elements.filter((el) => el.kind === "fill");
        const cardFill = fills[fills.length - 1];
        expect(cardFill?.kind).toBe("fill");
        if (cardFill?.kind === "fill") {
            // Dark slate fill is adapted to a light card background for light Whiteboard surfaces
            expect((cardFill.pen?.color?.r ?? 0) > 0.85).toBe(true);
        }
    });
});
