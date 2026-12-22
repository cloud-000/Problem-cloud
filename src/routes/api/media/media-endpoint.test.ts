import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clearAssetMemoryCache } from "#lib/server/offline/assets.js";
import { GET } from "./+server";

const originalCaches = (globalThis as { caches?: unknown }).caches;

function createMockEvent(
    urlStr: string,
    mockFetcher: typeof fetch = fetch,
    platform: Record<string, unknown> = {},
) {
    const url = new URL(urlStr);
    return {
        url,
        fetch: mockFetcher,
        params: {},
        request: new Request(urlStr),
        route: { id: "/api/media" },
        cookies: {} as any,
        locals: {} as any,
        platform: platform as any,
        setHeaders: () => {},
        getClientAddress: () => "127.0.0.1",
        isDataRequest: false,
        isSubRequest: false,
    } as any;
}

const MOCK_PNG_BUFFER = new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a, // PNG sig
    0x00,
    0x00,
    0x00,
    0x0d, // IHDR length
    0x49,
    0x48,
    0x44,
    0x52, // "IHDR"
    0x00,
    0x00,
    0x01,
    0x00, // width 256
    0x00,
    0x00,
    0x00,
    0x80, // height 128
]);

describe("GET /api/media proxy endpoint", () => {
    beforeEach(() => {
        clearAssetMemoryCache();
        if (originalCaches === undefined) {
            delete (globalThis as { caches?: unknown }).caches;
        } else {
            (globalThis as { caches?: unknown }).caches = originalCaches;
        }
    });

    afterEach(() => {
        clearAssetMemoryCache();
        if (originalCaches === undefined) {
            delete (globalThis as { caches?: unknown }).caches;
        } else {
            (globalThis as { caches?: unknown }).caches = originalCaches;
        }
    });

    test("rejects missing url parameter with 400", async () => {
        const event = createMockEvent("http://localhost:5173/api/media");
        await expect(GET(event)).rejects.toMatchObject({ status: 400 });
    });

    test("rejects untrusted domains with 403", async () => {
        const event = createMockEvent("http://localhost:5173/api/media?url=https://evil.com/pic.png");
        await expect(GET(event)).rejects.toMatchObject({ status: 403 });
    });

    test("proxies allowlisted media and passes headers", async () => {
        const target = "https://latex.artofproblemsolving.com/test.png";

        const mockFetcher = (async () => {
            return new Response(MOCK_PNG_BUFFER, {
                status: 200,
                headers: {
                    "content-type": "image/png",
                    "content-length": String(MOCK_PNG_BUFFER.length),
                },
            });
        }) as typeof fetch;

        const event = createMockEvent(`http://localhost:5173/api/media?url=${encodeURIComponent(target)}`, mockFetcher);

        const response = await GET(event);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/png");
        expect(response.headers.get("cache-control")).toContain("max-age=86400");
        expect(response.headers.get("cache-control")).toContain("s-maxage=86400");
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        expect(response.headers.get("x-image-width")).toBe("256");
        expect(response.headers.get("x-image-height")).toBe("128");
    });

    test("returns edge-cached response on hit without fetching upstream", async () => {
        const target = "https://latex.artofproblemsolving.com/edge-hit.png";
        const expectedKey = `http://localhost:5173/api/media?url=${encodeURIComponent(target)}`;
        const stored = new Map<string, Response>();
        stored.set(
            expectedKey,
            new Response(MOCK_PNG_BUFFER, {
                status: 200,
                headers: {
                    "content-type": "image/png",
                    "x-from-edge": "1",
                },
            }),
        );

        (globalThis as { caches?: unknown }).caches = {
            default: {
                match: async (req: Request) => stored.get(req.url),
                put: async () => {},
            },
        };

        let fetchCalls = 0;
        const mockFetcher = (async () => {
            fetchCalls += 1;
            return new Response(MOCK_PNG_BUFFER, { headers: { "content-type": "image/png" } });
        }) as typeof fetch;

        // Hash fragment should normalize to the same canonical edge cache key.
        const event = createMockEvent(
            `http://localhost:5173/api/media?url=${encodeURIComponent(`${target}#diagram`)}`,
            mockFetcher,
        );
        const response = await GET(event);
        expect(response.status).toBe(200);
        expect(response.headers.get("x-from-edge")).toBe("1");
        expect(fetchCalls).toBe(0);
    });

    test("populates edge cache via waitUntil on miss", async () => {
        const target = "https://latex.artofproblemsolving.com/edge-miss.png";
        const expectedKey = `http://localhost:5173/api/media?url=${encodeURIComponent(target)}`;
        const stored = new Map<string, Response>();
        const pending: Promise<unknown>[] = [];

        (globalThis as { caches?: unknown }).caches = {
            default: {
                match: async (req: Request) => stored.get(req.url),
                put: async (req: Request, res: Response) => {
                    stored.set(req.url, res);
                },
            },
        };

        let fetchCalls = 0;
        const mockFetcher = (async () => {
            fetchCalls += 1;
            return new Response(MOCK_PNG_BUFFER, {
                status: 200,
                headers: {
                    "content-type": "image/png",
                    "content-length": String(MOCK_PNG_BUFFER.length),
                },
            });
        }) as typeof fetch;

        const platform = {
            context: {
                waitUntil(promise: Promise<unknown>) {
                    pending.push(promise);
                },
            },
        };

        const event = createMockEvent(
            `http://localhost:5173/api/media?url=${encodeURIComponent(target)}`,
            mockFetcher,
            platform,
        );
        const first = await GET(event);
        expect(first.status).toBe(200);
        expect(fetchCalls).toBe(1);
        expect(pending.length).toBe(1);

        await Promise.all(pending);
        expect(stored.has(expectedKey)).toBe(true);
        const cachedBytes = new Uint8Array(await stored.get(expectedKey)!.arrayBuffer());
        expect(cachedBytes).toEqual(MOCK_PNG_BUFFER);
    });
});
