import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import {
    clearCatalogCache,
    loadCatalogSeries,
    loadCatalogTags,
    peekCatalogTags,
    type CatalogSeries,
} from "./catalog-cache";

const originalWindow = (globalThis as { window?: unknown }).window;

function mockSupabase(rows: CatalogSeries[], onQuery?: () => void, error: unknown = null): SupabaseClient<Database> {
    return {
        from(table: string) {
            expect(table).toBe("series");
            return {
                select() {
                    return {
                        async order() {
                            onQuery?.();
                            return { data: error ? null : rows, error };
                        },
                    };
                },
            };
        },
    } as unknown as SupabaseClient<Database>;
}

describe("catalog-cache", () => {
    beforeEach(() => {
        clearCatalogCache();
        if (originalWindow === undefined) {
            delete (globalThis as { window?: unknown }).window;
        } else {
            (globalThis as { window?: unknown }).window = originalWindow;
        }
    });

    afterEach(() => {
        clearCatalogCache();
        if (originalWindow === undefined) {
            delete (globalThis as { window?: unknown }).window;
        } else {
            (globalThis as { window?: unknown }).window = originalWindow;
        }
    });

    test("queries Supabase directly outside the browser and caches within TTL", async () => {
        let now = 1_000;
        let dbCalls = 0;
        const supabase = mockSupabase(
            [
                { id: 1, name: "AIME" },
                { id: 2, name: "AMC 10" },
            ],
            () => {
                dbCalls += 1;
            },
        );

        const first = await loadCatalogSeries(supabase, { now: () => now, ttlMs: 10_000 });
        expect(first).toEqual([
            { id: 1, name: "AIME" },
            { id: 2, name: "AMC 10" },
        ]);
        expect(dbCalls).toBe(1);

        // Mutating caller's returned array must not corrupt the cached copy.
        first.push({ id: 99, name: "Mutated" });

        now += 5_000;
        const second = await loadCatalogSeries(supabase, { now: () => now, ttlMs: 10_000 });
        expect(second).toEqual([
            { id: 1, name: "AIME" },
            { id: 2, name: "AMC 10" },
        ]);
        expect(dbCalls).toBe(1);

        // After TTL expires, refetches.
        now += 6_000;
        await loadCatalogSeries(supabase, { now: () => now, ttlMs: 10_000 });
        expect(dbCalls).toBe(2);
    });

    test("deduplicates concurrent in-flight requests", async () => {
        let fetchCalls = 0;
        let resolveFetch!: (value: Response) => void;
        (globalThis as { window?: unknown }).window = {};

        const fetcher = (() => {
            fetchCalls += 1;
            return new Promise<Response>((resolve) => {
                resolveFetch = resolve;
            });
        }) as typeof fetch;

        let dbCalls = 0;
        const supabase = mockSupabase([], () => {
            dbCalls += 1;
        });

        const p1 = loadCatalogSeries(supabase, { fetcher });
        const p2 = loadCatalogSeries(supabase, { fetcher });
        expect(fetchCalls).toBe(1);

        resolveFetch(
            new Response(JSON.stringify({ series: [{ id: 3, name: "AMC 12" }] }), {
                status: 200,
                headers: { "content-type": "application/json" },
            }),
        );

        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1).toEqual([{ id: 3, name: "AMC 12" }]);
        expect(r2).toEqual([{ id: 3, name: "AMC 12" }]);
        expect(dbCalls).toBe(0);
    });

    test("falls back to Supabase in the browser when /api/catalog/meta fails", async () => {
        (globalThis as { window?: unknown }).window = {};
        let fetchCalls = 0;
        let dbCalls = 0;

        const failingFetcher = (async () => {
            fetchCalls += 1;
            return new Response("upstream error", { status: 503 });
        }) as typeof fetch;

        const supabase = mockSupabase([{ id: 5, name: "USAMO" }], () => {
            dbCalls += 1;
        });

        const result = await loadCatalogSeries(supabase, { fetcher: failingFetcher });
        expect(fetchCalls).toBe(1);
        expect(dbCalls).toBe(1);
        expect(result).toEqual([{ id: 5, name: "USAMO" }]);
    });

    test("clearCatalogCache forces a fresh fetch", async () => {
        let dbCalls = 0;
        const supabase = mockSupabase([{ id: 1, name: "AMC 8" }], () => {
            dbCalls += 1;
        });

        await loadCatalogSeries(supabase);
        expect(dbCalls).toBe(1);

        clearCatalogCache();
        await loadCatalogSeries(supabase);
        expect(dbCalls).toBe(2);
    });

    test("loadCatalogTags prefers edge cache in browser and falls back to catalog_tags RPC", async () => {
        (globalThis as { window?: unknown }).window = {};
        let rpcCalls = 0;
        const supabase = {
            rpc: async (fn: string) => {
                expect(fn).toBe("catalog_tags");
                rpcCalls += 1;
                return {
                    data: [{ tag: "counting", problem_count: 500, primary_topic: "C" }],
                    error: null,
                };
            },
        } as unknown as SupabaseClient<Database>;

        const okFetch = (async (input: RequestInfo | URL) => {
            expect(String(input)).toBe("/api/catalog/meta?include=tags");
            return new Response(
                JSON.stringify({
                    tags: [{ slug: "counting", label: "Counting", topic: "C", count: 500 }],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            );
        }) as typeof fetch;

        const edgeTags = await loadCatalogTags(supabase, { fetcher: okFetch });
        expect(edgeTags).toEqual([{ slug: "counting", label: "Counting", topic: "C", count: 500 }]);
        expect(rpcCalls).toBe(0);

        clearCatalogCache();
        const failFetch = (async () => new Response("err", { status: 503 })) as typeof fetch;
        const fallbackTags = await loadCatalogTags(supabase, { fetcher: failFetch });
        expect(fallbackTags).toEqual([{ slug: "counting", label: "Counting", topic: "C", count: 500 }]);
        expect(rpcCalls).toBe(1);
    });

    test("persists tags in localStorage for instant peek and avoids refetch while fresh", async () => {
        const store = new Map<string, string>();
        const mockStorage = {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => {
                store.set(key, value);
            },
            removeItem: (key: string) => {
                store.delete(key);
            },
        };
        (globalThis as { window?: unknown }).window = { localStorage: mockStorage };

        let now = 10_000;
        let fetchCalls = 0;
        const supabase = {
            rpc: async () => ({ data: [], error: null }),
        } as unknown as SupabaseClient<Database>;

        const fetcher = (async () => {
            fetchCalls += 1;
            return new Response(
                JSON.stringify({
                    tags: [{ slug: "counting", label: "Counting", topic: "C", count: 500 + fetchCalls }],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            );
        }) as typeof fetch;

        // First fetch populates memory + localStorage.
        const initial = await loadCatalogTags(supabase, { fetcher, now: () => now, ttlMs: 1_000 });
        expect(initial).toEqual([{ slug: "counting", label: "Counting", topic: "C", count: 501 }]);
        expect(fetchCalls).toBe(1);
        expect(store.size).toBe(1);

        // Simulate a fresh page reload (clear in-memory cache while preserving localStorage).
        const snapshot = new Map(store);
        clearCatalogCache();
        for (const [k, v] of snapshot.entries()) store.set(k, v);

        // Synchronous peek hydrates immediately from localStorage.
        expect(peekCatalogTags({ now: () => now + 500 })).toEqual([
            { slug: "counting", label: "Counting", topic: "C", count: 501 },
        ]);

        // Fresh persisted cache satisfies loadCatalogTags without a network call.
        const fromPersisted = await loadCatalogTags(supabase, { fetcher, now: () => now + 500, ttlMs: 1_000 });
        expect(fromPersisted).toEqual([{ slug: "counting", label: "Counting", topic: "C", count: 501 }]);
        expect(fetchCalls).toBe(1);

        // Once TTL expires (still within 24h SWR window), peek still returns stale data while load refetches.
        now += 2_000;
        expect(peekCatalogTags({ now: () => now })).toEqual([
            { slug: "counting", label: "Counting", topic: "C", count: 501 },
        ]);
        const refreshed = await loadCatalogTags(supabase, { fetcher, now: () => now, ttlMs: 1_000 });
        expect(refreshed).toEqual([{ slug: "counting", label: "Counting", topic: "C", count: 502 }]);
        expect(fetchCalls).toBe(2);
    });
});
