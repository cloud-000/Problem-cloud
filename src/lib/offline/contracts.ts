/**
 * Runtime parsers for the Offline v2 contracts.
 *
 * Explicit selects and runtime validation keep new database columns out of the
 * protocol. `objectOf` drops unknown keys so additive server fields stay safe.
 */

import type { Bottleneck, ProblemDebrief, RequeueReason } from "#lib/debrief.js";
import type { PlayerRating } from "#lib/library.js";
import { PROBLEM_COUPLING_KINDS, TEST_COUPLING_MODES } from "#lib/problem-response.js";
import type { ProblemProgress } from "#lib/progress.js";
import type { PracticeSessionRow } from "#lib/sessions.js";
import type { PracticeSettings } from "#lib/trainer.js";
import * as p from "./parse";
import {
    PAGE_MAX_ASSETS,
    PAGE_MAX_PLACEMENTS,
    PAGE_MAX_PROBLEMS,
    PACKAGE_MAX_CANONICALS,
    SCOPE_MAX_SERIES,
    SCOPE_MAX_TESTS,
    SCOPE_MAX_TOPICS,
    SYNC_MAX_DEPENDENCIES,
    SYNC_MAX_OPERATIONS,
} from "./limits";
import type {
    OfflineAsset,
    OfflineDebriefPayload,
    OfflineOperation,
    OfflinePackageBaseState,
    OfflinePackageCreateRequest,
    OfflinePackageCreated,
    OfflinePackageMembership,
    OfflinePackagePage,
    OfflinePackageRecords,
    OfflinePersonalState,
    OfflinePlacement,
    OfflineProblem,
    OfflineProblemRating,
    OfflineScope,
    OfflineSeriesScope,
    OfflineSessionRef,
    OfflineSyncError,
    OfflineSyncRequest,
    OfflineSyncResponse,
    OfflineTestContextBlock,
    OfflineWorkspaceSnapshot,
    PracticeQuery,
    PracticeSessionEntryRow,
} from "./types";

// --- Shared vocabulary -------------------------------------------------------

export const BOTTLENECK_VALUES = [
    "clean",
    "slow_approach",
    "missed_insight",
    "missing_technique",
    "algebra_slip",
    "misread",
    "time_out",
] as const;

export const REQUEUE_REASON_VALUES = ["missed", "skipped", "slow", "hinted", "manual"] as const;

const parseBottleneck = p.enumOf(BOTTLENECK_VALUES) as p.Parser<Bottleneck>;
const parseRequeueReason = p.enumOf(REQUEUE_REASON_VALUES) as p.Parser<RequeueReason>;

const parseProblemNumbers: p.Parser<[number, number]> = (value, path = "") => {
    const range = p.tupleOf(p.integer, p.integer)(value, path);
    if (range[0] < 1 || range[1] < range[0]) {
        throw new p.OfflineParseError(path, "expected a 1-based inclusive [lo, hi] range");
    }
    return range;
};

const parseYearRange: p.Parser<[number, number]> = (value, path = "") => {
    const range = p.tupleOf(p.integer, p.integer)(value, path);
    if (range[1] < range[0]) {
        throw new p.OfflineParseError(path, "expected an inclusive [lo, hi] year range");
    }
    return range;
};

const parseSeriesScope: p.Parser<OfflineSeriesScope> = p.objectOf<OfflineSeriesScope>({
    divisions: p.arrayOf(p.string, { max: SCOPE_MAX_TOPICS }),
    formats: p.arrayOf(p.string, { max: SCOPE_MAX_TOPICS }),
    problemNumbers: p.optional(parseProblemNumbers),
    yearRange: p.optional(parseYearRange),
});

const parsePositiveTestId: p.Parser<number> = (value, path = "") => {
    const id = p.integer(value, path);
    if (id <= 0) throw new p.OfflineParseError(path, "expected a positive integer test id");
    return id;
};

export const parseScope: p.Parser<OfflineScope> = p.objectOf<OfflineScope>({
    topic: p.arrayOf(p.nonEmptyString, { max: SCOPE_MAX_TOPICS }),
    seriesIds: p.arrayOf(p.nonEmptyString, { max: SCOPE_MAX_SERIES }),
    seriesScopes: p.recordOf(parseSeriesScope, { maxKeys: SCOPE_MAX_SERIES }),
    testIds: p.optional(p.arrayOf(parsePositiveTestId, { max: SCOPE_MAX_TESTS })),
});

export function normalizeScope(scope: OfflineScope): OfflineScope {
    const dedupe = (values: string[]) => [...new Set(values)].sort();
    const seriesIds = dedupe(scope.seriesIds);
    const seriesScopes: OfflineScope["seriesScopes"] = {};
    for (const id of seriesIds) {
        const entry = scope.seriesScopes[id];
        if (!entry) continue;
        const divisions = dedupe(entry.divisions);
        const formats = dedupe(entry.formats);
        const problemNumbers = entry.problemNumbers
            ? ([entry.problemNumbers[0], entry.problemNumbers[1]] as [number, number])
            : undefined;
        const years = entry.yearRange ? ([entry.yearRange[0], entry.yearRange[1]] as [number, number]) : undefined;
        if (divisions.length || formats.length || problemNumbers || years) {
            seriesScopes[id] = {
                divisions,
                formats,
                ...(problemNumbers ? { problemNumbers } : {}),
                ...(years ? { yearRange: years } : {}),
            };
        }
    }
    const testIds = scope.testIds
        ? [...new Set(scope.testIds.filter((id) => Number.isInteger(id) && id > 0))].sort((a, b) => a - b)
        : [];
    return {
        topic: dedupe(scope.topic),
        seriesIds,
        seriesScopes,
        ...(testIds.length > 0 ? { testIds } : {}),
    };
}

export const parseProblemProgress: p.Parser<ProblemProgress> = p.objectOf<ProblemProgress>({
    times_seen: p.nonNegativeInteger,
    times_correct: p.nonNegativeInteger,
    times_reviewed: p.nonNegativeInteger,
    times_skipped: p.nonNegativeInteger,
    last_correct: p.nullable(p.boolean),
    last_reviewed_at: p.nullable(p.isoInstant),
    last_submission_at: p.nullable(p.isoInstant),
    solved: p.boolean,
});

export const parseProblemDebrief: p.Parser<ProblemDebrief> = p.objectOf<ProblemDebrief>({
    user_id: p.uuid,
    problem_id: p.integer,
    bottleneck: p.nullable(parseBottleneck),
    takeaway: p.nullable(p.string),
    requeue_after: p.nullable(p.isoInstant),
    requeue_reason: p.nullable(parseRequeueReason),
    bookmarked: p.withDefault(p.boolean, () => false),
    last_debriefed_at: p.nullable(p.isoInstant),
    created_at: p.isoInstant,
    updated_at: p.isoInstant,
});

export const parsePlayerRating: p.Parser<PlayerRating> = p.objectOf<PlayerRating>({
    rating: p.finiteNumber,
    rd: p.finiteNumber,
    matches: p.nonNegativeInteger,
    last_match_at: p.nullable(p.isoInstant),
});

export const parsePracticeSessionRow: p.Parser<PracticeSessionRow> = ((value: unknown, path = "") => {
    const row = p.objectOf<Omit<PracticeSessionRow, "settings" | "last_active_at"> & { last_active_at?: string }>({
        created_at: p.isoInstant,
        current_elapsed_ms: p.nonNegativeInteger,
        current_position: p.withDefault(p.nonNegativeInteger, () => 0),
        current_problem_id: p.nullable(p.integer),
        ended_at: p.nullable(p.isoInstant),
        entry_count: p.withDefault(p.nonNegativeInteger, () => 0),
        goal_id: p.withDefault(p.nullable(p.integer), () => null),
        id: p.integer,
        is_ephemeral: p.withDefault(p.boolean, () => false),
        is_root: p.boolean,
        last_active_at: p.optional(p.isoInstant),
        last_submission_at: p.nullable(p.isoInstant),
        name: p.nullable(p.string),
        preset_key: p.withDefault(p.nullable(p.string), () => null),
        started_at: p.isoInstant,
        status: p.string,
        times_correct: p.nonNegativeInteger,
        times_reviewed: p.nonNegativeInteger,
        times_seen: p.nonNegativeInteger,
        times_skipped: p.nonNegativeInteger,
        total_time_ms: p.nonNegativeInteger,
        unfinished_count: p.withDefault(p.nonNegativeInteger, () => 0),
        updated_at: p.isoInstant,
        user_id: p.uuid,
    })(value, path);
    const settings = (value as Record<string, unknown>).settings ?? null;
    return {
        ...row,
        last_active_at: row.last_active_at ?? row.last_submission_at ?? row.updated_at,
        settings,
    } as PracticeSessionRow;
}) as p.Parser<PracticeSessionRow>;

export const parsePracticeSessionEntryRow: p.Parser<PracticeSessionEntryRow> = p.objectOf<PracticeSessionEntryRow>({
    id: p.integer,
    user_id: p.uuid,
    session_id: p.integer,
    position: p.integer,
    problem_id: p.integer,
    canonical_id: p.integer,
    source_label: p.string,
    status: p.string,
    dismissed: p.boolean,
    draft_answer: p.string,
    selected_choice: p.nullable(p.integer),
    eliminated_choices: p.arrayOf(p.integer),
    wrong_answers: p.arrayOf(p.string),
    wrong_labels: p.arrayOf(p.string),
    hints_used: p.nonNegativeInteger,
    assisted: p.boolean,
    elapsed_ms: p.nonNegativeInteger,
    submission_id: p.nullable(p.integer),
    client_key: p.nullable(p.string),
    created_at: p.isoInstant,
    completed_at: p.nullable(p.isoInstant),
    updated_at: p.isoInstant,
});

export const parseWorkspaceSnapshot: p.Parser<OfflineWorkspaceSnapshot> = p.objectOf<OfflineWorkspaceSnapshot>({
    activeSessionId: p.nullable(p.integer),
    sessions: p.arrayOf(parsePracticeSessionRow),
    entries: p.arrayOf(parsePracticeSessionEntryRow),
});

// --- Package creation (v2) ---------------------------------------------------

const parseProblemLimit: p.Parser<number> = (value, path = "") => {
    const limit = p.integer(value, path);
    if (limit < 1 || limit > PACKAGE_MAX_CANONICALS) {
        throw new p.OfflineParseError(path, `expected an integer from 1 to ${PACKAGE_MAX_CANONICALS}`);
    }
    return limit;
};

export const parsePackageCreateRequest: p.Parser<OfflinePackageCreateRequest> = p.objectOf<OfflinePackageCreateRequest>(
    {
        version: p.literal(2),
        packageId: p.uuid,
        requestId: p.uuid,
        deviceId: p.uuid,
        scope: parseScope,
        problemLimit: parseProblemLimit,
    },
);

export const parsePackageCreated: p.Parser<OfflinePackageCreated> = p.objectOf<OfflinePackageCreated>({
    version: p.literal(2),
    packageId: p.uuid,
    requestId: p.uuid,
    checkoutId: p.uuid,
    normalizedScope: parseScope,
    contentRevision: p.nonEmptyString,
    packageRevision: p.nonEmptyString,
    personalStateAt: p.isoInstant,
    downloadedAt: p.isoInstant,
    problemCount: p.nonNegativeInteger,
    placementCount: p.nonNegativeInteger,
    assetCount: p.nonNegativeInteger,
    estimatedBytes: p.objectOf<OfflinePackageCreated["estimatedBytes"]>({
        json: p.nonNegativeInteger,
        media: p.nullable(p.nonNegativeInteger),
        total: p.nullable(p.nonNegativeInteger),
    }),
    pageSize: p.nonNegativeInteger,
    firstCursor: p.nullable(p.nonEmptyString),
    baseState: p.objectOf<OfflinePackageBaseState>({
        playerRating: p.nullable(parsePlayerRating),
        workspace: parseWorkspaceSnapshot,
    }),
});

// --- Package records (v2) ----------------------------------------------------

const parseMembership: p.Parser<OfflinePackageMembership> = p.objectOf<OfflinePackageMembership>({
    packageId: p.uuid,
    packageRevision: p.nonEmptyString,
    canonicalId: p.integer,
});

export const parseOfflineProblem: p.Parser<OfflineProblem> = p.objectOf<OfflineProblem>({
    canonicalId: p.integer,
    contentRevision: p.nonEmptyString,
    statement: p.nullable(p.string),
    topic: p.nullable(p.string),
    choices: p.nullable(p.arrayOf(p.string)),
    answerIndex: p.nullable(p.integer),
    answerStatus: p.nullable(p.enumOf(["known", "source_missing", "not_applicable", "needs_review"])),
    officialSolutions: p.nullable(p.arrayOf(p.string)),
    verified: p.boolean,
    isComputational: p.boolean,
    responseKind: p.nullable(
        p.enumOf(["mcq", "short_answer", "proof", "construction", "estimation", "interactive", "unknown"]),
    ),
    aopsId: p.nullable(p.integer),
    tags: p.nullable(p.arrayOf(p.string)),
    quality: p.nullable(p.finiteNumber),
    notes: p.nullable(p.string),
    standalone: p.optional(p.boolean),
    couplingKind: p.optional(p.nullable(p.enumOf(PROBLEM_COUPLING_KINDS))),
    bundleKey: p.optional(p.nullable(p.string)),
    builtAt: p.isoInstant,
    assetKeys: p.arrayOf(p.nonEmptyString, { max: PAGE_MAX_ASSETS }),
});

const parseAsset: p.Parser<OfflineAsset> = p.objectOf<OfflineAsset>({
    key: p.nonEmptyString,
    url: p.nonEmptyString,
    kind: p.literal("problem-image"),
    required: p.literal(true),
});

export const parsePlacement: p.Parser<OfflinePlacement> = p.objectOf<OfflinePlacement>({
    packageRevision: p.nonEmptyString,
    placementId: p.integer,
    canonicalId: p.integer,
    testId: p.nullable(p.integer),
    problemNumber: p.integer,
    topic: p.nullable(p.string),
    test: p.nullable(
        p.objectOf<NonNullable<OfflinePlacement["test"]>>({
            name: p.string,
            seriesId: p.nullable(p.integer),
            division: p.nullable(p.string),
            format: p.nullable(p.string),
            year: p.nullable(p.integer),
            aopsCategoryId: p.nullable(p.string),
            couplingMode: p.optional(p.nullable(p.enumOf(TEST_COUPLING_MODES))),
            timeLimitSeconds: p.optional(p.nullable(p.nonNegativeInteger)),
        }),
    ),
    series: p.nullable(
        p.objectOf<NonNullable<OfflinePlacement["series"]>>({
            id: p.integer,
            name: p.string,
        }),
    ),
});

export const parseProblemRating: p.Parser<OfflineProblemRating> = p.objectOf<OfflineProblemRating>({
    canonicalId: p.integer,
    rating: p.finiteNumber,
    rd: p.finiteNumber,
    attempts: p.nonNegativeInteger,
});

export const parsePersonalState: p.Parser<OfflinePersonalState> = p.objectOf<OfflinePersonalState>({
    userId: p.uuid,
    canonicalId: p.integer,
    progress: p.nullable(parseProblemProgress),
});

export const parseTestContextBlock: p.Parser<OfflineTestContextBlock> = p.objectOf<OfflineTestContextBlock>({
    testId: p.integer,
    key: p.string,
    title: p.nullable(p.string),
    body: p.string,
    appliesFromN: p.integer,
    appliesToN: p.nullable(p.integer),
    bundleKey: p.nullable(p.string),
});

export const parseRecords: p.Parser<OfflinePackageRecords> = p.objectOf<OfflinePackageRecords>({
    memberships: p.arrayOf(parseMembership, { max: PAGE_MAX_PROBLEMS }),
    problems: p.arrayOf(parseOfflineProblem, { max: PAGE_MAX_PROBLEMS }),
    placements: p.arrayOf(parsePlacement, { max: PAGE_MAX_PLACEMENTS }),
    assets: p.arrayOf(parseAsset, { max: PAGE_MAX_ASSETS }),
    personalStates: p.arrayOf(parsePersonalState, { max: PAGE_MAX_PROBLEMS }),
    debriefs: p.withDefault(p.arrayOf(parseProblemDebrief, { max: PAGE_MAX_PROBLEMS }), () => []),
    ratings: p.arrayOf(parseProblemRating, { max: PAGE_MAX_PROBLEMS }),
    testContextBlocks: p.optional(p.arrayOf(parseTestContextBlock, { max: PAGE_MAX_PLACEMENTS })),
});

export const parsePackagePage: p.Parser<OfflinePackagePage> = p.objectOf<OfflinePackagePage>({
    version: p.literal(2),
    packageId: p.uuid,
    checkoutId: p.uuid,
    packageRevision: p.nonEmptyString,
    pageIndex: p.nonNegativeInteger,
    nextCursor: p.nullable(p.nonEmptyString),
    counts: p.objectOf<OfflinePackagePage["counts"]>({
        memberships: p.nonNegativeInteger,
        problems: p.nonNegativeInteger,
        placements: p.nonNegativeInteger,
        assets: p.nonNegativeInteger,
        personalStates: p.nonNegativeInteger,
        debriefs: p.nonNegativeInteger,
        ratings: p.nonNegativeInteger,
    }),
    checksum: p.nonEmptyString,
    records: parseRecords,
});

export function countsAgree(page: OfflinePackagePage): boolean {
    const { counts, records } = page;
    return (
        counts.memberships === records.memberships.length &&
        counts.problems === records.problems.length &&
        counts.placements === records.placements.length &&
        counts.assets === records.assets.length &&
        counts.personalStates === records.personalStates.length &&
        counts.debriefs === records.debriefs.length &&
        counts.ratings === records.ratings.length
    );
}

// --- Queries (v2) ------------------------------------------------------------

const parseCountRange = p.tupleOf(p.nonNegativeInteger, p.nonNegativeInteger);

export const parsePracticeQuery: p.Parser<PracticeQuery> = p.objectOf<PracticeQuery>({
    version: p.literal(2),
    intent: p.literal("practice"),
    userId: p.uuid,
    packageIds: p.arrayOf(p.uuid),
    filters: p.objectOf<PracticeQuery["filters"]>({
        topic: p.arrayOf(p.string, { max: SCOPE_MAX_TOPICS }),
        tags: p.optional(p.arrayOf(p.string)),
        tagGroups: p.optional(p.arrayOf(p.arrayOf(p.string))),
        tagMatch: p.optional(p.enumOf(["any", "all"])),
        seriesIds: p.arrayOf(p.string, { max: SCOPE_MAX_SERIES }),
        seriesScopes: p.recordOf(parseSeriesScope, {
            maxKeys: SCOPE_MAX_SERIES,
        }),
        ratingBand: p.nullable(p.tupleOf(p.finiteNumber, p.finiteNumber)),
        verifiedOnly: p.boolean,
        computational: p.nullable(p.boolean),
        answerAvailability: p.enumOf(["with", "without", "any"]),
        solutionAvailability: p.enumOf(["with", "without", "any"]),
        timesSeen: p.nullable(parseCountRange),
        timesReviewed: p.nullable(parseCountRange),
        timesCorrect: p.nullable(parseCountRange),
        timesSkipped: p.nullable(parseCountRange),
        lastSubmissionCutoff: p.nullable(p.isoInstant),
        lastSubmissionWindow: p.enumOf(["within", "outside"]),
        lastOutcome: p.enumOf(["any", "correct", "incorrect"]),
    }),
    excludeCanonicalIds: p.arrayOf(p.integer),
    order: p.objectOf<PracticeQuery["order"]>({
        kind: p.enumOf(["seeded-random", "nearest-rating", "oldest"]),
        seed: p.nonEmptyString,
        ratingCenter: p.nullable(p.finiteNumber),
    }),
    limit: p.nonNegativeInteger,
});

// --- Outbox operations (v2) --------------------------------------------------

const parseSessionRef: p.Parser<OfflineSessionRef> = p.objectOf<OfflineSessionRef>({
    serverSessionId: p.optional(p.nullable(p.integer)),
    clientSessionId: p.optional(p.nullable(p.uuid)),
});

const parseSettingsObject: p.Parser<PracticeSettings> = ((value: unknown, path = "") => {
    if (value == null || typeof value !== "object" || Array.isArray(value)) {
        throw new p.OfflineParseError(path, "expected a settings object");
    }
    return value as PracticeSettings;
}) as p.Parser<PracticeSettings>;

const parseDebriefPayload: p.Parser<OfflineDebriefPayload> = p.unionOn<"action", OfflineDebriefPayload>("action", {
    bookmark: p.objectOf({
        canonicalId: p.integer,
        action: p.literal("bookmark"),
        bookmarked: p.boolean,
    }),
    schedule: p.objectOf({
        canonicalId: p.integer,
        action: p.literal("schedule"),
        requeueAfter: p.nullable(p.isoInstant),
        requeueReason: p.nullable(parseRequeueReason),
    }),
    notes: p.objectOf({
        canonicalId: p.integer,
        action: p.literal("notes"),
        bottleneck: p.nullable(parseBottleneck),
        takeaway: p.nullable(p.string),
        lastDebriefedAt: p.isoInstant,
    }),
    graduate: p.objectOf({
        canonicalId: p.integer,
        action: p.literal("graduate"),
    }),
});

const operationBase = {
    version: p.literal(2) as p.Parser<2>,
    id: p.uuid,
    userId: p.uuid,
    checkoutId: p.uuid,
    packageId: p.uuid,
    sequence: p.nonNegativeInteger,
    runtimeId: p.uuid,
    monotonicOffsetMs: p.finiteNumber,
    occurredAt: p.isoInstant,
    dependsOn: p.arrayOf(p.uuid, { max: SYNC_MAX_DEPENDENCIES }),
    state: p.enumOf(["pending", "syncing", "failed"]),
};

export const parseOperation: p.Parser<OfflineOperation> = p.unionOn<"type", OfflineOperation>("type", {
    submission: p.objectOf({
        ...operationBase,
        type: p.literal("submission"),
        payload: p.objectOf({
            clientKey: p.uuid,
            canonicalId: p.integer,
            selectedChoice: p.nullable(p.integer),
            answer: p.nullable(p.string),
            isCorrect: p.nullable(p.boolean),
            skipped: p.boolean,
            flagged: p.boolean,
            elapsedMs: p.nonNegativeInteger,
            source: p.enumOf(["practice", "review", "test"]),
            triesUsed: p.nonNegativeInteger,
            hintsUsed: p.nonNegativeInteger,
            assisted: p.optional(p.boolean),
            targetMs: p.nullable(p.nonNegativeInteger),
            sessionRef: p.optional(p.nullable(parseSessionRef)),
        }),
    }),
    debrief: p.objectOf({
        ...operationBase,
        type: p.literal("debrief"),
        payload: parseDebriefPayload,
    }),
    "session-upsert": p.objectOf({
        ...operationBase,
        type: p.literal("session-upsert"),
        payload: p.objectOf({
            sessionRef: parseSessionRef,
            presetKey: p.optional(p.nullable(p.string)),
            goalId: p.optional(p.nullable(p.integer)),
            isEphemeral: p.optional(p.boolean),
            name: p.optional(p.nullable(p.string)),
            settings: p.optional(parseSettingsObject),
            currentPosition: p.optional(p.nonNegativeInteger),
            status: p.optional(p.enumOf(["active", "ended"])),
            createdAt: p.optional(p.isoInstant),
            endedAt: p.optional(p.nullable(p.isoInstant)),
            lastActiveAt: p.optional(p.isoInstant),
        }),
    }),
    "session-delete": p.objectOf({
        ...operationBase,
        type: p.literal("session-delete"),
        payload: p.objectOf({
            sessionRef: parseSessionRef,
        }),
    }),
    "session-entry-upsert": p.objectOf({
        ...operationBase,
        type: p.literal("session-entry-upsert"),
        payload: p.objectOf({
            sessionRef: parseSessionRef,
            clientKey: p.nonEmptyString,
            position: p.integer,
            problemId: p.integer,
            canonicalId: p.integer,
            sourceLabel: p.string,
            status: p.enumOf(["open", "solved", "incorrect", "revealed"]),
            dismissed: p.boolean,
            draftAnswer: p.string,
            selectedChoice: p.nullable(p.integer),
            eliminatedChoices: p.arrayOf(p.integer),
            wrongAnswers: p.arrayOf(p.string),
            wrongLabels: p.arrayOf(p.string),
            hintsUsed: p.nonNegativeInteger,
            assisted: p.boolean,
            elapsedMs: p.nonNegativeInteger,
            submissionId: p.optional(p.nullable(p.integer)),
            submissionClientKey: p.optional(p.nullable(p.uuid)),
            createdAt: p.isoInstant,
            completedAt: p.nullable(p.isoInstant),
        }),
    }),
    "active-session": p.objectOf({
        ...operationBase,
        type: p.literal("active-session"),
        payload: p.objectOf({
            sessionRef: parseSessionRef,
        }),
    }),
});

// --- Sync (v2) ---------------------------------------------------------------

export const parseSyncRequest: p.Parser<OfflineSyncRequest> = p.objectOf<OfflineSyncRequest>({
    version: p.literal(2),
    deviceId: p.uuid,
    checkoutId: p.uuid,
    packageId: p.uuid,
    packageRevision: p.nonEmptyString,
    operations: p.arrayOf(parseOperation, { max: SYNC_MAX_OPERATIONS }),
});

export const parseSyncResponse: p.Parser<OfflineSyncResponse> = p.objectOf<OfflineSyncResponse>({
    version: p.literal(2),
    status: p.literal("applied"),
    checkoutId: p.uuid,
    acknowledgedOperationIds: p.arrayOf(p.uuid),
    submissions: p.arrayOf(
        p.objectOf<OfflineSyncResponse["submissions"][number]>({
            clientKey: p.uuid,
            submissionId: p.integer,
            createdAt: p.isoInstant,
            occurredAt: p.isoInstant,
        }),
    ),
    sessionMappings: p.arrayOf(
        p.objectOf<OfflineSyncResponse["sessionMappings"][number]>({
            clientSessionId: p.uuid,
            serverSessionId: p.integer,
        }),
    ),
    overlaps: p.arrayOf(
        p.objectOf<OfflineSyncResponse["overlaps"][number]>({
            canonicalId: p.integer,
            kind: p.enumOf(["activity_since_download", "debrief_updated_since_download"]),
        }),
    ),
    authoritative: p.objectOf<OfflineSyncResponse["authoritative"]>({
        playerRating: p.nullable(parsePlayerRating),
        personalStates: p.arrayOf(parsePersonalState),
        debriefs: p.arrayOf(parseProblemDebrief),
        problemRatings: p.arrayOf(parseProblemRating),
        workspace: parseWorkspaceSnapshot,
    }),
    syncedAt: p.isoInstant,
});

export const parseSyncError: p.Parser<OfflineSyncError> = p.objectOf<OfflineSyncError>({
    version: p.literal(2),
    status: p.literal("error"),
    code: p.enumOf([
        "auth_required",
        "owner_mismatch",
        "checkout_invalid",
        "package_revision_invalid",
        "batch_too_large",
        "operation_invalid",
        "conflict",
        "temporary",
    ]),
    retryable: p.boolean,
    operationId: p.optional(p.uuid),
    message: p.string,
});

export function parseSyncResult(value: unknown, path = ""): OfflineSyncResponse | OfflineSyncError {
    const status = (value as { status?: unknown })?.status;
    return status === "error" ? parseSyncError(value, path) : parseSyncResponse(value, path);
}
