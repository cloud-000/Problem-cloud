import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import {
    WELCOME_PREFERRED_SERIES,
    loadWelcomeProblems,
    type WelcomeProblem,
} from "./welcome-trainer";

export type WelcomeCatalog = {
    problemCount: number | null;
    series: { id: number; name: string }[];
    problems: WelcomeProblem[];
};

export async function loadWelcomeCatalog(supabase: SupabaseClient<Database>): Promise<WelcomeCatalog> {
    const [problems, series, preferredWelcomeProblems] = await Promise.all([
        supabase.from("problems").select("id", { count: "exact", head: true }),
        supabase
            .from("series")
            .select("id, name")
            .order("name"),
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
