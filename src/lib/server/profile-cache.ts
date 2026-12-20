import type { Cookies } from "@sveltejs/kit";
import type { Tables } from "#lib/types/database.types.js";

export const PROFILE_CACHE_COOKIE = "pc_profile_cache";
const PROFILE_CACHE_TTL_MS = 30 * 60 * 1000;
const PROFILE_CACHE_VERSION = 1;

export type CachedProfile = Tables<"profiles">;

interface SignedProfileEnvelope {
    v: number;
    uid: string;
    exp: number;
    profile: CachedProfile;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

function toBase64Url(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): Uint8Array | null {
    try {
        const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") +
            "=".repeat((4 - (encoded.length % 4)) % 4);
        const binary = atob(padded);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            out[i] = binary.charCodeAt(i);
        }
        return out;
    } catch {
        return null;
    }
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a[i] ^ b[i];
    }
    return diff === 0;
}

function getHmacKey(secret: string): Promise<CryptoKey> {
    let key = hmacKeyCache.get(secret);
    if (!key) {
        key = crypto.subtle.importKey(
            "raw",
            encoder.encode(`pc-profile-cache:v1:${secret}`),
            { name: "HMAC", hash: "SHA-256" },
            false,
            ["sign"],
        );
        hmacKeyCache.set(secret, key);
    }
    return key;
}

async function signPayload(payloadB64: string, secret: string): Promise<Uint8Array> {
    const key = await getHmacKey(secret);
    const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64));
    return new Uint8Array(sig);
}

function isValidProfile(value: unknown, expectedUserId: string): value is CachedProfile {
    if (typeof value !== "object" || value === null) return false;
    const p = value as Record<string, unknown>;
    return (
        p.id === expectedUserId &&
        typeof p.username === "string" &&
        p.username.length > 0 &&
        typeof p.admin_rank === "number" &&
        typeof p.last_active_at === "string"
    );
}

export async function encodeProfileCacheToken(
    profile: CachedProfile,
    secret: string,
    now = Date.now(),
): Promise<string | null> {
    if (!secret || !profile.username) return null;
    const envelope: SignedProfileEnvelope = {
        v: PROFILE_CACHE_VERSION,
        uid: profile.id,
        exp: now + PROFILE_CACHE_TTL_MS,
        profile,
    };
    const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(envelope)));
    const sig = await signPayload(payloadB64, secret);
    return `${payloadB64}.${toBase64Url(sig)}`;
}

export async function decodeProfileCacheToken(
    token: string | undefined,
    expectedUserId: string,
    secret: string,
    now = Date.now(),
): Promise<CachedProfile | null> {
    if (!token || !secret || !expectedUserId) return null;
    const dot = token.indexOf(".");
    if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;

    const payloadB64 = token.slice(0, dot);
    const sigB64 = token.slice(dot + 1);
    const providedSig = fromBase64Url(sigB64);
    if (!providedSig) return null;

    const expectedSig = await signPayload(payloadB64, secret);
    if (!constantTimeEqual(providedSig, expectedSig)) return null;

    const payloadBytes = fromBase64Url(payloadB64);
    if (!payloadBytes) return null;

    try {
        const parsed = JSON.parse(decoder.decode(payloadBytes)) as Partial<SignedProfileEnvelope>;
        if (
            parsed.v !== PROFILE_CACHE_VERSION ||
            parsed.uid !== expectedUserId ||
            typeof parsed.exp !== "number" ||
            parsed.exp <= now
        ) {
            return null;
        }
        return isValidProfile(parsed.profile, expectedUserId) ? parsed.profile : null;
    } catch {
        return null;
    }
}

export async function readCachedProfile(
    cookies: Cookies,
    userId: string,
    secret: string,
): Promise<CachedProfile | null> {
    if (!secret) return null;
    return decodeProfileCacheToken(cookies.get(PROFILE_CACHE_COOKIE), userId, secret);
}

export async function writeCachedProfile(
    cookies: Cookies,
    profile: CachedProfile,
    secret: string,
    secure: boolean,
): Promise<void> {
    const token = await encodeProfileCacheToken(profile, secret);
    if (!token) return;
    cookies.set(PROFILE_CACHE_COOKIE, token, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure,
        maxAge: Math.floor(PROFILE_CACHE_TTL_MS / 1000),
    });
}

export function clearCachedProfile(cookies: Cookies): void {
    cookies.delete(PROFILE_CACHE_COOKIE, { path: "/" });
}
