<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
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
        ELO_PER_LEVEL,
        difficultyAnchorLabel,
        difficultyRangeToElo,
        eloRangeToDifficulty,
        formatDifficultyLevel,
        formatDifficultyRange,
    } from "#lib/difficulty-scale.js";
    import { cn } from "#lib/utils.js";
    import Track from "./Track.svelte";
    import { practiceSettingsFromForm, type PracticeSettingsForm } from "./practice-settings";

    type HistoryPreset = "unseen" | "missed" | "attempted" | "any";

    const HISTORY_PRESETS: readonly { id: HistoryPreset; label: string }[] = [
        { id: "unseen", label: "Unseen" },
        { id: "missed", label: "Missed" },
        { id: "attempted", label: "Attempted" },
        { id: "any", label: "Any" },
    ];

    let {
        active,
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
        active: boolean;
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
            if (!active || editPresetKey != null) return null;
            const existingSession = findDuplicateSession(storeState.sessions, draftSettings, editSessionId);
            if (existingSession) {
                if (
                    existingSession.id === editSessionId ||
                    (existingSession.isEphemeral && editSessionId == null && sessionNameDraft.trim().length > 0)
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
        if (!active || !countMatches) {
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

    function formatAdaptiveSpread(eloSpread: number): string {
        const levels = eloSpread / ELO_PER_LEVEL;
        const oneDecimal = Math.round(levels * 10) / 10;
        if (Math.abs(levels - oneDecimal) < 0.01) return `±${oneDecimal.toFixed(1)}`;
        return `±${levels.toFixed(2)}`;
    }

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

    let moreFiltersCustomized = $derived(
        customForm.solutionAvailability === "on" ||
            customForm.verifiedOnly ||
            (!customForm.adaptive &&
                (manualDifficultyRange[0] > DIFFICULTY_SCALE_MIN || manualDifficultyRange[1] < DIFFICULTY_SCALE_MAX)),
    );

    function updateManualDifficultyFromScale(next: [number, number]) {
        const [loElo, hiElo] = difficultyRangeToElo(next);
        customForm.difficulty = [next[0] <= DIFFICULTY_SCALE_MIN ? RATING_RANGE[0] : loElo, hiElo];
    }
</script>

<div class="flex flex-col gap-4">
    <section class="flex flex-col gap-3" aria-label="Source and concepts">
        <h3 class="text-xs font-semibold text-foreground">Source &amp; concepts</h3>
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
    </section>

    {#if historyAvailable}
        <section class="flex flex-col gap-2 pt-0.5" aria-label="History">
            <h3 class="text-xs font-semibold text-foreground">History</h3>
            <div class="grid grid-cols-4 gap-1.5" role="group" aria-label="Problem history filter">
                {#each HISTORY_PRESETS as preset (preset.id)}
                    {const isPresetActive = $derived(currentHistoryPreset === preset.id)}
                    <button
                        type="button"
                        aria-pressed={isPresetActive}
                        onclick={() => applyHistoryPreset(preset.id)}
                        class={cn(
                            "rounded-md border px-2 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                            isPresetActive
                                ? "border-primary/35 bg-primary-soft text-primary-soft-foreground"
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
            <span class="inline-flex items-center gap-1.5">
                <span>Difficulty &amp; requirements</span>
                {#if moreFiltersCustomized}
                    <span class="size-1.5 rounded-full bg-primary" aria-hidden="true"></span>
                {/if}
            </span>
            <Icon
                name="keyboard_arrow_down"
                fontsize={16}
                class="transition-transform group-open:rotate-180"
                aria-hidden="true"
            />
        </summary>
        <div class="mt-3 flex flex-col gap-3 border-t border-border/50 pt-3">
            <div class="flex items-center justify-between gap-3">
                <span class="text-xs font-medium text-foreground"> Require worked solutions </span>
                <Switch
                    size="sm"
                    checked={customForm.solutionAvailability === "on"}
                    aria-label="Require worked solutions"
                    onclick={() => {
                        customForm.solutionAvailability = customForm.solutionAvailability === "on" ? "neutral" : "on";
                    }}
                />
            </div>

            <div class="flex items-center justify-between gap-3">
                <span class="text-xs font-medium text-foreground"> Verified problems only </span>
                <Switch size="sm" bind:checked={customForm.verifiedOnly} aria-label="Verified problems only" />
            </div>

            {#if adaptiveAvailable}
                <div class="flex items-center justify-between gap-3">
                    <span class="text-xs font-medium text-foreground"> Adaptive difficulty </span>
                    <Switch size="sm" bind:checked={customForm.adaptive} aria-label="Adaptive difficulty" />
                </div>
            {/if}

            {#if adaptiveAvailable && customForm.adaptive}
                <div class="flex flex-col gap-2 pt-0.5">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-xs font-medium text-foreground">Adaptive range</span>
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
                <div class="flex flex-col gap-2 pt-0.5">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-xs font-medium text-foreground">Difficulty</span>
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

    <div
        class="sticky -bottom-3 -mx-4 mt-2 flex flex-col gap-2.5 border-t border-border/60 bg-surface-container-lowest/95 px-4 pt-3 pb-3 backdrop-blur-xs"
    >
        <div class="flex flex-col gap-2">
            <div
                class="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums"
                role="status"
            >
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
                    <span class="text-[11px] text-muted-foreground"> Applies to future draws only </span>
                {/if}
            </div>

            {#if duplicateTarget}
                <p class="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                    These filters match
                    <strong class="font-semibold text-foreground">
                        {duplicateTarget.kind === "session" ? duplicateTarget.session.name : duplicateTarget.label}
                    </strong>. You can open it with your place intact.
                </p>
            {:else if nameCollision}
                <p class="text-xs text-destructive">Choose another session name.</p>
            {/if}

            <div class="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                {#if editPresetKey}
                    {#if presetDiffersFromDefault}
                        <Button
                            variant="ghost"
                            size="sm"
                            class="gap-1.5 text-muted-foreground hover:text-foreground"
                            onclick={onRestorePresetDefaults}
                        >
                            <Icon name="restart_alt" fontsize={16} />
                            <span>Restore defaults</span>
                        </Button>
                    {/if}
                    <Button variant="primary" size="sm" disabled={noMatches} onclick={() => onSavePreset(draftSettings)}>
                        Save changes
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
                        Open existing session
                    </Button>
                {:else}
                    {#if editSessionId == null || editingSession?.isEphemeral}
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={noMatches}
                            onclick={() => onSaveCustom("temporary", draftSettings)}
                        >
                            Practice once
                        </Button>
                    {/if}
                    <Button
                        variant="primary"
                        size="sm"
                        disabled={noMatches || nameCollision || !sessionNameDraft.trim()}
                        onclick={() => onSaveCustom("persist", draftSettings)}
                    >
                        {editSessionId && !editingSession?.isEphemeral ? "Save changes" : "Save session"}
                    </Button>
                {/if}
            </div>
        </div>

        <div class="flex items-center justify-between border-t border-border/50 pt-2.5">
            <Button
                variant="ghost"
                size="sm"
                class="gap-1.5 text-muted-foreground hover:text-foreground"
                onclick={onBackToList}
            >
                <Icon name="arrow_back" fontsize={16} />
                <span>Sessions</span>
            </Button>

            {#if editSessionId && !editPresetKey}
                <Button
                    variant="ghost"
                    size="sm"
                    class="text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onclick={onRequestRemove}
                >
                    Remove session
                </Button>
            {/if}
        </div>
    </div>
</div>
