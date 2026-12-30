import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { seedCatalogSeries } from "#lib/catalog-cache.js";
import { WELCOME_PREFERRED_SERIES, loadWelcomeProblems, type WelcomeProblem } from "./welcome-trainer";

export type WelcomeCatalog = {
    problemCount: number | null;
    series: { id: number; name: string }[];
    problems: WelcomeProblem[];
};

export async function loadWelcomeCatalogDirect(supabase: SupabaseClient<Database>): Promise<WelcomeCatalog> {
    const [problems, series, preferredWelcomeProblems] = await Promise.all([
        supabase.from("problems").select("id", { count: "exact", head: true }),
        supabase.from("series").select("id, name").order("name"),
        loadWelcomeProblems(supabase, WELCOME_PREFERRED_SERIES),
    ]);

    const seriesRows = series.error ? [] : (series.data ?? []);
    let welcomeProblems = preferredWelcomeProblems;
    if (welcomeProblems.length === 0) {
        welcomeProblems = await loadWelcomeProblems(supabase, null);
    }

    return {
        problemCount: problems.error ? null : (problems.count ?? null),
        series: seriesRows,
        problems: welcomeProblems,
    };
}

export function parseWelcomeCatalogPayload(payload: unknown): WelcomeCatalog | null {
    if (payload === null || typeof payload !== "object") return null;
    const obj = payload as Record<string, unknown>;
    if (!Array.isArray(obj.series) || !Array.isArray(obj.welcomeProblems)) return null;
    const seriesValid = obj.series.every(
        (item) =>
            item !== null &&
            typeof item === "object" &&
            typeof (item as Record<string, unknown>).id === "number" &&
            typeof (item as Record<string, unknown>).name === "string",
    );
    if (!seriesValid) return null;
    const problemCount =
        obj.problemCount === null || typeof obj.problemCount === "number" ? obj.problemCount : null;
    return {
        problemCount,
        series: obj.series as { id: number; name: string }[],
        problems: obj.welcomeProblems as WelcomeProblem[],
    };
}

export async function loadWelcomeCatalog(
    supabase?: SupabaseClient<Database>,
    fetcher: typeof fetch = globalThis.fetch,
): Promise<WelcomeCatalog> {
    if (typeof window !== "undefined" && typeof fetcher === "function") {
        try {
            const response = await fetcher("/api/catalog/meta?include=welcome", {
                headers: { accept: "application/json" },
            });
            if (response.ok) {
                const parsed = parseWelcomeCatalogPayload(await response.json());
                if (parsed) {
                    if (parsed.series.length > 0) seedCatalogSeries(parsed.series);
                    return parsed;
                }
            }
        } catch {
            // Fall back to direct Supabase queries below.
        }
    }

    if (supabase) {
        const direct = await loadWelcomeCatalogDirect(supabase);
        if (direct.series.length > 0) seedCatalogSeries(direct.series);
        return direct;
    }

    const [{ createClient }, { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY }] = await Promise.all([
        import("@supabase/supabase-js"),
        import("$app/env/public"),
    ]);
    const fallbackClient = createClient<Database>(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
        global: { fetch: fetcher },
        auth: {
            persistSession: false,
            autoRefreshToken: false,
            detectSessionInUrl: false,
            storageKey: "pc-public-anon",
        },
    });
    const direct = await loadWelcomeCatalogDirect(fallbackClient);
    if (direct.series.length > 0) seedCatalogSeries(direct.series);
    return direct;
}
