import { describe, expect, mock, test } from "bun:test";
import { AuthError, type Session } from "@supabase/supabase-js";
import { readVerifiedSession } from "./verified-session";

describe("server session verification", () => {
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
});
