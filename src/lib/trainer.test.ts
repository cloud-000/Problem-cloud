import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { PUBLIC_CANONICAL_STATE_SELECT, type ProblemRow } from "#lib/library.js";
import {
    defaultTimedSetSettings,
    fetchProblemsByIds,
    fetchTestProblems,
    hasProblemNumberScope,
    hasSeriesScope,
    seriesScopeEmbedAlias,
    seriesScopeFilter,
    seriesScopeSelectAliases,
    type PracticeSettings,
} from "#lib/trainer.js";

function testProblem(id: number, responseKind: ProblemRow["response_kind"], statement = `Problem ${id}`): ProblemRow {
    return {
        id,
        n: id - 1,
        statement,
        response_kind: responseKind,
        answer_status: responseKind === "mcq" || responseKind === "short_answer" ? "known" : "not_applicable",
        choices: responseKind === "mcq" ? ["A", "B"] : responseKind === "short_answer" ? ["42"] : [],
        answer_index: responseKind === "mcq" ? 1 : responseKind === "short_answer" ? 0 : -1,
    } as ProblemRow;
}

function supabaseReturning(rows: ProblemRow[]): SupabaseClient<Database> {
    const query = {
        select() {
            return query;
        },
        eq() {
            return query;
        },
        order() {
            return query;
        },
        then(resolve: (value: { data: ProblemRow[]; error: null }) => void) {
            resolve({ data: rows, error: null });
        },
    };
    return {
        from() {
            return query;
        },
    } as unknown as SupabaseClient<Database>;
}

describe("fixed test loading", () => {
    test("retains a mixed response test and drops only blank statements", async () => {
        const rows = [
            testProblem(1, "mcq"),
            testProblem(2, "short_answer"),
            testProblem(3, "proof"),
            testProblem(4, "construction"),
            testProblem(5, "interactive"),
            testProblem(6, "proof", "   "),
        ];

        const loaded = await fetchTestProblems(supabaseReturning(rows), 10);

        expect(loaded.map((problem) => problem.id)).toEqual([1, 2, 3, 4, 5]);
    });

    test("retains non-standalone coupled problems in order for whole-test runs", async () => {
        const rows = [
            { ...testProblem(1, "short_answer"), standalone: true, coupling_kind: null, bundle_key: null },
            { ...testProblem(2, "short_answer"), standalone: false, coupling_kind: "relay", bundle_key: "R1" },
            { ...testProblem(3, "short_answer"), standalone: false, coupling_kind: "cycle", bundle_key: "C1" },
            {
                ...testProblem(4, "short_answer"),
                standalone: false,
                coupling_kind: "shared_context",
                bundle_key: "S1",
            },
            {
                ...testProblem(5, "short_answer"),
                standalone: false,
                coupling_kind: "whole_test_only",
                bundle_key: null,
            },
        ] as ProblemRow[];

        const loaded = await fetchTestProblems(supabaseReturning(rows), 10);

        expect(loaded.map((problem) => problem.id)).toEqual([1, 2, 3, 4, 5]);
        expect(loaded.map((problem) => problem.standalone)).toEqual([true, false, false, false, false]);
    });

    test("fetchProblemsByIds preserves requested order and drops blank statements", async () => {
        const rows = [testProblem(20, "short_answer"), testProblem(10, "mcq"), testProblem(30, "short_answer", "   ")];
        const query = {
            select() {
                return query;
            },
            in() {
                return query;
            },
            then(resolve: (value: { data: ProblemRow[]; error: null }) => void) {
                resolve({ data: rows, error: null });
            },
        };
        const client = {
            from() {
                return query;
            },
        } as unknown as SupabaseClient<Database>;

        const loaded = await fetchProblemsByIds(client, [10, 30, 20]);
        expect(loaded.map((p) => p.id)).toEqual([10, 20]);
    });

    test("defaultTimedSetSettings configures a pooled test-format set with problemIds", () => {
        const settings = defaultTimedSetSettings([101, 202, 303], 2700, {
            allowPause: true,
            targetPaceMode: "custom",
            targetPaceSeconds: 540,
        });
        expect(settings.format).toBe("test");
        expect(settings.testId).toBeNull();
        expect(settings.problemIds).toEqual([101, 202, 303]);
        expect(settings.timeLimitSeconds).toBe(2700);
        expect(settings.pacing).toEqual({ kind: "pooled", totalSeconds: 2700 });
        expect(settings.allowPause).toBe(true);
        expect(settings.targetPaceMode).toBe("custom");
        expect(settings.targetPaceSeconds).toBe(540);
    });
});

function settings(
    overrides: Partial<PracticeSettings> & {
        seriesIds: string[];
        seriesScopes: NonNullable<PracticeSettings["seriesScopes"]>;
    },
): PracticeSettings {
    return overrides as PracticeSettings;
}

describe("seriesScopeFilter problem numbers", () => {
    test("division-only filters stay unprefixed for the tests embed", () => {
        expect(
            seriesScopeFilter(
                settings({
                    seriesIds: ["10"],
                    seriesScopes: {
                        "10": { divisions: ["State"], formats: [] },
                    },
                }),
            ),
        ).toBe('and(series_id.eq.10,division.in.("State"))');
        expect(
            hasProblemNumberScope(
                settings({
                    seriesIds: ["10"],
                    seriesScopes: {
                        "10": { divisions: ["State"], formats: [] },
                    },
                }),
            ),
        ).toBe(false);
    });

    test("a shared range uses empty-embed aliases plus parent n", () => {
        const scoped = settings({
            seriesIds: ["10", "12"],
            seriesScopes: {
                "10": {
                    divisions: [],
                    formats: [],
                    problemNumbers: [21, 25],
                },
                "12": {
                    divisions: [],
                    formats: [],
                    problemNumbers: [21, 25],
                },
            },
        });
        expect(hasProblemNumberScope(scoped)).toBe(true);
        expect(seriesScopeEmbedAlias("10")).toBe("s10");
        expect(seriesScopeEmbedAlias("-940001")).toBe("sn940001");
        expect(seriesScopeSelectAliases(scoped)).toBe(", s10:tests(), s12:tests()");
        expect(seriesScopeFilter(scoped, { qualifyForProblemNumbers: true })).toBe(
            "and(n.gte.20,n.lte.24,s10.not.is.null),and(n.gte.20,n.lte.24,s12.not.is.null)",
        );
    });

    test("split ranges keep each series' own n", () => {
        expect(
            seriesScopeFilter(
                settings({
                    seriesIds: ["10", "15"],
                    seriesScopes: {
                        "10": {
                            divisions: [],
                            formats: [],
                            problemNumbers: [21, 25],
                        },
                        "15": {
                            divisions: [],
                            formats: [],
                            problemNumbers: [11, 15],
                        },
                    },
                }),
                { qualifyForProblemNumbers: true },
            ),
        ).toBe("and(n.gte.20,n.lte.24,s10.not.is.null),and(n.gte.10,n.lte.14,s15.not.is.null)");
    });

    test("review draws use the same problems-resource OR body", () => {
        const scoped = settings({
            seriesIds: ["10"],
            seriesScopes: {
                "10": {
                    divisions: ["A"],
                    formats: [],
                    problemNumbers: [1, 10],
                },
            },
        });
        expect(seriesScopeFilter(scoped, { qualifyForProblemNumbers: true })).toBe(
            "and(n.gte.0,n.lte.9,s10.not.is.null)",
        );
        expect(seriesScopeSelectAliases(scoped)).toBe(", s10:tests()");
    });
});

describe("seriesScopeFilter year range", () => {
    test("a year-only narrowing uses the tests-embed OR body", () => {
        const scoped = settings({
            seriesIds: ["10"],
            seriesScopes: {
                "10": {
                    divisions: [],
                    formats: [],
                    yearRange: [2010, 2020],
                },
            },
        });
        expect(hasSeriesScope(scoped)).toBe(true);
        expect(hasProblemNumberScope(scoped)).toBe(false);
        expect(seriesScopeFilter(scoped)).toBe("and(series_id.eq.10,year.gte.2010,year.lte.2020)");
    });

    test("split years stay on their own series", () => {
        expect(
            seriesScopeFilter(
                settings({
                    seriesIds: ["10", "12"],
                    seriesScopes: {
                        "10": {
                            divisions: [],
                            formats: [],
                            yearRange: [2010, 2015],
                        },
                        "12": {
                            divisions: [],
                            formats: [],
                            yearRange: [2020, 2024],
                        },
                    },
                }),
            ),
        ).toBe("and(series_id.eq.10,year.gte.2010,year.lte.2015),and(series_id.eq.12,year.gte.2020,year.lte.2024)");
    });

    test("year plus problem numbers keeps year on the embed alias", () => {
        const scoped = settings({
            seriesIds: ["10"],
            seriesScopes: {
                "10": {
                    divisions: [],
                    formats: [],
                    problemNumbers: [21, 25],
                    yearRange: [2010, 2020],
                },
            },
        });
        expect(hasProblemNumberScope(scoped)).toBe(true);
        expect(seriesScopeFilter(scoped, { qualifyForProblemNumbers: true })).toBe(
            "and(n.gte.20,n.lte.24,s10.not.is.null)",
        );
    });

    test("fetchTestProblems and fetchProblemsByIds never embed problem_progress (anon-safe)", async () => {
        expect(PUBLIC_CANONICAL_STATE_SELECT).not.toContain("problem_progress");

        const selects: string[] = [];
        const query = {
            select(columns: string) {
                selects.push(columns);
                return query;
            },
            eq: () => query,
            in: () => Promise.resolve({ data: [testProblem(1, "short_answer")], error: null }),
            order: () => query,
            then: (resolve: (value: { data: ProblemRow[]; error: null }) => void) =>
                resolve({ data: [testProblem(1, "short_answer")], error: null }),
        };
        const supabase = { from: () => query } as unknown as SupabaseClient<Database>;

        await fetchTestProblems(supabase, 42);
        await fetchProblemsByIds(supabase, [1]);

        expect(selects).toHaveLength(2);
        for (const selectStr of selects) {
            expect(selectStr).toContain("problem_ratings");
            expect(selectStr).not.toContain("problem_progress");
        }
    });
});
