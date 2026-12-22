import { afterEach, describe, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { loadWelcomeCatalog } from "./welcome-catalog";

const originalWindow = (globalThis as { window?: unknown }).window;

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

function catalogClient(reply: (request: Request) => Response) {
    return createClient<Database>("https://catalog.test", "test-publishable-key", {
        global: { fetch: async (input, init) => reply(new Request(input, init)) },
        auth: { persistSession: false, autoRefreshToken: false },
    });
}

function json(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" },
    });
}

describe("Welcome catalog", () => {
    test("preserves real count, series, and eligible preview data", async () => {
        const catalog = await loadWelcomeCatalog(
            catalogClient((request) => {
                if (request.method === "HEAD") {
                    return new Response(null, { headers: { "content-range": "*/42" } });
                }
                if (new URL(request.url).pathname.endsWith("/series")) {
                    return json([{ id: 3, name: "AMC 10" }]);
                }
                return json([preview, { ...preview, id: 43, choices: ["2"], answer_index: 0 }]);
            }),
        );

        expect(catalog.problemCount).toBe(42);
        expect(catalog.series).toEqual([{ id: 3, name: "AMC 10" }]);
        expect(catalog.problems.map((problem) => problem.id)).toEqual([42]);
    });

    test("keeps a fallback preview when count and series are unavailable", async () => {
        const catalog = await loadWelcomeCatalog(
            catalogClient((request) => {
                const url = new URL(request.url);
                if (request.method === "HEAD" || url.pathname.endsWith("/series")) {
                    return json({ message: "Unavailable" }, 403);
                }
                return json(url.searchParams.has("tests.series.name") ? [] : [preview]);
            }),
        );

        expect(catalog.problemCount).toBeNull();
        expect(catalog.series).toEqual([]);
        expect(catalog.problems.map((problem) => problem.id)).toEqual([42]);
    });

    afterEach(() => {
        if (originalWindow === undefined) {
            delete (globalThis as { window?: unknown }).window;
        } else {
            (globalThis as { window?: unknown }).window = originalWindow;
        }
    });

    test("prefers /api/catalog/meta?include=welcome in the browser and falls back on error", async () => {
        (globalThis as { window?: unknown }).window = {};
        let directCalls = 0;
        const client = catalogClient((request) => {
            directCalls += 1;
            if (request.method === "HEAD") {
                return new Response(null, { headers: { "content-range": "*/99" } });
            }
            if (new URL(request.url).pathname.endsWith("/series")) {
                return json([{ id: 7, name: "AIME" }]);
            }
            return json([preview]);
        });

        const edgeCatalog = await loadWelcomeCatalog(
            client,
            (async (input: RequestInfo | URL) => {
                expect(String(input)).toBe("/api/catalog/meta?include=welcome");
                return json({
                    problemCount: 555,
                    series: [{ id: 3, name: "AMC 10" }],
                    welcomeProblems: [preview],
                });
            }) as typeof fetch,
        );

        expect(directCalls).toBe(0);
        expect(edgeCatalog).toEqual({
            problemCount: 555,
            series: [{ id: 3, name: "AMC 10" }],
            problems: [preview],
        });

        const fallbackCatalog = await loadWelcomeCatalog(
            client,
            (async () => new Response("unavailable", { status: 503 })) as typeof fetch,
        );
        expect(directCalls).toBeGreaterThan(0);
        expect(fallbackCatalog.problemCount).toBe(99);
        expect(fallbackCatalog.series).toEqual([{ id: 7, name: "AIME" }]);
        expect(fallbackCatalog.problems.map((p) => p.id)).toEqual([42]);
    });
});
