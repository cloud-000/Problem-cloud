import { json, type RequestHandler } from "@sveltejs/kit";
import { createClient } from "@supabase/supabase-js";
import { PUBLIC_SUPABASE_PUBLISHABLE_KEY, PUBLIC_SUPABASE_URL } from "$app/env/public";
import { getEdgeCache, putInEdgeCache } from "#lib/server/edge-cache.js";
import { mergeRawTagCounts, type CatalogTag, type RawCatalogTag } from "#lib/tags.js";
import type { Database } from "#lib/types/database.types.js";
import { loadWelcomeCatalogDirect } from "../../../(splash)/welcome/welcome-catalog";
import type { WelcomeProblem } from "../../../(splash)/welcome/welcome-trainer";

const CATALOG_META_CACHE_CONTROL = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";

export interface CatalogMetaResponse {
    series?: { id: number; name: string }[];
    tags?: CatalogTag[];
    problemCount?: number | null;
    welcomeProblems?: WelcomeProblem[];
}

function createAnonymousCatalogClient(fetcher: typeof fetch) {
    return createClient<Database>(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
        global: { fetch: fetcher },
        auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
        },
    });
}

export const GET: RequestHandler = async ({ url, fetch, platform }) => {
    const include = url.searchParams.get("include");
    const includeWelcome = include === "welcome";
    const includeTags = include === "tags";
    const canonicalPath = includeWelcome
        ? "/api/catalog/meta?include=welcome"
        : includeTags
          ? "/api/catalog/meta?include=tags"
          : "/api/catalog/meta";
    const edgeCache = getEdgeCache();
    const cacheKey = new Request(new URL(canonicalPath, url.origin));

    if (edgeCache) {
        const cached = await edgeCache.match(cacheKey).catch(() => undefined);
        if (cached) {
            return cached;
        }
    }

    const supabase = createAnonymousCatalogClient(fetch);

    try {
        let payload: CatalogMetaResponse;
        if (includeWelcome) {
            const welcome = await loadWelcomeCatalogDirect(supabase);
            if (welcome.series.length === 0 || welcome.problems.length === 0) {
                return json(
                    { error: "Welcome catalog unavailable" },
                    { status: 503, headers: { "cache-control": "no-store" } },
                );
            }
            payload = {
                series: welcome.series,
                problemCount: welcome.problemCount,
                welcomeProblems: welcome.problems,
            };
        } else if (includeTags) {
            const { data, error } = await supabase.rpc("catalog_tags");
            if (error) {
                return json(
                    { error: "Catalog tags unavailable" },
                    { status: 503, headers: { "cache-control": "no-store" } },
                );
            }
            payload = {
                tags: mergeRawTagCounts((data ?? []) as RawCatalogTag[]),
            };
        } else {
            const { data, error } = await supabase.from("series").select("id, name").order("name");
            if (error) {
                return json(
                    { error: "Catalog metadata unavailable" },
                    { status: 503, headers: { "cache-control": "no-store" } },
                );
            }
            payload = {
                series: (data ?? []).map((row) => ({ id: row.id, name: row.name })),
            };
        }

        const response = json(payload, {
            headers: {
                "cache-control": CATALOG_META_CACHE_CONTROL,
            },
        });
        putInEdgeCache(edgeCache, cacheKey, response, platform);
        return response;
    } catch {
        return json(
            { error: "Catalog metadata unavailable" },
            { status: 503, headers: { "cache-control": "no-store" } },
        );
    }
};
