export const PRACTICE_PREFERENCES_STORAGE_KEY = "problemcloud:practice:preferences:v1";

export const TRIES_PER_PROBLEM_OPTIONS = [1, 2, 3, 5] as const;

export type PracticePreferences = {
    hideSourceUntilSolved: boolean;
    showTimer: boolean;
    triesPerProblem: number;
};

type StorageGetLike = Pick<Storage, "getItem">;
type StorageSetLike = Pick<Storage, "setItem">;

const MIN_TRIES = 1;
const MAX_TRIES = 10;
const DEFAULT_TRIES = 3;

function defaultStorage(): (StorageGetLike & StorageSetLike) | null {
    try {
        return typeof globalThis !== "undefined" && "localStorage" in globalThis
            ? globalThis.localStorage
            : null;
    } catch {
        return null;
    }
}

export function defaultPracticePreferences(): PracticePreferences {
    return {
        hideSourceUntilSolved: false,
        showTimer: true,
        triesPerProblem: DEFAULT_TRIES,
    };
}

function normalizeTries(raw: unknown): number {
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
        return DEFAULT_TRIES;
    }
    return Math.min(MAX_TRIES, Math.max(MIN_TRIES, Math.round(raw)));
}

export function normalizePracticePreferences(raw: unknown): PracticePreferences {
    const defaults = defaultPracticePreferences();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return defaults;
    }
    const candidate = raw as Record<string, unknown>;
    return {
        hideSourceUntilSolved:
            typeof candidate.hideSourceUntilSolved === "boolean"
                ? candidate.hideSourceUntilSolved
                : defaults.hideSourceUntilSolved,
        showTimer:
            typeof candidate.showTimer === "boolean"
                ? candidate.showTimer
                : defaults.showTimer,
        triesPerProblem: normalizeTries(candidate.triesPerProblem),
    };
}

export function loadPracticePreferences(
    storage: StorageGetLike | null = defaultStorage(),
): PracticePreferences {
    try {
        const raw = storage?.getItem(PRACTICE_PREFERENCES_STORAGE_KEY);
        if (!raw) return defaultPracticePreferences();
        return normalizePracticePreferences(JSON.parse(raw));
    } catch {
        return defaultPracticePreferences();
    }
}

export function savePracticePreferences(
    prefs: PracticePreferences,
    storage: StorageSetLike | null = defaultStorage(),
): void {
    try {
        storage?.setItem(
            PRACTICE_PREFERENCES_STORAGE_KEY,
            JSON.stringify(normalizePracticePreferences(prefs)),
        );
    } catch {
        // Storage may be unavailable under SSR or privacy-restricted contexts.
    }
}
