<script lang="ts">
    import { onMount } from "svelte";
    import { dev } from "$app/env";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import * as Page from "#lib/components/page/index.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import { cn } from "#lib/utils.js";
    import { createBrowserClient } from "@supabase/ssr";
    import { PUBLIC_SUPABASE_PUBLISHABLE_KEY, PUBLIC_SUPABASE_URL } from "$app/env/public";
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { offlineRepository, offlineSupport } from "#lib/offline/browser.js";
    import { fetchAllSeries, topicLabel } from "#lib/library.js";
    import type { OfflinePackageManifestV1 } from "#lib/offline/types.js";
    import { downloadFailureMessage, downloadOfflinePackage, type DownloadProgress } from "#lib/offline/download.js";
    import { checkoutAction } from "#lib/offline/network.js";
    import { DOWNLOAD_DEFAULT_PROBLEMS, PACKAGE_MAX_CANONICALS } from "#lib/offline/limits.js";
    import { defaultPracticeSettings } from "#lib/trainer.js";
    import Track from "../../routes/(app)/practice/Track.svelte";
    import { createTrackValue, type TrackValue } from "../../routes/(app)/practice/practice-settings";
    import OfflinePracticeRoute from "../../routes/(app)/practice/OfflinePracticeRoute.svelte";
    import DownloadedPracticeRoute from "../../routes/(app)/practice/DownloadedPracticeRoute.svelte";
    import LibraryPage from "../../routes/(app)/library/+page.svelte";
    import { offlinePresentation, type OfflinePresentation } from "#lib/offline/presentations.js";
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";
    import AppLayout from "../../routes/(app)/+layout.svelte";
    import { beforeNavigate, goto } from "$app/navigation";

    let {
        embedded = false,
        appSupabase = null,
    }: {
        embedded?: boolean;
        appSupabase?: SupabaseClient<Database> | null;
    } = $props();

    type BootWindow = Window & {
        __pcOfflineRequestedUrl?: string | null;
        __pcOfflinePresentationAllowed?: boolean;
    };

    let presentation = $state<OfflinePresentation | null>(null);
    let requestedPath = $state("/offline");
    let practicePackageId = $state<string | null>(null);
    let practiceSessionId = $state<string | null>(null);

    function selectPresentation(url: URL, history: "push" | "replace" | "none" = "none") {
        requestedPath = url.pathname;
        presentation = offlinePresentation(url.pathname);
        practicePackageId = url.searchParams.get("offlinePackage");
        practiceSessionId = url.searchParams.get("session");
        const href = url.pathname + url.search + url.hash;

        if (history === "push") goto(href, { shallow: true });
        else if (history === "replace") goto(href, { shallow: true, replace: true });
    }

    beforeNavigate((navigation) => {
        if (navigation.shallow && navigation.type === "goto") return;
        if (embedded) return;
        const target = navigation.to?.url;
        if (!target || target.origin !== location.origin) return;
        if (target.pathname.startsWith("/auth/") || target.pathname.startsWith("/api/")) return;
        navigation.cancel();
        selectPresentation(target, navigation.type === "popstate" ? "replace" : "push");
    });

    type View =
        | { kind: "loading" }
        | { kind: "unsupported"; missing: string[] }
        | { kind: "unavailable"; message: string }
        | { kind: "signed-out" }
        | {
              kind: "packages";
              userId: string;
              label: string | null;
              packages: OfflinePackageManifestV1[];
          };

    const PACKAGE_NAMES_STORAGE_KEY = "pc:offline:packageNames:v1";
    const SERIES_NAMES_STORAGE_KEY = "pc:offline:seriesNames:v1";

    function readStorageMap(key: string): Record<string, string> {
        if (typeof localStorage === "undefined") return {};
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
        } catch {
            return {};
        }
    }

    function writeStorageMap(key: string, map: Record<string, string>) {
        if (typeof localStorage === "undefined") return;
        try {
            localStorage.setItem(key, JSON.stringify(map));
        } catch {
            // Storage may be unavailable in restricted browsing modes.
        }
    }

    let view = $state<View>({ kind: "loading" });
    let action = $state<{ packageId: string; progress: DownloadProgress } | null>(null);
    let busyPackages = $state<Record<string, "refreshing" | "deleting">>({});
    let packageErrors = $state<Record<string, string>>({});
    let packageNames = $state<Record<string, string>>(readStorageMap(PACKAGE_NAMES_STORAGE_KEY));
    let cachedSeriesNames = $state<Record<string, string>>(readStorageMap(SERIES_NAMES_STORAGE_KEY));
    let createProgress = $state<DownloadProgress | null>(null);
    let online = $state(false);
    let supabase = $state<SupabaseClient<Database> | null>(null);
    let seriesOptions = $state<{ value: string; label: string }[]>([]);
    let downloadScope = $state<TrackValue>(createTrackValue());
    let downloadName = $state("");
    let downloadAmount = $state<number | undefined>(DOWNLOAD_DEFAULT_PROBLEMS);
    let scopeError = $state<string | null>(null);

    let seriesNamesMap = $derived.by(() => {
        const merged: Record<string, string> = { ...cachedSeriesNames };
        for (const opt of seriesOptions) merged[opt.value] = opt.label;
        return merged;
    });

    let downloadButtonLabel = $derived.by(() => {
        if (createProgress?.state === "estimating") return "Preparing download…";
        if (createProgress?.state === "fetching-package") {
            return `Downloading ${createProgress.problems} of ${createProgress.totalProblems}…`;
        }
        const count =
            typeof downloadAmount === "number" && Number.isFinite(downloadAmount) && downloadAmount > 0
                ? downloadAmount
                : null;
        const noun = count === 1 ? "problem" : "problems";
        if (createProgress?.state === "ready") {
            return count !== null ? `Download another ${count} ${noun}` : "Download more problems";
        }
        return count !== null ? `Download ${count} ${noun}` : "Download problems";
    });

    function savePackageName(packageId: string, name: string) {
        const trimmed = name.trim();
        if (!trimmed) return;
        const next = { ...packageNames, [packageId]: trimmed };
        packageNames = next;
        writeStorageMap(PACKAGE_NAMES_STORAGE_KEY, next);
    }

    function removePackageName(packageId: string) {
        if (!(packageId in packageNames)) return;
        const next = { ...packageNames };
        delete next[packageId];
        packageNames = next;
        writeStorageMap(PACKAGE_NAMES_STORAGE_KEY, next);
    }

    function plainSeriesScopes(scopes: TrackValue["seriesScopes"]): TrackValue["seriesScopes"] {
        return Object.fromEntries(
            Object.entries(scopes).map(([seriesId, scope]) => [
                seriesId,
                {
                    divisions: [...scope.divisions],
                    formats: [...scope.formats],
                    ...(scope.problemNumbers
                        ? {
                              problemNumbers: [scope.problemNumbers[0], scope.problemNumbers[1]] as [number, number],
                          }
                        : {}),
                    ...(scope.yearRange
                        ? {
                              yearRange: [scope.yearRange[0], scope.yearRange[1]] as [number, number],
                          }
                        : {}),
                },
            ]),
        );
    }

    async function refresh() {
        const support = offlineSupport();
        const missing = [
            support.indexedDB ? null : "IndexedDB",
            support.cacheStorage ? null : "CacheStorage",
            support.serviceWorker ? null : "service workers",
        ].filter((name): name is string => name !== null);
        if (!support.indexedDB || !support.cacheStorage) {
            view = { kind: "unsupported", missing };
            return;
        }

        try {
            const repository = await offlineRepository();
            let marker = await repository.getAccountMarker();
            // The authenticated app normally writes this marker at foreground
            // startup. A direct online visit can race that startup (or be the
            // first page opened), so establish the same credential-free marker
            // from a freshly validated user before deciding the page is signed
            // out. Cached/local auth state alone is never trusted here.
            if (!marker && navigator.onLine && supabase) {
                const { data, error: authError } = await supabase.auth.getUser();
                if (!authError && data.user) {
                    await repository.setActiveUser(data.user.id, data.user.email ?? null);
                    marker = await repository.getAccountMarker();
                }
            }
            if (!marker) {
                // No account marker means no download may be opened. A cached
                // response is never used to decide that someone is signed in.
                view = { kind: "signed-out" };
                return;
            }
            const packages = await repository.listPackages(marker.userId);
            const discoveredNames: Record<string, string> = {};
            for (const manifest of packages) {
                if (manifest.sessionId != null && !packageNames[manifest.packageId]) {
                    const session = await repository.loadSession(marker.userId, manifest.sessionId).catch(() => null);
                    const sessionName = session?.row.name?.trim();
                    if (sessionName && sessionName !== "Offline practice") {
                        discoveredNames[manifest.packageId] = sessionName;
                    }
                }
            }
            if (Object.keys(discoveredNames).length > 0) {
                packageNames = { ...packageNames, ...discoveredNames };
                writeStorageMap(PACKAGE_NAMES_STORAGE_KEY, packageNames);
            }
            view = {
                kind: "packages",
                userId: marker.userId,
                label: marker.label,
                packages,
            };
        } catch (error) {
            // A migration or open failure is reported, never answered by
            // deleting the database — it holds unsynced work.
            view = { kind: "unavailable", message: String(error) };
        }
    }

    onMount(() => {
        const bootWindow = window as BootWindow;
        const isOfflineBoot = Boolean(bootWindow.__pcOfflineRequestedUrl);
        const directHref = window.location.pathname === "/offline-shell" ? "/offline" : window.location.href;
        const requestedUrl = new URL(bootWindow.__pcOfflineRequestedUrl ?? directHref, window.location.origin);
        selectPresentation(requestedUrl);
        if (bootWindow.__pcOfflinePresentationAllowed === false) presentation = null;
        if (bootWindow.__pcOfflineRequestedUrl) {
            selectPresentation(requestedUrl, "replace");
            delete bootWindow.__pcOfflineRequestedUrl;
            delete bootWindow.__pcOfflinePresentationAllowed;
        }
        if (isOfflineBoot || !navigator.onLine) offlineMode.noteRemoteFailure();
        online = navigator.onLine;
        const updateOnline = () => (online = navigator.onLine);
        window.addEventListener("online", updateOnline);
        window.addEventListener("offline", updateOnline);
        supabase = appSupabase ?? createBrowserClient<Database>(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_PUBLISHABLE_KEY);
        if ((presentation?.kind ?? "downloads") === "downloads") {
            void fetchAllSeries(supabase)
                .then((rows) => {
                    seriesOptions = rows.map((row) => ({ value: String(row.id), label: row.name }));
                    const nextSeriesMap: Record<string, string> = { ...cachedSeriesNames };
                    for (const row of rows) nextSeriesMap[String(row.id)] = row.name;
                    cachedSeriesNames = nextSeriesMap;
                    writeStorageMap(SERIES_NAMES_STORAGE_KEY, nextSeriesMap);
                })
                .catch((error) => {
                    scopeError = `Could not load series: ${String(error)}`;
                });
            void refresh();
        }
        if (!dev && import.meta.env.VITE_OFFLINE_E2E !== "1") {
            return () => {
                window.removeEventListener("online", updateOnline);
                window.removeEventListener("offline", updateOnline);
            };
        }
        // A test-only handle for the Playwright package-lifecycle spec, which
        // has to drive a real download against real IndexedDB. Normal builds
        // tree-shake it; production-browser acceptance opts in at build time
        // with VITE_OFFLINE_E2E=1.
        void (async () => {
            const [{ offlineRepository: open }, fixtures, network] = await Promise.all([
                import("#lib/offline/browser.js"),
                import("#lib/offline/fixtures.js"),
                import("#lib/offline/network.js"),
            ]);
            Object.assign(window, {
                __pcOffline: { open, fixtures, network, refresh },
            });
        })();
        return () => {
            window.removeEventListener("online", updateOnline);
            window.removeEventListener("offline", updateOnline);
        };
    });

    async function downloadSelectedScope() {
        if (view.kind !== "packages" || !online || !supabase) return;
        scopeError = null;
        if (
            downloadAmount === undefined ||
            !Number.isInteger(downloadAmount) ||
            downloadAmount < 1 ||
            downloadAmount > PACKAGE_MAX_CANONICALS
        ) {
            scopeError = `Choose between 1 and ${PACKAGE_MAX_CANONICALS.toLocaleString()} problems.`;
            return;
        }
        // Give the click immediate, visible acknowledgement. Authentication,
        // opening IndexedDB and obtaining the device id can all take long enough
        // that waiting for the orchestrator's first callback looks like a no-op.
        createProgress = { state: "estimating" };
        let confirmed = false;
        const chosenName = downloadName.trim();
        let createdPackageId: string | null = null;
        try {
            const { data, error: authError } = await supabase.auth.getUser();
            if (authError || !data.user) {
                const message = "Sign in again before starting this download.";
                scopeError = message;
                createProgress = { state: "failed", message };
                return;
            }
            if (data.user.id !== view.userId) {
                const message =
                    "This device is open for a different account. Return to the app once to switch the offline account safely.";
                scopeError = message;
                createProgress = { state: "failed", message };
                return;
            }
            await downloadOfflinePackage({
                repository: await offlineRepository(),
                userId: view.userId,
                session: {
                    name: chosenName || "Offline practice",
                    settings: {
                        ...defaultPracticeSettings(),
                        topic: [...downloadScope.topic],
                        seriesIds: [...downloadScope.seriesIds],
                        // `downloadScope` is a Svelte state proxy, which the
                        // browser structured-clone algorithm rejects. Rebuild
                        // the small nested map as ordinary request data.
                        seriesScopes: plainSeriesScopes(downloadScope.seriesScopes),
                    },
                },
                problemLimit: downloadAmount,
                onProgress: (progress) => {
                    createProgress = progress;
                    if (progress.state === "ready") {
                        if (createdPackageId && chosenName) {
                            savePackageName(createdPackageId, chosenName);
                        }
                        downloadScope = createTrackValue();
                        downloadName = "";
                    }
                },
                confirm: async (created, bytes, persistent) => {
                    createdPackageId = created.packageId;
                    confirmed = await modal.confirm({
                        title: "Download problems",
                        message: `Download ${created.problemCount} problems using about ${Math.ceil(bytes / 1024 / 1024)} MB? Answer keys are stored on this device.${persistent === false ? " This browser did not grant persistent storage." : ""}`,
                        confirmLabel: "Download",
                    });
                    return confirmed;
                },
            });
            if (!confirmed && createProgress?.state === "estimating") {
                createProgress = null;
            }
        } catch (error) {
            // Errors thrown before the orchestrator starts (for example while
            // opening IndexedDB) still need a durable visible state.
            if (createProgress?.state === "estimating") {
                createProgress = {
                    state: "failed",
                    message: downloadFailureMessage(error),
                };
            }
        } finally {
            await refresh();
        }
    }

    function scopeSummary(manifest: OfflinePackageManifestV1): string {
        const topics = manifest.scope.topic.map((code) => topicLabel(code) ?? code);
        const parts: string[] = [];
        if (topics.length) parts.push(topics.join(", "));
        const seriesIds = manifest.scope.seriesIds;
        if (seriesIds.length) {
            const resolvedNames = seriesIds.map((id) => seriesNamesMap[id]).filter((name): name is string => Boolean(name));
            if (resolvedNames.length === seriesIds.length) {
                parts.push(resolvedNames.join(", "));
            } else if (resolvedNames.length > 0) {
                const remaining = seriesIds.length - resolvedNames.length;
                parts.push(`${resolvedNames.join(", ")} + ${remaining} more`);
            } else {
                parts.push(seriesIds.length === 1 ? "1 series" : `${seriesIds.length} series`);
            }
        }
        return parts.length ? parts.join(" · ") : "Any topic or series";
    }

    function packageCustomName(manifest: OfflinePackageManifestV1): string | null {
        const saved = packageNames[manifest.packageId]?.trim();
        return saved || null;
    }

    function downloadedOn(value: string): string {
        return new Date(value).toLocaleDateString(undefined, {
            year: "numeric",
            month: "short",
            day: "numeric",
        });
    }

    async function refreshPackage(manifest: OfflinePackageManifestV1) {
        if (busyPackages[manifest.packageId] || !online) return;
        busyPackages = { ...busyPackages, [manifest.packageId]: "refreshing" };
        const clearedErrors = { ...packageErrors };
        delete clearedErrors[manifest.packageId];
        packageErrors = clearedErrors;
        try {
            const repository = await offlineRepository();
            const session =
                manifest.sessionId != null ? await repository.loadSession(manifest.userId, manifest.sessionId) : null;
            await downloadOfflinePackage({
                repository,
                userId: manifest.userId,
                session: session?.row ?? {
                    name: packageCustomName(manifest),
                    settings: {
                        ...defaultPracticeSettings(),
                        topic: [...manifest.scope.topic],
                        seriesIds: [...manifest.scope.seriesIds],
                        seriesScopes: manifest.scope.seriesScopes,
                    },
                },
                packageId: manifest.packageId,
                onProgress: (progress) => (action = { packageId: manifest.packageId, progress }),
                confirm: async (created, bytes, _persistent) =>
                    modal.confirm({
                        title: "Refresh download",
                        message: `Refresh ${created.problemCount} problems using about ${Math.ceil(bytes / 1024 / 1024)} MB? The current ready copy remains usable until the refresh commits.`,
                        confirmLabel: "Refresh",
                    }),
            });
        } catch (error) {
            packageErrors = {
                ...packageErrors,
                [manifest.packageId]: downloadFailureMessage(error),
            };
        } finally {
            const nextBusy = { ...busyPackages };
            delete nextBusy[manifest.packageId];
            busyPackages = nextBusy;
            if (action?.packageId === manifest.packageId) action = null;
            await refresh();
        }
    }

    async function deletePackage(manifest: OfflinePackageManifestV1) {
        if (busyPackages[manifest.packageId]) return;
        const warning = manifest.pendingOperations
            ? `Discard this download and its ${manifest.pendingOperations} pending change(s)? This cannot be undone.`
            : `Delete this ${manifest.problemCount}-problem download?`;

        if (
            !(await modal.confirm({
                title: "Delete download",
                message: warning,
                confirmLabel: "Delete",
                confirmVariant: "destructive",
            }))
        )
            return;

        busyPackages = { ...busyPackages, [manifest.packageId]: "deleting" };
        const clearedErrors = { ...packageErrors };
        delete clearedErrors[manifest.packageId];
        packageErrors = clearedErrors;
        try {
            const repository = await offlineRepository();
            await repository.deletePackage(manifest.packageId, {
                discardPending: manifest.pendingOperations > 0,
            });
            removePackageName(manifest.packageId);
            await checkoutAction(manifest.checkoutId, manifest.pendingOperations > 0 ? "abandon" : "close").catch(
                () => undefined,
            );
        } catch (error) {
            packageErrors = {
                ...packageErrors,
                [manifest.packageId]:
                    error instanceof Error ? error.message : "Could not delete this download. Try again.",
            };
        } finally {
            const nextBusy = { ...busyPackages };
            delete nextBusy[manifest.packageId];
            busyPackages = nextBusy;
            await refresh();
        }
    }

    function launchPractice(manifest: OfflinePackageManifestV1) {
        // A document navigation lets the service worker choose the neutral
        // Practice shell when this package is launched without networking.
        // Client routing would ask for credentialed `__data.json` instead.
        // Packages that still have a leftover dedicated session keep the
        // explicit selector; new downloads open ordinary local Practice.
        const href =
            manifest.sessionId != null
                ? (`/practice?offlinePackage=${encodeURIComponent(manifest.packageId)}` as const)
                : "/practice";
        window.location.assign(href);
    }
</script>

{#snippet downloadForm()}
    {#if online && supabase}
        <section class="border-border bg-surface-container-lowest mt-lg rounded-lg border p-md">
            <h2 class="text-base font-semibold">Download problems</h2>
            <p class="text-muted-foreground type-caption mt-1">
                Choose how many problems to keep on this device. Topic and series filters are optional; practice
                sessions themselves remain unlimited.
            </p>
            <div class="mt-md flex flex-col gap-3">
                <Input bind:value={downloadName} placeholder="Download name (optional)" aria-label="Download name" />
                <label class="type-caption flex flex-col gap-1">
                    <span class="font-medium">Problems to download</span>
                    <Input
                        type="number"
                        min="1"
                        max={PACKAGE_MAX_CANONICALS}
                        step="1"
                        bind:value={downloadAmount}
                        aria-describedby="download-amount-help"
                    />
                    <span id="download-amount-help" class="text-muted-foreground">
                        Defaults to {DOWNLOAD_DEFAULT_PROBLEMS}. This does not limit the online practice session.
                    </span>
                </label>
                <Track bind:value={downloadScope} {seriesOptions} {supabase} />
            </div>
            <div aria-live="polite">
                {#if scopeError}
                    <p class="text-destructive type-caption mt-sm">{scopeError}</p>
                {/if}
                {#if createProgress?.state === "estimating"}
                    <p class="text-muted-foreground type-caption mt-sm">Preparing the download and checking storage…</p>
                {:else if createProgress?.state === "fetching-package"}
                    <p class="text-muted-foreground type-caption mt-sm">
                        Downloaded {createProgress.problems} of {createProgress.totalProblems}
                        problems.
                    </p>
                    <progress class="mt-2 w-full" max={createProgress.totalProblems} value={createProgress.problems}
                    ></progress>
                {:else if createProgress?.state === "failed" || createProgress?.state === "storage-full"}
                    <p class="text-destructive type-caption mt-sm">
                        {createProgress.message}
                    </p>
                {:else if createProgress?.state === "ready"}
                    <p class="text-primary type-caption mt-sm">
                        Downloaded and ready for offline use. It is listed below.
                    </p>
                {/if}
            </div>
            <Button
                class="mt-md"
                onclick={downloadSelectedScope}
                disabled={createProgress?.state === "estimating" || createProgress?.state === "fetching-package"}
            >
                {downloadButtonLabel}
            </Button>
        </section>
    {/if}
{/snippet}

{#snippet offlineModeToggle()}
    <label
        class={cn(
            "group inline-flex cursor-pointer select-none items-center gap-2 rounded-full border px-3 py-1.5 type-caption transition-all duration-200 focus-within:ring-2 focus-within:ring-ring/40 focus-within:outline-none",
            offlineMode.isLocal
                ? "border-primary/30 bg-primary-soft text-primary-soft-foreground shadow-xs"
                : "border-border/80 bg-surface-container-lowest text-muted-foreground hover:bg-surface-container-low hover:text-foreground shadow-xs",
        )}
        title="Use downloaded content for new Practice sessions. Active sessions keep their current source."
    >
        <Icon
            name={offlineMode.isLocal ? "download" : "cloud"}
            fontsize={15}
            class="text-muted-foreground transition-colors group-hover:text-foreground"
        />
        <span class="font-medium text-foreground">
            {offlineMode.isLocal ? "Downloaded content" : "Online"}
        </span>
        <input
            class="sr-only"
            type="checkbox"
            checked={offlineMode.downloadedOnly}
            onchange={(event) => (offlineMode.downloadedOnly = event.currentTarget.checked)}
            aria-label="Use downloaded content only"
        />
        <span
            aria-hidden="true"
            class={cn(
                "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 ease-in-out",
                offlineMode.downloadedOnly
                    ? "bg-foreground/80 dark:bg-foreground/70"
                    : "bg-input/60 group-hover:bg-input",
            )}
        >
            <span
                class={cn(
                    "inline-block h-3 w-3 rounded-full bg-surface-container-lowest shadow-xs transition-transform duration-200 ease-in-out",
                    offlineMode.downloadedOnly ? "translate-x-3" : "translate-x-0",
                )}
            ></span>
        </span>
    </label>
{/snippet}

{#snippet downloadsBody()}
    {#if view.kind === "loading"}
        <p class="text-muted-foreground type-secondary">Looking for downloaded problems on this device…</p>
    {:else if view.kind === "unsupported"}
        <h2 class="text-xl font-semibold">Offline mode is not available here</h2>
        <p class="text-muted-foreground type-secondary mt-sm">
            This browser is missing {view.missing.join(", ")}, which ProblemCloud needs to keep problems on your device.
            Nothing was downloaded, so nothing is lost — reopen the app once you are back online.
        </p>
    {:else if view.kind === "unavailable"}
        <h2 class="text-xl font-semibold">Local storage could not be opened</h2>
        <p class="text-muted-foreground type-secondary mt-sm">
            Your downloads and any unsynced work are still on this device. Closing other ProblemCloud tabs and reloading
            usually fixes this.
        </p>
        <p class="text-muted-foreground mt-sm font-mono text-xs">
            {view.message}
        </p>
        <Button class="mt-md" onclick={refresh}>Try again</Button>
    {:else if view.kind === "signed-out"}
        <h2 class="text-xl font-semibold">No account is open on this device</h2>
        <p class="text-muted-foreground type-secondary mt-sm">
            Downloads belong to the account that made them, and signing out hides them. Sign in as that account — while
            you are online — to see them again. Nothing was deleted.
        </p>
        <Button class="mt-md" href="/auth/login">Go to sign in</Button>
    {:else if view.packages.length === 0}
        {#if !embedded}
            <h1 class="text-xl font-semibold">Nothing is downloaded yet</h1>
        {/if}
        <p class="text-muted-foreground type-secondary mt-sm">
            {online ? "You are online" : "You are offline"}{view.label ? `, signed in as ${view.label}` : ""}. Once a
            download finishes, it is available here without a connection.
        </p>
        {@render downloadForm()}
        {#if !online}
            <Button class="mt-md" onclick={refresh}>Check again</Button>
        {/if}
    {:else}
        {#if !embedded}
            <h1 class="text-xl font-semibold">Downloaded and ready</h1>
        {/if}
        <p class="text-muted-foreground type-secondary mt-sm">
            {online ? "You are online" : "You are offline"}{view.label ? `, signed in as ${view.label}` : ""}. These
            problem sets are stored on this device.
        </p>

        {@render downloadForm()}

        <ul class="mt-lg flex flex-col gap-md">
            {#each view.packages as manifest (manifest.packageId)}
                {const customName = $derived(packageCustomName(manifest))}
                {const summary = $derived(scopeSummary(manifest))}
                {const pkgBusy = $derived(busyPackages[manifest.packageId])}
                {const pkgError = $derived(packageErrors[manifest.packageId])}
                <li class="border-border bg-surface-container-lowest rounded-lg border p-md">
                    <div class="flex items-start justify-between gap-md">
                        <div class="min-w-0">
                            <p class="font-medium text-foreground">{customName ?? summary}</p>
                            {#if customName}
                                <p class="text-muted-foreground type-caption mt-0.5">{summary}</p>
                            {/if}
                            <p class="text-muted-foreground type-caption mt-1">
                                {manifest.problemCount} {manifest.problemCount === 1 ? "problem" : "problems"} · downloaded
                                {downloadedOn(manifest.downloadedAt)}
                            </p>
                        </div>
                        {#if manifest.state === "stale"}
                            <span
                                class="text-warning-foreground bg-warning/15 rounded-full px-2.5 py-1 text-xs whitespace-nowrap"
                            >
                                Out of date
                            </span>
                        {:else}
                            <span
                                class="text-primary bg-primary/10 rounded-full px-2.5 py-1 text-xs whitespace-nowrap"
                            >
                                Downloaded
                            </span>
                        {/if}
                    </div>

                    {#if manifest.pendingOperations > 0}
                        <p class="text-muted-foreground type-caption mt-sm">
                            {manifest.pendingOperations} answer{manifest.pendingOperations === 1 ? "" : "s"} waiting to sync.
                            They are kept until this account is signed in and the sync succeeds.
                        </p>
                    {/if}
                    {#if action?.packageId === manifest.packageId && action.progress.state === "fetching-package"}
                        <p class="text-muted-foreground type-caption mt-sm">
                            Refreshing: {action.progress.problems} / {action.progress.totalProblems} problems
                        </p>
                    {/if}
                    {#if pkgError}
                        <p role="alert" class="text-destructive type-caption mt-sm">{pkgError}</p>
                    {/if}
                    <div class="mt-sm flex flex-wrap gap-2">
                        <Button size="sm" disabled={Boolean(pkgBusy)} onclick={() => launchPractice(manifest)}>
                            Practice offline
                        </Button>
                        {#if online}
                            <Button
                                size="sm"
                                variant="ghost"
                                disabled={Boolean(pkgBusy)}
                                onclick={() => refreshPackage(manifest)}
                            >
                                {pkgBusy === "refreshing" ? "Refreshing…" : "Refresh"}
                            </Button>
                        {/if}
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={Boolean(pkgBusy)}
                            onclick={() => deletePackage(manifest)}
                        >
                            {pkgBusy === "deleting" ? "Deleting…" : "Delete"}
                        </Button>
                    </div>
                </li>
            {/each}
        </ul>
    {/if}
{/snippet}

<svelte:head>
    {#if !embedded}
        <title>{presentation?.title ?? "Offline"} · ProblemCloud</title>
        <meta name="robots" content="noindex" />
    {/if}
</svelte:head>

{#snippet presentationContent()}
    {#if presentation?.kind === "practice" && practicePackageId}
        <OfflinePracticeRoute data={{} as never} packageId={practicePackageId} />
    {:else if presentation?.kind === "library" && supabase}
        <div class="h-full overflow-y-auto bg-background text-foreground">
            <LibraryPage data={{ supabase } as never} />
        </div>
    {:else if presentation?.kind === "practice"}
        <DownloadedPracticeRoute data={{} as never} requestedSessionId={practiceSessionId} />
    {:else if presentation?.kind === "unavailable" || (presentation === null && requestedPath !== "/offline")}
        <div class="flex h-full items-center justify-center bg-background px-6 text-center text-foreground">
            <div class="max-w-lg">
                <p class="type-caption text-muted-foreground">{presentation?.title ?? requestedPath}</p>
                <h1 class="mt-2 text-xl font-semibold">This page needs a connection</h1>
                <p class="mt-2 type-secondary text-muted-foreground">
                    The ProblemCloud frame is available, but this page’s data is held by the server. Your downloaded
                    problems and unsynced Practice work are still safe.
                </p>
                <div class="mt-4 flex justify-center gap-2">
                    <Button onclick={() => location.reload()}>Retry</Button>
                    <Button variant="outline" href="/offline">Open downloads</Button>
                </div>
            </div>
        </div>
    {:else if embedded}
        <Page.Root width="narrow" class="gap-6">
            <Page.Header
                title="Downloaded content"
                description="Use downloaded content for new Practice sessions. Active sessions keep their current source."
            >
                {#snippet actions()}
                    {@render offlineModeToggle()}
                {/snippet}
            </Page.Header>
            <div>
                {@render downloadsBody()}
            </div>
        </Page.Root>
    {:else}
        <div class="bg-background text-foreground flex h-full flex-col overflow-y-auto">
            <header class="border-border/60 border-b">
                <div class="mx-auto flex h-16 w-full max-w-[720px] items-center gap-2 px-md">
                    <Icon
                        name="cloud"
                        fontsize="22px"
                        class={offlineMode.isLocal
                            ? "text-muted-foreground transition-colors"
                            : "text-primary-soft-foreground transition-colors"}
                    />
                    <span class="text-base font-semibold tracking-[-0.01em]">ProblemCloud</span>
                    <span class="ml-auto">
                        {@render offlineModeToggle()}
                    </span>
                </div>
            </header>

            <main class="mx-auto w-full max-w-[720px] flex-1 px-md py-lg">
                {@render downloadsBody()}
            </main>
        </div>
    {/if}
{/snippet}

{#if supabase}
    {#if embedded}
        {@render presentationContent()}
    {:else}
        <AppLayout
            data={{
                supabase,
                session: null,
                user: null,
                profile: null,
                aiCoachEnabled: false,
                hostedAllowance: null,
            } as never}
        >
            {@render presentationContent()}
        </AppLayout>
    {/if}
{:else}
    <div class="fixed inset-0 flex items-center justify-center bg-background text-muted-foreground">
        Opening ProblemCloud…
    </div>
{/if}
