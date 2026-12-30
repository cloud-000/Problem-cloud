import type { JWK, Session, SupabaseClient, User } from "@supabase/supabase-js";

type SessionAuth = Pick<SupabaseClient["auth"], "getClaims" | "getSession">;

type JwksPayload = { keys: JWK[] };

interface CachedJwks {
    jwks: JwksPayload;
    expiresAt: number;
}

const JWKS_TTL_MS = 10 * 60 * 1000;
const jwksMemoryCache = new Map<string, CachedJwks>();
const jwksInFlight = new Map<string, Promise<JwksPayload | null>>();

export interface VerifiedSessionOptions {
    /**
     * Base Supabase URL (e.g. `PUBLIC_SUPABASE_URL`). When provided, JWKS keys
     * are cached across requests in module memory (and Cloudflare's edge cache
     * when running on Workers) so `auth.getClaims()` verifies asymmetric JWTs
     * locally via WebCrypto instead of making a network round trip on every
     * per-request `createServerClient()` instance.
     */
    supabaseUrl?: string;
    /** Skip prefetching JWKS when the incoming request carries no auth cookie. */
    hasAuthCookie?: boolean;
    /** Optional Cloudflare Workers `ctx.waitUntil` so edge cache writes/deletes aren't cancelled. */
    waitUntil?: (promise: Promise<unknown>) => void;
    fetchFn?: typeof fetch;
    now?: () => number;
}

/** Visible for tests to clear cross-request JWKS cache state. */
export function clearJwksCache(): void {
    jwksMemoryCache.clear();
    jwksInFlight.clear();
}

function jwksUrlFor(supabaseUrl: string): string {
    return `${supabaseUrl.replace(/\/+$/, "")}/auth/v1/.well-known/jwks.json`;
}

function getEdgeCache(): Cache | null {
    const cachesApi = (globalThis as { caches?: { default?: Cache } }).caches;
    return cachesApi?.default ?? null;
}

function isValidJwks(value: unknown): value is JwksPayload {
    return (
        typeof value === "object" &&
        value !== null &&
        Array.isArray((value as { keys?: unknown }).keys) &&
        (value as { keys: unknown[] }).keys.length > 0
    );
}

async function loadCachedJwks(
    supabaseUrl: string,
    fetchFn: typeof fetch,
    now: () => number,
    waitUntil?: (promise: Promise<unknown>) => void,
): Promise<JwksPayload | null> {
    const url = jwksUrlFor(supabaseUrl);
    const currentTime = now();
    const cached = jwksMemoryCache.get(url);
    if (cached && cached.expiresAt > currentTime) {
        return cached.jwks;
    }

    const existing = jwksInFlight.get(url);
    if (existing) return existing;

    const task = (async (): Promise<JwksPayload | null> => {
        try {
            const edgeCache = getEdgeCache();
            if (edgeCache) {
                const edgeHit = await edgeCache.match(url);
                if (edgeHit) {
                    const parsed = await edgeHit.json();
                    if (isValidJwks(parsed)) {
                        jwksMemoryCache.set(url, {
                            jwks: parsed,
                            expiresAt: now() + JWKS_TTL_MS,
                        });
                        return parsed;
                    }
                }
            }

            const response = await fetchFn(url, {
                headers: { accept: "application/json" },
            });
            if (!response.ok) return null;
            const parsed = await response.json();
            if (!isValidJwks(parsed)) return null;

            jwksMemoryCache.set(url, {
                jwks: parsed,
                expiresAt: now() + JWKS_TTL_MS,
            });

            if (edgeCache) {
                const cacheable = new Response(JSON.stringify(parsed), {
                    headers: {
                        "content-type": "application/json",
                        "cache-control": `public, max-age=${Math.floor(JWKS_TTL_MS / 1000)}`,
                    },
                });
                const putPromise = edgeCache.put(url, cacheable).catch(() => undefined);
                if (waitUntil) waitUntil(putPromise);
                else await putPromise;
            }

            return parsed;
        } catch {
            return null;
        } finally {
            jwksInFlight.delete(url);
        }
    })();

    jwksInFlight.set(url, task);
    return task;
}

export async function readVerifiedSession(
    auth: SessionAuth,
    options?: VerifiedSessionOptions,
): Promise<{ session: Session | null; user: User | null }> {
    if (options?.hasAuthCookie === false) {
        return { session: null, user: null };
    }

    let cachedJwks: JwksPayload | null = null;
    if (options?.supabaseUrl) {
        cachedJwks = await loadCachedJwks(
            options.supabaseUrl,
            options.fetchFn ?? fetch,
            options.now ?? Date.now,
            options.waitUntil,
        );
    }

    const { data: claimsData, error } = cachedJwks
        ? await auth.getClaims(undefined, { jwks: cachedJwks })
        : await auth.getClaims();
    if (error || !claimsData?.claims) {
        return { session: null, user: null };
    }

    // If Supabase rotated signing keys and GoTrueClient fetched a newer kid
    // internally, drop the stale cached keyset from both memory and edge cache.
    const verifiedKid = claimsData.header?.kid;
    if (options?.supabaseUrl && cachedJwks && verifiedKid && !cachedJwks.keys.some((key) => key.kid === verifiedKid)) {
        const jwksUrl = jwksUrlFor(options.supabaseUrl);
        jwksMemoryCache.delete(jwksUrl);
        const edgeCache = getEdgeCache();
        if (edgeCache) {
            try {
                const delPromise = edgeCache.delete(jwksUrl).catch(() => undefined);
                if (options.waitUntil) options.waitUntil(delPromise);
                else await delPromise;
            } catch {
                // Edge cache deletion is best-effort; never fail a verified session.
            }
        }
    }

    const {
        data: { session: rawSession },
    } = await auth.getSession();

    const { claims } = claimsData;
    const user: User = {
        id: claims.sub ?? "",
        created_at:
            claims.created_at || (claims.iat ? new Date(claims.iat * 1000).toISOString() : new Date().toISOString()),
        aud: (Array.isArray(claims.aud) ? claims.aud[0] : claims.aud) ?? "authenticated",
        role: claims.role,
        email: claims.email,
        email_confirmed_at: claims.email_verified ? new Date().toISOString() : undefined,
        phone: claims.phone,
        app_metadata: claims.app_metadata || {},
        user_metadata: claims.user_metadata || {},
        is_anonymous: claims.is_anonymous,
    };

    // Rebuild the session with our JWT-validated `user`, reading only the
    // token fields — never `rawSession.user`, whose warning proxy would
    // trip on serialization downstream (getSession()'s user is untrusted).
    const session: Session | null = rawSession
        ? {
              access_token: rawSession.access_token,
              refresh_token: rawSession.refresh_token,
              expires_in: rawSession.expires_in,
              expires_at: rawSession.expires_at,
              token_type: rawSession.token_type,
              user,
          }
        : null;

    return { session, user };
}
