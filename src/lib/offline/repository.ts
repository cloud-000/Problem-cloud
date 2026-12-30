/**
 * The Offline v2 repository: staged package installation, local Practice v2
 * workspace & Review v1 debriefs over snapshot-plus-overlay state, and the
 * typed v2 outbox.
 *
 * Three invariants run through every method:
 * 1. The active offline user is an explicit pointer in `meta`, never inferred.
 * 2. A download is invisible while staging; `commitPackage` promotes atomically.
 * 3. Nothing awaits across an IndexedDB transaction (checksums and media fetch
 *    happen before opening the transaction).
 */

import type { Bottleneck, ProblemDebrief, RequeueReason } from "#lib/debrief.js";
import type { PlayerRating } from "#lib/library.js";
import type { ProblemProgress } from "#lib/progress.js";
import type { PracticeSessionRow } from "#lib/sessions.js";
import type { RawCatalogTag } from "#lib/tags.js";
import type { PracticeSettings } from "#lib/trainer.js";
import { canonicalByteLength, pageChecksum } from "./checksum";
import { newUUID, OfflineClock, offlineClock } from "./clock";
import { countsAgree, parsePackageCreated, parsePackagePage } from "./contracts";
import {
    GUEST_OFFLINE_USER_ID,
    PACKAGE_FRESHNESS_MS,
    PACKAGE_MAX_CANONICALS,
    PACKAGE_MAX_JSON_BYTES,
    PACKAGE_MAX_TOTAL_BYTES,
    PAGE_MAX_DECODED_BYTES,
    PAGE_MAX_PROBLEMS,
    SYNC_MAX_DEPENDENCIES,
} from "./limits";
import { createMemoryMediaStore, rewriteProblemMedia, type OfflineMediaStore } from "./media";
import { effectiveDebrief, effectiveProgress, groupByCanonical, type DebriefOverride } from "./overlay";
import { coverageOf, missingCoverage, runBrowseQuery, runPracticeQuery, type QueryCandidate } from "./query";
import {
    META,
    OFFLINE_SCHEMA_VERSION,
    STORE,
    type AssetRecord,
    type DebriefOverrideAxis,
    type DebriefOverrideRecord,
    type DebriefRecord,
    type MembershipRecord,
    type MetaRecord,
    type PackageRecord,
    type PersonalStateRecord,
    type PlacementRecord,
    type ProblemRecord,
    type RatingRecord,
    type SessionEntryRecord,
    type SessionRecord,
    type StagedDebriefRecord,
    type StagedPersonalStateRecord,
    type StagedRatingRecord,
    type StagingRecord,
} from "./schema";
import type { OfflineStorage, OfflineTx } from "./storage";
import type {
    BrowseQuery,
    BrowseQueryResult,
    LocalSubmission,
    OfflineCommitPackageInput,
    OfflineDebriefPayload,
    OfflineDownloadedTestSummary,
    OfflineOperation,
    OfflinePackageCreated,
    OfflinePackageInstaller,
    OfflinePackageManifest,
    OfflinePackagePage,
    OfflinePersonalState,
    OfflinePracticeProblem,
    OfflineSessionRef,
    OfflineSubmissionInput,
    OfflineSyncResponse,
    OfflineTestContextBlock,
    OfflineWorkspaceSnapshot,
    PracticeQuery,
    PracticeQueryResult,
    PracticeSessionEntryRow,
    UUID,
} from "./types";

/** A package that contradicts itself. Never recoverable by retrying the page. */
export class OfflinePackageInconsistent extends Error {
    constructor(detail: string) {
        super(`The offline package is inconsistent: ${detail}`);
        this.name = "OfflinePackageInconsistent";
    }
}

/** A read or write aimed at a user who is not the active offline user. */
export class OfflineUserMismatch extends Error {
    constructor(expected: string | null, got: string) {
        super(
            expected
                ? `Offline data for ${got} is not available while ${expected} is the active user`
                : `No offline user is active, so data for ${got} cannot be opened`,
        );
        this.name = "OfflineUserMismatch";
    }
}

/** A download that exceeds a product limit. Never sampled — always refused. */
export class OfflinePackageTooLarge extends Error {
    constructor(detail: string) {
        super(`This download is too large: ${detail}`);
        this.name = "OfflinePackageTooLarge";
    }
}

export type OfflineRepositoryOptions = {
    storage: OfflineStorage;
    media?: OfflineMediaStore;
    clock?: OfflineClock;
    now?: () => Date;
    newId?: () => string;
};

type Loaded = {
    packages: PackageRecord[];
    candidates: QueryCandidate[];
};

export type OfflineWorkspaceState = {
    activeSessionId: number | null;
    sessions: SessionRecord[];
    entries: SessionEntryRecord[];
};

export class OfflineRepository implements OfflinePackageInstaller {
    readonly #storage: OfflineStorage;
    readonly #media: OfflineMediaStore;
    readonly #clock: OfflineClock;
    readonly #now: () => Date;
    readonly #newId: () => string;

    constructor(options: OfflineRepositoryOptions) {
        this.#storage = options.storage;
        this.#media = options.media ?? createMemoryMediaStore();
        this.#clock = options.clock ?? offlineClock;
        this.#now = options.now ?? (() => new Date());
        this.#newId = options.newId ?? newUUID;
    }

    // --- Active user ---------------------------------------------------------

    async setActiveUser(userId: UUID | null, label: string | null = null): Promise<void> {
        await this.#storage.transaction([STORE.meta], "readwrite", async (tx) => {
            await tx.put(STORE.meta, {
                key: META.activeUser,
                value: userId,
                label,
            } as MetaRecord & { label: string | null });
        });
    }

    async claimAccount(userId: UUID, label: string | null = null): Promise<"claimed" | "current" | "owner-mismatch"> {
        return this.#storage.transaction([STORE.meta], "readwrite", async (tx) => {
            const row = await tx.get<MetaRecord & { label?: string | null }>(STORE.meta, [META.activeUser]);
            const active = (row?.value as UUID | null) ?? null;
            // Guest offline data is strictly partitioned under GUEST_OFFLINE_USER_ID,
            // so a signed-in user claiming the device never hits owner-mismatch against guest data.
            if (active && active !== userId && active !== GUEST_OFFLINE_USER_ID) return "owner-mismatch";
            await tx.put(STORE.meta, {
                key: META.activeUser,
                value: userId,
                label: label ?? (active === userId ? row?.label ?? null : null),
            } as MetaRecord & { label: string | null });
            return active === userId ? "current" : "claimed";
        });
    }

    /**
     * Activate the local-only guest offline namespace when no real signed-in
     * account currently owns the device. Never clobbers a signed-in account's marker.
     */
    async ensureGuestUser(): Promise<"ready" | "owner-mismatch"> {
        return this.#storage.transaction([STORE.meta], "readwrite", async (tx) => {
            const row = await tx.get<MetaRecord & { label?: string | null }>(STORE.meta, [META.activeUser]);
            const active = (row?.value as UUID | null) ?? null;
            if (active && active !== GUEST_OFFLINE_USER_ID) return "owner-mismatch";
            if (active !== GUEST_OFFLINE_USER_ID) {
                await tx.put(STORE.meta, {
                    key: META.activeUser,
                    value: GUEST_OFFLINE_USER_ID,
                    label: "Guest",
                } as MetaRecord & { label: string | null });
            }
            return "ready";
        });
    }

    async getActiveUser(): Promise<UUID | null> {
        return (await this.getAccountMarker())?.userId ?? null;
    }

    async getAccountMarker(): Promise<{ userId: UUID; label: string | null } | null> {
        return this.#storage.transaction([STORE.meta], "readonly", async (tx) => {
            const row = await tx.get<MetaRecord & { label?: string | null }>(STORE.meta, [META.activeUser]);
            const userId = (row?.value as UUID | null) ?? null;
            return userId ? { userId, label: row?.label ?? null } : null;
        });
    }

    async getDeviceId(): Promise<UUID> {
        return this.#storage.transaction([STORE.meta], "readwrite", async (tx) => {
            const existing = await tx.get<MetaRecord>(STORE.meta, [META.deviceId]);
            if (typeof existing?.value === "string") return existing.value;
            const value = this.#newId();
            await tx.put(STORE.meta, { key: META.deviceId, value } satisfies MetaRecord);
            return value;
        });
    }

    async #requireActiveUser(tx: OfflineTx, userId: UUID): Promise<void> {
        const row = await tx.get<MetaRecord>(STORE.meta, [META.activeUser]);
        const active = (row?.value as UUID | null) ?? null;
        if (active !== userId) throw new OfflineUserMismatch(active, userId);
    }

    async #activeUser(tx: OfflineTx): Promise<UUID> {
        const row = await tx.get<MetaRecord>(STORE.meta, [META.activeUser]);
        const active = (row?.value as UUID | null) ?? null;
        if (!active) throw new OfflineUserMismatch(null, "(none)");
        return active;
    }

    // --- Installation --------------------------------------------------------

    async beginPackage(created: OfflinePackageCreated): Promise<void> {
        const parsed = parsePackageCreated(created, "created");
        if (parsed.problemCount > PACKAGE_MAX_CANONICALS) {
            throw new OfflinePackageTooLarge(
                `${parsed.problemCount} problems exceeds the ${PACKAGE_MAX_CANONICALS} limit`,
            );
        }
        if (parsed.estimatedBytes.json > PACKAGE_MAX_JSON_BYTES) {
            throw new OfflinePackageTooLarge(`${parsed.estimatedBytes.json} bytes of JSON exceeds the package limit`);
        }

        await this.#storage.transaction(
            [
                STORE.meta,
                STORE.packages,
                STORE.packageMembership,
                STORE.placements,
                STORE.assets,
                STORE.stagedRatings,
                STORE.stagedPersonalState,
                STORE.stagedDebriefs,
            ],
            "readwrite",
            async (tx) => {
                const userId = await this.#activeUser(tx);
                const existing = await tx.get<PackageRecord>(STORE.packages, [userId, parsed.packageId]);

                if (existing?.staging) {
                    await this.#dropRevision(tx, userId, existing.staging.packageRevision);
                }

                const staging: StagingRecord = {
                    checkoutId: parsed.checkoutId,
                    requestId: parsed.requestId,
                    packageRevision: parsed.packageRevision,
                    contentRevision: parsed.contentRevision,
                    scope: parsed.normalizedScope,
                    personalStateAt: parsed.personalStateAt,
                    downloadedAt: parsed.downloadedAt,
                    baseState: parsed.baseState,
                    problemCount: parsed.problemCount,
                    placementCount: parsed.placementCount,
                    assetCount: parsed.assetCount,
                    byteCount: 0,
                    nextPageIndex: 0,
                    pages: [],
                    complete: parsed.firstCursor === null,
                    staged: {
                        memberships: 0,
                        problems: 0,
                        placements: 0,
                        assets: 0,
                        personalStates: 0,
                        debriefs: 0,
                        ratings: 0,
                    },
                    bytes: 0,
                };

                const record: PackageRecord = existing
                    ? { ...existing, staging }
                    : {
                          userId,
                          packageId: parsed.packageId,
                          state: "staging",
                          activeRevision: null,
                          active: null,
                          staging,
                          schemaVersion: OFFLINE_SCHEMA_VERSION,
                          lastSyncedAt: null,
                      };
                await tx.put(STORE.packages, record);
            },
        );
    }

    async stagePackagePage(page: OfflinePackagePage): Promise<void> {
        const parsed = parsePackagePage(page, "page");
        if (!countsAgree(parsed)) {
            throw new OfflinePackageInconsistent(`page ${parsed.pageIndex} declares counts its records do not match`);
        }
        if (parsed.records.problems.length > PAGE_MAX_PROBLEMS) {
            throw new OfflinePackageTooLarge(
                `page ${parsed.pageIndex} carries ${parsed.records.problems.length} problems`,
            );
        }

        const decodedBytes = canonicalByteLength(parsed.records);
        if (decodedBytes > PAGE_MAX_DECODED_BYTES) {
            throw new OfflinePackageTooLarge(`page ${parsed.pageIndex} is ${decodedBytes} decoded bytes`);
        }
        const checksum = await pageChecksum({
            packageId: parsed.packageId,
            checkoutId: parsed.checkoutId,
            packageRevision: parsed.packageRevision,
            pageIndex: parsed.pageIndex,
            records: parsed.records,
        });
        if (checksum !== parsed.checksum) {
            throw new OfflinePackageInconsistent(`page ${parsed.pageIndex} failed its checksum`);
        }

        const alreadyStaged = await this.#pageAlreadyStaged(parsed, checksum);
        if (alreadyStaged) return;

        const activeUserId = await this.getActiveUser();
        const mediaCheckoutId = activeUserId === GUEST_OFFLINE_USER_ID ? undefined : parsed.checkoutId;
        const staged = await this.#media.stage(parsed.packageRevision, parsed.records.assets, mediaCheckoutId);

        await this.#storage.transaction(
            [
                STORE.meta,
                STORE.packages,
                STORE.packageMembership,
                STORE.problems,
                STORE.placements,
                STORE.assets,
                STORE.stagedRatings,
                STORE.stagedPersonalState,
                STORE.stagedDebriefs,
            ],
            "readwrite",
            async (tx) => {
                const userId = await this.#activeUser(tx);
                const record = await tx.get<PackageRecord>(STORE.packages, [userId, parsed.packageId]);
                const staging = record?.staging;
                if (!record || !staging) {
                    throw new OfflinePackageInconsistent(`no staging revision is open for package ${parsed.packageId}`);
                }
                if (staging.packageRevision !== parsed.packageRevision || staging.checkoutId !== parsed.checkoutId) {
                    throw new OfflinePackageInconsistent(`page ${parsed.pageIndex} belongs to another revision`);
                }

                const previous = staging.pages.find((entry) => entry.pageIndex === parsed.pageIndex);
                if (previous) {
                    if (previous.checksum === checksum) return;
                    throw new OfflinePackageInconsistent(
                        `page ${parsed.pageIndex} arrived twice with different contents`,
                    );
                }
                if (parsed.pageIndex !== staging.nextPageIndex) {
                    throw new OfflinePackageInconsistent(
                        `expected page ${staging.nextPageIndex}, got ${parsed.pageIndex}`,
                    );
                }

                const bytes = staging.bytes + decodedBytes + staged.bytes;
                if (bytes > PACKAGE_MAX_TOTAL_BYTES) {
                    throw new OfflinePackageTooLarge(
                        `staging reached ${bytes} bytes, past the ${PACKAGE_MAX_TOTAL_BYTES} ceiling`,
                    );
                }

                for (const membership of parsed.records.memberships) {
                    if (membership.packageRevision !== parsed.packageRevision) {
                        throw new OfflinePackageInconsistent("a membership record names another revision");
                    }
                    await tx.put(STORE.packageMembership, {
                        userId,
                        packageId: parsed.packageId,
                        packageRevision: parsed.packageRevision,
                        canonicalId: membership.canonicalId,
                    } satisfies MembershipRecord);
                }

                for (const problem of parsed.records.problems) {
                    await tx.put(STORE.problems, {
                        userId,
                        contentRevision: problem.contentRevision,
                        canonicalId: problem.canonicalId,
                        topic: problem.topic ?? "",
                        problem,
                    } satisfies ProblemRecord);
                }

                for (const placement of parsed.records.placements) {
                    await tx.put(STORE.placements, {
                        userId,
                        packageRevision: parsed.packageRevision,
                        placementId: placement.placementId,
                        canonicalId: placement.canonicalId,
                        testId: placement.testId ?? -1,
                        seriesId: placement.series?.id ?? placement.test?.seriesId ?? -1,
                        placement,
                    } satisfies PlacementRecord);
                }

                for (const asset of parsed.records.assets) {
                    await tx.put(STORE.assets, {
                        userId,
                        packageRevision: parsed.packageRevision,
                        key: asset.key,
                        url: asset.url,
                    } satisfies AssetRecord);
                }

                for (const rating of parsed.records.ratings) {
                    await tx.put(STORE.stagedRatings, {
                        userId,
                        packageRevision: parsed.packageRevision,
                        canonicalId: rating.canonicalId,
                        rating: rating.rating,
                        rd: rating.rd,
                        attempts: rating.attempts,
                    } satisfies StagedRatingRecord);
                }

                for (const state of parsed.records.personalStates) {
                    if (state.userId !== userId) {
                        throw new OfflinePackageInconsistent("a personal-state record belongs to another user");
                    }
                    await tx.put(STORE.stagedPersonalState, {
                        ...personalStateRecord(userId, state),
                        packageRevision: parsed.packageRevision,
                    } satisfies StagedPersonalStateRecord);
                }

                for (const debrief of parsed.records.debriefs) {
                    if (debrief.user_id !== userId) {
                        throw new OfflinePackageInconsistent("a debrief record belongs to another user");
                    }
                    await tx.put(STORE.stagedDebriefs, {
                        userId,
                        canonicalId: debrief.problem_id,
                        debrief,
                        packageRevision: parsed.packageRevision,
                    } satisfies StagedDebriefRecord);
                }

                if (parsed.records.testContextBlocks?.length) {
                    const ctxKey = META.testContextBlocks(userId, parsed.packageRevision);
                    const existingCtx = (await tx.get<MetaRecord>(STORE.meta, [ctxKey]))?.value as
                        | OfflineTestContextBlock[]
                        | undefined;
                    const byKey = new Map<string, OfflineTestContextBlock>(
                        (existingCtx ?? []).map((block) => [`${block.testId}:${block.key}`, block]),
                    );
                    for (const block of parsed.records.testContextBlocks) {
                        byKey.set(`${block.testId}:${block.key}`, block);
                    }
                    await tx.put(STORE.meta, {
                        key: ctxKey,
                        value: [...byKey.values()],
                    } satisfies MetaRecord);
                }

                const next: StagingRecord = {
                    ...staging,
                    nextPageIndex: parsed.pageIndex + 1,
                    pages: [...staging.pages, { pageIndex: parsed.pageIndex, checksum }],
                    complete: parsed.nextCursor === null,
                    bytes,
                    staged: {
                        memberships: staging.staged.memberships + parsed.counts.memberships,
                        problems: staging.staged.problems + parsed.counts.problems,
                        placements: staging.staged.placements + parsed.counts.placements,
                        assets: staging.staged.assets + parsed.counts.assets,
                        personalStates: staging.staged.personalStates + parsed.counts.personalStates,
                        debriefs: staging.staged.debriefs + parsed.counts.debriefs,
                        ratings: staging.staged.ratings + parsed.counts.ratings,
                    },
                };
                await tx.put(STORE.packages, { ...record, staging: next });
            },
        );
    }

    async #pageAlreadyStaged(page: OfflinePackagePage, checksum: string): Promise<boolean> {
        return this.#storage.transaction([STORE.meta, STORE.packages], "readonly", async (tx) => {
            const userId = await this.#activeUser(tx);
            const record = await tx.get<PackageRecord>(STORE.packages, [userId, page.packageId]);
            const entry = record?.staging?.pages.find((candidate) => candidate.pageIndex === page.pageIndex);
            if (!entry) return false;
            if (entry.checksum !== checksum) {
                throw new OfflinePackageInconsistent(`page ${page.pageIndex} arrived twice with different contents`);
            }
            return true;
        });
    }

    async commitPackage(input: OfflineCommitPackageInput): Promise<void> {
        const { assets, previousRevision } = await this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.assets],
            "readonly",
            async (tx) => {
                const userId = await this.#activeUser(tx);
                const record = await tx.get<PackageRecord>(STORE.packages, [userId, input.packageId]);
                if (!record?.staging) {
                    throw new OfflinePackageInconsistent(`no staging revision is open for package ${input.packageId}`);
                }
                const rows = await tx.getAll<AssetRecord>(STORE.assets, {
                    index: "byRevision",
                    only: [userId, input.packageRevision],
                });
                return {
                    assets: rows.map((row) => ({
                        key: row.key,
                        url: row.url,
                        kind: "problem-image" as const,
                        required: true as const,
                    })),
                    previousRevision: record.activeRevision,
                };
            },
        );

        const missingAssets = await this.#media.missing(input.packageRevision, assets);
        if (missingAssets.length > 0) {
            throw new OfflinePackageInconsistent(
                `${missingAssets.length} required image(s) are not in the revision's media cache`,
            );
        }

        await this.#storage.transaction(
            [
                STORE.meta,
                STORE.packages,
                STORE.packageMembership,
                STORE.problems,
                STORE.placements,
                STORE.assets,
                STORE.ratings,
                STORE.personalState,
                STORE.debriefs,
                STORE.stagedRatings,
                STORE.stagedPersonalState,
                STORE.stagedDebriefs,
                STORE.sessions,
                STORE.sessionEntries,
                STORE.outbox,
            ],
            "readwrite",
            async (tx) => {
                const userId = await this.#activeUser(tx);
                const record = await tx.get<PackageRecord>(STORE.packages, [userId, input.packageId]);
                const staging = record?.staging;
                if (!record || !staging) {
                    throw new OfflinePackageInconsistent(`no staging revision is open for package ${input.packageId}`);
                }
                if (staging.packageRevision !== input.packageRevision || staging.checkoutId !== input.checkoutId) {
                    throw new OfflinePackageInconsistent("the staging revision does not match the commit request");
                }
                if (!staging.complete) {
                    throw new OfflinePackageInconsistent("the final page has not been staged");
                }

                const indexes = staging.pages.map((page) => page.pageIndex).sort((a, b) => a - b);
                for (let i = 0; i < indexes.length; i += 1) {
                    if (indexes[i] !== i) {
                        throw new OfflinePackageInconsistent(`page indexes are not contiguous (missing ${i})`);
                    }
                }

                assertCount("problems", staging.staged.problems, input.expectedProblems);
                assertCount("placements", staging.staged.placements, input.expectedPlacements);
                assertCount("assets", staging.staged.assets, input.expectedAssets);
                assertCount("problems", staging.staged.problems, staging.problemCount);
                assertCount("placements", staging.staged.placements, staging.placementCount);

                const memberships = await tx.getAll<MembershipRecord>(STORE.packageMembership, {
                    index: "byRevision",
                    only: [userId, input.packageRevision],
                });
                for (const membership of memberships) {
                    const problem = await tx.get<ProblemRecord>(STORE.problems, [
                        userId,
                        staging.contentRevision,
                        membership.canonicalId,
                    ]);
                    if (!problem) {
                        throw new OfflinePackageInconsistent(
                            `canonical ${membership.canonicalId} has membership but no content`,
                        );
                    }
                }

                // Promote staged ratings, factual progress, and Review v1 debriefs.
                const stagedRatings = await tx.getAll<StagedRatingRecord>(STORE.stagedRatings, {
                    index: "byRevision",
                    only: [userId, input.packageRevision],
                });
                for (const staged of stagedRatings) {
                    await tx.put(STORE.ratings, {
                        userId,
                        canonicalId: staged.canonicalId,
                        rating: staged.rating,
                        rd: staged.rd,
                        attempts: staged.attempts,
                    } satisfies RatingRecord);
                }

                const stagedStates = await tx.getAll<StagedPersonalStateRecord>(STORE.stagedPersonalState, {
                    index: "byRevision",
                    only: [userId, input.packageRevision],
                });
                for (const staged of stagedStates) {
                    await tx.put(STORE.personalState, {
                        userId,
                        canonicalId: staged.canonicalId,
                        progress: staged.progress,
                        timesSeen: staged.timesSeen,
                    } satisfies PersonalStateRecord);
                }

                const stagedDebriefs = await tx.getAll<StagedDebriefRecord>(STORE.stagedDebriefs, {
                    index: "byRevision",
                    only: [userId, input.packageRevision],
                });
                for (const staged of stagedDebriefs) {
                    await tx.put(STORE.debriefs, {
                        userId,
                        canonicalId: staged.canonicalId,
                        debrief: staged.debrief,
                    } satisfies DebriefRecord);
                }

                await tx.deleteAll(STORE.stagedRatings, { index: "byRevision", only: [userId, input.packageRevision] });
                await tx.deleteAll(STORE.stagedPersonalState, {
                    index: "byRevision",
                    only: [userId, input.packageRevision],
                });
                await tx.deleteAll(STORE.stagedDebriefs, {
                    index: "byRevision",
                    only: [userId, input.packageRevision],
                });

                if (staging.baseState.playerRating) {
                    await tx.put(STORE.meta, {
                        key: META.playerRating(userId),
                        value: staging.baseState.playerRating,
                    } satisfies MetaRecord);
                }

                // Merge Practice v2 workspace snapshot without clobbering unsynced local work.
                await this.#mergeWorkspaceSnapshot(
                    tx,
                    userId,
                    staging.baseState.workspace,
                    staging.baseState.playerRating,
                );

                await tx.put(STORE.meta, {
                    key: META.checkout(staging.checkoutId),
                    value: {
                        userId,
                        packageId: input.packageId,
                        packageRevision: staging.packageRevision,
                    },
                } satisfies MetaRecord);

                const { nextPageIndex, pages, complete, staged, bytes, baseState, ...revision } = staging;
                void nextPageIndex;
                void pages;
                void complete;
                void staged;
                void baseState;
                await tx.put(STORE.packages, {
                    ...record,
                    state: "ready",
                    schemaVersion: OFFLINE_SCHEMA_VERSION,
                    activeRevision: staging.packageRevision,
                    active: { ...revision, byteCount: bytes },
                    staging: null,
                } satisfies PackageRecord);

                if (previousRevision && previousRevision !== staging.packageRevision) {
                    await this.#dropRevision(tx, userId, previousRevision);
                }
            },
        );

        if (previousRevision && previousRevision !== input.packageRevision) {
            await this.#media.discard(previousRevision);
        }
    }

    async #mergeWorkspaceSnapshot(
        tx: OfflineTx,
        userId: UUID,
        snapshot: OfflineWorkspaceSnapshot,
        playerRating: PlayerRating | null,
        pendingOverride?: OfflineOperation[],
    ): Promise<void> {
        const pending =
            pendingOverride ??
            (await tx.getAll<OfflineOperation>(STORE.outbox, {
                index: "byUser",
                only: [userId],
            }));
        const dirtyServerSessions = new Set<number>();
        const dirtyEntryKeys = new Set<string>();
        let hasDirtyActiveSession = false;

        for (const op of pending) {
            if (op.type === "session-upsert" || op.type === "session-delete") {
                if (op.payload.sessionRef.serverSessionId != null) {
                    dirtyServerSessions.add(op.payload.sessionRef.serverSessionId);
                }
            } else if (op.type === "session-entry-upsert") {
                dirtyEntryKeys.add(op.payload.clientKey);
                if (op.payload.sessionRef.serverSessionId != null) {
                    dirtyServerSessions.add(op.payload.sessionRef.serverSessionId);
                }
            } else if (op.type === "active-session") {
                hasDirtyActiveSession = true;
            }
        }

        const existingSessions = await tx.getAll<SessionRecord>(STORE.sessions, {
            index: "byUser",
            only: [userId],
        });
        const existingByServerId = new Map<number, SessionRecord>();
        for (const record of existingSessions) {
            const sid = record.serverSessionId ?? (record.sessionId > 0 ? record.sessionId : null);
            if (sid != null) existingByServerId.set(sid, record);
        }

        for (const row of snapshot.sessions) {
            if (dirtyServerSessions.has(row.id)) continue;
            const existing = existingByServerId.get(row.id);
            const sessionId = existing?.sessionId ?? row.id;
            await tx.put(STORE.sessions, {
                userId,
                sessionId,
                clientSessionId: existing?.clientSessionId,
                serverSessionId: row.id,
                status: row.status,
                row: { ...row, id: sessionId },
                playerRating: playerRating ?? existing?.playerRating ?? null,
            } satisfies SessionRecord);
        }

        const existingEntries = await tx.getAll<SessionEntryRecord>(STORE.sessionEntries, {
            index: "byUser",
            only: [userId],
        });
        const existingByClientKey = new Map<string, SessionEntryRecord>(
            existingEntries.map((entry) => [entry.clientKey, entry]),
        );

        for (const entryRow of snapshot.entries) {
            const clientKey = entryRow.client_key ?? `server:${entryRow.id}`;
            if (dirtyEntryKeys.has(clientKey)) continue;
            const mappedSession = existingByServerId.get(entryRow.session_id);
            const localSessionId = mappedSession?.sessionId ?? entryRow.session_id;
            const existing = existingByClientKey.get(clientKey);
            const entryId = existing?.entryId ?? String(entryRow.id);
            await tx.put(STORE.sessionEntries, {
                userId,
                entryId,
                sessionId: localSessionId,
                clientKey,
                submissionClientKey: existing?.submissionClientKey ?? null,
                row: {
                    ...entryRow,
                    session_id: localSessionId,
                    client_key: clientKey,
                },
            } satisfies SessionEntryRecord);
        }

        if (!hasDirtyActiveSession && snapshot.activeSessionId != null) {
            const mapped = existingByServerId.get(snapshot.activeSessionId);
            await tx.put(STORE.meta, {
                key: META.activeSessionId(userId),
                value: mapped?.sessionId ?? snapshot.activeSessionId,
            } satisfies MetaRecord);
        }
    }

    async abortStagingPackage(packageId: UUID): Promise<void> {
        const revision = await this.#storage.transaction(
            [
                STORE.meta,
                STORE.packages,
                STORE.packageMembership,
                STORE.placements,
                STORE.assets,
                STORE.stagedRatings,
                STORE.stagedPersonalState,
                STORE.stagedDebriefs,
            ],
            "readwrite",
            async (tx) => {
                const userId = await this.#activeUser(tx);
                const record = await tx.get<PackageRecord>(STORE.packages, [userId, packageId]);
                if (!record?.staging) return null;
                const staged = record.staging.packageRevision;
                await this.#dropRevision(tx, userId, staged);
                if (record.active) {
                    await tx.put(STORE.packages, { ...record, staging: null });
                } else {
                    await tx.delete(STORE.packages, [userId, packageId]);
                }
                return staged;
            },
        );
        if (revision) await this.#media.discard(revision);
    }

    async #dropRevision(tx: OfflineTx, userId: UUID, revision: string): Promise<void> {
        const only = [userId, revision];
        await tx.deleteAll(STORE.packageMembership, { index: "byRevision", only });
        await tx.deleteAll(STORE.placements, { index: "byRevision", only });
        await tx.deleteAll(STORE.assets, { index: "byRevision", only });
        await tx.deleteAll(STORE.stagedRatings, { index: "byRevision", only });
        await tx.deleteAll(STORE.stagedPersonalState, { index: "byRevision", only });
        await tx.deleteAll(STORE.stagedDebriefs, { index: "byRevision", only });
        await tx.delete(STORE.meta, [META.testContextBlocks(userId, revision)]);
    }

    async deletePackage(packageId: UUID, options: { discardPending?: boolean } = {}): Promise<void> {
        const revisions = await this.#storage.transaction(
            [
                STORE.meta,
                STORE.packages,
                STORE.packageMembership,
                STORE.placements,
                STORE.assets,
                STORE.stagedRatings,
                STORE.stagedPersonalState,
                STORE.stagedDebriefs,
                STORE.sessions,
                STORE.outbox,
                STORE.localSubmissions,
                STORE.debriefOverrides,
            ],
            "readwrite",
            async (tx) => {
                const userId = await this.#activeUser(tx);
                const record = await tx.get<PackageRecord>(STORE.packages, [userId, packageId]);
                if (!record) return [];

                const pending = (
                    await tx.getAll<OfflineOperation>(STORE.outbox, {
                        index: "byUser",
                        only: [userId],
                    })
                ).filter((operation) => operation.packageId === packageId);
                const remainingReadyPackages = (
                    await tx.getAll<PackageRecord>(STORE.packages, {
                        index: "byUser",
                        only: [userId],
                    })
                ).filter(
                    (pkg) =>
                        pkg.packageId !== packageId &&
                        pkg.active != null &&
                        pkg.state !== "incompatible" &&
                        pkg.schemaVersion >= OFFLINE_SCHEMA_VERSION,
                );
                const unsyncedTests =
                    userId !== GUEST_OFFLINE_USER_ID && remainingReadyPackages.length === 0
                        ? (
                              await tx.getAll<SessionRecord>(STORE.sessions, {
                                  index: "byUser",
                                  only: [userId],
                              })
                          ).filter(
                              (s) =>
                                  isTestSettings(s.row.settings) &&
                                  s.status === "ended" &&
                                  s.testSyncState !== "synced" &&
                                  s.serverSessionId == null,
                          )
                        : [];
                if ((pending.length > 0 || unsyncedTests.length > 0) && !options.discardPending) {
                    if (unsyncedTests.length > 0 && pending.length === 0) {
                        throw new Error(
                            `${unsyncedTests.length} unsynced offline test(s) need a ready download to sync; sync or delete them first`,
                        );
                    }
                    throw new Error(
                        `${pending.length} unsynced operation(s) belong to this package; sync or explicitly discard them first`,
                    );
                }
                if (options.discardPending) {
                    const pendingIds = new Set(pending.map((operation) => operation.id));
                    for (const operation of pending) {
                        await tx.delete(STORE.outbox, [userId, operation.sequence]);
                    }
                    for (const submission of await tx.getAll<LocalSubmission>(STORE.localSubmissions, {
                        index: "byUser",
                        only: [userId],
                    })) {
                        if (pendingIds.has(submission.operationId)) {
                            await tx.delete(STORE.localSubmissions, [userId, submission.clientKey]);
                        }
                    }
                    for (const override of await tx.getAll<DebriefOverrideRecord>(STORE.debriefOverrides, {
                        index: "byUser",
                        only: [userId],
                    })) {
                        if (pendingIds.has(override.operationId)) {
                            await tx.delete(STORE.debriefOverrides, [userId, override.canonicalId, override.axis]);
                        }
                    }
                }

                const dropped: string[] = [];
                for (const revision of [record.activeRevision, record.staging?.packageRevision]) {
                    if (!revision) continue;
                    await this.#dropRevision(tx, userId, revision);
                    dropped.push(revision);
                }
                await tx.delete(STORE.packages, [userId, packageId]);
                return dropped;
            },
        );
        for (const revision of revisions) await this.#media.discard(revision);
    }

    async collectMediaGarbage(): Promise<string[]> {
        const keep = await this.#storage.transaction([STORE.packages], "readonly", async (tx) => {
            const records = await tx.getAll<PackageRecord>(STORE.packages);
            const revisions: string[] = [];
            for (const record of records) {
                if (record.activeRevision) revisions.push(record.activeRevision);
                if (record.staging) revisions.push(record.staging.packageRevision);
            }
            return revisions;
        });
        return this.#media.collectGarbage(keep);
    }

    // --- Package metadata ----------------------------------------------------

    async listPackages(userId: UUID): Promise<OfflinePackageManifest[]> {
        return this.#storage.transaction([STORE.meta, STORE.packages, STORE.outbox], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const records = await tx.getAll<PackageRecord>(STORE.packages, {
                index: "byUser",
                only: [userId],
            });
            const operations = await tx.getAll<OfflineOperation>(STORE.outbox, {
                index: "byUser",
                only: [userId],
            });
            const now = this.#now().getTime();
            return records
                .filter((record) => record.active !== null)
                .map((record) => {
                    const active = record.active!;
                    const age = now - Date.parse(active.downloadedAt);
                    const incompatible =
                        record.state === "incompatible" || record.schemaVersion < OFFLINE_SCHEMA_VERSION;
                    return {
                        packageId: record.packageId,
                        userId,
                        scope: active.scope,
                        contentRevision: active.contentRevision,
                        packageRevision: active.packageRevision,
                        requestId: active.requestId,
                        checkoutId: active.checkoutId,
                        personalStateAt: active.personalStateAt,
                        downloadedAt: active.downloadedAt,
                        schemaVersion: record.schemaVersion,
                        problemCount: active.problemCount,
                        placementCount: active.placementCount,
                        assetCount: active.assetCount,
                        byteCount: active.byteCount,
                        state: incompatible ? "incompatible" : age > PACKAGE_FRESHNESS_MS ? "stale" : "ready",
                        lastSyncedAt: record.lastSyncedAt,
                        pendingOperations: operations.filter((operation) => operation.packageId === record.packageId)
                            .length,
                    } satisfies OfflinePackageManifest;
                });
        });
    }

    // --- Queries -------------------------------------------------------------

    async queryProblems(query: PracticeQuery): Promise<PracticeQueryResult> {
        const loaded = await this.#loadCandidates(query.userId, query.packageIds);
        if ("unavailable" in loaded) {
            return { status: "package_unavailable", problems: [], reason: loaded.unavailable };
        }

        const missing = missingCoverage(query.filters, coverageOf(loaded.candidates));
        if (missing.topic.length > 0 || missing.seriesIds.length > 0) {
            return { status: "not_downloaded", problems: [], missing };
        }

        const { problems, availableCount } = runPracticeQuery(loaded.candidates, query);
        if (availableCount === 0) {
            return { status: "exhausted", problems: [], availableCount: 0 };
        }
        return { status: "ok", problems, availableCount };
    }

    async browseProblems(query: BrowseQuery): Promise<BrowseQueryResult> {
        const loaded = await this.#loadCandidates(query.userId, query.packageIds);
        if ("unavailable" in loaded) {
            return { status: "package_unavailable", problems: [], reason: loaded.unavailable };
        }
        const requested = {
            topic: query.filters.topic ?? [],
            seriesIds: query.filters.seriesId == null ? [] : [String(query.filters.seriesId)],
        };
        const missing = missingCoverage(requested, coverageOf(loaded.candidates));
        if (missing.topic.length > 0 || missing.seriesIds.length > 0) {
            return { status: "not_downloaded", problems: [], missing };
        }
        const { problems, availableCount } = runBrowseQuery(loaded.candidates, query);
        return { status: "ok", problems, availableCount };
    }

    async getTagCounts(userId: UUID, packageIds: UUID[] = []): Promise<RawCatalogTag[]> {
        return this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.packageMembership, STORE.problems],
            "readonly",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const all = await tx.getAll<PackageRecord>(STORE.packages, {
                    index: "byUser",
                    only: [userId],
                });
                const byId = new Map(all.map((record) => [record.packageId, record]));
                const wanted = packageIds.length
                    ? packageIds
                    : all
                          .filter(
                              (record) =>
                                  record.active &&
                                  record.state !== "incompatible" &&
                                  record.schemaVersion >= OFFLINE_SCHEMA_VERSION,
                          )
                          .map((record) => record.packageId);

                const seenCanonicals = new Set<number>();
                const counts = new Map<string, { count: number; topicCounts: Map<string, number> }>();
                const contentCache = new Map<string, Map<number, ProblemRecord>>();

                for (const id of wanted) {
                    const record = byId.get(id);
                    if (
                        !record?.active ||
                        record.state === "incompatible" ||
                        record.schemaVersion < OFFLINE_SCHEMA_VERSION
                    ) {
                        continue;
                    }
                    const active = record.active;
                    let content = contentCache.get(active.contentRevision);
                    if (!content) {
                        const rows = await tx.getAll<ProblemRecord>(STORE.problems, {
                            index: "byUserContent",
                            only: [userId, active.contentRevision],
                        });
                        content = new Map(rows.map((row) => [row.canonicalId, row]));
                        contentCache.set(active.contentRevision, content);
                    }
                    const memberships = await tx.getAll<MembershipRecord>(STORE.packageMembership, {
                        index: "byRevision",
                        only: [userId, active.packageRevision],
                    });
                    for (const membership of memberships) {
                        if (seenCanonicals.has(membership.canonicalId)) continue;
                        const row = content.get(membership.canonicalId);
                        if (!row) continue;
                        seenCanonicals.add(membership.canonicalId);
                        const tags = row.problem.tags;
                        if (!tags?.length) continue;
                        const topic = row.problem.topic;
                        for (const rawTag of tags) {
                            let entry = counts.get(rawTag);
                            if (!entry) {
                                entry = { count: 0, topicCounts: new Map() };
                                counts.set(rawTag, entry);
                            }
                            entry.count += 1;
                            if (topic) entry.topicCounts.set(topic, (entry.topicCounts.get(topic) ?? 0) + 1);
                        }
                    }
                }

                const rawRows: RawCatalogTag[] = [];
                for (const [tag, entry] of counts.entries()) {
                    let primaryTopic: string | null = null;
                    let maxTopicCount = -1;
                    for (const [topic, count] of entry.topicCounts.entries()) {
                        if (count > maxTopicCount || (count === maxTopicCount && primaryTopic && topic < primaryTopic)) {
                            maxTopicCount = count;
                            primaryTopic = topic;
                        }
                    }
                    rawRows.push({ tag, problem_count: entry.count, primary_topic: primaryTopic });
                }
                rawRows.sort((a, b) => b.problem_count - a.problem_count || a.tag.localeCompare(b.tag));
                return rawRows;
            },
        );
    }

    async getProblem(input: {
        userId: UUID;
        packageIds: UUID[];
        canonicalId: number;
    }): Promise<OfflinePracticeProblem | null> {
        const loaded = await this.#loadCandidates(input.userId, input.packageIds);
        if ("unavailable" in loaded) return null;
        const candidate = loaded.candidates.find(
            (entry) =>
                entry.canonicalId === input.canonicalId ||
                entry.placements.some((pl) => pl.placementId === input.canonicalId),
        );
        return candidate
            ? {
                  canonicalId: candidate.canonicalId,
                  sourcePackageIds: candidate.sourcePackageIds,
                  problem: candidate.problem,
                  placements: candidate.placements,
                  rating: candidate.rating,
                  progress: candidate.progress,
                  debrief: candidate.debrief,
                  progressIsProvisional: candidate.progressIsProvisional,
              }
            : null;
    }

    async getProblemsByIds(input: {
        userId: UUID;
        packageIds: UUID[];
        problemIds: number[];
    }): Promise<OfflinePracticeProblem[]> {
        if (input.problemIds.length === 0) return [];
        const loaded = await this.#loadCandidates(input.userId, input.packageIds);
        if ("unavailable" in loaded) return [];
        const byCanonical = new Map<number, QueryCandidate>();
        const byPlacement = new Map<number, QueryCandidate>();
        for (const c of loaded.candidates) {
            byCanonical.set(c.canonicalId, c);
            for (const pl of c.placements) byPlacement.set(pl.placementId, c);
        }
        const results: OfflinePracticeProblem[] = [];
        const seen = new Set<number>();
        for (const id of input.problemIds) {
            const c = byCanonical.get(id) ?? byPlacement.get(id);
            if (!c || seen.has(c.canonicalId)) continue;
            seen.add(c.canonicalId);
            results.push({
                canonicalId: c.canonicalId,
                sourcePackageIds: c.sourcePackageIds,
                problem: c.problem,
                placements: c.placements,
                rating: c.rating,
                progress: c.progress,
                debrief: c.debrief,
                progressIsProvisional: c.progressIsProvisional,
            });
        }
        return results;
    }

    /**
     * List all distinct tests present across ready downloaded packages, noting
     * which ones were downloaded as explicit complete papers (`scope.testIds`).
     */
    async listDownloadedTests(userId: UUID, packageIds: UUID[] = []): Promise<OfflineDownloadedTestSummary[]> {
        return this.#storage.transaction([STORE.meta, STORE.packages, STORE.placements], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const all = await tx.getAll<PackageRecord>(STORE.packages, {
                index: "byUser",
                only: [userId],
            });
            const wantedSet = packageIds.length ? new Set(packageIds) : null;
            const ready = all.filter(
                (record) =>
                    record.active &&
                    record.state !== "incompatible" &&
                    record.schemaVersion >= OFFLINE_SCHEMA_VERSION &&
                    (!wantedSet || wantedSet.has(record.packageId)),
            );

            const byTest = new Map<
                number,
                OfflineDownloadedTestSummary & { seenPlacementIds: Set<number> }
            >();

            for (const pkg of ready) {
                const active = pkg.active!;
                const explicitTestIds = new Set(active.scope.testIds ?? []);
                const placements = await tx.getAll<PlacementRecord>(STORE.placements, {
                    index: "byRevision",
                    only: [userId, active.packageRevision],
                });
                for (const rec of placements) {
                    const testId = rec.placement.testId;
                    const test = rec.placement.test;
                    if (testId == null || !test) continue;
                    const existing = byTest.get(testId);
                    const isComplete = explicitTestIds.has(testId);
                    if (!existing) {
                        byTest.set(testId, {
                            testId,
                            name: test.name,
                            seriesId: test.seriesId,
                            seriesName: rec.placement.series?.name ?? null,
                            division: test.division,
                            format: test.format,
                            year: test.year,
                            timeLimitSeconds: test.timeLimitSeconds ?? null,
                            couplingMode: test.couplingMode ?? null,
                            problemCount: 1,
                            isCompletePaper: isComplete,
                            packageId: pkg.packageId,
                            seenPlacementIds: new Set([rec.placementId]),
                        });
                    } else {
                        if (!existing.seenPlacementIds.has(rec.placementId)) {
                            existing.seenPlacementIds.add(rec.placementId);
                            existing.problemCount = existing.seenPlacementIds.size;
                        }
                        if (isComplete) {
                            existing.isCompletePaper = true;
                            existing.packageId = pkg.packageId;
                        }
                        if (existing.timeLimitSeconds == null && test.timeLimitSeconds != null) {
                            existing.timeLimitSeconds = test.timeLimitSeconds;
                        }
                    }
                }
            }

            return [...byTest.values()]
                .map(({ seenPlacementIds: _seen, ...summary }) => summary)
                .sort((a, b) => {
                    if (a.isCompletePaper !== b.isCompletePaper) return a.isCompletePaper ? -1 : 1;
                    const sa = a.seriesName ?? "";
                    const sb = b.seriesName ?? "";
                    if (sa !== sb) return sa.localeCompare(sb);
                    const ya = a.year ?? 0;
                    const yb = b.year ?? 0;
                    if (ya !== yb) return yb - ya;
                    return a.name.localeCompare(b.name);
                });
        });
    }

    /**
     * Load all downloaded problems belonging to `testId` in problem-number order,
     * with the matching test placement placed first so test metadata & problem
     * number match the paper even for canonicalized aliases.
     */
    async getTestProblems(input: {
        userId: UUID;
        packageIds: UUID[];
        testId: number;
    }): Promise<OfflinePracticeProblem[]> {
        const loaded = await this.#loadCandidates(input.userId, input.packageIds);
        if ("unavailable" in loaded) return [];

        const matched: Array<{ placementNumber: number; placementId: number; problem: OfflinePracticeProblem }> = [];
        for (const candidate of loaded.candidates) {
            const testPlacements = candidate.placements.filter((pl) => pl.testId === input.testId);
            for (const pl of testPlacements) {
                const orderedPlacements = [pl, ...candidate.placements.filter((other) => other.placementId !== pl.placementId)];
                matched.push({
                    placementNumber: pl.problemNumber,
                    placementId: pl.placementId,
                    problem: {
                        canonicalId: candidate.canonicalId,
                        sourcePackageIds: candidate.sourcePackageIds,
                        problem: candidate.problem,
                        placements: orderedPlacements,
                        rating: candidate.rating,
                        progress: candidate.progress,
                        debrief: candidate.debrief,
                        progressIsProvisional: candidate.progressIsProvisional,
                    },
                });
            }
        }

        matched.sort((a, b) => a.placementNumber - b.placementNumber || a.placementId - b.placementId);
        return matched.map((item) => item.problem);
    }

    async getTestContextBlocks(input: {
        userId: UUID;
        packageIds: UUID[];
        testId: number;
    }): Promise<OfflineTestContextBlock[]> {
        return this.#storage.transaction([STORE.meta, STORE.packages], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, input.userId);
            const all = await tx.getAll<PackageRecord>(STORE.packages, {
                index: "byUser",
                only: [input.userId],
            });
            const wantedSet = input.packageIds.length ? new Set(input.packageIds) : null;
            const byKey = new Map<string, OfflineTestContextBlock>();
            for (const pkg of all) {
                if (
                    !pkg.active ||
                    pkg.state === "incompatible" ||
                    pkg.schemaVersion < OFFLINE_SCHEMA_VERSION ||
                    (wantedSet && !wantedSet.has(pkg.packageId))
                ) {
                    continue;
                }
                const row = await tx.get<MetaRecord>(STORE.meta, [
                    META.testContextBlocks(input.userId, pkg.active.packageRevision),
                ]);
                const blocks = (row?.value as OfflineTestContextBlock[] | undefined) ?? [];
                for (const block of blocks) {
                    if (block.testId === input.testId) byKey.set(block.key, block);
                }
            }
            return [...byKey.values()];
        });
    }

    async #loadCandidates(
        userId: UUID,
        packageIds: UUID[],
    ): Promise<Loaded | { unavailable: "missing" | "staging" | "incompatible" }> {
        return this.#storage.transaction(
            [
                STORE.meta,
                STORE.packages,
                STORE.packageMembership,
                STORE.problems,
                STORE.placements,
                STORE.ratings,
                STORE.personalState,
                STORE.debriefs,
                STORE.localSubmissions,
                STORE.debriefOverrides,
                STORE.assets,
            ],
            "readonly",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const all = await tx.getAll<PackageRecord>(STORE.packages, {
                    index: "byUser",
                    only: [userId],
                });
                const byId = new Map(all.map((record) => [record.packageId, record]));

                const wanted = packageIds.length
                    ? packageIds
                    : all
                          .filter(
                              (record) =>
                                  record.active &&
                                  record.state !== "incompatible" &&
                                  record.schemaVersion >= OFFLINE_SCHEMA_VERSION,
                          )
                          .map((record) => record.packageId);

                const packages: PackageRecord[] = [];
                for (const id of wanted) {
                    const record = byId.get(id);
                    if (!record) return { unavailable: "missing" as const };
                    if (record.state === "incompatible" || record.schemaVersion < OFFLINE_SCHEMA_VERSION) {
                        return { unavailable: "incompatible" as const };
                    }
                    if (!record.active) return { unavailable: "staging" as const };
                    packages.push(record);
                }

                const ratings = new Map(
                    (
                        await tx.getAll<RatingRecord>(STORE.ratings, {
                            index: "byUser",
                            only: [userId],
                        })
                    ).map((row) => [row.canonicalId, row]),
                );
                const states = new Map(
                    (
                        await tx.getAll<PersonalStateRecord>(STORE.personalState, {
                            index: "byUser",
                            only: [userId],
                        })
                    ).map((row) => [row.canonicalId, row]),
                );
                const baseDebriefs = new Map(
                    (
                        await tx.getAll<DebriefRecord>(STORE.debriefs, {
                            index: "byUser",
                            only: [userId],
                        })
                    ).map((row) => [row.canonicalId, row.debrief]),
                );
                const submissions = groupByCanonical(
                    (
                        await tx.getAll<LocalSubmission>(STORE.localSubmissions, {
                            index: "byUser",
                            only: [userId],
                        })
                    ).filter((sub) => !sub.synced),
                );
                const debriefOverrides = groupByCanonical(
                    (
                        await tx.getAll<DebriefOverrideRecord>(STORE.debriefOverrides, {
                            index: "byUser",
                            only: [userId],
                        })
                    ).map((row): DebriefOverride => ({ ...row })),
                );

                const candidates = new Map<number, QueryCandidate>();
                for (const record of packages) {
                    const active = record.active!;
                    const revisionAssets = await tx.getAll<AssetRecord>(STORE.assets, {
                        index: "byRevision",
                        only: [userId, active.packageRevision],
                    });
                    const assetsByKey = new Map(
                        revisionAssets.map((asset) => [
                            asset.key,
                            {
                                key: asset.key,
                                url: asset.url,
                                kind: "problem-image" as const,
                                required: true as const,
                            },
                        ]),
                    );
                    const content = new Map(
                        (
                            await tx.getAll<ProblemRecord>(STORE.problems, {
                                index: "byUserContent",
                                only: [userId, active.contentRevision],
                            })
                        ).map((row) => [row.canonicalId, row]),
                    );
                    const placements = new Map<number, PlacementRecord[]>();
                    for (const row of await tx.getAll<PlacementRecord>(STORE.placements, {
                        index: "byRevision",
                        only: [userId, active.packageRevision],
                    })) {
                        const list = placements.get(row.canonicalId);
                        if (list) list.push(row);
                        else placements.set(row.canonicalId, [row]);
                    }

                    const memberships = await tx.getAll<MembershipRecord>(STORE.packageMembership, {
                        index: "byRevision",
                        only: [userId, active.packageRevision],
                    });
                    for (const membership of memberships) {
                        const problem = content.get(membership.canonicalId);
                        if (!problem) continue;
                        const existing = candidates.get(membership.canonicalId);
                        const own = (placements.get(membership.canonicalId) ?? []).map((row) => row.placement);
                        if (existing) {
                            existing.placements = mergePlacements(existing.placements, own);
                            if (!existing.sourcePackageIds.includes(record.packageId)) {
                                existing.sourcePackageIds.push(record.packageId);
                            }
                            continue;
                        }
                        const state = states.get(membership.canonicalId) ?? null;
                        const folded = effectiveProgress(
                            state?.progress ?? null,
                            submissions.get(membership.canonicalId) ?? [],
                        );
                        const foldedDebrief = effectiveDebrief(
                            userId,
                            membership.canonicalId,
                            baseDebriefs.get(membership.canonicalId) ?? null,
                            debriefOverrides.get(membership.canonicalId) ?? [],
                        );
                        const rating = ratings.get(membership.canonicalId);
                        candidates.set(membership.canonicalId, {
                            canonicalId: membership.canonicalId,
                            sourcePackageIds: [record.packageId],
                            problem: rewriteProblemMedia(
                                problem.problem,
                                active.packageRevision,
                                problem.problem.assetKeys.flatMap((key) => {
                                    const asset = assetsByKey.get(key);
                                    return asset ? [asset] : [];
                                }),
                            ),
                            placements: own,
                            rating: rating
                                ? {
                                      canonicalId: rating.canonicalId,
                                      rating: rating.rating,
                                      rd: rating.rd,
                                      attempts: rating.attempts,
                                  }
                                : null,
                            progress: folded.progress,
                            debrief: foldedDebrief,
                            progressIsProvisional: folded.provisional,
                        });
                    }
                }

                return { packages, candidates: [...candidates.values()] };
            },
        );
    }

    // --- Provenance helper ---------------------------------------------------

    async #resolveCheckout(
        tx: OfflineTx,
        userId: UUID,
        preferredCanonicalId?: number,
    ): Promise<{ packageId: UUID; checkoutId: UUID }> {
        const packages = (
            await tx.getAll<PackageRecord>(STORE.packages, {
                index: "byUser",
                only: [userId],
            })
        ).filter(
            (record) =>
                record.active != null &&
                record.state !== "incompatible" &&
                record.schemaVersion >= OFFLINE_SCHEMA_VERSION,
        );
        if (packages.length === 0) {
            throw new Error("No ready Offline v2 package is available on this device.");
        }
        if (preferredCanonicalId != null) {
            const memberships = await tx.getAll<MembershipRecord>(STORE.packageMembership, {
                index: "byCanonical",
                only: [userId, preferredCanonicalId],
            });
            const revSet = new Set(memberships.map((m) => m.packageRevision));
            const matching = packages.find((pkg) => pkg.activeRevision && revSet.has(pkg.activeRevision));
            if (matching?.active) {
                return { packageId: matching.packageId, checkoutId: matching.active.checkoutId };
            }
        }
        const sorted = [...packages].sort((a, b) =>
            (b.active?.downloadedAt ?? "").localeCompare(a.active?.downloadedAt ?? ""),
        );
        const latest = sorted[0]!;
        return { packageId: latest.packageId, checkoutId: latest.active!.checkoutId };
    }

    // --- Practice v2 Workspace -----------------------------------------------

    async getPlayerRating(userId: UUID): Promise<PlayerRating | null> {
        return this.#storage.transaction([STORE.meta], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const row = await tx.get<MetaRecord>(STORE.meta, [META.playerRating(userId)]);
            return (row?.value as PlayerRating | null) ?? null;
        });
    }

    async getWorkspace(userId: UUID): Promise<OfflineWorkspaceState> {
        return this.#storage.transaction([STORE.meta, STORE.sessions, STORE.sessionEntries], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const activeMeta = await tx.get<MetaRecord>(STORE.meta, [META.activeSessionId(userId)]);
            const sessions = (
                await tx.getAll<SessionRecord>(STORE.sessions, {
                    index: "byUser",
                    only: [userId],
                })
            )
                .filter((record) => record.status === "active" && !record.row.is_root && !isTestSettings(record.row.settings))
                .sort((a, b) =>
                    (b.row.last_active_at ?? b.row.updated_at).localeCompare(a.row.last_active_at ?? a.row.updated_at),
                );
            const entries = (
                await tx.getAll<SessionEntryRecord>(STORE.sessionEntries, {
                    index: "byUser",
                    only: [userId],
                })
            ).sort((a, b) => a.row.position - b.row.position);
            return {
                activeSessionId: typeof activeMeta?.value === "number" ? activeMeta.value : null,
                sessions,
                entries,
            };
        });
    }

    async getSession(userId: UUID, sessionId: number): Promise<SessionRecord | null> {
        return this.#storage.transaction([STORE.meta, STORE.sessions], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            return (await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId])) ?? null;
        });
    }

    async listTestSessions(userId: UUID): Promise<SessionRecord[]> {
        return this.#storage.transaction([STORE.meta, STORE.sessions], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const all = await tx.getAll<SessionRecord>(STORE.sessions, {
                index: "byUser",
                only: [userId],
            });
            return all
                .filter((record) => !record.row.is_root && isTestSettings(record.row.settings))
                .sort((a, b) => b.row.started_at.localeCompare(a.row.started_at));
        });
    }

    /**
     * Create a local offline test session held out of the auto-sync outbox
     * until the user explicitly chooses to sync it to their account.
     */
    async createTestSession(
        userId: UUID,
        input: {
            name?: string | null;
            settings: PracticeSettings;
            packageId?: UUID | null;
            checkoutId?: UUID | null;
        },
    ): Promise<SessionRecord> {
        const clientSessionId = this.#newId();
        const stamp = this.#clock.stamp(this.#now());
        const now = stamp.occurredAt;

        return this.#storage.transaction([STORE.meta, STORE.packages, STORE.sessions], "readwrite", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const seqKey = META.localSessionSequence(userId);
            const prev = await tx.get<MetaRecord>(STORE.meta, [seqKey]);
            const sessionId = ((prev?.value as number | undefined) ?? 0) - 1;
            await tx.put(STORE.meta, { key: seqKey, value: sessionId } satisfies MetaRecord);

            let testPackageId = input.packageId ?? null;
            let testCheckoutId = input.checkoutId ?? null;
            if (!testPackageId || !testCheckoutId) {
                try {
                    const checkout = await this.#resolveCheckout(tx, userId);
                    testPackageId ??= checkout.packageId;
                    testCheckoutId ??= checkout.checkoutId;
                } catch {
                    // Best-effort checkout binding; re-resolved on explicit sync.
                }
            }

            const rating = await tx.get<MetaRecord>(STORE.meta, [META.playerRating(userId)]);
            const row: PracticeSessionRow = {
                id: sessionId,
                user_id: userId,
                name: input.name ?? null,
                is_root: false,
                preset_key: null,
                goal_id: null,
                is_ephemeral: false,
                settings: input.settings as unknown as PracticeSessionRow["settings"],
                status: "active",
                started_at: now,
                created_at: now,
                updated_at: now,
                last_active_at: now,
                ended_at: null,
                current_problem_id: null,
                current_elapsed_ms: 0,
                current_position: 0,
                last_submission_at: null,
                times_seen: 0,
                times_reviewed: 0,
                times_correct: 0,
                times_skipped: 0,
                total_time_ms: 0,
                entry_count: 0,
                unfinished_count: 0,
            };
            const record: SessionRecord = {
                userId,
                sessionId,
                clientSessionId,
                serverSessionId: null,
                status: "active",
                row,
                playerRating: (rating?.value as PlayerRating | null) ?? null,
                testSyncState: "local",
                testPackageId,
                testCheckoutId,
            };
            await tx.put(STORE.sessions, record);
            return record;
        });
    }

    async getTestSessionSubmissions(userId: UUID, sessionId: number): Promise<LocalSubmission[]> {
        return this.#storage.transaction([STORE.meta, STORE.localSubmissions], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const rows = await tx.getAll<LocalSubmission>(STORE.localSubmissions, {
                index: "byUserSession",
                only: [userId, sessionId],
            });
            return rows.sort((a, b) => a.sequence - b.sequence);
        });
    }

    /**
     * Save graded submissions for a local offline test without enqueuing them
     * into the auto-sync outbox. The user explicitly decides when to sync.
     */
    async recordTestSessionSubmissions(
        userId: UUID,
        sessionId: number,
        inputs: Array<{
            canonicalId: number;
            selectedChoice: number | null;
            answer: string | null;
            isCorrect: boolean | null;
            skipped: boolean;
            flagged: boolean;
            elapsedMs: number;
            triesUsed: number;
            hintsUsed: number;
            assisted?: boolean;
            targetMs: number | null;
        }>,
    ): Promise<void> {
        const stamp = this.#clock.stamp(this.#now());
        const now = stamp.occurredAt;

        await this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.sessions, STORE.localSubmissions],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const session = await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId]);
                if (!session) throw new Error(`Offline test session ${sessionId} does not exist`);

                let packageId = session.testPackageId ?? null;
                if (!packageId) {
                    const checkout = await this.#resolveCheckout(tx, userId);
                    packageId = checkout.packageId;
                }

                let timesSeen = 0;
                let timesReviewed = 0;
                let timesCorrect = 0;
                let timesSkipped = 0;
                let totalTimeMs = 0;

                for (const item of inputs) {
                    const sequence = await this.#nextSequence(tx, userId);
                    const elapsedMs = Math.max(0, Math.round(item.elapsedMs));
                    const submission: LocalSubmission = {
                        userId,
                        clientKey: this.#newId(),
                        // Empty operationId marks an explicit-sync test submission not yet in the outbox.
                        operationId: "",
                        sessionId,
                        packageId,
                        canonicalId: item.canonicalId,
                        sequence,
                        occurredAt: now,
                        selectedChoice: item.selectedChoice,
                        answer: item.answer,
                        isCorrect: item.isCorrect,
                        skipped: item.skipped,
                        flagged: item.flagged,
                        elapsedMs,
                        triesUsed: item.triesUsed,
                        hintsUsed: item.hintsUsed,
                        assisted: Boolean(item.assisted || item.hintsUsed > 0),
                        targetMs: item.targetMs,
                        source: "test",
                    };
                    await tx.put(STORE.localSubmissions, submission);

                    timesSeen += 1;
                    timesSkipped += item.skipped ? 1 : 0;
                    timesReviewed += !item.skipped && item.isCorrect !== null ? 1 : 0;
                    timesCorrect += item.isCorrect === true ? 1 : 0;
                    totalTimeMs += elapsedMs;
                }

                const updatedRow: PracticeSessionRow = {
                    ...session.row,
                    status: "ended",
                    ended_at: session.row.ended_at ?? now,
                    updated_at: now,
                    last_active_at: now,
                    last_submission_at: inputs.length > 0 ? now : session.row.last_submission_at,
                    times_seen: session.row.times_seen + timesSeen,
                    times_reviewed: session.row.times_reviewed + timesReviewed,
                    times_correct: session.row.times_correct + timesCorrect,
                    times_skipped: session.row.times_skipped + timesSkipped,
                    total_time_ms: session.row.total_time_ms + totalTimeMs,
                };
                await tx.put(STORE.sessions, {
                    ...session,
                    status: "ended",
                    row: updatedRow,
                    testSyncState: session.testSyncState === "synced" ? "synced" : "local",
                } satisfies SessionRecord);
            },
        );
    }

    async finishTestSession(userId: UUID, sessionId: number): Promise<void> {
        const now = this.#now().toISOString();
        await this.#storage.transaction([STORE.meta, STORE.sessions], "readwrite", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const session = await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId]);
            if (!session) return;
            await tx.put(STORE.sessions, {
                ...session,
                status: "ended",
                row: {
                    ...session.row,
                    status: "ended",
                    ended_at: session.row.ended_at ?? now,
                    updated_at: now,
                },
            } satisfies SessionRecord);
        });
    }

    async updateTestSessionSettings(userId: UUID, sessionId: number, settings: PracticeSettings): Promise<void> {
        const now = this.#now().toISOString();
        await this.#storage.transaction([STORE.meta, STORE.sessions], "readwrite", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const session = await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId]);
            if (!session) return;
            await tx.put(STORE.sessions, {
                ...session,
                row: {
                    ...session.row,
                    settings: settings as unknown as PracticeSessionRow["settings"],
                    updated_at: now,
                },
            } satisfies SessionRecord);
        });
    }

    /**
     * Explicitly enqueue a completed local offline test (session + all graded
     * submissions) into the v2 outbox so it syncs to Postgres on demand.
     */
    async enqueueTestSessionSync(
        userId: UUID,
        sessionId: number,
    ): Promise<{ queuedOperations: number }> {
        if (userId === GUEST_OFFLINE_USER_ID) {
            throw new Error("Sign in to sync offline tests to an account.");
        }
        const stamp = this.#clock.stamp(this.#now());

        return this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.sessions, STORE.localSubmissions, STORE.outbox],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const session = await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId]);
                if (!session) throw new Error("Offline test session not found.");
                if (session.testSyncState === "synced") {
                    return { queuedOperations: 0 };
                }
                if (session.testSyncState === "queued") {
                    const existingOps = await tx.getAll<OfflineOperation>(STORE.outbox, {
                        index: "byUser",
                        only: [userId],
                    });
                    let requeued = 0;
                    for (const op of existingOps) {
                        const belongs =
                            session.clientSessionId &&
                            "sessionRef" in op.payload &&
                            op.payload.sessionRef?.clientSessionId === session.clientSessionId;
                        if (belongs && op.state === "failed") {
                            await tx.put(STORE.outbox, { ...op, state: "pending" });
                            requeued += 1;
                        }
                    }
                    return { queuedOperations: requeued };
                }

                const checkout = await this.#resolveCheckout(tx, userId);
                const clientSessionId = session.clientSessionId ?? this.#newId();
                const sessionOpId = this.#newId();
                const sessionSeq = await this.#nextSequence(tx, userId);

                await tx.put(STORE.outbox, {
                    version: 2,
                    id: sessionOpId,
                    userId,
                    checkoutId: checkout.checkoutId,
                    packageId: checkout.packageId,
                    sequence: sessionSeq,
                    runtimeId: stamp.runtimeId,
                    monotonicOffsetMs: stamp.monotonicOffsetMs,
                    occurredAt: session.row.ended_at ?? stamp.occurredAt,
                    dependsOn: [],
                    state: "pending",
                    type: "session-upsert",
                    payload: {
                        sessionRef: { clientSessionId },
                        name: session.row.name,
                        settings: session.row.settings as unknown as PracticeSettings,
                        currentPosition: 0,
                        status: session.status === "ended" ? "ended" : "active",
                        createdAt: session.row.started_at,
                        endedAt: session.row.ended_at,
                        lastActiveAt: session.row.last_active_at ?? stamp.occurredAt,
                    },
                } satisfies OfflineOperation);

                const localSubs = (
                    await tx.getAll<LocalSubmission>(STORE.localSubmissions, {
                        index: "byUserSession",
                        only: [userId, sessionId],
                    })
                ).sort((a, b) => a.sequence - b.sequence);

                let queued = 1;
                for (const sub of localSubs) {
                    const opId = this.#newId();
                    const sequence = await this.#nextSequence(tx, userId);
                    await tx.put(STORE.localSubmissions, {
                        ...sub,
                        packageId: checkout.packageId,
                        operationId: opId,
                    } satisfies LocalSubmission);
                    await tx.put(STORE.outbox, {
                        version: 2,
                        id: opId,
                        userId,
                        checkoutId: checkout.checkoutId,
                        packageId: checkout.packageId,
                        sequence,
                        runtimeId: stamp.runtimeId,
                        monotonicOffsetMs: stamp.monotonicOffsetMs,
                        occurredAt: sub.occurredAt,
                        dependsOn: [sessionOpId],
                        state: "pending",
                        type: "submission",
                        payload: {
                            clientKey: sub.clientKey,
                            canonicalId: sub.canonicalId,
                            selectedChoice: sub.selectedChoice,
                            answer: sub.answer,
                            isCorrect: sub.isCorrect,
                            skipped: sub.skipped,
                            flagged: sub.flagged,
                            elapsedMs: sub.elapsedMs,
                            source: "test",
                            triesUsed: sub.triesUsed,
                            hintsUsed: sub.hintsUsed,
                            assisted: Boolean(sub.assisted || sub.hintsUsed > 0),
                            targetMs: sub.targetMs,
                            sessionRef: { clientSessionId },
                        },
                    } satisfies OfflineOperation);
                    queued += 1;
                }

                await tx.put(STORE.sessions, {
                    ...session,
                    clientSessionId,
                    testSyncState: "queued",
                    testPackageId: checkout.packageId,
                    testCheckoutId: checkout.checkoutId,
                } satisfies SessionRecord);

                return { queuedOperations: queued };
            },
        );
    }

    async deleteTestSession(userId: UUID, sessionId: number): Promise<void> {
        await this.#storage.transaction(
            [STORE.meta, STORE.sessions, STORE.localSubmissions, STORE.outbox],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const session = await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId]);
                if (!session) return;
                const localSubs = await tx.getAll<LocalSubmission>(STORE.localSubmissions, {
                    index: "byUserSession",
                    only: [userId, sessionId],
                });
                const opIds = new Set(localSubs.map((s) => s.operationId).filter(Boolean));
                for (const sub of localSubs) {
                    await tx.delete(STORE.localSubmissions, [userId, sub.clientKey]);
                }
                const ops = await tx.getAll<OfflineOperation>(STORE.outbox, {
                    index: "byUser",
                    only: [userId],
                });
                for (const op of ops) {
                    const matchesSession =
                        session.clientSessionId &&
                        "sessionRef" in op.payload &&
                        op.payload.sessionRef?.clientSessionId === session.clientSessionId;
                    if (op.state !== "syncing" && (opIds.has(op.id) || matchesSession)) {
                        await tx.delete(STORE.outbox, [userId, op.sequence]);
                    }
                }
                await tx.delete(STORE.sessions, [userId, sessionId]);
            },
        );
    }

    async getSessionEntries(userId: UUID, sessionId: number): Promise<SessionEntryRecord[]> {
        return this.#storage.transaction([STORE.meta, STORE.sessionEntries], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            return (
                await tx.getAll<SessionEntryRecord>(STORE.sessionEntries, {
                    index: "byUserSession",
                    only: [userId, sessionId],
                })
            ).sort((a, b) => a.row.position - b.row.position);
        });
    }

    async getSessionRef(userId: UUID, sessionId: number): Promise<OfflineSessionRef | null> {
        return this.#storage.transaction([STORE.meta, STORE.sessions], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const record = await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId]);
            if (!record) return null;
            return sessionRefFor(record);
        });
    }

    async setActiveSession(userId: UUID, sessionId: number): Promise<void> {
        const operationId = this.#newId();
        const stamp = this.#clock.stamp(this.#now());
        await this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.sessions, STORE.outbox],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const record = await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId]);
                if (!record) return;
                const now = stamp.occurredAt;
                await tx.put(STORE.meta, {
                    key: META.activeSessionId(userId),
                    value: sessionId,
                } satisfies MetaRecord);
                await tx.put(STORE.sessions, {
                    ...record,
                    row: { ...record.row, last_active_at: now, updated_at: now },
                });

                const checkout = await this.#resolveCheckout(tx, userId);
                const ref = sessionRefFor(record);
                const pending = await tx.getAll<OfflineOperation>(STORE.outbox, {
                    index: "byUser",
                    only: [userId],
                });
                const existing = pending.find((op) => op.type === "active-session" && op.state !== "syncing");
                const sequence = existing?.sequence ?? (await this.#nextSequence(tx, userId));
                await this.#putOutbox(tx, {
                    version: 2,
                    id: existing?.id ?? operationId,
                    userId,
                    checkoutId: checkout.checkoutId,
                    packageId: checkout.packageId,
                    sequence,
                    runtimeId: stamp.runtimeId,
                    monotonicOffsetMs: stamp.monotonicOffsetMs,
                    occurredAt: stamp.occurredAt,
                    dependsOn: existing?.dependsOn ?? [],
                    state: "pending",
                    type: "active-session",
                    payload: { sessionRef: ref },
                } satisfies OfflineOperation);
            },
        );
    }

    async createPracticeSession(
        userId: UUID,
        input: {
            presetKey?: string | null;
            goalId?: number | null;
            isEphemeral?: boolean;
            name: string;
            settings: PracticeSettings;
        },
    ): Promise<SessionRecord> {
        const clientSessionId = this.#newId();
        const operationId = this.#newId();
        const stamp = this.#clock.stamp(this.#now());
        const now = stamp.occurredAt;

        return this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.sessions, STORE.outbox],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const all = await tx.getAll<SessionRecord>(STORE.sessions, {
                    index: "byUser",
                    only: [userId],
                });
                if (input.presetKey) {
                    const existing = all.find(
                        (s) => s.status === "active" && s.row.preset_key === input.presetKey && !s.row.is_root,
                    );
                    if (existing) return existing;
                }
                if (input.goalId != null) {
                    const existing = all.find(
                        (s) => s.status === "active" && s.row.goal_id === input.goalId && !s.row.is_root,
                    );
                    if (existing) return existing;
                }

                const seqKey = META.localSessionSequence(userId);
                const prev = await tx.get<MetaRecord>(STORE.meta, [seqKey]);
                const sessionId = ((prev?.value as number | undefined) ?? 0) - 1;
                await tx.put(STORE.meta, { key: seqKey, value: sessionId } satisfies MetaRecord);

                const rating = await tx.get<MetaRecord>(STORE.meta, [META.playerRating(userId)]);
                const row: PracticeSessionRow = {
                    id: sessionId,
                    user_id: userId,
                    name: input.name,
                    is_root: false,
                    preset_key: input.presetKey ?? null,
                    goal_id: input.goalId ?? null,
                    is_ephemeral: Boolean(input.isEphemeral),
                    settings: input.settings as unknown as PracticeSessionRow["settings"],
                    status: "active",
                    started_at: now,
                    created_at: now,
                    updated_at: now,
                    last_active_at: now,
                    ended_at: null,
                    current_problem_id: null,
                    current_elapsed_ms: 0,
                    current_position: 0,
                    last_submission_at: null,
                    times_seen: 0,
                    times_reviewed: 0,
                    times_correct: 0,
                    times_skipped: 0,
                    total_time_ms: 0,
                    entry_count: 0,
                    unfinished_count: 0,
                };
                const record: SessionRecord = {
                    userId,
                    sessionId,
                    clientSessionId,
                    serverSessionId: null,
                    status: "active",
                    row,
                    playerRating: (rating?.value as PlayerRating | null) ?? null,
                };
                await tx.put(STORE.sessions, record);

                const checkout = await this.#resolveCheckout(tx, userId);
                const sequence = await this.#nextSequence(tx, userId);
                await this.#putOutbox(tx, {
                    version: 2,
                    id: operationId,
                    userId,
                    checkoutId: checkout.checkoutId,
                    packageId: checkout.packageId,
                    sequence,
                    runtimeId: stamp.runtimeId,
                    monotonicOffsetMs: stamp.monotonicOffsetMs,
                    occurredAt: stamp.occurredAt,
                    dependsOn: [],
                    state: "pending",
                    type: "session-upsert",
                    payload: {
                        sessionRef: { clientSessionId },
                        presetKey: input.presetKey ?? null,
                        goalId: input.goalId ?? null,
                        isEphemeral: Boolean(input.isEphemeral),
                        name: input.name,
                        settings: input.settings,
                        currentPosition: 0,
                        status: "active",
                        createdAt: now,
                        lastActiveAt: now,
                    },
                } satisfies OfflineOperation);

                return record;
            },
        );
    }

    async updatePracticeSession(
        userId: UUID,
        sessionId: number,
        patch: {
            name?: string;
            settings?: PracticeSettings;
            isEphemeral?: boolean;
            currentPosition?: number;
            lastActiveAt?: string;
            status?: "active" | "ended";
            endedAt?: string | null;
        },
    ): Promise<void> {
        const operationId = this.#newId();
        const stamp = this.#clock.stamp(this.#now());
        const now = stamp.occurredAt;

        await this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.sessions, STORE.outbox],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const record = await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId]);
                if (!record) return;

                const nextRow: PracticeSessionRow = {
                    ...record.row,
                    name: patch.name !== undefined ? patch.name : record.row.name,
                    settings:
                        patch.settings !== undefined
                            ? (patch.settings as unknown as PracticeSessionRow["settings"])
                            : record.row.settings,
                    is_ephemeral: patch.isEphemeral !== undefined ? patch.isEphemeral : record.row.is_ephemeral,
                    current_position:
                        patch.currentPosition !== undefined
                            ? Math.max(0, Math.round(patch.currentPosition))
                            : record.row.current_position,
                    last_active_at: patch.lastActiveAt ?? record.row.last_active_at,
                    status: patch.status ?? record.row.status,
                    ended_at: patch.endedAt !== undefined ? patch.endedAt : record.row.ended_at,
                    updated_at: now,
                };
                const updated: SessionRecord = {
                    ...record,
                    status: nextRow.status,
                    row: nextRow,
                };
                await tx.put(STORE.sessions, updated);

                const checkout = await this.#resolveCheckout(tx, userId);
                const ref = sessionRefFor(updated);
                const pending = await tx.getAll<OfflineOperation>(STORE.outbox, {
                    index: "byUser",
                    only: [userId],
                });
                const existing = pending.find(
                    (op) =>
                        op.type === "session-upsert" &&
                        op.state !== "syncing" &&
                        sameSessionRef(op.payload.sessionRef, ref),
                );
                const sequence = existing?.sequence ?? (await this.#nextSequence(tx, userId));
                await this.#putOutbox(tx, {
                    version: 2,
                    id: existing?.id ?? operationId,
                    userId,
                    checkoutId: checkout.checkoutId,
                    packageId: checkout.packageId,
                    sequence,
                    runtimeId: stamp.runtimeId,
                    monotonicOffsetMs: stamp.monotonicOffsetMs,
                    occurredAt: stamp.occurredAt,
                    dependsOn: existing?.dependsOn ?? [],
                    state: "pending",
                    type: "session-upsert",
                    payload: {
                        sessionRef: ref,
                        presetKey: nextRow.preset_key,
                        goalId: nextRow.goal_id,
                        isEphemeral: nextRow.is_ephemeral,
                        name: nextRow.name,
                        settings: nextRow.settings as unknown as PracticeSettings,
                        currentPosition: nextRow.current_position,
                        status: nextRow.status === "ended" ? "ended" : "active",
                        createdAt: nextRow.created_at,
                        endedAt: nextRow.ended_at,
                        lastActiveAt: nextRow.last_active_at,
                    },
                } satisfies OfflineOperation);
            },
        );
    }

    async deletePracticeSession(userId: UUID, sessionId: number): Promise<void> {
        const operationId = this.#newId();
        const stamp = this.#clock.stamp(this.#now());

        await this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.sessions, STORE.sessionEntries, STORE.outbox],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const record = await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId]);
                if (!record || record.row.is_root) return;

                const ref = sessionRefFor(record);
                await tx.delete(STORE.sessions, [userId, sessionId]);
                await tx.deleteAll(STORE.sessionEntries, {
                    index: "byUserSession",
                    only: [userId, sessionId],
                });

                const pending = await tx.getAll<OfflineOperation>(STORE.outbox, {
                    index: "byUser",
                    only: [userId],
                });
                const isUnsyncedLocal = record.serverSessionId == null && record.sessionId < 0;
                for (const op of pending) {
                    if (op.state === "syncing") continue;
                    if (
                        (op.type === "session-upsert" ||
                            op.type === "session-entry-upsert" ||
                            op.type === "active-session") &&
                        sameSessionRef(op.payload.sessionRef, ref)
                    ) {
                        await tx.delete(STORE.outbox, [userId, op.sequence]);
                    }
                }

                if (!isUnsyncedLocal) {
                    const checkout = await this.#resolveCheckout(tx, userId);
                    const sequence = await this.#nextSequence(tx, userId);
                    await this.#putOutbox(tx, {
                        version: 2,
                        id: operationId,
                        userId,
                        checkoutId: checkout.checkoutId,
                        packageId: checkout.packageId,
                        sequence,
                        runtimeId: stamp.runtimeId,
                        monotonicOffsetMs: stamp.monotonicOffsetMs,
                        occurredAt: stamp.occurredAt,
                        dependsOn: [],
                        state: "pending",
                        type: "session-delete",
                        payload: { sessionRef: ref },
                    } satisfies OfflineOperation);
                }
            },
        );
    }

    async appendSessionEntry(
        userId: UUID,
        sessionId: number,
        input: {
            position: number;
            problemId: number;
            canonicalId: number;
            sourceLabel: string;
            status?: "open" | "solved" | "incorrect" | "revealed";
            dismissed?: boolean;
            draftAnswer?: string;
            selectedChoice?: number | null;
            eliminatedChoices?: readonly number[];
            wrongAnswers?: readonly string[];
            wrongLabels?: readonly string[];
            hintsUsed?: number;
            assisted?: boolean;
            elapsedMs?: number;
            submissionId?: number | null;
            submissionClientKey?: UUID | null;
            clientKey: string;
            createdAt: string;
            completedAt?: string | null;
        },
    ): Promise<SessionEntryRecord> {
        const operationId = this.#newId();
        const sessionOpId = this.#newId();
        const stamp = this.#clock.stamp(this.#now());
        const now = input.createdAt || stamp.occurredAt;

        return this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.packageMembership, STORE.sessions, STORE.sessionEntries, STORE.outbox],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const session = await tx.get<SessionRecord>(STORE.sessions, [userId, sessionId]);
                if (!session) throw new Error(`Unknown offline practice session ${sessionId}`);

                const existingEntries = await tx.getAll<SessionEntryRecord>(STORE.sessionEntries, {
                    index: "byUserSession",
                    only: [userId, sessionId],
                });
                const maxPos = existingEntries.reduce((max, e) => Math.max(max, e.row.position), 0);
                const position = existingEntries.some((e) => e.row.position === input.position)
                    ? maxPos + 1
                    : Math.max(1, Math.round(input.position));

                const entrySeqKey = META.localEntrySequence(userId);
                const prevEntrySeq = await tx.get<MetaRecord>(STORE.meta, [entrySeqKey]);
                const localNumericId = ((prevEntrySeq?.value as number | undefined) ?? 0) - 1;
                await tx.put(STORE.meta, { key: entrySeqKey, value: localNumericId } satisfies MetaRecord);

                const status = input.status ?? "open";
                const dismissed = Boolean(input.dismissed);
                const row: PracticeSessionEntryRow = {
                    id: localNumericId,
                    user_id: userId,
                    session_id: sessionId,
                    position,
                    problem_id: input.problemId,
                    canonical_id: input.canonicalId,
                    source_label: input.sourceLabel,
                    status,
                    dismissed,
                    draft_answer: input.draftAnswer ?? "",
                    selected_choice: input.selectedChoice ?? null,
                    eliminated_choices: [...(input.eliminatedChoices ?? [])],
                    wrong_answers: [...(input.wrongAnswers ?? [])],
                    wrong_labels: [...(input.wrongLabels ?? [])],
                    hints_used: Math.max(0, Math.round(input.hintsUsed ?? 0)),
                    assisted: Boolean(input.assisted),
                    elapsed_ms: Math.max(0, Math.round(input.elapsedMs ?? 0)),
                    submission_id: input.submissionId ?? null,
                    client_key: input.clientKey,
                    created_at: now,
                    completed_at: input.completedAt ?? null,
                    updated_at: now,
                };
                const entryRecord: SessionEntryRecord = {
                    userId,
                    entryId: String(localNumericId),
                    sessionId,
                    clientKey: input.clientKey,
                    submissionClientKey: input.submissionClientKey ?? null,
                    row,
                };
                await tx.put(STORE.sessionEntries, entryRecord);

                const openDelta = status === "open" && !dismissed ? 1 : 0;
                const nextSessionRow: PracticeSessionRow = {
                    ...session.row,
                    current_position: position,
                    last_active_at: now,
                    updated_at: now,
                    entry_count: existingEntries.length + 1,
                    unfinished_count:
                        existingEntries.filter((e) => e.row.status === "open" && !e.row.dismissed).length + openDelta,
                };
                await tx.put(STORE.sessions, { ...session, row: nextSessionRow });

                const checkout = await this.#resolveCheckout(tx, userId, input.canonicalId);
                const ref = sessionRefFor(session);
                const sequence = await this.#nextSequence(tx, userId);
                await this.#putOutbox(tx, {
                    version: 2,
                    id: operationId,
                    userId,
                    checkoutId: checkout.checkoutId,
                    packageId: checkout.packageId,
                    sequence,
                    runtimeId: stamp.runtimeId,
                    monotonicOffsetMs: stamp.monotonicOffsetMs,
                    occurredAt: stamp.occurredAt,
                    dependsOn: [],
                    state: "pending",
                    type: "session-entry-upsert",
                    payload: entryUpsertPayload(ref, entryRecord),
                } satisfies OfflineOperation);

                // Keep session position/lastActiveAt synced as well (coalesced).
                const pending = await tx.getAll<OfflineOperation>(STORE.outbox, {
                    index: "byUser",
                    only: [userId],
                });
                const existingSessOp = pending.find(
                    (op) =>
                        op.type === "session-upsert" &&
                        op.state !== "syncing" &&
                        sameSessionRef(op.payload.sessionRef, ref),
                );
                const sessSeq = existingSessOp?.sequence ?? (await this.#nextSequence(tx, userId));
                await this.#putOutbox(tx, {
                    version: 2,
                    id: existingSessOp?.id ?? sessionOpId,
                    userId,
                    checkoutId: checkout.checkoutId,
                    packageId: checkout.packageId,
                    sequence: sessSeq,
                    runtimeId: stamp.runtimeId,
                    monotonicOffsetMs: stamp.monotonicOffsetMs,
                    occurredAt: stamp.occurredAt,
                    dependsOn: existingSessOp?.dependsOn ?? [],
                    state: "pending",
                    type: "session-upsert",
                    payload: {
                        sessionRef: ref,
                        presetKey: nextSessionRow.preset_key,
                        goalId: nextSessionRow.goal_id,
                        isEphemeral: nextSessionRow.is_ephemeral,
                        name: nextSessionRow.name,
                        settings: nextSessionRow.settings as unknown as PracticeSettings,
                        currentPosition: nextSessionRow.current_position,
                        status: nextSessionRow.status === "ended" ? "ended" : "active",
                        createdAt: nextSessionRow.created_at,
                        endedAt: nextSessionRow.ended_at,
                        lastActiveAt: nextSessionRow.last_active_at,
                    },
                } satisfies OfflineOperation);

                return entryRecord;
            },
        );
    }

    async updateSessionEntry(
        userId: UUID,
        entryId: string,
        patch: {
            status?: "open" | "solved" | "incorrect" | "revealed";
            dismissed?: boolean;
            draftAnswer?: string;
            selectedChoice?: number | null;
            eliminatedChoices?: readonly number[];
            wrongAnswers?: readonly string[];
            wrongLabels?: readonly string[];
            hintsUsed?: number;
            assisted?: boolean;
            elapsedMs?: number;
            submissionId?: number | null;
            submissionClientKey?: UUID | null;
            completedAt?: string | null;
        },
    ): Promise<void> {
        const operationId = this.#newId();
        const stamp = this.#clock.stamp(this.#now());
        const now = stamp.occurredAt;

        await this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.packageMembership, STORE.sessions, STORE.sessionEntries, STORE.outbox],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const existing = await tx.get<SessionEntryRecord>(STORE.sessionEntries, [userId, entryId]);
                if (!existing) return;
                const session = await tx.get<SessionRecord>(STORE.sessions, [userId, existing.sessionId]);
                if (!session) return;

                const nextRow: PracticeSessionEntryRow = {
                    ...existing.row,
                    status: patch.status ?? existing.row.status,
                    dismissed: patch.dismissed !== undefined ? patch.dismissed : existing.row.dismissed,
                    draft_answer: patch.draftAnswer !== undefined ? patch.draftAnswer : existing.row.draft_answer,
                    selected_choice:
                        patch.selectedChoice !== undefined ? patch.selectedChoice : existing.row.selected_choice,
                    eliminated_choices:
                        patch.eliminatedChoices !== undefined
                            ? [...patch.eliminatedChoices]
                            : existing.row.eliminated_choices,
                    wrong_answers:
                        patch.wrongAnswers !== undefined ? [...patch.wrongAnswers] : existing.row.wrong_answers,
                    wrong_labels: patch.wrongLabels !== undefined ? [...patch.wrongLabels] : existing.row.wrong_labels,
                    hints_used: patch.hintsUsed !== undefined ? Math.max(0, patch.hintsUsed) : existing.row.hints_used,
                    assisted: patch.assisted !== undefined ? patch.assisted : existing.row.assisted,
                    elapsed_ms:
                        patch.elapsedMs !== undefined ? Math.max(0, Math.round(patch.elapsedMs)) : existing.row.elapsed_ms,
                    submission_id: patch.submissionId !== undefined ? patch.submissionId : existing.row.submission_id,
                    completed_at: patch.completedAt !== undefined ? patch.completedAt : existing.row.completed_at,
                    updated_at: now,
                };
                const updated: SessionEntryRecord = {
                    ...existing,
                    submissionClientKey:
                        patch.submissionClientKey !== undefined
                            ? patch.submissionClientKey
                            : existing.submissionClientKey,
                    row: nextRow,
                };
                await tx.put(STORE.sessionEntries, updated);

                const wasOpen = existing.row.status === "open" && !existing.row.dismissed;
                const nowOpen = nextRow.status === "open" && !nextRow.dismissed;
                if (wasOpen !== nowOpen) {
                    await tx.put(STORE.sessions, {
                        ...session,
                        row: {
                            ...session.row,
                            unfinished_count: Math.max(0, session.row.unfinished_count + (nowOpen ? 1 : -1)),
                            updated_at: now,
                        },
                    });
                }

                const checkout = await this.#resolveCheckout(tx, userId, nextRow.canonical_id);
                const ref = sessionRefFor(session);
                const pending = await tx.getAll<OfflineOperation>(STORE.outbox, {
                    index: "byUser",
                    only: [userId],
                });
                const existingOp = pending.find(
                    (op) =>
                        op.type === "session-entry-upsert" &&
                        op.state !== "syncing" &&
                        op.payload.clientKey === updated.clientKey &&
                        sameSessionRef(op.payload.sessionRef, ref),
                );
                // If a submissionClientKey is now attached, append at a newer sequence
                // so the submission op lands before this entry upsert!
                const sequence =
                    existingOp && !patch.submissionClientKey
                        ? existingOp.sequence
                        : await this.#nextSequence(tx, userId);
                if (existingOp && sequence !== existingOp.sequence) {
                    await tx.delete(STORE.outbox, [userId, existingOp.sequence]);
                }
                await this.#putOutbox(tx, {
                    version: 2,
                    id: existingOp?.id ?? operationId,
                    userId,
                    checkoutId: checkout.checkoutId,
                    packageId: checkout.packageId,
                    sequence,
                    runtimeId: stamp.runtimeId,
                    monotonicOffsetMs: stamp.monotonicOffsetMs,
                    occurredAt: stamp.occurredAt,
                    dependsOn: existingOp?.dependsOn ?? [],
                    state: "pending",
                    type: "session-entry-upsert",
                    payload: entryUpsertPayload(ref, updated),
                } satisfies OfflineOperation);
            },
        );
    }

    async bulkDismissEntries(userId: UUID, sessionId: number, entryIds: readonly string[]): Promise<void> {
        for (const entryId of entryIds) {
            await this.updateSessionEntry(userId, entryId, { dismissed: true });
        }
        void sessionId;
    }

    // --- Submissions & Review v1 Debriefs ------------------------------------

    async recordSubmission(input: OfflineSubmissionInput): Promise<LocalSubmission> {
        const clientKey = this.#newId();
        const operationId = this.#newId();
        const stamp = this.#clock.stamp(this.#now());

        return this.#storage.transaction(
            [STORE.meta, STORE.sessions, STORE.localSubmissions, STORE.outbox],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, input.userId);
                const session =
                    input.sessionId != null
                        ? await tx.get<SessionRecord>(STORE.sessions, [input.userId, input.sessionId])
                        : undefined;
                const sessionRef = input.sessionRef ?? (session ? sessionRefFor(session) : null);

                const sequence = await this.#nextSequence(tx, input.userId);
                const submission: LocalSubmission = {
                    userId: input.userId,
                    clientKey,
                    operationId,
                    sessionId: input.sessionId,
                    packageId: input.packageId,
                    canonicalId: input.canonicalId,
                    sequence,
                    occurredAt: stamp.occurredAt,
                    selectedChoice: input.selectedChoice,
                    answer: input.answer,
                    isCorrect: input.isCorrect,
                    skipped: input.skipped,
                    flagged: input.flagged,
                    elapsedMs: Math.max(0, Math.round(input.elapsedMs)),
                    triesUsed: input.triesUsed,
                    hintsUsed: input.hintsUsed,
                    assisted: Boolean(input.assisted || input.hintsUsed > 0),
                    targetMs: input.targetMs,
                    source: input.source,
                };
                await tx.put(STORE.localSubmissions, submission);

                const operation: OfflineOperation = {
                    version: 2,
                    id: operationId,
                    userId: input.userId,
                    checkoutId: input.checkoutId,
                    packageId: input.packageId,
                    sequence,
                    runtimeId: stamp.runtimeId,
                    monotonicOffsetMs: stamp.monotonicOffsetMs,
                    occurredAt: stamp.occurredAt,
                    dependsOn: [],
                    state: "pending",
                    type: "submission",
                    payload: {
                        clientKey,
                        canonicalId: input.canonicalId,
                        selectedChoice: input.selectedChoice,
                        answer: input.answer,
                        isCorrect: input.isCorrect,
                        skipped: input.skipped,
                        flagged: input.flagged,
                        elapsedMs: submission.elapsedMs,
                        source: input.source,
                        triesUsed: input.triesUsed,
                        hintsUsed: input.hintsUsed,
                        assisted: Boolean(input.assisted || input.hintsUsed > 0),
                        targetMs: input.targetMs,
                        sessionRef,
                    },
                };
                await this.#putOutbox(tx, operation);

                if (session) {
                    const row: PracticeSessionRow = {
                        ...session.row,
                        times_seen: session.row.times_seen + 1,
                        times_skipped: session.row.times_skipped + (input.skipped ? 1 : 0),
                        times_reviewed:
                            session.row.times_reviewed + (!input.skipped && input.isCorrect !== null ? 1 : 0),
                        times_correct: session.row.times_correct + (input.isCorrect ? 1 : 0),
                        total_time_ms: session.row.total_time_ms + submission.elapsedMs,
                        last_submission_at: stamp.occurredAt,
                    };
                    await tx.put(STORE.sessions, { ...session, row });
                }

                return submission;
            },
        );
    }

    async listDebriefs(userId: UUID): Promise<ProblemDebrief[]> {
        return this.#storage.transaction(
            [STORE.meta, STORE.debriefs, STORE.debriefOverrides],
            "readonly",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const baseRows = await tx.getAll<DebriefRecord>(STORE.debriefs, {
                    index: "byUser",
                    only: [userId],
                });
                const overrides = groupByCanonical(
                    (
                        await tx.getAll<DebriefOverrideRecord>(STORE.debriefOverrides, {
                            index: "byUser",
                            only: [userId],
                        })
                    ).map((row): DebriefOverride => ({ ...row })),
                );
                const canonicalIds = new Set<number>([
                    ...baseRows.map((r) => r.canonicalId),
                    ...overrides.keys(),
                ]);
                const baseById = new Map(baseRows.map((r) => [r.canonicalId, r.debrief]));
                const result: ProblemDebrief[] = [];
                for (const cid of canonicalIds) {
                    const merged = effectiveDebrief(
                        userId,
                        cid,
                        baseById.get(cid) ?? null,
                        overrides.get(cid) ?? [],
                    );
                    if (merged) result.push(merged);
                }
                return result.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
            },
        );
    }

    async getDebrief(userId: UUID, canonicalId: number): Promise<ProblemDebrief | null> {
        return this.#storage.transaction(
            [STORE.meta, STORE.debriefs, STORE.debriefOverrides],
            "readonly",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const base = await tx.get<DebriefRecord>(STORE.debriefs, [userId, canonicalId]);
                const overrides = (
                    await tx.getAll<DebriefOverrideRecord>(STORE.debriefOverrides, {
                        index: "byUser",
                        only: [userId],
                    })
                ).filter((o) => o.canonicalId === canonicalId);
                return effectiveDebrief(userId, canonicalId, base?.debrief ?? null, overrides);
            },
        );
    }

    async setBookmark(
        userId: UUID,
        canonicalId: number,
        bookmarked: boolean,
        dependsOn: UUID[] = [],
    ): Promise<ProblemDebrief> {
        return this.#applyDebriefMutation(
            userId,
            canonicalId,
            "bookmark",
            { canonicalId, action: "bookmark", bookmarked },
            { bookmarked },
            dependsOn,
        );
    }

    async scheduleRetry(
        userId: UUID,
        canonicalId: number,
        requeueAfter: string | null,
        requeueReason: RequeueReason | null,
        dependsOn: UUID[] = [],
    ): Promise<ProblemDebrief> {
        return this.#applyDebriefMutation(
            userId,
            canonicalId,
            "schedule",
            {
                canonicalId,
                action: "schedule",
                requeueAfter,
                requeueReason: requeueAfter ? (requeueReason ?? "manual") : null,
            },
            {
                requeueAfter,
                requeueReason: requeueAfter ? (requeueReason ?? "manual") : null,
            },
            dependsOn,
        );
    }

    async saveDebriefNotes(
        userId: UUID,
        canonicalId: number,
        input: { bottleneck: Bottleneck | null; takeaway: string | null },
        dependsOn: UUID[] = [],
    ): Promise<ProblemDebrief> {
        const now = this.#now().toISOString();
        const trimmed = input.takeaway?.trim() || null;
        return this.#applyDebriefMutation(
            userId,
            canonicalId,
            "notes",
            {
                canonicalId,
                action: "notes",
                bottleneck: input.bottleneck,
                takeaway: trimmed,
                lastDebriefedAt: now,
            },
            {
                bottleneck: input.bottleneck,
                takeaway: trimmed,
                lastDebriefedAt: now,
            },
            dependsOn,
        );
    }

    async graduateProblem(userId: UUID, canonicalId: number, dependsOn: UUID[] = []): Promise<boolean> {
        const current = await this.getDebrief(userId, canonicalId);
        if (!current?.requeue_after) return false;
        await this.#applyDebriefMutation(
            userId,
            canonicalId,
            "schedule",
            { canonicalId, action: "graduate" },
            { requeueAfter: null, requeueReason: null },
            dependsOn,
        );
        return true;
    }

    async #applyDebriefMutation(
        userId: UUID,
        canonicalId: number,
        axis: DebriefOverrideAxis,
        payload: OfflineDebriefPayload,
        overrideFields: Partial<DebriefOverrideRecord>,
        dependsOn: UUID[],
    ): Promise<ProblemDebrief> {
        const operationId = this.#newId();
        const stamp = this.#clock.stamp(this.#now());

        return this.#storage.transaction(
            [STORE.meta, STORE.packages, STORE.packageMembership, STORE.debriefs, STORE.debriefOverrides, STORE.outbox],
            "readwrite",
            async (tx) => {
                await this.#requireActiveUser(tx, userId);
                const checkout = await this.#resolveCheckout(tx, userId, canonicalId);
                const pending = await tx.getAll<OfflineOperation>(STORE.outbox, {
                    index: "byUser",
                    only: [userId],
                });
                const sameAxis = (op: OfflineOperation): boolean => {
                    if (op.type !== "debrief" || op.state === "syncing" || op.payload.canonicalId !== canonicalId) {
                        return false;
                    }
                    if (axis === "schedule") {
                        return op.payload.action === "schedule" || op.payload.action === "graduate";
                    }
                    return op.payload.action === axis;
                };
                const existing = pending.find(sameAxis);
                const mergedDeps = [...new Set([...(existing?.dependsOn ?? []), ...dependsOn])].slice(
                    0,
                    SYNC_MAX_DEPENDENCIES,
                );
                const sequence = existing?.sequence ?? (await this.#nextSequence(tx, userId));
                const op: OfflineOperation = {
                    version: 2,
                    id: existing?.id ?? operationId,
                    userId,
                    checkoutId: checkout.checkoutId,
                    packageId: checkout.packageId,
                    sequence,
                    runtimeId: stamp.runtimeId,
                    monotonicOffsetMs: stamp.monotonicOffsetMs,
                    occurredAt: stamp.occurredAt,
                    dependsOn: mergedDeps,
                    state: "pending",
                    type: "debrief",
                    payload,
                };
                await this.#putOutbox(tx, op);

                await tx.put(STORE.debriefOverrides, {
                    userId,
                    canonicalId,
                    axis,
                    sequence,
                    operationId: op.id,
                    updatedAt: stamp.occurredAt,
                    ...overrideFields,
                } satisfies DebriefOverrideRecord);

                const base = await tx.get<DebriefRecord>(STORE.debriefs, [userId, canonicalId]);
                const overrides = (
                    await tx.getAll<DebriefOverrideRecord>(STORE.debriefOverrides, {
                        index: "byUser",
                        only: [userId],
                    })
                ).filter((o) => o.canonicalId === canonicalId);
                return effectiveDebrief(userId, canonicalId, base?.debrief ?? null, overrides)!;
            },
        );
    }

    /** Guest offline actions remain browser-local and never enqueue sync ops. */
    async #putOutbox(tx: OfflineTx, operation: OfflineOperation): Promise<void> {
        if (operation.userId === GUEST_OFFLINE_USER_ID) return;
        await tx.put(STORE.outbox, operation);
    }

    async #nextSequence(tx: OfflineTx, userId: UUID): Promise<number> {
        const key = META.sequence(userId);
        const row = await tx.get<MetaRecord>(STORE.meta, [key]);
        const next = ((row?.value as number | undefined) ?? 0) + 1;
        await tx.put(STORE.meta, { key, value: next } satisfies MetaRecord);
        return next;
    }

    // --- Outbox & Sync (v2) --------------------------------------------------

    async pendingOperations(userId: UUID, limit: number): Promise<OfflineOperation[]> {
        return this.#storage.transaction([STORE.meta, STORE.outbox], "readonly", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const all = (
                await tx.getAll<OfflineOperation>(STORE.outbox, {
                    index: "byUser",
                    only: [userId],
                })
            )
                .filter((op) => op.version === 2)
                .sort((a, b) => a.sequence - b.sequence);

            const batch: OfflineOperation[] = [];
            for (const operation of all) {
                if (operation.state === "failed") break;
                batch.push(operation);
                if (batch.length >= limit) break;
            }
            return batch;
        });
    }

    async pendingSyncBatches(
        userId: UUID,
        limit: number,
    ): Promise<
        {
            checkoutId: UUID;
            packageId: UUID;
            packageRevision: string;
            operations: OfflineOperation[];
        }[]
    > {
        const operations = await this.pendingOperations(userId, limit);
        return this.#storage.transaction([STORE.meta, STORE.packages], "readonly", async (tx) => {
            const groups: OfflineOperation[][] = [];
            for (const operation of operations) {
                const previous = groups.at(-1);
                if (previous?.[0].checkoutId === operation.checkoutId) previous.push(operation);
                else groups.push([operation]);
            }
            const batches = [];
            for (const batch of groups) {
                const checkoutId = batch[0]!.checkoutId;
                const row = await tx.get<MetaRecord>(STORE.meta, [META.checkout(checkoutId)]);
                const value = row?.value as
                    | { userId?: string; packageId?: string; packageRevision?: string }
                    | undefined;
                let revision = value?.packageRevision;
                if (!revision) {
                    const pkg = await tx.get<PackageRecord>(STORE.packages, [userId, batch[0]!.packageId]);
                    if (pkg?.active?.checkoutId === checkoutId) {
                        revision = pkg.active.packageRevision;
                    }
                }
                if (
                    (value?.userId !== undefined && value.userId !== userId) ||
                    (value?.packageId !== undefined && value.packageId !== batch[0]!.packageId) ||
                    typeof revision !== "string"
                ) {
                    continue;
                }
                batches.push({
                    checkoutId,
                    packageId: batch[0]!.packageId,
                    packageRevision: revision,
                    operations: batch,
                });
            }
            return batches;
        });
    }

    async markSyncing(userId: UUID, operationIds: UUID[]): Promise<void> {
        await this.#setOperationState(userId, operationIds, "syncing");
    }

    async markPending(userId: UUID, operationIds: UUID[]): Promise<void> {
        await this.#setOperationState(userId, operationIds, "pending");
    }

    async markFailed(userId: UUID, operationIds: UUID[]): Promise<void> {
        await this.#setOperationState(userId, operationIds, "failed");
    }

    async #setOperationState(userId: UUID, operationIds: UUID[], state: OfflineOperation["state"]): Promise<void> {
        const wanted = new Set(operationIds);
        await this.#storage.transaction([STORE.meta, STORE.outbox], "readwrite", async (tx) => {
            await this.#requireActiveUser(tx, userId);
            const all = await tx.getAll<OfflineOperation>(STORE.outbox, {
                index: "byUser",
                only: [userId],
            });
            for (const operation of all) {
                if (!wanted.has(operation.id)) continue;
                await tx.put(STORE.outbox, { ...operation, state });
            }
        });
    }

    async acknowledgeSync(result: OfflineSyncResponse): Promise<void> {
        const acknowledged = new Set(result.acknowledgedOperationIds);

        await this.#storage.transaction(
            [
                STORE.meta,
                STORE.packages,
                STORE.sessions,
                STORE.sessionEntries,
                STORE.localSubmissions,
                STORE.outbox,
                STORE.debriefOverrides,
                STORE.personalState,
                STORE.debriefs,
                STORE.ratings,
            ],
            "readwrite",
            async (tx) => {
                const userId = await this.#activeUser(tx);

                // 1. Apply authoritative personal progress, debriefs, ratings, player rating.
                for (const state of result.authoritative.personalStates) {
                    if (state.userId !== userId) {
                        throw new OfflineUserMismatch(userId, state.userId);
                    }
                    await tx.put(STORE.personalState, personalStateRecord(userId, state));
                }
                for (const debrief of result.authoritative.debriefs) {
                    if (debrief.user_id !== userId) {
                        throw new OfflineUserMismatch(userId, debrief.user_id);
                    }
                    await tx.put(STORE.debriefs, {
                        userId,
                        canonicalId: debrief.problem_id,
                        debrief,
                    } satisfies DebriefRecord);
                }
                for (const rating of result.authoritative.problemRatings) {
                    await tx.put(STORE.ratings, {
                        userId,
                        canonicalId: rating.canonicalId,
                        rating: rating.rating,
                        rd: rating.rd,
                        attempts: rating.attempts,
                    } satisfies RatingRecord);
                }
                if (result.authoritative.playerRating) {
                    await tx.put(STORE.meta, {
                        key: META.playerRating(userId),
                        value: result.authoritative.playerRating,
                    } satisfies MetaRecord);
                }

                // 2. Remove acknowledged outbox ops, update localSubmissions, remove debriefOverrides.
                const allOps = await tx.getAll<OfflineOperation>(STORE.outbox, {
                    index: "byUser",
                    only: [userId],
                });
                const remainingOps: OfflineOperation[] = [];
                const clearedPackages = new Set<UUID>();
                for (const op of allOps) {
                    if (acknowledged.has(op.id)) {
                        await tx.delete(STORE.outbox, [userId, op.sequence]);
                        clearedPackages.add(op.packageId);
                    } else {
                        remainingOps.push(op);
                    }
                }

                // Keep acknowledged test submissions locally (marked `synced: true`) so
                // offline test review still renders graded outcomes & scores.
                for (const sub of await tx.getAll<LocalSubmission>(STORE.localSubmissions, {
                    index: "byUser",
                    only: [userId],
                })) {
                    if (acknowledged.has(sub.operationId)) {
                        if (sub.source === "test") {
                            await tx.put(STORE.localSubmissions, { ...sub, synced: true });
                        } else {
                            await tx.delete(STORE.localSubmissions, [userId, sub.clientKey]);
                        }
                    }
                }

                for (const override of await tx.getAll<DebriefOverrideRecord>(STORE.debriefOverrides, {
                    index: "byUser",
                    only: [userId],
                })) {
                    if (acknowledged.has(override.operationId)) {
                        await tx.delete(STORE.debriefOverrides, [userId, override.canonicalId, override.axis]);
                    }
                }

                // 3. Apply serverSessionId mappings and mark test sessions "synced" ONLY
                // once every outbox operation belonging to that session has been acknowledged.
                const mappingByClient = new Map(
                    result.sessionMappings.map((m) => [m.clientSessionId, m.serverSessionId]),
                );
                const remainingClientSessionIds = new Set<string>();
                for (const op of remainingOps) {
                    if ("sessionRef" in op.payload && op.payload.sessionRef?.clientSessionId) {
                        remainingClientSessionIds.add(op.payload.sessionRef.clientSessionId);
                    }
                }
                const sessions = await tx.getAll<SessionRecord>(STORE.sessions, {
                    index: "byUser",
                    only: [userId],
                });
                for (const s of sessions) {
                    const mappedServerId = s.clientSessionId ? mappingByClient.get(s.clientSessionId) : undefined;
                    const resolvedServerId = mappedServerId ?? s.serverSessionId ?? null;
                    const isTest = isTestSettings(s.row.settings);
                    const hasRemainingOps = Boolean(
                        s.clientSessionId && remainingClientSessionIds.has(s.clientSessionId),
                    );
                    const nextTestSyncState =
                        isTest && resolvedServerId != null && !hasRemainingOps ? ("synced" as const) : s.testSyncState;
                    if (resolvedServerId !== s.serverSessionId || nextTestSyncState !== s.testSyncState) {
                        await tx.put(STORE.sessions, {
                            ...s,
                            serverSessionId: resolvedServerId,
                            ...(isTest ? { testSyncState: nextTestSyncState } : {}),
                        });
                    }
                }

                // 4. Merge authoritative workspace snapshot respecting remaining unacknowledged ops.
                await this.#mergeWorkspaceSnapshot(
                    tx,
                    userId,
                    result.authoritative.workspace,
                    result.authoritative.playerRating,
                    remainingOps,
                );

                for (const packageId of clearedPackages) {
                    const record = await tx.get<PackageRecord>(STORE.packages, [userId, packageId]);
                    if (record) {
                        await tx.put(STORE.packages, {
                            ...record,
                            lastSyncedAt: result.syncedAt,
                        });
                    }
                }
            },
        );
    }
}

function assertCount(label: string, actual: number, expected: number): void {
    if (actual !== expected) {
        throw new OfflinePackageInconsistent(`staged ${actual} ${label} but the package declared ${expected}`);
    }
}

function personalStateRecord(userId: UUID, state: OfflinePersonalState): PersonalStateRecord {
    const progress: ProblemProgress | null = state.progress;
    return {
        userId,
        canonicalId: state.canonicalId,
        progress,
        timesSeen: progress?.times_seen ?? 0,
    };
}

function sessionRefFor(record: SessionRecord): OfflineSessionRef {
    if (record.serverSessionId != null) {
        return {
            serverSessionId: record.serverSessionId,
            ...(record.clientSessionId ? { clientSessionId: record.clientSessionId } : {}),
        };
    }
    if (record.sessionId > 0) {
        return { serverSessionId: record.sessionId };
    }
    return { clientSessionId: record.clientSessionId ?? null };
}

function sameSessionRef(a: OfflineSessionRef, b: OfflineSessionRef): boolean {
    if (a.serverSessionId != null && b.serverSessionId != null) {
        return a.serverSessionId === b.serverSessionId;
    }
    if (a.clientSessionId && b.clientSessionId) {
        return a.clientSessionId === b.clientSessionId;
    }
    return false;
}

function entryUpsertPayload(ref: OfflineSessionRef, record: SessionEntryRecord) {
    const r = record.row;
    const status: "open" | "solved" | "incorrect" | "revealed" =
        r.status === "solved" || r.status === "incorrect" || r.status === "revealed" ? r.status : "open";
    return {
        sessionRef: ref,
        clientKey: record.clientKey,
        position: r.position,
        problemId: r.problem_id,
        canonicalId: r.canonical_id,
        sourceLabel: r.source_label,
        status,
        dismissed: Boolean(r.dismissed),
        draftAnswer: r.draft_answer ?? "",
        selectedChoice: r.selected_choice ?? null,
        eliminatedChoices: [...(r.eliminated_choices ?? [])],
        wrongAnswers: [...(r.wrong_answers ?? [])],
        wrongLabels: [...(r.wrong_labels ?? [])],
        hintsUsed: Math.max(0, r.hints_used ?? 0),
        assisted: Boolean(r.assisted),
        elapsedMs: Math.max(0, r.elapsed_ms ?? 0),
        submissionId: r.submission_id ?? null,
        submissionClientKey: record.submissionClientKey ?? null,
        createdAt: r.created_at,
        completedAt: r.completed_at ?? null,
    };
}

function isTestSettings(settings: unknown): boolean {
    return Boolean(
        settings &&
            typeof settings === "object" &&
            !Array.isArray(settings) &&
            (settings as Record<string, unknown>).format === "test",
    );
}

function mergePlacements<T extends { placementId: number }>(a: T[], b: T[]): T[] {
    const seen = new Set(a.map((placement) => placement.placementId));
    return [...a, ...b.filter((placement) => !seen.has(placement.placementId))];
}
