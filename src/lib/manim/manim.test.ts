import { describe, expect, test } from "bun:test";
import { parse, serialize } from "../asy/codec/index";
import { createEllipse, createEllipticalArc, createFill, makePath } from "../asy/scene/index";
import type { Scene as AsyScene } from "../asy/scene/types";
import {
    collectEquationOverlays,
    hitTestHandles,
    projectHandleOverlays,
    stageNormalizedToScene,
} from "../components/manim/overlay";
import { buildOrthocenterReflectionScene } from "../../routes/(app)/testing-features/manim/demos";
import {
    add,
    angleArc,
    angleSector,
    areaUnder,
    axes,
    beat,
    below,
    bounds,
    card,
    circle,
    contourPlot,
    delay,
    derived,
    dot,
    draggable,
    draw,
    easeOutBack,
    easeOutCubic,
    equation,
    fadeIn,
    fadeTo,
    focusOn,
    fromAsyScene,
    freePoint,
    group,
    hitTestDrawHandles,
    hitTestHandle,
    ikDrag,
    indicate,
    line,
    linear,
    locusTrail,
    morph,
    movable,
    moveTo,
    onCircle,
    onLine,
    onSegment,
    param,
    parallel,
    polygon,
    popIn,
    recolor,
    rectangle,
    reflectPoint,
    regularPolygon,
    renderSvg,
    resetCamera,
    riemannRects,
    rightAngle,
    row,
    sampleDrawing,
    scene,
    smoother,
    stack,
    stagger,
    streamlines,
    text,
    thereAndBack,
    toAsyScene,
    tween,
    vectorField,
    viewportFor,
    write,
    writeFormulaMarkup,
    type Point,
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

    test("choreography primitives: stagger, delay, fadeTo, popIn, write, easings, and writeFormulaMarkup", () => {
        const a = dot([-2, 0]);
        const b = dot([0, 0]);
        const c = dot([2, 0]);
        const formula = equation("a^2 + b^2 = c^2", { at: [0, 2], size: 0.4 });

        const s = scene(
            {},
            stagger(0.25, popIn(a, 0.5, easeOutBack), popIn(b, 0.5, easeOutBack), popIn(c, 0.5, easeOutBack)),
            delay(0.2, fadeTo(a, 0.2, 0.4, smoother)),
            write(formula, 1.0, easeOutCubic),
        );

        // stagger duration = 2*0.25 + 0.5 = 1.0; delay + fadeTo = 0.6; write = 1.0 => total 2.6
        expect(s.duration).toBeCloseTo(2.6, 5);
        expect(thereAndBack(0.5)).toBeCloseTo(1, 5);
        expect(thereAndBack(0)).toBe(0);
        expect(thereAndBack(1)).toBe(0);

        // At t = 0.25, `a` is mid popIn (overshooting with easeOutBack or rising), `b` just starts, `c` hidden
        const early = sampleDrawing(s, 0.35);
        expect(early.nodes.length).toBeGreaterThanOrEqual(2);

        // After delay + fadeTo (t = 1.6s), `a` has opacity 0.2
        const dimmed = sampleDrawing(s, 1.6);
        expect(dimmed.nodes[0]?.opacity).toBeCloseTo(0.2, 4);

        // Mid-write (t = 2.1s), equation has partial draw progress (0 < draw < 1)
        const midWrite = sampleDrawing(s, 2.1);
        const eqOverlays = collectEquationOverlays(midWrite, s.view, {});
        expect(eqOverlays).toHaveLength(1);
        expect(eqOverlays[0]!.draw).toBeGreaterThan(0);
        expect(eqOverlays[0]!.draw).toBeLessThan(1);

        // writeFormulaMarkup traces strokes first, then fades fill in
        const mockMarkup = '<g><path d="M0 0 L10 0"/><path d="M10 0 L20 0"/></g>';
        const tracing = writeFormulaMarkup(mockMarkup, 0.2);
        expect(tracing).toContain("stroke-dasharray");
        const filling = writeFormulaMarkup(mockMarkup, 0.35);
        expect(filling).toContain("fill-opacity");
        expect(writeFormulaMarkup(mockMarkup, 1)).toBe(mockMarkup);
    });

    test("leaf-reactive PointSource/NumberSource, angleSector, reflectPoint, locusTrail, and draggable", () => {
        const angle = param(0, { id: "angle" });
        const P = (): Point => [2 * Math.cos(angle()), 2 * Math.sin(angle())];
        const seg = line([0, 0], P, { stroke: "#67d5ff" });
        const wedge = angleSector([0, 0], [2, 0], P, { radius: () => 0.6 });
        const trail = locusTrail(P, { startTime: 0, samples: 40, stroke: "#71e0bd" });
        const handleDot = draggable(dot(P, { radius: 0.1, color: "#edf2fc" }), {
            id: "P",
            radius: 0.45,
            color: "#edf2fc",
            onDrag(scenePt, { set }) {
                set(angle, Math.atan2(scenePt[1], scenePt[0]));
            },
        });

        // reflectPoint across x-axis
        const refHalf = reflectPoint([1, 2], [0, 0], [1, 0], 0.5);
        const refFull = reflectPoint([1, 2], [0, 0], [1, 0], 1);
        expect(refHalf[0]).toBeCloseTo(1, 5);
        expect(refHalf[1]).toBeCloseTo(0, 5);
        expect(refFull[0]).toBeCloseTo(1, 5);
        expect(refFull[1]).toBeCloseTo(-2, 5);

        const s = scene(
            { params: [angle] },
            parallel(add(seg), add(wedge), add(trail), add(handleDot)),
            tween(angle, Math.PI / 2, 2, linear),
        );

        expect(s.hasHandles).toBe(true);
        const dEnd = sampleDrawing(s, 2);
        expect(dEnd.handles).toHaveLength(1);
        expect(dEnd.handles![0]!.id).toBe("P");
        expect(dEnd.handles![0]!.at[0]).toBeCloseTo(0, 4);
        expect(dEnd.handles![0]!.at[1]).toBeCloseTo(2, 4);

        // Locus trail builds a multi-point SVG polyline path over [0, 2]
        const trailShape = dEnd.nodes[2]?.shape;
        expect(trailShape?.kind).toBe("path");
        if (trailShape?.kind === "path") {
            expect((trailShape.path.match(/L/g) ?? []).length).toBeGreaterThanOrEqual(20);
        }

        // Dragging handle P to (0, -2) updates angle to -PI/2
        const nextOverrides = s.drag("P", [0, -2], 2);
        expect(nextOverrides.angle).toBeCloseTo(-Math.PI / 2, 5);
        const dragged = sampleDrawing(s, 2, nextOverrides);
        expect(dragged.handles![0]!.at[0]).toBeCloseTo(0, 4);
        expect(dragged.handles![0]!.at[1]).toBeCloseTo(-2, 4);

        // Overlay hit-testing & coordinate mapping
        const view = s.view;
        const projected = projectHandleOverlays(dragged.handles, view);
        expect(projected).toHaveLength(1);
        const scenePt = stageNormalizedToScene(projected[0]!.leftPct / 100, projected[0]!.topPct / 100, view);
        expect(scenePt[0]).toBeCloseTo(0, 4);
        expect(scenePt[1]).toBeCloseTo(-2, 4);
        expect(hitTestHandles(scenePt, dragged.handles)?.id).toBe("P");
        expect(hitTestHandles([5, 5], dragged.handles)).toBeNull();
    });

    test("Orthocenter Reflection 3b1b reverse-direction proof: 5 beats (49.79s), 0 external sliders, draggable A/B/C via onCircle and X/H' via ikDrag", () => {
        const s = buildOrthocenterReflectionScene();
        expect(s.duration).toBeCloseTo(49.79, 2);
        expect(s.beats).toHaveLength(5);
        expect(s.hasHandles).toBe(true);
        // Zero external sliders declared
        expect(s.params.filter((p) => p.slider === true)).toHaveLength(0);

        // Beat 1 before ray DX meets ω: only A, B, C are draggable
        const beat1Early = sampleDrawing(s, 7.0);
        expect(beat1Early.handles?.map((h) => h.id).sort()).toEqual(["A", "B", "C"]);

        // Beat 1 end (after X blooms on ω): all 4 handles A, B, C, X are active
        const beat1End = sampleDrawing(s, 11.4);
        expect(beat1End.handles?.map((h) => h.id).sort()).toEqual(["A", "B", "C", "X"]);

        // Beat 2: inscribed angles on glowing arc CX (eq1 contains \widehat{CX})
        const beat2End = sampleDrawing(s, 18.5);
        const beat2Eqs = collectEquationOverlays(beat2End, beat2End.view ?? s.view, {});
        expect(beat2Eqs.some((eq) => eq.formulaId.includes("\\widehat{CX}"))).toBe(true);
        expect(beat2Eqs.some((eq) => eq.formulaId.includes("\\angle CBX"))).toBe(true);

        // Beat 3: two right triangles chase ∠CAX = 90° - ∠C = ∠CBH => ∠CBX = ∠CBH
        const beat3End = sampleDrawing(s, 29.5);
        const beat3Eqs = collectEquationOverlays(beat3End, beat3End.view ?? s.view, {});
        expect(beat3Eqs.some((eq) => eq.formulaId.includes("\\textcolor{#ffd27d}"))).toBe(true);
        expect(beat3Eqs.some((eq) => eq.formulaId.includes("\\textcolor{#c4b5fd}"))).toBe(true);
        expect(beat3Eqs.some((eq) => eq.formulaId.includes("\\angle CBH"))).toBe(true);

        // Beat 4: ASA 3D fold of △BDH onto △BDX (fold 0 -> 1) proves DH = DX and renames X -> H'
        expect(s.paramValuesAt(30.0).fold).toBeCloseTo(0, 3);
        expect(s.paramValuesAt(35.8).fold).toBeCloseTo(1, 3);
        const beat4Landed = sampleDrawing(s, 37.0);
        expect(beat4Landed.handles?.map((h) => h.id).sort()).toEqual(["A", "B", "C", "X"]);
        const beat4Eqs = collectEquationOverlays(beat4Landed, beat4Landed.view ?? s.view, {});
        expect(beat4Eqs.some((eq) => eq.formulaId.includes("\\triangle BDH \\cong \\triangle BDX"))).toBe(true);
        expect(beat4Eqs.some((eq) => eq.formulaId === "H'")).toBe(true);

        // Drag vertex A into strongly obtuse position (172°) on radius R = 2.75
        const R = 2.75;
        const rad172 = (172 * Math.PI) / 180;
        const dragTarget: Point = [R * Math.cos(rad172), R * Math.sin(rad172)];
        const overrides = s.drag("A", dragTarget, 37.0);
        expect(Number(overrides.degA)).toBeCloseTo(172, 1);

        // Verify H moved outside circumcircle (|OH| > R) while X = H' remains locked on ω (|OX| == R)
        const degA = Number(overrides.degA);
        const degB = Number(s.paramValuesAt(37.0, overrides).degB);
        const degC = Number(s.paramValuesAt(37.0, overrides).degC);
        const onC = (d: number): Point => [R * Math.cos((d * Math.PI) / 180), R * Math.sin((d * Math.PI) / 180)];
        const A = onC(degA);
        const B = onC(degB);
        const C = onC(degC);
        const H: Point = [A[0] + B[0] + C[0], A[1] + B[1] + C[1]];
        const dx = C[0] - B[0];
        const dy = C[1] - B[1];
        const tProj = ((A[0] - B[0]) * dx + (A[1] - B[1]) * dy) / (dx * dx + dy * dy);
        const D: Point = [B[0] + tProj * dx, B[1] + tProj * dy];
        const Hp: Point = [2 * D[0] - H[0], 2 * D[1] - H[1]];

        expect(Math.hypot(H[0], H[1])).toBeGreaterThan(R);
        expect(Math.hypot(Hp[0], Hp[1])).toBeCloseTo(R, 4);

        // Automatic ikDrag on X / H' across acute, obtuse, and antipodal circle targets (< 1e-3 accuracy!)
        for (const targetDeg of [256, 290, 235, 190, 8, 110, 340]) {
            const targetPt = onC(targetDeg);
            const xOverrides = s.drag("X", targetPt, 37.0);
            const afterXDrag = sampleDrawing(s, 37.0, xOverrides);
            const xHandle = afterXDrag.handles!.find((h) => h.id === "X")!;
            expect(Math.hypot(xHandle.at[0] - targetPt[0], xHandle.at[1] - targetPt[1])).toBeLessThan(1e-3);
        }
    });

    test("movable(eq), scene({ movableAll: true }), geometry-aware hit testing, and halo filtering", () => {
        const eq = movable(equation("E = mc^2", { at: [3, 1.5], size: 0.5 }), { id: "eq" });
        const seg = movable(line([-3, -1], [-1, 1]), { id: "seg" });
        const bigCircle = movable(circle(1.5, { at: [-3, 2] }), { id: "ring" });
        const smallDot = movable(dot([0, -2], { radius: 0.1 }), { id: "pt" });
        const grp = movable(group([text("Title", { at: [0, 0] }), dot([1, 0])], [2, -2]), { id: "grp" });

        const s = scene({}, add(eq), add(seg), add(bigCircle), add(smallDot), add(grp), moveTo(eq, [4, 1.5], 1, linear));

        expect(s.hasHandles).toBe(true);
        const d0 = sampleDrawing(s, 0);
        expect(d0.handles).toHaveLength(5);

        const hEq = d0.handles!.find((h) => h.id === "eq")!;
        const hSeg = d0.handles!.find((h) => h.id === "seg")!;
        const hRing = d0.handles!.find((h) => h.id === "ring")!;
        const hPt = d0.handles!.find((h) => h.id === "pt")!;
        const hGrp = d0.handles!.find((h) => h.id === "grp")!;

        expect(hPt.hit?.kind).toBe("point");
        expect(hPt.showHalo).toBe(true);
        expect(hSeg.hit?.kind).toBe("segments");
        expect(hSeg.showHalo).toBe(false);
        expect(hRing.hit?.kind).toBe("segments");
        expect(hRing.showHalo).toBe(false);
        expect(hEq.hit?.kind).toBe("bbox");
        expect(hEq.showHalo).toBe(false);
        expect(hGrp.hit?.kind).toBe("bbox");
        expect(hGrp.showHalo).toBe(false);

        // projectHandleOverlays only projects point handles (showHalo !== false)
        const halos = projectHandleOverlays(d0.handles, s.view);
        expect(halos.map((h) => h.id)).toEqual(["pt"]);

        // Geometry-aware hit testing
        expect(hitTestHandle([3, 1.5], hEq)).toBe(0);
        expect(hitTestHandle([0, 0], hEq)).toBeNull();
        expect(hitTestHandle([-2, 0], hSeg)).toBeCloseTo(0, 6);
        expect(hitTestHandle([-2, 1.0], hSeg)).toBeNull();
        expect(hitTestHandle([-1.5, 2], hRing)).toBeLessThan(0.05);
        expect(hitTestHandle([-3, 2], hRing)).toBeNull();

        expect(hitTestDrawHandles([3, 1.5], d0.handles)?.id).toBe("eq");
        expect(hitTestHandles([-2, 0], d0.handles)?.id).toBe("seg");
        expect(hitTestHandles([-1.5, 2], d0.handles)?.id).toBe("ring");
        expect(hitTestHandles([0, -2], d0.handles)?.id).toBe("pt");

        // Free drag translates equation cleanly via __move:eq override (even across moveTo)
        const ovEq = s.drag("eq", [-1, 2.5], 0);
        expect(ovEq["__move:eq"]).toEqual([-4, 1]);
        const dMoved = sampleDrawing(s, 0, ovEq);
        expect(dMoved.nodes[0]!.at[0]).toBeCloseTo(-1, 6);
        expect(dMoved.nodes[0]!.at[1]).toBeCloseTo(2.5, 6);

        const ovEqT1 = s.drag("eq", [6, 0.5], 1);
        expect(ovEqT1["__move:eq"]).toEqual([2, -1]);

        // scene({ movableAll: true }) wraps all top-level objects while keeping custom handles
        const xParam = param(0, { id: "x" });
        const customDot = movable(dot(() => [xParam(), 0]), {
            id: "custom",
            onDrag([x], { set }) {
                set(xParam, x);
            },
        });
        const allScene = scene(
            { movableAll: true, params: [xParam] },
            add(customDot),
            add(equation("a^2 + b^2 = c^2", { at: [0, 2.5] })),
            add(line([-2, -1], [2, -1])),
            add(axes({ at: [3, -1], width: 3, height: 2 })),
        );
        const allDrawing = sampleDrawing(allScene, 0);
        expect(allDrawing.handles).toHaveLength(4);
        expect(allDrawing.handles!.map((h) => h.id)).toEqual(["custom", "move_1", "move_2", "move_3"]);
        expect(projectHandleOverlays(allDrawing.handles, allScene.view).map((h) => h.id)).toEqual(["custom"]);
        expect(allScene.drag("custom", [2.5, 0], 0).x).toBe(2.5);
        const movedEq = sampleDrawing(allScene, 0, allScene.drag("move_1", [-2, 3], 0));
        expect(movedEq.nodes[1]!.at[0]).toBeCloseTo(-2, 6);
        expect(movedEq.nodes[1]!.at[1]).toBeCloseTo(3, 6);
    });

    test("declarative constraints (onCircle, onSegment, onLine, freePoint) and 1-DOF & 3-DOF ikDrag", () => {
        const degA = param(106, { id: "degA" });
        const degB = param(212, { id: "degB" });
        const degC = param(330, { id: "degC" });
        const segT = param(0.5, { id: "segT" });
        const lineT = param(0.5, { id: "lineT" });
        const freePt = param([0, 0] as Point, { id: "freePt" });

        const R = 2.75;
        const DEG = Math.PI / 180;
        const ptOn = (d: number): Point => [R * Math.cos(d * DEG), R * Math.sin(d * DEG)];
        const A = () => ptOn(degA());
        const B = () => ptOn(degB());
        const C = () => ptOn(degC());
        const H = (): Point => {
            const a = A(),
                b = B(),
                c = C();
            return [a[0] + b[0] + c[0], a[1] + b[1] + c[1]];
        };
        const D = (): Point => {
            const a = A(),
                b = B(),
                c = C();
            const dx = c[0] - b[0],
                dy = c[1] - b[1];
            const t = ((a[0] - b[0]) * dx + (a[1] - b[1]) * dy) / (dx * dx + dy * dy);
            return [b[0] + t * dx, b[1] + t * dy];
        };
        const Hp = (): Point => {
            const h = H(),
                d = D();
            return [2 * d[0] - h[0], 2 * d[1] - h[1]];
        };

        const hA = movable(dot(A), onCircle(degA, [0, 0], R, { avoid: [degB], minGapDeg: 20 }), { id: "A" });
        const hSeg = movable(dot(() => [-2 + 4 * segT(), 0]), onSegment(segT, [-2, 0], [2, 0], { range: [0.1, 0.9] }), {
            id: "S",
        });
        const hLine = movable(dot(() => [0, -2 + 4 * lineT()]), onLine(lineT, [0, -2], [0, 2]), { id: "L" });
        const hFree = movable(dot(freePt), freePoint(freePt, { bounds: [-3, -2, 6, 4] }), { id: "F" });
        const hHp = movable(
            dot(Hp),
            ikDrag({
                target: Hp,
                params: [degA],
                postProcess({ get, set }) {
                    set(degA, ((get(degA) % 360) + 360) % 360);
                },
            }),
            { id: "Hp", radius: 0.48 },
        );
        const hOrthocenter = movable(
            dot(H),
            ikDrag({
                target: H,
                params: [degA, degB, degC],
            }),
            { id: "H", radius: 0.45 },
        );

        const s = scene(
            { params: [degA, degB, degC, segT, lineT, freePt] },
            add(hA),
            add(hSeg),
            add(hLine),
            add(hFree),
            add(hHp),
            add(hOrthocenter),
        );

        // Constraints
        expect(s.drag("A", [5, 0], 0).degA).toBeCloseTo(0, 6);
        const nearB = (205 * Math.PI) / 180;
        expect(s.drag("A", [R * Math.cos(nearB), R * Math.sin(nearB)], 0).degA).toBeCloseTo(192, 6);
        expect(s.drag("S", [10, 0], 0).segT).toBeCloseTo(0.9, 6);
        expect(s.drag("L", [0, 6], 0).lineT).toBeCloseTo(2.0, 6);
        expect(s.drag("F", [9, -7], 0).freePt).toEqual([3, -2]);

        // 1-DOF ikDrag on H'(degA) including exact 180-deg antipodal target
        for (const targetDeg of [256, 285, 190, 76, 340, 8]) {
            const targetPt = ptOn(targetDeg);
            const ov = s.drag("Hp", targetPt, 0);
            const handle = sampleDrawing(s, 0, ov).handles!.find((h) => h.id === "Hp")!;
            expect(Math.hypot(handle.at[0] - targetPt[0], handle.at[1] - targetPt[1])).toBeLessThan(1e-3);
        }

        // 3-DOF ikDrag on orthocenter H(degA, degB, degC) in full 2D!
        for (const target of [[0.6, 0.4], [-0.8, -0.5]] as readonly Point[]) {
            const ov = s.drag("H", target, 0);
            const handleH = sampleDrawing(s, 0, ov).handles!.find((h) => h.id === "H")!;
            expect(Math.hypot(handleH.at[0] - target[0], handleH.at[1] - target[1])).toBeLessThan(1e-3);
            const a = ptOn(ov.degA as number);
            const b = ptOn(ov.degB as number);
            const c = ptOn(ov.degC as number);
            expect(Math.hypot(a[0], a[1])).toBeCloseTo(R, 8);
            expect(Math.hypot(b[0], b[1])).toBeCloseTo(R, 8);
            expect(Math.hypot(c[0], c[1])).toBeCloseTo(R, 8);
        }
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
        const ang = angleArc([0, 0], [1, 0], [0, 1], { label: "\\theta", fill: "#ffd27d", fillOpacity: 0.2 });
        const ra = rightAngle([0, 0], [1, 0], [0, 1]);

        const vf = vectorField((x, y) => [-y, x], { x: [-2, 2], y: [-2, 2], step: 1 });
        const cp = contourPlot((x, y) => x * x + y * y, { x: [-2, 2], y: [-2, 2], levels: [1, 2], resolution: 16 });
        const sl = streamlines((x, y) => [-y, x], { seeds: [[1, 0], [0, 1]], steps: 20, bounds: [-3, -3, 3, 3] });

        const s = scene(
            {},
            parallel(add(tri), add(boxed), add(rects), add(ang), add(ra), add(vf), add(cp), add(sl)),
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

    test("reactive areaUnder domain and riemannRects count", () => {
        const plane = axes({ x: [0, 4], y: [0, 4], width: 6, height: 4 });
        const upper = param(1, { id: "upper", min: 0.5, max: 4 });
        const rectN = param(2, { id: "rectN", min: 1, max: 10 });
        const area = areaUnder(plane, (x) => x, { domain: () => [0, upper()] });
        const rects = riemannRects(plane, (x) => x, { domain: [0, 2], count: () => rectN() });

        const s = scene(
            { params: [upper, rectN] },
            add(plane),
            add(area),
            add(rects),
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
    });
});

describe("Asymptote <-> Manim bridge", () => {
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

        const labelMobs = imported.elements.filter(
            (m) => m.geometry.kind === "equation" || m.geometry.kind === "text",
        );
        expect(labelMobs.some((m) => m.geometry.kind === "equation" && m.geometry.value === "A")).toBe(true);
        expect(labelMobs.some((m) => m.geometry.kind === "text" && m.geometry.value === "Origin")).toBe(true);

        const animScene = scene({}, parallel(...imported.elements.map((m) => draw(m, 1))));
        const drawing = sampleDrawing(animScene, 1);
        const exportedScene = toAsyScene(drawing);

        expect(exportedScene.elements.some((el) => el.kind === "path")).toBe(true);
        expect(exportedScene.elements.some((el) => el.kind === "fill")).toBe(true);
        expect(exportedScene.elements.some((el) => el.kind === "dot")).toBe(true);
        expect(exportedScene.elements.some((el) => el.kind === "label" && el.text === "$A$")).toBe(true);
        expect(exportedScene.elements.some((el) => el.kind === "label" && el.text === "Origin")).toBe(true);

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
        const redLine = asyScene.elements.find((el) => el.kind === "path" && el.pen?.namedColor === "red");
        expect(redLine?.kind).toBe("path");
        if (redLine?.kind === "path") {
            expect(redLine.path.nodes[0]?.[0]).toBeCloseTo(2, 4);
            expect(redLine.path.nodes[0]?.[1]).toBeCloseTo(3, 4);
            expect(redLine.path.nodes[1]?.[0]).toBeCloseTo(3, 4);
            expect(redLine.path.nodes[1]?.[1]).toBeCloseTo(3, 4);
        }
    });
});
