import { createContext } from "svelte";

export type AppScrollViewport = {
    getElement: () => HTMLElement | null;
};

export const [getAppScrollViewport, setAppScrollViewport] = createContext<AppScrollViewport>();

/** The element's content offset inside the app scroll viewport. */
export function elementScrollOffset(
    element: HTMLElement,
    viewport: HTMLElement,
    edge: "top" | "bottom" = "top",
): number {
    // Prefer layout offsetTop walk when `viewport` is an ancestor offsetParent:
    // unlike getBoundingClientRect() + scrollTop, layout offsets are immune to
    // scroll position, compositor lag, and macOS rubber-band elastic overscroll.
    let offset = 0;
    let current: HTMLElement | null = element;
    while (current && current !== viewport) {
        offset += current.offsetTop;
        const next = current.offsetParent as HTMLElement | null;
        if (next && next !== viewport) offset += next.clientTop;
        current = next;
    }
    if (current === viewport) {
        return offset + (edge === "bottom" ? element.offsetHeight : 0);
    }

    const elementRect = element.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    const edgeOffset = edge === "bottom" ? elementRect.height : 0;
    return elementRect.top - viewportRect.top + viewport.scrollTop + edgeOffset;
}

/** Keep a virtualizer aligned when responsive content above it changes size. */
export function observeScrollOffset(
    element: HTMLElement,
    viewport: HTMLElement,
    onchange: (offset: number) => void,
    edge: "top" | "bottom" = "top",
): () => void {
    let frame = 0;
    let previousOffset = Number.NaN;
    const measure = () => {
        const offset = elementScrollOffset(element, viewport, edge);
        if (Math.abs(offset - previousOffset) < 0.5) return;
        previousOffset = offset;
        onchange(offset);
    };
    const update = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(measure);
    };

    const observer = new ResizeObserver(update);
    observer.observe(element);
    observer.observe(viewport);
    if (element.parentElement) observer.observe(element.parentElement);
    if (viewport.firstElementChild && viewport.firstElementChild !== element) {
        observer.observe(viewport.firstElementChild);
    }
    window.addEventListener("resize", update);
    measure();

    return () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        window.removeEventListener("resize", update);
    };
}
