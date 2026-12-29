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
import { createMemoryStorage } from "#lib/offline/memory.js";
import { OfflineRepository } from "#lib/offline/repository.js";
import { createSession, defaultPracticeSettings } from "#lib/trainer.js";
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
    test("exposes full Practice v2 + Review v1 capabilities while keeping online-only features disabled", () => {
        expect(OFFLINE_TRAINER_CAPABILITIES.settings).toBe(true);
        expect(OFFLINE_TRAINER_CAPABILITIES.review).toBe(true);
        expect(OFFLINE_TRAINER_CAPABILITIES.adaptive).toBe(true);
        expect(OFFLINE_TRAINER_CAPABILITIES.formats.practice).toBe(true);
        expect(OFFLINE_TRAINER_CAPABILITIES.formats.test).toBe(false);
        expect(OFFLINE_TRAINER_CAPABILITIES.coach).toBe(false);
        expect(OFFLINE_TRAINER_CAPABILITIES.problemReports).toBe(false);
        expect(GUEST_TRAINER_CAPABILITIES.review).toBe(false);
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

        // Mock tests stay online-only.
        await expect(source.getTestProblems(1)).rejects.toThrow(/offline/i);
    });
});
