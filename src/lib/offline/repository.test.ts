import { beforeEach, describe, expect, test } from "bun:test";
import { defaultPracticeSettings } from "#lib/trainer.js";
import {
    GEOMETRY_SCOPE,
    OVERLAP_SCOPE,
    buildFixturePackage,
    fixtureSession,
    fixtureUuid,
    geometryFixtureProblems,
    installFixturePackage,
    overlappingFixtureProblems,
    type FixturePackage,
} from "./fixtures";
import { createMemoryMediaStore } from "./media";
import { createMemoryStorage } from "./memory";
import { OfflinePackageInconsistent, OfflineRepository, OfflineUserMismatch } from "./repository";
import { OFFLINE_SCHEMA_VERSION, STORE, type PackageRecord } from "./schema";
import type { OfflineSyncResponse, PracticeQuery } from "./types";

const USER = fixtureUuid("user-a");
const OTHER_USER = fixtureUuid("user-b");

let storage: ReturnType<typeof createMemoryStorage>;
let repository: OfflineRepository;
let ids = 0;

function makeRepository() {
    storage = createMemoryStorage();
    ids = 0;
    return new OfflineRepository({
        storage,
        media: createMemoryMediaStore(),
        now: () => new Date("2026-08-13T12:00:00.000Z"),
        newId: () => fixtureUuid(`id-${(ids += 1)}`),
    });
}

async function geometryPackage(overrides = {}): Promise<FixturePackage> {
    return buildFixturePackage({
        userId: USER,
        scope: GEOMETRY_SCOPE,
        problems: geometryFixtureProblems(),
        pageSize: 2,
        ...overrides,
    });
}

function practiceQuery(overrides: Partial<PracticeQuery> = {}): PracticeQuery {
    return {
        version: 2,
        intent: "practice",
        userId: USER,
        packageIds: [],
        filters: {
            topic: [],
            seriesIds: [],
            seriesScopes: {},
            ratingBand: null,
            verifiedOnly: false,
            computational: null,
            answerAvailability: "with",
            solutionAvailability: "any",
            timesSeen: null,
            timesReviewed: null,
            timesCorrect: null,
            timesSkipped: null,
            lastSubmissionCutoff: null,
            lastSubmissionWindow: "outside",
            lastOutcome: "any",
        },
        excludeCanonicalIds: [],
        order: { kind: "seeded-random", seed: "s", ratingCenter: null },
        limit: 10,
        ...overrides,
    };
}

beforeEach(() => {
    repository = makeRepository();
});

describe("staged installation and account isolation", () => {
    test("commits multi-page packages with workspace snapshot and debriefs", async () => {
        const seededSession = fixtureSession(USER, 42);
        const fixture = await geometryPackage({
            workspace: {
                activeSessionId: 42,
                sessions: [seededSession],
                entries: [],
            },
            problems: geometryFixtureProblems().map((p, i) =>
                i === 0
                    ? {
                          ...p,
                          debrief: {
                              user_id: USER,
                              problem_id: p.canonicalId,
                              bottleneck: "missed_insight" as const,
                              takeaway: "Use power of a point",
                              requeue_after: "2026-08-18T00:00:00.000Z",
                              requeue_reason: "missed" as const,
                              bookmarked: true,
                              last_debriefed_at: "2026-08-13T00:00:00.000Z",
                              created_at: "2026-08-13T00:00:00.000Z",
                              updated_at: "2026-08-13T00:00:00.000Z",
                          },
                      }
                    : p,
            ),
        });
        await installFixturePackage(repository, fixture, USER);

        const manifests = await repository.listPackages(USER);
        expect(manifests).toHaveLength(1);
        expect(manifests[0]!.state).toBe("ready");
        expect(manifests[0]!.schemaVersion).toBe(OFFLINE_SCHEMA_VERSION);

        const ws = await repository.getWorkspace(USER);
        expect(ws.activeSessionId).toBe(42);
        expect(ws.sessions.map((s) => s.sessionId)).toEqual([42]);

        const debriefs = await repository.listDebriefs(USER);
        expect(debriefs).toHaveLength(1);
        expect(debriefs[0]!.bookmarked).toBe(true);
        expect(debriefs[0]!.takeaway).toBe("Use power of a point");
    });

    test("marks pre-v2 (older schemaVersion) packages incompatible", async () => {
        const fixture = await geometryPackage();
        await installFixturePackage(repository, fixture, USER);

        await storage.transaction([STORE.packages], "readwrite", async (tx) => {
            const rec = await tx.get<PackageRecord>(STORE.packages, [USER, fixture.created.packageId]);
            await tx.put(STORE.packages, { ...rec!, schemaVersion: 3 });
        });

        const manifests = await repository.listPackages(USER);
        expect(manifests[0]!.state).toBe("incompatible");
    });

    test("rejects reads for a non-active user", async () => {
        const fixture = await geometryPackage();
        await installFixturePackage(repository, fixture, USER);
        await repository.setActiveUser(OTHER_USER);
        await expect(repository.listPackages(USER)).rejects.toThrow(OfflineUserMismatch);
    });

    test("rejects tampered checksum during staging", async () => {
        const fixture = await geometryPackage();
        await repository.setActiveUser(USER);
        await repository.beginPackage(fixture.created);
        const bad = structuredClone(fixture.pages[0]!);
        bad.checksum = "tampered";
        await expect(repository.stagePackagePage(bad)).rejects.toThrow(OfflinePackageInconsistent);
    });
});

describe("Practice v2 workspace and Review v1 debriefs offline", () => {
    test("creates Practice v2 sessions, appends/updates entries, and enqueues v2 outbox ops", async () => {
        const fixture = await geometryPackage();
        await installFixturePackage(repository, fixture, USER);

        const session = await repository.createPracticeSession(USER, {
            presetKey: "core_mix",
            name: "For You",
            settings: defaultPracticeSettings(),
        });
        expect(session.sessionId).toBe(-1);
        expect(session.clientSessionId).toBeDefined();

        // Duplicate preset reuses the active session.
        const reused = await repository.createPracticeSession(USER, {
            presetKey: "core_mix",
            name: "For You",
            settings: defaultPracticeSettings(),
        });
        expect(reused.sessionId).toBe(session.sessionId);

        await repository.setActiveSession(USER, session.sessionId);
        const entry = await repository.appendSessionEntry(USER, session.sessionId, {
            position: 1,
            problemId: 101,
            canonicalId: 101,
            sourceLabel: "2024 AMC 10A #4",
            clientKey: "entry-101",
            createdAt: "2026-08-13T12:00:00.000Z",
        });

        const sub = await repository.recordSubmission({
            userId: USER,
            packageId: fixture.created.packageId,
            checkoutId: fixture.created.checkoutId,
            sessionId: session.sessionId,
            canonicalId: 101,
            selectedChoice: 0,
            answer: null,
            isCorrect: true,
            skipped: false,
            flagged: false,
            elapsedMs: 12_000,
            triesUsed: 0,
            hintsUsed: 0,
            targetMs: 180_000,
            source: "practice",
        });

        await repository.updateSessionEntry(USER, entry.entryId, {
            status: "solved",
            selectedChoice: 0,
            elapsedMs: 12_000,
            submissionClientKey: sub.clientKey,
            completedAt: "2026-08-13T12:00:12.000Z",
        });

        const pending = await repository.pendingOperations(USER, 50);
        expect(pending.map((op) => op.type)).toEqual([
            "session-upsert",
            "active-session",
            "submission",
            "session-entry-upsert",
        ]);
        const entryOp = pending.find((op) => op.type === "session-entry-upsert");
        expect(entryOp?.type === "session-entry-upsert" && entryOp.payload.submissionClientKey).toBe(sub.clientKey);

        // New-mode history query immediately sees the local submission via overlay.
        const unseen = await repository.queryProblems(
            practiceQuery({
                filters: { ...practiceQuery().filters, timesSeen: [0, 0] },
            }),
        );
        expect(unseen.status).toBe("ok");
        if (unseen.status === "ok") {
            expect(unseen.problems.map((p) => p.canonicalId)).not.toContain(101);
        }
    });

    test("supports Review v1 bookmarks, schedule, notes, and graduation offline with coalescing", async () => {
        const fixture = await geometryPackage();
        await installFixturePackage(repository, fixture, USER);

        const bookmarked = await repository.setBookmark(USER, 101, true);
        expect(bookmarked.bookmarked).toBe(true);

        const scheduled = await repository.scheduleRetry(USER, 101, "2026-08-18T12:00:00.000Z", "missed");
        expect(scheduled.requeue_reason).toBe("missed");
        expect(scheduled.bookmarked).toBe(true);

        const noted = await repository.saveDebriefNotes(USER, 101, {
            bottleneck: "algebra_slip",
            takeaway: "Watch signs",
        });
        expect(noted.bottleneck).toBe("algebra_slip");
        expect(noted.takeaway).toBe("Watch signs");
        expect(noted.requeue_reason).toBe("missed");

        // Coalescing schedule + graduate keeps 3 ops total (bookmark, schedule/graduate, notes).
        const graduated = await repository.graduateProblem(USER, 101);
        expect(graduated).toBe(true);
        expect((await repository.getDebrief(USER, 101))?.requeue_after).toBeNull();
        expect(await repository.graduateProblem(USER, 101)).toBe(false);

        const pending = await repository.pendingOperations(USER, 50);
        expect(pending).toHaveLength(3);
        expect(pending.every((op) => op.type === "debrief")).toBe(true);
    });

    test("acknowledgeSync replaces frozen base, applies session mappings, and clears acknowledged ops", async () => {
        const fixture = await geometryPackage();
        await installFixturePackage(repository, fixture, USER);

        const session = await repository.createPracticeSession(USER, {
            name: "Offline v2 session",
            settings: defaultPracticeSettings(),
        });
        const sub = await repository.recordSubmission({
            userId: USER,
            packageId: fixture.created.packageId,
            checkoutId: fixture.created.checkoutId,
            sessionId: session.sessionId,
            canonicalId: 101,
            selectedChoice: 0,
            answer: null,
            isCorrect: true,
            skipped: false,
            flagged: false,
            elapsedMs: 5000,
            triesUsed: 0,
            hintsUsed: 0,
            targetMs: null,
            source: "practice",
        });
        await repository.setBookmark(USER, 101, true);

        const batches = await repository.pendingSyncBatches(USER, 50);
        expect(batches).toHaveLength(1);
        const opIds = batches[0]!.operations.map((o) => o.id);

        const response: OfflineSyncResponse = {
            version: 2,
            status: "applied",
            checkoutId: fixture.created.checkoutId,
            acknowledgedOperationIds: opIds,
            submissions: [
                {
                    clientKey: sub.clientKey,
                    submissionId: 999,
                    createdAt: "2026-08-13T12:05:00.000Z",
                    occurredAt: "2026-08-13T12:00:00.000Z",
                },
            ],
            sessionMappings: [{ clientSessionId: session.clientSessionId!, serverSessionId: 500 }],
            overlaps: [],
            authoritative: {
                playerRating: { rating: 1215, rd: 75, matches: 13, last_match_at: "2026-08-13T12:05:00.000Z" },
                personalStates: [
                    {
                        userId: USER,
                        canonicalId: 101,
                        progress: {
                            times_seen: 1,
                            times_correct: 1,
                            times_reviewed: 1,
                            times_skipped: 0,
                            last_correct: true,
                            last_reviewed_at: "2026-08-13T12:05:00.000Z",
                            last_submission_at: "2026-08-13T12:05:00.000Z",
                            solved: true,
                        },
                    },
                ],
                debriefs: [
                    {
                        user_id: USER,
                        problem_id: 101,
                        bottleneck: null,
                        takeaway: null,
                        requeue_after: null,
                        requeue_reason: null,
                        bookmarked: true,
                        last_debriefed_at: null,
                        created_at: "2026-08-13T12:05:00.000Z",
                        updated_at: "2026-08-13T12:05:00.000Z",
                    },
                ],
                problemRatings: [{ canonicalId: 101, rating: 1095, rd: 58, attempts: 41 }],
                workspace: {
                    activeSessionId: 500,
                    sessions: [fixtureSession(USER, 500)],
                    entries: [],
                },
            },
            syncedAt: "2026-08-13T12:05:00.000Z",
        };

        await repository.acknowledgeSync(response);

        expect(await repository.pendingOperations(USER, 50)).toHaveLength(0);
        expect((await repository.getPlayerRating(USER))?.rating).toBe(1215);
        expect((await repository.getDebrief(USER, 101))?.bookmarked).toBe(true);
        const ref = await repository.getSessionRef(USER, session.sessionId);
        expect(ref?.serverSessionId).toBe(500);
    });

    test("union query merges placements across overlapping packages", async () => {
        const g = await geometryPackage();
        const o = await buildFixturePackage({
            userId: USER,
            packageId: fixtureUuid("pkg-overlap"),
            checkoutId: fixtureUuid("chk-overlap"),
            requestId: fixtureUuid("req-overlap"),
            packageRevision: fixtureUuid("rev-overlap"),
            scope: OVERLAP_SCOPE,
            problems: overlappingFixtureProblems(),
        });
        await installFixturePackage(repository, g, USER);
        await installFixturePackage(repository, o, USER);

        const res = await repository.queryProblems(practiceQuery({ filters: { ...practiceQuery().filters, topic: ["A"] } }));
        expect(res.status).toBe("ok");
        if (res.status === "ok") {
            expect(res.problems.map((p) => p.canonicalId)).toEqual([201]);
        }
    });
});
