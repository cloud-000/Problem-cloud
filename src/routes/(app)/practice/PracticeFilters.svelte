<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import type { SeriesDimensionRow, SeriesYearSpan } from "#lib/series-review.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { RangeSlider } from "#lib/components/range-slider/index.js";
    import { Switch, TriStateSwitch } from "#lib/components/toggle/index.js";
    import { MAX_HISTORY_COUNT, ADAPTIVE_RANGE_BOUNDS, RATING_RANGE } from "#lib/trainer.js";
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
    import {
        CUSTOM_PACE_DEFAULT_SECONDS,
        CUSTOM_PACE_MAX_SECONDS,
        CUSTOM_PACE_MIN_SECONDS,
        formatPaceDuration,
        type TargetPaceMode,
    } from "#lib/pacing.js";
    import Track from "./Track.svelte";
    import {
        COUNTER_RANGE,
        TRIES_RANGE,
        attemptPreset,
        setAttemptPreset,
        commitAttemptBound,
        resetPracticeSettingsForm,
        type PracticeSettingsForm,
        type CounterKey,
    } from "./practice-settings";

    let {
        form = $bindable(),
        seriesOptions,
        supabase,
        loadSeriesDimensions,
        loadSeriesNumberLine,
        loadSeriesYearSpan,
        historyAvailable = true,
        adaptiveAvailable = true,
        historyUnavailableReason = "Sign in to use your saved problem history.",
        onFocusModeChange,
    }: {
        form: PracticeSettingsForm;
        seriesOptions: { value: string; label: string }[];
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
        historyAvailable?: boolean;
        adaptiveAvailable?: boolean;
        historyUnavailableReason?: string;
        onFocusModeChange?: (value: boolean) => void;
    } = $props();

    const attemptOptions = [
        { value: "any", label: "Any" },
        { value: "never", label: "Never attempted" },
        { value: "attempted", label: "At least once" },
        { value: "custom", label: "Custom range" },
    ];
    const windowOptions = [
        { value: "any", label: "Any time" },
        { value: "within", label: "Within the last" },
        { value: "outside", label: "No submission in the last" },
    ];
    const daysOptions = [1, 3, 7, 14, 30, 90].map((days) => ({
        value: String(days),
        label: `${days} ${days === 1 ? "day" : "days"}`,
    }));
    const counters: { key: CounterKey; label: string }[] = [
        { key: "correct", label: "Times correct" },
        { key: "skipped", label: "Times skipped" },
        { key: "seen", label: "Logged submissions (including skips)" },
    ];
    const preset = $derived(attemptPreset(form));
    let attemptDrafts = $state<[string | null, string | null]>([null, null]);
    let attemptErrors = $state<[string | null, string | null]>([null, null]);
    const moreHistoryActive = $derived(
        form.lastOutcome !== "any" ||
            counters.some(({ key }) => form.counterEnabled[key]) ||
            form.historyOrder !== "random",
    );
    const sectionClass = "flex flex-col gap-4 border-t border-border/30 pt-4";
    const labelClass = "text-xs font-medium text-muted-foreground";

    const manualDifficultyRange = $derived(eloRangeToDifficulty(form.difficulty));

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

    const manualDifficultyAnchor = $derived(difficultyBandAnchor(manualDifficultyRange));

    function updateManualDifficultyFromScale(next: [number, number]) {
        const [loElo, hiElo] = difficultyRangeToElo(next);
        form.difficulty = [next[0] <= DIFFICULTY_SCALE_MIN ? RATING_RANGE[0] : loElo, hiElo];
    }

    function attemptText(index: 0 | 1): string {
        if (attemptDrafts[index] != null) return attemptDrafts[index];
        const value = form.counterRanges.reviewed[index];
        return index === 1 && value === MAX_HISTORY_COUNT ? "" : String(value);
    }
    function editAttemptBound(index: 0 | 1, text: string) {
        attemptDrafts[index] = text;
        attemptErrors[index] = null;
    }
    function finishAttemptBound(index: 0 | 1) {
        attemptErrors[index] = commitAttemptBound(form, index, attemptText(index));
        attemptDrafts[index] = null;
    }
    function changeAttemptPreset(value: string) {
        attemptDrafts = [null, null];
        attemptErrors = [null, null];
        setAttemptPreset(form, value);
    }
    function changeWindow(value: string) {
        if (value === "any") form.lastSubmissionDays = null;
        else {
            form.lastSubmissionWindow = value as "within" | "outside";
            form.lastSubmissionDays ??= 7;
        }
    }
    const paceModeOptions = [
        { value: "auto", label: "Auto (contest band)" },
        { value: "custom", label: "Custom target" },
        { value: "off", label: "Off" },
    ];
    function changeTargetPaceMode(value: string) {
        const mode = value as TargetPaceMode;
        form.targetPaceMode = mode;
        if (mode === "custom" && form.targetPaceSeconds == null) {
            form.targetPaceSeconds = CUSTOM_PACE_DEFAULT_SECONDS;
        }
    }
    function toggleTimedPractice() {
        form.perProblemSeconds = form.perProblemSeconds == null ? 600 : null;
    }
    function toggleFocusMode() {
        form.focusMode = !form.focusMode;
        onFocusModeChange?.(form.focusMode);
    }
    function resetSettings() {
        attemptDrafts = [null, null];
        attemptErrors = [null, null];
        resetPracticeSettingsForm(form);
        onFocusModeChange?.(form.focusMode);
    }
</script>

<section class="flex flex-col gap-3" aria-label="Scope">
    <h3 class="text-sm font-semibold">Scope</h3>
    <Track
        bind:value={form}
        bind:tags={form.tags}
        bind:tagMatch={form.tagMatch}
        showTags
        {seriesOptions}
        {supabase}
        {loadSeriesDimensions}
        {loadSeriesNumberLine}
        {loadSeriesYearSpan}
    />
</section>

<section class={sectionClass} aria-label="Your history">
    <h3 class="text-sm font-semibold">Your history</h3>
    {#if !historyAvailable}
        <p class="text-xs text-muted-foreground">{historyUnavailableReason}</p>
    {/if}
    <fieldset disabled={!historyAvailable} class="flex min-w-0 flex-col gap-4 disabled:opacity-50">
        <div class="flex flex-col gap-2">
            <span class={labelClass}>Previous attempts</span>
            <Select
                options={attemptOptions}
                value={preset}
                onchange={changeAttemptPreset}
                aria-label="Previous attempts"
                disabled={!historyAvailable}
            />
            {#if preset === "custom"}
                <div class="grid grid-cols-2 gap-3">
                    <label class="flex min-w-0 flex-col gap-1.5">
                        <span class={labelClass}>Minimum</span>
                        <Input
                            type="text"
                            inputmode="numeric"
                            bind:value={() => attemptText(0), (value) => editAttemptBound(0, value)}
                            onblur={() => finishAttemptBound(0)}
                            aria-invalid={attemptErrors[0] != null}
                            disabled={!historyAvailable}
                        />
                        {#if attemptErrors[0]}<span class="text-xs text-destructive" role="alert"
                                >{attemptErrors[0]}</span
                            >{/if}
                    </label>
                    <label class="flex min-w-0 flex-col gap-1.5">
                        <span class={labelClass}>Maximum</span>
                        <Input
                            type="text"
                            inputmode="numeric"
                            placeholder="Any"
                            bind:value={() => attemptText(1), (value) => editAttemptBound(1, value)}
                            onblur={() => finishAttemptBound(1)}
                            aria-invalid={attemptErrors[1] != null}
                            disabled={!historyAvailable}
                        />
                        {#if attemptErrors[1]}<span class="text-xs text-destructive" role="alert"
                                >{attemptErrors[1]}</span
                            >{/if}
                    </label>
                </div>
            {/if}
        </div>
        <div class="flex flex-col gap-2">
            <span class={labelClass}>Last submission</span>
            <Select
                options={windowOptions}
                value={form.lastSubmissionDays == null ? "any" : form.lastSubmissionWindow}
                onchange={changeWindow}
                aria-label="Last submission window"
                disabled={!historyAvailable}
            />
            {#if form.lastSubmissionDays != null}
                <Select
                    options={daysOptions}
                    value={String(form.lastSubmissionDays)}
                    onchange={(value) => (form.lastSubmissionDays = Number(value))}
                    aria-label="Submission window days"
                    disabled={!historyAvailable}
                />
            {/if}
        </div>
        <details class="group flex flex-col gap-3">
            <summary
                class="flex cursor-pointer list-none items-center justify-between gap-3 text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"
            >
                <span>More history filters{moreHistoryActive ? " · Active" : ""}</span>
                <Icon
                    name="keyboard_arrow_down"
                    class="size-[1em] transition-transform group-open:rotate-180"
                    aria-hidden="true"
                />
            </summary>
            <div class="mt-4 flex flex-col gap-4">
                <div class="flex flex-col gap-2">
                    <span class={labelClass}>Last graded result</span>
                    <Select
                        options={[
                            { value: "any", label: "Any" },
                            { value: "correct", label: "Correct" },
                            { value: "incorrect", label: "Incorrect" },
                        ]}
                        value={form.lastOutcome}
                        onchange={(value) => (form.lastOutcome = value as PracticeSettingsForm["lastOutcome"])}
                        aria-label="Last graded result"
                        disabled={!historyAvailable}
                    />
                </div>
                {#each counters as counter (counter.key)}
                    <div class="flex flex-col gap-1.5">
                        <div class="flex items-center justify-between gap-2">
                            <span class={labelClass}>{counter.label}</span>
                            <div class="flex shrink-0 items-center gap-2">
                                {#if form.counterEnabled[counter.key]}
                                    <span class="font-mono text-xs text-muted-foreground tabular-nums">
                                        {form.counterRanges[counter.key][0] === form.counterRanges[counter.key][1]
                                            ? form.counterRanges[counter.key][0]
                                            : form.counterRanges[counter.key].join("–")}
                                    </span>
                                {/if}
                                <Switch
                                    size="sm"
                                    checked={form.counterEnabled[counter.key]}
                                    onclick={() =>
                                        (form.counterEnabled[counter.key] = !form.counterEnabled[counter.key])}
                                    disabled={!historyAvailable}
                                    aria-label={`Filter ${counter.label}`}
                                />
                            </div>
                        </div>
                        {#if form.counterEnabled[counter.key]}
                            <RangeSlider
                                bind:value={form.counterRanges[counter.key]}
                                min={0}
                                max={Math.max(COUNTER_RANGE[1], form.counterRanges[counter.key][1])}
                                step={1}
                                showBounds={false}
                                label={counter.label}
                                disabled={!historyAvailable}
                            />
                        {/if}
                    </div>
                {/each}
                <div class="flex flex-col gap-2">
                    <span class={labelClass}>Order</span>
                    <Select
                        options={[
                            { value: "random", label: "Random" },
                            { value: "oldest", label: "Least recent submission first" },
                        ]}
                        value={form.historyOrder}
                        onchange={(value) => (form.historyOrder = value as PracticeSettingsForm["historyOrder"])}
                        aria-label="Problem order"
                        disabled={!historyAvailable}
                    />
                </div>
            </div>
        </details>
    </fieldset>
</section>

<details class={`group ${sectionClass}`}>
    <summary
        class="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold [&::-webkit-details-marker]:hidden"
    >
        <span>Session options</span>
        <Icon
            name="keyboard_arrow_down"
            class="size-[1em] transition-transform group-open:rotate-180"
            aria-hidden="true"
        />
    </summary>
    <div class="mt-4 flex flex-col gap-5">
        <section class="flex flex-col gap-3" aria-label="Difficulty">
            <h4 class="text-xs font-semibold">Difficulty</h4>
            <div class="flex items-center justify-between gap-3">
                <span class={labelClass}>Adaptive difficulty</span>
                <Switch
                    checked={adaptiveAvailable && form.adaptive}
                    onclick={() => (form.adaptive = !form.adaptive)}
                    size="sm"
                    disabled={!adaptiveAvailable}
                    aria-label="Adaptive difficulty"
                />
            </div>
            {#if form.adaptive && adaptiveAvailable}
                <div class="flex flex-col gap-1.5">
                    <div class="flex items-center justify-between gap-2">
                        <span class={labelClass}>Adaptive range</span>
                        <span class="font-mono text-xs text-muted-foreground tabular-nums">
                            {formatAdaptiveSpread(form.adaptiveRange)}
                        </span>
                    </div>
                    <RangeSlider
                        single
                        bind:singleValue={form.adaptiveRange}
                        min={ADAPTIVE_RANGE_BOUNDS[0]}
                        max={ADAPTIVE_RANGE_BOUNDS[1]}
                        step={50}
                        showBounds={false}
                        formatValue={formatAdaptiveSpread}
                        label="Adaptive difficulty range"
                    />
                </div>
            {:else}
                <div class="flex flex-col gap-1.5">
                    <div class="flex items-center justify-between gap-2">
                        <span class={labelClass}>Difficulty</span>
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
                        disabled={!adaptiveAvailable}
                    />
                    {#if manualDifficultyAnchor}
                        <span class="text-[11px] text-muted-foreground">{manualDifficultyAnchor}</span>
                    {/if}
                </div>
            {/if}
        </section>
        <section class="flex flex-col gap-3 border-t border-border/30 pt-4" aria-label="Problem requirements">
            <h4 class="text-xs font-semibold">Problem requirements</h4>
            <div class="flex items-center justify-between gap-3">
                <span class={labelClass}>Verified only</span><Switch
                    bind:checked={form.verifiedOnly}
                    size="sm"
                    aria-label="Verified only"
                />
            </div>
            <div class="flex items-center justify-between gap-3">
                <span class={labelClass}>Computational</span><TriStateSwitch
                    bind:value={form.computational}
                    size="sm"
                    aria-label="Computational"
                />
            </div>
            <div class="flex items-center justify-between gap-3">
                <span class={labelClass}>Reference answer</span><TriStateSwitch
                    bind:value={form.answerAvailability}
                    size="sm"
                    aria-label="Reference answer"
                />
            </div>
            <div class="flex items-center justify-between gap-3">
                <span class={labelClass}>Solution availability</span><TriStateSwitch
                    bind:value={form.solutionAvailability}
                    size="sm"
                    aria-label="Solution availability"
                />
            </div>
        </section>
        <section class="flex flex-col gap-3 border-t border-border/30 pt-4" aria-label="Timing and behavior">
            <h4 class="text-xs font-semibold">Timing and behavior</h4>
            <div class="flex flex-col gap-1.5">
                <div class="flex items-center justify-between gap-2">
                    <span class={labelClass}>Tries per problem</span>
                    <span class="font-mono text-xs text-muted-foreground tabular-nums">
                        {form.triesPerProblem}
                    </span>
                </div>
                <RangeSlider
                    single
                    bind:singleValue={form.triesPerProblem}
                    min={TRIES_RANGE[0]}
                    max={TRIES_RANGE[1]}
                    step={1}
                    showBounds={false}
                    label="Tries per problem"
                />
            </div>
            <div class="flex flex-col gap-2">
                <span class={labelClass}>Target pace</span>
                <Select
                    options={paceModeOptions}
                    value={form.targetPaceMode}
                    onchange={changeTargetPaceMode}
                    aria-label="Target pace"
                />
                {#if form.targetPaceMode === "custom"}
                    <div class="flex flex-col gap-1.5 pt-1">
                        <div class="flex items-center justify-between gap-2">
                            <span class={labelClass}>Target time</span>
                            <span class="font-mono text-xs text-muted-foreground tabular-nums">
                                {formatPaceDuration(form.targetPaceSeconds ?? CUSTOM_PACE_DEFAULT_SECONDS)}
                            </span>
                        </div>
                        <RangeSlider
                            single
                            bind:singleValue={
                                () => form.targetPaceSeconds ?? CUSTOM_PACE_DEFAULT_SECONDS,
                                (value) => (form.targetPaceSeconds = value)
                            }
                            min={CUSTOM_PACE_MIN_SECONDS}
                            max={CUSTOM_PACE_MAX_SECONDS}
                            step={60}
                            showBounds={false}
                            label="Target time per problem"
                            formatValue={formatPaceDuration}
                        />
                    </div>
                {/if}
            </div>
            <div class="flex flex-col gap-1.5">
                <div class="flex items-center justify-between gap-2">
                    <span class={labelClass}>Time limit</span>
                    <div class="flex shrink-0 items-center gap-2">
                        {#if form.perProblemSeconds != null}
                            <span class="font-mono text-xs text-muted-foreground tabular-nums">
                                {formatPaceDuration(form.perProblemSeconds)}
                            </span>
                        {/if}
                        <Switch
                            checked={form.perProblemSeconds != null}
                            onclick={toggleTimedPractice}
                            size="sm"
                            aria-label="Time limit"
                        />
                    </div>
                </div>
                {#if form.perProblemSeconds != null}
                    <RangeSlider
                        single
                        bind:singleValue={
                            () => form.perProblemSeconds ?? 600,
                            (value) => (form.perProblemSeconds = value)
                        }
                        min={15}
                        max={3600}
                        step={15}
                        showBounds={false}
                        label="Hard time limit per problem"
                        formatValue={formatPaceDuration}
                    />
                {/if}
            </div>
            <div class="flex items-center justify-between gap-3">
                <span class={labelClass}>Focus mode</span><Switch
                    checked={form.focusMode}
                    onclick={toggleFocusMode}
                    size="sm"
                    aria-label="Focus mode"
                />
            </div>
        </section>
    </div>
</details>

<Button variant="outline" size="sm" class="w-full text-xs" onclick={resetSettings}>Reset settings</Button>
