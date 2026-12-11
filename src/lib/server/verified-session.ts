import type { Session, SupabaseClient, User } from "@supabase/supabase-js";

type SessionAuth = Pick<SupabaseClient["auth"], "getClaims" | "getSession">;

export async function readVerifiedSession(
    auth: SessionAuth,
): Promise<{ session: Session | null; user: User | null }> {
    const { data: claimsData, error } =
        await auth.getClaims();
    if (error || !claimsData?.claims) {
        return { session: null, user: null };
    }
    const {
        data: { session: rawSession },
    } = await auth.getSession();

    const { claims } = claimsData;
    const user: User = {
        id: claims.sub ?? "",
        created_at: claims.created_at || (claims.iat
            ? new Date(claims.iat * 1000).toISOString()
            : new Date().toISOString()),
        aud: (Array.isArray(claims.aud) ? claims.aud[0] : claims.aud) ?? "authenticated",
        role: claims.role,
        email: claims.email,
        email_confirmed_at: claims.email_verified
            ? new Date().toISOString()
            : undefined,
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
