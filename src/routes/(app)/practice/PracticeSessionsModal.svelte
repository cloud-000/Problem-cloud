<script lang="ts">
    import { untrack } from "svelte";
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import PracticeSheet from "./PracticeSheet.svelte";
    import { RangeSlider } from "#lib/components/range-slider/index.js";
    import { Switch } from "#lib/components/toggle/index.js";
    import {
        PRACTICE_PRESETS,
        buildPresetSettings,
        getPresetInfo,
        identifyPreset,
        selectionKey,
        type BuiltInPresetId,
        type SeriesOption,
    } from "#lib/practice/presets.js";
    import {
        findDuplicateSession,
        findSessionForPreset,
        isPresetCustomized,
        type PracticeSessionModel,
        type PracticeStoreState,
    } from "#lib/practice/session-model.js";
    import type { SeriesDimensionRow, SeriesYearSpan } from "#lib/series-review.js";
    import {
        MAX_HISTORY_COUNT,
        RATING_RANGE,
        defaultPracticeSettings,
        type PracticeSettings,
    } from "#lib/trainer.js";
    import { cn } from "#lib/utils.js";
    import Track from "./Track.svelte";
    import {
        createPracticeSettingsForm,
        practiceSettingsFromForm,
        type PracticeSettingsForm,
    } from "./practice-settings";

    type ModalView = "list" | "editor" | "confirmRemove";
    type HistoryPreset = "unseen" | "missed" | "attempted" | "any";

    const HISTORY_PRESETS: readonly { id: HistoryPreset; label: string }[] = [
        { id: "unseen", label: "Unseen" },
        { id: "missed", label: "Missed" },
        { id: "attempted", label: "Attempted" },
        { id: "any", label: "Any" },
    ];

    let {
        open = $bindable(false),
        anchorEl = null,
        storeState,
        seriesOptions,
        supabase,
        loadSeriesDimensions,
        loadSeriesNumberLine,
        loadSeriesYearSpan,
        countMatches,
        historyAvailable = true,
        adaptiveAvailable = true,
        onSelectPreset,
        onSelectSession,
        onSavePreset,
        onSaveCustomSession,
        onArchiveSession,
        onDeleteSession,
    }: {
        open?: boolean;
        anchorEl?: HTMLElement | null;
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

    let matchCount = $state<number | null>(null);
    let countingMatches = $state(false);
    let countSeq = 0;

    let wasOpen = false;
    $effect(() => {
        if (open && !wasOpen) {
            view = "list";
            editSessionId = null;
            editPresetKey = null;
            sessionNameDraft = "";
            matchCount = null;
            countingMatches = false;
        }
        wasOpen = open;
    });

    let availablePresets = $derived(
        PRACTICE_PRESETS.filter(
            (p) => buildPresetSettings(p.id, seriesOptions) !== null,
        ),
    );

    let customSessions = $derived(
        storeState.sessions.filter((s) => s.status === "active" && !s.presetKey),
    );

    let editingSession = $derived(
        editSessionId
            ? (storeState.sessions.find((s) => s.id === editSessionId) ?? null)
            : null,
    );

    let draftSettings = $derived(practiceSettingsFromForm(customForm));

    let presetDiffersFromDefault = $derived.by(() => {
        if (!editPresetKey) return false;
        const base = buildPresetSettings(editPresetKey, seriesOptions);
        if (!base) return false;
        return selectionKey(draftSettings) !== selectionKey(base);
    });

    let duplicateTarget = $derived.by(():
        | { kind: "session"; session: PracticeSessionModel }
        | { kind: "preset"; presetKey: BuiltInPresetId; label: string }
        | null => {
        if (view !== "editor" || editPresetKey != null) return null;
        const existingSession = findDuplicateSession(
            storeState.sessions,
            draftSettings,
            editSessionId,
        );
        if (existingSession) {
            // Allow naming/saving an ephemeral session whose filters already match itself.
            if (
                existingSession.id === editSessionId ||
                (existingSession.isEphemeral &&
                    editSessionId == null &&
                    sessionNameDraft.trim().length > 0)
            ) {
                return null;
            }
            return { kind: "session", session: existingSession };
        }
        const matchedPreset = identifyPreset(draftSettings, seriesOptions);
        if (matchedPreset && !(editSessionId == null && sessionNameDraft.trim().length > 0)) {
            return {
                kind: "preset",
                presetKey: matchedPreset,
                label: getPresetInfo(matchedPreset).label,
            };
        }
        return null;
    });

    let nameCollision = $derived.by(() => {
        if (editPresetKey != null) return false;
        const trimmed = sessionNameDraft.trim().toLowerCase();
        if (!trimmed) return false;
        return storeState.sessions.some(
            (s) =>
                s.status === "active" &&
                s.id !== editSessionId &&
                s.name.trim().toLowerCase() === trimmed,
        );
    });

    $effect(() => {
        if (!open || view !== "editor" || !countMatches) {
            countSeq++;
            countingMatches = false;
            return;
        }
        const settings = draftSettings;
        const fn = countMatches;
        const seq = ++countSeq;
        countingMatches = true;
        const timer = setTimeout(() => {
            void fn(settings)
                .then((count) => {
                    if (seq !== countSeq) return;
                    matchCount = count;
                    countingMatches = false;
                })
                .catch(() => {
                    if (seq !== countSeq) return;
                    matchCount = null;
                    countingMatches = false;
                });
        }, 250);
        return () => clearTimeout(timer);
    });

    let currentHistoryPreset = $derived.by((): HistoryPreset | null => {
        if (
            customForm.counterEnabled.seen &&
            customForm.counterRanges.seen[0] === 0 &&
            customForm.counterRanges.seen[1] === 0 &&
            !customForm.counterEnabled.reviewed &&
            customForm.lastOutcome === "any"
        ) {
            return "unseen";
        }
        if (
            !customForm.counterEnabled.seen &&
            customForm.counterEnabled.reviewed &&
            customForm.counterRanges.reviewed[0] === 1 &&
            customForm.counterRanges.reviewed[1] === MAX_HISTORY_COUNT &&
            customForm.lastOutcome === "incorrect"
        ) {
            return "missed";
        }
        if (
            !customForm.counterEnabled.seen &&
            customForm.counterEnabled.reviewed &&
            customForm.counterRanges.reviewed[0] === 1 &&
            customForm.counterRanges.reviewed[1] === MAX_HISTORY_COUNT &&
            customForm.lastOutcome === "any"
        ) {
            return "attempted";
        }
        if (
            !customForm.counterEnabled.seen &&
            !customForm.counterEnabled.reviewed &&
            customForm.lastOutcome === "any"
        ) {
            return "any";
        }
        return null;
    });

    function applyHistoryPreset(preset: HistoryPreset) {
        customForm.counterEnabled.correct = false;
        customForm.counterEnabled.skipped = false;
        customForm.lastSubmissionDays = null;
        customForm.historyEngagement = null;
        customForm.mastery = [];
        customForm.problemIds = null;
        if (preset === "unseen") {
            customForm.counterEnabled.seen = true;
            customForm.counterRanges.seen = [0, 0];
            customForm.counterEnabled.reviewed = false;
            customForm.lastOutcome = "any";
        } else if (preset === "missed") {
            customForm.counterEnabled.seen = false;
            customForm.counterEnabled.reviewed = true;
            customForm.counterRanges.reviewed = [1, MAX_HISTORY_COUNT];
            customForm.lastOutcome = "incorrect";
        } else if (preset === "attempted") {
            customForm.counterEnabled.seen = false;
            customForm.counterEnabled.reviewed = true;
            customForm.counterRanges.reviewed = [1, MAX_HISTORY_COUNT];
            customForm.lastOutcome = "any";
        } else {
            customForm.counterEnabled.seen = false;
            customForm.counterEnabled.reviewed = false;
            customForm.lastOutcome = "any";
        }
    }

    function presetSubtitle(presetKey: BuiltInPresetId, description: string): string {
        const session = findSessionForPreset(storeState.sessions, presetKey);
        if (!session) return description;
        const customized = isPresetCustomized(session, seriesOptions);
        const suffix = customized ? " · Customized" : "";
        if (session.entryCount > 0) {
            const isHere = storeState.activeSessionId === session.id;
            const pos = Math.max(1, session.currentPosition || session.entryCount);
            return `${isHere ? "Here" : "Resume"} · #${pos} of ${session.entryCount}${suffix}`;
        }
        return `${description}${suffix}`;
    }

    function customSessionSubtitle(session: PracticeSessionModel): string {
        const isHere = storeState.activeSessionId === session.id;
        if (session.entryCount > 0) {
            const pos = Math.max(1, session.currentPosition || session.entryCount);
            return `${isHere ? "Here" : "Resume"} · #${pos} of ${session.entryCount}`;
        }
        if (session.goalId != null) return "Goal session";
        return session.isEphemeral ? "Temporary session" : "Saved session";
    }

    function openPresetEditor(presetKey: BuiltInPresetId) {
        const existing = findSessionForPreset(storeState.sessions, presetKey);
        editPresetKey = presetKey;
        editSessionId = existing?.id ?? null;
        sessionNameDraft = getPresetInfo(presetKey).label;
        const base =
            existing?.settings ??
            buildPresetSettings(presetKey, seriesOptions) ??
            defaultPracticeSettings();
        const nextForm = untrack(() => createPracticeSettingsForm(base));
        nextForm.problemIds = null;
        customForm = nextForm;
        matchCount = null;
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
        matchCount = null;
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

    function handleChoosePreset(presetKey: BuiltInPresetId) {
        open = false;
        onSelectPreset(presetKey);
    }

    function handleChooseSession(sessionId: string) {
        open = false;
        onSelectSession(sessionId);
    }

    function handleSavePreset() {
        if (!editPresetKey) return;
        const presetKey = editPresetKey;
        open = false;
        onSavePreset({
            presetKey,
            settings: draftSettings,
        });
    }

    function handleSaveCustom(mode: "temporary" | "persist") {
        open = false;
        onSaveCustomSession({
            mode,
            editSessionId,
            name: sessionNameDraft.trim(),
            settings: draftSettings,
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
                ? `Customize ${getPresetInfo(editPresetKey).label}`
                : editSessionId
                  ? "Edit session"
                  : "Customize practice",
    );

    let noMatches = $derived(
        countMatches != null && !countingMatches && matchCount === 0,
    );
</script>

<PracticeSheet
    bind:open
    title={modalTitle}
    align="left"
    {anchorEl}
    widthPx={view === "editor" ? 456 : 376}
>
    {#if view === "list"}
        <div class="flex flex-col">
            <section class="flex flex-col gap-1" aria-label="Built-in sessions">
                {#each availablePresets as preset (preset.id)}
                    {@const existing = findSessionForPreset(storeState.sessions, preset.id)}
                    {@const isActive = Boolean(existing && storeState.activeSessionId === existing.id)}
                    <div class="flex items-center gap-1">
                        <button
                            type="button"
                            onclick={() => handleChoosePreset(preset.id)}
                            class={cn(
                                "flex min-h-13 md:min-h-0 min-w-0 flex-1 items-center justify-between gap-3 rounded-xl md:rounded-lg px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                isActive
                                    ? "bg-primary text-primary-foreground"
                                    : "text-foreground hover:bg-muted/70",
                            )}
                        >
                            <div class="min-w-0 flex-1">
                                <div class="text-[15px] md:text-sm font-medium">{preset.label}</div>
                                <p
                                    class={cn(
                                        "truncate text-[13px] md:text-xs",
                                        isActive
                                            ? "text-primary-foreground/80"
                                            : "text-muted-foreground",
                                    )}
                                >
                                    {presetSubtitle(preset.id, preset.description)}
                                </p>
                            </div>
                            <Icon
                                name={isActive ? "check" : "chevron_right"}
                                fontsize={16}
                                class={cn(
                                    "shrink-0",
                                    isActive ? "text-primary-foreground" : "text-muted-foreground",
                                )}
                                aria-hidden="true"
                            />
                        </button>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            class="size-9 shrink-0 text-muted-foreground hover:text-foreground"
                            aria-label={`Customize ${preset.label}`}
                            title={`Customize ${preset.label}`}
                            onclick={() => openPresetEditor(preset.id)}
                        >
                            <Icon name="tune" fontsize={16} />
                        </Button>
                    </div>
                {/each}
            </section>

            <div class="my-3 border-t border-border/60"></div>

            <section class="mb-3 flex flex-col gap-1" aria-label="My sessions">
                <div class="flex items-center justify-between px-2 pb-1">
                    <h3 class="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                        My sessions
                    </h3>
                    <button
                        type="button"
                        onclick={() => openCustomEditor(null)}
                        aria-label="New session"
                        title="New session"
                        class="inline-flex min-h-9 md:min-h-0 items-center gap-1 rounded-md px-2.5 md:px-1.5 py-1 md:py-0.5 text-sm md:text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                        <Icon name="add" fontsize={16} aria-hidden="true" />
                        <span>New</span>
                    </button>
                </div>
                {#if customSessions.length === 0}
                    <p class="px-2 py-1 text-xs text-muted-foreground">
                        Create a custom session to keep its own problem list and position.
                    </p>
                {:else}
                    {#each customSessions as session (session.id)}
                        {@const isActive = storeState.activeSessionId === session.id}
                        <div class="flex items-center gap-1">
                            <button
                                type="button"
                                onclick={() => handleChooseSession(session.id)}
                                class={cn(
                                    "flex min-h-13 md:min-h-0 min-w-0 flex-1 items-center justify-between gap-3 rounded-xl md:rounded-lg px-3.5 md:px-3 py-2.5 md:py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                    isActive
                                        ? "bg-primary text-primary-foreground"
                                        : "text-foreground hover:bg-muted/70",
                                )}
                            >
                                <div class="min-w-0 flex-1">
                                    <div class="truncate text-[15px] md:text-sm font-medium">{session.name}</div>
                                    <p
                                        class={cn(
                                            "truncate text-[13px] md:text-xs",
                                            isActive
                                                ? "text-primary-foreground/80"
                                                : "text-muted-foreground",
                                        )}
                                    >
                                        {customSessionSubtitle(session)}
                                    </p>
                                </div>
                                <Icon
                                    name={isActive ? "check" : "chevron_right"}
                                    fontsize={16}
                                    class={cn(
                                        "shrink-0",
                                        isActive
                                            ? "text-primary-foreground"
                                            : "text-muted-foreground",
                                    )}
                                    aria-hidden="true"
                                />
                            </button>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                class="size-9 shrink-0 text-muted-foreground hover:text-foreground"
                                aria-label={`Edit ${session.name}`}
                                title="Edit session"
                                onclick={() => openCustomEditor(session)}
                            >
                                <Icon name="more_horiz" fontsize={16} />
                            </Button>
                        </div>
                    {/each}
                {/if}
            </section>

            <Button
                variant="outline"
                class="w-full justify-center gap-2 text-primary-foreground border-border/70 hover:bg-primary/50"
                onclick={() => openCustomEditor(null)}
            >
                <Icon name="add" fontsize={16} aria-hidden="true" />
                <span>Customize practice</span>
            </Button>
        </div>
    {:else if view === "editor"}
        <div class="flex flex-col gap-4">
            <section class="flex flex-col gap-2.5" aria-label="Source and topic">
                <h3 class="text-xs font-medium text-muted-foreground">
                    Source &amp; topic
                </h3>
                <Track
                    bind:value={customForm}
                    {seriesOptions}
                    {supabase}
                    {loadSeriesDimensions}
                    {loadSeriesNumberLine}
                    {loadSeriesYearSpan}
                />
            </section>

            {#if historyAvailable}
                <section
                    class="flex flex-col gap-2 border-t border-border/60 pt-3.5"
                    aria-label="History"
                >
                    <h3 class="text-xs font-medium text-muted-foreground">History</h3>
                    <div
                        class="grid grid-cols-4 gap-1.5"
                        role="group"
                        aria-label="Problem history filter"
                    >
                        {#each HISTORY_PRESETS as preset (preset.id)}
                            {@const active = currentHistoryPreset === preset.id}
                            <button
                                type="button"
                                aria-pressed={active}
                                onclick={() => applyHistoryPreset(preset.id)}
                                class={cn(
                                    "rounded-md border px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                    active
                                        ? "border-primary bg-primary text-primary-foreground"
                                        : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                                )}
                            >
                                {preset.label}
                            </button>
                        {/each}
                    </div>
                </section>
            {/if}

            <details class="group rounded-lg border border-border/60 px-3 py-2.5">
                <summary
                    class="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"
                >
                    <span>More filters</span>
                    <Icon
                        name="keyboard_arrow_down"
                        fontsize={16}
                        class="transition-transform group-open:rotate-180"
                        aria-hidden="true"
                    />
                </summary>
                <div class="mt-3 flex flex-col gap-3 border-t border-border/50 pt-3">
                    <div class="flex items-center justify-between gap-3">
                        <span class="text-xs font-medium text-foreground">
                            Require worked solutions
                        </span>
                        <Switch
                            size="sm"
                            checked={customForm.solutionAvailability === "on"}
                            aria-label="Require worked solutions"
                            onclick={() => {
                                customForm.solutionAvailability =
                                    customForm.solutionAvailability === "on"
                                        ? "neutral"
                                        : "on";
                            }}
                        />
                    </div>

                    <div class="flex items-center justify-between gap-3">
                        <span class="text-xs font-medium text-foreground">
                            Verified problems only
                        </span>
                        <Switch
                            size="sm"
                            bind:checked={customForm.verifiedOnly}
                            aria-label="Verified problems only"
                        />
                    </div>

                    {#if adaptiveAvailable}
                        <div class="flex items-center justify-between gap-3">
                            <span class="text-xs font-medium text-foreground">
                                Adaptive difficulty
                            </span>
                            <Switch
                                size="sm"
                                bind:checked={customForm.adaptive}
                                aria-label="Adaptive difficulty"
                            />
                        </div>
                    {/if}

                    {#if !(adaptiveAvailable && customForm.adaptive)}
                        <div class="flex flex-col gap-2 pt-0.5">
                            <div class="flex items-center justify-between gap-2">
                                <span class="text-xs font-medium text-foreground">
                                    Rating
                                </span>
                                <span class="font-mono text-xs text-muted-foreground tabular-nums">
                                    {customForm.difficulty[0]}–{customForm.difficulty[1]}
                                </span>
                            </div>
                            <RangeSlider
                                bind:value={customForm.difficulty}
                                min={RATING_RANGE[0]}
                                max={RATING_RANGE[1]}
                                step={50}
                                label="Rating"
                            />
                        </div>
                    {/if}
                </div>
            </details>

            {#if !editPresetKey}
                <label class="flex flex-col gap-1.5">
                    <span class="text-xs font-medium text-foreground">Session name</span>
                    <Input
                        type="text"
                        maxlength={40}
                        placeholder="Optional for temporary practice"
                        bind:value={sessionNameDraft}
                        class="h-9 text-sm"
                    />
                </label>
            {/if}

            <div class="flex flex-col gap-2">
                <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums" role="status">
                    <span>
                        {#if countMatches}
                            {#if countingMatches}
                                Counting matching problems…
                            {:else if matchCount !== null}
                                {matchCount === 0
                                    ? "No matching problems"
                                    : matchCount === 1
                                      ? "1 matching problem"
                                      : `${matchCount.toLocaleString()} matching problems`}
                            {/if}
                        {/if}
                    </span>
                    {#if editSessionId != null || editPresetKey != null}
                        <span class="text-[11px] text-muted-foreground">
                            Applies to future draws only
                        </span>
                    {/if}
                </div>

                {#if duplicateTarget}
                    <p class="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                        These filters match
                        <strong class="font-semibold text-foreground">
                            {duplicateTarget.kind === "session"
                                ? duplicateTarget.session.name
                                : duplicateTarget.label}
                        </strong>.
                        You can open it with your place intact.
                    </p>
                {:else if nameCollision}
                    <p class="text-xs text-destructive">Choose another session name.</p>
                {/if}

                <div class="flex flex-wrap items-center justify-end gap-2 pt-1">
                    {#if editPresetKey}
                        {#if presetDiffersFromDefault}
                            <Button
                                variant="ghost"
                                size="sm"
                                class="gap-1.5 text-muted-foreground hover:text-foreground"
                                onclick={restorePresetDefaults}
                            >
                                <Icon name="restart_alt" fontsize={16} />
                                <span>Restore defaults</span>
                            </Button>
                        {/if}
                        <Button
                            variant="primary"
                            size="sm"
                            disabled={noMatches}
                            onclick={handleSavePreset}
                        >
                            Save changes
                        </Button>
                    {:else if duplicateTarget}
                        <Button
                            variant="primary"
                            size="sm"
                            onclick={() =>
                                duplicateTarget.kind === "session"
                                    ? handleChooseSession(duplicateTarget.session.id)
                                    : handleChoosePreset(duplicateTarget.presetKey)}
                        >
                            Open existing session
                        </Button>
                    {:else}
                        {#if editSessionId == null || editingSession?.isEphemeral}
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={noMatches}
                                onclick={() => handleSaveCustom("temporary")}
                            >
                                Practice once
                            </Button>
                        {/if}
                        <Button
                            variant="primary"
                            size="sm"
                            disabled={noMatches || nameCollision || !sessionNameDraft.trim()}
                            onclick={() => handleSaveCustom("persist")}
                        >
                            {editSessionId && !editingSession?.isEphemeral
                                ? "Save changes"
                                : "Save session"}
                        </Button>
                    {/if}
                </div>
            </div>

            <div class="flex items-center justify-between border-t border-border/60 pt-3">
                <Button
                    variant="ghost"
                    size="sm"
                    class="gap-1.5 text-muted-foreground hover:text-foreground"
                    onclick={() => {
                        view = "list";
                    }}
                >
                    <Icon name="arrow_back" fontsize={16} />
                    <span>Sessions</span>
                </Button>

                {#if editSessionId && !editPresetKey}
                    <Button
                        variant="ghost"
                        size="sm"
                        class="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        onclick={() => {
                            view = "confirmRemove";
                        }}
                    >
                        Remove session
                    </Button>
                {/if}
            </div>
        </div>
    {:else}
        <div class="flex flex-col gap-4">
            <p class="text-sm text-muted-foreground">
                Archiving hides this session from the switcher while keeping all entries intact. Deleting removes the session record while keeping submitted answers in History.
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
                <Button
                    variant="outline"
                    size="sm"
                    class="gap-1.5"
                    onclick={handleConfirmArchive}
                >
                    <Icon name="archive" fontsize={15} />
                    <span>Archive</span>
                </Button>
                <Button
                    variant="destructive"
                    size="sm"
                    class="gap-1.5"
                    onclick={handleConfirmDelete}
                >
                    <Icon name="delete" fontsize={15} />
                    <span>Delete</span>
                </Button>
            </div>
        </div>
    {/if}
</PracticeSheet>
