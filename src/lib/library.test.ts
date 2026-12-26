import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { fetchAllTests, fetchTests, fetchTestsForSeries } from "#lib/library.js";

type OrderCall = { column: string; options?: { ascending?: boolean; nullsFirst?: boolean } };

function makeSupabaseStub() {
    const orders: OrderCall[] = [];
    const builder = {
        select() {
            return builder;
        },
        in() {
            return builder;
        },
        ilike() {
            return builder;
        },
        eq() {
            return builder;
        },
        gte() {
            return builder;
        },
        lte() {
            return builder;
        },
        order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }) {
            orders.push({ column, options });
            return builder;
        },
        range() {
            return Promise.resolve({ data: [], error: null });
        },
        then<TResult1 = { data: never[]; error: null }>(
            onfulfilled?: ((value: { data: never[]; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
        ) {
            return Promise.resolve({ data: [], error: null }).then(onfulfilled);
        },
    };
    const supabase = {
        from() {
            return builder;
        },
    } as unknown as SupabaseClient<Database>;
    return { supabase, orders };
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
