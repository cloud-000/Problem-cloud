const AUTO_PAUSE_AWAY_MS = 10_000;

export type TrainerClockOptions = {
    getPaused: () => boolean;
    setPaused: (value: boolean) => void;
    canAutoPause: () => boolean;
    isOverlayOpen: () => boolean;
    isActive: () => boolean;
    getStoredElapsedMs: () => number;
    setStoredElapsedMs: (ms: number) => void;
    onAutoPause?: () => void;
    onFlush?: () => void;
    tickIntervalMs?: number;
};

/**
 * Shared reactive timer & visibility/auto-pause controller for Practice and Test
 * views. Keeps wall-clock elapsed time anchored to `startedAt`, freezes while
 * overlays/tabs are hidden, and auto-pauses when returning after a long absence.
 */
export class TrainerClockController {
    startedAt = $state(Date.now());
    timerNow = $state(Date.now());
    tabHidden = $state(
        typeof document !== "undefined" && document.visibilityState === "hidden",
    );

    #options: TrainerClockOptions;
    #tabHiddenAt: number | null = null;
    #wasRunning = false;

    constructor(options: TrainerClockOptions) {
        this.#options = options;
    }

    get autoPaused(): boolean {
        return (
            this.#options.isActive() &&
            !this.#options.getPaused() &&
            (this.tabHidden || this.#options.isOverlayOpen())
        );
    }

    get running(): boolean {
        return (
            this.#options.isActive() &&
            !this.#options.getPaused() &&
            !this.autoPaused
        );
    }

    elapsedAt(now: number): number {
        return this.running
            ? Math.max(0, now - this.startedAt)
            : this.#options.getStoredElapsedMs();
    }

    get elapsedMs(): number {
        return this.elapsedAt(this.timerNow);
    }

    liveElapsed(): number {
        return this.elapsedAt(Date.now());
    }

    /** Re-anchor clock when mounting or resuming a problem with known elapsedMs. */
    reset(elapsedMs: number): void {
        const now = Date.now();
        this.timerNow = now;
        this.startedAt = now - elapsedMs;
    }

    /** Call inside an `$effect` to sync `startedAt` and flush on running transitions. */
    syncRunningTransition(running: boolean): void {
        if (running && !this.#wasRunning) {
            const now = Date.now();
            this.timerNow = now;
            this.startedAt = now - this.#options.getStoredElapsedMs();
        } else if (!running && this.#wasRunning && this.#options.isActive()) {
            this.#options.setStoredElapsedMs(Math.max(0, Date.now() - this.startedAt));
            this.#options.onFlush?.();
        }
        this.#wasRunning = running;
    }

    /** Start the periodic UI tick when `running` is true; return cleanup for `$effect`. */
    startTick(): () => void {
        const timer = setInterval(() => {
            this.timerNow = Date.now();
        }, this.#options.tickIntervalMs ?? 250);
        return () => clearInterval(timer);
    }

    /** Attach `pagehide` and `visibilitychange` listeners; return cleanup for `onMount`. */
    attachDocumentListeners(): () => void {
        const snapshotBeforeHide = () => {
            if (!this.tabHidden) this.#tabHiddenAt = Date.now();
            this.tabHidden = true;
            if (this.#wasRunning && this.#options.isActive()) {
                this.#options.setStoredElapsedMs(Math.max(0, Date.now() - this.startedAt));
            }
            this.#options.onFlush?.();
        };

        const onPageHide = () => {
            snapshotBeforeHide();
        };

        const onVisibilityChange = () => {
            if (document.visibilityState === "hidden") {
                snapshotBeforeHide();
                return;
            }
            const awayMs =
                this.#tabHiddenAt != null ? Date.now() - this.#tabHiddenAt : 0;
            this.#tabHiddenAt = null;
            if (
                awayMs >= AUTO_PAUSE_AWAY_MS &&
                this.#options.canAutoPause() &&
                this.#options.isActive() &&
                !this.#options.getPaused() &&
                !this.#options.isOverlayOpen()
            ) {
                this.#options.onAutoPause?.();
                this.#options.setPaused(true);
            }
            this.tabHidden = false;
        };

        window.addEventListener("pagehide", onPageHide);
        document.addEventListener("visibilitychange", onVisibilityChange);
        return () => {
            window.removeEventListener("pagehide", onPageHide);
            document.removeEventListener("visibilitychange", onVisibilityChange);
        };
    }
}
