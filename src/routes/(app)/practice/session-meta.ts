import {
    DIFFICULTY_SCALE_MAX,
    DIFFICULTY_SCALE_MIN,
    ELO_PER_LEVEL,
    eloRangeToDifficulty,
    formatDifficultyRange,
} from "#lib/difficulty-scale.js";
import { topicLabel } from "#lib/library.js";
import type { BuiltInPresetId, SeriesOption } from "#lib/practice/presets.js";
import type { PracticeSessionModel } from "#lib/practice/session-model.js";
import { tagLabel } from "#lib/tags.js";
import { MAX_HISTORY_COUNT } from "#lib/trainer.js";
import type { PracticeSettingsForm } from "./practice-settings";

const PRESET_SHORT_TAG: Partial<Record<BuiltInPresetId, string>> = {
    core_mix: "Adaptive",
    warm_up: "Easier",
    stretch: "Harder",
    other_contests: "Invitationals",
};

export function presetShortLabel(presetKey: BuiltInPresetId, fallback: string): string {
    return PRESET_SHORT_TAG[presetKey] ?? fallback;
}

export function formatAdaptiveSpread(eloSpread: number): string {
    const levels = eloSpread / ELO_PER_LEVEL;
    const oneDecimal = Math.round(levels * 10) / 10;
    if (Math.abs(levels - oneDecimal) < 0.01) return `±${oneDecimal.toFixed(1)}`;
    return `±${levels.toFixed(2)}`;
}

/** Compact right-aligned counter for session rows: `4/9` when mid-history, `24` at tip (>1), null otherwise. */
export function formatSessionCountBadge(
    session: Pick<PracticeSessionModel, "entryCount" | "currentPosition">,
): string | null {
    if (session.entryCount <= 0) return null;
    const pos = Math.max(1, session.currentPosition || session.entryCount);
    if (pos < session.entryCount) {
        return `${pos}/${session.entryCount}`;
    }
    return session.entryCount > 1 ? String(session.entryCount) : null;
}

function summarizeHistoryFilter(settings: PracticeSessionModel["settings"]): string | null {
    const seen = settings.timesSeen;
    const reviewed = settings.timesReviewed;
    const outcome = settings.lastOutcome ?? "any";

    if (seen && seen[0] === 0 && seen[1] === 0 && !reviewed && outcome === "any") {
        return null;
    }
    if (!seen && reviewed && reviewed[0] === 1 && reviewed[1] === MAX_HISTORY_COUNT && outcome === "incorrect") {
        return "Missed";
    }
    if (!seen && reviewed && reviewed[0] === 1 && reviewed[1] === MAX_HISTORY_COUNT && outcome === "any") {
        return "Attempted";
    }
    return null;
}

export function summarizeSessionScope(
    session: Pick<PracticeSessionModel, "name" | "settings">,
    seriesOptions: readonly SeriesOption[],
): string | null {
    const parts: string[] = [];
    const seriesIds = session.settings.seriesIds ?? [];
    if (seriesIds.length > 0) {
        const labelById = new Map(seriesOptions.map((o) => [o.value, o.label]));
        const labels = seriesIds.map((id) => labelById.get(id)).filter((l): l is string => Boolean(l));
        const normalizedTitle = session.name.trim().toLowerCase();
        const isRedundantSingleSeries = labels.length === 1 && labels[0].trim().toLowerCase() === normalizedTitle;
        if (labels.length > 0 && !isRedundantSingleSeries) {
            const preview = labels.slice(0, 2);
            parts.push(labels.length > 2 ? `${preview.join(", ")} +${labels.length - 2}` : preview.join(", "));
        }
    }

    const tags = session.settings.tags ?? [];
    if (tags.length > 0) {
        const preview = tags.slice(0, 2).map((slug) => tagLabel(slug));
        parts.push(tags.length > 2 ? `${preview.join(", ")} +${tags.length - 2}` : preview.join(", "));
    } else if (session.settings.topic.length > 0) {
        const preview = session.settings.topic.slice(0, 2).map((code) => topicLabel(code) ?? code);
        parts.push(
            session.settings.topic.length > 2
                ? `${preview.join(", ")} +${session.settings.topic.length - 2}`
                : preview.join(", "),
        );
    }

    if (!session.settings.adaptive && session.settings.difficulty) {
        const range = eloRangeToDifficulty(session.settings.difficulty);
        if (range[0] > DIFFICULTY_SCALE_MIN || range[1] < DIFFICULTY_SCALE_MAX) {
            parts.push(`Diff ${formatDifficultyRange(range)}`);
        }
    }

    const history = summarizeHistoryFilter(session.settings);
    if (history && parts.length < 2) {
        parts.push(history);
    }

    return parts.length > 0 ? parts.slice(0, 2).join(" · ") : null;
}

export function formatDifficultyRequirementsSummary(
    form: Pick<PracticeSettingsForm, "adaptive" | "adaptiveRange" | "difficulty" | "solutionAvailability" | "verifiedOnly">,
    adaptiveAvailable: boolean,
): string {
    const parts: string[] = [];
    if (adaptiveAvailable && form.adaptive) {
        parts.push(`Adaptive ${formatAdaptiveSpread(form.adaptiveRange)}`);
    } else {
        const range = eloRangeToDifficulty(form.difficulty);
        if (range[0] <= DIFFICULTY_SCALE_MIN && range[1] >= DIFFICULTY_SCALE_MAX) {
            parts.push("Any");
        } else {
            parts.push(formatDifficultyRange(range));
        }
    }
    if (form.solutionAvailability === "on") {
        parts.push("Solutions");
    }
    if (form.verifiedOnly) {
        parts.push("Verified");
    }
    return parts.join(" · ");
}
