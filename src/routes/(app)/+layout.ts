import { createBrowserClient, createServerClient, isBrowser } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY } from "$app/env/public";
import type { LayoutLoad } from "./$types";
import type { Database } from "#lib/types/database.types.js";
import type { HostedAllowance } from "#lib/ai/hosted-allowance.js";
import { hostedAllowanceStore } from "#lib/state/hosted-allowance.svelte.js";
import { resolve } from "$app/paths";

let browserClient: SupabaseClient<Database> | null = null;
let activeFetch: typeof fetch | null = null;

function getBrowserSupabaseClient(fetchFn: typeof fetch): SupabaseClient<Database> {
    activeFetch = fetchFn;
    if (!browserClient) {
        browserClient = createBrowserClient<Database>(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
            isSingleton: true,
            global: {
                fetch: (input, init) => (activeFetch ?? globalThis.fetch)(input, init),
            },
        });
    }
    return browserClient;
}

/**
 * Deliberately does NOT read `url.pathname` so SvelteKit does not re-run this
 * layout loader on every client-side navigation. Hosted allowance is fetched
 * once (idle-deferred on first boot, cached in `hostedAllowanceStore`), and
 * force-refreshed whenever `invalidate("ai:hosted-usage")` re-runs this loader.
 */
export const load: LayoutLoad = async ({ data, depends, fetch }) => {
    depends("supabase:auth");
    depends("ai:hosted-usage");

    const supabase = isBrowser()
        ? getBrowserSupabaseClient(fetch)
        : createServerClient<Database>(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
              global: { fetch },
              cookies: { getAll: () => [] },
          });

    const { session, user, profile, aiCoachEnabled } = data;

    let hostedAllowance: Promise<HostedAllowance | null> | null = null;
    if (isBrowser() && user) {
        const pathname = typeof window !== "undefined" ? window.location.pathname : "";
        const eager = pathname.startsWith("/usage") || pathname.startsWith("/settings");
        // Since this loader has no url/route dependency, a re-run for the same user
        // after initial load means an explicit `invalidate("ai:hosted-usage")` or
        // `invalidate("supabase:auth")` occurred — force a fresh fetch.
        const isExplicitReload = hostedAllowanceStore.userId === user.id && hostedAllowanceStore.status !== "idle";
        const fetchAllowance = (): Promise<HostedAllowance | null> =>
            fetch(resolve("/api/ai/allowance")).then(async (response): Promise<HostedAllowance | null> => {
                if (!response.ok) throw new Error("Allowance could not be loaded");
                const result: { allowance: HostedAllowance | null } = await response.json();
                return result.allowance;
            });

        hostedAllowance = hostedAllowanceStore.load(user.id, fetchAllowance, {
            force: isExplicitReload,
            defer: !eager && !isExplicitReload,
        });
    } else if (isBrowser() && !user) {
        hostedAllowanceStore.clear();
    }

    return { supabase, session, user, profile, aiCoachEnabled, hostedAllowance };
};
