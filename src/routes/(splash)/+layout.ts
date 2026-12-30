import type { LayoutLoad } from "./$types";

/**
 * Keep the public splash shell free of `@supabase/supabase-js` (~214 KB raw JS):
 * `/welcome` receives edge-cached catalog data from SSR (`+page.server.ts`) and
 * `/api/catalog/meta?include=welcome`, only lazily importing Supabase if both fail.
 */
export const load: LayoutLoad = async ({ data }) => {
    return { signedIn: data.signedIn };
};
