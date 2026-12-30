import type { HostedAllowance } from "#lib/ai/hosted-allowance.js";

const ALLOWANCE_TTL_MS = 5 * 60 * 1000;

export type HostedAllowanceStatus = "idle" | "pending" | "ready" | "unavailable";

class HostedAllowanceStore {
    userId = $state<string | null>(null);
    value = $state<HostedAllowance | null>(null);
    status = $state<HostedAllowanceStatus>("idle");

    #expiresAt = 0;
    #inFlight: Promise<HostedAllowance | null> | null = null;
    #seq = 0;

    /** Returns the cached allowance for `uid`, or `null` if unset / belonging to another user. */
    forUser(uid: string | null | undefined): HostedAllowance | null {
        if (!uid || this.userId !== uid) return null;
        return this.value;
    }

    /** Seed fresh allowance data (e.g. from `/usage`'s SSR load) for all reactive consumers. */
    seed(uid: string, allowance: HostedAllowance | null): void {
        this.#seq += 1;
        this.userId = uid;
        this.value = allowance;
        this.status = "ready";
        this.#expiresAt = Date.now() + ALLOWANCE_TTL_MS;
        this.#inFlight = null;
    }

    /** Invalidate the TTL so the next load refetches fresh allowance data. */
    invalidate(): void {
        this.#expiresAt = 0;
        this.#inFlight = null;
    }

    /** Clear all cached state (e.g. on sign-out). */
    clear(): void {
        this.#seq += 1;
        this.userId = null;
        this.value = null;
        this.status = "idle";
        this.#expiresAt = 0;
        this.#inFlight = null;
    }

    /**
     * Load allowance for `uid`, sharing an in-flight or fresh cached result within
     * `ALLOWANCE_TTL_MS` unless `force` is true (e.g. `invalidate("ai:hosted-usage")`).
     */
    load(
        uid: string,
        fetcher: () => Promise<HostedAllowance | null>,
        options: { force?: boolean; defer?: boolean } = {},
    ): Promise<HostedAllowance | null> {
        const now = Date.now();
        if (!options.force && this.userId === uid && this.#expiresAt > now) {
            if (this.#inFlight) return this.#inFlight;
            if (this.status === "ready") return Promise.resolve(this.value);
        }

        const seq = ++this.#seq;
        if (this.userId !== uid) {
            this.userId = uid;
            this.value = null;
        }
        this.status = "pending";

        const runFetch = (): Promise<HostedAllowance | null> =>
            fetcher().then(
                (allowance) => {
                    if (seq === this.#seq) {
                        this.value = allowance ?? null;
                        this.status = "ready";
                        this.#expiresAt = Date.now() + ALLOWANCE_TTL_MS;
                        this.#inFlight = null;
                    }
                    return allowance ?? null;
                },
                (err) => {
                    if (seq === this.#seq) {
                        this.status = "unavailable";
                        this.#expiresAt = 0;
                        this.#inFlight = null;
                    }
                    throw err;
                },
            );

        const promise = options.defer
            ? new Promise<HostedAllowance | null>((resolvePromise, rejectPromise) => {
                  const run = () => {
                      if (seq !== this.#seq) {
                          resolvePromise(this.userId === uid ? this.value : null);
                          return;
                      }
                      runFetch().then(resolvePromise, rejectPromise);
                  };
                  const win =
                      typeof window !== "undefined"
                          ? (window as Window & {
                                requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
                            })
                          : null;
                  if (win && typeof win.requestIdleCallback === "function") {
                      win.requestIdleCallback(run, { timeout: 1500 });
                  } else {
                      setTimeout(run, 1200);
                  }
              })
            : runFetch();

        // Prevent unhandled rejection noise if no caller awaits this promise directly.
        promise.catch(() => undefined);
        this.#inFlight = promise;
        this.#expiresAt = now + ALLOWANCE_TTL_MS;
        return promise;
    }
}

export const hostedAllowanceStore = new HostedAllowanceStore();
