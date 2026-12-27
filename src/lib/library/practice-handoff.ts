import { topicLabel, type Filters } from "#lib/library.js";
import type { PracticeHandoffInput } from "#lib/practice/handoff.js";
import { normalizeTagList, tagLabel } from "#lib/tags.js";
import { defaultPracticeSettings, RATING_RANGE, type PracticeSettings } from "#lib/trainer.js";

export type LibraryPracticeLaunch =
    | {
          kind: "custom";
          name: string;
          settings: PracticeSettings;
          handoff: Extract<PracticeHandoffInput, { kind: "custom" }>;
          href: string;
      }
    | {
          kind: "review-queue";
          name: string;
          problemIds: number[];
          handoff: Extract<PracticeHandoffInput, { kind: "review-queue" }>;
          href: string;
      };

/**
 * True when the active Library filter spec includes constraints that
 * `PracticeSettings` cannot represent faithfully (test scope, free-text/ID
 * search, review status, quality, unverified-only, or multi/none plan),
 * so Practice must receive the explicit matched problem IDs instead.
 */
export function requiresExplicitProblemIds(filters: Filters): boolean {
    if (filters.testId != null) return true;
    if (filters.search?.trim()) return true;
    if (filters.reviewStatus?.length) return true;
    if (filters.quality != null) return true;
    if (filters.verified === false) return true;
    if (filters.engagement?.length && (filters.engagement.length > 1 || filters.engagement[0] === "none")) {
        return true;
    }
    return false;
}

/**
 * Convert the Library Problems tab's active filter spec into a canonical Practice
 * session handoff and clean `/practice` destination.
 *
 * Returns `null` when the active filters require an explicit problem-ID handoff
 * and no matched problem IDs are available yet.
 */
export function buildLibraryPracticeLaunch(
    filters: Filters,
    options: {
        seriesName?: string | null;
        testName?: string | null;
        problemIds?: readonly number[];
        practicePath?: string;
    } = {},
): LibraryPracticeLaunch | null {
    const base = defaultPracticeSettings();
    const seriesIds = filters.seriesId != null ? [String(filters.seriesId)] : [];

    const seriesScopes: NonNullable<PracticeSettings["seriesScopes"]> = {};
    if (filters.seriesId != null && filters.testId == null) {
        const key = String(filters.seriesId);
        const divisions = filters.divisions ?? [];
        const formats = filters.formats ?? [];
        const problemNumbers = filters.problemNumbers;
        const yearRange = filters.year;
        if (divisions.length > 0 || formats.length > 0 || problemNumbers || yearRange) {
            seriesScopes[key] = {
                divisions: [...divisions],
                formats: [...formats],
                ...(problemNumbers ? { problemNumbers: [problemNumbers[0], problemNumbers[1]] } : {}),
                ...(yearRange ? { yearRange: [yearRange[0], yearRange[1]] } : {}),
            };
        }
    }

    let difficulty: [number, number] = [...base.difficulty];
    let adaptive = base.adaptive ?? true;
    if (filters.difficulty) {
        const lo = Math.max(RATING_RANGE[0], Math.min(RATING_RANGE[1], filters.difficulty[0]));
        const hi = Math.max(lo, Math.min(RATING_RANGE[1], filters.difficulty[1]));
        difficulty = [lo, hi];
        adaptive = false;
    }

    const topic = filters.topic ? [...filters.topic] : [];
    const tags = normalizeTagList(filters.tags);
    const tagMatch = tags.length > 0 ? (filters.tagMatch ?? "all") : "any";
    const verifiedOnly = filters.verified === true;
    const computational = filters.isComputational ?? null;
    const mastery = filters.mastery ? [...filters.mastery] : [];
    const engagementOnly =
        filters.engagement?.length === 1 && filters.engagement[0] !== "none" ? filters.engagement[0] : null;
    const trimmedSearch = filters.search?.trim();

    const nameParts: string[] = [];
    if (filters.testId != null && options.testName) {
        nameParts.push(options.testName);
    } else if (filters.seriesId != null && options.seriesName) {
        nameParts.push(options.seriesName);
    }
    if (trimmedSearch) {
        nameParts.push(`“${trimmedSearch}”`);
    }
    if (topic.length > 0) {
        nameParts.push(topic.map((code) => topicLabel(code) ?? code).join(", "));
    }
    if (tags.length > 0) {
        const preview = tags.slice(0, 2).map((slug) => tagLabel(slug));
        nameParts.push(tags.length > 2 ? `${preview.join(", ")} +${tags.length - 2}` : preview.join(", "));
    }
    if (filters.difficulty) {
        nameParts.push(`${difficulty[0]}–${difficulty[1]}`);
    }
    const name = nameParts.length > 0 ? nameParts.join(" · ") : "Library set";
    const href = options.practicePath ?? "/practice";

    if (requiresExplicitProblemIds(filters)) {
        const problemIds = Array.from(
            new Set((options.problemIds ?? []).filter((id) => Number.isInteger(id) && id > 0)),
        );
        if (problemIds.length === 0) return null;
        const handoff: Extract<PracticeHandoffInput, { kind: "review-queue" }> = {
            kind: "review-queue",
            name,
            problemIds,
        };
        return {
            kind: "review-queue",
            name,
            problemIds,
            handoff,
            href,
        };
    }

    const settings: PracticeSettings = {
        ...base,
        seriesIds,
        seriesScopes,
        topic,
        tags,
        tagMatch,
        difficulty,
        adaptive,
        verifiedOnly,
        computational,
        mastery,
        ...(engagementOnly ? { historyEngagement: engagementOnly } : {}),
    };

    const handoff: Extract<PracticeHandoffInput, { kind: "custom" }> = {
        kind: "custom",
        name,
        settings,
    };

    return {
        kind: "custom",
        name,
        settings,
        handoff,
        href,
    };
}
