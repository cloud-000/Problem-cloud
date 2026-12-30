import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { randomUUID } from "#lib/uuid.js";
import { offlineRepository } from "./browser";
import { GUEST_OFFLINE_USER_ID, SYNC_MAX_OPERATIONS } from "./limits";
import { checkoutAction, OfflineNetworkError, sendOfflineSync } from "./network";
import type { OfflineSyncOverlap } from "./types";

export type OfflineSyncStatus =
    | { state: "idle"; pending: number }
    | { state: "syncing"; pending: number }
    | { state: "auth-required"; pending: number }
    | { state: "owner-mismatch"; pending: number }
    | { state: "retrying"; pending: number; message: string }
    | { state: "failed"; pending: number; message: string }
    | { state: "overlap"; pending: number; overlaps: OfflineSyncOverlap[] };

const CHANNEL = "problem-cloud-offline-sync-v2";
const LOCK = "problem-cloud-offline-sync";
const LEASE = "problem-cloud-offline-sync-lease";
const LEASE_MS = 15_000;

let current: OfflineSyncStatus = { state: "idle", pending: 0 };
const listeners = new Set<(status: OfflineSyncStatus) => void>();
let channel: BroadcastChannel | null = null;
let remoteLeaseUntil = 0;
const ackedReadyCheckouts = new Set<string>();
const FOREGROUND_SYNC_COOLDOWN_MS = 10_000;

export function offlineSyncStatus() {
    return {
        subscribe(run: (status: OfflineSyncStatus) => void) {
            listeners.add(run);
            run(current);
            return () => listeners.delete(run);
        },
    };
}

function publish(status: OfflineSyncStatus, broadcast = true) {
    current = status;
    for (const listener of listeners) listener(status);
    if (broadcast) channel?.postMessage({ type: "status", status });
}

async function withLease(task: () => Promise<void>): Promise<void> {
    if (navigator.locks) {
        await navigator.locks.request(LOCK, { ifAvailable: true }, async (lock) => {
            if (lock) await task();
        });
        return;
    }
    const now = Date.now();
    if (remoteLeaseUntil > now) return;
    const owner = randomUUID();
    const prior = JSON.parse(localStorage.getItem(LEASE) ?? "null") as {
        owner?: string;
        expires?: number;
    } | null;
    if (prior?.expires && prior.expires > now) return;
    localStorage.setItem(LEASE, JSON.stringify({ owner, expires: now + LEASE_MS }));
    channel?.postMessage({ type: "lease", owner, expires: now + LEASE_MS });
    const won = JSON.parse(localStorage.getItem(LEASE) ?? "null") as { owner?: string };
    if (won.owner !== owner) return;
    try {
        await task();
    } finally {
        const latest = JSON.parse(localStorage.getItem(LEASE) ?? "null") as { owner?: string };
        if (latest.owner === owner) localStorage.removeItem(LEASE);
    }
}

async function executeOfflineSyncPass(input: {
    userId: string;
    label: string | null;
    onRetryableError?: (message: string, pending: number) => void;
}): Promise<OfflineSyncStatus> {
    if (input.userId === GUEST_OFFLINE_USER_ID) {
        return { state: "idle", pending: 0 };
    }
    const repository = await offlineRepository();
    const outcome = await repository.claimAccount(input.userId, input.label);
    if (outcome === "owner-mismatch") {
        const status: OfflineSyncStatus = { state: "owner-mismatch", pending: 0 };
        publish(status);
        return status;
    }
    if (!navigator.onLine) return current;

    await withLease(async () => {
        for (const manifest of await repository.listPackages(input.userId)) {
            if (manifest.state !== "incompatible" && !ackedReadyCheckouts.has(manifest.checkoutId)) {
                await checkoutAction(manifest.checkoutId, "ready")
                    .then(() => {
                        ackedReadyCheckouts.add(manifest.checkoutId);
                    })
                    .catch(() => undefined);
            }
        }
        // Drain all pending windows (not just the first 100 ops) so large
        // queues + multi-problem tests finish in one sync pass.
        const maxPasses = 50;
        let sawOverlap: OfflineSyncOverlap[] = [];
        for (let pass = 0; pass < maxPasses; pass += 1) {
            const batches = await repository.pendingSyncBatches(input.userId, SYNC_MAX_OPERATIONS);
            const pending = batches.reduce((sum, batch) => sum + batch.operations.length, 0);
            if (!pending) {
                if (sawOverlap.length > 0) {
                    publish({ state: "overlap", pending: 0, overlaps: sawOverlap });
                } else {
                    publish({ state: "idle", pending: 0 });
                }
                return;
            }
            publish({ state: "syncing", pending });
            let remainingInWindow = pending;
            for (const batch of batches) {
                const ids = batch.operations.map((operation) => operation.id);
                await repository.markSyncing(input.userId, ids);
                try {
                    const result = await sendOfflineSync({
                        version: 2,
                        deviceId: await repository.getDeviceId(),
                        checkoutId: batch.checkoutId,
                        packageId: batch.packageId,
                        packageRevision: batch.packageRevision,
                        operations: batch.operations,
                    });
                    await repository.acknowledgeSync(result);
                    remainingInWindow = Math.max(0, remainingInWindow - ids.length);
                    if (result.overlaps.length) {
                        sawOverlap = [...sawOverlap, ...result.overlaps];
                    }
                } catch (error) {
                    if (
                        error instanceof OfflineNetworkError &&
                        (error.status === 401 || error.detail?.code === "auth_required")
                    ) {
                        await repository.markPending(input.userId, ids);
                        publish({ state: "auth-required", pending: remainingInWindow });
                        return;
                    }
                    if (error instanceof OfflineNetworkError && error.detail && !error.detail.retryable) {
                        await repository.markFailed(input.userId, ids);
                        publish({ state: "failed", pending: remainingInWindow, message: error.detail.message });
                        return;
                    }
                    await repository.markPending(input.userId, ids);
                    const message = error instanceof Error ? error.message : String(error);
                    if (input.onRetryableError) {
                        input.onRetryableError(message, remainingInWindow);
                    } else {
                        publish({ state: "failed", pending: remainingInWindow, message });
                    }
                    return;
                }
            }
        }
        publish({ state: "idle", pending: 0 });
    });

    return current;
}

/**
 * Explicit user-triggered sync pass (for "Sync now" and "Sync to account"
 * actions on `/offline`, `/tests`, and `TestResults`).
 */
export async function triggerOfflineSyncNow(input: {
    userId: string;
    label: string | null;
}): Promise<OfflineSyncStatus> {
    return executeOfflineSyncPass({
        userId: input.userId,
        label: input.label,
    });
}

export function startForegroundOfflineSync(input: {
    userId: string;
    label: string | null;
    supabase: SupabaseClient<Database>;
}): () => void {
    if (input.userId === GUEST_OFFLINE_USER_ID) return () => {};
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    channel ??= typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
    if (channel)
        channel.onmessage = (event) => {
            const message = event.data as {
                type?: string;
                status?: OfflineSyncStatus;
                expires?: number;
            };
            if (message.type === "status" && message.status) publish(message.status, false);
            if (message.type === "lease" && message.expires) remoteLeaseUntil = message.expires;
        };

    const schedule = (message: string, pending: number) => {
        if (stopped) return;
        const delay = Math.min(30_000, 1000 * 2 ** attempts++);
        publish({ state: "retrying", pending, message });
        retry = setTimeout(() => void sync(), delay);
    };

    const sync = async () => {
        if (stopped) return;
        const result = await executeOfflineSyncPass({
            userId: input.userId,
            label: input.label,
            onRetryableError: schedule,
        });
        if (result.state === "idle" || result.state === "overlap") {
            attempts = 0;
        }
    };

    let lastForegroundRun = 0;
    const syncForeground = (force = false) => {
        const now = Date.now();
        if (!force && now - lastForegroundRun < FOREGROUND_SYNC_COOLDOWN_MS) return;
        lastForegroundRun = now;
        void sync();
    };
    const online = () => syncForeground(true);
    const focus = () => syncForeground(false);
    const visible = () => {
        if (document.visibilityState === "visible") syncForeground(false);
    };
    window.addEventListener("online", online);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visible);
    const { data: auth } = input.supabase.auth.onAuthStateChange((event) => {
        if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") syncForeground(true);
        if (event === "SIGNED_OUT") {
            ackedReadyCheckouts.clear();
            void offlineRepository().then((repository) => repository.setActiveUser(null));
        }
    });
    syncForeground(true);
    return () => {
        stopped = true;
        if (retry) clearTimeout(retry);
        window.removeEventListener("online", online);
        window.removeEventListener("focus", focus);
        document.removeEventListener("visibilitychange", visible);
        auth.subscription.unsubscribe();
    };
}
