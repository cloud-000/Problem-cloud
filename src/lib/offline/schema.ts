/**
 * The versioned offline database schema (Offline v2).
 *
 * Every record is keyed by `userId`. The active offline user is a separate
 * pointer in `meta`, never an inference from whichever record happens to exist.
 *
 * Upgrades are additive and transactional: v4 adds stores for Review v1
 * (`debriefs`, `stagedDebriefs`, `debriefOverrides`) and Practice v2
 * (`sessionEntries`) while keeping existing store names intact so older v1
 * databases open cleanly and mark v1 packages `incompatible`.
 */

import type { Bottleneck, ProblemDebrief, RequeueReason } from "#lib/debrief.js";
import type { PlayerRating } from "#lib/library.js";
import type { ProblemProgress } from "#lib/progress.js";
import type { PracticeSessionRow } from "#lib/sessions.js";
import type {
    OfflineOperation,
    OfflinePackageBaseState,
    OfflinePlacement,
    OfflineProblem,
    OfflineScope,
    OfflineTestSyncState,
    PackageState,
    PracticeSessionEntryRow,
    UUID,
} from "./types";

export const OFFLINE_DB_NAME = "problem-cloud-offline";
/**
 * V4 introduces Offline v2: Practice v2 sessions + ordered entries, Review v1
 * debriefs + overrides, and retired SM-2 / mastery / engagement cleanup.
 * Packages written under schemaVersion < 4 are surfaced as `incompatible`.
 */
export const OFFLINE_SCHEMA_VERSION = 4;

export type IndexSchema = {
    name: string;
    keyPath: string[];
    unique?: boolean;
};

export type StoreSchema = {
    name: string;
    keyPath: string[];
    indexes: IndexSchema[];
    /** The schema version this store first appeared in. */
    since: number;
};

export const STORE = {
    packages: "packages",
    packageMembership: "packageMembership",
    problems: "problems",
    placements: "placements",
    assets: "assets",
    ratings: "ratings",
    personalState: "personalState",
    debriefs: "debriefs",
    stagedRatings: "stagedRatings",
    stagedPersonalState: "stagedPersonalState",
    stagedDebriefs: "stagedDebriefs",
    sessions: "sessions",
    sessionEntries: "sessionEntries",
    localSubmissions: "localSubmissions",
    debriefOverrides: "debriefOverrides",
    outbox: "outbox",
    meta: "meta",
} as const;

export type StoreName = (typeof STORE)[keyof typeof STORE];

export const OFFLINE_STORES: StoreSchema[] = [
    {
        name: STORE.packages,
        keyPath: ["userId", "packageId"],
        since: 1,
        indexes: [
            { name: "byUser", keyPath: ["userId"] },
            { name: "byUserState", keyPath: ["userId", "state"] },
            { name: "byUserActiveRevision", keyPath: ["userId", "activeRevision"] },
        ],
    },
    {
        name: STORE.packageMembership,
        keyPath: ["userId", "packageRevision", "canonicalId"],
        since: 1,
        indexes: [
            { name: "byRevision", keyPath: ["userId", "packageRevision"] },
            { name: "byCanonical", keyPath: ["userId", "canonicalId"] },
        ],
    },
    {
        name: STORE.problems,
        keyPath: ["userId", "contentRevision", "canonicalId"],
        since: 1,
        indexes: [
            { name: "byCanonical", keyPath: ["userId", "canonicalId"] },
            { name: "byUserContent", keyPath: ["userId", "contentRevision"] },
            { name: "byContentTopic", keyPath: ["userId", "contentRevision", "topic"] },
        ],
    },
    {
        name: STORE.placements,
        keyPath: ["userId", "packageRevision", "placementId"],
        since: 1,
        indexes: [
            { name: "byRevision", keyPath: ["userId", "packageRevision"] },
            {
                name: "byRevisionCanonical",
                keyPath: ["userId", "packageRevision", "canonicalId"],
            },
            { name: "byRevisionTest", keyPath: ["userId", "packageRevision", "testId"] },
            {
                name: "byRevisionSeries",
                keyPath: ["userId", "packageRevision", "seriesId"],
            },
        ],
    },
    {
        name: STORE.assets,
        keyPath: ["userId", "packageRevision", "key"],
        since: 1,
        indexes: [{ name: "byRevision", keyPath: ["userId", "packageRevision"] }],
    },
    {
        name: STORE.ratings,
        keyPath: ["userId", "canonicalId"],
        since: 1,
        indexes: [
            { name: "byUser", keyPath: ["userId"] },
            { name: "byUserRating", keyPath: ["userId", "rating"] },
        ],
    },
    {
        name: STORE.personalState,
        keyPath: ["userId", "canonicalId"],
        since: 1,
        indexes: [
            { name: "byUser", keyPath: ["userId"] },
            { name: "byUserTimesSeen", keyPath: ["userId", "timesSeen"] },
        ],
    },
    {
        name: STORE.debriefs,
        keyPath: ["userId", "canonicalId"],
        since: 4,
        indexes: [{ name: "byUser", keyPath: ["userId"] }],
    },
    {
        name: STORE.stagedRatings,
        keyPath: ["userId", "packageRevision", "canonicalId"],
        since: 1,
        indexes: [{ name: "byRevision", keyPath: ["userId", "packageRevision"] }],
    },
    {
        name: STORE.stagedPersonalState,
        keyPath: ["userId", "packageRevision", "canonicalId"],
        since: 1,
        indexes: [{ name: "byRevision", keyPath: ["userId", "packageRevision"] }],
    },
    {
        name: STORE.stagedDebriefs,
        keyPath: ["userId", "packageRevision", "canonicalId"],
        since: 4,
        indexes: [{ name: "byRevision", keyPath: ["userId", "packageRevision"] }],
    },
    {
        name: STORE.sessions,
        keyPath: ["userId", "sessionId"],
        since: 1,
        indexes: [
            { name: "byUser", keyPath: ["userId"] },
            { name: "byUserStatus", keyPath: ["userId", "status"] },
            { name: "byClientSession", keyPath: ["userId", "clientSessionId"], unique: true },
        ],
    },
    {
        name: STORE.sessionEntries,
        keyPath: ["userId", "entryId"],
        since: 4,
        indexes: [
            { name: "byUser", keyPath: ["userId"] },
            { name: "byUserSession", keyPath: ["userId", "sessionId"] },
            { name: "byUserClientKey", keyPath: ["userId", "clientKey"] },
        ],
    },
    {
        name: STORE.localSubmissions,
        keyPath: ["userId", "clientKey"],
        since: 1,
        indexes: [
            { name: "byUser", keyPath: ["userId"] },
            { name: "byUserSession", keyPath: ["userId", "sessionId"] },
            { name: "byUserCanonical", keyPath: ["userId", "canonicalId"] },
        ],
    },
    {
        name: STORE.debriefOverrides,
        keyPath: ["userId", "canonicalId", "axis"],
        since: 4,
        indexes: [
            { name: "byUser", keyPath: ["userId"] },
            { name: "byUserSequence", keyPath: ["userId", "sequence"] },
        ],
    },
    {
        name: STORE.outbox,
        keyPath: ["userId", "sequence"],
        since: 1,
        indexes: [
            { name: "byUser", keyPath: ["userId"] },
            { name: "byUserState", keyPath: ["userId", "state"] },
            { name: "byOperationId", keyPath: ["id"], unique: true },
        ],
    },
    { name: STORE.meta, keyPath: ["key"], since: 1, indexes: [] },
];

export const ALL_STORES: string[] = OFFLINE_STORES.map((store) => store.name);

// --- Durable record shapes ---------------------------------------------------

export type PackageRevisionRecord = {
    checkoutId: UUID;
    requestId: UUID;
    packageRevision: string;
    contentRevision: string;
    scope: OfflineScope;
    personalStateAt: string;
    downloadedAt: string;
    problemCount: number;
    placementCount: number;
    assetCount: number;
    byteCount: number;
};

export type StagingRecord = PackageRevisionRecord & {
    baseState: OfflinePackageBaseState;
    nextPageIndex: number;
    pages: { pageIndex: number; checksum: string }[];
    complete: boolean;
    staged: {
        memberships: number;
        problems: number;
        placements: number;
        assets: number;
        personalStates: number;
        debriefs: number;
        ratings: number;
    };
    bytes: number;
};

export type PackageRecord = {
    userId: UUID;
    packageId: UUID;
    state: Exclude<PackageState, "stale">;
    activeRevision: string | null;
    active: PackageRevisionRecord | null;
    staging: StagingRecord | null;
    schemaVersion: number;
    lastSyncedAt: string | null;
};

export type MembershipRecord = {
    userId: UUID;
    packageId: UUID;
    packageRevision: string;
    canonicalId: number;
};

export type ProblemRecord = {
    userId: UUID;
    contentRevision: string;
    canonicalId: number;
    topic: string;
    problem: OfflineProblem;
};

export type PlacementRecord = {
    userId: UUID;
    packageRevision: string;
    placementId: number;
    canonicalId: number;
    testId: number;
    seriesId: number;
    placement: OfflinePlacement;
};

export type AssetRecord = {
    userId: UUID;
    packageRevision: string;
    key: string;
    url: string;
};

export type RatingRecord = {
    userId: UUID;
    canonicalId: number;
    rating: number;
    rd: number;
    attempts: number;
};

export type StagedRatingRecord = RatingRecord & { packageRevision: string };

export type PersonalStateRecord = {
    userId: UUID;
    canonicalId: number;
    progress: ProblemProgress | null;
    timesSeen: number;
};

export type StagedPersonalStateRecord = PersonalStateRecord & {
    packageRevision: string;
};

export type DebriefRecord = {
    userId: UUID;
    canonicalId: number;
    debrief: ProblemDebrief;
};

export type StagedDebriefRecord = DebriefRecord & {
    packageRevision: string;
};

export type DebriefOverrideAxis = "bookmark" | "schedule" | "notes";

export type DebriefOverrideRecord = {
    userId: UUID;
    canonicalId: number;
    axis: DebriefOverrideAxis;
    sequence: number;
    operationId: UUID;
    updatedAt: string;
    bookmarked?: boolean;
    requeueAfter?: string | null;
    requeueReason?: RequeueReason | null;
    bottleneck?: Bottleneck | null;
    takeaway?: string | null;
    lastDebriefedAt?: string | null;
};

export type SessionRecord = {
    userId: UUID;
    sessionId: number;
    clientSessionId?: UUID;
    serverSessionId?: number | null;
    status: string;
    row: PracticeSessionRow;
    playerRating: PlayerRating | null;
    /** Explicit sync lifecycle for local offline test sessions. */
    testSyncState?: OfflineTestSyncState;
    /** Preferred package/checkout to attach when explicitly syncing a local test. */
    testPackageId?: UUID | null;
    testCheckoutId?: UUID | null;
};

export type SessionEntryRecord = {
    userId: UUID;
    entryId: string;
    sessionId: number;
    clientKey: string;
    submissionClientKey?: UUID | null;
    row: PracticeSessionEntryRow;
};

export type OutboxRecord = OfflineOperation;

export type MetaRecord = { key: string; value: unknown };

export const META = {
    activeUser: "activeUser",
    schemaVersion: "schemaVersion",
    sequence: (userId: UUID) => `sequence:${userId}`,
    localSessionSequence: (userId: UUID) => `localSessionSequence:${userId}`,
    localEntrySequence: (userId: UUID) => `localEntrySequence:${userId}`,
    activeSessionId: (userId: UUID) => `activeSessionId:${userId}`,
    playerRating: (userId: UUID) => `playerRating:${userId}`,
    runtime: "runtime",
    deviceId: "deviceId",
    checkout: (checkoutId: UUID) => `checkout:${checkoutId}`,
    testContextBlocks: (userId: UUID, revision: string) => `testContextBlocks:${userId}:${revision}`,
} as const;
