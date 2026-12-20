import { describe, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { loadWelcomeCatalog } from "./welcome-catalog";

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
});
