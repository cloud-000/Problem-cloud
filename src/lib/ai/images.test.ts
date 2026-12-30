import { describe, expect, test } from "bun:test";
import {
    ALLOWED_IMAGE_MEDIA_TYPES,
    DEFAULT_IMAGE_ONLY_PROMPT,
    isAllowedImageMediaType,
    isValidImageDataUrl,
    MAX_USER_IMAGES,
    MAX_USER_IMAGE_DATA_URL_CHARS,
    MAX_USER_IMAGE_EDGE,
    prepareCoachImage,
} from "./images";

const SAMPLE_PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";
const SAMPLE_JPEG_DATA_URL = "data:image/jpeg;base64,/9j/4AAQ";

describe("coach image validation and preparation", () => {
    test("exports the shared limits and defaults", () => {
        expect(MAX_USER_IMAGES).toBe(4);
        expect(MAX_USER_IMAGE_EDGE).toBe(1600);
        expect(MAX_USER_IMAGE_DATA_URL_CHARS).toBe(2_200_000);
        expect(ALLOWED_IMAGE_MEDIA_TYPES).toEqual(["image/png", "image/jpeg", "image/webp", "image/gif"]);
        expect(DEFAULT_IMAGE_ONLY_PROMPT).toBe("Please look at this image.");
    });

    test("allows only PNG, JPEG, WebP, and GIF media types", () => {
        for (const mediaType of ALLOWED_IMAGE_MEDIA_TYPES) {
            expect(isAllowedImageMediaType(mediaType)).toBe(true);
        }
        for (const rejected of ["image/svg+xml", "text/plain", "application/pdf", "image/bmp", ""]) {
            expect(isAllowedImageMediaType(rejected)).toBe(false);
        }
    });

    test("validates base64 image data URLs against media type and size bounds", () => {
        expect(isValidImageDataUrl(SAMPLE_PNG_DATA_URL, "image/png")).toBe(true);
        expect(isValidImageDataUrl(SAMPLE_JPEG_DATA_URL, "image/jpeg")).toBe(true);

        // Mismatched media type prefix
        expect(isValidImageDataUrl(SAMPLE_PNG_DATA_URL, "image/jpeg")).toBe(false);
        // Empty payload
        expect(isValidImageDataUrl("data:image/png;base64,", "image/png")).toBe(false);
        // Invalid base64 characters / padding
        expect(isValidImageDataUrl("data:image/png;base64,not base64!", "image/png")).toBe(false);
        expect(isValidImageDataUrl("data:image/png;base64,abc==", "image/png")).toBe(false);
        expect(isValidImageDataUrl("data:image/png;base64,a", "image/png")).toBe(false);
        // Non-data URL
        expect(isValidImageDataUrl("https://cdn.example.com/a.png", "image/png")).toBe(false);

        // Oversized payload
        const prefix = "data:image/png;base64,";
        const maxPayloadLen = Math.floor((MAX_USER_IMAGE_DATA_URL_CHARS - prefix.length) / 4) * 4;
        expect(isValidImageDataUrl(prefix + "A".repeat(maxPayloadLen), "image/png")).toBe(true);
        expect(isValidImageDataUrl(prefix + "A".repeat(maxPayloadLen + 8), "image/png")).toBe(false);
    });

    test("prepareCoachImage encodes valid image files and truncates long filenames", async () => {
        const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
        const longName = `${"a".repeat(150)}.png`;
        const file = new File([bytes], longName, { type: "image/png" });

        const prepared = await prepareCoachImage(file);
        expect(prepared.mediaType).toBe("image/png");
        expect(prepared.dataUrl).toBe(`data:image/png;base64,${Buffer.from(bytes).toString("base64")}`);
        expect(prepared.name).toBe(longName.slice(0, 120));
        expect(isValidImageDataUrl(prepared.dataUrl, prepared.mediaType)).toBe(true);
    });

    test("prepareCoachImage omits name when the filename is blank", async () => {
        const file = new File([new Uint8Array([1, 2, 3, 4])], "   ", { type: "image/webp" });
        const prepared = await prepareCoachImage(file);
        expect(prepared.mediaType).toBe("image/webp");
        expect(prepared.name).toBeUndefined();
    });

    test("prepareCoachImage rejects unsupported formats like SVG and plain text", async () => {
        const svg = new File(["<svg></svg>"], "diagram.svg", { type: "image/svg+xml" });
        const txt = new File(["hello"], "notes.txt", { type: "text/plain" });

        await expect(prepareCoachImage(svg)).rejects.toThrow("Unsupported image format");
        await expect(prepareCoachImage(txt)).rejects.toThrow("Unsupported image format");
    });

    test("prepareCoachImage rejects oversized files that exceed the data URL limit", async () => {
        // ~1.7 MB raw bytes expands to > 2.2M base64 chars
        const oversized = new Uint8Array(1_700_000);
        const file = new File([oversized], "huge.gif", { type: "image/gif" });

        await expect(prepareCoachImage(file)).rejects.toThrow("Image is too large even after compression");
    });
});
