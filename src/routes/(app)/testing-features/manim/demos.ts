import { parse } from "#lib/asy/codec/index.js";
import type { Diagnostic } from "#lib/asy/codec/index.js";
import {
    add,
    angleArc,
    animateWhiteboardSketch,
    arrow,
    beat,
    card,
    circle,
    contourPlot,
    createSlidingLadderDocument,
    dashedLine,
    derived,
    dot,
    draw,
    dynamicText,
    equation,
    fadeIn,
    fadeOut,
    fromAsyScene,
    group,
    hold,
    indicate,
    line,
    param,
    parallel,
    rightAngle,
    scene,
    sequence,
    smooth,
    text,
    tween,
    vectorField,
    type ManimScene,
    type Mobject,
    type Point,
} from "#lib/manim/index.js";

// ---------------------------------------------------------------------------
// Tab 1: Asymptote -> 3b1b Orthocenter Reflection Proof
// ---------------------------------------------------------------------------

export const DEFAULT_ORTHOCENTER_ASY = `// Classic Olympiad Theorem: Orthocenter Reflection onto Circumcircle
pair O = (0, 0);
pair A = (-0.98, 2.41);
pair B = (-2.38, -1.04);
pair C = (2.38, -1.04);
pair H = (-0.98, 0.34);
pair D = (-0.98, -1.04);
pair Ha = (-0.98, -2.41);

draw(circle(O, 2.6), rgb(0.42, 0.72, 1.0) + linewidth(1.6));
draw(A--B--C--cycle, rgb(0.92, 0.95, 1.0) + linewidth(1.8));
draw(A--Ha, rgb(1.0, 0.82, 0.49) + dashed + linewidth(1.2));
draw(B--H--C, rgb(0.44, 0.88, 0.74) + linewidth(1.3));
draw(B--Ha--C, rgb(1.0, 0.52, 0.48) + dashed + linewidth(1.3));

dot(A, rgb(0.95, 0.97, 1.0));
dot(B, rgb(0.95, 0.97, 1.0));
dot(C, rgb(0.95, 0.97, 1.0));
dot(H, rgb(0.44, 0.88, 0.74));
dot(D, rgb(0.75, 0.82, 0.92));
dot(Ha, rgb(1.0, 0.52, 0.48));

label("$A$", A, N);
label("$B$", B, SW);
label("$C$", C, SE);
label("$H$", H, NE);
label("$D$", D, SE);
label("$H_a$", Ha, S);`;

export interface AsyProofBuildResult {
    readonly scene: ManimScene;
    readonly elementCount: number;
    readonly diagnostics: readonly Diagnostic[];
}

export function buildAsyProofScene(asySource: string): AsyProofBuildResult {
    const parsed = parse(asySource);
    const imported = fromAsyScene(parsed.scene, {
        fitView: [-7.2, -3.4, 7.6, 6.8],
        padding: 0.45,
    });

    const apexDeg = param(112, {
        id: "apex-deg",
        label: "Vertex A Angle (°)",
        min: 52,
        max: 132,
        step: 1,
    });

    const center: Point = [-3.4, 0.05];
    const radius = 2.45;
    const baseAngleRad = -0.41;
    const ptB: Point = [center[0] - radius * Math.cos(baseAngleRad), center[1] + radius * Math.sin(baseAngleRad)];
    const ptC: Point = [center[0] + radius * Math.cos(baseAngleRad), center[1] + radius * Math.sin(baseAngleRad)];

    function dynamicGeometry(deg: number) {
        const rad = (deg * Math.PI) / 180;
        const ptA: Point = [center[0] + radius * Math.cos(rad), center[1] + radius * Math.sin(rad)];
        // In circumcircle centered at O, orthocenter satisfies H - O = (A - O) + (B - O) + (C - O)
        const hx = ptA[0] + ptB[0] + ptC[0] - 2 * center[0];
        const hy = ptA[1] + ptB[1] + ptC[1] - 2 * center[1];
        const ptH: Point = [hx, hy];
        const ptD: Point = [hx, ptB[1]];
        const ptHa: Point = [hx, 2 * ptB[1] - hy];
        return { ptA, ptH, ptD, ptHa };
    }

    const reactiveOverlay = derived(() => {
        const { ptA, ptH, ptD, ptHa } = dynamicGeometry(apexDeg());
        const items: Mobject[] = [
            circle(radius, { at: center, stroke: "#6db7ff", strokeWidth: 0.045 }),
            line(ptA, ptB, { stroke: "#e9eef8", strokeWidth: 0.052 }),
            line(ptB, ptC, { stroke: "#e9eef8", strokeWidth: 0.052 }),
            line(ptC, ptA, { stroke: "#e9eef8", strokeWidth: 0.052 }),
            dashedLine(ptA, ptHa, { stroke: "#ffd27d", strokeWidth: 0.036 }),
            rightAngle(ptD, ptA, ptC, { stroke: "#94a3b8", strokeWidth: 0.03, size: 0.22 }),
            line(ptB, ptH, { stroke: "#71e0bd", strokeWidth: 0.04 }),
            line(ptC, ptH, { stroke: "#71e0bd", strokeWidth: 0.04 }),
            dashedLine(ptB, ptHa, { stroke: "#ff857b", strokeWidth: 0.042 }),
            dashedLine(ptC, ptHa, { stroke: "#ff857b", strokeWidth: 0.042 }),
            angleArc(ptH, ptB, ptC, { radius: 0.36, stroke: "#71e0bd", strokeWidth: 0.035 }),
            angleArc(ptHa, ptC, ptB, { radius: 0.38, stroke: "#ff857b", strokeWidth: 0.035 }),
            dot(ptA, { color: "#f8fafc", radius: 0.095 }),
            dot(ptB, { color: "#f8fafc", radius: 0.095 }),
            dot(ptC, { color: "#f8fafc", radius: 0.095 }),
            dot(ptH, { color: "#71e0bd", radius: 0.1 }),
            dot(ptD, { color: "#cbd5e1", radius: 0.075 }),
            dot(ptHa, { color: "#ff857b", radius: 0.11 }),
            equation("A", { at: [ptA[0], ptA[1] + 0.34], size: 0.34, color: "#f8fafc" }),
            equation("B", { at: [ptB[0] - 0.3, ptB[1] - 0.25], size: 0.34, color: "#f8fafc" }),
            equation("C", { at: [ptC[0] + 0.3, ptC[1] - 0.25], size: 0.34, color: "#f8fafc" }),
            equation("H", { at: [ptH[0] + 0.28, ptH[1] + 0.24], size: 0.34, color: "#71e0bd" }),
            equation("H_a", { at: [ptHa[0] + 0.32, ptHa[1] - 0.28], size: 0.34, color: "#ff857b" }),
        ];
        return group(items);
    });

    const proofTitle = text("Orthocenter Reflection", { at: [3.6, 3.05], size: 0.42, color: "#e2e8f0" });
    const step1Card = card(
        [
            text("1. Imported from Asymptote IR", { at: [0, 0.28], size: 0.24, color: "#93c5fd" }),
            equation("\\triangle ABC \\subset \\odot(O, R)", { at: [0, -0.18], size: 0.34, color: "#f8fafc" }),
        ],
        { at: [3.6, 1.75], stroke: "#3b82f6", fill: "#172133" },
    );
    const step2Card = card(
        [
            text("2. Orthocenter Angle Chase", { at: [0, 0.32], size: 0.24, color: "#71e0bd" }),
            equation("\\angle BHC = 180^\\circ - \\angle A", { at: [0, -0.16], size: 0.34, color: "#d1fae5" }),
        ],
        { at: [3.6, 0.1], stroke: "#10b981", fill: "#142628" },
    );
    const step3Card = card(
        [
            text("3. Reflection Across BC", { at: [0, 0.34], size: 0.24, color: "#ff857b" }),
            equation("\\angle BH_a C = \\angle BHC = 180^\\circ - A", { at: [0, -0.16], size: 0.28, color: "#ffe4e6" }),
        ],
        { at: [3.6, -1.65], padding: [0.58, 0.28], stroke: "#f43f5e", fill: "#2a1720" },
    );
    const conclusionEq = equation("\\therefore\\; H_a \\in \\odot(ABC)", {
        at: [3.6, -3.0],
        size: 0.42,
        color: "#ffd27d",
    });

    const liveAngleReadout = dynamicText(() => {
        const { ptA } = dynamicGeometry(apexDeg());
        const vAB: Point = [ptB[0] - ptA[0], ptB[1] - ptA[1]];
        const vAC: Point = [ptC[0] - ptA[0], ptC[1] - ptA[1]];
        const cosA = (vAB[0] * vAC[0] + vAB[1] * vAC[1]) / (Math.hypot(...vAB) * Math.hypot(...vAC));
        const angleA = (Math.acos(Math.max(-1, Math.min(1, cosA))) * 180) / Math.PI;
        return `∠A = ${angleA.toFixed(1)}°   ·   ∠BHaC = ${(180 - angleA).toFixed(1)}°`;
    }, { at: [-3.4, -3.45], size: 0.24, color: "#ffd27d" });

    // Stagger drawing the imported Asymptote Mobjects for Beat 1 (reveal root group too!)
    const importedDrawClips =
        imported.elements.length > 0
            ? [add(imported.root), parallel(...imported.elements.map((mob) => draw(mob, 1.4)))]
            : [hold(0.5)];

    const highlightTarget = imported.elements[2] ?? imported.elements[0];

    const built = scene(
        { view: [-8, -4.5, 16, 9], background: "#111725", params: [apexDeg] },
        beat(
            {
                title: "Import Asymptote Diagram",
                caption: "Parsed live via parse(asy) -> fromAsyScene() preserving curves, circles, dots & LaTeX labels.",
            },
            parallel(...importedDrawClips, fadeIn(proofTitle, 0.8), fadeIn(step1Card, 1.0)),
            hold(0.6),
        ),
        beat(
            {
                title: "Orthocenter Angle Identity",
                caption: "The altitudes to AC and AB form a cyclic quadrilateral with A, giving ∠BHC = 180° − ∠A.",
            },
            parallel(
                fadeIn(step2Card, 0.9),
                ...(highlightTarget ? [indicate(highlightTarget, { color: "#71e0bd", seconds: 1.1 })] : []),
            ),
            hold(0.7),
        ),
        beat(
            {
                title: "Reflect H Across Side BC",
                caption: "Reflection preserves angle magnitude: ∠BHaC = ∠BHC = 180° − ∠A, so A, B, Ha, C are concyclic.",
            },
            parallel(fadeIn(step3Card, 0.9), draw(conclusionEq, 1.1)),
            hold(0.8),
        ),
        beat(
            {
                title: "Interactive Circumcircle Sweep",
                caption: "Drag Vertex A along the circumcircle — Ha stays pinned to ⊙(ABC) for every acute triangle!",
            },
            parallel(fadeOut(imported.root, 0.5), fadeIn(reactiveOverlay, 0.6), fadeIn(liveAngleReadout, 0.6)),
            tween(apexDeg, 66, 2.2, smooth),
            tween(apexDeg, 126, 2.4, smooth),
            tween(apexDeg, 108, 1.4, smooth),
        ),
    );

    return {
        scene: built,
        elementCount: imported.elements.length,
        diagnostics: parsed.diagnostics,
    };
}

// ---------------------------------------------------------------------------
// Tab 2: Electrostatics Field & Potential Explorer
// ---------------------------------------------------------------------------

export function buildElectrostaticsScene(): ManimScene {
    const q2 = param(1, {
        id: "q2",
        label: "Right Charge q₂",
        min: -1,
        max: 1,
        step: 0.05,
    });
    const probeX = param(0, {
        id: "probe-x",
        label: "Test Charge x",
        min: -2.0,
        max: 2.0,
        step: 0.1,
    });
    const positiveTest = param(true, {
        id: "test-sign",
        label: "Positive Test Charge (+q₀)",
        interactive: true,
    });

    const leftPos: Point = [-2.6, 0.25];
    const rightPos: Point = [2.6, 0.25];
    const probeY = 1.65;
    const softenSq = 0.22;

    function electricField(x: number, y: number): Point {
        const dx1 = x - leftPos[0];
        const dy1 = y - leftPos[1];
        const r1 = Math.pow(dx1 * dx1 + dy1 * dy1 + softenSq, 1.5);

        const dx2 = x - rightPos[0];
        const dy2 = y - rightPos[1];
        const r2 = Math.pow(dx2 * dx2 + dy2 * dy2 + softenSq, 1.5);

        const qRight = q2();
        return [dx1 / r1 + (qRight * dx2) / r2, dy1 / r1 + (qRight * dy2) / r2];
    }

    function electricPotential(x: number, y: number): number {
        const r1 = Math.hypot(x - leftPos[0], y - leftPos[1]) + 0.12;
        const r2 = Math.hypot(x - rightPos[0], y - rightPos[1]) + 0.12;
        return 1 / r1 + q2() / r2;
    }

    const eField = vectorField((x, y) => electricField(x, y), {
        x: [-6.8, 6.8],
        y: [-2.7, 3.6],
        step: 0.85,
        maxLength: 0.62,
        scale: 0.85,
        strokeWidth: 0.032,
        tip: 0.14,
    });

    const equipotentials = contourPlot((x, y) => electricPotential(x, y), {
        x: [-7.2, 7.2],
        y: [-2.8, 3.8],
        levels: [-0.75, -0.42, -0.2, 0, 0.2, 0.42, 0.75, 1.15],
        resolution: [62, 34],
        stroke: (level) => (Math.abs(level) < 1e-6 ? "#e2e8f0" : level > 0 ? "#ff9c8a" : "#76b7ff"),
        strokeWidth: (level) => (Math.abs(level) < 1e-6 ? 0.036 : 0.024),
        dash: (level) => (Math.abs(level) < 1e-6 ? [0.16, 0.1] : undefined),
    });

    const charges = derived(() => {
        const qRight = q2();
        const rightColor = qRight > 0.12 ? "#ff7b72" : qRight < -0.12 ? "#6fd4ff" : "#94a3b8";
        const rightSign = qRight > 0.12 ? `+${qRight.toFixed(1)}` : qRight < -0.12 ? `${qRight.toFixed(1)}` : "0";
        return group([
            circle(0.34, { at: leftPos, fill: "#ff7b72", fillOpacity: 0.9, stroke: "#fff1f2", strokeWidth: 0.04 }),
            text("+q", { at: leftPos, size: 0.28, color: "#0f172a" }),
            circle(0.34, { at: rightPos, fill: rightColor, fillOpacity: 0.9, stroke: "#f8fafc", strokeWidth: 0.04 }),
            text(rightSign, { at: rightPos, size: 0.22, color: "#0f172a" }),
        ]);
    });

    const testChargeLayer = derived(() => {
        const px = probeX();
        const sign = positiveTest() ? 1 : -1;
        const [ex, ey] = electricField(px, probeY);
        const fx = sign * ex;
        const fy = sign * ey;
        const mag = Math.hypot(fx, fy);
        const arrowLen = Math.min(1.55, Math.max(0.35, Math.tanh(mag * 0.9) * 1.45));
        const end: Point = mag > 1e-5 ? [px + (fx / mag) * arrowLen, probeY + (fy / mag) * arrowLen] : [px + 0.01, probeY];
        const color = sign > 0 ? "#ffd27d" : "#c084fc";
        return group([
            ...(mag > 1e-4 ? [arrow([px, probeY], end, { stroke: color, strokeWidth: 0.055, tip: 0.22 })] : []),
            circle(0.16, { at: [px, probeY], fill: color, stroke: "#0f172a", strokeWidth: 0.03 }),
            text(sign > 0 ? "+q₀" : "−q₀", { at: [px, probeY - 0.34], size: 0.22, color }),
        ]);
    });

    // 2x2 Electrostatics Bridge strip along the bottom
    const bridgeBar = group([
        card(equation("\\vec{E} = -\\nabla V", { size: 0.3, color: "#76b7ff" }), {
            at: [-4.95, -3.55],
            padding: [0.28, 0.18],
            stroke: "#3b82f6",
            fill: "#131e31",
        }),
        card(equation("\\vec{F} = q_0\\vec{E}", { size: 0.3, color: "#ffd27d" }), {
            at: [-1.65, -3.55],
            padding: [0.28, 0.18],
            stroke: "#f59e0b",
            fill: "#261f14",
        }),
        card(equation("V = \\sum \\frac{q_i}{r_i}", { size: 0.27, color: "#ff9c8a" }), {
            at: [1.65, -3.55],
            padding: [0.3, 0.28],
            stroke: "#f43f5e",
            fill: "#28161d",
        }),
        card(equation("U = q_0 V", { size: 0.3, color: "#71e0bd" }), {
            at: [4.95, -3.55],
            padding: [0.28, 0.18],
            stroke: "#10b981",
            fill: "#132624",
        }),
    ]);

    const livePotentialHud = dynamicText(
        () => {
            const v = electricPotential(probeX(), probeY);
            const [ex, ey] = electricField(probeX(), probeY);
            const eMag = Math.hypot(ex, ey);
            return `q₂ = ${q2().toFixed(2)}   ·   V(r₀) = ${v.toFixed(2)}   ·   |E(r₀)| = ${eMag.toFixed(2)}`;
        },
        { at: [0, 3.92], size: 0.24, color: "#cbd5e1" },
    );

    return scene(
        { view: [-8, -4.5, 16, 9], background: "#111725", params: [q2, probeX, positiveTest] },
        beat(
            {
                title: "Like Charges (+q, +q)",
                caption: "Field arrows repel from both sources, creating a zero-field saddle point at the midpoint.",
            },
            parallel(fadeIn(eField, 1.0), fadeIn(charges, 0.8), fadeIn(livePotentialHud, 0.8)),
            parallel(fadeIn(equipotentials, 1.1), fadeIn(bridgeBar, 0.9)),
            hold(0.8),
        ),
        beat(
            {
                title: "Morph to Electric Dipole (+q, −q)",
                caption: "Sweeping q₂ from +1 to −1 flips the right source into a sink and births the V = 0 bisector.",
            },
            tween(q2, -1, 3.2, smooth),
            hold(0.9),
        ),
        beat(
            {
                title: "Test Charge Force Probe",
                caption: "Drag Test Charge x or flip its sign to see F = q₀E align with or opposite to E = −∇V.",
            },
            fadeIn(testChargeLayer, 0.7),
            tween(probeX, 1.9, 1.8, smooth),
            tween(probeX, -1.8, 2.2, smooth),
            tween(probeX, 0.4, 1.2, smooth),
        ),
    );
}

// ---------------------------------------------------------------------------
// Tab 3: Whiteboard Constraint-Solver Studio (Sliding Ladder Locus)
// ---------------------------------------------------------------------------

export function buildSolverStudioScene(): ManimScene {
    const ladderLength = param(4.0, {
        id: "ladder-length",
        label: "Ladder Length L",
        min: 2.8,
        max: 4.8,
        step: 0.1,
    });
    const slideProgress = param(0.18, {
        id: "slide-progress",
        label: "Foot Position Ratio",
        min: 0.12,
        max: 0.94,
        step: 0.02,
    });

    const initialDoc = createSlidingLadderDocument({ length: 4.0, initialFootX: 0.72 });
    const fitTransform = { scale: 1.08, offset: [-5.1, -2.55] as Point };

    const animated = animateWhiteboardSketch(
        initialDoc,
        () => {
            const len = ladderLength();
            const frac = slideProgress();
            const footX = Math.max(0.3, Math.min(len - 0.18, len * frac));
            return {
                parameters: {
                    "ladder-length": len,
                    "half-length": len / 2,
                },
                drivers: [
                    {
                        feature: { kind: "point", pointId: "B" },
                        target: [footX, 0],
                        weight: 10,
                    },
                ],
            };
        },
        {
            fitTransform,
            tracePoints: [{ pointId: "M", stroke: "#ffd27d", strokeWidth: 0.055 }],
            traceStepSeconds: 0.1,
        },
    );

    const pointLabels = derived(() => {
        const pO = animated.pointAt("O");
        const pA = animated.pointAt("A");
        const pB = animated.pointAt("B");
        const pM = animated.pointAt("M");
        return group([
            dashedLine(pO, pM, { stroke: "#ffd27d", strokeWidth: 0.032 }),
            equation("O", { at: [pO[0] - 0.3, pO[1] - 0.26], size: 0.3, color: "#94a3b8" }),
            equation("A", { at: [pA[0] - 0.34, pA[1]], size: 0.34, color: "#71e0bd" }),
            equation("B", { at: [pB[0], pB[1] - 0.34], size: 0.34, color: "#ff857b" }),
            equation("M", { at: [pM[0] + 0.3, pM[1] + 0.28], size: 0.34, color: "#ffd27d" }),
        ]);
    });

    const header = text("DampedLeastSquaresSolver · Live Constraint Animation", {
        at: [0, 3.85],
        size: 0.3,
        color: "#cbd5e1",
    });

    const locusCard = card(
        [
            text("Midpoint Locus Theorem", { at: [0, 0.8], size: 0.26, color: "#ffd27d" }),
            equation("|OM| = \\frac{1}{2}|AB| = \\frac{L}{2}", { at: [0, 0.18], size: 0.34, color: "#f8fafc" }),
            equation("x_M^2 + y_M^2 = \\left(\\frac{L}{2}\\right)^2", { at: [0, -0.68], size: 0.34, color: "#93c5fd" }),
        ],
        { at: [3.85, 1.05], padding: [0.46, 0.36], stroke: "#3b4f70", fill: "#172133" },
    );

    const constraintBadge = dynamicText(
        () => {
            const pA = animated.pointAt("A");
            const pB = animated.pointAt("B");
            const pO = animated.pointAt("O");
            const pM = animated.pointAt("M");
            const ab = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]) / fitTransform.scale;
            const om = Math.hypot(pM[0] - pO[0], pM[1] - pO[1]) / fitTransform.scale;
            return `Solved |AB| = ${ab.toFixed(3)}   ·   |OM| = ${om.toFixed(3)}   (L/2 = ${(ladderLength() / 2).toFixed(3)})`;
        },
        { at: [3.85, -1.65], size: 0.23, color: "#71e0bd" },
    );

    return scene(
        { view: [-8, -4.5, 16, 9], background: "#111725", params: [ladderLength, slideProgress] },
        beat(
            {
                title: "Constrained Whiteboard Sketch",
                caption: "A lies on the wall rail, B on the floor rail, |AB| = L, and M is pinned to the midpoint.",
            },
            parallel(add(animated.sketchMobject), fadeIn(header, 0.6), fadeIn(pointLabels, 0.7), fadeIn(locusCard, 0.9)),
            fadeIn(constraintBadge, 0.6),
            hold(0.4),
        ),
        beat(
            {
                title: "Solve & Trace Midpoint Locus",
                caption: "DampedLeastSquaresSolver solves every frame in real time — M traces an exact quarter-circle!",
            },
            tween(slideProgress, 0.92, 4.4, smooth),
            hold(0.8),
        ),
        beat(
            {
                title: "Resize Ladder Length L",
                caption: "ScalarParameter updates live inside the solver — adjust L or scrub to freeze any frame into Whiteboard.",
            },
            tween(slideProgress, 0.48, 1.5, smooth),
            tween(ladderLength, 4.7, 1.6, smooth),
            tween(ladderLength, 3.3, 1.6, smooth),
            tween(ladderLength, 4.0, 1.0, smooth),
        ),
    );
}
