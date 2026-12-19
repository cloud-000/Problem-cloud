import { describe, expect, test } from "bun:test";
import { randomUUID, randomUUIDWith, uuidV4FromBytes } from "./uuid";

const UUID_V4_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("randomUUID", () => {
    test("returns a valid v4 UUID in the default runtime", () => {
        const id = randomUUID();
        expect(id).toMatch(UUID_V4_PATTERN);
    });

    test("prefers crypto.randomUUID when available", () => {
        const expected = "11111111-2222-4333-8444-555555555555";
        const result = randomUUIDWith({
            randomUUID: () => expected,
            getRandomValues: () => {
                throw new Error("should not call getRandomValues when randomUUID exists");
            },
        });
        expect(result).toBe(expected);
    });

    test("falls back to crypto.getRandomValues when randomUUID is absent (insecure HTTP context)", () => {
        const insecureCrypto = {
            getRandomValues: (arr: Uint8Array<ArrayBuffer>) =>
                crypto.getRandomValues(arr),
        };
        const a = randomUUIDWith(insecureCrypto);
        const b = randomUUIDWith(insecureCrypto);
        expect(a).toMatch(UUID_V4_PATTERN);
        expect(b).toMatch(UUID_V4_PATTERN);
        expect(a).not.toBe(b);
    });

    test("sets RFC 4122 version 4 and variant bits on arbitrary byte patterns", () => {
        const zeros = uuidV4FromBytes(new Uint8Array(16).fill(0x00));
        expect(zeros).toBe("00000000-0000-4000-8000-000000000000");

        const ones = uuidV4FromBytes(new Uint8Array(16).fill(0xff));
        expect(ones).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    });

    test("throws when neither randomUUID nor getRandomValues is available", () => {
        expect(() => randomUUIDWith(undefined)).toThrow(
            "Web Crypto random UUID generation is unavailable",
        );
        expect(() => randomUUIDWith({})).toThrow(
            "Web Crypto random UUID generation is unavailable",
        );
    });
});
