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
        PRACTICE_TRACKS,
        type SeriesOption,
    } from "#lib/practice/tracks.js";
    import {
        CUSTOM_TRACK_ID,
        findDuplicateTrack,
        resolveTrackSettings,
        validTrackCursor,
        type PracticeWorkspaceState,
        type WorkspaceTrack,
    } from "#lib/practice/workspace.js";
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

    type ModalView = "list" | "editor" | "confirmDelete";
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
        workspace,
        seriesOptions,
        supabase,
        loadSeriesDimensions,
        loadSeriesNumberLine,
        loadSeriesYearSpan,
        countMatches,
        historyAvailable = true,
        adaptiveAvailable = true,
        onSelectTrack,
        onSaveTrack,
        onRemoveTrack,
    }: {
        open?: boolean;
        anchorEl?: HTMLElement | null;
        workspace: PracticeWorkspaceState;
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
        onSelectTrack: (trackId: string) => void;
        onSaveTrack: (input: {
            mode: "temporary" | "persist";
            editTrackId: string | null;
            name: string;
            settings: PracticeSettings;
        }) => void;
        onRemoveTrack: (trackId: string) => void;
    } = $props();

    let view = $state<ModalView>("list");
    let editTrackId = $state<string | null>(null);
    let trackNameDraft = $state("");
    let customForm = $state<PracticeSettingsForm>(createPracticeSettingsForm());

    let matchCount = $state<number | null>(null);
    let countingMatches = $state(false);
    let countSeq = 0;

    let wasOpen = false;
    $effect(() => {
        if (open && !wasOpen) {
            view = "list";
            editTrackId = null;
            trackNameDraft = "";
            matchCount = null;
            countingMatches = false;
        }
        wasOpen = open;
    });

    let builtinTracks = $derived(
        workspace.tracks.filter(
            (t) =>
                t.kind === "builtin" &&
                resolveTrackSettings(t, seriesOptions) !== null,
        ),
    );

    let personalTracks = $derived(
        workspace.tracks.filter((t) => t.kind !== "builtin"),
    );

    let draftSettings = $derived(practiceSettingsFromForm(customForm));

    let duplicateTrack = $derived.by(() => {
        if (view !== "editor") return null;
        return findDuplicateTrack(workspace, draftSettings, seriesOptions, editTrackId);
    });

    let isDuplicateBlocking = $derived(
        Boolean(
            duplicateTrack &&
                !(
                    duplicateTrack.id === CUSTOM_TRACK_ID &&
                    editTrackId == null &&
                    trackNameDraft.trim().length > 0
                ),
        ),
    );

    let nameCollision = $derived.by(() => {
        const trimmed = trackNameDraft.trim().toLowerCase();
        if (!trimmed) return false;
        return workspace.tracks.some(
            (t) => t.id !== editTrackId && t.name.trim().toLowerCase() === trimmed,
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

    function trackSubtitle(track: WorkspaceTrack): string {
        const cursor = validTrackCursor(workspace, track.id, seriesOptions);
        if (cursor) {
            const isHere =
                track.id === workspace.activeTrackId &&
                workspace.currentAttemptId === cursor.id &&
                !workspace.pass;
            return `${isHere ? "Here" : "Resume"} · ${cursor.sourceLabel}`;
        }
        if (track.kind === "builtin") {
            return PRACTICE_TRACKS.find((t) => t.id === track.id)?.description ?? "";
        }
        return track.kind === "custom" ? "Temporary custom selection" : "Saved track";
    }

    function openEditor(track: WorkspaceTrack | null) {
        if (track) {
            editTrackId = track.id;
            trackNameDraft = track.kind === "saved" ? track.name : "";
            const base =
                resolveTrackSettings(track, seriesOptions) ?? defaultPracticeSettings();
            const nextForm = untrack(() => createPracticeSettingsForm(base));
            nextForm.problemIds = null;
            customForm = nextForm;
        } else {
            editTrackId = null;
            trackNameDraft = "";
            // Seed with a clean, non-colliding filter so Save track and Practice once
            // are immediately available (instead of auto-colliding with AIME 10+).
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

    function handleChooseTrack(trackId: string) {
        open = false;
        onSelectTrack(trackId);
    }

    function handleSave(mode: "temporary" | "persist") {
        open = false;
        onSaveTrack({
            mode,
            editTrackId,
            name: trackNameDraft.trim(),
            settings: draftSettings,
        });
    }

    function handleConfirmDelete() {
        if (!editTrackId) return;
        const targetId = editTrackId;
        open = false;
        onRemoveTrack(targetId);
    }

    let modalTitle = $derived(
        view === "list"
            ? "Practice tracks"
            : view === "confirmDelete"
              ? "Remove this track?"
              : editTrackId
                ? "Edit track"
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
    widthPx={view === "editor" ? 456 : 368}
>
    {#if view === "list"}
        <div class="flex flex-col">
            <section class="flex flex-col gap-1" aria-label="Recommended tracks">
                {#each builtinTracks as track (track.id)}
                    {@const isActive = workspace.activeTrackId === track.id && !workspace.pass}
                    <button
                        type="button"
                        onclick={() => handleChooseTrack(track.id)}
                        class={cn(
                            "flex min-h-13 md:min-h-0 w-full items-center justify-between gap-3 rounded-xl md:rounded-lg px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                            isActive
                                ? "bg-primary text-primary-foreground"
                                : "text-foreground hover:bg-muted/70",
                        )}
                    >
                        <div class="min-w-0 flex-1">
                            <div class="text-[15px] md:text-sm font-medium">{track.name}</div>
                            <p
                                class={cn(
                                    "truncate text-[13px] md:text-xs",
                                    isActive
                                        ? "text-primary-foreground/80"
                                        : "text-muted-foreground",
                                )}
                            >
                                {trackSubtitle(track)}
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
                {/each}
            </section>

            <div class="my-3 border-t border-border/60"></div>

            <section class="mb-3 flex flex-col gap-1" aria-label="My tracks">
                <div class="flex items-center justify-between px-2 pb-1">
                    <h3 class="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                        My tracks
                    </h3>
                    <button
                        type="button"
                        onclick={() => openEditor(null)}
                        aria-label="New track"
                        title="New track"
                        class="inline-flex min-h-9 md:min-h-0 items-center gap-1 rounded-md px-2.5 md:px-1.5 py-1 md:py-0.5 text-sm md:text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                        <Icon name="add" fontsize={16} aria-hidden="true" />
                        <span>New</span>
                    </button>
                </div>
                {#if personalTracks.length === 0}
                    <p class="px-2 py-1 text-xs text-muted-foreground">
                        Save a custom filter to reuse it here with its own resume point.
                    </p>
                {:else}
                    {#each personalTracks as track (track.id)}
                        {@const isActive = workspace.activeTrackId === track.id && !workspace.pass}
                        <div class="flex items-center gap-1">
                            <button
                                type="button"
                                onclick={() => handleChooseTrack(track.id)}
                                class={cn(
                                    "flex min-h-13 md:min-h-0 min-w-0 flex-1 items-center justify-between gap-3 rounded-xl md:rounded-lg px-3.5 md:px-3 py-2.5 md:py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                    isActive
                                        ? "bg-primary text-primary-foreground"
                                        : "text-foreground hover:bg-muted/70",
                                )}
                            >
                                <div class="min-w-0 flex-1">
                                    <div class="truncate text-[15px] md:text-sm font-medium">{track.name}</div>
                                    <p
                                        class={cn(
                                            "truncate text-[13px] md:text-xs",
                                            isActive
                                                ? "text-primary-foreground/80"
                                                : "text-muted-foreground",
                                        )}
                                    >
                                        {trackSubtitle(track)}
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
                                aria-label={`Edit ${track.name}`}
                                title="Edit track"
                                onclick={() => openEditor(track)}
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
                onclick={() => openEditor(null)}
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

            <label class="flex flex-col gap-1.5">
                <span class="text-xs font-medium text-foreground">Track name</span>
                <Input
                    type="text"
                    maxlength={40}
                    placeholder="Optional for temporary practice"
                    bind:value={trackNameDraft}
                    class="h-9 text-sm"
                />
            </label>

            <div class="flex flex-col gap-2">
                <div class="text-xs text-muted-foreground tabular-nums" role="status">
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
                </div>

                {#if isDuplicateBlocking && duplicateTrack}
                    <p class="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                        These filters match <strong class="font-semibold text-foreground">{duplicateTrack.name}</strong>.
                        You can open it with your place intact.
                    </p>
                {:else if nameCollision}
                    <p class="text-xs text-destructive">Choose another track name.</p>
                {/if}

                <div class="flex flex-wrap items-center justify-end gap-2 pt-1">
                    {#if isDuplicateBlocking && duplicateTrack}
                        <Button
                            variant="primary"
                            size="sm"
                            onclick={() => handleChooseTrack(duplicateTrack.id)}
                        >
                            Open existing track
                        </Button>
                    {:else}
                        {#if editTrackId == null || editTrackId === CUSTOM_TRACK_ID}
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={noMatches}
                                onclick={() => handleSave("temporary")}
                            >
                                Practice once
                            </Button>
                        {/if}
                        <Button
                            variant="primary"
                            size="sm"
                            disabled={noMatches || nameCollision || !trackNameDraft.trim()}
                            onclick={() => handleSave("persist")}
                        >
                            {editTrackId && editTrackId !== CUSTOM_TRACK_ID
                                ? "Save changes"
                                : "Save track"}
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
                    <span>Tracks</span>
                </Button>

                {#if editTrackId}
                    <Button
                        variant="ghost"
                        size="sm"
                        class="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        onclick={() => {
                            view = "confirmDelete";
                        }}
                    >
                        Remove track
                    </Button>
                {/if}
            </div>
        </div>
    {:else}
        <div class="flex flex-col gap-4">
            <p class="text-sm text-muted-foreground">
                Only the selection is removed. Your work and bookmarks stay intact in Recent.
            </p>
            <div class="flex items-center justify-end gap-2">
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
                    variant="primary"
                    size="sm"
                    onclick={handleConfirmDelete}
                >
                    Remove track
                </Button>
            </div>
        </div>
    {/if}
</PracticeSheet>
