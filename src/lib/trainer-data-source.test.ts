import { describe, expect, test } from "bun:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import {
    GEOMETRY_SCOPE,
    OVERLAP_SCOPE,
    buildFixturePackage,
    fixtureUuid,
    geometryFixtureProblems,
    installFixturePackage,
    overlappingFixtureProblems,
} from "#lib/offline/fixtures.js";
import { GUEST_OFFLINE_USER_ID } from "#lib/offline/limits.js";
import { createMemoryStorage } from "#lib/offline/memory.js";
import { OfflineRepository } from "#lib/offline/repository.js";
import { createSession, defaultPracticeSettings, defaultTestSettings } from "#lib/trainer.js";
import {
    createDownloadedTrainerDataSource,
    createOnlineTrainerDataSource,
    GUEST_TRAINER_CAPABILITIES,
    OFFLINE_TRAINER_CAPABILITIES,
} from "#lib/trainer-data-source.js";

const USER = "00000000-0000-4000-8000-0000000000aa";

for (const sessionParam of ["root", "42"]) {
    test(`a signed-out session link (${sessionParam}) serves a public problem`, async () => {
        const supabase = createClient<Database>("https://catalog.test", "guest-key", {
            auth: { persistSession: false },
            global: {
                fetch: async (input, init) => {
                    const request = new Request(input, init);
                    const url = new URL(request.url);
                    if (
                        url.pathname !== "/rest/v1/problems" ||
                        url.searchParams.get("select")?.includes("problem_progress")
                    ) {
                        return new Response(null, { status: 401 });
                    }
                    if (request.method === "HEAD") {
                        return new Response(null, { headers: { "Content-Range": "0-0/1" } });
                    }
                    return Response.json([
                        {
                            id: 17,
                            statement: "What is 6 × 7?",
                            choices: ["42"],
                            answer_status: "known",
                            answer_index: 0,
                        },
                    ]);
                },
            },
        });
        const source = createOnlineTrainerDataSource({ supabase, userId: null, sessionParam });

        expect(await source.loadSession()).toBeNull();
        const result = await source.queryProblems({
            settings: defaultPracticeSettings(),
            session: createSession(),
            ratingCenter: null,
        });
        expect(result.problem?.id).toBe(17);
        expect(result.progress).toBeNull();

        const loaded = await source.getProblem(17);
        expect(loaded?.problem.id).toBe(17);
        expect(loaded?.progress).toBeNull();
    });
}

describe("offline v2 trainer data source", () => {
    test("exposes full Practice v2 + Review v1 + Tests capabilities while keeping online-only features disabled", () => {
        expect(OFFLINE_TRAINER_CAPABILITIES.settings).toBe(true);
        expect(OFFLINE_TRAINER_CAPABILITIES.review).toBe(true);
        expect(OFFLINE_TRAINER_CAPABILITIES.adaptive).toBe(true);
        expect(OFFLINE_TRAINER_CAPABILITIES.formats.practice).toBe(true);
        expect(OFFLINE_TRAINER_CAPABILITIES.formats.test).toBe(true);
        expect(OFFLINE_TRAINER_CAPABILITIES.coach).toBe(false);
        expect(OFFLINE_TRAINER_CAPABILITIES.problemReports).toBe(false);
        expect(GUEST_TRAINER_CAPABILITIES.review).toBe(false);
        expect(GUEST_TRAINER_CAPABILITIES.formats.test).toBe(true);
    });

    test("draws across union of downloaded packages, supports Practice v2 session store, and persists Review v1 debriefs", async () => {
        const repository = new OfflineRepository({ storage: createMemoryStorage() });
        const geometry = await buildFixturePackage({
            userId: USER,
            scope: GEOMETRY_SCOPE,
            problems: geometryFixtureProblems(),
        });
        const overlap = await buildFixturePackage({
            userId: USER,
            packageId: fixtureUuid("pkg-overlap"),
            checkoutId: fixtureUuid("chk-overlap"),
            requestId: fixtureUuid("req-overlap"),
            packageRevision: fixtureUuid("rev-overlap"),
            scope: OVERLAP_SCOPE,
            problems: overlappingFixtureProblems(),
        });
        await installFixturePackage(repository, geometry, USER);
        await installFixturePackage(repository, overlap, USER);

        const manifests = await repository.listPackages(USER);
        const source = createDownloadedTrainerDataSource({ repository, manifests });

        // Practice v2 session store works end-to-end offline.
        const store = source.createSessionStore!();
        const series = await source.getSeriesOptions();
        const ws = await store.loadWorkspace(series);
        expect(ws.sessions.length).toBeGreaterThanOrEqual(1);
        expect(ws.activeSessionId).not.toBeNull();

        // Can draw from Algebra package in the union.
        const drawn = await source.queryProblems({
            settings: { ...defaultPracticeSettings(), topic: ["A"], adaptive: false },
            session: createSession(),
            ratingCenter: null,
        });
        expect(drawn.problem?.id).toBe(201);

        // Submissions carry hintsUsed, targetMs, and return clientKey.
        const recorded = await source.recordSubmission({
            problemId: 201,
            selectedChoice: null,
            answer: "3",
            isCorrect: true,
            skipped: false,
            flagged: false,
            elapsedMs: 15_000,
            source: "practice",
            sessionId: Number(ws.activeSessionId),
            triesUsed: 0,
            hintsUsed: 1,
            targetMs: 120_000,
        });
        expect(recorded.operationId).toBeTruthy();
        expect(recorded.clientKey).toBeTruthy();

        // Review v1 bookmarks, schedule, notes, and graduation work offline.
        const bookmarked = await source.setBookmark!(201, true);
        expect(bookmarked.bookmarked).toBe(true);
        expect(await source.getBookmarkedProblemIds!()).toContain(201);

        const scheduled = await source.scheduleRetry!(201, "hinted", 5);
        expect(scheduled.requeue_reason).toBe("hinted");

        const noted = await source.saveDebriefNotes!(201, {
            bottleneck: "missed_insight",
            takeaway: "Isolate x directly",
        });
        expect(noted.takeaway).toBe("Isolate x directly");

        const graduated = await source.graduateProblem!(201);
        expect(graduated).toBe(true);
        expect((await source.getDebrief!(201))?.requeue_after).toBeNull();

        // getProblemsByIds hydrates offline review queue / bookmarks cleanly.
        const hydrated = await source.getProblemsByIds([101, 201]);
        expect(hydrated.map((p) => p.id)).toEqual([101, 201]);

        // Downloaded test problems are available offline in problem-number order.
        const downloadedTests = await repository.listDownloadedTests(USER);
        expect(downloadedTests.length).toBeGreaterThan(0);
        const testId = downloadedTests[0]!.testId;
        const testProblems = await source.getTestProblems(testId);
        expect(testProblems.length).toBeGreaterThan(0);
    });

    test("supports offline tests with explicit-only sync and keeps test sessions out of Practice v2 workspace", async () => {
        const repository = new OfflineRepository({ storage: createMemoryStorage() });
        const pkg = await buildFixturePackage({
            userId: USER,
            scope: { ...GEOMETRY_SCOPE, testIds: [501] },
            problems: geometryFixtureProblems(),
        });
        await installFixturePackage(repository, pkg, USER);

        const manifests = await repository.listPackages(USER);
        const downloadedTests = await repository.listDownloadedTests(USER);
        const paper501 = downloadedTests.find((t) => t.testId === 501);
        expect(paper501).toBeTruthy();
        expect(paper501?.isCompletePaper).toBe(true);

        const created = await repository.createTestSession(USER, {
            name: "Offline Mock 501",
            settings: defaultTestSettings(501, 4500),
            packageId: manifests[0]!.packageId,
        });
        expect(created.sessionId).toBeLessThan(0);
        expect(created.testSyncState).toBe("local");

        // Local test sessions do NOT pollute Practice v2 workspace or auto-sync outbox.
        const ws = await repository.getWorkspace(USER);
        expect(ws.sessions.some((s) => s.sessionId === created.sessionId)).toBe(false);
        expect(await repository.pendingSyncBatches(USER, 100)).toHaveLength(0);

        // Grading saves locally without enqueuing auto-sync outbox ops.
        const testSource = createDownloadedTrainerDataSource({
            repository,
            manifests,
            sessionId: created.sessionId,
        });
        await testSource.recordTestSubmissions([
            {
                problemId: 101,
                selectedChoice: 0,
                answer: null,
                isCorrect: true,
                skipped: false,
                flagged: false,
                elapsedMs: 12_000,
                triesUsed: 0,
                hintsUsed: 0,
                targetMs: 180_000,
            },
        ]);
        expect(await repository.pendingSyncBatches(USER, 100)).toHaveLength(0);
        expect(await testSource.getTestSyncState!()).toBe("local");
        const history = await testSource.getSessionHistory();
        expect(history).toHaveLength(1);
        expect(history[0]?.isCorrect).toBe(true);
        expect(history[0]?.source).toBe("test");

        // Explicit sync enqueues session-upsert + dependent test submission ops.
        const { queuedOperations } = await repository.enqueueTestSessionSync(USER, created.sessionId);
        expect(queuedOperations).toBe(2);
        const batches = await repository.pendingSyncBatches(USER, 100);
        expect(batches).toHaveLength(1);
        const ops = batches[0]!.operations;
        expect(ops.map((o) => o.type)).toEqual(["session-upsert", "submission"]);
        expect(ops[1]!.type === "submission" && ops[1]!.payload.source).toBe("test");
        expect(ops[1]!.dependsOn).toEqual([ops[0]!.id]);

        // Partial ack (only session-upsert) maps serverSessionId without prematurely marking synced.
        await repository.acknowledgeSync({
            version: 2,
            status: "applied",
            checkoutId: batches[0]!.checkoutId,
            acknowledgedOperationIds: [ops[0]!.id],
            submissions: [],
            sessionMappings: [{ clientSessionId: created.clientSessionId!, serverSessionId: 999 }],
            overlaps: [],
            authoritative: {
                playerRating: null,
                personalStates: [],
                debriefs: [],
                problemRatings: [],
                workspace: { activeSessionId: null, sessions: [], entries: [] },
            },
            syncedAt: new Date().toISOString(),
        });
        expect(await testSource.getTestSyncState!()).toBe("queued");

        // Acknowledging the remaining submission op marks the test session synced
        // while preserving local test results for offline review.
        await repository.acknowledgeSync({
            version: 2,
            status: "applied",
            checkoutId: batches[0]!.checkoutId,
            acknowledgedOperationIds: [ops[1]!.id],
            submissions: [],
            sessionMappings: [],
            overlaps: [],
            authoritative: {
                playerRating: null,
                personalStates: [],
                debriefs: [],
                problemRatings: [],
                workspace: { activeSessionId: null, sessions: [], entries: [] },
            },
            syncedAt: new Date().toISOString(),
        });
        expect(await testSource.getTestSyncState!()).toBe("synced");
        const refreshed = await repository.getSession(USER, created.sessionId);
        expect(refreshed?.serverSessionId).toBe(999);
        const postSyncHistory = await testSource.getSessionHistory();
        expect(postSyncHistory).toHaveLength(1);
        expect(postSyncHistory[0]?.isCorrect).toBe(true);
    });

    test("guest offline packages stay isolated and do not trigger owner-mismatch when a real account signs in", async () => {
        const repository = new OfflineRepository({ storage: createMemoryStorage() });
        expect(await repository.ensureGuestUser()).toBe("ready");
        const guestPkg = await buildFixturePackage({
            userId: GUEST_OFFLINE_USER_ID,
            packageId: fixtureUuid("guest-pkg"),
            checkoutId: fixtureUuid("guest-chk"),
            requestId: fixtureUuid("guest-req"),
            packageRevision: fixtureUuid("guest-rev"),
            scope: { ...GEOMETRY_SCOPE, testIds: [501] },
            problems: geometryFixtureProblems(),
        });
        await installFixturePackage(repository, guestPkg, GUEST_OFFLINE_USER_ID);
        expect(await repository.listPackages(GUEST_OFFLINE_USER_ID)).toHaveLength(1);

        // Guest offline practice/debrief actions never write to the sync outbox.
        const guestPractice = await repository.createPracticeSession(GUEST_OFFLINE_USER_ID, {
            name: "Guest offline practice",
            settings: defaultPracticeSettings(),
        });
        await repository.recordSubmission({
            userId: GUEST_OFFLINE_USER_ID,
            packageId: guestPkg.created.packageId,
            checkoutId: guestPkg.created.checkoutId,
            sessionId: guestPractice.sessionId,
            canonicalId: 101,
            selectedChoice: 0,
            answer: null,
            isCorrect: true,
            skipped: false,
            flagged: false,
            elapsedMs: 5_000,
            triesUsed: 0,
            hintsUsed: 0,
            targetMs: null,
            source: "practice",
        });
        const guestManifestsAfter = await repository.listPackages(GUEST_OFFLINE_USER_ID);
        expect(guestManifestsAfter[0]!.pendingOperations).toBe(0);
        expect(await repository.pendingSyncBatches(GUEST_OFFLINE_USER_ID, 100)).toHaveLength(0);

        // Guest tests cannot be explicitly synced without signing in.
        const guestTest = await repository.createTestSession(GUEST_OFFLINE_USER_ID, {
            name: "Guest offline mock",
            settings: defaultTestSettings(501, 3600),
        });
        await expect(repository.enqueueTestSessionSync(GUEST_OFFLINE_USER_ID, guestTest.sessionId)).rejects.toThrow(
            /Sign in/i,
        );

        // A real account signing in claims the device cleanly without owner-mismatch.
        expect(await repository.claimAccount(USER, "user@example.com")).toBe("claimed");
        expect(await repository.listPackages(USER)).toHaveLength(0);

        // Once a real account owns the device, ensureGuestUser does not clobber it.
        expect(await repository.ensureGuestUser()).toBe("owner-mismatch");
    });
});
