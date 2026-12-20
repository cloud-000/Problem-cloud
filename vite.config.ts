import tailwindcss from "@tailwindcss/vite";
import adapter from "@sveltejs/adapter-cloudflare";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
    // @sveltejs/adapter-cloudflare's sync_process_env runs Wrangler's
    // unstable_getVarsForDev(), which reads `.env` (ignoring `.env.<mode>`)
    // into process.env before SvelteKit calls Vite's loadEnv(). Pre-populate
    // process.env from Vite's mode-aware loadEnv so `.env.development` wins in dev.
    const modeEnv = loadEnv(mode, process.cwd(), "");
    for (const [key, value] of Object.entries(modeEnv)) {
        if (!(key in process.env)) {
            process.env[key] = value;
        }
    }

    return {
    plugins: [
        tailwindcss(),
        sveltekit({
            inlineStyleThreshold: 10240,
            compilerOptions: {
                // Force runes mode for the project, except for libraries. Can be removed in svelte 6.
                runes: ({ filename }) =>
                    filename.split(/[/\\]/).includes("node_modules")
                        ? undefined
                        : true,
            },

            adapter: adapter({
                routes: {
                    // Pages allows 100 include/exclude rules combined. Avoid
                    // <files>/<all>, which expand every icon into its own rule.
                    exclude: [
                        "<build>",
                        "<prerendered>",
                        "<redirects>",
                        "/fonts/*",
                        "/vendor/*",
                        "/icons/*",
                        "/favicon.svg",
                        "/apple-touch-icon.png",
                        "/manifest.webmanifest",
                        "/robots.txt",
                        "/service-worker.js",
                    ],
                },
            }),
        }),
    ],
    environments: {
        ssr: {
            optimizeDeps: {
                // Keep SvelteKit out of Vite's SSR pre-bundle so `sequence()` and
                // the server runtime share one request-store (AsyncLocalStorage) module.
                exclude: [
                    "@sveltejs/kit",
                    "@sveltejs/kit/hooks",
                    "@sveltejs/kit/internal/server",
                    "$app",
                    "$env",
                ],
            },
        },
    },
    server: {
        allowedHosts: ["clouds-macbook-air.local"],
    },
    };
});
