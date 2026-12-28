<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Modal } from "#lib/components/modal/index.js";
    import { RangeSlider } from "#lib/components/range-slider/index.js";
    import { Switch } from "#lib/components/toggle/index.js";
    import {
        buildPresetSettings,
        getPresetInfo,
        identifyPreset,
        selectionKey,
        type BuiltInPresetId,
        type SeriesOption,
    } from "#lib/practice/presets.js";
    import {
        findDuplicateSession,
        type PracticeSessionModel,
        type PracticeStoreState,
    } from "#lib/practice/session-model.js";
    import type { SeriesDimensionRow, SeriesYearSpan } from "#lib/series-review.js";
    import { ADAPTIVE_RANGE_BOUNDS, MAX_HISTORY_COUNT, RATING_RANGE, type PracticeSettings } from "#lib/trainer.js";
    import {
        DIFFICULTY_SCALE_MAX,
        DIFFICULTY_SCALE_MIN,
        DIFFICULTY_SCALE_STEP,
        difficultyAnchorLabel,
        difficultyRangeToElo,
        eloRangeToDifficulty,
        formatDifficultyLevel,
        formatDifficultyRange,
    } from "#lib/difficulty-scale.js";
    import { cn } from "#lib/utils.js";
    import Track from "./Track.svelte";
    import { practiceSettingsFromForm, type PracticeSettingsForm } from "./practice-settings";
    import { formatAdaptiveSpread, formatDifficultyRequirementsSummary } from "./session-meta";

    type HistoryPreset = "unseen" | "missed" | "attempted" | "any";

    const HISTORY_PRESETS: readonly { id: HistoryPreset; label: string }[] = [
        { id: "unseen", label: "Unseen" },
        { id: "missed", label: "Missed" },
        { id: "attempted", label: "Attempted" },
        { id: "any", label: "Any" },
    ];

    let {
        open = $bindable(false),
        showBack = false,
        storeState,
        seriesOptions,
        supabase,
        loadSeriesDimensions,
        loadSeriesNumberLine,
        loadSeriesYearSpan,
        countMatches,
        historyAvailable = true,
        adaptiveAvailable = true,
        editPresetKey = null,
        editSessionId = null,
        sessionNameDraft = $bindable(""),
        customForm = $bindable(),
        onRestorePresetDefaults,
        onSavePreset,
        onSaveCustom,
        onOpenDuplicatePreset,
        onOpenDuplicateSession,
        onBackToList,
        onRequestRemove,
    }: {
        open?: boolean;
        showBack?: boolean;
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
        editPresetKey?: BuiltInPresetId | null;
        editSessionId?: string | null;
        sessionNameDraft?: string;
        customForm: PracticeSettingsForm;
        onRestorePresetDefaults: () => void;
        onSavePreset: (settings: PracticeSettings) => void;
        onSaveCustom: (mode: "temporary" | "persist", settings: PracticeSettings) => void;
        onOpenDuplicatePreset: (presetKey: BuiltInPresetId) => void;
        onOpenDuplicateSession: (sessionId: string) => void;
        onBackToList: () => void;
        onRequestRemove: () => void;
    } = $props();

    let matchCount = $state<number | null>(null);
    let countingMatches = $state(false);
    let countSeq = 0;

    let editingSession = $derived(
        editSessionId ? (storeState.sessions.find((s) => s.id === editSessionId) ?? null) : null,
    );

    let isEphemeralEdit = $derived(Boolean(editSessionId && editingSession?.isEphemeral));
    let hasName = $derived(sessionNameDraft.trim().length > 0);

    let editorTitle = $derived(
        editPresetKey ? getPresetInfo(editPresetKey).label : editSessionId ? "Edit session" : "New session",
    );

    let draftSettings = $derived(practiceSettingsFromForm(customForm));

    let presetDiffersFromDefault = $derived.by(() => {
        if (!editPresetKey) return false;
        const base = buildPresetSettings(editPresetKey, seriesOptions);
        if (!base) return false;
        return selectionKey(draftSettings) !== selectionKey(base);
    });

    let duplicateTarget = $derived.by(
        ():
            | { kind: "session"; session: PracticeSessionModel }
            | { kind: "preset"; presetKey: BuiltInPresetId; label: string }
            | null => {
            if (!open || editPresetKey != null) return null;
            const existingSession = findDuplicateSession(storeState.sessions, draftSettings, editSessionId);
            if (existingSession) {
                if (
                    existingSession.id === editSessionId ||
                    (existingSession.isEphemeral && editSessionId == null && hasName)
                ) {
                    return null;
                }
                return { kind: "session", session: existingSession };
            }
            const matchedPreset = identifyPreset(draftSettings, seriesOptions);
            if (matchedPreset && !(editSessionId == null && hasName)) {
                return {
                    kind: "preset",
                    presetKey: matchedPreset,
                    label: getPresetInfo(matchedPreset).label,
                };
            }
            return null;
        },
    );

    let nameCollision = $derived.by(() => {
        if (editPresetKey != null) return false;
        const trimmed = sessionNameDraft.trim().toLowerCase();
        if (!trimmed) return false;
        return storeState.sessions.some(
            (s) => s.status === "active" && s.id !== editSessionId && s.name.trim().toLowerCase() === trimmed,
        );
    });

    $effect(() => {
        if (!open || !countMatches) {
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

    let noMatches = $derived(countMatches != null && !countingMatches && matchCount === 0);

    let manualDifficultyRange = $derived(eloRangeToDifficulty(customForm.difficulty));

    function difficultyBandAnchor(range: readonly [number, number]): string {
        if (range[0] <= DIFFICULTY_SCALE_MIN && range[1] >= DIFFICULTY_SCALE_MAX) {
            return "All levels";
        }
        const loLabel = difficultyAnchorLabel(range[0]);
        const hiLabel = difficultyAnchorLabel(range[1]);
        if (!loLabel && !hiLabel) return "";
        if (loLabel === hiLabel) return loLabel;
        return `${loLabel} → ${hiLabel}`;
    }

    let manualDifficultyAnchor = $derived(difficultyBandAnchor(manualDifficultyRange));

    let difficultySummary = $derived(formatDifficultyRequirementsSummary(customForm, adaptiveAvailable));

    function updateManualDifficultyFromScale(next: [number, number]) {
        const [loElo, hiElo] = difficultyRangeToElo(next);
        customForm.difficulty = [next[0] <= DIFFICULTY_SCALE_MIN ? RATING_RANGE[0] : loElo, hiElo];
    }
</script>

{#snippet backLeading()}
    <Button
        variant="ghost"
        size="icon-sm"
        class="-ml-1.5 shrink-0 text-muted-foreground hover:text-foreground"
        onclick={onBackToList}
        aria-label="Back to practice sessions"
        title="Back"
    >
        <Icon name="arrow_back" fontsize={18} />
    </Button>
{/snippet}

{#snippet editorFooter()}
    <div class="flex w-full items-center justify-between gap-3">
        <div class="flex min-w-0 items-center gap-2">
            {#if editSessionId && !editPresetKey}
                <Button
                    variant="ghost"
                    size="icon-sm"
                    class="-ml-1 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    onclick={onRequestRemove}
                    aria-label="Remove session"
                    title="Remove session"
                >
                    <Icon name="delete" fontsize={17} />
                </Button>
                <span class="h-3.5 w-px shrink-0 bg-border/60" aria-hidden="true"></span>
            {/if}
            <span
                class={cn(
                    "truncate text-xs tabular-nums",
                    noMatches ? "font-medium text-destructive" : "text-muted-foreground",
                )}
                role="status"
            >
                {#if countMatches}
                    {#if countingMatches}
                        Counting…
                    {:else if matchCount !== null}
                        {matchCount === 0
                            ? "No matches"
                            : matchCount === 1
                              ? "1 problem"
                              : `${matchCount.toLocaleString()} problems`}
                    {/if}
                {/if}
            </span>
        </div>

        <div class="flex shrink-0 items-center gap-2">
            {#if editPresetKey}
                {#if presetDiffersFromDefault}
                    <Button
                        variant="ghost"
                        size="sm"
                        class="text-muted-foreground hover:text-foreground"
                        onclick={onRestorePresetDefaults}
                    >
                        Reset
                    </Button>
                {/if}
                <Button variant="primary" size="sm" disabled={noMatches} onclick={() => onSavePreset(draftSettings)}>
                    Save
                </Button>
            {:else if duplicateTarget}
                <Button
                    variant="primary"
                    size="sm"
                    onclick={() =>
                        duplicateTarget.kind === "session"
                            ? onOpenDuplicateSession(duplicateTarget.session.id)
                            : onOpenDuplicatePreset(duplicateTarget.presetKey)}
                >
                    Open {duplicateTarget.kind === "session" ? duplicateTarget.session.name : duplicateTarget.label}
                </Button>
            {:else if editSessionId == null}
                <Button
                    variant="primary"
                    size="sm"
                    disabled={noMatches || nameCollision}
                    onclick={() => onSaveCustom(hasName ? "persist" : "temporary", draftSettings)}
                >
                    {hasName ? "Save" : "Start"}
                </Button>
            {:else if isEphemeralEdit}
                {#if hasName}
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={noMatches}
                        onclick={() => onSaveCustom("temporary", draftSettings)}
                    >
                        Apply
                    </Button>
                    <Button
                        variant="primary"
                        size="sm"
                        disabled={noMatches || nameCollision}
                        onclick={() => onSaveCustom("persist", draftSettings)}
                    >
                        Save
                    </Button>
                {:else}
                    <Button
                        variant="primary"
                        size="sm"
                        disabled={noMatches}
                        onclick={() => onSaveCustom("temporary", draftSettings)}
                    >
                        Apply
                    </Button>
                {/if}
            {:else}
                <Button
                    variant="primary"
                    size="sm"
                    disabled={noMatches || nameCollision || !hasName}
                    onclick={() => onSaveCustom("persist", draftSettings)}
                >
                    Save
                </Button>
            {/if}
        </div>
    </div>
{/snippet}

<Modal
    bind:open
    title={editorTitle}
    size="md"
    class="max-w-[34rem]"
    leading={showBack ? backLeading : undefined}
    footer={editorFooter}
>
    <div class="flex flex-col gap-4">
        {#if !editPresetKey}
            <label class="flex flex-col gap-1.5">
                <span class="text-xs font-medium text-muted-foreground">Name</span>
                <Input
                    type="text"
                    maxlength={40}
                    placeholder={editSessionId == null || isEphemeralEdit ? "Untitled (temporary)" : "Session name"}
                    aria-invalid={nameCollision || undefined}
                    bind:value={sessionNameDraft}
                    class="h-9 text-sm"
                />
                {#if nameCollision}
                    <p class="text-xs text-destructive">Name already in use.</p>
                {/if}
            </label>
        {/if}

        <Track
            bind:value={customForm}
            bind:tags={customForm.tags}
            bind:tagMatch={customForm.tagMatch}
            showTags
            {seriesOptions}
            {supabase}
            {loadSeriesDimensions}
            {loadSeriesNumberLine}
            {loadSeriesYearSpan}
        />

        {#if historyAvailable}
            <div class="flex flex-col gap-1.5">
                <span class="text-xs font-medium text-muted-foreground">History</span>
                <div
                    class="grid grid-cols-4 gap-0.5 rounded-lg bg-surface-container-low/80 p-0.5 border border-border/50"
                    role="group"
                    aria-label="Problem history filter"
                >
                    {#each HISTORY_PRESETS as preset (preset.id)}
                        {const isPresetActive = $derived(currentHistoryPreset === preset.id)}
                        <button
                            type="button"
                            aria-pressed={isPresetActive}
                            onclick={() => applyHistoryPreset(preset.id)}
                            class={cn(
                                "rounded-md px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                isPresetActive
                                    ? "bg-primary-soft text-primary-soft-foreground shadow-2xs"
                                    : "text-muted-foreground hover:text-foreground",
                            )}
                        >
                            {preset.label}
                        </button>
                    {/each}
                </div>
            </div>
        {/if}

        <details class="group rounded-lg border border-border/50 bg-surface-container-low/30 px-3 py-2">
            <summary
                class="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"
            >
                <span class="shrink-0">Difficulty &amp; options</span>
                <span class="flex min-w-0 items-center gap-1 text-xs font-normal text-foreground/80">
                    <span class="truncate">{difficultySummary}</span>
                    <Icon
                        name="keyboard_arrow_down"
                        fontsize={16}
                        class="shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                        aria-hidden="true"
                    />
                </span>
            </summary>
            <div class="mt-2.5 flex flex-col gap-3 border-t border-border/40 pt-3">
                {#if adaptiveAvailable}
                    <div class="flex items-center justify-between gap-3">
                        <span class="text-xs text-foreground">Adaptive difficulty</span>
                        <Switch size="sm" bind:checked={customForm.adaptive} aria-label="Adaptive difficulty" />
                    </div>
                {/if}

                {#if adaptiveAvailable && customForm.adaptive}
                    <div class="flex flex-col gap-2">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs text-muted-foreground">Adaptive spread</span>
                            <span class="font-mono text-xs text-muted-foreground tabular-nums">
                                {formatAdaptiveSpread(customForm.adaptiveRange)}
                            </span>
                        </div>
                        <RangeSlider
                            single
                            bind:singleValue={customForm.adaptiveRange}
                            min={ADAPTIVE_RANGE_BOUNDS[0]}
                            max={ADAPTIVE_RANGE_BOUNDS[1]}
                            step={50}
                            showBounds={false}
                            formatValue={formatAdaptiveSpread}
                            label="Adaptive difficulty range"
                        />
                    </div>
                {:else}
                    <div class="flex flex-col gap-2">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs text-muted-foreground">Difficulty</span>
                            <span class="font-mono text-xs text-muted-foreground tabular-nums">
                                {formatDifficultyRange(manualDifficultyRange)}
                            </span>
                        </div>
                        <RangeSlider
                            bind:value={() => manualDifficultyRange, updateManualDifficultyFromScale}
                            min={DIFFICULTY_SCALE_MIN}
                            max={DIFFICULTY_SCALE_MAX}
                            step={DIFFICULTY_SCALE_STEP}
                            showBounds={false}
                            formatValue={(v) => formatDifficultyLevel(v)}
                            label="Difficulty"
                        />
                        {#if manualDifficultyAnchor}
                            <p class="text-[11px] text-muted-foreground">{manualDifficultyAnchor}</p>
                        {/if}
                    </div>
                {/if}

                <div class="flex items-center justify-between gap-3 border-t border-border/40 pt-2.5">
                    <span class="text-xs text-foreground">Worked solutions only</span>
                    <Switch
                        size="sm"
                        checked={customForm.solutionAvailability === "on"}
                        aria-label="Worked solutions only"
                        onclick={() => {
                            customForm.solutionAvailability =
                                customForm.solutionAvailability === "on" ? "neutral" : "on";
                        }}
                    />
                </div>

                <div class="flex items-center justify-between gap-3">
                    <span class="text-xs text-foreground">Verified only</span>
                    <Switch size="sm" bind:checked={customForm.verifiedOnly} aria-label="Verified only" />
                </div>
            </div>
        </details>

        {#if duplicateTarget}
            <p class="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                Matches existing
                <strong class="font-medium text-foreground">
                    {duplicateTarget.kind === "session" ? duplicateTarget.session.name : duplicateTarget.label}
                </strong>.
            </p>
        {/if}
    </div>
</Modal>
