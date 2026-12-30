import type { AIImageMediaType, AIUserImage } from "./types";

export const MAX_USER_IMAGES = 4;
export const MAX_USER_IMAGE_EDGE = 1600;
export const MAX_USER_IMAGE_DATA_URL_CHARS = 2_200_000;
export const ALLOWED_IMAGE_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const DEFAULT_IMAGE_ONLY_PROMPT = "Please look at this image.";

const REENCODE_THRESHOLD_CHARS = 900_000;
const BASE64_PAYLOAD_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export function isAllowedImageMediaType(value: string): value is AIImageMediaType {
    return (ALLOWED_IMAGE_MEDIA_TYPES as readonly string[]).includes(value);
}

export function isValidImageDataUrl(dataUrl: string, mediaType: AIImageMediaType): boolean {
    if (typeof dataUrl !== "string" || dataUrl.length === 0 || dataUrl.length > MAX_USER_IMAGE_DATA_URL_CHARS) {
        return false;
    }
    const prefix = `data:${mediaType};base64,`;
    if (!dataUrl.startsWith(prefix)) return false;
    const payload = dataUrl.slice(prefix.length);
    if (payload.length === 0) return false;
    if (!BASE64_PAYLOAD_PATTERN.test(payload)) return false;
    if (payload.includes("=")) {
        return payload.length % 4 === 0;
    }
    return payload.length % 4 !== 1;
}

function bytesToBase64(bytes: Uint8Array): string {
    if (typeof Buffer !== "undefined") {
        return Buffer.from(bytes).toString("base64");
    }
    const chunkSize = 0x8000;
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const chunk = bytes.subarray(offset, offset + chunkSize);
        binary += String.fromCharCode(...chunk);
    }
    return btoa(binary);
}

async function readFileAsDataUrl(file: File, mediaType: AIImageMediaType): Promise<string> {
    if (typeof FileReader !== "undefined") {
        try {
            const result = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => {
                    if (typeof reader.result === "string") resolve(reader.result);
                    else reject(new Error("Could not read image file."));
                };
                reader.onerror = () => reject(new Error("Could not read image file."));
                reader.readAsDataURL(file);
            });
            if (result.startsWith(`data:${mediaType};base64,`)) {
                return result;
            }
        } catch {
            // Fall through to arrayBuffer fallback.
        }
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    return `data:${mediaType};base64,${bytesToBase64(bytes)}`;
}

function drawBitmapToCanvas(
    bitmap: ImageBitmap,
    width: number,
    height: number,
    opaqueBackground: boolean,
): HTMLCanvasElement | null {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    if (opaqueBackground) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    return canvas;
}

async function maybeOptimizeImage(
    file: File,
    initialDataUrl: string,
    mediaType: AIImageMediaType,
): Promise<{ dataUrl: string; mediaType: AIImageMediaType }> {
    if (mediaType === "image/gif") {
        return { dataUrl: initialDataUrl, mediaType };
    }
    if (typeof createImageBitmap !== "function" || typeof document === "undefined") {
        return { dataUrl: initialDataUrl, mediaType };
    }

    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(file);
    } catch {
        return { dataUrl: initialDataUrl, mediaType };
    }

    try {
        const { width, height } = bitmap;
        if (width <= 0 || height <= 0) {
            return { dataUrl: initialDataUrl, mediaType };
        }
        const needsResize = width > MAX_USER_IMAGE_EDGE || height > MAX_USER_IMAGE_EDGE;
        const needsCompress = initialDataUrl.length > REENCODE_THRESHOLD_CHARS;
        if (!needsResize && !needsCompress) {
            return { dataUrl: initialDataUrl, mediaType };
        }

        const scale = Math.min(1, MAX_USER_IMAGE_EDGE / Math.max(width, height));
        const targetWidth = Math.max(1, Math.round(width * scale));
        const targetHeight = Math.max(1, Math.round(height * scale));

        const pickCandidate = (candidateUrl: string, candidateType: AIImageMediaType) => {
            if (!needsResize && candidateUrl.length >= initialDataUrl.length) {
                return { dataUrl: initialDataUrl, mediaType };
            }
            return { dataUrl: candidateUrl, mediaType: candidateType };
        };

        if (mediaType === "image/jpeg") {
            const canvas = drawBitmapToCanvas(bitmap, targetWidth, targetHeight, true);
            if (!canvas) return { dataUrl: initialDataUrl, mediaType };
            const encoded = canvas.toDataURL("image/jpeg", 0.85);
            return pickCandidate(encoded, "image/jpeg");
        }

        const canvas = drawBitmapToCanvas(bitmap, targetWidth, targetHeight, false);
        if (!canvas) return { dataUrl: initialDataUrl, mediaType };

        // Keep PNG as PNG when resized screenshots still stay compact and crisp.
        if (mediaType === "image/png" && needsResize && !needsCompress) {
            const resizedPng = canvas.toDataURL("image/png");
            if (resizedPng.startsWith("data:image/png;base64,") && resizedPng.length <= REENCODE_THRESHOLD_CHARS) {
                return { dataUrl: resizedPng, mediaType: "image/png" };
            }
        }

        // Prefer WebP for oversized PNG/WebP; fall back to JPEG when unsupported or still too large.
        const webpUrl = canvas.toDataURL("image/webp", 0.85);
        if (webpUrl.startsWith("data:image/webp;base64,") && webpUrl.length <= MAX_USER_IMAGE_DATA_URL_CHARS) {
            return pickCandidate(webpUrl, "image/webp");
        }

        const jpegCanvas = drawBitmapToCanvas(bitmap, targetWidth, targetHeight, true);
        if (!jpegCanvas) return { dataUrl: initialDataUrl, mediaType };
        const jpegUrl = jpegCanvas.toDataURL("image/jpeg", 0.85);
        return pickCandidate(jpegUrl, "image/jpeg");
    } finally {
        bitmap.close();
    }
}

export async function prepareCoachImage(file: File): Promise<AIUserImage> {
    if (!isAllowedImageMediaType(file.type)) {
        throw new Error("Unsupported image format. Use PNG, JPEG, WebP, or GIF.");
    }

    const initialMediaType = file.type;
    const initialDataUrl = await readFileAsDataUrl(file, initialMediaType);
    const { dataUrl, mediaType } = await maybeOptimizeImage(file, initialDataUrl, initialMediaType);

    if (dataUrl.length > MAX_USER_IMAGE_DATA_URL_CHARS) {
        throw new Error("Image is too large even after compression. Try a smaller image.");
    }
    if (!isValidImageDataUrl(dataUrl, mediaType)) {
        throw new Error("Image file is empty or invalid.");
    }

    const trimmedName = file.name?.trim();
    return {
        dataUrl,
        mediaType,
        name: trimmedName ? trimmedName.slice(0, 120) : undefined,
    };
}
