import { describe, expect, test } from "bun:test";
import {
    decodeProfileCacheToken,
    encodeProfileCacheToken,
    type CachedProfile,
} from "./profile-cache";

const SAMPLE_PROFILE: CachedProfile = {
    id: "user-123",
    username: "euler",
    admin_rank: 0,
    status: null,
    focused_series: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    last_active_at: "2026-10-01T00:00:00Z",
};

describe("signed profile cache cookie", () => {
    test("round-trips a valid profile for the matching user within TTL", async () => {
        const now = 1_700_000_000_000;
        const token = await encodeProfileCacheToken(SAMPLE_PROFILE, "top-secret", now);
        expect(token).toBeTruthy();

        const decoded = await decodeProfileCacheToken(token!, "user-123", "top-secret", now + 60_000);
        expect(decoded).toEqual(SAMPLE_PROFILE);
    });

    test("rejects mismatched users, tampered payloads, wrong secrets, and expired tokens", async () => {
        const now = 1_700_000_000_000;
        const token = (await encodeProfileCacheToken(SAMPLE_PROFILE, "top-secret", now))!;

        expect(await decodeProfileCacheToken(token, "other-user", "top-secret", now)).toBeNull();
        expect(await decodeProfileCacheToken(token, "user-123", "wrong-secret", now)).toBeNull();
        expect(await decodeProfileCacheToken(token, "user-123", "top-secret", now + 31 * 60 * 1000)).toBeNull();

        const [payload, sig] = token.split(".");
        const tampered = `${payload.slice(0, -1)}${payload.endsWith("A") ? "B" : "A"}.${sig}`;
        expect(await decodeProfileCacheToken(tampered, "user-123", "top-secret", now)).toBeNull();
    });

    test("never caches profiles without a completed username", async () => {
        const incomplete: CachedProfile = { ...SAMPLE_PROFILE, username: null };
        expect(await encodeProfileCacheToken(incomplete, "top-secret")).toBeNull();
    });
});
