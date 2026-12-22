import type { RequestHandler } from "./$types";
import { assetKey } from "#lib/offline/checksum.js";
import { assetResponse, offlineAssetSource } from "#lib/server/offline/assets.js";
import { offlineErrorResponse, requireOfflineUser } from "#lib/server/offline/http.js";

export const GET: RequestHandler = async ({ locals, params, fetch }) => {
    await requireOfflineUser(locals);
    try {
        // Single-row O(1) lookup backed by offline_checkout_assets (with RLS
        // ownership & issued-status checks enforced in SQL), avoiding loading
        // megabytes of offline_package_pages JSONB per asset request.
        const { data: assetUrl, error: lookupError } = await locals.supabase.rpc("offline_checkout_asset_url", {
            p_checkout_id: params.checkoutId,
            p_asset_key: params.assetKey,
        });
        if (lookupError) throw lookupError;
        if (typeof assetUrl !== "string" || !assetUrl || (await assetKey(assetUrl)) !== params.assetKey) {
            throw new Error("OFFLINE_OPERATION_INVALID:unknown checkout asset");
        }
        const source = offlineAssetSource(assetUrl);
        if (!source) throw new Error("OFFLINE_OPERATION_INVALID:asset origin");
        return await assetResponse(source, "private, no-store", fetch);
    } catch (cause) {
        return offlineErrorResponse(cause);
    }
};
