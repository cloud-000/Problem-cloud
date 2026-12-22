export type DebriefSaveStatus = "idle" | "saving" | "saved" | "error";

export interface DebriefAutosaveOptions<T> {
    initial: T;
    write: (value: T) => Promise<void>;
    onStatus?: (status: DebriefSaveStatus, error: string | null) => void;
    delayMs?: number;
}

/**
 * Coalesced, ordered autosave writer for one problem's debrief draft.
 *
 * - Debounces typing (`update(draft)`) while flushing immediately on discrete
 *   actions (`update(draft, { immediate: true })`), blur, Enter, or dispose.
 * - Serializes writes so newer edits made while a request is in flight are
 *   always persisted afterwards without race conditions.
 * - Keeps `"saved"` calmly visible once synced instead of resetting on parent
 *   prop refreshes.
 */
export function createDebriefAutosave<T>(options: DebriefAutosaveOptions<T>) {
    const delayMs = options.delayMs ?? 600;
    let saved = JSON.stringify(options.initial);
    let latest = saved;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight: Promise<boolean> | null = null;
    let disposed = false;
    let hasSaved = false;
    let errorPending = false;
    let status: DebriefSaveStatus = "idle";

    function setStatus(next: DebriefSaveStatus, error: string | null = null) {
        if (disposed) return;
        status = next;
        options.onStatus?.(next, error);
    }

    function cancelTimer() {
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
    }

    function schedule(delay = delayMs) {
        cancelTimer();
        if (disposed) return;
        timer = setTimeout(() => {
            timer = undefined;
            void flush();
        }, delay);
    }

    function update(value: T, { immediate = false, delayMs: overrideDelayMs }: { immediate?: boolean; delayMs?: number } = {}) {
        if (disposed) return;
        const serialized = JSON.stringify(value);
        const unchanged = serialized === latest;
        latest = serialized;

        if (latest === saved && !errorPending && !inFlight) {
            cancelTimer();
            setStatus(hasSaved ? "saved" : "idle", null);
            return;
        }

        if (immediate) {
            void flush();
            return;
        }

        if (unchanged && !errorPending && (timer !== undefined || inFlight) && overrideDelayMs === undefined) {
            return;
        }

        if (status === "saved" || status === "error") {
            setStatus("idle", null);
        }
        schedule(overrideDelayMs ?? delayMs);
    }

    function flush(): Promise<boolean> {
        cancelTimer();
        if (inFlight) return inFlight;
        if (latest === saved && !errorPending) {
            return Promise.resolve(true);
        }

        inFlight = Promise.resolve()
            .then(async () => {
                setStatus("saving", null);
                while (latest !== saved || errorPending) {
                    const snapshot = latest;
                    errorPending = false;
                    try {
                        await options.write(JSON.parse(snapshot) as T);
                        saved = snapshot;
                        hasSaved = true;
                    } catch (err) {
                        errorPending = true;
                        const message = err instanceof Error && err.message ? err.message : "Failed to save";
                        setStatus("error", message);
                        return false;
                    }
                }
                setStatus("saved", null);
                return true;
            })
            .finally(() => {
                inFlight = null;
            });

        return inFlight;
    }

    function syncExternal(value: T) {
        if (disposed || inFlight || latest !== saved || errorPending) return;
        const serialized = JSON.stringify(value);
        saved = serialized;
        latest = serialized;
    }

    function isDirty(): boolean {
        return latest !== saved || errorPending || inFlight !== null;
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        cancelTimer();
        if (latest !== saved || errorPending) {
            void flush();
        }
    }

    return {
        update,
        flush,
        syncExternal,
        isDirty,
        dispose,
    };
}
