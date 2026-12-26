import type { Picture, DrawNode } from "./drawing";
import { writeFormulaMarkup } from "./svg-painter";

type Context = CanvasRenderingContext2D;
type Equation = Extract<DrawNode["shape"], { kind: "equation" }>;

export interface CanvasPainterOptions {
    /** When true, skip `equation` nodes whose `formulaId` is not in `resources` (for KaTeX HTML overlay). */
    readonly skipMissingEquations?: boolean;
}

export function surface(width: number, height: number): Context {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is unavailable.");
    return ctx;
}

// Keep reusable paths, glyph images and temporary opacity layers local to a session.
export function canvasPainter(options: CanvasPainterOptions = {}) {
    const skipMissingEquations = options.skipMissingEquations ?? false;
    let resources: Picture["resources"];
    const paths = new Map<string, { path: Path2D; length?: number }>();
    const images = new Map<string, HTMLImageElement>();
    const layers: Context[] = [];
    const measure = document.createElementNS("http://www.w3.org/2000/svg", "path");

    function path(
        ctx: Context,
        d: string,
        draw: number,
        stroke: string,
        width: number,
        fill = "none",
        dash?: readonly number[],
        fillOpacity = 1,
    ) {
        if (!d) return;
        let entry = paths.get(d);
        if (!entry) {
            if (paths.size >= 256) paths.delete(paths.keys().next().value!);
            paths.set(d, (entry = { path: new Path2D(d) }));
        }
        ctx.save();
        if (fill !== "none") {
            ctx.save();
            const drawFillFactor = draw < 1 && stroke !== "none" ? Math.max(0, (draw - 0.8) * 5) : draw;
            ctx.globalAlpha *= fillOpacity * drawFillFactor;
            ctx.fillStyle = fill;
            ctx.fill(entry.path);
            ctx.restore();
        }
        if (stroke !== "none" && width > 0) {
            ctx.strokeStyle = stroke;
            ctx.lineWidth = width;
            if (draw < 1) {
                if (entry.length === undefined) {
                    measure.setAttribute("d", d);
                    entry.length = measure.getTotalLength();
                }
                ctx.setLineDash([entry.length * draw, entry.length]);
            } else if (dash?.length) {
                ctx.setLineDash([...dash]);
            } else {
                ctx.setLineDash([]);
            }
            ctx.stroke(entry.path);
        }
        ctx.restore();
    }

    function label(
        ctx: Context,
        value: string,
        x: number,
        y: number,
        size: number,
        color: string,
        align: string,
        draw: number,
    ) {
        ctx.save();
        ctx.translate(x, y);
        const { a, b } = ctx.getTransform();
        const pixelScale = Math.hypot(a, b);
        ctx.scale(1 / pixelScale, -1 / pixelScale);
        ctx.globalAlpha *= draw;
        ctx.font = `${size * pixelScale}px system-ui, sans-serif`;
        ctx.textAlign = align === "middle" ? "center" : align === "end" ? "right" : "left";
        ctx.textBaseline = "middle";
        ctx.fillStyle = color;
        ctx.fillText(value, 0, 0);
        ctx.restore();
    }

    async function equation(ctx: Context, shape: Equation, draw: number) {
        const formula = resources[shape.formulaId];
        if (!formula) {
            if (skipMissingEquations) return;
            throw new Error(
                `Formula ${JSON.stringify(shape.formulaId)} is missing from resources. Pre-declare it in derived({ equations }).`,
            );
        }
        const { box, markup } = formula;
        const { size, color, align } = shape.style;
        const w = (box[2] * size) / 1000;
        const h = (box[3] * size) / 1000;
        const x = align === "start" ? 0 : align === "middle" ? -w / 2 : -w;
        const escaped = color.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
        let image: HTMLImageElement;
        if (draw >= 1) {
            const key = JSON.stringify([box, markup, color]);
            let cached = images.get(key);
            if (!cached) {
                cached = new Image();
                const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.join(" ")}" width="${box[2]}" height="${box[3]}" color="${escaped}">${markup}</svg>`;
                cached.src = "data:image/svg+xml," + encodeURIComponent(svg);
                await cached.decode();
                if (images.size >= 128) images.delete(images.keys().next().value!);
                images.set(key, cached);
            }
            image = cached;
        } else {
            image = new Image();
            const written = writeFormulaMarkup(markup, draw);
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.join(" ")}" width="${box[2]}" height="${box[3]}" color="${escaped}">${written}</svg>`;
            image.src = "data:image/svg+xml," + encodeURIComponent(svg);
            await image.decode();
        }
        ctx.scale(1, -1);
        ctx.drawImage(image, x, -h / 2, w, h);
    }

    async function paint(ctx: Context, node: DrawNode, parent: number, depth: number) {
        const draw = Math.min(1, node.draw * parent);
        if (draw <= 0 || node.opacity <= 0 || !node.scale) return;
        if (node.opacity < 1) {
            const { width, height } = ctx.canvas;
            let layer = layers[depth];
            if (!layer || layer.canvas.width !== width || layer.canvas.height !== height) {
                layer = layers[depth] = surface(width, height);
            }
            layer.resetTransform();
            layer.clearRect(0, 0, width, height);
            layer.setTransform(ctx.getTransform());
            await paint(layer, { ...node, opacity: 1 }, parent, depth + 1);
            ctx.save();
            ctx.resetTransform();
            ctx.globalAlpha = node.opacity;
            ctx.drawImage(layer.canvas, 0, 0);
            ctx.restore();
            return;
        }
        ctx.save();
        try {
            ctx.translate(...node.at);
            ctx.rotate((node.rotation * Math.PI) / 180);
            ctx.scale(node.scale, node.scale);
            ctx.lineCap = ctx.lineJoin = "round";
            const g = node.shape;
            if (node.children) for (const child of node.children) await paint(ctx, child, draw, depth);
            if (!g) return;
            switch (g.kind) {
                case "path":
                    if (g.clip) {
                        const [w, h] = g.clip;
                        ctx.beginPath();
                        ctx.rect(-w / 2, -h / 2, w, h);
                        ctx.clip();
                    }
                    path(
                        ctx,
                        g.path,
                        draw,
                        g.style.stroke,
                        g.style.strokeWidth,
                        g.style.fill,
                        g.style.dash,
                        g.style.fillOpacity ?? 1,
                    );
                    break;
                case "axes":
                    ctx.globalAlpha = 0.23;
                    path(ctx, g.grid, draw, g.color, 0.018);
                    ctx.globalAlpha = 1;
                    path(ctx, g.lines, draw, g.color, 0.031);
                    for (const l of g.labels) label(ctx, l.value, ...l.point, 0.19, g.color, l.align, draw);
                    break;
                case "text":
                    label(ctx, g.value, 0, 0, g.style.size, g.style.color, g.style.align, draw);
                    break;
                case "equation":
                    await equation(ctx, g, draw);
            }
        } finally {
            ctx.restore();
        }
    }

    return async (ctx: Context, frame: Picture) => {
        resources = frame.resources;
        const [x, y, w, h] = frame.view;
        const { width, height } = ctx.canvas;
        ctx.resetTransform();
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = frame.background;
        ctx.fillRect(0, 0, width, height);
        ctx.setTransform(width / w, 0, 0, -height / h, (-x * width) / w, ((y + h) * height) / h);
        for (const node of frame.nodes) await paint(ctx, node, 1, 0);
        return ctx.canvas;
    };
}
