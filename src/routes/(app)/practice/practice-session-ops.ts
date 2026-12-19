import type { PracticeSettings } from "#lib/trainer.js";
import { toasts } from "#lib/state/toast.svelte.js";
import {
    buildPresetSettings,
    getPresetInfo,
    identifyPreset,
    type BuiltInPresetId,
    type SeriesOption,
} from "#lib/practice/presets.js";
import {
    clampSessionPosition,
    findDuplicateSession,
    findSessionForGoal,
    findSessionForPreset,
    recomputeSessionCounts,
    updateSessionFilters,
    type PracticeSessionModel,
    type PracticeStoreState,
} from "#lib/practice/session-model.js";
import type { PracticeSessionStore } from "#lib/practice/session-store.js";
import type { consumePracticeHandoff } from "#lib/practice/handoff.js";

export type SessionOpsHost = {
    storeState: PracticeStoreState;
    sessionStore: PracticeSessionStore | null;
    seriesOptions: SeriesOption[];
    focusMode: boolean;
    hasProblem: boolean;
    hasOverlay: boolean;
    hasCurrentEntry: boolean;
    flushCurrent: () => void;
    activateSession: (
        target: PracticeSessionModel,
        options?: { forceReloadQueue?: boolean },
    ) => Promise<void>;
    startReviewQueuePass: (problemIds: readonly number[]) => Promise<void>;
};

export async function ensureSessionEntriesLoaded(
    target: PracticeSessionModel,
    store: PracticeSessionStore | null,
): Promise<void> {
    if (target.entriesLoaded || !store) return;
    const entries = await store.loadSessionEntries(target.id);
    target.entries = entries;
    target.entriesLoaded = true;
    recomputeSessionCounts(target);
    const before = target.currentPosition;
    const clamped = clampSessionPosition(target);
    if (clamped !== before) {
        void store.updateSession(target.id, { currentPosition: clamped });
    }
}

export async function selectOrCreatePresetSession(
    host: SessionOpsHost,
    presetKey: BuiltInPresetId,
): Promise<void> {
    if (!host.sessionStore) return;
    const existing = findSessionForPreset(host.storeState.sessions, presetKey);
    if (existing) {
        if (
            !host.hasOverlay &&
            existing.id === host.storeState.activeSessionId &&
            host.hasProblem
        ) {
            return;
        }
        await host.activateSession(existing);
        if (existing.entries.length > 0 && host.hasCurrentEntry) {
            toasts.info(`Resumed ${existing.name}`);
        }
        return;
    }

    const presetSettings = buildPresetSettings(presetKey, host.seriesOptions, {
        preferences: { focusMode: host.focusMode },
    });
    if (!presetSettings) {
        toasts.error("This preset is unavailable for the current catalog.");
        return;
    }

    const created = await host.sessionStore.createSession({
        presetKey,
        name: getPresetInfo(presetKey).label,
        settings: presetSettings,
    });
    host.storeState.sessions = [
        created,
        ...host.storeState.sessions.filter((s) => s.id !== created.id),
    ];
    await host.activateSession(created, { forceReloadQueue: true });
}

export async function savePresetCustomization(
    host: SessionOpsHost,
    input: { presetKey: BuiltInPresetId; settings: PracticeSettings },
): Promise<void> {
    if (!host.sessionStore) return;
    host.flushCurrent();
    let target = findSessionForPreset(host.storeState.sessions, input.presetKey);
    if (!target) {
        target = await host.sessionStore.createSession({
            presetKey: input.presetKey,
            name: getPresetInfo(input.presetKey).label,
            settings: input.settings,
        });
        host.storeState.sessions = [target, ...host.storeState.sessions];
    } else {
        updateSessionFilters(target, input.settings);
        await host.sessionStore.updateSession(target.id, {
            settings: target.settings,
        });
    }
    toasts.success(`Updated ${target.name}`);
    await host.activateSession(target, { forceReloadQueue: true });
}

export async function saveCustomSession(
    host: SessionOpsHost,
    input: {
        mode: "temporary" | "persist";
        editSessionId: string | null;
        name: string;
        settings: PracticeSettings;
    },
): Promise<void> {
    if (!host.sessionStore) return;
    host.flushCurrent();

    const dup = findDuplicateSession(
        host.storeState.sessions,
        input.settings,
        input.editSessionId,
    );
    if (
        dup &&
        !(dup.isEphemeral && input.editSessionId == null && input.mode === "persist")
    ) {
        toasts.info(`Opened ${dup.name}`);
        await host.activateSession(dup);
        return;
    }

    if (input.editSessionId) {
        const existing = host.storeState.sessions.find(
            (s) => s.id === input.editSessionId,
        );
        if (existing) {
            const isEphemeral =
                input.mode === "persist" ? false : existing.isEphemeral;
            const nextName =
                input.mode === "persist"
                    ? input.name ||
                      (existing.isEphemeral ? "Custom session" : existing.name)
                    : input.name || existing.name || "Custom";
            updateSessionFilters(existing, input.settings, {
                name: nextName,
                isEphemeral,
            });
            await host.sessionStore.updateSession(existing.id, {
                name: existing.name,
                settings: existing.settings,
                isEphemeral: existing.isEphemeral,
            });
            toasts.success(`Updated "${existing.name}"`);
            await host.activateSession(existing, { forceReloadQueue: true });
            return;
        }
    }

    if (input.mode === "temporary") {
        const existingEph = host.storeState.sessions.find(
            (s) => s.status === "active" && s.isEphemeral && !s.presetKey,
        );
        if (existingEph) {
            updateSessionFilters(existingEph, input.settings, {
                name: input.name || "Custom",
            });
            await host.sessionStore.updateSession(existingEph.id, {
                name: existingEph.name,
                settings: existingEph.settings,
            });
            await host.activateSession(existingEph, { forceReloadQueue: true });
            return;
        }
    }

    const created = await host.sessionStore.createSession({
        presetKey: null,
        isEphemeral: input.mode === "temporary",
        name:
            input.name ||
            (input.mode === "temporary" ? "Custom" : "Custom session"),
        settings: input.settings,
    });
    host.storeState.sessions = [created, ...host.storeState.sessions];
    if (input.mode === "persist") {
        toasts.success(`Saved "${created.name}"`);
    }
    await host.activateSession(created, { forceReloadQueue: true });
}

export async function removeCustomSession(
    host: SessionOpsHost,
    sessionId: string,
    action: "archive" | "delete",
): Promise<void> {
    if (!host.sessionStore) return;
    const wasActive = host.storeState.activeSessionId === sessionId;
    if (action === "archive") {
        await host.sessionStore.archiveSession(sessionId);
    } else {
        await host.sessionStore.deleteSession(sessionId);
    }
    host.storeState.sessions = host.storeState.sessions.filter(
        (s) => s.id !== sessionId,
    );
    toasts.info(action === "archive" ? "Session archived" : "Session deleted");
    if (wasActive) {
        const next =
            findSessionForPreset(host.storeState.sessions, "aime_10_plus") ??
            host.storeState.sessions[0] ??
            null;
        if (next) await host.activateSession(next);
        else await selectOrCreatePresetSession(host, "aime_10_plus");
    }
}

export async function openHandoffSession(
    host: SessionOpsHost,
    handoff: NonNullable<ReturnType<typeof consumePracticeHandoff>>,
): Promise<void> {
    if (!host.sessionStore) return;
    if (handoff.kind === "review-queue") {
        await host.startReviewQueuePass(handoff.problemIds);
        return;
    }
    if (handoff.kind === "goal") {
        let goalSession = findSessionForGoal(
            host.storeState.sessions,
            handoff.goalId,
        );
        if (!goalSession) {
            goalSession = await host.sessionStore.createSession({
                goalId: handoff.goalId,
                name: handoff.name,
                settings: handoff.settings,
            });
            host.storeState.sessions = [
                goalSession,
                ...host.storeState.sessions.filter((s) => s.id !== goalSession!.id),
            ];
        }
        await host.activateSession(goalSession);
        return;
    }
    const matchingPreset = identifyPreset(handoff.settings, host.seriesOptions);
    if (matchingPreset) {
        await selectOrCreatePresetSession(host, matchingPreset);
        return;
    }
    const dup = findDuplicateSession(host.storeState.sessions, handoff.settings);
    if (dup) {
        await host.activateSession(dup);
        return;
    }
    const created = await host.sessionStore.createSession({
        name: handoff.name,
        settings: handoff.settings,
    });
    host.storeState.sessions = [created, ...host.storeState.sessions];
    await host.activateSession(created, { forceReloadQueue: true });
}
