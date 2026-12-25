export interface RGBA {
    readonly r: number;
    readonly g: number;
    readonly b: number;
    readonly a: number;
    readonly none?: boolean;
}

function clampByte(value: number): number {
    return Math.max(0, Math.min(255, Math.round(value)));
}

function clampUnit(value: number): number {
    return Math.max(0, Math.min(1, value));
}

function hexByte(value: number): string {
    return clampByte(value).toString(16).padStart(2, "0");
}

function parseChannel(token: string): number | undefined {
    const trimmed = token.trim();
    if (trimmed.endsWith("%")) {
        const pct = Number(trimmed.slice(0, -1));
        return Number.isFinite(pct) ? clampUnit(pct / 100) * 255 : undefined;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? Math.max(0, Math.min(255, num)) : undefined;
}

function parseAlpha(token: string): number | undefined {
    const trimmed = token.trim();
    if (trimmed.endsWith("%")) {
        const pct = Number(trimmed.slice(0, -1));
        return Number.isFinite(pct) ? clampUnit(pct / 100) : undefined;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? clampUnit(num) : undefined;
}

export function parseColor(input: string): RGBA | undefined {
    const value = input.trim().toLowerCase();
    if (value === "none") return { r: 0, g: 0, b: 0, a: 0, none: true };
    if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

    if (value.startsWith("#")) {
        const hex = value.slice(1);
        if (!/^[0-9a-f]+$/.test(hex)) return undefined;
        if (hex.length === 3 || hex.length === 4) {
            const r = parseInt(hex[0]! + hex[0]!, 16);
            const g = parseInt(hex[1]! + hex[1]!, 16);
            const b = parseInt(hex[2]! + hex[2]!, 16);
            const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
            return { r, g, b, a };
        }
        if (hex.length === 6 || hex.length === 8) {
            const r = parseInt(hex.slice(0, 2), 16);
            const g = parseInt(hex.slice(2, 4), 16);
            const b = parseInt(hex.slice(4, 6), 16);
            const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
            return { r, g, b, a };
        }
        return undefined;
    }

    const rgbMatch = /^rgba?\(([^)]+)\)$/.exec(value);
    if (rgbMatch) {
        const body = rgbMatch[1]!.trim();
        let rgbParts: string[];
        let alphaPart: string | undefined;
        if (body.includes(",")) {
            const parts = body.split(",").map((part) => part.trim());
            if (parts.length !== 3 && parts.length !== 4) return undefined;
            rgbParts = parts.slice(0, 3);
            alphaPart = parts[3];
        } else {
            const [channels, alpha] = body.split("/");
            rgbParts = channels!.trim().split(/\s+/);
            if (rgbParts.length !== 3) return undefined;
            alphaPart = alpha?.trim();
        }
        const r = parseChannel(rgbParts[0]!);
        const g = parseChannel(rgbParts[1]!);
        const b = parseChannel(rgbParts[2]!);
        const a = alphaPart === undefined ? 1 : parseAlpha(alphaPart);
        if (r === undefined || g === undefined || b === undefined || a === undefined) return undefined;
        return { r, g, b, a };
    }

    return undefined;
}

export function formatColor({ r, g, b, a, none }: RGBA): string {
    if (none) return "none";
    const alpha = clampUnit(a);
    if (alpha >= 1 - 1e-6) {
        return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
    }
    const alphaText = String(Number(alpha.toFixed(4)));
    return `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${alphaText})`;
}

export function lerpColor(from: string, to: string, progress: number): string {
    const start = parseColor(from);
    const end = parseColor(to);
    if (!start || !end) return progress < 0.5 ? from : to;
    if (start.none && end.none) return "none";

    if (progress <= 0) return start.none ? "none" : formatColor(start);
    if (progress >= 1) return end.none ? "none" : formatColor(end);

    const sr = start.none ? end.r : start.r;
    const sg = start.none ? end.g : start.g;
    const sb = start.none ? end.b : start.b;
    const sa = start.none ? 0 : start.a;

    const er = end.none ? start.r : end.r;
    const eg = end.none ? start.g : end.g;
    const eb = end.none ? start.b : end.b;
    const ea = end.none ? 0 : end.a;

    const r = sr + (er - sr) * progress;
    const g = sg + (eg - sg) * progress;
    const b = sb + (eb - sb) * progress;
    const a = sa + (ea - sa) * progress;
    return formatColor({ r, g, b, a });
}
