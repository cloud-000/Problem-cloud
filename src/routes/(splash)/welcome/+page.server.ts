import { createClient } from "@supabase/supabase-js";
import { PUBLIC_SUPABASE_PUBLISHABLE_KEY, PUBLIC_SUPABASE_URL } from "$app/env/public";
import { getEdgeCache, putInEdgeCache } from "#lib/server/edge-cache.js";
import type { Database } from "#lib/types/database.types.js";
import type { PageServerLoad } from "./$types";
import { loadWelcomeCatalogDirect, parseWelcomeCatalogPayload, type WelcomeCatalog } from "./welcome-catalog";

const CATALOG_META_CACHE_CONTROL = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";

export const load: PageServerLoad = async ({ url, fetch, platform }) => {
    const edgeCache = getEdgeCache();
    const cacheKey = new Request(new URL("/api/catalog/meta?include=welcome", url.origin));

    if (edgeCache) {
        try {
            const cached = await edgeCache.match(cacheKey);
            if (cached) {
                const parsed = parseWelcomeCatalogPayload(await cached.json());
                if (parsed) {
                    return { welcomeCatalog: parsed };
                }
            }
        } catch {
            // Fall through to direct fetch below.
        }
    }

    try {
        const supabase = createClient<Database>(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
            global: { fetch },
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false,
            },
        });
        const catalog: WelcomeCatalog = await loadWelcomeCatalogDirect(supabase);
        if (catalog.series.length === 0 || catalog.problems.length === 0) {
            // Never poison Cloudflare's shared edge cache (or lock the client into
            // an empty "ready" state) when Supabase had a transient hiccup.
            return { welcomeCatalog: null };
        }
        if (edgeCache) {
            const response = new Response(
                JSON.stringify({
                    series: catalog.series,
                    problemCount: catalog.problemCount,
                    welcomeProblems: catalog.problems,
                }),
                {
                    headers: {
                        "content-type": "application/json",
                        "cache-control": CATALOG_META_CACHE_CONTROL,
                    },
                },
            );
            putInEdgeCache(edgeCache, cacheKey, response, platform);
        }
        return { welcomeCatalog: catalog };
    } catch {
        return { welcomeCatalog: null };
    }
};
