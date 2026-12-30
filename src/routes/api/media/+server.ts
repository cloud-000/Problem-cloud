import { error, type RequestHandler } from "@sveltejs/kit";
import { getEdgeCache, putInEdgeCache } from "#lib/server/edge-cache.js";
import { assetResponse, offlineAssetSource } from "#lib/server/offline/assets.js";

const MEDIA_CACHE_CONTROL = "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800";

export const GET: RequestHandler = async ({ url, fetch, platform }) => {
    const rawTarget = url.searchParams.get("url");
    if (!rawTarget) {
        throw error(400, "Missing 'url' query parameter");
    }

    const validatedUrl = offlineAssetSource(rawTarget);
    if (!validatedUrl) {
        throw error(403, "Target host is not an allowed media origin");
    }

    const edgeCache = getEdgeCache();
    const cacheKey = new Request(new URL(`/api/media?url=${encodeURIComponent(validatedUrl.href)}`, url.origin));
    if (edgeCache) {
        const cached = await edgeCache.match(cacheKey).catch(() => undefined);
        if (cached) {
            return cached;
        }
    }

    try {
        // Avoid duplicating up to 8 MB of ArrayBuffers in Worker isolate RAM when
        // Cloudflare's PoP-wide edge cache (`caches.default`) is available.
        const response = await assetResponse(validatedUrl, MEDIA_CACHE_CONTROL, fetch, {
            useMemoryCache: !edgeCache,
        });
        putInEdgeCache(edgeCache, cacheKey, response, platform);
        return response;
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.startsWith("OFFLINE_TEMPORARY:")) {
            throw error(502, "Upstream media source unavailable");
        }
        if (message.startsWith("OFFLINE_OPERATION_INVALID:")) {
            throw error(415, "Target is not a valid image");
        }
        if (message.startsWith("OFFLINE_BATCH_TOO_LARGE:")) {
            throw error(413, "Media file is too large");
        }
        throw error(500, "Failed to proxy media");
    }
};
