import { browser } from "$app/env";
import { defaultThemeConfigs, SYSTEM_THEME_NAME, SYSTEM_THEME_OPTION } from "./theme-presets.js";

function readInitialSystemDark(): boolean {
    if (!browser || typeof window.matchMedia !== "function") return false;
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function readInitialThemeName(): string {
    if (!browser) return SYSTEM_THEME_NAME;
    try {
        const saved = localStorage.getItem("theme");
        if (saved) return saved;
    } catch (_) {}
    return SYSTEM_THEME_NAME;
}

let currentThemeName = $state<string>(readInitialThemeName());
let systemPrefersDark = $state<boolean>(readInitialSystemDark());

export class Theme {
    static #a = new Map<string, Theme>();
    static #activates: Array<Document> = [];
    static #mediaQuery: MediaQueryList | null = null;
    static #mediaListenerBound = false;

    static #ensureSystemListener() {
        if (!browser || this.#mediaListenerBound || typeof window.matchMedia !== "function") return;
        this.#mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
        systemPrefersDark = this.#mediaQuery.matches;
        const handleChange = (event: MediaQueryListEvent) => {
            systemPrefersDark = event.matches;
            if (currentThemeName === SYSTEM_THEME_NAME) {
                this.#activateCurrent();
            }
        };
        if (typeof this.#mediaQuery.addEventListener === "function") {
            this.#mediaQuery.addEventListener("change", handleChange);
        } else if (typeof this.#mediaQuery.addListener === "function") {
            this.#mediaQuery.addListener(handleChange);
        }
        this.#mediaListenerBound = true;
    }

    static #resolveName(name: string): string {
        if (name === SYSTEM_THEME_NAME) {
            return systemPrefersDark ? "dark" : "light";
        }
        return name;
    }

    static #activateCurrent() {
        const target = this.#a.get(this.#resolveName(currentThemeName));
        if (!target) return;
        this.#activates.forEach((act) => target.activate(act));
    }

    static init(defaultTheme = SYSTEM_THEME_NAME) {
        if (browser) {
            if (this.#activates.length === 0) {
                this.#activates.push(document);
            }
            this.#ensureSystemListener();

            // Load saved theme if any, else default
            let saved: string | null = null;
            try {
                saved = localStorage.getItem("theme");
            } catch (_) {}

            const candidate = saved || defaultTheme;
            const valid = candidate === SYSTEM_THEME_NAME || this.#a.has(candidate) ? candidate : defaultTheme;
            currentThemeName = valid;
            this.#activateCurrent();
        }
    }

    static addDocument(_doc: Document) {
        this.#activates.push(_doc);
        this.currentTheme?.activate(_doc);
    }

    static set theme(t: string) {
        if (t !== SYSTEM_THEME_NAME && !this.#a.has(t)) return;
        if (t === SYSTEM_THEME_NAME) {
            this.#ensureSystemListener();
        }
        currentThemeName = t;
        try {
            localStorage.setItem("theme", t);
        } catch (_) {}
        this.#activateCurrent();
    }

    static setUserTheme(t: string) {
        try {
            localStorage.setItem("theme:user_explicit", "true");
        } catch (_) {}
        this.theme = t;
    }

    static get theme() {
        return currentThemeName;
    }

    static get resolvedTheme() {
        return this.#resolveName(currentThemeName);
    }

    static get currentTheme() {
        return currentThemeName == null ? null : (this.#a.get(this.#resolveName(currentThemeName)) ?? null);
    }

    static get isDark() {
        return this.currentTheme?.isDark ?? false;
    }

    static get themes() {
        return this.#a;
    }

    static get themeOptions() {
        return [
            SYSTEM_THEME_OPTION,
            ...Array.from(this.#a.values()).map((t) => ({
                value: t.name,
                label: t.label ?? t.name.charAt(0).toUpperCase() + t.name.slice(1) + " Theme",
            })),
        ];
    }

    static storeTheme(t: Theme) {
        this.#a.set(t.name, t);
    }

    public theme: Record<string, string>;
    public name: string;
    public isDark: boolean;
    public label?: string;

    constructor(e: string, t: Record<string, string>, isDark = false, label?: string) {
        this.theme = t;
        this.name = e;
        this.isDark = isDark;
        this.label = label;
    }

    getCssText(): string {
        return Object.entries(this.theme)
            .map(([t, val]) => `${Theme.toCss(t)}: ${val};`)
            .join(" ");
    }

    activate(_doc: Document = document) {
        const root = _doc.documentElement;
        const sidebarWidth = root.style.getPropertyValue("--sidebar-initial-width");
        root.setAttribute("data-theme", this.name);
        root.setAttribute("data-color-scheme", this.isDark ? "dark" : "light");

        if (this.name === "light") {
            root.style.cssText = sidebarWidth ? `--sidebar-initial-width: ${sidebarWidth};` : "";
            if (browser && _doc === document) {
                try {
                    if (localStorage.getItem("theme:style:v2") !== null) localStorage.removeItem("theme:style:v2");
                    if (localStorage.getItem("theme:style-name") !== null) localStorage.removeItem("theme:style-name");
                } catch (_) {}
            }
        } else {
            const cssText = this.getCssText();
            root.style.cssText = sidebarWidth ? `${cssText} --sidebar-initial-width: ${sidebarWidth};` : cssText;
            if (browser && _doc === document) {
                try {
                    if (localStorage.getItem("theme:style:v2") !== cssText) {
                        localStorage.setItem("theme:style:v2", cssText);
                    }
                    if (localStorage.getItem("theme:style-name") !== this.name) {
                        localStorage.setItem("theme:style-name", this.name);
                    }
                } catch (_) {}
            }
        }

        if (browser && _doc === document) {
            const nextScheme = this.isDark ? "dark" : "light";
            try {
                if (localStorage.getItem("theme:color-scheme") !== nextScheme) {
                    localStorage.setItem("theme:color-scheme", nextScheme);
                }
                if (this.theme["background"] && localStorage.getItem("theme:color") !== this.theme["background"]) {
                    localStorage.setItem("theme:color", this.theme["background"]);
                }
            } catch (_) {}
            const meta = _doc.querySelector('meta[name="theme-color"]');
            if (meta && this.theme["background"]) {
                meta.setAttribute("content", this.theme["background"]);
            }
            const preloadStyle = _doc.getElementById("theme-preload-fallback");
            if (preloadStyle) {
                requestAnimationFrame(() => preloadStyle.remove());
            }
        }
    }

    toString() {
        return `${this.name}${JSON.stringify(this.theme)}`;
    }

    static toCss(t: string) {
        return "--" + t.replaceAll(" ", "-");
    }
}

// Register default theme presets (available during SSR)
defaultThemeConfigs.forEach((cfg) => {
    Theme.storeTheme(new Theme(cfg.name, cfg.theme, cfg.isDark ?? false, cfg.label));
});
