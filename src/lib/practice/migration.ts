import {
    defaultPracticeSettings,
    normalizePracticeHistory,
    type PracticeSettings,
} from "#lib/trainer.js";
import {
    buildPresetSettings,
    getPresetInfo,
    isBuiltInPresetId,
    selectionKey,
    type BuiltInPresetId,
    type SeriesOption,
} from "#lib/practice/presets.js";
import {
    createSessionEntry,
    type SessionEntry,
    type SessionEntryStatus,
} from "#lib/practice/session-model.js";

const LEGACY_WORKSPACE_PREFIX = "problemcloud:practice:workspace:v1:";
const LEGACY_SAVED_SELECTIONS_KEY = "problemcloud:practice:saved-selections:v1";
const MIGRATION_MARKER_PREFIX = "problemcloud:practice:migrated-v2:";

export type StorageReadWrite = Pick<Storage, "getItem" | "setItem">;

export type LegacyMigratedEntry = {
    problemId: number;
    canonicalId: number;
    sourceLabel: string;
    status: SessionEntryStatus;
    dismissed: boolean;
    draftAnswer: string;
    selectedChoice: number | null;
    eliminatedChoices: number[];
    wrongAnswers: string[];
    wrongLabels: string[];
    hintsUsed: number;
    assisted: boolean;
    hasInk: boolean;
    elapsedMs: number;
    submissionId: number | null;
    clientKey: string;
    createdAt: string;
    completedAt: string | null;
    updatedAt: string;
};

export type LegacyMigratedSession = {
    legacyTrackId: string;
    presetKey: BuiltInPresetId | null;
    isEphemeral: boolean;
    name: string;
    settings: PracticeSettings;
    currentPosition: number;
    entries: LegacyMigratedEntry[];
    createdAt: string;
    updatedAt: string;
    lastActiveAt: string;
};

export type LegacyMigrationPlan = {
    activeLegacyTrackId: string | null;
    sessions: LegacyMigratedSession[];
};

export function migrationMarkerKey(userId: string | null | undefined): string {
    return `${MIGRATION_MARKER_PREFIX}${userId?.trim() || "guest"}`;
}

export function legacyWorkspaceStorageKey(userId: string | null | undefined): string {
    return `${LEGACY_WORKSPACE_PREFIX}${userId?.trim() || "guest"}`;
}

export function isLegacyMigrationComplete(
    userId: string | null | undefined,
    storage: Pick<Storage, "getItem"> | null | undefined,
): boolean {
    try {
        return storage?.getItem(migrationMarkerKey(userId)) === "1";
    } catch {
        return false;
    }
}

export function markLegacyMigrationComplete(
    userId: string | null | undefined,
    storage: Pick<Storage, "setItem"> | null | undefined,
): void {
    try {
        storage?.setItem(migrationMarkerKey(userId), "1");
    } catch {
        // Ignore storage write errors.
    }
}

function isoFromMs(ms: unknown, fallback: string): string {
    if (typeof ms === "number" && Number.isFinite(ms) && ms > 0) {
        return new Date(ms).toISOString();
    }
    return fallback;
}

type RawLegacyTrack = {
    id: string;
    kind: "builtin" | "custom" | "saved";
    name: string;
    settings: PracticeSettings | null;
    cursorAttemptId: string | null;
    createdAt: string;
    updatedAt: string;
};

type RawLegacyAttempt = {
    id: string;
    problemId: number;
    canonicalId: number;
    sourceLabel: string;
    isRetry: boolean;
    status: SessionEntryStatus;
    draftAnswer: string;
    selectedChoice: number | null;
    eliminatedChoices: number[];
    wrongAnswers: string[];
    wrongLabels: string[];
    hintsUsed: number;
    assisted: boolean;
    hasInk: boolean;
    elapsedMs: number;
    dismissed: boolean;
    tracks: string[];
    originTrackId: string;
    createdAtMs: number;
    visitedAtMs: number;
    completedAt: string | null;
    submissionId: number | null;
};

function parseSavedSelectionsRaw(raw: string | null, fallbackIso: string): RawLegacyTrack[] {
    if (!raw) return [];
    try {
        const list = JSON.parse(raw);
        if (!Array.isArray(list)) return [];
        const tracks: RawLegacyTrack[] = [];
        for (const item of list) {
            if (!item || typeof item !== "object" || Array.isArray(item)) continue;
            const candidate = item as Record<string, unknown>;
            if (typeof candidate.id !== "string" || !candidate.id.trim()) continue;
            if (typeof candidate.name !== "string" || !candidate.name.trim()) continue;
            if (
                !candidate.settings ||
                typeof candidate.settings !== "object" ||
                Array.isArray(candidate.settings)
            ) {
                continue;
            }
            const createdAt =
                typeof candidate.createdAt === "string" && !Number.isNaN(Date.parse(candidate.createdAt))
                    ? candidate.createdAt
                    : fallbackIso;
            const updatedAt =
                typeof candidate.updatedAt === "string" && !Number.isNaN(Date.parse(candidate.updatedAt))
                    ? candidate.updatedAt
                    : createdAt;
            tracks.push({
                id: candidate.id.trim(),
                kind: "saved",
                name: candidate.name.trim(),
                settings: normalizePracticeHistory(candidate.settings as Partial<PracticeSettings>),
                cursorAttemptId: null,
                createdAt,
                updatedAt,
            });
        }
        return tracks;
    } catch {
        return [];
    }
}

export function extractLegacyMigrationPlan(
    userId: string | null | undefined,
    series: readonly SeriesOption[],
    storage: Pick<Storage, "getItem"> | null | undefined,
    nowIso = new Date().toISOString(),
): LegacyMigrationPlan | null {
    if (!storage || isLegacyMigrationComplete(userId, storage)) return null;

    let rawWorkspace: string | null = null;
    let rawSaved: string | null = null;
    try {
        rawWorkspace = storage.getItem(legacyWorkspaceStorageKey(userId));
        rawSaved = storage.getItem(LEGACY_SAVED_SELECTIONS_KEY);
    } catch {
        return null;
    }

    if (!rawWorkspace && !rawSaved) return null;

    const savedFallbackTracks = parseSavedSelectionsRaw(rawSaved, nowIso);

    if (!rawWorkspace) {
        if (savedFallbackTracks.length === 0) return null;
        return {
            activeLegacyTrackId: null,
            sessions: savedFallbackTracks.map((track) => ({
                legacyTrackId: track.id,
                presetKey: null,
                isEphemeral: false,
                name: track.name,
                settings: track.settings ?? defaultPracticeSettings(),
                currentPosition: 0,
                entries: [],
                createdAt: track.createdAt,
                updatedAt: track.updatedAt,
                lastActiveAt: track.updatedAt,
            })),
        };
    }

    let obj: Record<string, unknown>;
    try {
        const parsed = JSON.parse(rawWorkspace);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        obj = parsed as Record<string, unknown>;
    } catch {
        return null;
    }

    const trackMap = new Map<string, RawLegacyTrack>();
    const rawTracks = Array.isArray(obj.tracks) ? obj.tracks : [];
    for (const entry of rawTracks) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const t = entry as Record<string, unknown>;
        if (typeof t.id !== "string" || !t.id.trim()) continue;
        const id = t.id.trim();
        if (isBuiltInPresetId(id)) {
            const presetSettings = buildPresetSettings(id, series) ?? defaultPracticeSettings();
            trackMap.set(id, {
                id,
                kind: "builtin",
                name: getPresetInfo(id).label,
                settings: presetSettings,
                cursorAttemptId: typeof t.cursorAttemptId === "string" ? t.cursorAttemptId : null,
                createdAt: isoFromMs(t.createdAt, nowIso),
                updatedAt: isoFromMs(t.updatedAt, nowIso),
            });
            continue;
        }
        if (t.kind !== "custom" && t.kind !== "saved") continue;
        if (!t.settings || typeof t.settings !== "object" || Array.isArray(t.settings)) continue;
        trackMap.set(id, {
            id,
            kind: t.kind,
            name: typeof t.name === "string" && t.name.trim() ? t.name.trim() : "Custom",
            settings: normalizePracticeHistory(t.settings as Partial<PracticeSettings>),
            cursorAttemptId: typeof t.cursorAttemptId === "string" ? t.cursorAttemptId : null,
            createdAt: isoFromMs(t.createdAt, nowIso),
            updatedAt: isoFromMs(t.updatedAt, nowIso),
        });
    }

    // Include any saved-selections not already present in workspace.tracks.
    const existingKeys = new Set<string>();
    for (const t of trackMap.values()) {
        if (t.settings) existingKeys.add(selectionKey(t.settings));
    }
    for (const saved of savedFallbackTracks) {
        if (!trackMap.has(saved.id) && saved.settings && !existingKeys.has(selectionKey(saved.settings))) {
            trackMap.set(saved.id, saved);
            existingKeys.add(selectionKey(saved.settings));
        }
    }

    const rawAttempts =
        obj.attempts && typeof obj.attempts === "object" && !Array.isArray(obj.attempts)
            ? (obj.attempts as Record<string, unknown>)
            : {};

    const attemptsByTrack = new Map<string, RawLegacyAttempt[]>();
    const appendAttemptToBucket = (bucketId: string, attempt: RawLegacyAttempt) => {
        const list = attemptsByTrack.get(bucketId) ?? [];
        list.push(attempt);
        attemptsByTrack.set(bucketId, list);
    };

    const activeTrackId =
        typeof obj.activeTrackId === "string" && obj.activeTrackId.trim()
            ? obj.activeTrackId.trim()
            : null;
    const currentAttemptId =
        typeof obj.currentAttemptId === "string" ? obj.currentAttemptId : null;

    for (const [id, rawEntry] of Object.entries(rawAttempts)) {
        if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
        const a = rawEntry as Record<string, unknown>;
        if (a.isRetry) continue;
        if (typeof a.problemId !== "number" || !Number.isInteger(a.problemId)) continue;
        const canonicalId =
            typeof a.canonicalId === "number" && Number.isInteger(a.canonicalId)
                ? a.canonicalId
                : a.problemId;
        const status: SessionEntryStatus =
            a.status === "solved" || a.status === "incorrect" || a.status === "revealed"
                ? a.status
                : "open";
        const tracks = Array.isArray(a.tracks)
            ? a.tracks.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            : [];
        const originTrackId =
            typeof a.originTrackId === "string" && a.originTrackId.trim()
                ? a.originTrackId.trim()
                : "";

        let bucketId =
            (originTrackId && (trackMap.has(originTrackId) || isBuiltInPresetId(originTrackId)))
                ? originTrackId
                : (tracks.find((tid) => trackMap.has(tid) || isBuiltInPresetId(tid)) ?? "");
        if (!bucketId) {
            bucketId = "__recovered__";
            if (!trackMap.has(bucketId)) {
                trackMap.set(bucketId, {
                    id: bucketId,
                    kind: "saved",
                    name: "Recovered practice",
                    settings:
                        buildPresetSettings("aime_10_plus", series) ?? defaultPracticeSettings(),
                    cursorAttemptId: null,
                    createdAt: nowIso,
                    updatedAt: nowIso,
                });
            }
        } else if (!trackMap.has(bucketId) && isBuiltInPresetId(bucketId)) {
            trackMap.set(bucketId, {
                id: bucketId,
                kind: "builtin",
                name: getPresetInfo(bucketId).label,
                settings: buildPresetSettings(bucketId, series) ?? defaultPracticeSettings(),
                cursorAttemptId: null,
                createdAt: nowIso,
                updatedAt: nowIso,
            });
        }

        const createdAtMs =
            typeof a.createdAt === "number" && Number.isFinite(a.createdAt)
                ? a.createdAt
                : Date.parse(nowIso);
        const visitedAtMs =
            typeof a.visitedAt === "number" && Number.isFinite(a.visitedAt)
                ? a.visitedAt
                : createdAtMs;

        appendAttemptToBucket(bucketId, {
            id,
            problemId: a.problemId,
            canonicalId,
            sourceLabel:
                typeof a.sourceLabel === "string" && a.sourceLabel.trim()
                    ? a.sourceLabel
                    : `Problem #${a.problemId}`,
            isRetry: false,
            status,
            draftAnswer: typeof a.draftAnswer === "string" ? a.draftAnswer : "",
            selectedChoice:
                typeof a.selectedChoice === "number" && Number.isInteger(a.selectedChoice)
                    ? a.selectedChoice
                    : null,
            eliminatedChoices: Array.isArray(a.eliminatedChoices)
                ? a.eliminatedChoices.filter((n): n is number => typeof n === "number")
                : [],
            wrongAnswers: Array.isArray(a.wrongAnswers)
                ? a.wrongAnswers.filter((s): s is string => typeof s === "string")
                : [],
            wrongLabels: Array.isArray(a.wrongLabels)
                ? a.wrongLabels.filter((s): s is string => typeof s === "string")
                : [],
            hintsUsed:
                typeof a.hintsUsed === "number" && Number.isFinite(a.hintsUsed)
                    ? Math.max(0, Math.round(a.hintsUsed))
                    : 0,
            assisted: Boolean(a.assisted),
            hasInk: Boolean(a.hasInk),
            elapsedMs:
                typeof a.elapsedMs === "number" && Number.isFinite(a.elapsedMs)
                    ? Math.max(0, Math.round(a.elapsedMs))
                    : 0,
            dismissed: Boolean(a.dismissed),
            tracks,
            originTrackId,
            createdAtMs,
            visitedAtMs,
            completedAt:
                typeof a.completedAt === "number" && Number.isFinite(a.completedAt)
                    ? new Date(a.completedAt).toISOString()
                    : null,
            submissionId:
                typeof a.submissionId === "number" && Number.isInteger(a.submissionId)
                    ? a.submissionId
                    : null,
        });
    }

    const sessions: LegacyMigratedSession[] = [];
    for (const track of trackMap.values()) {
        const list = (attemptsByTrack.get(track.id) ?? []).slice().sort((a, b) => {
            if (a.createdAtMs !== b.createdAtMs) return a.createdAtMs - b.createdAtMs;
            if (a.visitedAtMs !== b.visitedAtMs) return a.visitedAtMs - b.visitedAtMs;
            return a.id.localeCompare(b.id);
        });

        // Skip empty built-in tracks unless it was the user's active track.
        if (track.kind === "builtin" && list.length === 0 && activeTrackId !== track.id) {
            continue;
        }
        // Skip empty temporary custom track.
        if (track.kind === "custom" && list.length === 0 && activeTrackId !== track.id) {
            continue;
        }

        const entries: LegacyMigratedEntry[] = list.map((a) => {
            const createdAt = isoFromMs(a.createdAtMs, nowIso);
            const updatedAt = isoFromMs(a.visitedAtMs, createdAt);
            return {
                problemId: a.problemId,
                canonicalId: a.canonicalId,
                sourceLabel: a.sourceLabel,
                status: a.status,
                dismissed: a.status === "open" ? a.dismissed : false,
                draftAnswer: a.draftAnswer,
                selectedChoice: a.selectedChoice,
                eliminatedChoices: a.eliminatedChoices,
                wrongAnswers: a.wrongAnswers,
                wrongLabels: a.wrongLabels,
                hintsUsed: a.hintsUsed,
                assisted: a.assisted,
                hasInk: a.hasInk,
                elapsedMs: a.elapsedMs,
                submissionId: a.submissionId,
                clientKey: a.id,
                createdAt,
                completedAt: a.completedAt,
                updatedAt,
            };
        });

        let currentPosition = entries.length;
        if (entries.length > 0) {
            const targetId =
                activeTrackId === track.id && currentAttemptId
                    ? currentAttemptId
                    : track.cursorAttemptId;
            if (targetId) {
                const idx = list.findIndex((a) => a.id === targetId);
                if (idx >= 0) currentPosition = idx + 1;
            }
        }

        const lastEntry = entries[entries.length - 1];
        sessions.push({
            legacyTrackId: track.id,
            presetKey: isBuiltInPresetId(track.id) ? track.id : null,
            isEphemeral: track.kind === "custom",
            name: track.name,
            settings: track.settings ?? defaultPracticeSettings(),
            currentPosition,
            entries,
            createdAt: track.createdAt,
            updatedAt: track.updatedAt,
            lastActiveAt: lastEntry?.updatedAt ?? track.updatedAt,
        });
    }

    if (sessions.length === 0) return null;

    return {
        activeLegacyTrackId:
            activeTrackId && sessions.some((s) => s.legacyTrackId === activeTrackId)
                ? activeTrackId
                : sessions[0]!.legacyTrackId,
        sessions,
    };
}

export type LegacySubmissionSnapshot = {
    id: number;
    problemId: number;
    canonicalId: number;
    sourceLabel: string;
    selectedChoice: number | null;
    answer: string | null;
    isCorrect: boolean | null;
    skipped: boolean;
    hintsUsed: number;
    elapsedMs: number;
    createdAt: string;
};

export function backfillEntriesFromLegacySubmissions(
    sessionId: string,
    submissions: readonly LegacySubmissionSnapshot[],
    currentProblem?: {
        problemId: number;
        canonicalId: number;
        sourceLabel: string;
        elapsedMs: number;
        createdAt?: string;
    } | null,
): SessionEntry[] {
    const entries: SessionEntry[] = [];
    let position = 1;
    for (const sub of submissions) {
        const status: SessionEntryStatus = sub.skipped
            ? "open"
            : sub.isCorrect === false
              ? "incorrect"
              : "solved";
        entries.push(
            createSessionEntry({
                sessionId,
                position: position++,
                problemId: sub.problemId,
                canonicalId: sub.canonicalId,
                sourceLabel: sub.sourceLabel,
                status,
                dismissed: false,
                draftAnswer: sub.answer ?? "",
                selectedChoice: sub.selectedChoice,
                hintsUsed: sub.hintsUsed,
                assisted: sub.hintsUsed > 0,
                elapsedMs: sub.elapsedMs,
                submissionId: sub.id,
                createdAt: sub.createdAt,
                completedAt: status === "open" ? null : sub.createdAt,
                updatedAt: sub.createdAt,
            }),
        );
    }

    if (currentProblem) {
        const alreadyPresent = entries.some(
            (e) => e.canonicalId === currentProblem.canonicalId && e.status === "open",
        );
        if (!alreadyPresent) {
            entries.push(
                createSessionEntry({
                    sessionId,
                    position: position++,
                    problemId: currentProblem.problemId,
                    canonicalId: currentProblem.canonicalId,
                    sourceLabel: currentProblem.sourceLabel,
                    status: "open",
                    elapsedMs: currentProblem.elapsedMs,
                    createdAt: currentProblem.createdAt,
                }),
            );
        }
    }

    return entries;
}
