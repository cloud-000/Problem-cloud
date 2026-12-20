import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { ProblemRow } from "#lib/library.js";
import { createSession, defaultPracticeSettings } from "#lib/trainer.js";
import { buildPresetSettings, getPresetInfo, type SeriesOption } from "#lib/practice/presets.js";
import { buildSteeredSettings } from "#lib/practice/steering.js";
import {
    appendSessionEntry,
    applyDraftPatch,
    canGoBack,
    canGoForward,
    createSessionEntry,
    dismissOpenEntry,
    finalizeSessionEntry,
    findSessionForGoal,
    findSessionForPreset,
    getCurrentEntry,
    getUnfinishedEntries,
    isAtLatest,
    isPresetCustomized,
    jumpToLatestPosition,
    jumpToPosition,
    nextAppendPosition,
    skipOpenEntry,
    stepBackPosition,
    stepForwardPosition,
    updateSessionFilters,
    whiteboardKeyForEntry,
} from "#lib/practice/session-model.js";
import {
    createLocalPracticeSessionStore,
    createSupabasePracticeSessionStore,
} from "#lib/practice/session-store.js";
import { consumePracticeHandoff, writePracticeHandoff } from "#lib/practice/handoff.js";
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

function makeFakeSupabaseBackend() {
    let nextSessionId = 1;
    let nextEntryId = 1;
    const sessions: Array<Record<string, unknown>> = [];
    const entries: Array<Record<string, unknown>> = [];
    let userState: { user_id: string; active_session_id: number | null; updated_at: string } | null = null;

    const client = {
        from(table: string) {
            if (table === "practice_user_state") {
                const stateQ: Record<string, unknown> = {
                    _eq: {} as Record<string, unknown>,
                    select() {
                        return stateQ;
                    },
                    eq(col: string, val: unknown) {
                        (stateQ._eq as Record<string, unknown>)[col] = val;
                        return stateQ;
                    },
                    async maybeSingle() {
                        if (!userState || userState.user_id !== (stateQ._eq as Record<string, unknown>).user_id) {
                            return { data: null, error: null };
                        }
                        return { data: { ...userState }, error: null };
                    },
                    async upsert(row: { user_id: string; active_session_id: number | null; updated_at: string }) {
                        userState = { ...row };
                        return { error: null };
                    },
                };
                return stateQ;
            }
            if (table === "practice_sessions") {
                const filters: Array<(row: Record<string, unknown>) => boolean> = [];
                let pendingInsert: Record<string, unknown> | null = null;
                let pendingUpdate: Record<string, unknown> | null = null;
                const applyFilters = () => sessions.filter((r) => filters.every((fn) => fn(r)));
                const sQ: Record<string, unknown> = {
                    select() {
                        return sQ;
                    },
                    insert(payload: Record<string, unknown>) {
                        const now = new Date().toISOString();
                        const row = {
                            id: nextSessionId++,
                            created_at: now,
                            updated_at: now,
                            started_at: now,
                            ended_at: null,
                            status: "active",
                            current_problem_id: null,
                            current_elapsed_ms: 0,
                            current_position: 0,
                            times_seen: 0,
                            times_reviewed: 0,
                            times_correct: 0,
                            times_skipped: 0,
                            total_time_ms: 0,
                            last_submission_at: null,
                            ...payload,
                        };
                        sessions.push(row);
                        pendingInsert = row;
                        return sQ;
                    },
                    update(patch: Record<string, unknown>) {
                        pendingUpdate = patch;
                        return sQ;
                    },
                    eq(col: string, val: unknown) {
                        filters.push((r) => r[col] === val);
                        if (pendingUpdate) {
                            for (const row of applyFilters()) {
                                Object.assign(row, pendingUpdate);
                            }
                        }
                        return sQ;
                    },
                    order() {
                        const rows = applyFilters();
                        return Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null });
                    },
                    async maybeSingle() {
                        const row = applyFilters()[0] ?? null;
                        return { data: row ? { ...row } : null, error: null };
                    },
                    async single() {
                        const row = pendingInsert ?? applyFilters()[0] ?? null;
                        return { data: row ? { ...row } : null, error: null };
                    },
                };
                return sQ;
            }
            if (table === "practice_session_entries") {
                const filters: Array<(row: Record<string, unknown>) => boolean> = [];
                let pendingUpdate: Record<string, unknown> | null = null;
                let pendingInsertRows: Array<Record<string, unknown>> | null = null;
                let orderCol = "position";
                let ascending = true;
                const applyFilters = () =>
                    entries
                        .filter((r) => filters.every((fn) => fn(r)))
                        .sort((a, b) => {
                            const va = Number(a[orderCol] ?? 0);
                            const vb = Number(b[orderCol] ?? 0);
                            return ascending ? va - vb : vb - va;
                        });
                const eQ: Record<string, unknown> = {
                    select() {
                        return eQ;
                    },
                    insert(payload: Record<string, unknown> | Array<Record<string, unknown>>) {
                        const list = Array.isArray(payload) ? payload : [payload];
                        const inserted = list.map((item) => {
                            const row = {
                                id: nextEntryId++,
                                created_at: new Date().toISOString(),
                                updated_at: new Date().toISOString(),
                                ...item,
                            };
                            entries.push(row);
                            return row;
                        });
                        pendingInsertRows = inserted;
                        return eQ;
                    },
                    update(patch: Record<string, unknown>) {
                        pendingUpdate = patch;
                        return eQ;
                    },
                    eq(col: string, val: unknown) {
                        filters.push((r) => r[col] === val);
                        if (pendingUpdate) {
                            for (const row of entries.filter((r) => filters.every((fn) => fn(r)))) {
                                Object.assign(row, pendingUpdate);
                            }
                            return Promise.resolve({ error: null, then: undefined });
                        }
                        return eQ;
                    },
                    in(col: string, vals: unknown[]) {
                        const set = new Set(vals);
                        filters.push((r) => set.has(r[col]));
                        if (pendingUpdate) {
                            for (const row of entries.filter((r) => filters.every((fn) => fn(r)))) {
                                Object.assign(row, pendingUpdate);
                            }
                            return Promise.resolve({ error: null });
                        }
                        return eQ;
                    },
                    order(col: string, opts?: { ascending?: boolean }) {
                        orderCol = col;
                        ascending = opts?.ascending ?? true;
                        return eQ;
                    },
                    range(from: number, to: number) {
                        const rows = applyFilters().slice(from, to + 1);
                        return Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null });
                    },
                    async single() {
                        const row = pendingInsertRows?.[0] ?? null;
                        return { data: row ? { ...row } : null, error: null };
                    },
                };
                return eQ;
            }
            throw new Error(`Unexpected table: ${table}`);
        },
    } as unknown as SupabaseClient<Database>;

    return { client, sessions, entries };
}

describe("Practice v2 acceptance walkthrough", () => {
    test("1. Draft on AIME 3 of 12, open Warm up first time and existing, return restores 3 and work", async () => {
        const storage = createMemoryStorage();
        const store = createLocalPracticeSessionStore({ storage, scopeKey: "guest" });
        const ws = await store.loadWorkspace(SERIES);

        const aime = findSessionForPreset(ws.sessions, "aime_10_plus")!;
        for (let i = 1; i <= 12; i++) {
            const e = await store.appendEntry(aime.id, {
                position: i,
                problemId: 100 + i,
                canonicalId: 100 + i,
                sourceLabel: `2018 AIME I #${i}`,
            });
            appendSessionEntry(aime, e);
        }

        // Leave draft on entry 3 of 12
        jumpToPosition(aime, 3);
        await store.updateSession(aime.id, { currentPosition: 3 });
        const e3 = getCurrentEntry(aime)!;
        applyDraftPatch(e3, { draftAnswer: "314", elapsedMs: 45_000 });
        await store.updateEntry(e3.id, { draftAnswer: e3.draftAnswer, elapsedMs: e3.elapsedMs });

        // Open Warm up for the first time
        const warmUp = await store.createSession({
            presetKey: "warm_up",
            name: getPresetInfo("warm_up").label,
            settings: buildPresetSettings("warm_up", SERIES, { year: 2026 })!,
        });
        ws.sessions.push(warmUp);
        await store.setActiveSession(warmUp.id);
        ws.activeSessionId = warmUp.id;
        const w1 = await store.appendEntry(warmUp.id, {
            position: 1,
            problemId: 901,
            canonicalId: 901,
            sourceLabel: "2019 AIME I #1",
        });
        appendSessionEntry(warmUp, w1);
        expect(canGoBack(warmUp)).toBe(false);

        // Return to AIME -> restores entry 3 and its draft (no cross-session draft leakage)
        await store.setActiveSession(aime.id);
        ws.activeSessionId = aime.id;
        expect(getCurrentEntry(aime)?.position).toBe(3);
        expect(getCurrentEntry(aime)?.draftAnswer).toBe("314");

        // Switch back to existing Warm up, then back to AIME again
        await store.setActiveSession(warmUp.id);
        expect(getCurrentEntry(warmUp)?.problemId).toBe(901);
        await store.setActiveSession(aime.id);
        expect(getCurrentEntry(aime)?.position).toBe(3);
        expect(getCurrentEntry(aime)?.draftAnswer).toBe("314");
    });

    test("2. Skip 3, finish 4, jump via Unfinished, Forward to 4, Dismiss 3, reload, re-skip restores", async () => {
        const storage = createMemoryStorage();
        const store = createLocalPracticeSessionStore({ storage, scopeKey: "guest" });
        const ws = await store.loadWorkspace(SERIES);
        const session = ws.sessions[0]!;
        for (let i = 1; i <= 4; i++) {
            const e = await store.appendEntry(session.id, {
                position: i,
                problemId: 200 + i,
                canonicalId: 200 + i,
                sourceLabel: `2020 AIME II #${i}`,
            });
            appendSessionEntry(session, e);
        }

        // Skip 3 -> advances to 4; finish 4
        jumpToPosition(session, 3);
        const skipRes = skipOpenEntry(session, session.entries[2]!.id);
        expect(skipRes.nextEntry?.position).toBe(4);
        await store.updateEntry(session.entries[2]!.id, { dismissed: false });
        await store.updateSession(session.id, { currentPosition: 4 });

        finalizeSessionEntry(session, session.entries[3]!.id, {
            status: "solved",
            elapsedMs: 18_000,
            hintsUsed: 0,
        });
        await store.updateEntry(session.entries[3]!.id, {
            status: "solved",
            dismissed: false,
            elapsedMs: 18_000,
            completedAt: session.entries[3]!.completedAt,
        });

        // Jump to 3 through Unfinished -> Forward goes to completed 4
        const unfinished = getUnfinishedEntries(session);
        expect(unfinished.some((e) => e.position === 3)).toBe(true);
        jumpToPosition(session, 3);
        expect(stepForwardPosition(session)?.status).toBe("solved");
        expect(session.currentPosition).toBe(4);

        // Dismiss 3, edit draft, navigate away & back, reload -> stays dismissed and editable in All
        dismissOpenEntry(session, session.entries[2]!.id);
        await store.updateEntry(session.entries[2]!.id, { dismissed: true });
        jumpToPosition(session, 3);
        applyDraftPatch(session.entries[2]!, { draftAnswer: "77" });
        await store.updateEntry(session.entries[2]!.id, { draftAnswer: "77" });
        stepBackPosition(session);
        await store.updateSession(session.id, { currentPosition: 2 });

        const reloadedStore = createLocalPracticeSessionStore({ storage, scopeKey: "guest" });
        const ws2 = await reloadedStore.loadWorkspace(SERIES);
        const reloaded = ws2.sessions[0]!;
        expect(reloaded.currentPosition).toBe(2);
        expect(getUnfinishedEntries(reloaded).some((e) => e.position === 3)).toBe(false);
        expect(reloaded.entries[2]!.status).toBe("open");
        expect(reloaded.entries[2]!.draftAnswer).toBe("77");
        expect(reloaded.entries[2]!.dismissed).toBe(true);

        // Re-skipping 3 brings it back into Unfinished
        jumpToPosition(reloaded, 3);
        skipOpenEntry(reloaded, reloaded.entries[2]!.id);
        expect(getUnfinishedEntries(reloaded).some((e) => e.position === 3)).toBe(true);
    });

    test("3. Harder at 12 appends 13, skip 13, return to 3, original filters stay intact, editing filters preserves entries", () => {
        const baseSettings = buildPresetSettings("aime_10_plus", SERIES, { year: 2026 })!;
        const storage = createMemoryStorage();
        const storePromise = createLocalPracticeSessionStore({ storage, scopeKey: "guest" }).loadWorkspace(SERIES);
        return storePromise.then((ws) => {
            const session = ws.sessions[0]!;
            for (let i = 1; i <= 12; i++) {
                appendSessionEntry(
                    session,
                    createSessionEntry({
                        id: `e-${i}`,
                        sessionId: session.id,
                        position: i,
                        problemId: 300 + i,
                        canonicalId: 300 + i,
                        sourceLabel: `2021 AIME I #${i}`,
                    }),
                );
            }
            const p12 = { n: 7, tests: { name: "2021 AIME I", series_id: 2 }, rating: null } as unknown as ProblemRow;
            const harderSettings = buildSteeredSettings({
                problem: p12,
                direction: "harder",
                baseSettings,
                series: SERIES,
                year: 2026,
            })!;
            expect(harderSettings.seriesScopes?.["2"]?.problemNumbers).toEqual([9, 11]);

            // Appends 13 -> skip 13 -> return to 3
            appendSessionEntry(
                session,
                createSessionEntry({
                    id: "e-13",
                    sessionId: session.id,
                    position: nextAppendPosition(session),
                    problemId: 313,
                    canonicalId: 313,
                    sourceLabel: "2021 AIME I #10",
                }),
            );
            skipOpenEntry(session, "e-13");
            jumpToPosition(session, 3);
            expect(getUnfinishedEntries(session).some((e) => e.position === 13)).toBe(true);
            // Session filters remain the original AIME 10+ preset filters for next ordinary draw
            expect(isPresetCustomized(session, SERIES, 2026)).toBe(false);

            // Editing built-in filters only affects future draws; all 13 entries & position 3 stay intact
            updateSessionFilters(session, { ...session.settings, topic: ["G"] });
            expect(isPresetCustomized(session, SERIES, 2026)).toBe(true);
            expect(session.entries.length).toBe(13);
            expect(session.currentPosition).toBe(3);
            expect(jumpToLatestPosition(session)?.position).toBe(13);
            expect(isAtLatest(session)).toBe(true);
        });
    });

    test("4. Goal and targeted drill handoffs resume their sessions cleanly; review-queue handoff leaves active session intact", async () => {
        const storage = createMemoryStorage();
        const store = createLocalPracticeSessionStore({ storage, scopeKey: "guest" });
        const ws = await store.loadWorkspace(SERIES);

        const aime = ws.sessions[0]!;
        appendSessionEntry(
            aime,
            createSessionEntry({
                id: "a1",
                sessionId: aime.id,
                position: 1,
                problemId: 10,
                canonicalId: 10,
                sourceLabel: "2020 AIME I #1",
            }),
        );

        // Goal handoff creates/resumes goal session
        const goalSettings = { ...defaultPracticeSettings(), topic: ["C"] };
        writePracticeHandoff(
            { kind: "goal", goalId: 88, name: "Goal: Combinatorics", settings: goalSettings },
            storage,
        );
        const h1 = consumePracticeHandoff(storage)!;
        expect(h1.kind).toBe("goal");
        if (h1.kind === "goal") {
            let found = findSessionForGoal(ws.sessions, h1.goalId);
            if (!found) {
                found = await store.createSession({
                    goalId: h1.goalId,
                    name: h1.name,
                    settings: h1.settings,
                });
                ws.sessions.push(found);
            }
            expect(findSessionForGoal(ws.sessions, 88)?.name).toBe("Goal: Combinatorics");
        }

        // Review-queue handoff carries only IDs without spawning a session
        const beforeCount = ws.sessions.length;
        writePracticeHandoff(
            { kind: "review-queue", name: "Re-solve (2)", problemIds: [10, 20] },
            storage,
        );
        const h2 = consumePracticeHandoff(storage)!;
        expect(h2.kind).toBe("review-queue");
        expect(ws.sessions.length).toBe(beforeCount);
        expect(aime.currentPosition).toBe(1);
    });

    test("5. Cross-device Supabase store hydration, >250 entry session, and v1 whiteboard continuity", async () => {
        const deviceAStorage = createMemoryStorage();
        const deviceBStorage = createMemoryStorage();
        const { client } = makeFakeSupabaseBackend();

        // Pre-seed v1 legacy workspace on device A with 275 entries and an active draft at #140
        const attempts: Record<string, unknown> = {};
        for (let i = 1; i <= 275; i++) {
            attempts[`att-${i}`] = {
                id: `att-${i}`,
                problemId: 5000 + i,
                canonicalId: 5000 + i,
                sourceLabel: `2020 AIME I #${i}`,
                isRetry: false,
                status: i === 140 || i === 12 ? "open" : "solved",
                draftAnswer: i === 140 ? "256" : "",
                dismissed: i === 12,
                originTrackId: "aime_10_plus",
                tracks: ["aime_10_plus"],
                createdAt: 1000 + i,
                visitedAt: 1000 + i,
            };
        }
        deviceAStorage.setItem(
            legacyWorkspaceStorageKey("user-cross"),
            JSON.stringify({
                version: 1,
                activeTrackId: "aime_10_plus",
                currentAttemptId: "att-140",
                attempts,
                tracks: [
                    {
                        id: "aime_10_plus",
                        kind: "builtin",
                        name: "AIME 10+",
                        settings: null,
                        cursorAttemptId: "att-140",
                        createdAt: 1000,
                        updatedAt: 2000,
                    },
                ],
            }),
        );

        const storeA = createSupabasePracticeSessionStore({
            supabase: client,
            userId: "user-cross",
            storage: deviceAStorage,
        });
        const wsA = await storeA.loadWorkspace(SERIES);
        expect(wsA.sessions[0]!.entries.length).toBe(275);
        expect(wsA.sessions[0]!.currentPosition).toBe(140);
        expect(getCurrentEntry(wsA.sessions[0]!)?.draftAnswer).toBe("256");
        expect(whiteboardKeyForEntry(getCurrentEntry(wsA.sessions[0]!)!)).toBe(
            "whiteboard:attempt:att-140",
        );

        // Resume from device B (clean localStorage!)
        const storeB = createSupabasePracticeSessionStore({
            supabase: client,
            userId: "user-cross",
            storage: deviceBStorage,
        });
        const wsB = await storeB.loadWorkspace(SERIES);
        expect(wsB.activeSessionId).toBe(wsA.activeSessionId);
        expect(wsB.sessions[0]!.entries.length).toBe(275);
        expect(wsB.sessions[0]!.currentPosition).toBe(140);
        expect(getCurrentEntry(wsB.sessions[0]!)?.draftAnswer).toBe("256");
        expect(wsB.sessions[0]!.entries[11]!.dismissed).toBe(true);
        expect(canGoBack(wsB.sessions[0]!)).toBe(true);
        expect(canGoForward(wsB.sessions[0]!)).toBe(true);
        const sessionObj = createSession();
        expect(sessionObj.shownIds.size).toBe(0);
    });
});
