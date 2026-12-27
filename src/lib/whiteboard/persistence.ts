/**
 * PersistenceIO — the whiteboard's serialization boundary.
 *
 * Framework-neutral: no Svelte runes, no reactive state. It owns the two ways a
 * board leaves and re-enters memory — the Asymptote codec (`toAsy` / parse) and
 * localStorage — and nothing else. The store wires these to reactivity.
 *
 * Payload boundary: **the persisted payload is the `WhiteboardDocument` alone.**
 * View/tool state (pen defaults, stroke color, selection, active tool) is *not*
 * serialized here — that belongs to StyleModel and never rides along with the
 * document. Keep it that way: widening the payload would couple persistence to
 * style and re-introduce a second source of truth on restore.
 *
 * SSR caveat (per repo conventions): all localStorage access is `browser`-guarded
 * and best-effort; a full/blocked store must never break editing.
 */

import { browser } from "$app/env";
import { parse, serialize } from "#lib/asy/codec/index.js";
import type { Scene } from "#lib/asy/scene/types.js";
import {
    parsePersistedWhiteboardDocument,
    resolveWhiteboardDocument,
    type WhiteboardDocument,
} from "#lib/whiteboard/model/index.js";

export type WhiteboardStorage = Pick<Storage, "getItem" | "setItem">;

export interface DocumentPersisterOptions {
    /** Debounce window for normal edits in milliseconds (defaults to 400). */
    delayMs?: number;
    /** Optional storage override (defaults to `localStorage` in the browser). */
    storage?: WhiteboardStorage;
    /** Custom persist writer (overrides `persistDocument` when provided). */
    persist?: (key: string, document: WhiteboardDocument) => void;
    /** Invoked after a document snapshot is persisted. */
    onPersist?: (key: string, document: WhiteboardDocument) => void;
    /** Attach browser lifecycle flush listeners (`pagehide`, `beforeunload`, `visibilitychange`). Defaults to `true`. */
    flushOnLifecycle?: boolean;
}

export interface DocumentPersister {
    /** Schedule a debounced write for the latest document snapshot. */
    schedule(document: WhiteboardDocument): void;
    /** Immediately persist the provided snapshot (or any pending debounced snapshot). */
    flush(document?: WhiteboardDocument): void;
    /** Tear down timers and lifecycle listeners, optionally flushing any pending write first. */
    dispose(flushPending?: boolean, document?: WhiteboardDocument): void;
    /** Whether a debounced write has not yet been flushed. */
    readonly hasPending: boolean;
}

/** Serialize a document's projected Scene to Asymptote text. */
export function documentToAsy(document: WhiteboardDocument): string {
    return serialize(resolveWhiteboardDocument(document));
}

/** Parse Asymptote text into a Scene for loading into a document. */
export function sceneFromAsy(asy: string): Scene {
    return parse(asy).scene;
}

/** Persist a document to localStorage (browser-only, best-effort). */
export function persistDocument(key: string, document: WhiteboardDocument, storage?: WhiteboardStorage): void {
    const target = storage ?? (browser ? localStorage : null);
    if (!target) return;
    try {
        target.setItem(key, JSON.stringify(document));
    } catch {
        // best-effort; a full/blocked store must not break editing
    }
}

/** Restore a persisted document from localStorage, or `null` if absent/invalid. */
export function restoreDocument(key: string, storage?: WhiteboardStorage): WhiteboardDocument | null {
    const target = storage ?? (browser ? localStorage : null);
    if (!target) return null;
    try {
        const raw = target.getItem(key);
        if (!raw) return null;
        return parsePersistedWhiteboardDocument(JSON.parse(raw));
    } catch {
        return null;
    }
}

/**
 * Create a debounced, lifecycle-safe document persister for a single storage key.
 *
 * Normal edits are coalesced over `delayMs`, while explicit `flush(doc)` calls
 * (such as undo/redo/clear-all) and page unload/hide events write synchronously
 * so reloading immediately after an edit or history jump never loses work.
 */
export function createDocumentPersister(key: string, options: DocumentPersisterOptions = {}): DocumentPersister {
    const delayMs = options.delayMs ?? 400;
    const write =
        options.persist ?? ((storageKey: string, doc: WhiteboardDocument) => persistDocument(storageKey, doc, options.storage));
    const attachLifecycle = options.flushOnLifecycle ?? true;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let pendingDocument: WhiteboardDocument | null = null;
    let disposed = false;

    const clearPendingTimer = () => {
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
    };

    const flush = (document?: WhiteboardDocument) => {
        clearPendingTimer();
        const target = document ?? pendingDocument;
        pendingDocument = null;
        if (!target) return;
        write(key, target);
        options.onPersist?.(key, target);
    };

    const schedule = (document: WhiteboardDocument) => {
        if (disposed) return;
        pendingDocument = document;
        clearPendingTimer();
        timer = setTimeout(() => {
            timer = undefined;
            flush();
        }, delayMs);
    };

    const onLifecycleFlush = () => {
        flush();
    };

    const onVisibilityChange = () => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
            flush();
        }
    };

    const hasWindow = attachLifecycle && typeof window !== "undefined";
    const hasDocument = attachLifecycle && typeof document !== "undefined";

    if (hasWindow) {
        window.addEventListener("pagehide", onLifecycleFlush);
        window.addEventListener("beforeunload", onLifecycleFlush);
    }
    if (hasDocument) {
        document.addEventListener("visibilitychange", onVisibilityChange);
    }

    const dispose = (flushPending = true, doc?: WhiteboardDocument) => {
        if (disposed) return;
        disposed = true;
        if (hasWindow) {
            window.removeEventListener("pagehide", onLifecycleFlush);
            window.removeEventListener("beforeunload", onLifecycleFlush);
        }
        if (hasDocument) {
            document.removeEventListener("visibilitychange", onVisibilityChange);
        }
        if (flushPending) {
            flush(doc);
        } else {
            clearPendingTimer();
            pendingDocument = null;
        }
    };

    return {
        schedule,
        flush,
        dispose,
        get hasPending() {
            return pendingDocument !== null;
        },
    };
}
