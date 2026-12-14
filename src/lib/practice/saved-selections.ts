import { normalizePracticeHistory, type PracticeSettings } from "#lib/trainer.js";

export const SAVED_SELECTIONS_STORAGE_KEY = "problemcloud:practice:saved-selections:v1";

export type SavedSelection = {
    id: string;
    name: string;
    settings: PracticeSettings;
    createdAt: string;
    updatedAt: string;
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
    try {
        return typeof globalThis !== "undefined" && "localStorage" in globalThis
            ? globalThis.localStorage
            : null;
    } catch {
        return null;
    }
}

function generateSelectionId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return `sel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function cloneSettings(settings: PracticeSettings): PracticeSettings {
    return JSON.parse(JSON.stringify(settings)) as PracticeSettings;
}

export function normalizeSavedSelections(raw: unknown): SavedSelection[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const normalized: SavedSelection[] = [];
    const fallbackNow = new Date().toISOString();

    for (const entry of raw) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const candidate = entry as Record<string, unknown>;
        if (typeof candidate.id !== "string") continue;
        const id = candidate.id.trim();
        if (!id || seen.has(id)) continue;
        if (typeof candidate.name !== "string") continue;
        const name = candidate.name.trim();
        if (!name) continue;
        if (
            !candidate.settings ||
            typeof candidate.settings !== "object" ||
            Array.isArray(candidate.settings)
        ) {
            continue;
        }

        const createdAt =
            typeof candidate.createdAt === "string" && candidate.createdAt.trim()
                ? candidate.createdAt
                : fallbackNow;
        const updatedAt =
            typeof candidate.updatedAt === "string" && candidate.updatedAt.trim()
                ? candidate.updatedAt
                : createdAt;

        seen.add(id);
        normalized.push({
            id,
            name,
            settings: cloneSettings(
                normalizePracticeHistory(candidate.settings as Partial<PracticeSettings>),
            ),
            createdAt,
            updatedAt,
        });
    }

    return normalized;
}

export function upsertSavedSelection(
    list: readonly SavedSelection[],
    input: {
        id?: string;
        name: string;
        settings: PracticeSettings;
        now?: string;
    },
): SavedSelection[] {
    const name = input.name.trim();
    if (!name) return [...list];

    const now = input.now ?? new Date().toISOString();
    const id = input.id?.trim() || generateSelectionId();
    const existingIndex = list.findIndex((item) => item.id === id);

    if (existingIndex >= 0) {
        const existing = list[existingIndex];
        const updated: SavedSelection = {
            ...existing,
            name,
            settings: cloneSettings(input.settings),
            updatedAt: now,
        };
        return list.map((item, idx) => (idx === existingIndex ? updated : item));
    }

    const created: SavedSelection = {
        id,
        name,
        settings: cloneSettings(input.settings),
        createdAt: now,
        updatedAt: now,
    };
    return [created, ...list];
}

export function renameSavedSelection(
    list: readonly SavedSelection[],
    id: string,
    name: string,
    now = new Date().toISOString(),
): SavedSelection[] {
    const trimmed = name.trim();
    if (!trimmed) return [...list];
    return list.map((item) =>
        item.id === id ? { ...item, name: trimmed, updatedAt: now } : item,
    );
}

export function deleteSavedSelection(
    list: readonly SavedSelection[],
    id: string,
): SavedSelection[] {
    return list.filter((item) => item.id !== id);
}

export function loadSavedSelections(
    storage: Pick<Storage, "getItem"> | null = defaultStorage(),
): SavedSelection[] {
    try {
        const raw = storage?.getItem(SAVED_SELECTIONS_STORAGE_KEY);
        if (!raw) return [];
        return normalizeSavedSelections(JSON.parse(raw));
    } catch {
        return [];
    }
}

export function saveSavedSelections(
    list: readonly SavedSelection[],
    storage: Pick<Storage, "setItem"> | null = defaultStorage(),
): void {
    try {
        storage?.setItem(SAVED_SELECTIONS_STORAGE_KEY, JSON.stringify(list));
    } catch {
        // Storage may be unavailable under SSR or privacy-restricted contexts.
    }
}
