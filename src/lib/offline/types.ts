import type { Bottleneck, ProblemDebrief, RequeueReason } from "#lib/debrief.js";
import type { PlayerRating } from "#lib/library.js";
import type { ProblemSort } from "#lib/library/problem-order.js";
import type { ProblemCouplingKind, TestCouplingMode } from "#lib/problem-response.js";
import type { ProblemStatus } from "#lib/problem-status.js";
import type { ProblemProgress } from "#lib/progress.js";
import type { PracticeSessionRow } from "#lib/sessions.js";
import type { TagMatchMode } from "#lib/tags.js";
import type { PracticeSettings, Range } from "#lib/trainer.js";
import type { Tables } from "#lib/types/database.types.js";

export type { ProblemCouplingKind, TestCouplingMode } from "#lib/problem-response.js";

export type UUID = string;
export type ISOInstant = string;
export type Cursor = string;

export type PracticeSessionEntryRow = Tables<"practice_session_entries">;

export type OfflineSeriesScope = {
    divisions: string[];
    formats: string[];
    /** 1-based inclusive range; omit when the slider is the full number line. */
    problemNumbers?: [number, number];
    /** Inclusive `[min, max]` on `tests.year`; omit when the slider is the full span. */
    yearRange?: [number, number];
};

export type OfflineScope = {
    topic: string[];
    seriesIds: string[];
    seriesScopes: Record<string, OfflineSeriesScope>;
    /** Explicit whole-test ids to download completely (including coupled/bundled items). */
    testIds?: number[];
};

export type PackageState = "staging" | "ready" | "stale" | "incompatible";

// --- Workspace snapshot ------------------------------------------------------

export type OfflineWorkspaceSnapshot = {
    activeSessionId: number | null;
    sessions: PracticeSessionRow[];
    entries: PracticeSessionEntryRow[];
};

// --- Package creation and download (v2) --------------------------------------

export type OfflinePackageCreateRequest = {
    version: 2;
    /** Stable logical package, edited/refreshed over time. Browser-owned. */
    packageId: UUID;
    /** Fresh per materialization attempt; idempotency key for retries. */
    requestId: UUID;
    deviceId: UUID;
    scope: OfflineScope;
    /** Explicit maximum membership selected from the matching scope. */
    problemLimit: number;
};

export type OfflinePackageBaseState = {
    playerRating: PlayerRating | null;
    workspace: OfflineWorkspaceSnapshot;
};

export type OfflinePackageCreated = {
    version: 2;
    packageId: UUID;
    requestId: UUID;
    checkoutId: UUID;
    normalizedScope: OfflineScope;
    contentRevision: string;
    packageRevision: string;
    personalStateAt: ISOInstant;
    downloadedAt: ISOInstant;
    problemCount: number;
    placementCount: number;
    assetCount: number;
    estimatedBytes: {
        json: number;
        media: number | null;
        total: number | null;
    };
    pageSize: number;
    firstCursor: Cursor | null;
    /** Frozen server state captured in the materialization transaction. */
    baseState: OfflinePackageBaseState;
};

export type OfflinePackageMembership = {
    packageId: UUID;
    packageRevision: string;
    canonicalId: number;
};

export type OfflineAnswerStatus = "known" | "source_missing" | "not_applicable" | "needs_review";

export type OfflineResponseKind =
    "mcq" | "short_answer" | "proof" | "construction" | "estimation" | "interactive" | "unknown";

/**
 * Durable problem projection. `choices` stays as overloaded here as in Postgres
 * (a 1-element array is the free-response answer key) — readers gate on
 * `isMultipleChoice()`.
 */
export type OfflineProblem = {
    canonicalId: number;
    contentRevision: string;
    statement: string | null;
    topic: string | null;
    choices: string[] | null;
    answerIndex: number | null;
    answerStatus: OfflineAnswerStatus | null;
    officialSolutions: string[] | null;
    verified: boolean;
    isComputational: boolean;
    responseKind: OfflineResponseKind | null;
    aopsId: number | null;
    tags: string[] | null;
    quality: number | null;
    notes: string | null;
    standalone?: boolean;
    couplingKind?: ProblemCouplingKind | null;
    bundleKey?: string | null;
    builtAt: ISOInstant;
    /** Every image the statement, choices, or solutions reference. */
    assetKeys: string[];
};

export type OfflineAsset = {
    /** Base64url SHA-256 of the normalized absolute URL. */
    key: string;
    url: string;
    kind: "problem-image";
    required: true;
};

export type OfflinePlacement = {
    packageRevision: string;
    placementId: number;
    canonicalId: number;
    testId: number | null;
    problemNumber: number;
    topic: string | null;
    test: {
        name: string;
        seriesId: number | null;
        division: string | null;
        format: string | null;
        year: number | null;
        aopsCategoryId: string | null;
        couplingMode?: TestCouplingMode | null;
        timeLimitSeconds?: number | null;
    } | null;
    series: { id: number; name: string } | null;
};

export type OfflineProblemRating = {
    canonicalId: number;
    rating: number;
    rd: number;
    attempts: number;
};

export type OfflinePersonalState = {
    userId: UUID;
    canonicalId: number;
    progress: ProblemProgress | null;
};

export type OfflineTestContextBlock = {
    testId: number;
    key: string;
    title: string | null;
    body: string;
    appliesFromN: number;
    appliesToN: number | null;
    bundleKey: string | null;
};

export type OfflinePackageRecords = {
    memberships: OfflinePackageMembership[];
    problems: OfflineProblem[];
    placements: OfflinePlacement[];
    assets: OfflineAsset[];
    personalStates: OfflinePersonalState[];
    debriefs: ProblemDebrief[];
    ratings: OfflineProblemRating[];
    testContextBlocks?: OfflineTestContextBlock[];
};

export type OfflineDownloadedTestSummary = {
    testId: number;
    name: string;
    seriesId: number | null;
    seriesName: string | null;
    division: string | null;
    format: string | null;
    year: number | null;
    timeLimitSeconds: number | null;
    couplingMode: TestCouplingMode | null;
    problemCount: number;
    /** True when the test was downloaded as an explicit whole-test package. */
    isCompletePaper: boolean;
    packageId: UUID;
};

export type OfflineTestSyncState = "local" | "queued" | "synced";

export type OfflinePackagePage = {
    version: 2;
    packageId: UUID;
    checkoutId: UUID;
    packageRevision: string;
    pageIndex: number;
    nextCursor: Cursor | null;
    counts: {
        memberships: number;
        problems: number;
        placements: number;
        assets: number;
        personalStates: number;
        debriefs: number;
        ratings: number;
    };
    /** base64url SHA-256 over the RFC 8785 canonicalization; see `checksum.ts`. */
    checksum: string;
    records: OfflinePackageRecords;
};

export type OfflinePackageManifest = {
    packageId: UUID;
    userId: UUID;
    scope: OfflineScope;
    contentRevision: string;
    packageRevision: string;
    requestId: UUID;
    checkoutId: UUID;
    personalStateAt: ISOInstant;
    downloadedAt: ISOInstant;
    schemaVersion: number;
    problemCount: number;
    placementCount: number;
    assetCount: number;
    byteCount: number;
    state: PackageState;
    lastSyncedAt: ISOInstant | null;
    pendingOperations: number;
};

// --- Local queries (v2) ------------------------------------------------------

export type SharedLocalQuery = {
    version: 2;
    userId: UUID;
    packageIds: UUID[];
};

// Kept compositional because the icon subset scanner intentionally treats any
// exact Material Symbol string in source as a glyph request.
export type BrowseIntent = `brow${"se"}`;
export const BROWSE_INTENT: BrowseIntent = ["brow", "se"].join("") as BrowseIntent;

export type PracticeQuery = SharedLocalQuery & {
    intent: "practice";
    filters: {
        topic: string[];
        tags?: string[];
        tagGroups?: string[][];
        tagMatch?: TagMatchMode;
        seriesIds: string[];
        seriesScopes: Record<string, OfflineSeriesScope>;
        ratingBand: [number, number] | null;
        verifiedOnly: boolean;
        computational: boolean | null;
        answerAvailability: "with" | "without" | "any";
        solutionAvailability: "with" | "without" | "any";
        timesSeen: Range | null;
        timesReviewed: Range | null;
        timesCorrect: Range | null;
        timesSkipped: Range | null;
        lastSubmissionCutoff: ISOInstant | null;
        lastSubmissionWindow: "within" | "outside";
        lastOutcome: "any" | "correct" | "incorrect";
    };
    excludeCanonicalIds: number[];
    order: {
        kind: "seeded-random" | "nearest-rating" | "oldest";
        seed: string;
        ratingCenter: number | null;
    };
    limit: number;
};

export type BrowseQuery = SharedLocalQuery & {
    intent: BrowseIntent;
    filters: {
        search?: string;
        testId?: number;
        seriesId?: number;
        topic?: string[];
        tags?: string[];
        tagMatch?: TagMatchMode;
        difficulty?: [number, number];
        quality?: [number, number];
        isComputational?: boolean | null;
        verified?: boolean | null;
        reviewStatus?: ProblemStatus[];
        divisions?: string[];
        formats?: string[];
        problemNumbers?: [number, number];
        year?: [number, number];
    };
    sort?: ProblemSort;
    seed?: number;
    playerRating?: number | null;
    offset: number;
    limit: number;
};

export type LocalQuery = PracticeQuery | BrowseQuery;

export type OfflineBrowseProblem = {
    canonicalId: number;
    problem: OfflineProblem;
    placement: OfflinePlacement;
    rating: OfflineProblemRating | null;
    progress: ProblemProgress | null;
    debrief: ProblemDebrief | null;
    progressIsProvisional: boolean;
};

export type BrowseQueryResult =
    | { status: "ok"; problems: OfflineBrowseProblem[]; availableCount: number }
    | { status: "not_downloaded"; problems: []; missing: { topic: string[]; seriesIds: string[] } }
    | { status: "package_unavailable"; problems: []; reason: "missing" | "staging" | "incompatible" };

export type OfflinePracticeProblem = {
    canonicalId: number;
    problem: OfflineProblem;
    sourcePackageIds: UUID[];
    placements: OfflinePlacement[];
    rating: OfflineProblemRating | null;
    progress: ProblemProgress | null;
    debrief: ProblemDebrief | null;
    progressIsProvisional: boolean;
};

export type PracticeQueryResult =
    | { status: "ok"; problems: OfflinePracticeProblem[]; availableCount: number }
    | { status: "exhausted"; problems: []; availableCount: 0 }
    | {
          status: "not_downloaded";
          problems: [];
          missing: { topic: string[]; seriesIds: string[] };
      }
    | {
          status: "package_unavailable";
          problems: [];
          reason: "missing" | "staging" | "incompatible";
      };

// --- Outbox (v2) -------------------------------------------------------------

export type OfflineSessionRef = {
    serverSessionId?: number | null;
    clientSessionId?: UUID | null;
};

export type OfflineSubmissionPayload = {
    clientKey: UUID;
    canonicalId: number;
    selectedChoice: number | null;
    answer: string | null;
    isCorrect: boolean | null;
    skipped: boolean;
    flagged: boolean;
    elapsedMs: number;
    source: "practice" | "review" | "test";
    triesUsed: number;
    hintsUsed: number;
    assisted?: boolean;
    targetMs: number | null;
    sessionRef?: OfflineSessionRef | null;
};

export type OfflineDebriefPayload =
    | {
          canonicalId: number;
          action: "bookmark";
          bookmarked: boolean;
      }
    | {
          canonicalId: number;
          action: "schedule";
          requeueAfter: ISOInstant | null;
          requeueReason: RequeueReason | null;
      }
    | {
          canonicalId: number;
          action: "notes";
          bottleneck: Bottleneck | null;
          takeaway: string | null;
          lastDebriefedAt: ISOInstant;
      }
    | {
          canonicalId: number;
          action: "graduate";
      };

export type OfflineSessionUpsertPayload = {
    sessionRef: OfflineSessionRef;
    presetKey?: string | null;
    goalId?: number | null;
    isEphemeral?: boolean;
    name?: string | null;
    settings?: PracticeSettings;
    currentPosition?: number;
    status?: "active" | "ended";
    createdAt?: ISOInstant;
    endedAt?: ISOInstant | null;
    lastActiveAt?: ISOInstant;
};

export type OfflineSessionDeletePayload = {
    sessionRef: OfflineSessionRef;
};

export type OfflineSessionEntryUpsertPayload = {
    sessionRef: OfflineSessionRef;
    clientKey: string;
    position: number;
    problemId: number;
    canonicalId: number;
    sourceLabel: string;
    status: "open" | "solved" | "incorrect" | "revealed";
    dismissed: boolean;
    draftAnswer: string;
    selectedChoice: number | null;
    eliminatedChoices: number[];
    wrongAnswers: string[];
    wrongLabels: string[];
    hintsUsed: number;
    assisted: boolean;
    elapsedMs: number;
    submissionId?: number | null;
    submissionClientKey?: UUID | null;
    createdAt: ISOInstant;
    completedAt: ISOInstant | null;
};

export type OfflineActiveSessionPayload = {
    sessionRef: OfflineSessionRef;
};

export type OfflineOperationType =
    | "submission"
    | "debrief"
    | "session-upsert"
    | "session-delete"
    | "session-entry-upsert"
    | "active-session";

export type OfflineOperationBase = {
    version: 2;
    id: UUID;
    userId: UUID;
    checkoutId: UUID;
    packageId: UUID;
    sequence: number;
    runtimeId: UUID;
    monotonicOffsetMs: number;
    occurredAt: ISOInstant;
    dependsOn: UUID[];
    state: "pending" | "syncing" | "failed";
};

export type OfflineOperation = OfflineOperationBase &
    (
        | { type: "submission"; payload: OfflineSubmissionPayload }
        | { type: "debrief"; payload: OfflineDebriefPayload }
        | { type: "session-upsert"; payload: OfflineSessionUpsertPayload }
        | { type: "session-delete"; payload: OfflineSessionDeletePayload }
        | { type: "session-entry-upsert"; payload: OfflineSessionEntryUpsertPayload }
        | { type: "active-session"; payload: OfflineActiveSessionPayload }
    );

/** Local half of an unsynced submission used by the progress overlay. */
export type LocalSubmission = {
    userId: UUID;
    clientKey: UUID;
    operationId: UUID;
    sessionId: number | null;
    packageId: UUID;
    canonicalId: number;
    sequence: number;
    occurredAt: ISOInstant;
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
    source: "practice" | "review" | "test";
    /** True for completed test submissions kept locally for offline review after syncing. */
    synced?: boolean;
};

// --- Sync (v2) ---------------------------------------------------------------

export type OfflineSyncRequest = {
    version: 2;
    deviceId: UUID;
    checkoutId: UUID;
    packageId: UUID;
    packageRevision: string;
    operations: OfflineOperation[];
};

export type OfflineSyncOverlap = {
    canonicalId: number;
    kind: "activity_since_download" | "debrief_updated_since_download";
};

export type OfflineSessionMapping = {
    clientSessionId: UUID;
    serverSessionId: number;
};

export type OfflineSyncResponse = {
    version: 2;
    status: "applied";
    checkoutId: UUID;
    acknowledgedOperationIds: UUID[];
    submissions: {
        clientKey: UUID;
        submissionId: number;
        createdAt: ISOInstant;
        occurredAt: ISOInstant;
    }[];
    sessionMappings: OfflineSessionMapping[];
    overlaps: OfflineSyncOverlap[];
    authoritative: {
        playerRating: PlayerRating | null;
        personalStates: OfflinePersonalState[];
        debriefs: ProblemDebrief[];
        problemRatings: OfflineProblemRating[];
        workspace: OfflineWorkspaceSnapshot;
    };
    syncedAt: ISOInstant;
};

export type OfflineSyncErrorCode =
    | "auth_required"
    | "owner_mismatch"
    | "checkout_invalid"
    | "package_revision_invalid"
    | "batch_too_large"
    | "operation_invalid"
    | "conflict"
    | "temporary";

export type OfflineSyncError = {
    version: 2;
    status: "error";
    code: OfflineSyncErrorCode;
    retryable: boolean;
    operationId?: UUID;
    message: string;
};

// --- Repository inputs -------------------------------------------------------

export type OfflineSubmissionInput = {
    userId: UUID;
    packageId: UUID;
    checkoutId: UUID;
    sessionId: number | null;
    sessionRef?: OfflineSessionRef | null;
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
    source: "practice" | "review" | "test";
    /** True for completed test submissions kept locally for offline review after syncing. */
    synced?: boolean;
};

export type OfflineDebriefInput = {
    userId: UUID;
    packageId: UUID;
    checkoutId: UUID;
    payload: OfflineDebriefPayload;
    dependsOn?: UUID[];
};

export type OfflineCommitPackageInput = {
    packageId: UUID;
    checkoutId: UUID;
    packageRevision: string;
    expectedProblems: number;
    expectedPlacements: number;
    expectedAssets: number;
};

export interface OfflinePackageInstaller {
    beginPackage(created: OfflinePackageCreated): Promise<void>;
    stagePackagePage(page: OfflinePackagePage): Promise<void>;
    commitPackage(input: OfflineCommitPackageInput): Promise<void>;
    abortStagingPackage(packageId: UUID): Promise<void>;
}
