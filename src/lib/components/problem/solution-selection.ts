const STORAGE_KEY = "pc:solution-selection:v1";
const MAX_ENTRIES = 200;

export type ProblemSolutionKey = number | string | null | undefined;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const memorySelections = new Map<string, number>();
let hydratedFromDefaultStorage = false;

function normalizeKey(problemId: ProblemSolutionKey): string | null {
    if (problemId === null || problemId === undefined) return null;
    const key = String(problemId).trim();
    return key.length > 0 ? key : null;
}

function getDefaultStorage(): StorageLike | null {
    if (typeof window === "undefined") return null;
    try {
        return window.localStorage;
    } catch {
        return null;
    }
}

function parseStoredSelections(raw: string | null): Map<string, number> {
    const parsed = new Map<string, number>();
    if (!raw) return parsed;
    try {
        const data = JSON.parse(raw);
        if (!data || typeof data !== "object" || Array.isArray(data)) return parsed;
        for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
            if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
                parsed.set(key, value);
            }
        }
    } catch {
        // Ignore malformed storage entries.
    }
    return parsed;
}

function hydrateDefaultMemory(storage: StorageLike | null): void {
    if (hydratedFromDefaultStorage) return;
    hydratedFromDefaultStorage = true;
    if (!storage) return;
    try {
        const loaded = parseStoredSelections(storage.getItem(STORAGE_KEY));
        for (const [key, value] of loaded) {
            if (!memorySelections.has(key)) {
                memorySelections.set(key, value);
            }
        }
    } catch {
        // Ignore storage read errors.
    }
}

function trimToMaxEntries(map: Map<string, number>, maxEntries: number): void {
    while (map.size > maxEntries) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        map.delete(oldestKey);
    }
}

function persistMap(map: Map<string, number>, storage: StorageLike | null): void {
    if (!storage) return;
    try {
        storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(map)));
    } catch {
        // Ignore quota / private browsing errors; in-memory state still works.
    }
}

/**
 * Restores the last viewed written-solution index for a problem, clamped to
 * the available solution count (falling back to 0).
 */
export function loadSelectedSolutionIndex(
    problemId: ProblemSolutionKey,
    solutionCount: number,
    storage?: StorageLike | null,
): number {
    const key = normalizeKey(problemId);
    if (!key || solutionCount <= 1) return 0;

    let saved: number | undefined;
    if (storage !== undefined) {
        if (storage) {
            try {
                saved = parseStoredSelections(storage.getItem(STORAGE_KEY)).get(key);
            } catch {
                saved = undefined;
            }
        }
    } else {
        hydrateDefaultMemory(getDefaultStorage());
        saved = memorySelections.get(key);
    }

    if (saved === undefined || !Number.isInteger(saved) || saved < 0 || saved >= solutionCount) {
        return 0;
    }
    return saved;
}

/**
 * Persists the user's selected written-solution index for a problem in a
 * bounded MRU map (in memory and localStorage). Selecting index 0 clears the
 * stored override so the default doesn't consume LRU capacity.
 */
export function saveSelectedSolutionIndex(
    problemId: ProblemSolutionKey,
    index: number,
    storage?: StorageLike | null,
    maxEntries = MAX_ENTRIES,
): void {
    const key = normalizeKey(problemId);
    if (!key || !Number.isInteger(index) || index < 0) return;

    const targetMap =
        storage !== undefined
            ? (() => {
                  try {
                      return storage ? parseStoredSelections(storage.getItem(STORAGE_KEY)) : new Map<string, number>();
                  } catch {
                      return new Map<string, number>();
                  }
              })()
            : (() => {
                  hydrateDefaultMemory(getDefaultStorage());
                  return memorySelections;
              })();

    targetMap.delete(key);
    if (index > 0) {
        targetMap.set(key, index);
        trimToMaxEntries(targetMap, maxEntries);
    }

    persistMap(targetMap, storage !== undefined ? storage : getDefaultStorage());
}

/** Test-only reset for the module's in-memory selection cache. */
export function resetSelectedSolutionMemory(): void {
    memorySelections.clear();
    hydratedFromDefaultStorage = false;
}
