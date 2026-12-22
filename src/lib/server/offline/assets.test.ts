import { beforeEach, describe, expect, test } from "bun:test";
import {
    ASSET_MEMORY_CACHE_MAX_BYTES,
    ASSET_MEMORY_CACHE_MAX_ENTRY_BYTES,
    assetResponse,
    clearAssetMemoryCache,
    fetchOfflineAssetSource,
    getAssetMemoryCacheStats,
    offlineAssetSource,
} from "./assets";

describe("offline asset server fallback", () => {
    beforeEach(() => {
        clearAssetMemoryCache();
    });

    test("allows only known HTTPS problem-image origins", () => {
        expect(offlineAssetSource("https://latex.artofproblemsolving.com/a.png#diagram")?.toString()).toBe(
            "https://latex.artofproblemsolving.com/a.png",
        );
        expect(offlineAssetSource("https://artofproblemsolving.com/wiki/images/d/de/Mathh.PNG")?.toString()).toBe(
            "https://artofproblemsolving.com/wiki/images/d/de/Mathh.PNG",
        );
        expect(offlineAssetSource("http://latex.artofproblemsolving.com/a.png")).toBeNull();
        expect(offlineAssetSource("https://127.0.0.1/a.png")).toBeNull();
        expect(offlineAssetSource("https://example.com/a.png")).toBeNull();
    });

    // Every origin the corpus actually references as an image must be here, or
    // one CORS-blocked image fails the whole package it appears in.
    test("covers the image origins problem content references", () => {
        for (const host of [
            "artofproblemsolving.com",
            "latex.artofproblemsolving.com",
            "cdn.artofproblemsolving.com",
            "services.artofproblemsolving.com",
            "cdn.jsdelivr.net",
            "i.imgur.com",
            "cdn.discordapp.com",
        ]) {
            expect(offlineAssetSource(`https://${host}/a.png`)?.hostname).toBe(host);
        }
    });

    test("accepts image bytes and rejects a non-image response", async () => {
        const url = new URL("https://latex.artofproblemsolving.com/a.png");
        const image = await fetchOfflineAssetSource(
            url,
            (async () =>
                new Response(new Uint8Array([1, 2, 3]), {
                    headers: { "content-type": "image/png" },
                })) as typeof fetch,
        );
        expect(image.body.byteLength).toBe(3);
        expect(image.contentType).toBe("image/png");

        await expect(
            fetchOfflineAssetSource(
                url,
                (async () =>
                    new Response("not an image", {
                        headers: { "content-type": "text/plain" },
                    })) as typeof fetch,
            ),
        ).rejects.toThrow("asset is not an image");
    });

    test("falls back to archive for challenged artofproblemsolving.com requests", async () => {
        const url = new URL("https://artofproblemsolving.com/wiki/images/test.png");
        const mockFetcher = (async (input: RequestInfo | URL) => {
            const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
            if (reqUrl.includes("web.archive.org")) {
                return new Response(new Uint8Array([9, 8, 7]), {
                    status: 200,
                    headers: { "content-type": "image/png" },
                });
            }
            return new Response("<html>challenge</html>", {
                status: 403,
                headers: { "content-type": "text/html" },
            });
        }) as typeof fetch;

        const image = await fetchOfflineAssetSource(url, mockFetcher);
        expect(image.body.byteLength).toBe(3);
        expect(image.contentType).toBe("image/png");
    });

    test("assetResponse sets security and cache headers correctly", async () => {
        const url = new URL("https://latex.artofproblemsolving.com/a.png");
        const response = await assetResponse(
            url,
            "public, max-age=3600",
            (async () =>
                new Response(new Uint8Array([4, 5]), {
                    headers: { "content-type": "image/png" },
                })) as typeof fetch,
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/png");
        expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    });

    test("caches assets with custom fetcher when useMemoryCache is enabled", async () => {
        const url = new URL("https://latex.artofproblemsolving.com/cached.png");
        let calls = 0;
        const mockFetcher = (async () => {
            calls += 1;
            return new Response(new Uint8Array([10, 20, 30]), {
                headers: { "content-type": "image/png" },
            });
        }) as typeof fetch;

        const first = await fetchOfflineAssetSource(url, mockFetcher, { useMemoryCache: true });
        const second = await fetchOfflineAssetSource(url, mockFetcher, { useMemoryCache: true });

        expect(calls).toBe(1);
        expect(new Uint8Array(first.body)).toEqual(new Uint8Array([10, 20, 30]));
        expect(new Uint8Array(second.body)).toEqual(new Uint8Array([10, 20, 30]));
    });

    test("enforces byte budget LRU eviction and skips oversized entries", async () => {
        const fetchedUrls: string[] = [];
        const makeFetcher = (size: number) =>
            (async (input: RequestInfo | URL) => {
                fetchedUrls.push(input instanceof URL ? input.href : String(input));
                return new Response(new Uint8Array(size), {
                    headers: { "content-type": "image/png" },
                });
            }) as typeof fetch;

        const twoMiB = ASSET_MEMORY_CACHE_MAX_ENTRY_BYTES;
        const u1 = new URL("https://latex.artofproblemsolving.com/1.png");
        const u2 = new URL("https://latex.artofproblemsolving.com/2.png");
        const u3 = new URL("https://latex.artofproblemsolving.com/3.png");
        const u4 = new URL("https://latex.artofproblemsolving.com/4.png");
        const u5 = new URL("https://latex.artofproblemsolving.com/5.png");
        const huge = new URL("https://latex.artofproblemsolving.com/huge.png");

        // Fill cache to exact 8 MiB budget (4 x 2 MiB).
        for (const u of [u1, u2, u3, u4]) {
            await fetchOfflineAssetSource(u, makeFetcher(twoMiB), { useMemoryCache: true });
        }
        expect(getAssetMemoryCacheStats()).toEqual({
            entries: 4,
            bytes: ASSET_MEMORY_CACHE_MAX_BYTES,
        });

        // Touch u1 so u2 becomes the least recently used entry.
        await fetchOfflineAssetSource(u1, makeFetcher(twoMiB), { useMemoryCache: true });
        expect(fetchedUrls).toHaveLength(4);

        // Inserting u5 (2 MiB) must evict u2, keeping u1/u3/u4/u5 within budget.
        await fetchOfflineAssetSource(u5, makeFetcher(twoMiB), { useMemoryCache: true });
        expect(getAssetMemoryCacheStats()).toEqual({
            entries: 4,
            bytes: ASSET_MEMORY_CACHE_MAX_BYTES,
        });

        // u1 is still cached (no new fetch), while u2 must refetch.
        await fetchOfflineAssetSource(u1, makeFetcher(twoMiB), { useMemoryCache: true });
        expect(fetchedUrls).toHaveLength(5);
        await fetchOfflineAssetSource(u2, makeFetcher(twoMiB), { useMemoryCache: true });
        expect(fetchedUrls).toHaveLength(6);

        // Entries larger than MAX_ENTRY_BYTES are returned but not stored in memory cache.
        const oversized = await fetchOfflineAssetSource(huge, makeFetcher(twoMiB + 1), { useMemoryCache: true });
        expect(oversized.body.byteLength).toBe(twoMiB + 1);
        expect(getAssetMemoryCacheStats().bytes).toBeLessThanOrEqual(ASSET_MEMORY_CACHE_MAX_BYTES);
        await fetchOfflineAssetSource(huge, makeFetcher(twoMiB + 1), { useMemoryCache: true });
        expect(fetchedUrls).toHaveLength(8);
    });
});
