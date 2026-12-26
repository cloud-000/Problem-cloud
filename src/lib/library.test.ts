import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { fetchAllTests, fetchProblems, fetchTests, fetchTestsForSeries } from "#lib/library.js";

type OrderCall = { column: string; options?: { ascending?: boolean; nullsFirst?: boolean } };
type FilterCall = { op: string; args: unknown[] };

function makeSupabaseStub(config?: {
    indexRows?: Array<{ problem_id: number }>;
    indexCount?: number;
    problemRows?: Array<{ id: number }>;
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
            range(from: number, to: number) {
                if (table === "user_problem_index" && config?.indexRows) {
                    return Promise.resolve({ data: config.indexRows.slice(from, to + 1), error: null });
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
        expect(filters).toContainEqual({ op: "eq", args: ["user_problem_index", "answer_status", "known"] });

        expect(page0).toHaveLength(20);
        expect(page1).toHaveLength(20);
        const combined = [...page0.map((p) => p.id), ...page1.map((p) => p.id)];
        expect(new Set(combined).size).toBe(40);
        expect(combined).not.toEqual(indexRows.map((r) => r.problem_id));
    });
});
