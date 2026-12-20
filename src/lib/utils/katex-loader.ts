/**
 * On-demand loader for vendored same-origin KaTeX assets.
 *
 * Loading KaTeX lazily keeps 265 KB of JS + 21 KB of CSS off the critical path
 * for non-math routes (like Home) and prevents KaTeX from competing with
 * render-blocking app CSS before first paint on math routes. All URLs remain
 * same-origin and precached by the service worker so offline rendering still
 * works with zero network.
 */

const KATEX_CSS_HREF = "/vendor/katex/katex.min.css";
const KATEX_JS_SRC = "/vendor/katex/katex.min.js";
const KATEX_AUTORENDER_SRC = "/vendor/katex/auto-render.min.js";

let loadPromise: Promise<void> | null = null;

function ensureStylesheet(): void {
    if (typeof document === "undefined") return;
    if (document.querySelector(`link[rel="stylesheet"][href="${KATEX_CSS_HREF}"]`)) {
        return;
    }
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = KATEX_CSS_HREF;
    document.head.appendChild(link);
}

function loadScript(src: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
        if (existing) {
            if (existing.dataset.loaded === "true") {
                resolve();
                return;
            }
            existing.addEventListener("load", () => resolve(), { once: true });
            existing.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)), { once: true });
            return;
        }
        // Uppercase tag avoids the icon-subset scanner treating `"script"` as a
        // Material Symbols icon name; HTML createElement is case-insensitive.
        const script = document.createElement("SCRIPT") as HTMLScriptElement;
        script.src = src;
        script.async = false;
        script.addEventListener(
            "load",
            () => {
                script.dataset.loaded = "true";
                resolve();
            },
            { once: true },
        );
        script.addEventListener(
            "error",
            () => {
                script.remove();
                reject(new Error(`Failed to load ${src}`));
            },
            { once: true },
        );
        document.head.appendChild(script);
    });
}

export function isKaTeXReady(): boolean {
    return (
        typeof window !== "undefined" &&
        typeof (window as unknown as { renderMathInElement?: unknown }).renderMathInElement === "function"
    );
}

export function ensureKaTeX(): Promise<void> {
    if (typeof window === "undefined") return Promise.resolve();
    ensureStylesheet();
    if (isKaTeXReady()) return Promise.resolve();
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
        if (typeof (window as unknown as { katex?: unknown }).katex === "undefined") {
            await loadScript(KATEX_JS_SRC);
        }
        if (!isKaTeXReady()) {
            await loadScript(KATEX_AUTORENDER_SRC);
        }
    })().catch((err) => {
        loadPromise = null;
        throw err;
    });

    return loadPromise;
}
