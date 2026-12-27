import { MAX_RECORDED_ELAPSED_MS, clampElapsedMs } from "#lib/pacing.js";

const AUTO_PAUSE_AWAY_MS = 10_000;
/** Wall-clock gap between consecutive ticks treated as system sleep or background stall. */
const MAX_TICK_JUMP_MS = 60_000;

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
 * overlays/tabs are hidden, auto-pauses when returning after a long absence, and
 * guards against sleep/wake wall-clock jumps and runaway single-problem timers.
 */
export class TrainerClockController {
    startedAt = $state(Date.now());
    timerNow = $state(Date.now());
    tabHidden = $state(typeof document !== "undefined" && document.visibilityState === "hidden");

    #options: TrainerClockOptions;
    #tabHiddenAt: number | null = null;
    #lastTickAt: number | null = null;
    #cappedFlushed = false;
    #wasRunning = false;

    constructor(options: TrainerClockOptions) {
        this.#options = options;
    }

    get autoPaused(): boolean {
        return (
            this.#options.isActive() && !this.#options.getPaused() && (this.tabHidden || this.#options.isOverlayOpen())
        );
    }

    get running(): boolean {
        return this.#options.isActive() && !this.#options.getPaused() && !this.autoPaused;
    }

    #clampedRunningElapsed(now: number): number {
        const effectiveNow =
            this.#lastTickAt != null && now - this.#lastTickAt > MAX_TICK_JUMP_MS ? this.#lastTickAt : now;
        return clampElapsedMs(Math.max(0, effectiveNow - this.startedAt));
    }

    elapsedAt(now: number): number {
        if (this.running) {
            return this.#clampedRunningElapsed(now);
        }
        return clampElapsedMs(this.#options.getStoredElapsedMs());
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
        const clamped = clampElapsedMs(elapsedMs);
        this.timerNow = now;
        this.startedAt = now - clamped;
        this.#cappedFlushed = clamped >= MAX_RECORDED_ELAPSED_MS;
        if (this.#lastTickAt != null) {
            this.#lastTickAt = now;
        }
    }

    /** Call inside an `$effect` to sync `startedAt` and flush on running transitions. */
    syncRunningTransition(running: boolean): void {
        if (running && !this.#wasRunning) {
            const now = Date.now();
            const stored = clampElapsedMs(this.#options.getStoredElapsedMs());
            this.timerNow = now;
            this.startedAt = now - stored;
        } else if (!running && this.#wasRunning && this.#options.isActive()) {
            this.#options.setStoredElapsedMs(this.#clampedRunningElapsed(Date.now()));
            this.#options.onFlush?.();
        }
        this.#wasRunning = running;
    }

    /** Start the periodic UI tick when `running` is true; return cleanup for `$effect`. */
    startTick(): () => void {
        this.#lastTickAt = Date.now();
        const timer = setInterval(() => {
            const now = Date.now();
            const prevTick = this.#lastTickAt;
            this.#lastTickAt = now;

            // Guard against system sleep/wake or severe background throttling.
            if (prevTick != null && now - prevTick > MAX_TICK_JUMP_MS) {
                const preJumpElapsed = clampElapsedMs(Math.max(0, prevTick - this.startedAt));
                this.startedAt = now - preJumpElapsed;
                this.timerNow = now;
                this.#options.setStoredElapsedMs(preJumpElapsed);
                if (this.#options.canAutoPause() && this.#options.isActive() && !this.#options.getPaused()) {
                    this.#options.onAutoPause?.();
                    this.#options.setPaused(true);
                }
                this.#options.onFlush?.();
                return;
            }

            this.timerNow = now;

            // Cap runaway single-problem timers (e.g. visible tab left open without sleep).
            const currentElapsed = Math.max(0, now - this.startedAt);
            if (currentElapsed >= MAX_RECORDED_ELAPSED_MS) {
                this.startedAt = now - MAX_RECORDED_ELAPSED_MS;
                this.#options.setStoredElapsedMs(MAX_RECORDED_ELAPSED_MS);
                if (!this.#cappedFlushed) {
                    this.#cappedFlushed = true;
                    if (this.#options.canAutoPause() && this.#options.isActive() && !this.#options.getPaused()) {
                        this.#options.onAutoPause?.();
                        this.#options.setPaused(true);
                    }
                    this.#options.onFlush?.();
                }
            }
        }, this.#options.tickIntervalMs ?? 250);
        return () => {
            clearInterval(timer);
            this.#lastTickAt = null;
        };
    }

    /** Attach `pagehide` and `visibilitychange` listeners; return cleanup for `onMount`. */
    attachDocumentListeners(): () => void {
        const snapshotBeforeHide = () => {
            if (!this.tabHidden) this.#tabHiddenAt = Date.now();
            this.tabHidden = true;
            if (this.#wasRunning && this.#options.isActive()) {
                this.#options.setStoredElapsedMs(this.#clampedRunningElapsed(Date.now()));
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
            const awayMs = this.#tabHiddenAt != null ? Date.now() - this.#tabHiddenAt : 0;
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
