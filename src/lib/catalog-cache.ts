import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { isTopicCode, mergeRawTagCounts, type CatalogTag, type RawCatalogTag } from "#lib/tags.js";

export type CatalogSeries = { id: number; name: string };
export type { CatalogTag } from "#lib/tags.js";

export const CATALOG_SERIES_TTL_MS = 5 * 60 * 1000;
export const CATALOG_SERIES_MAX_STALE_MS = 24 * 60 * 60 * 1000;
const CATALOG_SERIES_STORAGE_KEY = "problem-cloud:catalog-series:v1";
export const CATALOG_TAGS_TTL_MS = 10 * 60 * 1000;
export const CATALOG_TAGS_MAX_STALE_MS = 24 * 60 * 60 * 1000;
const CATALOG_TAGS_STORAGE_KEY = "problem-cloud:catalog-tags:v1";

interface CacheEntry<T> {
    value: T;
    expiresAt: number;
}

interface PersistedSeriesPayload {
    value: CatalogSeries[];
    expiresAt: number;
    storedAt: number;
}

interface PersistedTagsPayload {
    value: CatalogTag[];
    expiresAt: number;
    storedAt: number;
}

let seriesCache: CacheEntry<CatalogSeries[]> | null = null;
let seriesInFlight: Promise<CatalogSeries[]> | null = null;

let tagsCache: CacheEntry<CatalogTag[]> | null = null;
let tagsInFlight: Promise<CatalogTag[]> | null = null;

function cloneCatalogTags(rows: readonly CatalogTag[]): CatalogTag[] {
    return rows.map((tag) => ({ ...tag }));
}

function getTagStorage(): Storage | null {
    if (typeof window === "undefined") return null;
    try {
        return typeof window.localStorage !== "undefined" ? window.localStorage : null;
    } catch {
        return null;
    }
}

function readPersistedTags(nowMs: number): PersistedTagsPayload | null {
    const storage = getTagStorage();
    if (!storage) return null;
    try {
        const raw = storage.getItem(CATALOG_TAGS_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<PersistedTagsPayload> | null;
        if (
            !parsed ||
            !isCatalogTagArray(parsed.value) ||
            typeof parsed.expiresAt !== "number" ||
            typeof parsed.storedAt !== "number"
        ) {
            return null;
        }
        if (nowMs - parsed.storedAt > CATALOG_TAGS_MAX_STALE_MS) return null;
        return {
            value: parsed.value,
            expiresAt: parsed.expiresAt,
            storedAt: parsed.storedAt,
        };
    } catch {
        return null;
    }
}

function writePersistedTags(value: readonly CatalogTag[], expiresAt: number, nowMs: number): void {
    const storage = getTagStorage();
    if (!storage) return;
    try {
        const payload: PersistedTagsPayload = {
            value: cloneCatalogTags(value),
            expiresAt,
            storedAt: nowMs,
        };
        storage.setItem(CATALOG_TAGS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
        // Ignore storage quota or private-mode errors.
    }
}

function readPersistedSeries(nowMs: number): PersistedSeriesPayload | null {
    const storage = getTagStorage();
    if (!storage) return null;
    try {
        const raw = storage.getItem(CATALOG_SERIES_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<PersistedSeriesPayload> | null;
        if (
            !parsed ||
            !isCatalogSeriesArray(parsed.value) ||
            typeof parsed.expiresAt !== "number" ||
            typeof parsed.storedAt !== "number"
        ) {
            return null;
        }
        if (nowMs - parsed.storedAt > CATALOG_SERIES_MAX_STALE_MS) return null;
        return {
            value: parsed.value,
            expiresAt: parsed.expiresAt,
            storedAt: parsed.storedAt,
        };
    } catch {
        return null;
    }
}

function writePersistedSeries(value: readonly CatalogSeries[], expiresAt: number, nowMs: number): void {
    const storage = getTagStorage();
    if (!storage) return;
    try {
        const payload: PersistedSeriesPayload = {
            value: value.map((s) => ({ id: s.id, name: s.name })),
            expiresAt,
            storedAt: nowMs,
        };
        storage.setItem(CATALOG_SERIES_STORAGE_KEY, JSON.stringify(payload));
    } catch {
        // Ignore storage quota or private-mode errors.
    }
}

function clearPersistedTags(): void {
    const storage = getTagStorage();
    if (!storage) return;
    try {
        storage.removeItem(CATALOG_TAGS_STORAGE_KEY);
        storage.removeItem(CATALOG_SERIES_STORAGE_KEY);
    } catch {
        // Ignore storage errors.
    }
}

/** Seed the series cache (e.g. from `/welcome`'s SSR catalog) to avoid refetching on navigation. */
export function seedCatalogSeries(
    rows: readonly CatalogSeries[],
    options: { ttlMs?: number; now?: () => number } = {},
): void {
    const nowMs = (options.now ?? Date.now)();
    const expiresAt = nowMs + (options.ttlMs ?? CATALOG_SERIES_TTL_MS);
    const cloned = rows.map((s) => ({ id: s.id, name: s.name }));
    seriesCache = { value: cloned, expiresAt };
    writePersistedSeries(cloned, expiresAt, nowMs);
}

/** Synchronously returns cached series from memory or `localStorage` within the 24h SWR window. */
export function peekCatalogSeries(options: { now?: () => number } = {}): CatalogSeries[] | null {
    if (seriesCache) return seriesCache.value.slice();
    const now = options.now ?? Date.now;
    const persisted = readPersistedSeries(now());
    if (!persisted) return null;
    seriesCache = { value: persisted.value.slice(), expiresAt: persisted.expiresAt };
    return persisted.value.slice();
}

export function clearCatalogCache(): void {
    seriesCache = null;
    seriesInFlight = null;
    tagsCache = null;
    tagsInFlight = null;
    clearPersistedTags();
}

/**
 * Synchronously returns cached catalog tags from memory or `localStorage`
 * (including stale entries within the 24h SWR window) so pickers can render
 * on frame 0 without flashing a loading placeholder while revalidating.
 */
export function peekCatalogTags(options: { now?: () => number } = {}): CatalogTag[] | null {
    if (tagsCache) {
        return cloneCatalogTags(tagsCache.value);
    }
    const now = options.now ?? Date.now;
    const persisted = readPersistedTags(now());
    if (!persisted) return null;
    tagsCache = { value: cloneCatalogTags(persisted.value), expiresAt: persisted.expiresAt };
    return cloneCatalogTags(persisted.value);
}

function isCatalogSeriesArray(value: unknown): value is CatalogSeries[] {
    return (
        Array.isArray(value) &&
        value.every(
            (item) =>
                item !== null &&
                typeof item === "object" &&
                typeof (item as Record<string, unknown>).id === "number" &&
                typeof (item as Record<string, unknown>).name === "string",
        )
    );
}

function isCatalogTagArray(value: unknown): value is CatalogTag[] {
    return (
        Array.isArray(value) &&
        value.every(
            (item) =>
                item !== null &&
                typeof item === "object" &&
                typeof (item as Record<string, unknown>).slug === "string" &&
                typeof (item as Record<string, unknown>).label === "string" &&
                isTopicCode((item as Record<string, unknown>).topic as string) &&
                typeof (item as Record<string, unknown>).count === "number",
        )
    );
}

async function fetchSeriesFromEdge(fetcher: typeof fetch): Promise<CatalogSeries[] | null> {
    try {
        const response = await fetcher("/api/catalog/meta", {
            headers: { accept: "application/json" },
        });
        if (!response.ok) return null;
        const payload = (await response.json()) as { series?: unknown };
        return isCatalogSeriesArray(payload?.series) ? payload.series : null;
    } catch {
        return null;
    }
}

async function fetchSeriesFromSupabase(supabase: SupabaseClient<Database>): Promise<CatalogSeries[]> {
    const { data, error } = await supabase.from("series").select("id, name").order("name");
    if (error) throw error;
    return (data ?? []).map((row) => ({ id: row.id, name: row.name }));
}

async function fetchTagsFromEdge(fetcher: typeof fetch): Promise<CatalogTag[] | null> {
    try {
        const response = await fetcher("/api/catalog/meta?include=tags", {
            headers: { accept: "application/json" },
        });
        if (!response.ok) return null;
        const payload = (await response.json()) as { tags?: unknown };
        return isCatalogTagArray(payload?.tags) ? payload.tags : null;
    } catch {
        return null;
    }
}

async function fetchTagsFromSupabase(supabase: SupabaseClient<Database>): Promise<CatalogTag[]> {
    const { data, error } = await supabase.rpc("catalog_tags");
    if (error) throw error;
    return mergeRawTagCounts((data ?? []) as RawCatalogTag[]);
}

export interface LoadCatalogSeriesOptions {
    fetcher?: typeof fetch;
    ttlMs?: number;
    now?: () => number;
}

/**
 * Loads the public series list with in-memory TTL caching and in-flight
 * deduplication. In the browser, prefers the edge-cached `/api/catalog/meta`
 * endpoint and falls back to Supabase on error; outside the browser, queries
 * Supabase directly.
 */
export async function loadCatalogSeries(
    supabase: SupabaseClient<Database>,
    options: LoadCatalogSeriesOptions = {},
): Promise<CatalogSeries[]> {
    const now = options.now ?? Date.now;
    const ttlMs = options.ttlMs ?? CATALOG_SERIES_TTL_MS;

    const nowMs = now();

    if (seriesCache && seriesCache.expiresAt > nowMs) {
        return seriesCache.value.slice();
    }

    if (!seriesCache) {
        const persisted = readPersistedSeries(nowMs);
        if (persisted && persisted.expiresAt > nowMs) {
            seriesCache = { value: persisted.value.slice(), expiresAt: persisted.expiresAt };
            return persisted.value.slice();
        }
    }

    if (seriesInFlight) {
        return seriesInFlight.then((rows) => rows.slice());
    }

    const promise = (async (): Promise<CatalogSeries[]> => {
        const isBrowser = typeof window !== "undefined";
        const fetcher = options.fetcher ?? globalThis.fetch;

        if (isBrowser && typeof fetcher === "function") {
            const fromEdge = await fetchSeriesFromEdge(fetcher);
            if (fromEdge) {
                const fetchedAt = now();
                const expiresAt = fetchedAt + ttlMs;
                seriesCache = { value: fromEdge.slice(), expiresAt };
                writePersistedSeries(fromEdge, expiresAt, fetchedAt);
                return fromEdge;
            }
        }

        const fromDb = await fetchSeriesFromSupabase(supabase);
        const fetchedAt = now();
        const expiresAt = fetchedAt + ttlMs;
        seriesCache = { value: fromDb.slice(), expiresAt };
        writePersistedSeries(fromDb, expiresAt, fetchedAt);
        return fromDb;
    })().finally(() => {
        if (seriesInFlight === promise) {
            seriesInFlight = null;
        }
    });

    seriesInFlight = promise;
    return promise.then((rows) => rows.slice());
}

/**
 * Loads the canonical, topic-grouped tag catalog with problem counts.
 * Prefers the edge-cached `/api/catalog/meta?include=tags` endpoint in the
 * browser and falls back to the `catalog_tags` RPC directly.
 */
export async function loadCatalogTags(
    supabase: SupabaseClient<Database>,
    options: LoadCatalogSeriesOptions = {},
): Promise<CatalogTag[]> {
    const now = options.now ?? Date.now;
    const ttlMs = options.ttlMs ?? CATALOG_TAGS_TTL_MS;
    const nowMs = now();

    if (tagsCache && tagsCache.expiresAt > nowMs) {
        return cloneCatalogTags(tagsCache.value);
    }

    if (!tagsCache) {
        const persisted = readPersistedTags(nowMs);
        if (persisted && persisted.expiresAt > nowMs) {
            tagsCache = { value: cloneCatalogTags(persisted.value), expiresAt: persisted.expiresAt };
            return cloneCatalogTags(persisted.value);
        }
    }

    if (tagsInFlight) {
        return tagsInFlight.then(cloneCatalogTags);
    }

    const promise = (async (): Promise<CatalogTag[]> => {
        const isBrowser = typeof window !== "undefined";
        const fetcher = options.fetcher ?? globalThis.fetch;

        if (isBrowser && typeof fetcher === "function") {
            const fromEdge = await fetchTagsFromEdge(fetcher);
            if (fromEdge) {
                const fetchedAt = now();
                const expiresAt = fetchedAt + ttlMs;
                tagsCache = { value: cloneCatalogTags(fromEdge), expiresAt };
                writePersistedTags(fromEdge, expiresAt, fetchedAt);
                return fromEdge;
            }
        }

        const fromDb = await fetchTagsFromSupabase(supabase);
        const fetchedAt = now();
        const expiresAt = fetchedAt + ttlMs;
        tagsCache = { value: cloneCatalogTags(fromDb), expiresAt };
        writePersistedTags(fromDb, expiresAt, fetchedAt);
        return fromDb;
    })().finally(() => {
        if (tagsInFlight === promise) {
            tagsInFlight = null;
        }
    });

    tagsInFlight = promise;
    return promise.then(cloneCatalogTags);
}
