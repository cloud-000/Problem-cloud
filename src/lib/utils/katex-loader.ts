/**
 * On-demand loader for vendored same-origin KaTeX assets.
 *
 * Loading KaTeX lazily keeps 265 KB of JS + 21 KB of CSS off the critical path
 * for non-math routes (like Home) and prevents KaTeX from competing with
 * render-blocking app CSS before first paint on math routes. All URLs remain
 * same-origin and precached by the service worker so offline rendering still
 * works with zero network.
 */

import type { KaTeXRenderer } from "#lib/utils/katex-render.js";

const KATEX_CSS_HREF = "/vendor/katex/katex.min.css";
const KATEX_JS_SRC = "/vendor/katex/katex.min.js";

let loadPromise: Promise<void> | null = null;
let stylesheetPromise: Promise<void> | null = null;
let stylesheetReady = false;

function hasLoadedStylesheet(): boolean {
    if (stylesheetReady) return true;
    if (typeof document === "undefined") return true;
    const existing = document.querySelector<HTMLLinkElement>(`link[rel="stylesheet"][href="${KATEX_CSS_HREF}"]`);
    if (existing && (existing.sheet || existing.dataset.loaded === "true")) {
        stylesheetReady = true;
        return true;
    }
    return false;
}

function ensureStylesheet(): Promise<void> {
    if (typeof document === "undefined") return Promise.resolve();
    if (hasLoadedStylesheet()) return Promise.resolve();
    const existing = document.querySelector<HTMLLinkElement>(`link[rel="stylesheet"][href="${KATEX_CSS_HREF}"]`);
    if (stylesheetPromise) return stylesheetPromise;

    stylesheetPromise = new Promise<void>((resolve) => {
        const link = existing ?? document.createElement("link");
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            resolve();
        };
        // Never hang math rendering if stylesheet stalls; do NOT mark
        // `stylesheetReady = true` on timeout so a late error can still retry.
        const timer = window.setTimeout(finish, 1500);
        link.addEventListener(
            "load",
            () => {
                window.clearTimeout(timer);
                stylesheetReady = true;
                link.dataset.loaded = "true";
                finish();
            },
            { once: true },
        );
        link.addEventListener(
            "error",
            () => {
                window.clearTimeout(timer);
                stylesheetReady = false;
                stylesheetPromise = null;
                loadPromise = null;
                link.remove();
                finish();
            },
            { once: true },
        );
        if (!existing) {
            link.rel = "stylesheet";
            link.href = KATEX_CSS_HREF;
            document.head.appendChild(link);
        }
    });
    return stylesheetPromise;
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

export function getKaTeX(): KaTeXRenderer | null {
    if (typeof window === "undefined") return null;
    const candidate = (window as unknown as { katex?: KaTeXRenderer }).katex;
    return typeof candidate?.renderToString === "function" ? candidate : null;
}

export function isKaTeXReady(): boolean {
    return getKaTeX() !== null && hasLoadedStylesheet();
}

export function ensureKaTeX(): Promise<void> {
    if (typeof window === "undefined") return Promise.resolve();
    const cssReady = ensureStylesheet();
    if (isKaTeXReady()) return Promise.resolve();
    if (loadPromise) return loadPromise;

    const pending = (async () => {
        await Promise.all([cssReady, getKaTeX() !== null ? Promise.resolve() : loadScript(KATEX_JS_SRC)]);
    })();
    loadPromise = pending;
    pending.then(
        () => {
            // If CSS failed or timed out before loading, allow a future call to retry.
            if (loadPromise === pending && !isKaTeXReady()) {
                loadPromise = null;
            }
        },
        () => {
            if (loadPromise === pending) loadPromise = null;
        },
    );

    return pending;
}
