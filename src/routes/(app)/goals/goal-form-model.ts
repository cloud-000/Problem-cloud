import type { SelectOption } from "#lib/components/select/index.js";
import { TOPICS } from "#lib/library.js";
import type { GoalScope, GoalTargetData, GoalTargetType, VolumePeriod } from "#lib/goals/index.js";
import type { TrackValue } from "../practice/practice-settings";

export type PeriodChoice = "rolling" | "week" | "month" | "since_creation";
export type GoalIntent = "work" | "solve" | "improve" | "habit";
export type MaterialChoice = "all" | "series" | "topic" | "custom";

export type GoalFormFields = {
    count: string;
    percentage: string;
    volumeCount: string;
    period: PeriodChoice;
    rollingDays: string;
    accuracy: string;
    accuracySample: string;
    speedMinutes: string;
    speedSeconds: string;
    speedSample: string;
    minAccuracy: string;
    streakDays: string;
    perDay: string;
};

export type GoalFieldErrors = {
    count: string | null;
    percentage: string | null;
    volumeCount: string | null;
    rollingDays: string | null;
    accuracy: string | null;
    accuracySample: string | null;
    maxSeconds: string | null;
    speedSample: string | null;
    minAccuracy: string | null;
    streakDays: string | null;
    perDay: string | null;
};

export const GOAL_TYPE_OPTIONS: {
    value: GoalTargetType;
    label: string;
    group: string;
}[] = [
    { value: "attempted_count", label: "Attempt a number of problems", group: "Coverage" },
    { value: "attempted_percent", label: "Attempt a share of the scope", group: "Coverage" },
    { value: "solved_count", label: "Solve a number of problems", group: "Coverage" },
    { value: "solved_percent", label: "Solve a share of the scope", group: "Coverage" },
    { value: "volume", label: "Put in the reps", group: "Volume" },
    { value: "accuracy", label: "Be accurate on fresh problems", group: "Form" },
    { value: "speed", label: "Be fast enough", group: "Form" },
    { value: "streak", label: "Show up every day", group: "Habit" },
];

export const GOAL_PERIOD_OPTIONS: SelectOption[] = [
    { value: "rolling", label: "Over a rolling window" },
    { value: "week", label: "This calendar week" },
    { value: "month", label: "This calendar month" },
    { value: "since_creation", label: "Since I set the goal" },
];

export const GOAL_INTENTS: {
    value: GoalIntent;
    title: string;
    description: string;
}[] = [
    {
        value: "work",
        title: "Work through material",
        description: "Example: Attempt 80% of AMC 10 Geometry.",
    },
    {
        value: "solve",
        title: "Solve material confidently",
        description: "Example: Solve 20 AMC 10 Geometry problems.",
    },
    {
        value: "improve",
        title: "Improve my performance",
        description: "Example: Reach 85% accuracy on 30 fresh algebra problems.",
    },
    {
        value: "habit",
        title: "Build a practice routine",
        description: "Example: Practice 5 problems a day for 14 days.",
    },
];

export const SERIES_MATERIAL_OPTIONS: SelectOption[] = [{ value: "", label: "Choose a competition series" }];

export const TOPIC_MATERIAL_OPTIONS: SelectOption[] = [{ value: "", label: "Choose a topic" }, ...TOPICS];

export function defaultGoalFields(): GoalFormFields {
    return {
        count: "25",
        percentage: "80",
        volumeCount: "100",
        period: "rolling",
        rollingDays: "7",
        accuracy: "85",
        accuracySample: "30",
        speedMinutes: "2",
        speedSeconds: "0",
        speedSample: "30",
        minAccuracy: "70",
        streakDays: "14",
        perDay: "5",
    };
}

export function goalFieldsFromTarget(target: GoalTargetData): GoalFormFields {
    const f = defaultGoalFields();
    switch (target.type) {
        case "attempted_count":
        case "solved_count":
            f.count = String(target.count);
            break;
        case "attempted_percent":
        case "solved_percent":
            f.percentage = String(target.percentage);
            break;
        case "volume":
            f.volumeCount = String(target.count);
            f.period =
                target.period.kind === "rolling"
                    ? "rolling"
                    : target.period.kind === "calendar"
                      ? target.period.unit
                      : "since_creation";
            if (target.period.kind === "rolling") {
                f.rollingDays = String(target.period.days);
            }
            break;
        case "accuracy":
            f.accuracy = String(target.percentage);
            f.accuracySample = String(target.sampleSize);
            break;
        case "speed": {
            const totalSeconds = Number.isFinite(target.maxSeconds) ? Math.max(0, Math.round(target.maxSeconds)) : 0;
            f.speedMinutes = String(Math.floor(totalSeconds / 60));
            f.speedSeconds = String(totalSeconds % 60);
            f.speedSample = String(target.sampleSize);
            f.minAccuracy = String(target.minAccuracy);
            break;
        }
        case "streak":
            f.streakDays = String(target.days);
            f.perDay = String(target.perDay);
            break;
    }
    return f;
}

export function intentForTarget(targetType: GoalTargetType): GoalIntent {
    if (targetType.startsWith("attempted")) return "work";
    if (targetType.startsWith("solved")) return "solve";
    if (targetType === "accuracy" || targetType === "speed") return "improve";
    return "habit";
}

export function defaultTypeForIntent(nextIntent: GoalIntent): GoalTargetType {
    switch (nextIntent) {
        case "work":
            return "attempted_count";
        case "solve":
            return "solved_count";
        case "improve":
            return "accuracy";
        case "habit":
            return "streak";
    }
}

export function isSetFamilyTarget(type: GoalTargetType): boolean {
    return (
        type === "attempted_count" ||
        type === "attempted_percent" ||
        type === "solved_count" ||
        type === "solved_percent"
    );
}

export function isCountTargetType(type: GoalTargetType): boolean {
    return type === "attempted_count" || type === "solved_count";
}

function parseRawNumber(raw: string): number {
    const trimmed = raw.trim();
    if (trimmed === "") return NaN;
    return Number(trimmed);
}

function validateWholeRange(
    raw: string,
    opts: { empty: string; min?: number; max: number; minMessage?: string; maxMessage: string },
): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return opts.empty;
    const n = Number(trimmed);
    if (Number.isNaN(n)) return "Must be a valid number.";
    if (!Number.isInteger(n)) return "Must be a whole number.";
    const min = opts.min ?? 1;
    if (n < min) return opts.minMessage ?? "Must be greater than zero.";
    if (n > opts.max) return opts.maxMessage;
    return null;
}

export function validateGoalFields(fields: GoalFormFields, eligibleTotal?: number): GoalFieldErrors {
    const countBase = validateWholeRange(fields.count, {
        empty: "Please enter how many problems.",
        max: 100000,
        maxMessage: "Cannot exceed 100,000 problems.",
    });
    const count =
        countBase ??
        (eligibleTotal !== undefined && Number(fields.count.trim()) > eligibleTotal
            ? `Only ${eligibleTotal} problems in this scope can be graded.`
            : null);

    const validatePercent = (raw: string, label: string): string | null => {
        const trimmed = raw.trim();
        if (!trimmed) return `Please enter ${label.toLowerCase()}.`;
        const n = Number(trimmed);
        if (Number.isNaN(n)) return "Must be a valid number.";
        if (n < 1 || n > 100) return "Must be between 1 and 100.";
        return null;
    };

    const validateSample = (raw: string): string | null =>
        validateWholeRange(raw, {
            empty: "Please enter the number of problems.",
            min: 10,
            max: 500,
            minMessage: "Measure over at least 10 problems — a smaller sample is noise.",
            maxMessage: "Measure over at most 500 problems.",
        });

    const minutesTrimmed = fields.speedMinutes.trim();
    const secondsTrimmed = fields.speedSeconds.trim();
    let maxSeconds: string | null = null;
    if (!minutesTrimmed && !secondsTrimmed) {
        maxSeconds = "Please enter the target time.";
    } else {
        const mins = minutesTrimmed ? Number(minutesTrimmed) : 0;
        const secs = secondsTrimmed ? Number(secondsTrimmed) : 0;
        if (Number.isNaN(mins) || Number.isNaN(secs)) {
            maxSeconds = "Must be a valid number.";
        } else if (!Number.isInteger(mins) || !Number.isInteger(secs) || mins < 0 || secs < 0) {
            maxSeconds = "Minutes and seconds must be whole numbers (0 or more).";
        } else if (secs >= 60) {
            maxSeconds = "Seconds must be between 0 and 59.";
        } else {
            const total = mins * 60 + secs;
            if (total <= 0) maxSeconds = "Must be greater than zero.";
            else if (total > 3600) maxSeconds = "Cannot exceed 60 minutes (1 hour).";
        }
    }

    return {
        count,
        percentage: validatePercent(fields.percentage, "Share"),
        volumeCount: validateWholeRange(fields.volumeCount, {
            empty: "Please enter how many attempts.",
            max: 100000,
            maxMessage: "Cannot exceed 100,000 attempts.",
        }),
        rollingDays:
            fields.period === "rolling"
                ? validateWholeRange(fields.rollingDays, {
                      empty: "Please enter the number of days.",
                      max: 365,
                      maxMessage: "Window cannot exceed 365 days.",
                  })
                : null,
        accuracy: validatePercent(fields.accuracy, "Accuracy"),
        accuracySample: validateSample(fields.accuracySample),
        maxSeconds,
        speedSample: validateSample(fields.speedSample),
        minAccuracy: validatePercent(fields.minAccuracy, "Accuracy floor"),
        streakDays: validateWholeRange(fields.streakDays, {
            empty: "Please enter the number of days.",
            max: 3650,
            maxMessage: "The streak cannot exceed 3,650 days (10 years).",
        }),
        perDay: validateWholeRange(fields.perDay, {
            empty: "Please enter the daily target.",
            max: 500,
            maxMessage: "The daily target cannot exceed 500 problems.",
        }),
    };
}

export function activeGoalFieldError(type: GoalTargetType, errors: GoalFieldErrors): string | null {
    switch (type) {
        case "attempted_count":
        case "solved_count":
            return errors.count;
        case "attempted_percent":
        case "solved_percent":
            return errors.percentage;
        case "volume":
            return errors.volumeCount || errors.rollingDays;
        case "accuracy":
            return errors.accuracy || errors.accuracySample;
        case "speed":
            return errors.maxSeconds || errors.speedSample || errors.minAccuracy;
        case "streak":
            return errors.streakDays || errors.perDay;
    }
}

export function buildGoalTarget(type: GoalTargetType, fields: GoalFormFields, timeZone: string): GoalTargetData {
    switch (type) {
        case "attempted_count":
        case "solved_count":
            return { type, count: parseRawNumber(fields.count) };
        case "attempted_percent":
        case "solved_percent":
            return { type, percentage: parseRawNumber(fields.percentage) };
        case "volume": {
            const period: VolumePeriod =
                fields.period === "rolling"
                    ? { kind: "rolling", days: parseRawNumber(fields.rollingDays) }
                    : fields.period === "since_creation"
                      ? { kind: "since_creation" }
                      : { kind: "calendar", unit: fields.period, timeZone };
            return { type, count: parseRawNumber(fields.volumeCount), period };
        }
        case "accuracy":
            return {
                type,
                percentage: parseRawNumber(fields.accuracy),
                sampleSize: parseRawNumber(fields.accuracySample),
            };
        case "speed": {
            const minutesTrimmed = fields.speedMinutes.trim();
            const secondsTrimmed = fields.speedSeconds.trim();
            const mins = minutesTrimmed ? Number(minutesTrimmed) : 0;
            const secs = secondsTrimmed ? Number(secondsTrimmed) : 0;
            const total =
                !minutesTrimmed && !secondsTrimmed
                    ? NaN
                    : Number.isInteger(mins) && Number.isInteger(secs) && mins >= 0 && secs >= 0 && secs < 60
                      ? mins * 60 + secs
                      : NaN;
            return {
                type,
                maxSeconds: total,
                sampleSize: parseRawNumber(fields.speedSample),
                minAccuracy: parseRawNumber(fields.minAccuracy),
            };
        }
        case "streak":
            return {
                type,
                days: parseRawNumber(fields.streakDays),
                perDay: parseRawNumber(fields.perDay),
                timeZone,
            };
    }
}

export function cloneGoalScope(source: GoalScope): GoalScope {
    const scopes: GoalScope["seriesScopes"] = {};
    for (const [id, entry] of Object.entries(source.seriesScopes ?? {})) {
        scopes[id] = {
            divisions: [...(entry?.divisions ?? [])],
            formats: [...(entry?.formats ?? [])],
            ...(entry?.problemNumbers
                ? {
                      problemNumbers: [entry.problemNumbers[0], entry.problemNumbers[1]] as [number, number],
                  }
                : {}),
            ...(entry?.yearRange
                ? {
                      yearRange: [entry.yearRange[0], entry.yearRange[1]] as [number, number],
                  }
                : {}),
        };
    }
    return {
        topic: [...(source.topic ?? [])],
        seriesIds: [...(source.seriesIds ?? [])],
        seriesScopes: scopes,
    };
}

export function trackFromGoalScope(source: GoalScope): TrackValue {
    const { topic, seriesIds, seriesScopes } = cloneGoalScope(source);
    return { topic, seriesIds, seriesScopes };
}
