/** One session's settings writer. Keeps only the newest draft and orders writes. */
export function createSettingsAutosave<T>(options: {
    initial: T;
    write: (value: T) => Promise<void>;
    onError: (error: unknown) => void;
    delayMs?: number;
    retryMs?: number;
}) {
    let saved = JSON.stringify(options.initial);
    let latest = saved;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight: Promise<void> | null = null;
    let disposed = false;
    let reportedError = false;

    function cancelTimer() {
        clearTimeout(timer);
        timer = undefined;
    }

    function schedule(delay: number) {
        cancelTimer();
        if (!disposed)
            timer = setTimeout(() => {
                void flush();
            }, delay);
    }

    function set(value: T) {
        const serialized = JSON.stringify(value);
        if (serialized === latest || disposed) return;
        latest = serialized;
        if (latest === saved && !inFlight) cancelTimer();
        else schedule(options.delayMs ?? 300);
    }

    function flush(): Promise<void> {
        cancelTimer();
        if (inFlight) return inFlight;
        if (latest === saved) return Promise.resolve();
        // Assign the promise before invoking write, including synchronously
        // throwing adapters. Snapshot strings also detach Svelte's form proxies.
        inFlight = Promise.resolve()
            .then(async () => {
                while (latest !== saved) {
                    const snapshot = latest;
                    try {
                        await options.write(JSON.parse(snapshot) as T);
                        saved = snapshot;
                        reportedError = false;
                    } catch (error) {
                        if (!reportedError && !disposed) options.onError(error);
                        reportedError = true;
                        schedule(options.retryMs ?? 3000);
                        return;
                    }
                }
            })
            .finally(() => {
                inFlight = null;
            });
        return inFlight;
    }

    function dispose() {
        disposed = true;
        // The final write (and any newer queued draft) can finish after unmount.
        // Browser shutdown itself cannot guarantee completion of a network write.
        void flush();
    }

    return { set, flush, dispose };
}
