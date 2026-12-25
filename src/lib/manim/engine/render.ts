import type { Point, Scene } from "./scene";

type Awaitable<T> = T | Promise<T>;

export interface Viewport {
    readonly width: number;
    readonly height: number;
    /** Scene coordinates, expanded to fit the requested pixel aspect ratio. */
    readonly view: Scene["view"];
}

export interface RenderSession<Frame> {
    frameAt(seconds: number): Awaitable<Frame>;
    dispose?(): Awaitable<void>;
}

export interface Renderer<Frame> {
    readonly format: string;
    prepare(scene: Scene, viewport: Viewport): Awaitable<RenderSession<Frame>>;
}

export interface FrameSource<Frame> {
    readonly signal?: AbortSignal;
    readonly width: number;
    readonly height: number;
    readonly duration: number;
    readonly fps: number;
    readonly frameCount: number;
    /** Indices 0 through frameCount - 1 are encoded. The endpoint is for scrubbing. */
    frame(index: number): Awaitable<Frame>;
}

export interface Exporter<Frame, Result = Blob> {
    readonly format: string;
    readonly extension: string;
    export(source: FrameSource<Frame>, progress?: (ratio: number) => void): Awaitable<Result>;
}

export interface RenderOptions {
    size?: Point;
    fps?: number;
    /** Request a single still at an exact time, independent of the frame rate. */
    at?: number;
}

export function viewportFor(scene: Pick<Scene, "view">, size?: Point): Viewport {
    const [x, y, w, h] = scene.view;
    const [width, height] = size ?? [1280, Math.max(1, Math.round((1280 * h) / w))];
    if (![width, height].every((value) => Number.isInteger(value) && value > 0 && value <= 8192)) {
        throw new Error("Output dimensions must be integers between 1 and 8192.");
    }
    const viewWidth = Math.max(w, (h * width) / height);
    const viewHeight = Math.max(h, (w * height) / width);
    return { width, height, view: [x - (viewWidth - w) / 2, y - (viewHeight - h) / 2, viewWidth, viewHeight] };
}

// Subtract endpoints as scene ticks so decimal ranges cannot add a trailing frame.
export function rangeDuration(start: number, end: number) {
    return (Math.round(end * 1e6) - Math.round(start * 1e6)) / 1e6;
}

export function countFrames(duration: number, fps: number) {
    if (!Number.isFinite(duration) || duration < 0) throw new RangeError("Invalid scene duration.");
    if (!Number.isFinite(fps) || fps <= 0) throw new RangeError("Frame rate must be finite and positive.");
    const frames = duration * fps;
    const count = Math.max(1, Math.ceil(frames - Number.EPSILON * frames * 2));
    if (!Number.isSafeInteger(count)) throw new RangeError("The scene has too many frames.");
    return count;
}

export async function prepareFrames<Frame>(
    scene: Scene,
    renderer: Renderer<Frame>,
    { size, fps = 30, at }: RenderOptions = {},
) {
    const viewport = viewportFor(scene, size);
    if (at !== undefined && (!Number.isFinite(at) || at < 0)) throw new RangeError("Invalid still time.");
    const duration = at === undefined ? scene.duration : 0;
    const frameCount = countFrames(duration, fps);
    const session = await renderer.prepare(scene, viewport);
    const source: FrameSource<Frame> = {
        width: viewport.width,
        height: viewport.height,
        duration,
        fps,
        frameCount,
        frame(index) {
            if (!Number.isSafeInteger(index) || index < 0 || index > frameCount)
                throw new RangeError("Invalid frame index.");
            const time = at ?? (index === frameCount ? duration : index / fps);
            return session.frameAt(Math.min(scene.duration, time));
        },
    };
    return { source, dispose: () => session.dispose?.() };
}

export async function exportScene<Frame, Result>(
    scene: Scene,
    renderer: Renderer<Frame>,
    exporter: Exporter<NoInfer<Frame>, Result>,
    options: RenderOptions & { progress?: (ratio: number) => void } = {},
): Promise<Result> {
    if (renderer.format !== exporter.format) {
        throw new Error(`Renderer produces ${renderer.format} frames but exporter requires ${exporter.format}.`);
    }
    const { source, dispose } = await prepareFrames(scene, renderer, options);
    try {
        return await exporter.export(source, options.progress);
    } finally {
        await dispose();
    }
}
