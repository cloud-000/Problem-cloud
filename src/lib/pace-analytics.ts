import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import {
    contestBandsForSeries,
    isSlowSolve,
    resolveTargetPace,
    type ContestBand,
} from "#lib/pacing.js";
import {
    BOTTLENECK_LABELS,
    requeueStateFor,
    type Bottleneck,
    type ProblemDebrief,
} from "#lib/debrief.js";

type Supabase = SupabaseClient<Database>;

/** Lightweight submission + placement row for pace, band, and trend analytics. */
export type PaceSubmissionRow = {
    id: number;
    problem_id: number;
    canonical_id: number;
    n: number;
    topic: string | null;
    series_id: number | null;
    series_name: string | null;
    test_format: string | null;
    is_correct: boolean | null;
    skipped: boolean;
    elapsed_ms: number | null;
    tries_used: number;
    hints_used: number;
    target_ms: number | null;
    source: string | null;
    created_at: string;
};

export type BandPaceRow = {
    band: ContestBand;
    distinctProblems: number;
    graded: number;
    correct: number;
    coldGraded: number;
    coldCorrect: number;
    coldAccuracy: number | null;
    onPaceCorrect: number;
    onPaceRate: number | null;
    slowCount: number;
    medianTimeMs: number | null;
    paceRatio: number | null;
};

export type AimeProjection = {
    projectedScore: number;
    firstFiveMinutes: number;
    firstFiveTargetMinutes: number;
    coveredBands: number;
    biggestLever: {
        bandLabel: string;
        currentMinutes: number;
        targetMinutes: number;
        minutesSaved: number;
    } | null;
};

export type WeeklyPacePoint = {
    weekStartIso: string;
    label: string;
    graded: number;
    correct: number;
    onPaceCorrect: number;
    coldAccuracy: number | null;
    medianTimeMs: number | null;
};

export type TopicPaceRow = {
    topic: string;
    distinctProblems: number;
    graded: number;
    coldAccuracy: number | null;
    onPaceRate: number | null;
    medianTimeMs: number | null;
    slowCount: number;
};

export type BottleneckStat = {
    bottleneck: Bottleneck;
    label: string;
    count: number;
    share: number;
};

export type HomeTrainingPulse = {
    weekSolved: number;
    prevWeekSolved: number;
    weekDelta: number;
    onPaceRate30d: number | null;
    onPaceSample30d: number;
    needsDebriefCount: number;
    dueResolveCount: number;
    focusBand: {
        seriesId: number;
        seriesName: string;
        bandLabel: string;
        medianTimeMs: number;
        targetSeconds: number;
        deltaMs: number | null;
    } | null;
};

export function median(values: number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1
        ? sorted[mid]
        : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function effectiveTargetSeconds(row: PaceSubmissionRow): number {
    if (row.target_ms != null && row.target_ms > 0) {
        return Math.round(row.target_ms / 1000);
    }
    return resolveTargetPace({
        n: row.n,
        tests: {
            format: row.test_format,
            series: row.series_name ? { name: row.series_name } : null,
        },
    }).seconds;
}

function isColdAttempt(row: PaceSubmissionRow): boolean {
    return (row.tries_used ?? 0) === 0 && (row.hints_used ?? 0) === 0;
}

function isGraded(row: PaceSubmissionRow): boolean {
    return !row.skipped && row.is_correct !== null;
}

function isOnPaceColdSolve(row: PaceSubmissionRow, targetSeconds: number): boolean {
    if (!isGraded(row) || row.is_correct !== true) return false;
    if ((row.hints_used ?? 0) > 0) return false;
    if (row.elapsed_ms == null || row.elapsed_ms <= 0) return true;
    return !isSlowSolve(row.elapsed_ms, targetSeconds);
}

/**
 * Group submissions into contest problem-number bands with median time,
 * cold accuracy, and on-pace solve rate.
 */
export function computeBandBreakdown(
    rows: PaceSubmissionRow[],
    seriesName: string,
    format?: string | null,
): BandPaceRow[] {
    const bands = contestBandsForSeries(seriesName, format);
    if (!bands) return [];

    // Identify first graded attempt per canonical problem for true cold accuracy.
    const firstGradedId = firstGradedIds(rows);

    return bands.map((band) => {
        const matching = rows.filter((r) => {
            const num = r.n + 1;
            return num >= band.minNumber && num <= band.maxNumber;
        });
        const distinct = new Set(matching.map((r) => r.canonical_id));
        const gradedRows = matching.filter(isGraded);
        const correctRows = gradedRows.filter((r) => r.is_correct === true);
        const firstRows = gradedRows.filter((r) => firstGradedId.has(r.id));
        const coldCorrect = firstRows.filter(
            (r) => r.is_correct === true && isColdAttempt(r),
        ).length;
        const times = gradedRows
            .map((r) => r.elapsed_ms)
            .filter((t): t is number => t != null && t > 0);
        const med = median(times);
        const onPaceCorrect = gradedRows.filter((r) =>
            isOnPaceColdSolve(r, band.targetSeconds),
        ).length;
        const slowCount = gradedRows.filter(
            (r) =>
                r.elapsed_ms != null &&
                r.elapsed_ms > 0 &&
                isSlowSolve(r.elapsed_ms, band.targetSeconds),
        ).length;

        return {
            band,
            distinctProblems: distinct.size,
            graded: gradedRows.length,
            correct: correctRows.length,
            coldGraded: firstRows.length,
            coldCorrect,
            coldAccuracy: firstRows.length > 0 ? coldCorrect / firstRows.length : null,
            onPaceCorrect,
            onPaceRate: gradedRows.length > 0 ? onPaceCorrect / gradedRows.length : null,
            slowCount,
            medianTimeMs: med,
            paceRatio: med != null ? med / (band.targetSeconds * 1000) : null,
        };
    });
}

/**
 * Estimate expected AIME score on a 180-minute clock from observed band
 * accuracy and median times (falling back to conservative estimates for
 * unattempted bands).
 */
export function projectAimeScore(bands: BandPaceRow[]): AimeProjection | null {
    const coveredBands = bands.filter((b) => b.graded > 0).length;
    if (coveredBands === 0) return null;

    let remainingMinutes = 180;
    let expectedScore = 0;
    let firstFiveMinutes = 0;
    let firstFiveTargetMinutes = 0;
    let biggestLever: AimeProjection["biggestLever"] = null;

    // Conservative fallback accuracy when a band has zero recorded attempts.
    const fallbackAccByKey: Record<string, number> = {
        "1-3": 0.75,
        "4-5": 0.6,
        "6-8": 0.4,
        "9-10": 0.2,
        "11-15": 0.08,
    };

    for (const row of bands) {
        const problemCount = row.band.maxNumber - row.band.minNumber + 1;
        const targetMin = row.band.targetSeconds / 60;
        const currentMin =
            row.medianTimeMs != null ? row.medianTimeMs / 60_000 : targetMin * 1.4;
        const acc =
            row.coldAccuracy ??
            (row.graded > 0 ? row.correct / row.graded : (fallbackAccByKey[row.band.key] ?? 0.25));

        if (row.band.maxNumber <= 5) {
            firstFiveMinutes += problemCount * currentMin;
            firstFiveTargetMinutes += problemCount * targetMin;
        }

        if (row.medianTimeMs != null && currentMin > targetMin) {
            const minutesSaved = Math.round(problemCount * (currentMin - targetMin));
            if (minutesSaved > 0 && (!biggestLever || minutesSaved > biggestLever.minutesSaved)) {
                biggestLever = {
                    bandLabel: row.band.label,
                    currentMinutes: Math.round(currentMin),
                    targetMinutes: Math.round(targetMin),
                    minutesSaved,
                };
            }
        }

        if (remainingMinutes > 0 && currentMin > 0) {
            const attempted = Math.min(problemCount, remainingMinutes / currentMin);
            expectedScore += attempted * acc;
            remainingMinutes = Math.max(0, remainingMinutes - attempted * currentMin);
        }
    }

    return {
        projectedScore: Math.round(expectedScore * 10) / 10,
        firstFiveMinutes: Math.round(firstFiveMinutes),
        firstFiveTargetMinutes: Math.round(firstFiveTargetMinutes),
        coveredBands,
        biggestLever,
    };
}

/** Week-by-week pace & volume trajectory (Monday-anchored UTC weeks). */
export function computeWeeklyTrend(
    rows: PaceSubmissionRow[],
    weekCount = 6,
    now = Date.now(),
): WeeklyPacePoint[] {
    const startOfWeekUtc = (ms: number) => {
        const d = new Date(ms);
        const day = (d.getUTCDay() + 6) % 7; // Monday = 0
        d.setUTCHours(0, 0, 0, 0);
        d.setUTCDate(d.getUTCDate() - day);
        return d.getTime();
    };

    const currentWeekMs = startOfWeekUtc(now);
    const weekStarts: number[] = [];
    for (let i = weekCount - 1; i >= 0; i--) {
        weekStarts.push(currentWeekMs - i * 7 * 86_400_000);
    }

    const buckets = new Map<number, PaceSubmissionRow[]>(
        weekStarts.map((ms) => [ms, []]),
    );
    for (const row of rows) {
        const ts = new Date(row.created_at).getTime();
        const wk = startOfWeekUtc(ts);
        const bucket = buckets.get(wk);
        if (bucket) bucket.push(row);
    }

    return weekStarts.map((ms) => {
        const list = buckets.get(ms) ?? [];
        const gradedRows = list.filter(isGraded);
        const correct = gradedRows.filter((r) => r.is_correct === true).length;
        const coldCorrect = gradedRows.filter(
            (r) => r.is_correct === true && isColdAttempt(r),
        ).length;
        const onPaceCorrect = gradedRows.filter((r) =>
            isOnPaceColdSolve(r, effectiveTargetSeconds(r)),
        ).length;
        const times = gradedRows
            .map((r) => r.elapsed_ms)
            .filter((t): t is number => t != null && t > 0);
        const label = new Date(ms).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            timeZone: "UTC",
        });

        return {
            weekStartIso: new Date(ms).toISOString(),
            label,
            graded: gradedRows.length,
            correct,
            onPaceCorrect,
            coldAccuracy: gradedRows.length > 0 ? coldCorrect / gradedRows.length : null,
            medianTimeMs: median(times),
        };
    });
}

export function computeTopicPace(rows: PaceSubmissionRow[]): TopicPaceRow[] {
    const firstGradedId = firstGradedIds(rows);
    const byTopic = new Map<string, PaceSubmissionRow[]>();
    for (const row of rows) {
        const key = row.topic ?? "O";
        const arr = byTopic.get(key);
        if (arr) arr.push(row);
        else byTopic.set(key, [row]);
    }

    const out: TopicPaceRow[] = [];
    for (const [topic, list] of byTopic.entries()) {
        const gradedRows = list.filter(isGraded);
        if (gradedRows.length === 0) continue;
        const distinct = new Set(list.map((r) => r.canonical_id));
        const firstRows = gradedRows.filter((r) => firstGradedId.has(r.id));
        const coldCorrect = firstRows.filter(
            (r) => r.is_correct === true && isColdAttempt(r),
        ).length;
        const times = gradedRows
            .map((r) => r.elapsed_ms)
            .filter((t): t is number => t != null && t > 0);
        const onPaceCorrect = gradedRows.filter((r) =>
            isOnPaceColdSolve(r, effectiveTargetSeconds(r)),
        ).length;
        const slowCount = gradedRows.filter(
            (r) =>
                r.elapsed_ms != null &&
                r.elapsed_ms > 0 &&
                isSlowSolve(r.elapsed_ms, effectiveTargetSeconds(r)),
        ).length;

        out.push({
            topic,
            distinctProblems: distinct.size,
            graded: gradedRows.length,
            coldAccuracy: firstRows.length > 0 ? coldCorrect / firstRows.length : null,
            onPaceRate: onPaceCorrect / gradedRows.length,
            medianTimeMs: median(times),
            slowCount,
        });
    }

    return out.sort((a, b) => b.graded - a.graded);
}

export function computeBottleneckStats(
    debriefs: ProblemDebrief[],
    scopedCanonicalIds?: Set<number> | null,
): BottleneckStat[] {
    const counts = new Map<Bottleneck, number>();
    let total = 0;
    for (const d of debriefs) {
        if (!d.bottleneck || d.bottleneck === "clean") continue;
        if (scopedCanonicalIds && !scopedCanonicalIds.has(d.problem_id)) continue;
        counts.set(d.bottleneck, (counts.get(d.bottleneck) ?? 0) + 1);
        total += 1;
    }
    if (total === 0) return [];
    return [...counts.entries()]
        .map(([bottleneck, count]) => ({
            bottleneck,
            label: BOTTLENECK_LABELS[bottleneck],
            count,
            share: count / total,
        }))
        .sort((a, b) => b.count - a.count);
}

/** Compact Home pulse: weekly volume, 30d on-pace rate, review counts, and active band pace. */
export function computeHomeTrainingPulse(
    rows: PaceSubmissionRow[],
    debriefs: ProblemDebrief[],
    preferredSeriesId: number | null = null,
    now = Date.now(),
): HomeTrainingPulse {
    const day7 = now - 7 * 86_400_000;
    const day14 = now - 14 * 86_400_000;
    const day30 = now - 30 * 86_400_000;

    const weekSolvedSet = new Set<number>();
    const prevWeekSolvedSet = new Set<number>();
    let onPace30 = 0;
    let graded30 = 0;

    for (const r of rows) {
        const ts = new Date(r.created_at).getTime();
        if (!isGraded(r)) continue;
        if (ts >= day7 && r.is_correct === true) weekSolvedSet.add(r.canonical_id);
        else if (ts >= day14 && ts < day7 && r.is_correct === true) prevWeekSolvedSet.add(r.canonical_id);
        if (ts >= day30) {
            graded30 += 1;
            if (isOnPaceColdSolve(r, effectiveTargetSeconds(r))) onPace30 += 1;
        }
    }

    // Needs-debrief & due-resolve counts (same contract as ReviewWorkspace).
    const debriefMap = new Map(debriefs.map((d) => [d.problem_id, d]));
    const latestByProblem = new Map<number, PaceSubmissionRow>();
    for (const r of rows) {
        const prev = latestByProblem.get(r.canonical_id);
        if (!prev || new Date(r.created_at).getTime() > new Date(prev.created_at).getTime()) {
            latestByProblem.set(r.canonical_id, r);
        }
    }
    let needsDebriefCount = 0;
    for (const [cid, latest] of latestByProblem.entries()) {
        const target = effectiveTargetSeconds(latest);
        const slow =
            !latest.skipped &&
            latest.elapsed_ms != null &&
            latest.elapsed_ms > 0 &&
            isSlowSolve(latest.elapsed_ms, target);
        const attention =
            latest.skipped ||
            latest.is_correct === false ||
            (latest.hints_used ?? 0) > 0 ||
            slow;
        if (!attention) continue;
        const d = debriefMap.get(cid);
        const debriefedAt = d?.last_debriefed_at ? new Date(d.last_debriefed_at).getTime() : 0;
        if (debriefedAt < new Date(latest.created_at).getTime()) {
            needsDebriefCount += 1;
        }
    }
    const dueResolveCount = debriefs.filter(
        (d) => requeueStateFor(d.requeue_after, now) === "due",
    ).length;

    // Pick focus series: preferred (lead goal's series) or most-recent banded series.
    let targetSeriesId = preferredSeriesId;
    let targetSeriesName: string | null = null;
    if (targetSeriesId != null) {
        targetSeriesName =
            rows.find((r) => r.series_id === targetSeriesId)?.series_name ?? null;
    }
    if (!targetSeriesName) {
        const recentBanded = [...rows]
            .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
            .find((r) => r.series_id != null && contestBandsForSeries(r.series_name, r.test_format) != null);
        if (recentBanded && recentBanded.series_id != null) {
            targetSeriesId = recentBanded.series_id;
            targetSeriesName = recentBanded.series_name;
        }
    }

    let focusBand: HomeTrainingPulse["focusBand"] = null;
    if (targetSeriesId != null && targetSeriesName) {
        const seriesRows = rows.filter((r) => r.series_id === targetSeriesId);
        const bands = computeBandBreakdown(seriesRows, targetSeriesName);
        // Pick the earliest band over target pace, else the most-practiced band with timing data.
        const chosen =
            bands.find((b) => b.medianTimeMs != null && (b.paceRatio ?? 0) > 1) ??
            [...bands]
                .filter((b) => b.medianTimeMs != null)
                .sort((a, b) => b.graded - a.graded)[0];
        if (chosen && chosen.medianTimeMs != null) {
            const bandRows = seriesRows.filter((r) => {
                const num = r.n + 1;
                return num >= chosen.band.minNumber && num <= chosen.band.maxNumber && isGraded(r);
            });
            const recentMed = median(
                bandRows
                    .filter((r) => new Date(r.created_at).getTime() >= day7)
                    .map((r) => r.elapsed_ms)
                    .filter((t): t is number => t != null && t > 0),
            );
            const prevMed = median(
                bandRows
                    .filter((r) => {
                        const ts = new Date(r.created_at).getTime();
                        return ts >= day14 && ts < day7;
                    })
                    .map((r) => r.elapsed_ms)
                    .filter((t): t is number => t != null && t > 0),
            );
            focusBand = {
                seriesId: targetSeriesId,
                seriesName: targetSeriesName,
                bandLabel: chosen.band.label,
                medianTimeMs: recentMed ?? chosen.medianTimeMs,
                targetSeconds: chosen.band.targetSeconds,
                deltaMs: recentMed != null && prevMed != null ? recentMed - prevMed : null,
            };
        }
    }

    return {
        weekSolved: weekSolvedSet.size,
        prevWeekSolved: prevWeekSolvedSet.size,
        weekDelta: weekSolvedSet.size - prevWeekSolvedSet.size,
        onPaceRate30d: graded30 > 0 ? onPace30 / graded30 : null,
        onPaceSample30d: graded30,
        needsDebriefCount,
        dueResolveCount,
        focusBand,
    };
}

function firstGradedIds(rows: PaceSubmissionRow[]): Set<number> {
    const earliest = new Map<number, PaceSubmissionRow>();
    for (const r of rows) {
        if (!isGraded(r)) continue;
        const prev = earliest.get(r.canonical_id);
        if (
            !prev ||
            new Date(r.created_at).getTime() < new Date(prev.created_at).getTime() ||
            (r.created_at === prev.created_at && r.id < prev.id)
        ) {
            earliest.set(r.canonical_id, r);
        }
    }
    return new Set([...earliest.values()].map((r) => r.id));
}

/* -------------------------------------------------------------------------- */
/* Data loader (lightweight, no statements/solutions)                         */
/* -------------------------------------------------------------------------- */

export async function fetchPaceSubmissions(
    supabase: Supabase,
    options: { from?: string; limit?: number } = {},
): Promise<PaceSubmissionRow[]> {
    let query = supabase
        .from("submissions")
        .select(
            "id, problem_id, is_correct, skipped, elapsed_ms, tries_used, hints_used, target_ms, source, created_at, problems(id, canonical_id, n, topic, tests(format, series_id, series(id, name)))",
        )
        .order("created_at", { ascending: false })
        .limit(options.limit ?? 1000);
    if (options.from) {
        query = query.gte("created_at", options.from);
    }
    const { data, error } = await query;
    if (error) throw error;

    type RawRow = {
        id: number;
        problem_id: number;
        is_correct: boolean | null;
        skipped: boolean;
        elapsed_ms: number | null;
        tries_used: number;
        hints_used: number;
        target_ms: number | null;
        source: string | null;
        created_at: string;
        problems: {
            id: number;
            canonical_id: number | null;
            n: number;
            topic: string | null;
            tests: {
                format: string | null;
                series_id: number | null;
                series: { id: number; name: string } | null;
            } | null;
        } | null;
    };

    return ((data ?? []) as unknown as RawRow[])
        .filter((r) => r.problems != null)
        .map((r) => {
            const p = r.problems!;
            return {
                id: r.id,
                problem_id: r.problem_id,
                canonical_id: p.canonical_id ?? p.id,
                n: p.n,
                topic: p.topic,
                series_id: p.tests?.series_id ?? p.tests?.series?.id ?? null,
                series_name: p.tests?.series?.name ?? null,
                test_format: p.tests?.format ?? null,
                is_correct: r.is_correct,
                skipped: r.skipped,
                elapsed_ms: r.elapsed_ms,
                tries_used: r.tries_used ?? 0,
                hints_used: r.hints_used ?? 0,
                target_ms: r.target_ms ?? null,
                source: r.source,
                created_at: r.created_at,
            };
        });
}
