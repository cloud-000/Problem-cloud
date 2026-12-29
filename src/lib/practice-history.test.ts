import { describe, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { ProblemRow } from "#lib/library.js";
import {
    MAX_HISTORY_COUNT,
    applyPracticeHistoryFilters,
    createSession,
    defaultPracticeSettings,
    defaultReviewSettings,
    drawPracticeBatch,
    drawProblemSet,
    nextGuestPracticeProblem,
    nextPracticeProblem,
    normalizePracticeHistory,
    practicePoolSize,
} from "#lib/trainer.js";
import { countDueReviewDebriefs, dueReviewProblemIds } from "#lib/debrief.js";
import { setCurrentProblem } from "#lib/sessions.js";
import { createOnlineTrainerDataSource } from "#lib/trainer-data-source.js";

function recordedFilters() {
    const calls: unknown[][] = [];
    const query: Record<string, (...args: unknown[]) => unknown> = {};
    for (const method of ["gte", "lte", "eq", "is", "in", "or"]) {
        query[method] = (...args) => {
            calls.push([method, ...args]);
            return query;
        };
    }
    return { query, calls };
}

describe("history filter contract", () => {
    test("review excludes recent submissions, includes null dates, and has no due condition", () => {
        const { query, calls } = recordedFilters();
        applyPracticeHistoryFilters(query, defaultReviewSettings(), Date.parse("2026-10-14T12:00:00Z"));
        expect(calls).toContainEqual(["gte", "times_reviewed", 1]);
        expect(calls).toContainEqual(["lte", "times_reviewed", MAX_HISTORY_COUNT]);
        expect(calls).toContainEqual([
            "or",
            "last_submission_at.is.null,last_submission_at.lt.2026-10-07T12:00:00.000Z",
        ]);
        expect(JSON.stringify(calls)).not.toContain("next_review_at");
        expect(JSON.stringify(calls)).not.toContain("last_reviewed_at");
    });

    test("within a period uses the same submission timestamp and supports exact attempt ranges", () => {
        const { query, calls } = recordedFilters();
        applyPracticeHistoryFilters(
            query,
            {
                ...defaultPracticeSettings(),
                timesReviewed: [2, 4],
                lastSubmissionDays: 7,
                lastSubmissionWindow: "within",
                lastOutcome: "incorrect",
            },
            Date.parse("2026-10-14T12:00:00Z"),
        );
        expect(calls).toContainEqual(["gte", "last_submission_at", "2026-10-07T12:00:00.000Z"]);
        expect(calls).toContainEqual(["gte", "times_reviewed", 2]);
        expect(calls).toContainEqual(["lte", "times_reviewed", 4]);
        expect(calls).toContainEqual(["eq", "last_correct", false]);
    });

    test("neutral defaults have no attempt or time restriction", () => {
        const { query, calls } = recordedFilters();
        applyPracticeHistoryFilters(query, defaultPracticeSettings());
        expect(calls).toEqual([]);
    });

    test("saved legacy modes become explicit filters, with old recency kept as within", () => {
        expect(normalizePracticeHistory({ mode: "new" }).timesReviewed).toEqual([0, 0]);
        const review = normalizePracticeHistory({ mode: "review" });
        expect(review.timesReviewed).toEqual([1, MAX_HISTORY_COUNT]);
        expect(review.lastSubmissionWindow).toBe("outside");
        expect(review.lastSubmissionDays).toBe(7);
        expect(normalizePracticeHistory({ mode: "review", lastSubmissionDays: 30 }).lastSubmissionWindow).toBe(
            "within",
        );
        const skipped = normalizePracticeHistory({ mode: "skipped" });
        expect(skipped.timesSkipped).toEqual([1, MAX_HISTORY_COUNT]);
        expect(skipped.timesCorrect).toEqual([0, 0]);
        expect(normalizePracticeHistory({ mode: "mixed" }).timesReviewed).toBeNull();
        expect(normalizePracticeHistory(defaultPracticeSettings()).timesReviewed).toBeNull();
    });
});

/** Exercise real PostgREST serialization, without requiring a running database. */
function catalog(problems: ProblemRow[], respond?: (url: URL, request: Request) => Response | undefined) {
    const requests: URL[] = [];
    const httpRequests: Request[] = [];
    const supabase = createClient<Database>("http://practice.test", "test-key", {
        auth: { persistSession: false },
        global: {
            fetch: async (input, init) => {
                const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
                // Legacy catalog stub simulates an environment without the
                // draw_practice_problems RPC so the fallback index path stays covered.
                if (url.pathname.endsWith("/rpc/draw_practice_problems")) {
                    return new Response(
                        JSON.stringify({ code: "PGRST202", message: "Could not find the function draw_practice_problems" }),
                        { status: 404, headers: { "Content-Type": "application/json" } },
                    );
                }
                requests.push(url);
                const request = new Request(input, init);
                httpRequests.push(request);
                const response = respond?.(url, request);
                if (response) return response;
                if (url.pathname.endsWith("user_problem_index")) {
                    const offset = Number(url.searchParams.get("offset") ?? 0);
                    const limit = Number(url.searchParams.get("limit") ?? problems.length);
                    if (request.method === "HEAD") {
                        return new Response(null, {
                            headers: { "Content-Range": `0-${Math.max(0, problems.length - 1)}/${problems.length}` },
                        });
                    }
                    return Response.json(
                        problems
                            .slice(offset, offset + limit)
                            .map((row) => ({ problem_id: row.id, canonical_id: row.canonical_id ?? null })),
                    );
                }
                const ids = url.searchParams.get("id")?.slice(4, -1).split(",").map(Number) ?? [];
                return Response.json(problems.filter((row) => ids.includes(row.id)));
            },
        },
    });
    return { supabase, requests, httpRequests };
}

function candidate(id: number, attempts: number, answerIndex = 0): ProblemRow {
    return {
        id,
        canonical_id: null,
        statement: `Problem ${id}`,
        answer_status: "known",
        choices: ["42"],
        answer_index: answerIndex,
        tests: null,
        problem_progress: [
            {
                times_seen: attempts,
                times_reviewed: attempts,
                times_correct: 0,
                times_skipped: 0,
                last_correct: attempts ? false : null,
                last_submission_at: "2026-01-01T00:00:00Z",
                last_reviewed_at: null,
                solved: false,
            },
        ],
    } as unknown as ProblemRow;
}

describe("guest practice draw", () => {
    test("applies each series' own scope and problem requirements to the public query without HEAD count or OFFSET", async () => {
        const { supabase, requests, httpRequests } = catalog([], (url) => {
            if (url.searchParams.get("select") === "id") {
                return Response.json([{ id: 100 }]);
            }
            return Response.json([
                {
                    ...candidate(18, 0),
                    canonical_id: 4,
                    n: 20,
                    answer_status: "source_missing",
                    choices: null,
                    answer_index: -1,
                    official_solutions: [],
                },
            ]);
        });
        const session = createSession();
        session.shownIds.add(9);
        const result = await nextGuestPracticeProblem(
            supabase,
            {
                ...defaultPracticeSettings(),
                seriesIds: ["10", "15"],
                seriesScopes: {
                    "10": { divisions: ["State"], formats: [], problemNumbers: [21, 25] },
                    "15": { divisions: [], formats: ["Sprint"], yearRange: [2010, 2020] },
                },
                topic: ["A"],
                verifiedOnly: true,
                computational: false,
                answerAvailability: "without",
                solutionAvailability: "without",
            },
            session,
        );

        expect(result.problem?.canonical_id).toBe(4);
        expect(httpRequests.every((req) => req.method === "GET" && !req.headers.get("Prefer")?.includes("count="))).toBe(
            true,
        );
        const scanRequests = requests.filter((url) => url.searchParams.get("select") !== "id");
        expect(scanRequests).toHaveLength(1);
        const params = scanRequests[0].searchParams;
        expect(scanRequests[0].pathname).toBe("/rest/v1/problems");
        expect(params.get("select")).toContain("s10:tests(),s15:tests()");
        expect(params.get("s10.series_id")).toBe("eq.10");
        expect(params.get("s10.division")).toBe("in.(State)");
        expect(params.get("s15.series_id")).toBe("eq.15");
        expect(params.get("s15.format")).toBe("in.(Sprint)");
        expect(params.getAll("s15.year")).toEqual(["gte.2010", "lte.2020"]);
        expect(params.getAll("id")).toContain("not.in.(9)");
        expect(params.getAll("or")).toEqual([
            "(and(n.gte.20,n.lte.24,s10.not.is.null),s15.not.is.null)",
            "(canonical_id.is.null,canonical_id.not.in.(9))",
            "(official_solutions.is.null,official_solutions.eq.{})",
        ]);
        expect(params.get("topic")).toBe("in.(A)");
        expect(params.get("verified")).toBe("eq.true");
        expect(params.get("is_computational")).toBe("eq.false");
        expect(params.get("answer_status")).toBe("in.(source_missing,needs_review)");
    });

    test("series-only scope filters parent problem rows", async () => {
        const { supabase, requests } = catalog([], (url) => {
            if (url.searchParams.get("select") === "id") return Response.json([{ id: 10 }]);
            return Response.json([]);
        });
        await nextGuestPracticeProblem(
            supabase,
            {
                ...defaultPracticeSettings(),
                seriesIds: ["10"],
            },
            createSession(),
        );

        const scanRequests = requests.filter((url) => url.searchParams.get("select") !== "id");
        expect(scanRequests.length).toBeGreaterThanOrEqual(1);
        expect(scanRequests[0].searchParams.get("select")).toContain("tests!inner(");
        expect(scanRequests[0].searchParams.get("tests.series_id")).toBe("in.(10)");
    });

    test("continues across keyset pages when earlier keys are unusable", async () => {
        const rows = Array.from({ length: 101 }, (_, index) => candidate(index + 1, 0, index === 100 ? 0 : 9));
        const { supabase, requests } = catalog([], (url) => {
            if (url.searchParams.get("select") === "id") {
                return Response.json([{ id: 101 }]);
            }
            const idFilters = url.searchParams.getAll("id");
            let filtered = rows;
            for (const f of idFilters) {
                if (f.startsWith("gt.")) filtered = filtered.filter((r) => r.id > Number(f.slice(3)));
                if (f.startsWith("gte.")) filtered = filtered.filter((r) => r.id >= Number(f.slice(4)));
                if (f.startsWith("lt.")) filtered = filtered.filter((r) => r.id < Number(f.slice(3)));
            }
            const limit = Number(url.searchParams.get("limit") ?? 25);
            return Response.json(filtered.slice(0, limit));
        });
        const random = Math.random;
        Math.random = () => 0;
        try {
            const result = await nextGuestPracticeProblem(
                supabase,
                {
                    ...defaultPracticeSettings(),
                    solutionAvailability: "with",
                },
                createSession(),
            );
            expect(result.problem?.id).toBe(101);
        } finally {
            Math.random = random;
        }

        const scanRequests = requests.filter((url) => url.searchParams.get("select") !== "id");
        expect(scanRequests).toHaveLength(5);
        for (const url of scanRequests) {
            expect(url.searchParams.has("offset")).toBe(false);
            expect(url.searchParams.get("canonical_id")).toBe("is.null");
            expect(url.searchParams.get("standalone")).toBe("eq.true");
            expect(url.searchParams.get("answer_status")).toBe("eq.known");
            expect(url.searchParams.get("official_solutions")).toBe("neq.{}");
        }
    });

    test("rating-banded unscoped draws seek via problem_ratings pivot and hydrate the winning id", async () => {
        const { supabase, requests, httpRequests } = catalog([], (url) => {
            if (url.pathname.endsWith("/problem_ratings")) {
                return Response.json([{ problem_id: 42, rating: 1410 }]);
            }
            return Response.json([candidate(42, 0)]);
        });
        const result = await nextGuestPracticeProblem(
            supabase,
            {
                ...defaultPracticeSettings(),
                adaptive: false,
                difficulty: [1330, 1490],
                solutionAvailability: "with",
            },
            createSession(),
        );
        expect(result.problem?.id).toBe(42);
        expect(httpRequests.every((req) => req.method === "GET" && !req.headers.get("Prefer")?.includes("count="))).toBe(
            true,
        );
        expect(requests[0].pathname).toBe("/rest/v1/problem_ratings");
        expect(requests[0].searchParams.get("scope")).toBe("eq.overall");
        expect(requests[0].searchParams.get("problems.standalone")).toBe("eq.true");
        expect(requests[1].pathname).toBe("/rest/v1/problems");
        expect(requests[1].searchParams.get("id")).toBe("in.(42)");
    });

    test("excludes non-standalone rows and aliases of non-standalone canonicals in guest draws", async () => {
        const relayRow = {
            ...candidate(10, 0),
            standalone: false,
            coupling_kind: "relay",
            bundle_key: "R1",
        } as unknown as ProblemRow;
        const aliasOfRelay = {
            ...candidate(12, 0),
            canonical_id: 10,
            standalone: true,
            canonical: { standalone: false },
        } as unknown as ProblemRow;
        const standaloneRow = {
            ...candidate(11, 0),
            standalone: true,
            canonical: null,
        } as unknown as ProblemRow;
        const { supabase, requests } = catalog([], (url) => {
            if (url.searchParams.get("select") === "id") return Response.json([{ id: 12 }]);
            return Response.json([relayRow, aliasOfRelay, standaloneRow]);
        });
        const random = Math.random;
        Math.random = () => 0;
        try {
            const result = await nextGuestPracticeProblem(
                supabase,
                { ...defaultPracticeSettings(), seriesIds: ["10"] },
                createSession(),
            );
            expect(result.problem?.id).toBe(11);
            expect("canonical" in (result.problem ?? {})).toBe(false);
        } finally {
            Math.random = random;
        }
        const scanRequests = requests.filter((url) => url.searchParams.get("select") !== "id");
        expect(scanRequests.length).toBeGreaterThanOrEqual(1);
        for (const url of scanRequests) {
            expect(url.searchParams.get("standalone")).toBe("eq.true");
            expect(url.searchParams.get("select")).toContain("canonical:canonical_id(standalone)");
        }
    });
});

describe("unified practice draw", () => {
    test("previously attempted problems remain eligible with a future due date", async () => {
        const { supabase, requests, httpRequests } = catalog([candidate(1, 3), candidate(2, 1)]);
        const result = await nextPracticeProblem(
            supabase,
            { ...defaultReviewSettings(), adaptive: false },
            createSession(),
        );
        expect(result.problem?.id).toBe(1);
        expect(result.progress?.times_reviewed).toBe(3);
        expect(result.source).toBe("review");
        const indices = requests.filter((url) => url.pathname.endsWith("user_problem_index"));
        expect(indices).toHaveLength(1);
        for (const url of indices) {
            expect(url.searchParams.getAll("times_reviewed")).toEqual(["gte.1", `lte.${MAX_HISTORY_COUNT}`]);
            expect(url.searchParams.has("next_review_at")).toBe(false);
        }
        expect(indices[0].searchParams.get("order")).toBe("last_submission_at.asc.nullsfirst,problem_id.asc");
        expect(requests).toHaveLength(2);
        expect(requests[1].searchParams.get("id")).toBe("in.(1)");
        expect(
            httpRequests.every(
                (request) => request.method === "GET" && !request.headers.get("Prefer")?.includes("count="),
            ),
        ).toBe(true);
    });

    test("a malformed candidate cannot hide the eligible problem after it", async () => {
        const { supabase } = catalog([candidate(1, 1, 9), candidate(2, 1)]);
        const result = await nextPracticeProblem(
            supabase,
            { ...defaultReviewSettings(), adaptive: false },
            createSession(),
        );
        expect(result.problem?.id).toBe(2);
    });

    test("practiceIndexQuery enforces standalone=true and eligibleIndexRows skips non-standalone and coupled-canonical alias rows", async () => {
        const relay = {
            ...candidate(1, 1),
            standalone: false,
            coupling_kind: "relay",
            bundle_key: "R1",
        } as unknown as ProblemRow;
        const aliasOfRelay = {
            ...candidate(3, 1),
            canonical_id: 1,
            standalone: true,
            canonical: { standalone: false, coupling_kind: "relay" },
        } as unknown as ProblemRow;
        const ok = { ...candidate(2, 1), standalone: true } as unknown as ProblemRow;
        const { supabase, requests } = catalog([relay, aliasOfRelay, ok]);

        const result = await nextPracticeProblem(
            supabase,
            { ...defaultReviewSettings(), adaptive: false },
            createSession(),
        );
        expect(result.problem?.id).toBe(2);
        const indices = requests.filter((url) => url.pathname.endsWith("user_problem_index"));
        expect(indices.length).toBeGreaterThan(0);
        for (const url of indices) {
            expect(url.searchParams.get("standalone")).toBe("eq.true");
        }
    });

    test("oldest scans multiple invalid pages and preserves index order through hydration", async () => {
        const problems = Array.from({ length: 52 }, (_, index): ProblemRow => {
            const row = candidate(index + 1, 2);
            if (index % 3 === 0) return { ...row, statement: " \n\t" };
            if (index % 3 === 1) return { ...row, answer_status: "source_missing" as const };
            return { ...row, answer_index: 9 };
        }).concat(candidate(53, 2), candidate(54, 2));
        const { supabase, requests, httpRequests } = catalog(problems, (url) => {
            if (!url.pathname.endsWith("problems")) return;
            const ids = url.searchParams.get("id")!.slice(4, -1).split(",").map(Number);
            // Simulate a disappeared first row and unordered hydration responses.
            return Response.json(problems.filter((row) => row.id !== 1 && ids.includes(row.id)).reverse());
        });
        const session = createSession();
        session.shownIds.add(99);
        const result = await nextPracticeProblem(
            supabase,
            {
                ...defaultReviewSettings(),
                adaptiveRange: 100,
                topic: ["A"],
                verifiedOnly: true,
                computational: true,
                solutionAvailability: "with",
            },
            session,
            1500,
        );
        expect(result.problem?.id).toBe(53);
        const indices = requests.filter((url) => url.pathname.endsWith("user_problem_index"));
        expect(indices.map((url) => url.searchParams.get("offset"))).toEqual(["0", "25", "50"]);
        for (const url of indices) {
            expect(url.searchParams.get("limit")).toBe("25");
            expect(url.searchParams.get("order")).toBe("last_submission_at.asc.nullsfirst,problem_id.asc");
            expect(url.searchParams.get("canonical_id")).toBe("is.null");
            expect(url.searchParams.get("problem_id")).toBe("not.in.(99)");
            expect(url.searchParams.get("has_statement")).toBe("eq.true");
            expect(url.searchParams.get("has_choices")).toBe("eq.true");
            expect(url.searchParams.get("answer_status")).toBe("eq.known");
            expect(url.searchParams.get("topic")).toBe("in.(A)");
            expect(url.searchParams.get("verified")).toBe("eq.true");
            expect(url.searchParams.get("is_computational")).toBe("eq.true");
            expect(url.searchParams.get("has_solution")).toBe("eq.true");
            expect(url.searchParams.getAll("rating")).toEqual(["gte.1400", "lte.1600"]);
            expect(url.searchParams.getAll("or")).toEqual(indices[0].searchParams.getAll("or"));
            expect(url.searchParams.getAll("times_reviewed")).toEqual(["gte.1", `lte.${MAX_HISTORY_COUNT}`]);
        }
        const hydration = requests.filter((url) => url.pathname.endsWith("problems"));
        expect(hydration).toHaveLength(6);
        expect(hydration.filter((_, index) => index % 2 === 0).map((url) => url.searchParams.get("id"))).toEqual([
            "in.(1)",
            "in.(26)",
            "in.(51)",
        ]);
        expect(
            httpRequests.every(
                (request) => request.method === "GET" && !request.headers.get("Prefer")?.includes("count="),
            ),
        ).toBe(true);
    });

    for (const length of [1, 25, 50, 51]) {
        test(`oldest exhausts ${length} invalid rows without wrapping`, async () => {
            const { supabase, requests } = catalog(Array.from({ length }, (_, index) => candidate(index + 1, 1, 9)));
            const result = await nextPracticeProblem(
                supabase,
                { ...defaultReviewSettings(), adaptive: false },
                createSession(),
            );
            expect(result).toEqual({ problem: null, progress: null, source: "practice" });
            const indices = requests.filter((url) => url.pathname.endsWith("user_problem_index"));
            expect(indices.map((url) => Number(url.searchParams.get("offset")))).toEqual(
                Array.from({ length: Math.floor(length / 25) + 1 }, (_, index) => index * 25),
            );
        });
    }

    for (const kind of ["empty array", "null"]) {
        test(`oldest returns null for an empty index response: ${kind}`, async () => {
            const { supabase, requests, httpRequests } = catalog([], () => Response.json(kind === "null" ? null : []));
            const result = await nextPracticeProblem(
                supabase,
                { ...defaultReviewSettings(), adaptive: false },
                createSession(),
            );
            expect(result).toEqual({ problem: null, progress: null, source: "practice" });
            expect(requests).toHaveLength(1);
            expect(httpRequests[0].method).toBe("GET");
        });
    }

    for (const stage of ["first page", "later page", "first hydration", "rest hydration"]) {
        test(`oldest propagates errors from ${stage} without falling back`, async () => {
            const { supabase, requests } = catalog(
                Array.from({ length: 26 }, (_, index) => candidate(index + 1, 1, 9)),
                (url) => {
                    const isIndex = url.pathname.endsWith("user_problem_index");
                    const fails =
                        stage === "first page"
                            ? isIndex && url.searchParams.get("offset") === "0"
                            : stage === "later page"
                              ? isIndex && url.searchParams.get("offset") === "25"
                              : stage === "first hydration"
                                ? !isIndex && url.searchParams.get("id") === "in.(1)"
                                : !isIndex && url.searchParams.get("id")?.startsWith("in.(2,");
                    if (fails) return Response.json({ message: `${stage} failed`, code: "XX000" }, { status: 400 });
                },
            );
            await expect(
                nextPracticeProblem(supabase, defaultReviewSettings(), createSession(), 1500),
            ).rejects.toMatchObject({ message: `${stage} failed` });
            const indices = requests.filter((url) => url.pathname.endsWith("user_problem_index"));
            expect(indices).toHaveLength(stage === "later page" ? 2 : 1);
            expect(
                indices.every(
                    (url) => url.searchParams.get("order") === "last_submission_at.asc.nullsfirst,problem_id.asc",
                ),
            ).toBe(true);
        });
    }

    for (const randomValue of [0, 0.5, 0.999999]) {
        test(`random keeps exact-count offsets across the full catalog (${randomValue})`, async () => {
            const { supabase, requests, httpRequests } = catalog(
                Array.from({ length: 60 }, (_, index) => candidate(index + 1, 0)),
            );
            const random = Math.random;
            Math.random = () => randomValue;
            try {
                const result = await nextPracticeProblem(
                    supabase,
                    { ...defaultPracticeSettings(), adaptive: false },
                    createSession(),
                );
                const offset = Math.floor(randomValue * 60);
                expect(result.problem?.id).toBe(offset + 1);
                expect(requests).toHaveLength(3);
                expect(httpRequests[0].method).toBe("HEAD");
                expect(httpRequests[0].headers.get("Prefer")).toContain("count=exact");
                expect(requests[1].searchParams.get("offset")).toBe(String(offset));
                expect(requests[1].searchParams.get("order")).toBe("problem_id.asc");
                expect(requests[2].searchParams.get("id")).toBe(`in.(${offset + 1})`);
            } finally {
                Math.random = random;
            }
        });
    }

    for (const eligible of [true, false]) {
        test(`random wraps past an invalid short tail and stops at its starting offset (eligible=${eligible})`, async () => {
            const problems = Array.from({ length: 60 }, (_, index) => candidate(index + 1, 1, 9));
            if (eligible) problems[52] = candidate(53, 1);
            const { supabase, requests, httpRequests } = catalog(problems);
            const random = Math.random;
            Math.random = () => 0.9;
            try {
                const result = await nextPracticeProblem(
                    supabase,
                    { ...defaultPracticeSettings(), adaptive: false },
                    createSession(),
                );
                expect(result.problem?.id ?? null).toBe(eligible ? 53 : null);
                expect(httpRequests[0].method).toBe("HEAD");
                const pages = requests.filter((url) => url.pathname.endsWith("user_problem_index")).slice(1);
                expect(
                    pages.map((url) => [Number(url.searchParams.get("offset")), Number(url.searchParams.get("limit"))]),
                ).toEqual([
                    [54, 6],
                    [0, 25],
                    [25, 25],
                    [50, 4],
                ]);
            } finally {
                Math.random = random;
            }
        });
    }

    test("oldest hydrates an alias with its canonical progress and rating", async () => {
        const alias = Object.assign(candidate(1, 0), {
            canonical_id: 99,
            canonical: {
                problem_progress: [{ times_reviewed: 3 }],
                problem_ratings: [{ scope: "overall", rating: 1450 }],
            },
        });
        const { supabase, requests } = catalog([alias]);
        const result = await nextPracticeProblem(
            supabase,
            {
                ...defaultReviewSettings(),
                adaptive: false,
                seriesIds: ["10"],
            },
            createSession(),
        );
        expect(result.problem?.id).toBe(1);
        expect(result.problem?.canonical_id).toBe(99);
        expect(result.problem?.rating?.rating).toBe(1450);
        expect(result.progress?.times_reviewed).toBe(3);
        expect(result.source).toBe("review");
        expect(requests[0].searchParams.has("canonical_id")).toBe(false);
        expect(requests[1].searchParams.get("select")).toContain("canonical:canonical_id(");
    });

    test("oldest retains the nearest-rated fallback after exhausting its band", async () => {
        const problems = [
            Object.assign(candidate(1, 2), { problem_ratings: [{ scope: "overall", rating: 1900 }] }),
            Object.assign(candidate(2, 2), { problem_ratings: [{ scope: "overall", rating: 1250 }] }),
        ];
        const { supabase, requests, httpRequests } = catalog(problems, (url) => {
            if (!url.pathname.endsWith("user_problem_index")) return;
            const rating = url.searchParams.getAll("rating");
            if (rating.length === 2) return Response.json([]);
            return Response.json([{ problem_id: rating[0] === "gte.1500" ? 1 : 2 }]);
        });
        const session = createSession();
        session.shownIds.add(99);
        const result = await nextPracticeProblem(
            supabase,
            {
                ...defaultReviewSettings(),
                seriesIds: ["10"],
                seriesScopes: { "10": { divisions: ["A"], formats: [], yearRange: [2010, 2020] } },
            },
            session,
            1500,
        );
        expect(result.problem?.id).toBe(2);
        const indices = requests.filter((url) => url.pathname.endsWith("user_problem_index"));
        expect(indices).toHaveLength(3);
        expect(indices.map((url) => url.searchParams.getAll("rating"))).toEqual([
            ["gte.1300", "lte.1700"],
            ["gte.1500"],
            ["lt.1500"],
        ]);
        expect(indices.map((url) => url.searchParams.get("order"))).toEqual([
            "last_submission_at.asc.nullsfirst,problem_id.asc",
            "rating.asc,problem_id.asc",
            "rating.desc,problem_id.asc",
        ]);
        for (const url of indices) {
            expect(url.searchParams.getAll("or")).toEqual(indices[0].searchParams.getAll("or"));
            expect(url.searchParams.getAll("times_reviewed")).toEqual(["gte.1", `lte.${MAX_HISTORY_COUNT}`]);
            expect(url.searchParams.get("problem_id")).toBe("not.in.(99)");
        }
        expect(httpRequests.every((request) => request.method === "GET")).toBe(true);
    });

    test("oldest still draws without a rating band when no rated fallback exists", async () => {
        const { supabase, requests, httpRequests } = catalog([candidate(1, 1)], (url) => {
            if (url.pathname.endsWith("user_problem_index") && url.searchParams.has("rating")) return Response.json([]);
        });
        const result = await nextPracticeProblem(supabase, defaultReviewSettings(), createSession(), 1500);
        expect(result.problem?.id).toBe(1);
        const indices = requests.filter((url) => url.pathname.endsWith("user_problem_index"));
        expect(indices).toHaveLength(4);
        expect(indices[3].searchParams.has("rating")).toBe(false);
        expect(indices[3].searchParams.get("order")).toBe("last_submission_at.asc.nullsfirst,problem_id.asc");
        expect(indices[3].searchParams.getAll("times_reviewed")).toEqual(["gte.1", `lte.${MAX_HISTORY_COUNT}`]);
        expect(
            httpRequests.every(
                (request) => request.method === "GET" && !request.headers.get("Prefer")?.includes("count="),
            ),
        ).toBe(true);
    });

    test("series clauses retain their own years, divisions and problem numbers", async () => {
        const { supabase, requests } = catalog([candidate(1, 0)]);
        const session = createSession();
        session.shownIds.add(10);
        await nextPracticeProblem(
            supabase,
            {
                ...defaultPracticeSettings(),
                adaptive: false,
                historyOrder: "oldest",
                seriesIds: ["10", "12"],
                seriesScopes: {
                    "10": { divisions: ["A"], formats: [], yearRange: [2010, 2015], problemNumbers: [1, 10] },
                    "12": { divisions: ["B"], formats: [], yearRange: [2020, 2024] },
                },
            },
            session,
        );
        const ors = requests[0].searchParams.getAll("or");
        expect(ors).toContain(
            '(and(series_id.eq.10,division.in.("A"),n.gte.0,n.lte.9,year.gte.2010,year.lte.2015),and(series_id.eq.12,division.in.("B"),year.gte.2020,year.lte.2024))',
        );
        expect(ors).toContain("(canonical_id.is.null,canonical_id.not.in.(10))");
        expect(requests[0].searchParams.get("problem_id")).toBe("not.in.(10)");
    });

    test("shown problems exclusion omits redundant canonical_id or-clause when series is unconstrained", async () => {
        const { supabase, requests } = catalog([candidate(1, 0)]);
        const session = createSession();
        session.shownIds.add(10);
        await nextPracticeProblem(
            supabase,
            {
                ...defaultPracticeSettings(),
                adaptive: false,
            },
            session,
        );
        const ors = requests[0].searchParams.getAll("or");
        expect(ors).not.toContain("(canonical_id.is.null,canonical_id.not.in.(10))");
        expect(requests[0].searchParams.get("canonical_id")).toBe("is.null");
        expect(requests[0].searchParams.get("problem_id")).toBe("not.in.(10)");
    });

    for (const historyOrder of ["random", "oldest"] as const) {
        test(`manual difficulty remains a hard filter rather than silently widening (${historyOrder})`, async () => {
            const { supabase, requests } = catalog([]);
            await nextPracticeProblem(
                supabase,
                { ...defaultPracticeSettings(), adaptive: false, historyOrder, difficulty: [800, 1000] },
                createSession(),
                1500,
            );
            expect(requests).toHaveLength(1);
            expect(requests[0].searchParams.getAll("rating")).toEqual(["gte.800", "lte.1000"]);
        });
    }
});

describe("practicePoolSize and drawPracticeBatch", () => {
    test("practicePoolSize applies ratingBand and index filters identically to draws", async () => {
        const { supabase, requests, httpRequests } = catalog([], (_url, request) => {
            if (request.method === "HEAD") {
                return new Response(null, { headers: { "Content-Range": "0-41/42" } });
            }
        });
        const session = createSession();
        session.shownIds.add(5);

        const adaptiveCount = await practicePoolSize(
            supabase,
            { ...defaultPracticeSettings(), adaptive: true, adaptiveRange: 150, topic: ["G"] },
            session,
            1600,
        );
        expect(adaptiveCount).toBe(42);
        expect(httpRequests[0].method).toBe("HEAD");
        expect(requests[0].searchParams.getAll("rating")).toEqual(["gte.1450", "lte.1750"]);
        expect(requests[0].searchParams.get("topic")).toBe("in.(G)");
        expect(requests[0].searchParams.get("problem_id")).toBe("not.in.(5)");

        const manualCount = await practicePoolSize(
            supabase,
            { ...defaultPracticeSettings(), adaptive: false, difficulty: [900, 1200] },
            createSession(),
            1600,
        );
        expect(manualCount).toBe(42);
        expect(requests[1].searchParams.getAll("rating")).toEqual(["gte.900", "lte.1200"]);
    });

    test("drawPracticeBatch deduplicates by canonical_id, respects filters, and does not mutate session.shownIds", async () => {
        const p10 = candidate(10, 0);
        const p11Alias = Object.assign(candidate(11, 2), { canonical_id: 10 });
        const p20 = Object.assign(candidate(20, 3), {
            problem_progress: [
                {
                    times_seen: 3,
                    times_reviewed: 3,
                    times_correct: 1,
                    times_skipped: 0,
                    last_correct: true,
                    last_submission_at: "2026-01-01T00:00:00Z",
                    last_reviewed_at: null,
                    solved: false,
                },
            ],
        });
        const problems = [p10, p11Alias, p20] as unknown as ProblemRow[];
        const { supabase, requests } = catalog(problems, (url, request) => {
            if (url.pathname.endsWith("user_problem_index") && request.headers.get("Prefer")?.includes("count=exact")) {
                return new Response(
                    JSON.stringify(
                        problems.map((row) => ({ problem_id: row.id, canonical_id: row.canonical_id ?? null })),
                    ),
                    {
                        headers: {
                            "Content-Type": "application/json",
                            "Content-Range": `0-${problems.length - 1}/${problems.length}`,
                        },
                    },
                );
            }
        });

        const session = createSession();
        session.shownIds.add(99);
        const batch = await drawPracticeBatch(
            supabase,
            {
                ...defaultPracticeSettings(),
                adaptive: false,
                seriesIds: ["7"],
                topic: ["N"],
                difficulty: [1000, 1400],
            },
            session,
            4,
        );

        expect(batch).toHaveLength(2);
        const canonicals = batch.map((r) => r.problem!.canonical_id ?? r.problem!.id).sort((a, b) => a - b);
        expect(canonicals).toEqual([10, 20]);
        expect(batch.find((r) => r.problem!.id === 20)?.source).toBe("review");
        expect(batch.find((r) => r.problem!.id === 10)?.source).toBe("practice");
        expect([...session.shownIds]).toEqual([99]);

        const indexReq = requests.find((u) => u.pathname.endsWith("user_problem_index"))!;
        expect(indexReq.searchParams.get("limit")).toBe("1000");
        expect(indexReq.searchParams.get("order")).toBe("problem_id.asc");
        expect(indexReq.searchParams.get("topic")).toBe("in.(N)");
        expect(indexReq.searchParams.getAll("rating")).toEqual(["gte.1000", "lte.1400"]);
    });

    test("drawPracticeBatch skips malformed first chunk and hydrates next chunk", async () => {
        const problems = [
            candidate(1, 0, 9), // invalid answer_index
            candidate(2, 0, 9), // invalid answer_index
            candidate(3, 0, 0), // valid
        ];
        const random = Math.random;
        Math.random = () => 0.999999; // Fisher-Yates leaves [1, 2, 3] in order
        try {
            const { supabase, requests } = catalog(problems, (url, request) => {
                if (
                    url.pathname.endsWith("user_problem_index") &&
                    request.headers.get("Prefer")?.includes("count=exact")
                ) {
                    return new Response(
                        JSON.stringify(problems.map((row) => ({ problem_id: row.id, canonical_id: null }))),
                        {
                            headers: {
                                "Content-Type": "application/json",
                                "Content-Range": `0-${problems.length - 1}/${problems.length}`,
                            },
                        },
                    );
                }
            });
            const batch = await drawPracticeBatch(
                supabase,
                { ...defaultPracticeSettings(), adaptive: false },
                createSession(),
                2,
            );
            expect(batch.map((r) => r.problem?.id)).toEqual([3]);
            const hydrations = requests.filter((u) => u.pathname.endsWith("problems"));
            expect(hydrations).toHaveLength(2);
        } finally {
            Math.random = random;
        }
    });

    test("drawPracticeBatch falls back to nextPracticeProblem when count exceeds 1000-row page", async () => {
        const pageRows = Array.from({ length: 1000 }, (_, i) => candidate(i + 1, 0));
        const { supabase, requests, httpRequests } = catalog(pageRows, (url, request) => {
            if (url.pathname.endsWith("user_problem_index")) {
                if (request.method === "HEAD") {
                    return new Response(null, { headers: { "Content-Range": "0-1499/1500" } });
                }
                if (request.headers.get("Prefer")?.includes("count=exact")) {
                    return new Response(
                        JSON.stringify(pageRows.map((row) => ({ problem_id: row.id, canonical_id: null }))),
                        {
                            headers: {
                                "Content-Type": "application/json",
                                "Content-Range": "0-999/1500",
                            },
                        },
                    );
                }
                return Response.json([{ problem_id: 42, canonical_id: null }]);
            }
        });
        const random = Math.random;
        Math.random = () => 0;
        try {
            const batch = await drawPracticeBatch(
                supabase,
                { ...defaultPracticeSettings(), adaptive: false },
                createSession(),
                4,
            );
            expect(batch).toHaveLength(1);
            expect(batch[0].problem?.id).toBe(42);
            expect(httpRequests.some((r) => r.method === "HEAD")).toBe(true);
            expect(requests.some((u) => u.pathname.endsWith("problems"))).toBe(true);
        } finally {
            Math.random = random;
        }
    });

    test("drawPracticeBatch returns empty array when pool count is 0", async () => {
        const { supabase } = catalog([], (url, request) => {
            if (url.pathname.endsWith("user_problem_index") && request.headers.get("Prefer")?.includes("count=exact")) {
                return new Response(JSON.stringify([]), {
                    headers: {
                        "Content-Type": "application/json",
                        "Content-Range": "*/0",
                    },
                });
            }
        });
        const batch = await drawPracticeBatch(
            supabase,
            { ...defaultPracticeSettings(), adaptive: false },
            createSession(),
        );
        expect(batch).toEqual([]);
    });
});

describe("debrief due review helpers", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");

    test("countDueReviewDebriefs counts only rows with requeue_after <= now", () => {
        expect(
            countDueReviewDebriefs(
                [
                    { requeue_after: null },
                    { requeue_after: "2026-12-01T12:00:00Z" },
                    { requeue_after: "2026-11-30T00:00:00Z" },
                    { requeue_after: "2026-12-02T00:00:00Z" },
                    { requeue_after: "not-a-date" },
                ],
                now,
            ),
        ).toBe(2);
    });

    test("dueReviewProblemIds orders oldest requeue_after first, tie-breaks by problem_id, and deduplicates", () => {
        expect(
            dueReviewProblemIds(
                [
                    { problem_id: 30, requeue_after: "2026-11-29T00:00:00Z" },
                    { problem_id: 20, requeue_after: "2026-11-29T00:00:00Z" },
                    { problem_id: 10, requeue_after: "2026-11-28T00:00:00Z" },
                    { problem_id: 20, requeue_after: "2026-11-30T00:00:00Z" },
                    { problem_id: 40, requeue_after: "2026-12-05T00:00:00Z" },
                    { problem_id: 50, requeue_after: null },
                ],
                now,
            ),
        ).toEqual([10, 20, 30]);
    });
});

describe("sessions and online data-source helpers", () => {
    test("setCurrentProblem updates updated_at alongside pointer fields", async () => {
        const payloads: Record<string, unknown>[] = [];
        const supabase = createClient<Database>("http://practice.test", "test-key", {
            auth: { persistSession: false },
            global: {
                fetch: async (_input, init) => {
                    payloads.push(JSON.parse(String(init?.body ?? "{}")));
                    return new Response(null, { status: 204 });
                },
            },
        });
        await setCurrentProblem(supabase, 77, 123, 4567.8);
        expect(payloads).toHaveLength(1);
        expect(payloads[0]).toMatchObject({
            current_problem_id: 123,
            current_elapsed_ms: 4568,
        });
        expect(typeof payloads[0].updated_at).toBe("string");
        expect(Number.isFinite(Date.parse(String(payloads[0].updated_at)))).toBe(true);
    });

    test("createOnlineTrainerDataSource serializes setCurrentProblem writes and wires drawBatch/countMatches only for signed-in users", async () => {
        const events: string[] = [];
        let firstGate!: () => void;
        let callIndex = 0;

        const supabase = createClient<Database>("http://practice.test", "test-key", {
            auth: { persistSession: false },
            global: {
                fetch: async (input, init) => {
                    const url = new URL(
                        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
                    );
                    const req = new Request(input, init);
                    if (url.pathname.endsWith("practice_sessions") && req.method === "GET") {
                        return Response.json({ id: 9, user_id: "u1", is_root: true });
                    }
                    if (url.pathname.endsWith("practice_sessions") && req.method === "PATCH") {
                        const body = JSON.parse(await req.text());
                        const idx = ++callIndex;
                        events.push(`start:${idx}:${body.current_problem_id}`);
                        if (idx === 1) {
                            await new Promise<void>((resolve) => {
                                firstGate = resolve;
                            });
                        }
                        events.push(`end:${idx}:${body.current_problem_id}`);
                        return new Response(null, { status: 204 });
                    }
                    return Response.json([]);
                },
            },
        });

        const guestSource = createOnlineTrainerDataSource({
            supabase,
            userId: null,
            sessionParam: "root",
        });
        expect(guestSource.drawBatch).toBeUndefined();
        expect(guestSource.countMatches).toBeUndefined();

        const onlineSource = createOnlineTrainerDataSource({
            supabase,
            userId: "u1",
            sessionParam: "root",
        });
        expect(typeof onlineSource.drawBatch).toBe("function");
        expect(typeof onlineSource.countMatches).toBe("function");

        const p1 = onlineSource.setCurrentProblem(null, 0);
        const p2 = onlineSource.setCurrentProblem(555, 100);
        // Yield microtasks so p1 enters the first PATCH and blocks on firstGate.
        await new Promise((r) => setTimeout(r, 10));
        expect(events).toEqual(["start:1:null"]);
        firstGate();
        await Promise.all([p1, p2]);
        expect(events).toEqual(["start:1:null", "end:1:null", "start:2:555", "end:2:555"]);
    });
});

describe("single-RTT draw_practice_problems RPC", () => {
    function rpcSupabase(rows: ProblemRow[]) {
        const calls: Array<{ pathname: string; body: Record<string, unknown> }> = [];
        const supabase = createClient<Database>("http://practice.test", "test-key", {
            auth: { persistSession: false },
            global: {
                fetch: async (input, init) => {
                    const request = new Request(input, init);
                    const url = new URL(request.url);
                    const body = request.method === "POST" ? ((await request.json()) as Record<string, unknown>) : {};
                    calls.push({ pathname: url.pathname, body });
                    if (url.pathname.endsWith("/rpc/draw_practice_problems")) {
                        return Response.json(rows);
                    }
                    return new Response("unexpected non-RPC request", { status: 500 });
                },
            },
        });
        return { supabase, calls };
    }

    test("nextPracticeProblem draws and hydrates in one RPC round-trip", async () => {
        const hydrated = {
            id: 404,
            canonical_id: null,
            statement: "Find $x$.",
            answer_status: "known",
            choices: ["7"],
            answer_index: 0,
            tests: { name: "AMC 10A 2024", series_id: 3, series: { name: "AMC 10" }, aops_category_id: null, division: null, format: null },
            progress: {
                times_seen: 2,
                times_reviewed: 2,
                times_correct: 1,
                times_skipped: 0,
                last_correct: true,
                last_submission_at: "2026-10-01T00:00:00Z",
                last_reviewed_at: "2026-10-01T00:00:00Z",
                solved: true,
            },
            rating: { rating: 1520, rd: 65, attempts: 10 },
        } as unknown as ProblemRow;

        const { supabase, calls } = rpcSupabase([hydrated]);
        const session = createSession();
        session.shownIds.add(11);
        const result = await nextPracticeProblem(
            supabase,
            { ...defaultPracticeSettings(), adaptive: true, adaptiveRange: 150, topic: ["A"] },
            session,
            1500,
        );

        expect(calls).toHaveLength(1);
        expect(calls[0]!.pathname).toContain("/rpc/draw_practice_problems");
        const params = calls[0]!.body.p_params as Record<string, unknown>;
        expect(params.limit).toBe(1);
        expect(params.adaptive).toBe(true);
        expect(params.ratingCenter).toBe(1500);
        expect(params.ratingBand).toEqual([1350, 1650]);
        expect(params.topic).toEqual(["A"]);
        expect(params.excludeIds).toEqual([11]);
        expect(result.problem?.id).toBe(404);
        expect(result.source).toBe("review");
        expect(result.progress?.times_reviewed).toBe(2);
    });

    test("drawPracticeBatch and drawProblemSet each resolve in one RPC round-trip", async () => {
        const rows = [
            { id: 10, canonical_id: null, statement: "P10", answer_status: "known", choices: ["1"], answer_index: 0, progress: null, rating: null },
            { id: 20, canonical_id: null, statement: "P20", answer_status: "known", choices: ["2"], answer_index: 0, progress: null, rating: null },
        ] as unknown as ProblemRow[];
        const { supabase, calls } = rpcSupabase(rows);
        const session = createSession();
        session.shownIds.add(99);

        const batch = await drawPracticeBatch(supabase, { ...defaultPracticeSettings(), adaptive: false }, session, 4);
        expect(batch.map((r) => r.problem?.id)).toEqual([10, 20]);
        expect([...session.shownIds]).toEqual([99]);

        const set = await drawProblemSet(supabase, { ...defaultPracticeSettings(), adaptive: false }, 5, null);
        expect(set.map((r) => r.id)).toEqual([10, 20]);
        expect(calls).toHaveLength(2);
        expect((calls[0]!.body.p_params as Record<string, unknown>).limit).toBe(4);
        expect((calls[1]!.body.p_params as Record<string, unknown>).limit).toBe(5);
    });

    test("RPC draw defense-in-depth skips non-standalone rows and never opts into includeNonStandalone", async () => {
        const rows = [
            {
                id: 30,
                canonical_id: null,
                statement: "Relay",
                answer_status: "known",
                choices: ["1"],
                answer_index: 0,
                standalone: false,
                coupling_kind: "relay",
                bundle_key: "R1",
                progress: null,
                rating: null,
            },
            {
                id: 31,
                canonical_id: null,
                statement: "Standalone",
                answer_status: "known",
                choices: ["2"],
                answer_index: 0,
                standalone: true,
                coupling_kind: null,
                bundle_key: null,
                progress: null,
                rating: null,
            },
        ] as unknown as ProblemRow[];
        const { supabase, calls } = rpcSupabase(rows);
        const set = await drawProblemSet(supabase, { ...defaultPracticeSettings(), adaptive: false }, 5, null);
        expect(set.map((r) => r.id)).toEqual([31]);
        const params = calls[0]!.body.p_params as Record<string, unknown>;
        expect(params.includeNonStandalone).toBeUndefined();
    });
});
