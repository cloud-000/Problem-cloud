<script lang="ts">
    import { Input } from "#lib/components/input/index.js";
    import { Select } from "#lib/components/select/index.js";
    import type { GoalTargetType } from "#lib/goals/index.js";
    import {
        GOAL_PERIOD_OPTIONS,
        isCountTargetType,
        type GoalFieldErrors,
        type GoalFormFields,
        type PeriodChoice,
    } from "./goal-form-model";

    type NumberField = {
        label: string;
        value: string;
        onchange: (value: string) => void;
        error?: string | null;
        suffix?: string;
    };

    let {
        type,
        fields = $bindable(),
        errors,
        eligibleTotal = null,
        timeZone,
        mode = "edit",
    }: {
        type: GoalTargetType;
        fields: GoalFormFields;
        errors: GoalFieldErrors;
        eligibleTotal?: number | null;
        timeZone: string;
        mode?: "edit" | "create";
    } = $props();

    let isCount = $derived(isCountTargetType(type));
    let scopeNoun = $derived(mode === "edit" ? "scope" : "this material");
</script>

{#snippet numberField(field: NumberField)}
    <div class="flex flex-col gap-1.5">
        <span class="text-xs font-medium text-muted-foreground">{field.label}</span>
        <div class="flex items-center gap-2">
            <Input
                type="text"
                inputmode="numeric"
                bind:value={
                    () => field.value,
                    (raw) => field.onchange(raw ?? "")
                }
                aria-invalid={Boolean(field.error)}
            />
            {#if field.suffix}
                <span class="shrink-0 text-xs text-muted-foreground">
                    {field.suffix}
                </span>
            {/if}
        </div>
        {#if field.error}
            <p class="text-xxs text-destructive">{field.error}</p>
        {/if}
    </div>
{/snippet}

<div class="flex flex-col gap-3">
    {#if isCount}
        {@render numberField({
            label: "How many problems",
            value: fields.count,
            onchange: (v) => (fields.count = v),
            error: errors.count,
            suffix:
                eligibleTotal != null
                    ? `of ${eligibleTotal} in ${scopeNoun}`
                    : undefined,
        })}
    {:else if type === "attempted_percent" || type === "solved_percent"}
        {@render numberField({
            label: mode === "edit" ? "Share of the scope" : "Share of this material",
            value: fields.percentage,
            onchange: (v) => (fields.percentage = v),
            error: errors.percentage,
            suffix: "%",
        })}
    {:else if type === "volume"}
        {@render numberField({
            label: "How many attempts",
            value: fields.volumeCount,
            onchange: (v) => (fields.volumeCount = v),
            error: errors.volumeCount,
        })}
        <div class="flex flex-col gap-1.5">
            {#if mode === "edit"}
                <span class="text-xs font-medium text-muted-foreground">Period</span>
            {/if}
            <Select
                options={GOAL_PERIOD_OPTIONS}
                value={fields.period}
                onchange={(value: string) => (fields.period = value as PeriodChoice)}
            />
            {#if mode === "edit"}
                <p class="text-xxs text-muted-foreground">
                    {fields.period === "rolling" || fields.period === "since_creation"
                        ? "Finishable once: reach it and it stays reached."
                        : `A recurring quota — it starts over each ${fields.period}.`}
                </p>
            {/if}
        </div>
        {#if fields.period === "rolling"}
            {@render numberField({
                label: "Window",
                value: fields.rollingDays,
                onchange: (v) => (fields.rollingDays = v),
                error: errors.rollingDays,
                suffix: "days",
            })}
        {/if}
    {:else if type === "accuracy"}
        {@render numberField({
            label: "Accuracy",
            value: fields.accuracy,
            onchange: (v) => (fields.accuracy = v),
            error: errors.accuracy,
            suffix: "%",
        })}
        {@render numberField({
            label: "Measured over",
            value: fields.accuracySample,
            onchange: (v) => (fields.accuracySample = v),
            error: errors.accuracySample,
            suffix: "fresh problems",
        })}
        {#if mode === "create"}
            <p class="text-xs text-muted-foreground">
                Fresh problems are ones you have not already graded.
            </p>
        {/if}
    {:else if type === "speed"}
        {@render numberField({
            label: "Average time",
            value: fields.maxSeconds,
            onchange: (v) => (fields.maxSeconds = v),
            error: errors.maxSeconds,
            suffix: "seconds or less",
        })}
        {@render numberField({
            label: "Measured over",
            value: fields.speedSample,
            onchange: (v) => (fields.speedSample = v),
            error: errors.speedSample,
            suffix: "problems",
        })}
        {@render numberField({
            label: "While staying at least",
            value: fields.minAccuracy,
            onchange: (v) => (fields.minAccuracy = v),
            error: errors.minAccuracy,
            suffix: "% accurate",
        })}
        {#if mode === "edit"}
            <p class="text-xxs text-muted-foreground">
                The accuracy floor is what stops "faster" from being solved by guessing.
            </p>
        {/if}
    {:else if type === "streak"}
        {@render numberField({
            label: "Days in a row",
            value: fields.streakDays,
            onchange: (v) => (fields.streakDays = v),
            error: errors.streakDays,
            suffix: "days",
        })}
        {@render numberField({
            label: "Each day, at least",
            value: fields.perDay,
            onchange: (v) => (fields.perDay = v),
            error: errors.perDay,
            suffix: "problems",
        })}
        {#if mode === "edit"}
            <p class="text-xxs text-muted-foreground">
                Days are counted in {timeZone}, wherever you open the app.
            </p>
        {/if}
    {/if}
</div>
