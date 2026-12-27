import { describe, expect, test } from "bun:test";
import { defaultThemeConfigs, lightThemeConfig, SYSTEM_THEME_NAME, SYSTEM_THEME_OPTION } from "./theme-presets.js";

function hexToRgb(hex: string): [number, number, number] {
    const clean = hex.replace("#", "");
    return [
        parseInt(clean.slice(0, 2), 16),
        parseInt(clean.slice(2, 4), 16),
        parseInt(clean.slice(4, 6), 16),
    ];
}

function relativeLuminance(hex: string): number {
    const [r, g, b] = hexToRgb(hex).map((channel) => {
        const s = channel / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
    const l1 = relativeLuminance(a);
    const l2 = relativeLuminance(b);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
}

const referenceKeys = Object.keys(lightThemeConfig.theme).sort();
const hexColorRegex = /^#[0-9a-fA-F]{6}$/;

describe("defaultThemeConfigs", () => {
    test("keeps default built-in themes first with expected labels", () => {
        expect(defaultThemeConfigs.slice(0, 3).map((cfg) => [cfg.name, cfg.label])).toEqual([
            ["light", "Light Theme"],
            ["dark", "Dark Theme"],
            ["kindle", "Kindle Theme"],
        ]);
    });

    test("has unique names and non-empty labels", () => {
        const names = new Set<string>();
        const labels = new Set<string>();
        for (const cfg of defaultThemeConfigs) {
            expect(names.has(cfg.name)).toBe(false);
            names.add(cfg.name);
            expect(cfg.label && cfg.label.trim().length > 0).toBeTruthy();
            expect(labels.has(cfg.label!)).toBe(false);
            labels.add(cfg.label!);
        }
    });

    test("every theme defines the exact same token keys as lightThemeConfig with valid hex values", () => {
        for (const cfg of defaultThemeConfigs) {
            expect(Object.keys(cfg.theme).sort()).toEqual(referenceKeys);
            for (const value of Object.values(cfg.theme)) {
                expect(hexColorRegex.test(value)).toBe(true);
            }
        }
    });

    test("dark themes have dark backgrounds and light themes have light backgrounds", () => {
        for (const cfg of defaultThemeConfigs) {
            const bgLum = relativeLuminance(cfg.theme.background);
            if (cfg.isDark) {
                expect(bgLum).toBeLessThan(0.15);
            } else {
                expect(bgLum).toBeGreaterThan(0.75);
            }
        }
    });

    test("exposes system auto theme option without colliding with preset names", () => {
        expect(SYSTEM_THEME_OPTION).toEqual({ value: "system", label: "System (Auto)" });
        expect(defaultThemeConfigs.some((cfg) => cfg.name === SYSTEM_THEME_NAME)).toBe(false);
    });

    test("maintains readable WCAG AA contrast for core text pairs", () => {
        for (const cfg of defaultThemeConfigs) {
            const t = cfg.theme;
            expect(contrastRatio(t.foreground, t.background)).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(t["on-surface"], t["surface-container-lowest"])).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(t["muted-foreground"], t.background)).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(t["primary-foreground"], t.primary)).toBeGreaterThanOrEqual(4.5);
            expect(contrastRatio(t["primary-soft-foreground"], t["primary-soft"])).toBeGreaterThanOrEqual(4.5);
        }
    });
});
