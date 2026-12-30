import type { PracticeSessionRow } from "#lib/sessions.js";
import type { PracticeSettings } from "#lib/trainer.js";
import { CORE_TOPICS, type CoreTopic } from "#lib/mock-generator.js";
import { formatPaceDuration } from "#lib/pacing.js";
import { formatElapsed } from "#lib/utils.js";
import { classifyTestSessionKind, type TestSessionKind } from "../practice/contest-scoring";

export type PastTestFilter = "all" | TestSessionKind;
export type TestPoolMode = "never" | "any" | "missed" | "attempted";

export type PreparedTestLaunch = {
    kind: TestSessionKind;
    title: string;
    subtitle: string;
    settings: PracticeSettings;
    problemCount: number;
    requestedCount: number;
    shortfall: number;
    timeLabel: string;
    balanceLabel: string;
    rulesLabel: string;
    scoringNote: string | null;
    curveBars?: number[];
    curveRangeLabel?: string | null;
    canBroadenPool: boolean;
    offlinePackageId?: string | null;
    isProofContest?: boolean;
    seenWarning?: string | null;
};

export function testSessionKindLabel(kind: TestSessionKind): string {
    switch (kind) {
        case "official":
            return "Official";
        case "generated":
            return "Generated";
        case "set":
            return "Timed set";
    }
}

export function poolShortLabel(pool: TestPoolMode): string {
    switch (pool) {
        case "never":
            return "Unseen only";
        case "missed":
            return "Previously missed";
        case "attempted":
            return "Attempted before";
        case "any":
            return "Any problem";
    }
}

/**
 * Format drawn problems' core topic balance (e.g. `"4A · 4C · 4G · 3N"`) without
 * revealing problem order or statements.
 */
export function summarizeDrawnTopics(problems: ReadonlyArray<{ topic?: string | null }>): string {
    const counts: Record<CoreTopic, number> = { A: 0, C: 0, G: 0, N: 0 };
    let other = 0;
    for (const p of problems) {
        const code = p.topic?.trim().toUpperCase();
        if (code === "A" || code === "C" || code === "G" || code === "N") {
            counts[code] += 1;
        } else {
            other += 1;
        }
    }
    const parts: string[] = [];
    for (const topic of CORE_TOPICS) {
        if (counts[topic] > 0) parts.push(`${counts[topic]}${topic}`);
    }
    if (other > 0 && parts.length > 0) parts.push(`${other} other`);
    return parts.length > 0 ? parts.join(" · ") : "Mixed topics";
}

export function summarizeTopicQuotas(quotas: Readonly<Record<CoreTopic, number>>): string {
    return CORE_TOPICS.filter((t) => quotas[t] > 0)
        .map((t) => `${quotas[t]}${t}`)
        .join(" · ");
}

/** Normalize a difficulty curve into percentage bar heights (22–100) for compact UI previews. */
export function curveToBarHeights(curve: readonly number[]): number[] {
    if (curve.length === 0) return [];
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const v of curve) {
        if (v < min) min = v;
        if (v > max) max = v;
    }
    const span = max - min;
    if (span <= 0.001) return curve.map(() => 60);
    return curve.map((v) => Math.round(22 + ((v - min) / span) * 78));
}

export function countPastTestsByKind(
    sessions: ReadonlyArray<Pick<PracticeSessionRow, "name" | "settings">>,
): Record<PastTestFilter, number> {
    const counts: Record<PastTestFilter, number> = {
        all: sessions.length,
        official: 0,
        generated: 0,
        set: 0,
    };
    for (const s of sessions) {
        counts[classifyTestSessionKind(s)] += 1;
    }
    return counts;
}

export function filterPastTests<T extends Pick<PracticeSessionRow, "name" | "settings">>(
    sessions: readonly T[],
    filter: PastTestFilter,
): T[] {
    if (filter === "all") return [...sessions];
    return sessions.filter((s) => classifyTestSessionKind(s) === filter);
}

/** Format elapsed vs. allotted time for Past Results rows (e.g. "68m / 1h 15m" or "14m elapsed"). */
export function formatPastTimeMeta(elapsedMs: number, timeLimitSeconds: number | null | undefined): string | null {
    if (elapsedMs <= 0) return null;
    if (timeLimitSeconds != null && timeLimitSeconds > 0) {
        return `${formatElapsed(elapsedMs)} / ${formatPaceDuration(timeLimitSeconds)}`;
    }
    return `${formatElapsed(elapsedMs)} elapsed`;
}

/** Extract timeLimitSeconds safely from a session row's JSON settings payload. */
export function sessionTimeLimitSeconds(session: Pick<PracticeSessionRow, "settings">): number | null {
    const raw = session.settings;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const val = (raw as Partial<PracticeSettings>).timeLimitSeconds;
    return typeof val === "number" && Number.isFinite(val) && val > 0 ? val : null;
}
