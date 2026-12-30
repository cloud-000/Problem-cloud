/**
 * Client-side guest offline package downloader.
 *
 * Guests never call `/api/offline/packages` (which creates authenticated
 * `offline_checkouts` rows and materializes personal DB state). Instead, this
 * module builds valid Offline v2 packages directly from public catalog reads
 * (`problems`, `tests`, `test_context_blocks`, `problem_ratings`) and commits
 * them into IndexedDB under the isolated `GUEST_OFFLINE_USER_ID` namespace.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { fetchTestContextBlocks, TESTS_EMBED, type ProblemRow } from "#lib/library.js";
import { fetchTestProblems } from "#lib/trainer.js";
import { randomUUID } from "#lib/uuid.js";
import { problemAssets } from "./assets";
import { canonicalByteLength, pageChecksum } from "./checksum";
import { normalizeScope } from "./contracts";
import type { DownloadProgress } from "./download";
import {
    GUEST_MAX_DOWNLOAD_PROBLEMS,
    GUEST_OFFLINE_USER_ID,
    PAGE_MAX_PROBLEMS,
} from "./limits";
import type { OfflineRepository } from "./repository";
import type {
    OfflineAsset,
    OfflinePackageCreated,
    OfflinePackageMembership,
    OfflinePackagePage,
    OfflinePackageRecords,
    OfflinePersonalState,
    OfflinePlacement,
    OfflineProblem,
    OfflineProblemRating,
    OfflineScope,
    OfflineTestContextBlock,
    UUID,
} from "./types";

type Supabase = SupabaseClient<Database>;

async function fetchPublicRatings(
    supabase: Supabase,
    canonicalIds: number[],
): Promise<OfflineProblemRating[]> {
    if (canonicalIds.length === 0) return [];
    const { data, error } = await supabase
        .from("problem_ratings")
        .select("problem_id, rating, rd, attempts")
        .eq("scope", "overall")
        .in("problem_id", canonicalIds);
    if (error || !data) return [];
    return data.map((row) => ({
        canonicalId: row.problem_id,
        rating: row.rating,
        rd: row.rd,
        attempts: row.attempts,
    }));
}

async function fetchTestMetadata(
    supabase: Supabase,
    testIds: number[],
): Promise<
    Map<
        number,
        {
            name: string;
            seriesId: number | null;
            seriesName: string | null;
            division: string | null;
            format: string | null;
            year: number | null;
            aopsCategoryId: string | null;
            couplingMode: NonNullable<OfflinePlacement["test"]>["couplingMode"];
            timeLimitSeconds: number | null;
        }
    >
> {
    const map = new Map<
        number,
        {
            name: string;
            seriesId: number | null;
            seriesName: string | null;
            division: string | null;
            format: string | null;
            year: number | null;
            aopsCategoryId: string | null;
            couplingMode: NonNullable<OfflinePlacement["test"]>["couplingMode"];
            timeLimitSeconds: number | null;
        }
    >();
    if (testIds.length === 0) return map;
    const { data } = await supabase
        .from("tests")
        .select("id, name, series_id, division, format, year, aops_category_id, coupling_mode, time_limit_seconds, series(name)")
        .in("id", testIds);
    for (const row of (data ?? []) as Array<{
        id: number;
        name: string;
        series_id: number | null;
        division: string | null;
        format: string | null;
        year: number | null;
        aops_category_id: string | null;
        coupling_mode: NonNullable<OfflinePlacement["test"]>["couplingMode"];
        time_limit_seconds: number | null;
        series: { name: string } | null;
    }>) {
        map.set(row.id, {
            name: row.name,
            seriesId: row.series_id,
            seriesName: row.series?.name ?? null,
            division: row.division,
            format: row.format,
            year: row.year,
            aopsCategoryId: row.aops_category_id,
            couplingMode: row.coupling_mode ?? null,
            timeLimitSeconds: row.time_limit_seconds ?? null,
        });
    }
    return map;
}

async function fetchPublicScopeProblems(
    supabase: Supabase,
    scope: OfflineScope,
    limit: number,
): Promise<ProblemRow[]> {
    const capped = Math.max(1, Math.min(GUEST_MAX_DOWNLOAD_PROBLEMS, Math.round(limit)));
    let query = supabase
        .from("problems")
        .select(`*, ${TESTS_EMBED}`)
        .not("statement", "is", null)
        .eq("standalone", true);

    if (scope.seriesIds.length === 0) {
        query = query.is("canonical_id", null);
    }

    if (scope.topic.length > 0) {
        query = query.in("topic", scope.topic);
    }

    let singleSeriesNumberRange: [number, number] | null = null;
    if (scope.seriesIds.length > 0) {
        const numericSeriesIds = scope.seriesIds.map(Number).filter((id) => Number.isInteger(id) && id > 0);
        if (numericSeriesIds.length === 0) return [];
        const { data: testRows, error: testError } = await supabase
            .from("tests")
            .select("id, series_id, division, format, year")
            .in("series_id", numericSeriesIds);
        if (testError) throw testError;

        const matchingTestIds: number[] = [];
        for (const t of testRows ?? []) {
            const sScope = scope.seriesScopes[String(t.series_id)];
            if (sScope) {
                if (sScope.divisions.length > 0 && (!t.division || !sScope.divisions.includes(t.division))) continue;
                if (sScope.formats.length > 0 && (!t.format || !sScope.formats.includes(t.format))) continue;
                if (sScope.yearRange && (t.year == null || t.year < sScope.yearRange[0] || t.year > sScope.yearRange[1])) {
                    continue;
                }
            }
            matchingTestIds.push(t.id);
        }
        if (matchingTestIds.length === 0) return [];
        query = query.in("test_id", matchingTestIds);
        if (numericSeriesIds.length === 1) {
            const nums = scope.seriesScopes[String(numericSeriesIds[0])]?.problemNumbers;
            if (nums) singleSeriesNumberRange = nums;
        }
    }

    if (singleSeriesNumberRange) {
        query = query.gte("n", singleSeriesNumberRange[0] - 1).lte("n", singleSeriesNumberRange[1] - 1);
    }

    const fetchLimit = Object.values(scope.seriesScopes).some((s) => Boolean(s.problemNumbers)) && !singleSeriesNumberRange
        ? Math.min(500, capped * 6)
        : capped * 2;
    const { data, error } = await query.order("id", { ascending: false }).limit(fetchLimit);
    if (error) throw error;
    const rows = ((data ?? []) as unknown as ProblemRow[]).filter((p) => Boolean(p.statement?.trim()));

    const seenCanonical = new Set<number>();
    const filtered: ProblemRow[] = [];
    for (const p of rows) {
        const seriesId = p.tests?.series_id;
        if (seriesId != null) {
            const sScope = scope.seriesScopes[String(seriesId)];
            if (sScope?.problemNumbers) {
                const displayed = p.n + 1;
                if (displayed < sScope.problemNumbers[0] || displayed > sScope.problemNumbers[1]) continue;
            }
        }
        const cid = p.canonical_id ?? p.id;
        if (seenCanonical.has(cid)) continue;
        seenCanonical.add(cid);
        filtered.push(p);
        if (filtered.length >= capped) break;
    }

    return filtered;
}

async function commitPublicProblemsAsPackage(input: {
    supabase: Supabase;
    repository: OfflineRepository;
    packageId?: UUID;
    scope: OfflineScope;
    rows: ProblemRow[];
    contextBlocks: OfflineTestContextBlock[];
    signal?: AbortSignal;
    onProgress?: (progress: DownloadProgress) => void;
}): Promise<UUID> {
    const { supabase, repository, signal, onProgress } = input;
    const normalizedScope = normalizeScope(input.scope);

    const status = await repository.ensureGuestUser();
    if (status === "owner-mismatch") {
        const message =
            "This browser currently holds a signed-in account's offline data. Sign out or use that account to manage downloads.";
        onProgress?.({ state: "failed", message });
        throw new Error(message);
    }

    if (input.rows.length === 0) {
        const message = "No matching problems were found to download.";
        onProgress?.({ state: "failed", message });
        throw new Error(message);
    }

    const packageId = input.packageId ?? randomUUID();
    const requestId = randomUUID();
    const checkoutId = randomUUID();
    const packageRevision = randomUUID();
    const contentRevision = `guest-${packageRevision}`;
    const now = new Date().toISOString();

    const canonicalIds = [...new Set(input.rows.map((row) => row.canonical_id ?? row.id))];
    const testIds = [...new Set(input.rows.map((row) => row.test_id).filter((id): id is number => id != null))];
    const [ratings, testMetaById] = await Promise.all([
        fetchPublicRatings(supabase, canonicalIds),
        fetchTestMetadata(supabase, testIds),
    ]);

    if (signal?.aborted) throw signal.reason;

    const canonicalRowById = new Map<number, ProblemRow>();
    for (const row of input.rows) {
        const cid = row.canonical_id ?? row.id;
        if (!canonicalRowById.has(cid) || row.id === cid) {
            canonicalRowById.set(cid, row);
        }
    }

    // Build OfflineProblem + asset lists
    const seenAssets = new Set<string>();
    const allAssets: OfflineAsset[] = [];
    const offlineProblems: OfflineProblem[] = [];

    for (const cid of canonicalIds) {
        const row = canonicalRowById.get(cid)!;
        const assets = await problemAssets({
            statement: row.statement,
            choices: row.choices,
            officialSolutions: row.official_solutions,
        });
        for (const asset of assets) {
            if (seenAssets.has(asset.key)) continue;
            seenAssets.add(asset.key);
            allAssets.push(asset);
        }
        offlineProblems.push({
            canonicalId: cid,
            contentRevision,
            statement: row.statement ?? null,
            topic: row.topic ?? null,
            choices: row.choices ?? null,
            answerIndex: row.answer_index != null && row.answer_index >= 0 ? row.answer_index : null,
            answerStatus: (row.answer_status as OfflineProblem["answerStatus"]) ?? null,
            officialSolutions: row.official_solutions ?? null,
            verified: Boolean(row.verified),
            isComputational: Boolean(row.is_computational),
            responseKind: (row.response_kind as OfflineProblem["responseKind"]) ?? null,
            aopsId: row.aops_id ?? null,
            tags: row.tags ?? null,
            quality: row.quality ?? null,
            notes: row.notes ?? null,
            standalone: row.standalone ?? true,
            couplingKind: (row.coupling_kind as OfflineProblem["couplingKind"]) ?? null,
            bundleKey: row.bundle_key ?? null,
            builtAt: row.built_at ?? now,
            assetKeys: assets.map((a) => a.key),
        });
    }

    const placements: OfflinePlacement[] = input.rows.map((row) => {
        const cid = row.canonical_id ?? row.id;
        const meta = row.test_id != null ? testMetaById.get(row.test_id) : undefined;
        const seriesId = meta?.seriesId ?? row.tests?.series_id ?? null;
        const seriesName = meta?.seriesName ?? row.tests?.series?.name ?? null;
        return {
            packageRevision,
            placementId: row.id,
            canonicalId: cid,
            testId: row.test_id ?? null,
            problemNumber: row.n,
            topic: row.topic ?? null,
            test:
                row.test_id != null
                    ? {
                          name: meta?.name ?? row.tests?.name ?? "Test",
                          seriesId,
                          division: meta?.division ?? row.tests?.division ?? null,
                          format: meta?.format ?? row.tests?.format ?? null,
                          year: meta?.year ?? null,
                          aopsCategoryId: meta?.aopsCategoryId ?? row.tests?.aops_category_id ?? null,
                          couplingMode:
                              (meta?.couplingMode ??
                                  (row.tests?.coupling_mode as NonNullable<OfflinePlacement["test"]>["couplingMode"]) ??
                                  null),
                          timeLimitSeconds: meta?.timeLimitSeconds ?? null,
                      }
                    : null,
            series: seriesId != null && seriesName ? { id: seriesId, name: seriesName } : null,
        };
    });

    const memberships: OfflinePackageMembership[] = canonicalIds.map((cid) => ({
        packageId,
        packageRevision,
        canonicalId: cid,
    }));

    const personalStates: OfflinePersonalState[] = canonicalIds.map((cid) => ({
        userId: GUEST_OFFLINE_USER_ID,
        canonicalId: cid,
        progress: null,
    }));

    // Chunk cleanly into pages of at most PAGE_MAX_PROBLEMS (250) so even
    // very large multi-part tests never violate per-page limits.
    const ratingByCanonical = new Map(ratings.map((r) => [r.canonicalId, r]));
    const placementsByCanonical = new Map<number, OfflinePlacement[]>();
    for (const pl of placements) {
        const list = placementsByCanonical.get(pl.canonicalId);
        if (list) list.push(pl);
        else placementsByCanonical.set(pl.canonicalId, [pl]);
    }
    const assetByKey = new Map(allAssets.map((a) => [a.key, a]));

    const pageCount = Math.max(1, Math.ceil(offlineProblems.length / PAGE_MAX_PROBLEMS));
    const pages: OfflinePackagePage[] = [];
    let totalJsonBytes = 0;
    const emittedAssets = new Set<string>();

    for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
        const sliceProblems = offlineProblems.slice(
            pageIndex * PAGE_MAX_PROBLEMS,
            (pageIndex + 1) * PAGE_MAX_PROBLEMS,
        );
        const sliceCids = new Set(sliceProblems.map((p) => p.canonicalId));
        const sliceMemberships = memberships.filter((m) => sliceCids.has(m.canonicalId));
        const slicePlacements = sliceProblems.flatMap((p) => placementsByCanonical.get(p.canonicalId) ?? []);
        const slicePersonalStates = personalStates.filter((ps) => sliceCids.has(ps.canonicalId));
        const sliceRatings = sliceProblems
            .map((p) => ratingByCanonical.get(p.canonicalId))
            .filter((r): r is OfflineProblemRating => Boolean(r));
        const sliceAssets: OfflineAsset[] = [];
        for (const p of sliceProblems) {
            for (const key of p.assetKeys) {
                if (emittedAssets.has(key)) continue;
                const asset = assetByKey.get(key);
                if (asset) {
                    emittedAssets.add(key);
                    sliceAssets.push(asset);
                }
            }
        }
        const pageTestIds = new Set(slicePlacements.map((pl) => pl.testId).filter((id): id is number => id != null));
        const sliceContextBlocks =
            pageIndex === 0
                ? input.contextBlocks.filter((b) => pageTestIds.has(b.testId) || pageCount === 1)
                : input.contextBlocks.filter((b) => pageTestIds.has(b.testId));

        const records: OfflinePackageRecords = {
            memberships: sliceMemberships,
            problems: sliceProblems,
            placements: slicePlacements,
            assets: sliceAssets,
            personalStates: slicePersonalStates,
            debriefs: [],
            ratings: sliceRatings,
            ...(sliceContextBlocks.length > 0 ? { testContextBlocks: sliceContextBlocks } : {}),
        };
        const pageInput = {
            packageId,
            checkoutId,
            packageRevision,
            pageIndex,
            records,
        };
        const checksum = await pageChecksum(pageInput);
        totalJsonBytes += canonicalByteLength(pageInput);

        pages.push({
            version: 2,
            packageId,
            checkoutId,
            packageRevision,
            pageIndex,
            nextCursor: pageIndex + 1 < pageCount ? String(pageIndex + 1) : null,
            counts: {
                memberships: records.memberships.length,
                problems: records.problems.length,
                placements: records.placements.length,
                assets: records.assets.length,
                personalStates: records.personalStates.length,
                debriefs: 0,
                ratings: records.ratings.length,
            },
            checksum,
            records,
        });
    }

    const totalProblems = pages.reduce((sum, p) => sum + p.counts.problems, 0);
    const totalPlacements = pages.reduce((sum, p) => sum + p.counts.placements, 0);
    const totalAssets = pages.reduce((sum, p) => sum + p.counts.assets, 0);

    const created: OfflinePackageCreated = {
        version: 2,
        packageId,
        requestId,
        checkoutId,
        normalizedScope,
        contentRevision,
        packageRevision,
        personalStateAt: now,
        downloadedAt: now,
        problemCount: totalProblems,
        placementCount: totalPlacements,
        assetCount: totalAssets,
        estimatedBytes: { json: totalJsonBytes, media: null, total: null },
        pageSize: PAGE_MAX_PROBLEMS,
        firstCursor: pages.length > 0 ? "0" : null,
        baseState: {
            playerRating: null,
            workspace: {
                activeSessionId: null,
                sessions: [],
                entries: [],
            },
        },
    };

    let committed = false;
    try {
        await repository.beginPackage(created);
        let stagedProblems = 0;
        let stagedBytes = 0;
        for (const page of pages) {
            if (signal?.aborted) throw signal.reason;
            await repository.stagePackagePage(page);
            stagedProblems += page.counts.problems;
            stagedBytes += canonicalByteLength(page.records);
            onProgress?.({
                state: "fetching-package",
                problems: stagedProblems,
                totalProblems: created.problemCount,
                bytes: stagedBytes,
            });
        }
        await repository.commitPackage({
            packageId,
            checkoutId,
            packageRevision,
            expectedProblems: created.problemCount,
            expectedPlacements: created.placementCount,
            expectedAssets: created.assetCount,
        });
        committed = true;
        onProgress?.({ state: "ready" });
        return packageId;
    } catch (error) {
        if (!committed) {
            await repository.abortStagingPackage(packageId).catch(() => undefined);
        }
        onProgress?.({
            state: "failed",
            message: error instanceof Error ? error.message : "Could not download for offline use.",
        });
        throw error;
    }
}

export async function downloadGuestTestPackage(input: {
    supabase: Supabase;
    repository: OfflineRepository;
    testId: number;
    seriesId?: number | null;
    packageId?: UUID;
    signal?: AbortSignal;
    onProgress?: (progress: DownloadProgress) => void;
}): Promise<UUID> {
    input.onProgress?.({ state: "estimating" });
    const [rows, blocks] = await Promise.all([
        fetchTestProblems(input.supabase, input.testId),
        fetchTestContextBlocks(input.supabase, input.testId).catch(() => []),
    ]);
    const contextBlocks: OfflineTestContextBlock[] = blocks.map((b) => ({
        testId: input.testId,
        key: b.key,
        title: b.title,
        body: b.body,
        appliesFromN: b.applies_from_n,
        appliesToN: b.applies_to_n,
        bundleKey: b.bundle_key,
    }));
    const seriesIds =
        input.seriesId != null
            ? [String(input.seriesId)]
            : rows[0]?.tests?.series_id != null
              ? [String(rows[0].tests.series_id)]
              : [];

    return commitPublicProblemsAsPackage({
        supabase: input.supabase,
        repository: input.repository,
        packageId: input.packageId,
        scope: {
            topic: [],
            seriesIds,
            seriesScopes: {},
            testIds: [input.testId],
        },
        rows,
        contextBlocks,
        signal: input.signal,
        onProgress: input.onProgress,
    });
}

export async function downloadGuestScopePackage(input: {
    supabase: Supabase;
    repository: OfflineRepository;
    scope: OfflineScope;
    problemLimit?: number;
    packageId?: UUID;
    signal?: AbortSignal;
    onProgress?: (progress: DownloadProgress) => void;
}): Promise<UUID> {
    input.onProgress?.({ state: "estimating" });
    const limit = Math.min(GUEST_MAX_DOWNLOAD_PROBLEMS, Math.max(1, input.problemLimit ?? 25));
    const rows = await fetchPublicScopeProblems(input.supabase, input.scope, limit);
    return commitPublicProblemsAsPackage({
        supabase: input.supabase,
        repository: input.repository,
        packageId: input.packageId,
        scope: input.scope,
        rows,
        contextBlocks: [],
        signal: input.signal,
        onProgress: input.onProgress,
    });
}
