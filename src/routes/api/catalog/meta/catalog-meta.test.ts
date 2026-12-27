import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

mock.module("$app/env/public", () => ({
    PUBLIC_SUPABASE_URL: "https://catalog.test",
    PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key",
}));

const { GET } = await import("./+server");

const originalCaches = (globalThis as { caches?: unknown }).caches;

const preview = {
    id: 42,
    n: 0,
    statement: "What is $1+1$?",
    choices: ["1", "2", "3"],
    answer_index: 1,
    answer_status: "known",
    response_kind: "mcq",
    tests: { name: "2024 AMC 10A", year: 2024 },
};

function jsonResponse(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" },
    });
}

function createEvent(urlStr: string, mockFetcher: typeof fetch, platform: Record<string, unknown> = {}) {
    const url = new URL(urlStr);
    return {
        url,
        fetch: mockFetcher,
        params: {},
        request: new Request(urlStr),
        route: { id: "/api/catalog/meta" },
        cookies: {} as any,
        locals: {} as any,
        platform: platform as any,
        setHeaders: () => {},
        getClientAddress: () => "127.0.0.1",
        isDataRequest: false,
        isSubRequest: false,
    } as any;
}

describe("GET /api/catalog/meta", () => {
    beforeEach(() => {
        if (originalCaches === undefined) {
            delete (globalThis as { caches?: unknown }).caches;
        } else {
            (globalThis as { caches?: unknown }).caches = originalCaches;
        }
    });

    afterEach(() => {
        if (originalCaches === undefined) {
            delete (globalThis as { caches?: unknown }).caches;
        } else {
            (globalThis as { caches?: unknown }).caches = originalCaches;
        }
    });

    test("returns series list with edge cache headers and stores in caches.default", async () => {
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

        let upstreamCalls = 0;
        const mockFetcher = (async (input: RequestInfo | URL) => {
            upstreamCalls += 1;
            const reqUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
            expect(reqUrl.pathname.endsWith("/series")).toBe(true);
            return jsonResponse([
                { id: 1, name: "AIME" },
                { id: 2, name: "AMC 10" },
            ]);
        }) as typeof fetch;

        const platform = {
            context: {
                waitUntil(promise: Promise<unknown>) {
                    pending.push(promise);
                },
            },
        };

        const response = await GET(createEvent("https://problemcloud.test/api/catalog/meta", mockFetcher, platform));
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe(
            "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
        );
        expect(await response.json()).toEqual({
            series: [
                { id: 1, name: "AIME" },
                { id: 2, name: "AMC 10" },
            ],
        });
        expect(upstreamCalls).toBe(1);

        await Promise.all(pending);
        expect(stored.has("https://problemcloud.test/api/catalog/meta")).toBe(true);

        // Subsequent request hits edge cache without calling Supabase.
        const second = await GET(createEvent("https://problemcloud.test/api/catalog/meta", mockFetcher, platform));
        expect(second.status).toBe(200);
        expect(upstreamCalls).toBe(1);
    });

    test("returns welcome catalog data when include=welcome is requested", async () => {
        const mockFetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const req = new Request(input, init);
            if (req.method === "HEAD") {
                return new Response(null, { headers: { "content-range": "*/123" } });
            }
            if (new URL(req.url).pathname.endsWith("/series")) {
                return jsonResponse([{ id: 3, name: "AMC 10" }]);
            }
            return jsonResponse([preview]);
        }) as typeof fetch;

        const response = await GET(
            createEvent("https://problemcloud.test/api/catalog/meta?include=welcome", mockFetcher),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe(
            "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
        );

        const body = (await response.json()) as {
            series: { id: number; name: string }[];
            problemCount: number | null;
            welcomeProblems: { id: number }[];
        };
        expect(body.series).toEqual([{ id: 3, name: "AMC 10" }]);
        expect(body.problemCount).toBe(123);
        expect(body.welcomeProblems.map((p) => p.id)).toEqual([42]);
    });

    test("returns merged catalog tags when include=tags is requested", async () => {
        const mockFetcher = (async (input: RequestInfo | URL) => {
            const reqUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
            expect(reqUrl.pathname.endsWith("/rpc/catalog_tags")).toBe(true);
            return jsonResponse([
                { tag: "floor-and-ceiling", problem_count: 500, primary_topic: "N" },
                { tag: "floor/ceiling", problem_count: 100, primary_topic: "N" },
                { tag: "counting", problem_count: 5000, primary_topic: "C" },
            ]);
        }) as typeof fetch;

        const response = await GET(
            createEvent("https://problemcloud.test/api/catalog/meta?include=tags", mockFetcher),
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            tags: [
                { slug: "counting", label: "Counting", topic: "C", count: 5000 },
                { slug: "floor-and-ceiling", label: "Floor & Ceiling", topic: "N", count: 600 },
            ],
        });
    });

    test("returns 503 with no-store and skips edge cache when Supabase fails", async () => {
        const stored = new Map<string, Response>();
        (globalThis as { caches?: unknown }).caches = {
            default: {
                match: async (req: Request) => stored.get(req.url),
                put: async (req: Request, res: Response) => {
                    stored.set(req.url, res);
                },
            },
        };

        const mockFetcher = (async () => jsonResponse({ message: "db error" }, 500)) as typeof fetch;
        const response = await GET(createEvent("https://problemcloud.test/api/catalog/meta", mockFetcher));
        expect(response.status).toBe(503);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(stored.size).toBe(0);
    });
});
