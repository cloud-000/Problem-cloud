import type { Drawing, DrawNode, Resources } from "#lib/manim/index.js";
import type { Point, View } from "#lib/manim/index.js";

export interface EquationOverlayItem {
    readonly key: string;
    readonly formulaId: string;
    readonly leftPct: number;
    readonly topPct: number;
    readonly fontSizeCqh: number;
    readonly rotationDeg: number;
    readonly align: "start" | "middle" | "end";
    readonly color: string;
    readonly opacity: number;
    readonly draw: number;
}

interface Affine2D {
    readonly a: number;
    readonly b: number;
    readonly c: number;
    readonly d: number;
    readonly tx: number;
    readonly ty: number;
}

const IDENTITY: Affine2D = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

function compose(parent: Affine2D, at: Point, rotationDeg: number, scaleFactor: number): Affine2D {
    const rad = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad) * scaleFactor;
    const sin = Math.sin(rad) * scaleFactor;
    return {
        a: parent.a * cos + parent.c * sin,
        b: parent.b * cos + parent.d * sin,
        c: -parent.a * sin + parent.c * cos,
        d: -parent.b * sin + parent.d * cos,
        tx: parent.a * at[0] + parent.c * at[1] + parent.tx,
        ty: parent.b * at[0] + parent.d * at[1] + parent.ty,
    };
}

/**
 * Collect every visible `equation` node that is not pre-baked in `resources`,
 * projecting its world transform onto stage-relative percentage coordinates so
 * a KaTeX HTML overlay aligns tightly with both Canvas and SVG renderers.
 */
export function collectEquationOverlays(
    drawing: Drawing,
    view: View,
    resources: Resources = {},
): EquationOverlayItem[] {
    const [vx, vy, vw, vh] = view;
    const items: EquationOverlayItem[] = [];

    function walk(
        nodes: readonly DrawNode[],
        parentMatrix: Affine2D,
        parentOpacity: number,
        parentDraw: number,
        prefix: string,
    ): void {
        for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i]!;
            const effOpacity = parentOpacity * Math.min(1, node.opacity);
            const effDraw = parentDraw * Math.min(1, node.draw);
            if (effOpacity <= 0 || effDraw <= 0 || node.scale === 0) continue;

            const matrix = compose(parentMatrix, node.at, node.rotation, node.scale);
            const nodeKey = `${prefix}-${i}`;

            if (node.children) {
                walk(node.children, matrix, effOpacity, effDraw, nodeKey);
            }

            const shape = node.shape;
            if (!shape || shape.kind !== "equation") continue;
            if (resources[shape.formulaId]) continue;

            const wx = matrix.tx;
            const wy = matrix.ty;
            const worldScale = Math.hypot(matrix.a, matrix.b);
            const rotDeg = (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;

            const leftPct = ((wx - vx) / vw) * 100;
            const topPct = ((vy + vh - wy) / vh) * 100;
            // Optical match between KaTeX em-box height and Manim world label size
            const fontSizeCqh = ((shape.style.size * worldScale * 0.92) / vh) * 100;

            items.push({
                key: `${nodeKey}:${shape.formulaId}`,
                formulaId: shape.formulaId,
                leftPct,
                topPct,
                fontSizeCqh,
                rotationDeg: -rotDeg,
                align: shape.style.align,
                color: shape.style.color,
                opacity: effOpacity,
                draw: effDraw,
            });
        }
    }

    walk(drawing.nodes, IDENTITY, 1, 1, "eq");
    return items;
}
