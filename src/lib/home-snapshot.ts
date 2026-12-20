import type { Goal, GoalFamilyResults } from "#lib/goals/index.js";
import type { PlayerRating } from "#lib/library.js";
import type { ProblemStateSummary } from "#lib/progress.js";
import type { ProblemDebrief } from "#lib/debrief.js";
import type { PaceSubmissionRow } from "#lib/pace-analytics.js";
import type { PracticeSessionRow } from "#lib/sessions.js";
import type { OnboardingState } from "#lib/onboarding/index.js";

const STORAGE_KEY = "pc:home-snapshot:v1";
const SNAPSHOT_VERSION = 1;
const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

export interface HomeSnapshot {
    v: number;
    userId: string;
    savedAt: number;
    rating: PlayerRating | null;
    summary: ProblemStateSummary | null;
    paceSubmissions: PaceSubmissionRow[];
    userDebriefs: ProblemDebrief[];
    activeSession: PracticeSessionRow | null;
    onboarding: OnboardingState;
    hasAnyGoal: boolean;
    hasCoachConversation: boolean;
    goals: Goal[];
    goalResults: GoalFamilyResults | null;
    goalNowIso: string | null;
    seriesNames: Array<[string, string]>;
}

export type HomeSnapshotData = Omit<HomeSnapshot, "v" | "userId" | "savedAt">;

function getStorage(storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null) {
    if (storage !== undefined) return storage;
    if (typeof localStorage === "undefined") return null;
    return localStorage;
}

export function readHomeSnapshot(
    userId: string,
    options?: {
        storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
        now?: number;
    },
): HomeSnapshot | null {
    if (!userId) return null;
    const storage = getStorage(options?.storage);
    if (!storage) return null;
    try {
        const raw = storage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<HomeSnapshot>;
        const now = options?.now ?? Date.now();
        if (
            parsed.v !== SNAPSHOT_VERSION ||
            parsed.userId !== userId ||
            typeof parsed.savedAt !== "number" ||
            now - parsed.savedAt > SNAPSHOT_TTL_MS ||
            !Array.isArray(parsed.goals) ||
            !Array.isArray(parsed.paceSubmissions) ||
            !Array.isArray(parsed.userDebriefs) ||
            !Array.isArray(parsed.seriesNames) ||
            !parsed.onboarding
        ) {
            return null;
        }
        return parsed as HomeSnapshot;
    } catch {
        return null;
    }
}

export function writeHomeSnapshot(
    userId: string,
    data: HomeSnapshotData,
    options?: {
        storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
        now?: number;
    },
): void {
    if (!userId) return;
    const storage = getStorage(options?.storage);
    if (!storage) return;
    try {
        const payload: HomeSnapshot = {
            v: SNAPSHOT_VERSION,
            userId,
            savedAt: options?.now ?? Date.now(),
            ...data,
        };
        storage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
        // Best-effort cache; quota/privacy restrictions must never break Home.
    }
}

export function clearHomeSnapshot(
    storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
): void {
    const target = getStorage(storage);
    if (!target) return;
    try {
        target.removeItem(STORAGE_KEY);
    } catch {
        // Best-effort cleanup.
    }
}
