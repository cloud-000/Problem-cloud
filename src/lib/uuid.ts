type UUIDCrypto = {
    randomUUID?: () => string;
    getRandomValues?: (array: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>;
};

/**
 * Format 16 random bytes as an RFC 4122 version 4 UUID.
 */
export function uuidV4FromBytes(bytes: Uint8Array): string {
    const copy = bytes.slice(0, 16);
    if (copy.length < 16) {
        throw new Error("Expected at least 16 random bytes for UUIDv4");
    }
    copy[6] = (copy[6] & 0x0f) | 0x40;
    copy[8] = (copy[8] & 0x3f) | 0x80;
    const hex = Array.from(copy, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Generate an RFC 4122 version 4 UUID using the given Web Crypto object.
 *
 * Uses `crypto.randomUUID()` when present (secure contexts, Node, Bun) and
 * falls back to `crypto.getRandomValues()` in non-secure HTTP browser contexts
 * (such as LAN hosts or local dev tunnels like `http://t3lo.test:5173`) where
 * browsers omit `crypto.randomUUID` even though `crypto.getRandomValues` works.
 */
export function randomUUIDWith(cryptoSource: UUIDCrypto | undefined): string {
    if (cryptoSource) {
        if (typeof cryptoSource.randomUUID === "function") {
            return cryptoSource.randomUUID();
        }
        if (typeof cryptoSource.getRandomValues === "function") {
            const bytes = new Uint8Array(16);
            cryptoSource.getRandomValues(bytes);
            return uuidV4FromBytes(bytes);
        }
    }
    throw new Error("Web Crypto random UUID generation is unavailable");
}

/**
 * Generate an RFC 4122 version 4 UUID that works in both secure and non-secure
 * browser contexts.
 */
export function randomUUID(): string {
    return randomUUIDWith(typeof crypto !== "undefined" ? crypto : undefined);
}
