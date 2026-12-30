import { beforeEach, describe, expect, mock, test } from "bun:test";
import { AuthError, type JWK, type Session } from "@supabase/supabase-js";
import { clearJwksCache, readVerifiedSession } from "./verified-session";

describe("server session verification", () => {
    beforeEach(() => {
        clearJwksCache();
    });

    test("a failed claims check never consults the cookie session", async () => {
        const getSession = mock(async () => ({ data: { session: null }, error: null }));
        const result = await readVerifiedSession({
            getClaims: async () => ({ data: null, error: new AuthError("invalid JWT") }),
            getSession,
        });
        expect(result).toEqual({ session: null, user: null });
        expect(getSession).not.toHaveBeenCalled();
    });

    test("session identity comes from verified claims, even when the cookie disagrees", async () => {
        const rawSession: Session = {
            access_token: "bearer",
            refresh_token: "refresh",
            expires_in: 3600,
            token_type: "bearer",
            get user(): never {
                throw new Error("cookie identity is untrusted");
            },
        };
        const result = await readVerifiedSession({
            getClaims: async () => ({
                data: {
                    claims: {
                        iss: "https://example.test/auth/v1",
                        sub: "verified",
                        aud: ["authenticated"],
                        exp: 1700003600,
                        iat: 1700000000,
                        role: "authenticated",
                        aal: "aal1",
                        session_id: "verified-session",
                    },
                    header: { alg: "ES256", kid: "test", typ: "JWT" },
                    signature: new Uint8Array(),
                },
                error: null,
            }),
            getSession: async () => ({ data: { session: rawSession }, error: null }),
        });

        expect(result.user?.id).toBe("verified");
        expect(result.user?.aud).toBe("authenticated");
        expect(result.session?.user).toEqual(result.user!);
        expect(result.session?.access_token).toBe("bearer");
    });

    test("caches JWKS across requests and invalidates on key rotation", async () => {
        const keyV1: JWK = {
            kty: "EC",
            alg: "ES256",
            kid: "kid-v1",
            use: "sig",
            crv: "P-256",
            x: "x",
            y: "y",
            key_ops: ["verify"],
            ext: true,
        };
        const keyV2: JWK = { ...keyV1, kid: "kid-v2" };
        let fetchCount = 0;
        const fetchFn = (async () => {
            fetchCount += 1;
            const keys = fetchCount === 1 ? [keyV1] : [keyV2];
            return new Response(JSON.stringify({ keys }), {
                status: 200,
                headers: { "content-type": "application/json" },
            });
        }) as unknown as typeof fetch;

        let activeKid = "kid-v1";
        const seenJwks: Array<{ keys: JWK[] } | undefined> = [];
        const makeAuth = () => ({
            getClaims: async (_jwt?: string, opts?: { jwks?: { keys: JWK[] } }) => {
                seenJwks.push(opts?.jwks);
                return {
                    data: {
                        claims: {
                            iss: "https://example.test/auth/v1",
                            sub: "user-1",
                            aud: ["authenticated"],
                            exp: 1700003600,
                            iat: 1700000000,
                            role: "authenticated",
                            aal: "aal1",
                            session_id: "s-1",
                        },
                        header: { alg: "ES256" as const, kid: activeKid, typ: "JWT" },
                        signature: new Uint8Array(),
                    },
                    error: null,
                };
            },
            getSession: async () => ({ data: { session: null }, error: null }),
        });

        // Two requests reuse the cached JWKS (only 1 network fetch)
        await readVerifiedSession(makeAuth(), { supabaseUrl: "https://example.test", hasAuthCookie: true, fetchFn });
        await readVerifiedSession(makeAuth(), { supabaseUrl: "https://example.test", hasAuthCookie: true, fetchFn });
        expect(fetchCount).toBe(1);
        expect(seenJwks[0]?.keys[0]?.kid).toBe("kid-v1");
        expect(seenJwks[1]?.keys[0]?.kid).toBe("kid-v1");

        // When a rotated kid is verified, the stale cache is dropped for the next call
        activeKid = "kid-v2";
        await readVerifiedSession(makeAuth(), { supabaseUrl: "https://example.test", hasAuthCookie: true, fetchFn });
        expect(fetchCount).toBe(1);
        await readVerifiedSession(makeAuth(), { supabaseUrl: "https://example.test", hasAuthCookie: true, fetchFn });
        expect(fetchCount).toBe(2);
        expect(seenJwks[3]?.keys[0]?.kid).toBe("kid-v2");
    });

    test("skips JWKS prefetch when the request carries no auth cookie", async () => {
        const fetchFn = mock(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
        await readVerifiedSession(
            {
                getClaims: async () => ({ data: null, error: null }),
                getSession: async () => ({ data: { session: null }, error: null }),
            },
            { supabaseUrl: "https://example.test", hasAuthCookie: false, fetchFn },
        );
        expect(fetchFn).not.toHaveBeenCalled();
    });

    test("survives synchronous edgeCache.delete / waitUntil throws on JWKS kid rotation", async () => {
        const keyV1: JWK = {
            kty: "EC",
            alg: "ES256",
            kid: "kid-v1",
            use: "sig",
            crv: "P-256",
            x: "a",
            y: "b",
            key_ops: ["verify"],
            ext: true,
        };
        const fetchFn = (async () =>
            new Response(JSON.stringify({ keys: [keyV1] }), {
                status: 200,
                headers: { "content-type": "application/json" },
            })) as unknown as typeof fetch;

        const origCaches = (globalThis as unknown as Record<string, unknown>).caches;
        (globalThis as unknown as Record<string, unknown>).caches = {
            default: {
                match: async () => undefined,
                put: async () => undefined,
                delete: () => {
                    throw new Error("edge cache unavailable");
                },
            },
        };

        try {
            const result = await readVerifiedSession(
                {
                    getClaims: async () => ({
                        data: {
                            claims: {
                                iss: "https://example.test/auth/v1",
                                sub: "user-1",
                                aud: ["authenticated"],
                                exp: 1700003600,
                                iat: 1700000000,
                                role: "authenticated",
                                aal: "aal1",
                                session_id: "s-1",
                            },
                            header: { alg: "ES256" as const, kid: "kid-rotated", typ: "JWT" },
                            signature: new Uint8Array(),
                        },
                        error: null,
                    }),
                    getSession: async () => ({ data: { session: null }, error: null }),
                },
                {
                    supabaseUrl: "https://example.test",
                    hasAuthCookie: true,
                    fetchFn,
                    waitUntil: () => {
                        throw new Error("waitUntil failed");
                    },
                },
            );
            expect(result.user?.id).toBe("user-1");
        } finally {
            (globalThis as unknown as Record<string, unknown>).caches = origCaches;
        }
    });
});
