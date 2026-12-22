import { PACKAGE_MAX_TOTAL_BYTES } from "#lib/offline/limits.js";
import { ALLOWED_ASSET_HOSTS, extractImageDimensions } from "#lib/utils/media.js";

export { ALLOWED_ASSET_HOSTS };

export const ASSET_MEMORY_CACHE_MAX_BYTES = 8 * 1024 * 1024;
export const ASSET_MEMORY_CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
export const ASSET_MEMORY_CACHE_MAX_ENTRIES = 128;

export interface AssetFetchOptions {
    useMemoryCache?: boolean;
}

const assetMemoryCache = new Map<string, { body: ArrayBuffer; contentType: string }>();
let assetMemoryCacheBytes = 0;

export function clearAssetMemoryCache(): void {
    assetMemoryCache.clear();
    assetMemoryCacheBytes = 0;
}

export function getAssetMemoryCacheStats(): { entries: number; bytes: number } {
    return { entries: assetMemoryCache.size, bytes: assetMemoryCacheBytes };
}

function readAssetMemoryCache(cacheKey: string): { body: ArrayBuffer; contentType: string } | null {
    const cached = assetMemoryCache.get(cacheKey);
    if (!cached) return null;
    // Refresh LRU order.
    assetMemoryCache.delete(cacheKey);
    assetMemoryCache.set(cacheKey, cached);
    return {
        body: cached.body.slice(0),
        contentType: cached.contentType,
    };
}

function writeAssetMemoryCache(cacheKey: string, body: ArrayBuffer, contentType: string): void {
    const byteLength = body.byteLength;
    if (byteLength > ASSET_MEMORY_CACHE_MAX_ENTRY_BYTES || byteLength > ASSET_MEMORY_CACHE_MAX_BYTES) {
        return;
    }

    const existing = assetMemoryCache.get(cacheKey);
    if (existing) {
        assetMemoryCacheBytes -= existing.body.byteLength;
        assetMemoryCache.delete(cacheKey);
    }

    while (
        assetMemoryCache.size >= ASSET_MEMORY_CACHE_MAX_ENTRIES ||
        assetMemoryCacheBytes + byteLength > ASSET_MEMORY_CACHE_MAX_BYTES
    ) {
        const oldestKey = assetMemoryCache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldest = assetMemoryCache.get(oldestKey);
        assetMemoryCache.delete(oldestKey);
        if (oldest) {
            assetMemoryCacheBytes -= oldest.body.byteLength;
        }
    }

    assetMemoryCache.set(cacheKey, { body: body.slice(0), contentType });
    assetMemoryCacheBytes += byteLength;
}

export function offlineAssetSource(raw: string): URL | null {
    try {
        const url = new URL(raw);
        if (url.protocol !== "https:" || !ALLOWED_ASSET_HOSTS.has(url.hostname)) {
            return null;
        }
        url.hash = "";
        return url;
    } catch {
        return null;
    }
}

export async function fetchOfflineAssetSource(
    url: URL,
    fetcher: typeof fetch = fetch,
    options?: AssetFetchOptions,
): Promise<{ body: ArrayBuffer; contentType: string }> {
    const useCache = options?.useMemoryCache ?? fetcher === fetch;
    const cacheKey = url.href;
    if (useCache) {
        const cached = readAssetMemoryCache(cacheKey);
        if (cached) return cached;
    }

    const headers: Record<string, string> = {
        "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        Referer: `${url.origin}/`,
    };

    let response = await fetcher(url, {
        headers,
        credentials: "omit",
        redirect: "follow",
        signal: AbortSignal.timeout(15_000),
    });

    if (
        !response.ok &&
        (url.hostname === "artofproblemsolving.com" || url.hostname.endsWith(".artofproblemsolving.com"))
    ) {
        try {
            const archiveUrl = new URL(`https://web.archive.org/web/2/${url.href}`);
            const archiveResp = await fetcher(archiveUrl, {
                headers,
                credentials: "omit",
                redirect: "follow",
                signal: AbortSignal.timeout(15_000),
            });
            if (archiveResp.ok && archiveResp.headers.get("content-type")?.startsWith("image/")) {
                response = archiveResp;
            }
        } catch (_) {}
    }

    if (!response.ok) {
        throw new Error(`OFFLINE_TEMPORARY:asset HTTP ${response.status}`);
    }
    const contentType = response.headers.get("content-type")?.split(";", 1)[0] ?? "";
    if (!contentType.startsWith("image/")) {
        throw new Error("OFFLINE_OPERATION_INVALID:asset is not an image");
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > PACKAGE_MAX_TOTAL_BYTES) {
        throw new Error("OFFLINE_BATCH_TOO_LARGE:asset");
    }
    const body = await response.arrayBuffer();
    if (body.byteLength > PACKAGE_MAX_TOTAL_BYTES) {
        throw new Error("OFFLINE_BATCH_TOO_LARGE:asset");
    }

    if (useCache) {
        writeAssetMemoryCache(cacheKey, body, contentType);
    }

    return { body, contentType };
}

export async function assetResponse(
    url: URL,
    cacheControl: string = "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800",
    fetcher: typeof fetch = fetch,
    options?: AssetFetchOptions,
): Promise<Response> {
    const fetched = await fetchOfflineAssetSource(url, fetcher, options);
    const dims = extractImageDimensions(fetched.body, fetched.contentType);
    const headers: Record<string, string> = {
        "content-type": fetched.contentType,
        "cache-control": cacheControl,
        "x-content-type-options": "nosniff",
        "cross-origin-resource-policy": "cross-origin",
        "access-control-allow-origin": "*",
    };
    if (dims) {
        headers["x-image-width"] = String(dims.width);
        headers["x-image-height"] = String(dims.height);
        headers["access-control-expose-headers"] = "x-image-width, x-image-height";
    }
    return new Response(fetched.body, { headers });
}
