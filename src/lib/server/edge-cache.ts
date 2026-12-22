type PlatformWithContext = {
    context?: {
        waitUntil?: (promise: Promise<unknown>) => void;
    };
};

/**
 * Returns Cloudflare Workers' default Cache Storage API when available, or
 * `null` in Node/Bun/dev environments without `caches.default`.
 */
export function getEdgeCache(): Cache | null {
    return (globalThis as { caches?: { default?: Cache } }).caches?.default ?? null;
}

/**
 * Stores a cloned response in Cloudflare's edge cache without blocking the
 * response path or leaking unhandled rejections.
 */
export function putInEdgeCache(
    edgeCache: Cache | null,
    cacheKey: Request,
    response: Response,
    platform?: unknown,
): void {
    if (!edgeCache) return;
    const putPromise = Promise.resolve(edgeCache.put(cacheKey, response.clone())).catch(() => undefined);
    const context = (platform as PlatformWithContext | undefined)?.context;
    if (context && typeof context.waitUntil === "function") {
        context.waitUntil(putPromise);
    }
}
