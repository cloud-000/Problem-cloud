/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

/**
 * The minimal offline service worker.
 *
 * Its job is small and its restraint is the point:
 *
 * - **cache-first** for versioned build output and the deliberately selected
 *   static assets, which is safe because the cache name carries the build
 *   version and a new deployment simply builds a new cache;
 * - **network-first** for navigations, falling back to the one neutral,
 *   route-aware `/offline-shell` document;
 * - **cache-only** for problem media, served out of the active package
 *   revision's cache under the image's original URL — the reason those live in
 *   CacheStorage at all;
 * - and **nothing else**.
 *
 * It must never opportunistically cache successful GETs. The app has
 * personalized reads, answer-bearing payloads, and API responses whose
 * staleness rules differ, and the IndexedDB repository owns the data cache
 * explicitly. In particular `__data.json`, `/api/*`, and any Supabase response
 * are never stored: the root layout's payload used to contain access and
 * refresh tokens, and caching that would persist credentials in CacheStorage
 * and could resurrect the wrong account after a logout or an account switch.
 * The authenticated load now lives under `(app)`, and this worker is the second
 * lock on the same door.
 */

import { self } from "$app/service-worker";
import { version } from "$app/env";
import { shouldPrecacheRenderAsset, workerAssetPath } from "../lib/offline/render-assets";
import { immutable, assets, prerendered } from "$app/manifest";
import { offlineNavigationAllowed } from "#lib/offline/presentations.js";

const ASSET_CACHE_PREFIX = "pc-assets-";
const CACHE = `${ASSET_CACHE_PREFIX}${version}`;
/** Media caches are owned by the repository; this worker only reads them. */
const MEDIA_CACHE_PREFIX = "offline-media-";

/** The credential-free document a generic failed navigation falls back to. */
const OFFLINE_DOCUMENT = "/offline-shell";

const IMMUTABLE_PATHS = new Set(
    immutable.map((entry) => workerAssetPath(entry.path, self.location.href)),
);

// Include per-icon SVGs and shared text fonts, excluding obsolete weight copies
// even if an older generated file survives in a developer's static directory.

const PRECACHE: string[] = [
    ...IMMUTABLE_PATHS,
    ...assets
        .map((entry) => workerAssetPath(entry.path, self.location.href))
        .filter(shouldPrecacheRenderAsset),
    ...prerendered
        .map((entry) => workerAssetPath(entry.path, self.location.href))
        .filter((path) => path === OFFLINE_DOCUMENT),
];

const PRECACHE_SET = new Set(PRECACHE);
const PRECACHE_CONCURRENCY = 8;

async function precacheAssets(cache: Cache): Promise<void> {
    const previousAssetCaches: Cache[] = [];
    for (const key of await caches.keys()) {
        if (key !== CACHE && key.startsWith(ASSET_CACHE_PREFIX)) {
            previousAssetCaches.push(await caches.open(key));
        }
    }

    const toFetch: string[] = [];

    // Carry forward content-hashed immutable assets from previous build caches
    // so deployments only download chunks whose hash actually changed.
    for (const path of PRECACHE) {
        if (IMMUTABLE_PATHS.has(path) && previousAssetCaches.length > 0) {
            let reused: Response | undefined;
            for (const prev of previousAssetCaches) {
                reused = await prev.match(path);
                if (reused) break;
            }
            if (reused) {
                await cache.put(path, reused);
                continue;
            }
        }
        toFetch.push(path);
    }

    // Fetch remaining entries in bounded concurrent batches instead of opening
    // 400+ simultaneous streams that compete with the active page load.
    let cursor = 0;
    const workers = Array.from(
        { length: Math.min(PRECACHE_CONCURRENCY, toFetch.length) },
        async () => {
            while (cursor < toFetch.length) {
                const path = toFetch[cursor++];
                const response = await fetch(path);
                if (!response.ok) {
                    throw new Error(`Failed to precache ${path}: ${response.status}`);
                }
                await cache.put(path, response);
            }
        },
    );
    await Promise.all(workers);
}

self.addEventListener("install", (event) => {
    event.waitUntil(
        (async () => {
            const cache = await caches.open(CACHE);
            await precacheAssets(cache);
            // A new build's assets are ready the moment they are cached; there
            // is no half-updated state to protect, because the cache is
            // versioned and the old one is still serving until activate.
            await self.skipWaiting();
        })(),
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        (async () => {
            for (const key of await caches.keys()) {
                // Media caches belong to package revisions, not to builds. A
                // deployment must not delete a downloaded package's images.
                if (key.startsWith(MEDIA_CACHE_PREFIX)) continue;
                if (key !== CACHE) await caches.delete(key);
            }
            // Start navigation fetches in parallel with cold service-worker boot
            // so reopening an installed web app does not wait for SW startup.
            if ("navigationPreload" in self.registration) {
                await self.registration.navigationPreload.enable().catch(() => undefined);
            }
            await self.clients.claim();
        })(),
    );
});

/** Anything personalized, credentialed, or API-shaped. Never cached. */
function isPrivate(url: URL): boolean {
    return (
        url.pathname.startsWith("/api/") ||
        url.pathname.startsWith("/auth/") ||
        url.pathname.endsWith("/__data.json") ||
        url.pathname.endsWith("_data.json") ||
        url.hostname.endsWith(".supabase.co")
    );
}

/** Resolve a rewritten route against exactly one immutable package revision. */
async function matchMedia(url: URL): Promise<Response> {
    const revision = url.searchParams.get("revision");
    const original = url.searchParams.get("url");
    if (!revision || !original || revision.includes("/")) {
        return new Response("Invalid offline media route", { status: 400 });
    }
    const name = `${MEDIA_CACHE_PREFIX}${revision}`;
    if (!(await caches.has(name))) return new Response("Offline media missing", { status: 404 });
    const hit = await (await caches.open(name)).match(original);
    return hit ?? new Response("Offline media missing", { status: 404 });
}

/**
 * Boot the prerendered SvelteKit shell under the route it was built for.
 *
 * Returning `/offline-shell` bytes for a `/library` request is not enough: the CSR
 * router reads `location` and immediately tries to boot `/library`, producing
 * an offline 500. This tiny build-owned prelude selects the cached route before
 * SvelteKit starts. The shell receives the original URL, selects only a declared
 * presentation, and restores the address after local state has bound.
 */
async function bootFallback(
    documentPath: string,
    requestedUrl: URL,
    presentationAllowed: boolean,
): Promise<Response> {
    const cached = await caches.match(documentPath);
    if (!cached) {
        return new Response("Offline", {
            status: 503,
            headers: { "content-type": "text/plain" },
        });
    }
    const headers = new Headers(cached.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    headers.set("cache-control", "no-store");
    const requested = requestedUrl.pathname + requestedUrl.search + requestedUrl.hash;
    // Encode request-controlled URL text before placing it in an inline script;
    // the only decoded value is assigned as data, never evaluated as source.
    const encodedRequest = encodeURIComponent(requested);
    const prelude = `<script>globalThis.__pcOfflineRequestedUrl=decodeURIComponent(${JSON.stringify(encodedRequest)});globalThis.__pcOfflinePresentationAllowed=${JSON.stringify(presentationAllowed)};history.replaceState(history.state,"",${JSON.stringify(documentPath)});</script>`;
    const html = (await cached.text()).replace("<body", `${prelude}<body`);
    return new Response(html, { status: 200, headers });
}

self.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET") return;

    const url = new URL(request.url);
    if (isPrivate(url)) return; // straight to the network, never stored

    const isSameOrigin = url.origin === self.location.origin;
    if (isSameOrigin && url.pathname === "/_offline/media") {
        event.respondWith(matchMedia(url));
        return;
    }
    const isPrecached = isSameOrigin && PRECACHE_SET.has(url.pathname);

    if (isPrecached) {
        // Versioned build output: the cached copy is definitionally the right
        // one for this deployment.
        event.respondWith(
            (async () => {
                const cache = await caches.open(CACHE);
                const cached = await cache.match(url.pathname);
                return cached ?? fetch(request);
            })(),
        );
        return;
    }

    if (request.mode === "navigate") {
        event.respondWith(
            (async () => {
                try {
                    const preloaded = await event.preloadResponse;
                    if (preloaded) return preloaded;
                    return await fetch(request);
                } catch {
                    // The shell owns presentation selection. The worker only
                    // admits declared app routes; unknown paths still receive
                    // its plain recovery presentation, never an invented page.
                    const allowed = isSameOrigin && offlineNavigationAllowed(url.pathname);
                    return bootFallback(OFFLINE_DOCUMENT, url, allowed);
                }
            })(),
        );
        return;
    }

    // External media is never searched across revisions. Rendered offline
    // problems use the explicit same-origin route above.
});

export {};
