import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";

export type CatalogSeries = { id: number; name: string };

export const CATALOG_SERIES_TTL_MS = 5 * 60 * 1000;

interface CacheEntry<T> {
    value: T;
    expiresAt: number;
}

let seriesCache: CacheEntry<CatalogSeries[]> | null = null;
let seriesInFlight: Promise<CatalogSeries[]> | null = null;

export function clearCatalogCache(): void {
    seriesCache = null;
    seriesInFlight = null;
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

    if (seriesCache && seriesCache.expiresAt > now()) {
        return seriesCache.value.slice();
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
                seriesCache = { value: fromEdge.slice(), expiresAt: now() + ttlMs };
                return fromEdge;
            }
        }

        const fromDb = await fetchSeriesFromSupabase(supabase);
        seriesCache = { value: fromDb.slice(), expiresAt: now() + ttlMs };
        return fromDb;
    })().finally(() => {
        if (seriesInFlight === promise) {
            seriesInFlight = null;
        }
    });

    seriesInFlight = promise;
    return promise.then((rows) => rows.slice());
}
