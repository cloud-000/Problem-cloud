import { createBrowserClient, createServerClient, isBrowser } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY } from "$app/env/public";
import type { LayoutLoad } from "./$types";
import type { Database } from "#lib/types/database.types.js";
import type { HostedAllowance } from "#lib/ai/hosted-allowance.js";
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

export const load: LayoutLoad = async ({ data, depends, fetch, url }) => {
    depends("supabase:auth");
    depends("ai:hosted-usage");

    const supabase = isBrowser()
        ? getBrowserSupabaseClient(fetch)
        : createServerClient<Database>(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
              global: { fetch },
              cookies: { getAll: () => data.cookies },
          });

    const { session, user, profile, aiCoachEnabled } = data;
    const eagerAllowance = url.pathname.startsWith("/usage") || url.pathname.startsWith("/settings");
    const fetchAllowance = (): Promise<HostedAllowance | null> =>
        fetch(resolve("/api/ai/allowance")).then(async (response): Promise<HostedAllowance | null> => {
            if (!response.ok) throw new Error("Allowance could not be loaded");
            const result: { allowance: HostedAllowance | null } = await response.json();
            return result.allowance;
        });

    const hostedAllowance =
        isBrowser() && user
            ? eagerAllowance
                ? fetchAllowance()
                : new Promise<HostedAllowance | null>((resolvePromise, rejectPromise) => {
                      const run = () => {
                          fetchAllowance().then(resolvePromise, rejectPromise);
                      };
                      const win = window as Window & {
                          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
                      };
                      if (typeof win.requestIdleCallback === "function") {
                          win.requestIdleCallback(run, { timeout: 1500 });
                      } else {
                          setTimeout(run, 1200);
                      }
                  })
            : null;
    // Consumers attach when the layout renders; mark an early rejection handled.
    hostedAllowance?.catch(() => {});

    return { supabase, session, user, profile, aiCoachEnabled, hostedAllowance };
};
