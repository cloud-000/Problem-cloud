import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { hostedAllowanceFor } from "#lib/server/ai/hosted-usage.js";

export const GET: RequestHandler = async ({ locals: { user } }) => {
    const headers = { "cache-control": "private, no-store" };
    if (!user) return json({ error: "Authentication required" }, { status: 401, headers });
    return json({ allowance: await hostedAllowanceFor(user.id) }, { headers });
};
