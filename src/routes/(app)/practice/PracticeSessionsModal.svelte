<script lang="ts">
    import { untrack } from "svelte";
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import PracticeSheet from "./PracticeSheet.svelte";
    import {
        buildPresetSettings,
        getPresetInfo,
        type BuiltInPresetId,
        type SeriesOption,
    } from "#lib/practice/presets.js";
    import {
        findSessionForPreset,
        type PracticeSessionModel,
        type PracticeStoreState,
    } from "#lib/practice/session-model.js";
    import type { SeriesDimensionRow, SeriesYearSpan } from "#lib/series-review.js";
    import { defaultPracticeSettings, type PracticeSettings } from "#lib/trainer.js";
    import { createPracticeSettingsForm, type PracticeSettingsForm } from "./practice-settings";
    import SessionListView from "./SessionListView.svelte";
    import SessionEditorView from "./SessionEditorView.svelte";

    type ModalView = "list" | "editor" | "confirmRemove";

    let {
        open = $bindable(false),
        anchorEl = null,
        align = "left",
        initialView = "list",
        storeState,
        seriesOptions,
        supabase,
        loadSeriesDimensions,
        loadSeriesNumberLine,
        loadSeriesYearSpan,
        countMatches,
        historyAvailable = true,
        adaptiveAvailable = true,
        showReview = false,
        reviewDueCount = 0,
        reviewActive = false,
        onStartReviewQueue,
        onSelectPreset,
        onSelectSession,
        onSavePreset,
        onSaveCustomSession,
        onArchiveSession,
        onDeleteSession,
    }: {
        open?: boolean;
        anchorEl?: HTMLElement | null;
        align?: "left" | "right" | "center";
        initialView?: "list" | "activeEditor";
        storeState: PracticeStoreState;
        seriesOptions: SeriesOption[];
        supabase?: SupabaseClient<Database>;
        loadSeriesDimensions?: (seriesId: number) => Promise<SeriesDimensionRow[]>;
        loadSeriesNumberLine?: (
            seriesId: number,
            scope?: { divisions: string[]; formats: string[] },
        ) => Promise<number>;
        loadSeriesYearSpan?: (
            seriesId: number,
            scope?: { divisions: string[]; formats: string[] },
        ) => Promise<SeriesYearSpan | null>;
        countMatches?: (settings: PracticeSettings) => Promise<number>;
        historyAvailable?: boolean;
        adaptiveAvailable?: boolean;
        showReview?: boolean;
        reviewDueCount?: number;
        reviewActive?: boolean;
        onStartReviewQueue?: () => void;
        onSelectPreset: (presetKey: BuiltInPresetId) => void;
        onSelectSession: (sessionId: string) => void;
        onSavePreset: (input: { presetKey: BuiltInPresetId; settings: PracticeSettings }) => void;
        onSaveCustomSession: (input: {
            mode: "temporary" | "persist";
            editSessionId: string | null;
            name: string;
            settings: PracticeSettings;
        }) => void;
        onArchiveSession: (sessionId: string) => void;
        onDeleteSession: (sessionId: string) => void;
    } = $props();

    let view = $state<ModalView>("list");
    let editSessionId = $state<string | null>(null);
    let editPresetKey = $state<BuiltInPresetId | null>(null);
    let sessionNameDraft = $state("");
    let customForm = $state<PracticeSettingsForm>(createPracticeSettingsForm());

    let wasOpen = false;
    $effect(() => {
        if (open && !wasOpen) {
            if (initialView === "activeEditor") {
                const active = storeState.sessions.find((s) => s.id === storeState.activeSessionId) ?? null;
                if (active?.presetKey) {
                    openPresetEditor(active.presetKey);
                } else if (active) {
                    openCustomEditor(active);
                } else {
                    view = "list";
                    editSessionId = null;
                    editPresetKey = null;
                    sessionNameDraft = "";
                }
            } else {
                view = "list";
                editSessionId = null;
                editPresetKey = null;
                sessionNameDraft = "";
            }
        }
        wasOpen = open;
    });

    function openPresetEditor(presetKey: BuiltInPresetId) {
        const existing = findSessionForPreset(storeState.sessions, presetKey);
        editPresetKey = presetKey;
        editSessionId = existing?.id ?? null;
        sessionNameDraft = getPresetInfo(presetKey).label;
        const base = existing?.settings ?? buildPresetSettings(presetKey, seriesOptions) ?? defaultPracticeSettings();
        const nextForm = untrack(() => createPracticeSettingsForm(base));
        nextForm.problemIds = null;
        customForm = nextForm;
        view = "editor";
    }

    function openCustomEditor(session: PracticeSessionModel | null) {
        editPresetKey = null;
        if (session) {
            editSessionId = session.id;
            sessionNameDraft = session.isEphemeral ? "" : session.name;
            const nextForm = untrack(() => createPracticeSettingsForm(session.settings));
            nextForm.problemIds = null;
            customForm = nextForm;
        } else {
            editSessionId = null;
            sessionNameDraft = "";
            const seed: PracticeSettings = {
                ...defaultPracticeSettings(),
                adaptive: false,
                timesSeen: [0, 0],
                solutionAvailability: "with",
                answerAvailability: "with",
            };
            const nextForm = untrack(() => createPracticeSettingsForm(seed));
            nextForm.problemIds = null;
            customForm = nextForm;
        }
        view = "editor";
    }

    function restorePresetDefaults() {
        if (!editPresetKey) return;
        const base = buildPresetSettings(editPresetKey, seriesOptions);
        if (!base) return;
        const nextForm = untrack(() => createPracticeSettingsForm(base));
        nextForm.problemIds = null;
        customForm = nextForm;
    }

    function handleStartReviewQueue() {
        open = false;
        onStartReviewQueue?.();
    }

    function handleChoosePreset(presetKey: BuiltInPresetId) {
        open = false;
        onSelectPreset(presetKey);
    }

    function handleChooseSession(sessionId: string) {
        open = false;
        onSelectSession(sessionId);
    }

    function handleSavePreset(settings: PracticeSettings) {
        if (!editPresetKey) return;
        const presetKey = editPresetKey;
        open = false;
        onSavePreset({ presetKey, settings });
    }

    function handleSaveCustom(mode: "temporary" | "persist", settings: PracticeSettings) {
        open = false;
        onSaveCustomSession({
            mode,
            editSessionId,
            name: sessionNameDraft.trim(),
            settings,
        });
    }

    function handleConfirmArchive() {
        if (!editSessionId) return;
        const targetId = editSessionId;
        open = false;
        onArchiveSession(targetId);
    }

    function handleConfirmDelete() {
        if (!editSessionId) return;
        const targetId = editSessionId;
        open = false;
        onDeleteSession(targetId);
    }

    let modalTitle = $derived(
        view === "list"
            ? "Practice sessions"
            : view === "confirmRemove"
              ? "Remove this session?"
              : editPresetKey
                ? `Configure ${getPresetInfo(editPresetKey).label}`
                : editSessionId
                  ? "Edit session"
                  : "New session",
    );
</script>

{#snippet listFooter()}
    <Button variant="outline" class="w-full justify-center gap-1.5" onclick={() => openCustomEditor(null)}>
        <Icon name="add" fontsize={17} aria-hidden="true" />
        <span>New session</span>
    </Button>
{/snippet}

<PracticeSheet
    bind:open
    title={modalTitle}
    {align}
    {anchorEl}
    widthPx={view === "editor" ? 500 : 384}
    footer={view === "list" ? listFooter : undefined}
>
    {#if view === "list"}
        <SessionListView
            {storeState}
            {seriesOptions}
            {showReview}
            {reviewDueCount}
            {reviewActive}
            onStartReviewQueue={onStartReviewQueue ? handleStartReviewQueue : undefined}
            onSelectPreset={handleChoosePreset}
            onSelectSession={handleChooseSession}
            onCustomizePreset={openPresetEditor}
            onEditCustomSession={openCustomEditor}
        />
    {:else if view === "editor"}
        <SessionEditorView
            active={open && view === "editor"}
            {storeState}
            {seriesOptions}
            {supabase}
            {loadSeriesDimensions}
            {loadSeriesNumberLine}
            {loadSeriesYearSpan}
            {countMatches}
            {historyAvailable}
            {adaptiveAvailable}
            {editPresetKey}
            {editSessionId}
            bind:sessionNameDraft
            bind:customForm
            onRestorePresetDefaults={restorePresetDefaults}
            onSavePreset={handleSavePreset}
            onSaveCustom={handleSaveCustom}
            onOpenDuplicatePreset={handleChoosePreset}
            onOpenDuplicateSession={handleChooseSession}
            onBackToList={() => {
                view = "list";
            }}
            onRequestRemove={() => {
                view = "confirmRemove";
            }}
        />
    {:else}
        <div class="flex flex-col gap-4">
            <p class="text-sm text-muted-foreground">
                Archiving hides this session from the switcher while keeping all entries intact. Deleting removes the
                session record while keeping submitted answers in History.
            </p>
            <div class="flex flex-wrap items-center justify-end gap-2">
                <Button
                    variant="ghost"
                    size="sm"
                    onclick={() => {
                        view = "editor";
                    }}
                >
                    Cancel
                </Button>
                <Button variant="outline" size="sm" class="gap-1.5" onclick={handleConfirmArchive}>
                    <Icon name="archive" fontsize={15} />
                    <span>Archive</span>
                </Button>
                <Button variant="destructive" size="sm" class="gap-1.5" onclick={handleConfirmDelete}>
                    <Icon name="delete" fontsize={15} />
                    <span>Delete</span>
                </Button>
            </div>
        </div>
    {/if}
</PracticeSheet>
