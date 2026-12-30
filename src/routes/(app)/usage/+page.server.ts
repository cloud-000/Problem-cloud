import type { PageServerLoad } from "./$types";
import { hostedAllowanceFor } from "#lib/server/ai/hosted-usage.js";

export const load: PageServerLoad = async ({ locals: { user }, depends }) => {
    depends("ai:hosted-usage");
    if (!user) return { serverAllowance: null };
    try {
        return { serverAllowance: await hostedAllowanceFor(user.id) };
    } catch {
        return { serverAllowance: undefined };
    }
};
