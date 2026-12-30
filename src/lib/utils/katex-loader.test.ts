import { afterEach, describe, expect, test } from "bun:test";

type Listener = () => void;

class FakeElement {
    tagName: string;
    rel = "";
    href = "";
    src = "";
    async = false;
    dataset: Record<string, string> = {};
    sheet: object | null = null;
    removed = false;
    listeners = new Map<string, Listener[]>();

    constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
    }

    addEventListener(type: string, cb: Listener) {
        const list = this.listeners.get(type) ?? [];
        list.push(cb);
        this.listeners.set(type, list);
    }

    dispatch(type: string) {
        const list = this.listeners.get(type) ?? [];
        this.listeners.delete(type);
        for (const cb of list) cb();
    }

    remove() {
        this.removed = true;
        this.onRemove?.();
    }

    onRemove?: () => void;
}

function installFakeDom() {
    const appended: FakeElement[] = [];
    const timers: Array<{ id: number; cb: () => void; cleared: boolean }> = [];
    let nextTimerId = 1;

    const fakeDoc = {
        head: {
            appendChild(el: FakeElement) {
                el.onRemove = () => {
                    const idx = appended.indexOf(el);
                    if (idx >= 0) appended.splice(idx, 1);
                };
                appended.push(el);
                return el;
            },
        },
        createElement(tag: string) {
            return new FakeElement(tag);
        },
        querySelector(selector: string) {
            if (selector.includes("katex.min.css")) {
                return appended.find((e) => e.tagName === "LINK" && e.href.includes("katex.min.css")) ?? null;
            }
            if (selector.includes("katex.min.js")) {
                return appended.find((e) => e.tagName === "SCRIPT" && e.src.includes("katex.min.js")) ?? null;
            }
            return null;
        },
    };

    const fakeWin = {
        katex: { renderToString: (s: string) => s },
        setTimeout(cb: () => void) {
            const entry = { id: nextTimerId++, cb, cleared: false };
            timers.push(entry);
            return entry.id;
        },
        clearTimeout(id: number) {
            const entry = timers.find((t) => t.id === id);
            if (entry) entry.cleared = true;
        },
    };

    (globalThis as unknown as Record<string, unknown>).document = fakeDoc;
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;

    return { appended, timers };
}

describe("katex-loader stylesheet failure and timeout recovery", () => {
    const origWindow = globalThis.window;
    const origDocument = globalThis.document;

    afterEach(() => {
        (globalThis as unknown as Record<string, unknown>).window = origWindow;
        (globalThis as unknown as Record<string, unknown>).document = origDocument;
    });

    test("retries stylesheet load after early CSS error and awaits the retried <link>", async () => {
        const { appended } = installFakeDom();
        // Bust module cache so each test starts with fresh loader state.
        const mod = await import(`./katex-loader.js?case=early-err-${Date.now()}`);

        const firstPromise = mod.ensureKaTeX();
        expect(appended).toHaveLength(1);
        const firstLink = appended[0]!;
        firstLink.dispatch("error");
        await firstPromise;

        expect(firstLink.removed).toBe(true);
        expect(mod.isKaTeXReady()).toBe(false);

        let secondResolved = false;
        const secondPromise = mod.ensureKaTeX().then(() => {
            secondResolved = true;
        });
        expect(appended).toHaveLength(1);
        const secondLink = appended[0]!;
        expect(secondLink).not.toBe(firstLink);

        await Promise.resolve();
        // Must still be awaiting the retried stylesheet, not returning a stale resolved loadPromise.
        expect(secondResolved).toBe(false);

        secondLink.sheet = {};
        secondLink.dispatch("load");
        await secondPromise;
        expect(secondResolved).toBe(true);
        expect(mod.isKaTeXReady()).toBe(true);
    });

    test("recovers when stylesheet times out at 1500ms and fires a late error", async () => {
        const { appended, timers } = installFakeDom();
        const mod = await import(`./katex-loader.js?case=late-err-${Date.now()}`);

        const firstPromise = mod.ensureKaTeX();
        expect(appended).toHaveLength(1);
        const firstLink = appended[0]!;
        expect(timers).toHaveLength(1);

        // Fire the 1500ms stall timeout.
        timers[0]!.cb();
        await firstPromise;
        // Timeout must NOT falsely mark stylesheet ready.
        expect(mod.isKaTeXReady()).toBe(false);

        // Late stylesheet error removes <link> and allows subsequent retry.
        firstLink.dispatch("error");
        expect(firstLink.removed).toBe(true);
        expect(mod.isKaTeXReady()).toBe(false);

        const retryPromise = mod.ensureKaTeX();
        expect(appended).toHaveLength(1);
        const retryLink = appended[0]!;
        retryLink.sheet = {};
        retryLink.dispatch("load");
        await retryPromise;
        expect(mod.isKaTeXReady()).toBe(true);
    });
});
