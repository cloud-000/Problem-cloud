import { number, pair, type DrawNode, type Picture, type Resources } from "./drawing";
import type { Point } from "./scene";
import type { PathStyle } from "./geometry";

type Shape = NonNullable<DrawNode["shape"]>;
const ns = "http://www.w3.org/2000/svg";

export interface RenderSvgOptions {
    /** When true, skip `equation` nodes whose `formulaId` is not in `resources` (for KaTeX HTML overlay). */
    readonly skipMissingEquations?: boolean;
}

function xml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}

export function writeFormulaMarkup(markup: string, draw: number): string {
    if (draw >= 1) return markup;
    const clamped = Math.max(0, draw);
    const matches = markup.match(/<path\b[^>]*>/g);
    const count = matches?.length ?? 0;
    if (count === 0) return markup;
    const spread = Math.min(2.2, 0.55 + count * 0.12);
    let index = 0;
    const withColors = markup.replace(
        /(<g\b[^>]*\bdata-mml-node="mstyle"[^>]*\bfill="([^"]+)")/g,
        '$1 color="$2"',
    );
    const withPaths = withColors.replace(/<path\b[^>]*>/g, (tag) => {
        const k = index++;
        const pk = Math.max(0, Math.min(1, clamped * (1 + spread) - (count > 1 ? (k / (count - 1)) * spread : 0)));
        if (pk <= 0) {
            return tag.replace(/^<path\b/, '<path opacity="0"');
        }
        if (pk < 0.58) {
            return tag.replace(
                /^<path\b/,
                `<path fill-opacity="0" stroke="currentColor" stroke-width="26" pathLength="1" stroke-dasharray="${number(pk / 0.58)} 1"`,
            );
        }
        if (pk < 1) {
            const f = (pk - 0.58) / 0.42;
            return tag.replace(
                /^<path\b/,
                `<path fill-opacity="${number(f)}" stroke="currentColor" stroke-width="26" stroke-opacity="${number(1 - f)}"`,
            );
        }
        return tag;
    });
    return withPaths.replace(/<rect\b[^>]*>/g, (tag) => tag.replace(/^<rect\b/, `<rect opacity="${number(clamped)}"`));
}

function paint(path: string, style: PathStyle, draw: number): string {
    const baseFillOpacity = style.fillOpacity ?? 1;
    const drawFillFactor = draw < 1 && style.stroke !== "none" ? Math.max(0, (draw - 0.8) * 5) : draw;
    const fillOpacity = baseFillOpacity * drawFillFactor;
    if (draw < 1) {
        return `<path d="${xml(path)}" pathLength="1" fill="${xml(style.fill)}" fill-opacity="${number(fillOpacity)}" stroke="${xml(style.stroke)}" stroke-width="${style.strokeWidth}" stroke-dasharray="${number(draw)} 1"/>`;
    }
    const dash = style.dash?.length ? ` stroke-dasharray="${style.dash.map(number).join(" ")}"` : "";
    return `<path d="${xml(path)}" fill="${xml(style.fill)}" fill-opacity="${number(fillOpacity)}" stroke="${xml(style.stroke)}" stroke-width="${style.strokeWidth}"${dash}/>`;
}

function label(value: string, point: Point, size: number, color: string, align: string, opacity = 1): string {
    return `<text transform="translate(${pair(point)}) scale(1 -1)" x="0" y="0" text-anchor="${xml(align)}" dominant-baseline="central" font-family="system-ui, sans-serif" font-size="${size}" fill="${xml(color)}" opacity="${number(opacity)}">${xml(value)}</text>`;
}

function renderAxes(axes: Extract<Shape, { kind: "axes" }>, draw: number): string {
    const { grid, lines, labels, color } = axes;
    const gridMarkup = grid
        ? `<g opacity="0.23">${paint(grid, { stroke: color, strokeWidth: 0.018, fill: "none", fillOpacity: 1 }, draw)}</g>`
        : "";
    return (
        gridMarkup +
        paint(lines, { stroke: color, strokeWidth: 0.031, fill: "none", fillOpacity: 1 }, draw) +
        labels.map((l) => label(l.value, l.point, 0.19, color, l.align, draw)).join("")
    );
}

function renderGeometry(
    geometry: Shape,
    draw: number,
    formulas: Resources,
    id: string,
    skipMissingEquations: boolean,
): string {
    switch (geometry.kind) {
        case "path": {
            const path = paint(geometry.path, geometry.style, draw);
            if (!geometry.clip) return path;
            const [width, height] = geometry.clip;
            return `<clipPath id="${id}"><rect x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}"/></clipPath><g clip-path="url(#${id})">${path}</g>`;
        }
        case "axes":
            return renderAxes(geometry, draw);
        case "text": {
            const { size, color, align } = geometry.style;
            return label(geometry.value, [0, 0], size, color, align, draw);
        }
        case "equation": {
            const formula = formulas[geometry.formulaId];
            if (!formula) {
                if (skipMissingEquations) return "";
                throw new Error(
                    `Formula ${JSON.stringify(geometry.formulaId)} is missing from resources. Pre-declare it in derived({ equations }).`,
                );
            }
            const [x, y, width, height] = formula.box;
            const { size, color, align } = geometry.style;
            const scaleFactor = size / 1000;
            const shiftX = align === "start" ? 0 : align === "middle" ? -width / 2 : -width;
            const body = draw < 1 ? writeFormulaMarkup(formula.markup, draw) : formula.markup;
            return `<g transform="scale(${scaleFactor} ${-scaleFactor}) translate(${shiftX - x} ${-y - height / 2})" color="${xml(color)}">${body}</g>`;
        }
    }
}

function renderObject(
    { shape, at, opacity, draw, scale, rotation, children }: DrawNode,
    formulas: Resources,
    id: string,
    skipMissingEquations: boolean,
): string {
    if (opacity <= 0 || draw <= 0 || scale === 0) return "";
    const reveal = Math.min(1, draw);
    const body = children
        ? children
              .map((child, index) =>
                  renderObject({ ...child, draw: child.draw * reveal }, formulas, `${id}-${index}`, skipMissingEquations),
              )
              .join("")
        : shape
          ? renderGeometry(shape, reveal, formulas, id, skipMissingEquations)
          : "";
    if (!body) return "";
    return `<g opacity="${number(Math.min(1, opacity))}" transform="translate(${pair(at)}) rotate(${number(rotation)}) scale(${number(scale)})">${body}</g>`;
}

export function renderSvg(
    { width, height, view, nodes, background, resources }: Picture,
    options: RenderSvgOptions = {},
): string {
    const skipMissingEquations = options.skipMissingEquations ?? false;
    const [left, bottom, viewWidth, viewHeight] = view;
    const top = -bottom - viewHeight;
    const body = nodes.map((node, index) => renderObject(node, resources, `m${index}`, skipMissingEquations)).join("");
    return `<svg xmlns="${ns}" width="${width}" height="${height}" viewBox="${left} ${top} ${viewWidth} ${viewHeight}"><rect x="${left}" y="${top}" width="${viewWidth}" height="${viewHeight}" fill="${xml(background)}"/><g transform="scale(1 -1)" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`;
}
