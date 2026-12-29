import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import {
    aopsCommunityUrl,
    aopsProblemUrl,
    fetchAllTests,
    fetchProblems,
    fetchPublicProblems,
    fetchTests,
    fetchTestsForSeries,
} from "#lib/library.js";

type OrderCall = { column: string; options?: { ascending?: boolean; nullsFirst?: boolean } };
type FilterCall = { op: string; args: unknown[] };

function makeSupabaseStub(config?: {
    indexRows?: Array<{ problem_id: number }>;
    indexCount?: number;
    problemRows?: Array<{ id: number }>;
    testRows?: Array<{ id: number }>;
    seriesRows?: Array<{ id: number; name: string }>;
}) {
    const orders: OrderCall[] = [];
    const filters: FilterCall[] = [];
    let currentTable = "";

    const makeBuilder = (table: string) => {
        let isHeadCount = false;
        let inIds: number[] | null = null;
        const builder: any = {
            select(_cols?: string, opts?: { count?: string; head?: boolean }) {
                if (opts?.head) isHeadCount = true;
                return builder;
            },
            in(col: string, vals: unknown[]) {
                filters.push({ op: "in", args: [table, col, vals] });
                if (table === "problems" && col === "id") inIds = vals as number[];
                return builder;
            },
            ilike(col: string, val: string) {
                filters.push({ op: "ilike", args: [table, col, val] });
                return builder;
            },
            eq(col: string, val: unknown) {
                filters.push({ op: "eq", args: [table, col, val] });
                return builder;
            },
            is(col: string, val: unknown) {
                filters.push({ op: "is", args: [table, col, val] });
                return builder;
            },
            not(col: string, op: string, val: unknown) {
                filters.push({ op: "not", args: [table, col, op, val] });
                return builder;
            },
            or(expr: string) {
                filters.push({ op: "or", args: [table, expr] });
                return builder;
            },
            contains(col: string, val: unknown) {
                filters.push({ op: "contains", args: [table, col, val] });
                return builder;
            },
            gte(col: string, val: unknown) {
                filters.push({ op: "gte", args: [table, col, val] });
                return builder;
            },
            lte(col: string, val: unknown) {
                filters.push({ op: "lte", args: [table, col, val] });
                return builder;
            },
            order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }) {
                orders.push({ column, options });
                return builder;
            },
            limit(n: number) {
                if (table === "problem_ratings" && config?.problemRows) {
                    return Promise.resolve({
                        data: config.problemRows.slice(0, n).map((row) => ({ problem_id: row.id })),
                        error: null,
                    });
                }
                if (table === "problems" && config?.problemRows) {
                    return Promise.resolve({ data: config.problemRows.slice(0, n), error: null });
                }
                return Promise.resolve({ data: [], error: null });
            },
            range(from: number, to: number) {
                if (table === "user_problem_index" && config?.indexRows) {
                    return Promise.resolve({ data: config.indexRows.slice(from, to + 1), error: null });
                }
                if (table === "tests" && config?.testRows) {
                    return Promise.resolve({ data: config.testRows.slice(from, to + 1), error: null });
                }
                if (table === "series" && config?.seriesRows) {
                    return Promise.resolve({ data: config.seriesRows.slice(from, to + 1), error: null });
                }
                if (table === "problems" && config?.problemRows) {
                    return Promise.resolve({ data: config.problemRows.slice(from, to + 1), error: null });
                }
                return Promise.resolve({ data: [], error: null });
            },
            then<TResult1 = unknown>(onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null) {
                if (table === "user_problem_index" && isHeadCount) {
                    return Promise.resolve({
                        data: null,
                        count: config?.indexCount ?? config?.indexRows?.length ?? 0,
                        error: null,
                    }).then(onfulfilled);
                }
                if (table === "problems" && inIds) {
                    const rows = (config?.problemRows ?? inIds.map((id) => ({ id }))).filter((r) =>
                        inIds!.includes(r.id),
                    );
                    return Promise.resolve({ data: rows, error: null }).then(onfulfilled);
                }
                return Promise.resolve({ data: [], error: null }).then(onfulfilled);
            },
        };
        return builder;
    };

    const supabase = {
        from(table: string) {
            currentTable = table;
            return makeBuilder(currentTable);
        },
    } as unknown as SupabaseClient<Database>;
    return { supabase, orders, filters };
}

describe("Library test ordering", () => {
    test("unscoped fetchTests prioritizes complete tests and puts undated tests last", async () => {
        const { supabase, orders } = makeSupabaseStub();
        await fetchTests(supabase, {});
        expect(orders).toEqual([
            { column: "has_all_answers", options: { ascending: false } },
            { column: "year", options: { ascending: false, nullsFirst: false } },
            { column: "name", options: undefined },
            { column: "id", options: undefined },
        ]);
    });

    test("fetchTests scoped to a series keeps chronological order with undated tests last", async () => {
        const { supabase, orders } = makeSupabaseStub();
        await fetchTests(supabase, { seriesId: 12 });
        expect(orders).toEqual([
            { column: "year", options: { ascending: false, nullsFirst: false } },
            { column: "name", options: undefined },
            { column: "id", options: undefined },
        ]);
    });

    test("fetchTests with a search or name filter keeps chronological order with undated tests last", async () => {
        const bySearch = makeSupabaseStub();
        await fetchTests(bySearch.supabase, { search: "BMT" });
        expect(bySearch.orders).toEqual([
            { column: "year", options: { ascending: false, nullsFirst: false } },
            { column: "name", options: undefined },
            { column: "id", options: undefined },
        ]);

        const byName = makeSupabaseStub();
        await fetchTests(byName.supabase, { name: "AMC" });
        expect(byName.orders).toEqual([
            { column: "year", options: { ascending: false, nullsFirst: false } },
            { column: "name", options: undefined },
            { column: "id", options: undefined },
        ]);
    });

    test("fetchAllTests and fetchTestsForSeries put undated tests last", async () => {
        const allStub = makeSupabaseStub();
        await fetchAllTests(allStub.supabase);
        expect(allStub.orders).toEqual([
            { column: "year", options: { ascending: false, nullsFirst: false } },
            { column: "name", options: undefined },
        ]);

        const seriesStub = makeSupabaseStub();
        await fetchTestsForSeries(seriesStub.supabase, 7);
        expect(seriesStub.orders).toEqual([
            { column: "year", options: { ascending: false, nullsFirst: false } },
            { column: "name", options: undefined },
        ]);
    });
});

describe("Library problem ordering", () => {
    test("test-scoped fetchProblems defaults to problem number order", async () => {
        const { supabase, orders } = makeSupabaseStub();
        await fetchProblems(supabase, { testId: 42 });
        expect(orders).toEqual([
            { column: "n", options: undefined },
            { column: "problem_id", options: undefined },
        ]);
    });

    test("series-scoped fetchProblems defaults to newest-first order with undated last", async () => {
        const { supabase, orders } = makeSupabaseStub();
        await fetchProblems(supabase, { seriesId: 7 });
        expect(orders).toEqual([
            { column: "year", options: { ascending: false, nullsFirst: false } },
            { column: "n", options: undefined },
            { column: "problem_id", options: undefined },
        ]);
    });

    test("explicit rating sorts order by rating with nulls last", async () => {
        const ascStub = makeSupabaseStub();
        await fetchProblems(ascStub.supabase, { sort: "rating-asc" });
        expect(ascStub.orders).toEqual([
            { column: "rating", options: { ascending: true, nullsFirst: false } },
            { column: "problem_id", options: undefined },
        ]);

        const descStub = makeSupabaseStub();
        await fetchProblems(descStub.supabase, { sort: "rating-desc" });
        expect(descStub.orders).toEqual([
            { column: "rating", options: { ascending: false, nullsFirst: false } },
            { column: "problem_id", options: undefined },
        ]);
    });

    test("unscoped discover personalizes around player rating, prefers unseen, and paginates deterministically", async () => {
        const indexRows = Array.from({ length: 40 }, (_, i) => ({ problem_id: i + 1 }));
        const { supabase, filters } = makeSupabaseStub({ indexRows });

        const page0 = await fetchProblems(supabase, {}, 0, { seed: 777, playerRating: 1400 });
        const page1 = await fetchProblems(supabase, {}, 1, { seed: 777, playerRating: 1400 });

        expect(filters).toContainEqual({ op: "gte", args: ["user_problem_index", "rating", 1200] });
        expect(filters).toContainEqual({ op: "lte", args: ["user_problem_index", "rating", 1600] });
        expect(filters).toContainEqual({ op: "eq", args: ["user_problem_index", "times_seen", 0] });
        expect(filters).toContainEqual({ op: "is", args: ["user_problem_index", "canonical_id", null] });
        expect(filters).toContainEqual({ op: "eq", args: ["user_problem_index", "standalone", true] });
        expect(filters).toContainEqual({ op: "eq", args: ["user_problem_index", "answer_status", "known"] });

        expect(page0).toHaveLength(20);
        expect(page1).toHaveLength(20);
        const combined = [...page0.map((p) => p.id), ...page1.map((p) => p.id)];
        expect(new Set(combined).size).toBe(40);
        expect(combined).not.toEqual(indexRows.map((r) => r.problem_id));
    });

    test("public unscoped discover also filters standalone=true via rating pivot slices", async () => {
        const problemRows = Array.from({ length: 25 }, (_, i) => ({ id: i + 1 }));
        const { supabase, filters } = makeSupabaseStub({ problemRows });
        const rows = await fetchPublicProblems(supabase, {}, 0, { seed: 42 });
        expect(rows).toHaveLength(20);
        expect(filters).toContainEqual({ op: "eq", args: ["problem_ratings", "problems.standalone", true] });
    });
});

describe("AoPS link hygiene", () => {
    test("filters out non-positive category and problem ids", () => {
        expect(aopsCommunityUrl(-1)).toBeNull();
        expect(aopsCommunityUrl("-1")).toBeNull();
        expect(aopsCommunityUrl(0)).toBeNull();
        expect(aopsCommunityUrl("0")).toBeNull();
        expect(aopsCommunityUrl("")).toBeNull();
        expect(aopsCommunityUrl(null)).toBeNull();
        expect(aopsCommunityUrl(3415)).toBe("https://artofproblemsolving.com/community/c3415");
        expect(aopsCommunityUrl("3415")).toBe("https://artofproblemsolving.com/community/c3415");

        expect(aopsProblemUrl(-1)).toBeNull();
        expect(aopsProblemUrl(0)).toBeNull();
        expect(aopsProblemUrl(null)).toBeNull();
        expect(aopsProblemUrl(98765)).toBe("https://artofproblemsolving.com/community/h98765");
    });
});

describe("Library real problem search", () => {
    test("resolves contest/year/number queries against tests and filters by 0-based n", async () => {
        const { supabase, filters } = makeSupabaseStub({
            testRows: [{ id: 501 }],
            indexRows: [{ problem_id: 9015 }],
            problemRows: [{ id: 9015 }],
        });

        const rows = await fetchProblems(supabase, { search: "2023 AMC 10A #15" });
        expect(rows.map((r) => r.id)).toEqual([9015]);
        expect(filters).toContainEqual({ op: "eq", args: ["tests", "year", 2023] });
        expect(filters).toContainEqual({ op: "ilike", args: ["tests", "name", "%AMC%"] });
        expect(filters).toContainEqual({ op: "ilike", args: ["tests", "name", "%10A%"] });
        expect(filters).toContainEqual({ op: "in", args: ["user_problem_index", "test_id", [501]] });
        expect(filters).toContainEqual({ op: "eq", args: ["user_problem_index", "n", 14] });
    });

    test("searches problem statements with case-insensitive ilike for keyword queries", async () => {
        const signedIn = makeSupabaseStub({
            testRows: [],
            problemRows: [{ id: 77 }, { id: 88 }],
        });
        const signedInRows = await fetchProblems(signedIn.supabase, { search: "triangle" });
        expect(signedInRows.map((r) => r.id)).toEqual([77, 88]);
        expect(signedIn.filters).toContainEqual({ op: "ilike", args: ["problems", "statement", "%triangle%"] });

        const anonymous = makeSupabaseStub({
            testRows: [],
            problemRows: [{ id: 77 }],
        });
        const publicRows = await fetchPublicProblems(anonymous.supabase, { search: "prime" });
        expect(publicRows.map((r) => r.id)).toEqual([77]);
        expect(anonymous.filters).toContainEqual({ op: "ilike", args: ["problems", "statement", "%prime%"] });
    });

    test("does not apply tests.year predicate when testId is set without a tests join", async () => {
        const signedIn = makeSupabaseStub({
            testRows: [],
            indexRows: [{ problem_id: 77 }],
            problemRows: [{ id: 77 }],
        });
        await fetchProblems(signedIn.supabase, {
            seriesId: 7,
            testId: 42,
            year: [2020, 2024],
            search: "triangle",
            sort: "newest",
        });
        expect(signedIn.filters).not.toContainEqual({ op: "gte", args: ["problems", "tests.year", 2020] });
        expect(signedIn.filters).not.toContainEqual({ op: "lte", args: ["problems", "tests.year", 2024] });

        const anonymous = makeSupabaseStub({
            testRows: [],
            problemRows: [{ id: 77 }],
        });
        await fetchPublicProblems(anonymous.supabase, {
            seriesId: 7,
            testId: 42,
            year: [2020, 2024],
            search: "triangle",
            sort: "rating-asc",
        });
        expect(anonymous.filters).not.toContainEqual({
            op: "gte",
            args: ["problem_ratings", "problems.tests.year", 2020],
        });
        expect(anonymous.filters).not.toContainEqual({
            op: "lte",
            args: ["problem_ratings", "problems.tests.year", 2024],
        });
    });

    test("supports exact numeric IDs for both signed-in and public search", async () => {
        const stub = makeSupabaseStub({
            indexRows: [{ problem_id: 42 }, { problem_id: 108 }],
            problemRows: [{ id: 42 }, { id: 108 }],
        });
        const rows = await fetchProblems(stub.supabase, { search: "42, 108" });
        expect(rows.map((r) => r.id)).toEqual([42, 108]);
        expect(stub.filters).toContainEqual({
            op: "or",
            args: ["user_problem_index", "problem_id.in.(42,108),canonical_id.in.(42,108)"],
        });
    });
});
