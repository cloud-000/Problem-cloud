/**
 * The offline module's public surface (Offline v2).
 */

export * from "./types";
export * from "./limits";
export { OfflineParseError, tryParse, type Parser } from "./parse";
export {
    BOTTLENECK_VALUES,
    REQUEUE_REASON_VALUES,
    countsAgree,
    normalizeScope,
    parseOperation,
    parsePackageCreated,
    parsePackagePage,
    parsePracticeQuery,
    parseProblemDebrief,
    parseProblemProgress,
    parseScope,
    parseSyncError,
    parseSyncRequest,
    parseSyncResponse,
    parseSyncResult,
    parseWorkspaceSnapshot,
} from "./contracts";
export {
    assetKey,
    canonicalByteLength,
    canonicalJson,
    normalizeAssetUrl,
    pageChecksum,
    sha256Base64Url,
} from "./checksum";
export { assetKeysAgree, problemAssetKeys, problemAssets, problemImageUrls } from "./assets";
export { OfflineClock, offlineClock, newUUID, type LocalEventStamp } from "./clock";
export {
    effectiveDebrief,
    effectiveProgress,
    groupByCanonical,
    hasPriorActivity,
    type DebriefOverride,
    type EffectiveProgress,
} from "./overlay";
export {
    candidateIsMultipleChoice,
    candidateMatchesScope,
    coverageOf,
    matchesAttributes,
    missingCoverage,
    orderCandidates,
    placementMatchesScope,
    practiceEligible,
    runPracticeQuery,
    seededRank,
    toPracticeProblem,
    type QueryCandidate,
} from "./query";
export { OFFLINE_DB_NAME, OFFLINE_SCHEMA_VERSION, OFFLINE_STORES, STORE, type StoreName } from "./schema";
export { OfflineQuotaExceeded, OfflineStorageUnavailable, type OfflineStorage, type OfflineTx } from "./storage";
export { createMemoryStorage, type MemoryStorage } from "./memory";
export { createIdbStorage, createOfflineStorage, indexedDBAvailable, openOfflineDatabase, upgradeSchema } from "./idb";
export {
    MEDIA_CACHE_PREFIX,
    OfflineAssetUnavailable,
    cacheStorageAvailable,
    createCacheStorageMediaStore,
    createMemoryMediaStore,
    mediaCacheName,
    type OfflineMediaStore,
} from "./media";
export {
    OfflinePackageInconsistent,
    OfflinePackageTooLarge,
    OfflineRepository,
    OfflineUserMismatch,
    type OfflineRepositoryOptions,
} from "./repository";
export { canFlush, isOffline, nextConnectivity, type ConnectivityEvent, type ConnectivityState } from "./connectivity";
export { downloadGuestScopePackage, downloadGuestTestPackage } from "./guest-download";
