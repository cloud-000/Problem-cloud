import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Tables } from "#lib/types/database.types.js";
import type { SeriesOption } from "#lib/practice/presets.js";
import {
    createLocalPracticeSessionStore,
    createSupabasePracticeSessionStore,
    fetchPracticeBootstrap,
    readCachedActiveSessionName,
    type PracticeBootstrapPayload,
} from "#lib/practice/session-store.js";
import { legacyWorkspaceStorageKey } from "#lib/practice/migration.js";

const SERIES: SeriesOption[] = [
    { value: "1", label: "AMC 10" },
    { value: "2", label: "AIME" },
];

function createMemoryStorage() {
    const map = new Map<string, string>();
    return {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
            map.set(k, v);
        },
        removeItem: (k: string) => {
            map.delete(k);
        },
    };
}

describe("LocalPracticeSessionStore", () => {
    test("initializes default For You (core_mix) session, persists >250 entries across reloads, and retains drafts/dismissals", async () => {
        const storage = createMemoryStorage();
        const store1 = createLocalPracticeSessionStore({ storage, scopeKey: "guest" });
        const ws1 = await store1.loadWorkspace(SERIES);
        expect(ws1.sessions.length).toBe(1);
        const session = ws1.sessions[0]!;
        expect(session.presetKey).toBe("core_mix");
        expect(readCachedActiveSessionName(null, storage)).toBe("For You");

        for (let i = 1; i <= 275; i++) {
            await store1.appendEntry(session.id, {
                position: i,
                problemId: 100 + i,
                canonicalId: 100 + i,
                sourceLabel: `2020 AIME I #${i}`,
                draftAnswer: i === 3 ? "42" : "",
                dismissed: i === 4,
            });
        }
        await store1.updateSession(session.id, { currentPosition: 3 });

        const store2 = createLocalPracticeSessionStore({ storage, scopeKey: "guest" });
        const ws2 = await store2.loadWorkspace(SERIES);
        const reloaded = ws2.sessions[0]!;
        expect(reloaded.entries.length).toBe(275);
        expect(reloaded.currentPosition).toBe(3);
        expect(reloaded.entries[2]!.draftAnswer).toBe("42");
        expect(reloaded.entries[3]!.dismissed).toBe(true);
    });

    test("migrates guest v1 workspace automatically on first v2 load", async () => {
        const storage = createMemoryStorage();
        storage.setItem(
            legacyWorkspaceStorageKey(null),
            JSON.stringify({
                version: 1,
                activeTrackId: "warm_up",
                currentAttemptId: "att-1",
                attempts: {
                    "att-1": {
                        id: "att-1",
                        problemId: 55,
                        canonicalId: 55,
                        sourceLabel: "2019 AIME II #2",
                        isRetry: false,
                        status: "open",
                        draftAnswer: "17",
                        originTrackId: "warm_up",
                        createdAt: 1000,
                        visitedAt: 2000,
                    },
                },
                tracks: [
                    {
                        id: "warm_up",
                        kind: "builtin",
                        name: "Warm up",
                        settings: null,
                        cursorAttemptId: "att-1",
                        createdAt: 1000,
                        updatedAt: 2000,
                    },
                ],
            }),
        );

        const store = createLocalPracticeSessionStore({ storage, scopeKey: "guest" });
        const ws = await store.loadWorkspace(SERIES);
        const warm = ws.sessions.find((s) => s.presetKey === "warm_up")!;
        expect(ws.activeSessionId).toBe(warm.id);
        expect(warm.entries.length).toBe(1);
        expect(warm.entries[0]!.draftAnswer).toBe("17");
        expect(warm.entries[0]!.clientKey).toBe("att-1");
    });
});

describe("SupabasePracticeSessionStore", () => {
    test("paginates loadSessionEntries beyond 1000 rows without truncation", async () => {
        const totalRows = 1050;
        const allEntries = Array.from({ length: totalRows }, (_, i) => ({
            id: i + 1,
            user_id: "user-1",
            session_id: 99,
            position: i + 1,
            problem_id: 1000 + i,
            canonical_id: 1000 + i,
            source_label: `2020 AIME I #${i + 1}`,
            status: "open",
            dismissed: false,
            draft_answer: i === 1049 ? "999" : "",
            selected_choice: null,
            eliminated_choices: [],
            wrong_answers: [],
            wrong_labels: [],
            hints_used: 0,
            assisted: false,
            elapsed_ms: 0,
            submission_id: null,
            client_key: `c-${i + 1}`,
            created_at: "2026-12-16T00:00:00.000Z",
            completed_at: null,
            updated_at: "2026-12-16T00:00:00.000Z",
        }));

        const rangeCalls: Array<[number, number]> = [];
        const sessionRow = {
            id: 99,
            user_id: "user-1",
            is_root: false,
            preset_key: "aime_10_plus",
            goal_id: null,
            is_ephemeral: false,
            name: "AIME 10+",
            settings: {},
            current_problem_id: null,
            current_elapsed_ms: 0,
            current_position: 1050,
            status: "active",
            started_at: "2026-12-16T00:00:00.000Z",
            ended_at: null,
            last_active_at: "2026-12-16T00:00:00.000Z",
            times_seen: 0,
            times_reviewed: 0,
            times_correct: 0,
            times_skipped: 0,
            total_time_ms: 0,
            entry_count: totalRows,
            unfinished_count: totalRows,
            last_submission_at: null,
            created_at: "2026-12-16T00:00:00.000Z",
            updated_at: "2026-12-16T00:00:00.000Z",
        };

        const mockSupabase = {
            from(table: string) {
                if (table === "practice_user_state") {
                    const q: Record<string, unknown> = {
                        select: () => q,
                        eq: () => q,
                        maybeSingle: async () => ({
                            data: { active_session_id: 99 },
                            error: null,
                        }),
                        upsert: async () => ({ error: null }),
                    };
                    return q;
                }
                if (table === "practice_sessions") {
                    const rows = [sessionRow];
                    const q: Record<string, unknown> = {
                        select: () => q,
                        eq: () => q,
                        order: async () => ({ data: rows, error: null }),
                        update: () => q,
                    };
                    return q;
                }
                if (table === "practice_session_entries") {
                    const q: Record<string, unknown> = {
                        select: () => q,
                        eq: () => q,
                        in: () => q,
                        order: () => q,
                        range: async (from: number, to: number) => {
                            rangeCalls.push([from, to]);
                            return { data: allEntries.slice(from, to + 1), error: null };
                        },
                    };
                    return q;
                }
                throw new Error(`Unexpected table ${table}`);
            },
        } as unknown as SupabaseClient<Database>;

        const store = createSupabasePracticeSessionStore({
            supabase: mockSupabase,
            userId: "user-1",
            storage: createMemoryStorage(),
        });

        const ws = await store.loadWorkspace(SERIES);
        expect(ws.activeSessionId).toBe("99");
        expect(ws.sessions[0]!.entries.length).toBe(1050);
        expect(ws.sessions[0]!.entries[1049]!.draftAnswer).toBe("999");
        // entry_count / unfinished_count come from practice_sessions directly, so
        // practice_session_entries is paged only once (for the active session).
        expect(rangeCalls).toEqual([
            [0, 999],
            [1000, 1999],
        ]);
    });

    test("handles 23505 unique collision on createSession by returning existing preset session", async () => {
        const existingRow = {
            id: 55,
            user_id: "user-1",
            is_root: false,
            preset_key: "warm_up",
            goal_id: null,
            is_ephemeral: false,
            name: "Warm up",
            settings: {},
            current_problem_id: null,
            current_elapsed_ms: 0,
            current_position: 1,
            status: "active",
            started_at: "2026-12-16T00:00:00.000Z",
            ended_at: null,
            last_active_at: "2026-12-16T00:00:00.000Z",
            times_seen: 0,
            times_reviewed: 0,
            times_correct: 0,
            times_skipped: 0,
            total_time_ms: 0,
            entry_count: 0,
            unfinished_count: 0,
            last_submission_at: null,
            created_at: "2026-12-16T00:00:00.000Z",
            updated_at: "2026-12-16T00:00:00.000Z",
        };
        const mockSupabase = {
            from(table: string) {
                if (table === "practice_sessions") {
                    const q: Record<string, unknown> = {
                        insert: () => ({
                            select: () => ({
                                single: async () => ({
                                    data: null,
                                    error: { code: "23505", message: "duplicate key" },
                                }),
                            }),
                        }),
                        select: () => q,
                        eq: () => q,
                        maybeSingle: async () => ({ data: existingRow, error: null }),
                    };
                    return q;
                }
                if (table === "practice_session_entries") {
                    const q: Record<string, unknown> = {
                        select: () => q,
                        eq: () => q,
                        order: () => q,
                        range: async () => ({ data: [], error: null }),
                    };
                    return q;
                }
                throw new Error(`Unexpected table ${table}`);
            },
        } as unknown as SupabaseClient<Database>;

        const store = createSupabasePracticeSessionStore({
            supabase: mockSupabase,
            userId: "user-1",
            storage: createMemoryStorage(),
        });
        const created = await store.createSession({
            presetKey: "warm_up",
            name: "Warm up",
            settings: {} as never,
        });
        expect(created.id).toBe("55");
        expect(created.presetKey).toBe("warm_up");
    });

    test("loadWorkspace uses bootstrap sessions and entries with zero Supabase queries when activeEntries < 1000", async () => {
        const makeEntry = (pos: number): Tables<"practice_session_entries"> => ({
            id: pos,
            user_id: "user-1",
            session_id: 99,
            position: pos,
            problem_id: 2000 + pos,
            canonical_id: 2000 + pos,
            source_label: `2021 AIME I #${pos}`,
            status: pos === 1 ? "solved" : "open",
            dismissed: false,
            draft_answer: pos === 2 ? "42" : "",
            selected_choice: null,
            eliminated_choices: [],
            wrong_answers: [],
            wrong_labels: [],
            hints_used: 0,
            assisted: false,
            elapsed_ms: 1500,
            submission_id: null,
            client_key: `c-${pos}`,
            created_at: "2026-12-16T00:00:00.000Z",
            completed_at: null,
            updated_at: "2026-12-16T00:00:00.000Z",
        });

        const sessionRow: Tables<"practice_sessions"> = {
            id: 99,
            user_id: "user-1",
            is_root: false,
            preset_key: "aime_10_plus",
            goal_id: null,
            is_ephemeral: false,
            name: "AIME 10+",
            settings: {},
            current_problem_id: null,
            current_elapsed_ms: 0,
            current_position: 2,
            status: "active",
            started_at: "2026-12-16T00:00:00.000Z",
            ended_at: null,
            last_active_at: "2026-12-16T00:00:00.000Z",
            times_seen: 0,
            times_reviewed: 0,
            times_correct: 0,
            times_skipped: 0,
            total_time_ms: 0,
            entry_count: 2,
            unfinished_count: 1,
            last_submission_at: null,
            created_at: "2026-12-16T00:00:00.000Z",
            updated_at: "2026-12-16T00:00:00.000Z",
        };

        const bootstrap: PracticeBootstrapPayload = {
            activeSessionId: 99,
            resolvedSessionId: 99,
            sessions: [sessionRow],
            activeEntries: [makeEntry(1), makeEntry(2)],
            currentProblem: null,
            playerRating: null,
            debriefs: [],
        };

        const queryTables: string[] = [];
        const mockSupabase = {
            from(table: string) {
                queryTables.push(table);
                throw new Error(`Expected zero Supabase queries, got query on ${table}`);
            },
        } as unknown as SupabaseClient<Database>;

        const storage = createMemoryStorage();
        const store = createSupabasePracticeSessionStore({
            supabase: mockSupabase,
            userId: "user-1",
            storage,
        });

        const ws = await store.loadWorkspace(SERIES, bootstrap);
        expect(queryTables).toEqual([]);
        expect(ws.activeSessionId).toBe("99");
        expect(ws.sessions.length).toBe(1);
        expect(ws.sessions[0]!.entriesLoaded).toBe(true);
        expect(ws.sessions[0]!.entries.length).toBe(2);
        expect(ws.sessions[0]!.entries[1]!.draftAnswer).toBe("42");
        expect(ws.sessions[0]!.entryCount).toBe(2);
        expect(ws.sessions[0]!.unfinishedCount).toBe(1);
        expect(readCachedActiveSessionName("user-1", storage)).toBe("AIME 10+");
    });

    test("loadWorkspace with bootstrap pages only from offset 1000 when activeEntries has 1000 rows and entry_count > 1000", async () => {
        const totalRows = 1050;
        const allEntries: Tables<"practice_session_entries">[] = Array.from({ length: totalRows }, (_, i) => ({
            id: i + 1,
            user_id: "user-1",
            session_id: 99,
            position: i + 1,
            problem_id: 1000 + i,
            canonical_id: 1000 + i,
            source_label: `2020 AIME I #${i + 1}`,
            status: "open",
            dismissed: false,
            draft_answer: i === 1049 ? "999" : "",
            selected_choice: null,
            eliminated_choices: [],
            wrong_answers: [],
            wrong_labels: [],
            hints_used: 0,
            assisted: false,
            elapsed_ms: 0,
            submission_id: null,
            client_key: `c-${i + 1}`,
            created_at: "2026-12-16T00:00:00.000Z",
            completed_at: null,
            updated_at: "2026-12-16T00:00:00.000Z",
        }));

        const sessionRow: Tables<"practice_sessions"> = {
            id: 99,
            user_id: "user-1",
            is_root: false,
            preset_key: "aime_10_plus",
            goal_id: null,
            is_ephemeral: false,
            name: "AIME 10+",
            settings: {},
            current_problem_id: null,
            current_elapsed_ms: 0,
            current_position: 1050,
            status: "active",
            started_at: "2026-12-16T00:00:00.000Z",
            ended_at: null,
            last_active_at: "2026-12-16T00:00:00.000Z",
            times_seen: 0,
            times_reviewed: 0,
            times_correct: 0,
            times_skipped: 0,
            total_time_ms: 0,
            entry_count: totalRows,
            unfinished_count: totalRows,
            last_submission_at: null,
            created_at: "2026-12-16T00:00:00.000Z",
            updated_at: "2026-12-16T00:00:00.000Z",
        };

        const bootstrap: PracticeBootstrapPayload = {
            activeSessionId: 99,
            resolvedSessionId: 99,
            sessions: [sessionRow],
            activeEntries: allEntries.slice(0, 1000),
            currentProblem: null,
            playerRating: null,
            debriefs: [],
        };

        const rangeCalls: Array<[number, number]> = [];
        const mockSupabase = {
            from(table: string) {
                if (table === "practice_session_entries") {
                    const q: Record<string, unknown> = {
                        select: () => q,
                        eq: () => q,
                        order: () => q,
                        range: async (from: number, to: number) => {
                            rangeCalls.push([from, to]);
                            return { data: allEntries.slice(from, to + 1), error: null };
                        },
                    };
                    return q;
                }
                throw new Error(`Unexpected table ${table}`);
            },
        } as unknown as SupabaseClient<Database>;

        const store = createSupabasePracticeSessionStore({
            supabase: mockSupabase,
            userId: "user-1",
            storage: createMemoryStorage(),
        });

        const ws = await store.loadWorkspace(SERIES, bootstrap);
        expect(ws.activeSessionId).toBe("99");
        expect(ws.sessions[0]!.entries.length).toBe(1050);
        expect(ws.sessions[0]!.entries[1049]!.draftAnswer).toBe("999");
        expect(rangeCalls).toEqual([[1000, 1999]]);
    });

    test("fetchPracticeBootstrap calls RPC with optional requested session id and falls back to null when absent", async () => {
        const rpcCalls: Array<[string, Record<string, unknown>]> = [];
        const okSupabase = {
            rpc: async (fn: string, args: Record<string, unknown>) => {
                rpcCalls.push([fn, args]);
                return {
                    data: {
                        activeSessionId: 12,
                        resolvedSessionId: 42,
                        sessions: [],
                        activeEntries: [],
                        currentProblem: null,
                        playerRating: { rating: 1500, rd: 75, matches: 10, last_match_at: null },
                        debriefs: [],
                    },
                    error: null,
                };
            },
        } as unknown as SupabaseClient<Database>;

        const withId = await fetchPracticeBootstrap(okSupabase, 42);
        expect(withId?.resolvedSessionId).toBe(42);
        expect(withId?.playerRating?.rating).toBe(1500);
        const withoutId = await fetchPracticeBootstrap(okSupabase, null);
        expect(withoutId?.activeSessionId).toBe(12);
        expect(rpcCalls).toEqual([
            ["practice_bootstrap", { p_requested_session_id: 42 }],
            ["practice_bootstrap", {}],
        ]);

        for (const err of [
            { code: "PGRST202", message: "Could not find function" },
            { code: "42883", message: "function does not exist" },
            { status: 404, message: "Not Found" },
            { code: "OTHER", message: "unknown function practice_bootstrap" },
        ]) {
            const missingSupabase = {
                rpc: async () => ({ data: null, error: err }),
            } as unknown as SupabaseClient<Database>;
            expect(await fetchPracticeBootstrap(missingSupabase, null)).toBeNull();
        }
    });

    test("appendEntry uses 1-RTT practice_append_entry RPC, throws real errors without duplicate INSERT, and recovers 23505 by client_key", async () => {
        const fakeRow = (position = 1, clientKey = "entry:k1") => ({
            id: 501,
            user_id: "u1",
            session_id: 12,
            position,
            problem_id: 77,
            canonical_id: 77,
            source_label: "2024 AMC 10A #1",
            status: "open",
            dismissed: false,
            draft_answer: "",
            selected_choice: null,
            eliminated_choices: [],
            wrong_answers: [],
            wrong_labels: [],
            hints_used: 0,
            assisted: false,
            elapsed_ms: 0,
            submission_id: null,
            client_key: clientKey,
            created_at: "2026-01-01T00:00:00.000Z",
            completed_at: null,
            updated_at: "2026-01-01T00:00:00.000Z",
        });

        // 1. Happy path: 1 RTT RPC, zero REST `.from(...)` calls.
        let fromCalls = 0;
        const okStore = createSupabasePracticeSessionStore({
            supabase: {
                rpc: async (name: string) => {
                    expect(name).toBe("practice_append_entry");
                    return { data: fakeRow(1), error: null };
                },
                from: () => {
                    fromCalls += 1;
                    throw new Error("should not call REST on RPC success");
                },
            } as unknown as SupabaseClient<Database>,
            userId: "u1",
            storage: createMemoryStorage(),
        });
        const created = await okStore.appendEntry("12", {
            position: 1,
            problemId: 77,
            canonicalId: 77,
            sourceLabel: "2024 AMC 10A #1",
            clientKey: "entry:k1",
        });
        expect(created.id).toBe("501");
        expect(fromCalls).toBe(0);

        // 2. Non-23505 / non-missing RPC error throws directly without duplicate REST INSERT.
        let restInsertCalls = 0;
        const errStore = createSupabasePracticeSessionStore({
            supabase: {
                rpc: async () => ({ data: null, error: { code: "42501", message: "permission denied" } }),
                from: () => {
                    restInsertCalls += 1;
                    throw new Error("must not issue fallback REST INSERT on real RPC error");
                },
            } as unknown as SupabaseClient<Database>,
            userId: "u1",
            storage: createMemoryStorage(),
        });
        await expect(
            errStore.appendEntry("12", {
                position: 1,
                problemId: 77,
                canonicalId: 77,
                sourceLabel: "2024 AMC 10A #1",
                clientKey: "entry:k2",
            }),
        ).rejects.toMatchObject({ code: "42501" });
        expect(restInsertCalls).toBe(0);

        // 3. 23505 conflict with matching existing client_key returns existing row without extra INSERT.
        let retryInsertCalls = 0;
        const conflictStore = createSupabasePracticeSessionStore({
            supabase: {
                rpc: async () => ({ data: null, error: { code: "23505", message: "duplicate key" } }),
                from: (table: string) => {
                    if (table === "practice_session_entries") {
                        const q = {
                            select: () => q,
                            eq: () => q,
                            maybeSingle: async () => ({ data: fakeRow(1, "entry:dup"), error: null }),
                            insert: () => {
                                retryInsertCalls += 1;
                                return q;
                            },
                        };
                        return q;
                    }
                    const uq = {
                        update: () => uq,
                        eq: () => Promise.resolve({ error: null }),
                    };
                    return uq;
                },
            } as unknown as SupabaseClient<Database>,
            userId: "u1",
            storage: createMemoryStorage(),
        });
        const recovered = await conflictStore.appendEntry("12", {
            position: 1,
            problemId: 77,
            canonicalId: 77,
            sourceLabel: "2024 AMC 10A #1",
            clientKey: "entry:dup",
        });
        expect(recovered.id).toBe("501");
        expect(retryInsertCalls).toBe(0);
    });
});
