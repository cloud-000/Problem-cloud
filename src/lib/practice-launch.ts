import { TOPIC_LABELS } from "#lib/library.js";
import { CUSTOM_PACE_DEFAULT_SECONDS, CUSTOM_PACE_MAX_SECONDS, CUSTOM_PACE_MIN_SECONDS } from "#lib/pacing.js";
import { canonicalTag, normalizeTagList } from "#lib/tags.js";
import {
    ADAPTIVE_RANGE_BOUNDS,
    ADAPTIVE_RANGE_DEFAULT,
    MAX_HISTORY_COUNT,
    RATING_RANGE,
    type MockTemplateId,
    type PracticeSettings,
} from "#lib/trainer.js";

/**
 * Shareable commands that land on the Practice sessions hub and configure UI.
 *
 * Keep URL parsing and serialization here rather than teaching components about
 * individual parameters. New launch actions can extend this discriminated union
 * and the codec while SessionsView remains an intent consumer.
 */
export type PracticeLaunchIntent = {
    kind: "mock-test";
    testId: number;
    seriesId: number;
};

export type ParsedPracticeLaunch = {
    intent: PracticeLaunchIntent | null;
    /** A copy of the input URL with all launch-only parameters removed. */
    cleanedUrl: URL;
    /** True even for malformed or incomplete launch parameters. */
    hadLaunchParams: boolean;
};

const MOCK_TEST_PARAM = "mock_test";
const SERIES_ID_PARAM = "series_id";
const PRACTICE_LAUNCH_PARAMS = [MOCK_TEST_PARAM, SERIES_ID_PARAM] as const;

function positiveInteger(value: string | null): number | null {
    if (value == null || !/^[1-9]\d*$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
}

/** Build a relative, shareable Practice URL for a launch intent. */
export function practiceLaunchHref(intent: PracticeLaunchIntent, practicePath = "/practice"): string {
    const params = new URLSearchParams();
    switch (intent.kind) {
        case "mock-test":
            params.set(MOCK_TEST_PARAM, String(intent.testId));
            params.set(SERIES_ID_PARAM, String(intent.seriesId));
            break;
    }
    return `${practicePath}?${params}`;
}

/**
 * Parse the one-shot launch command and return a URL safe to put back in history.
 * Unknown query parameters are preserved. Incomplete/malformed launch commands
 * are ignored but still removed so they cannot retrigger on a later render.
 */
export function parsePracticeLaunch(url: URL): ParsedPracticeLaunch {
    const cleanedUrl = new URL(url);
    const hadLaunchParams = PRACTICE_LAUNCH_PARAMS.some((param) => cleanedUrl.searchParams.has(param));
    const testId = positiveInteger(cleanedUrl.searchParams.get(MOCK_TEST_PARAM));
    const seriesId = positiveInteger(cleanedUrl.searchParams.get(SERIES_ID_PARAM));

    for (const param of PRACTICE_LAUNCH_PARAMS) {
        cleanedUrl.searchParams.delete(param);
    }

    return {
        intent: testId != null && seriesId != null ? { kind: "mock-test", testId, seriesId } : null,
        cleanedUrl,
        hadLaunchParams,
    };
}

type DraftScope = Pick<PracticeSettings, "topic" | "tags" | "tagMatch" | "seriesIds" | "seriesScopes">;
type DraftPace = Pick<PracticeSettings, "targetPaceMode" | "targetPaceSeconds">;
type PracticeDraftSettings = Partial<Pick<PracticeSettings, keyof typeof practiceFields> & DraftScope & DraftPace>;
type Pool = "never" | "any" | "missed" | "attempted";

export type SessionDraft =
    | { kind: "practice"; name?: string; settings: PracticeDraftSettings }
    | {
          kind: "timed";
          name?: string;
          scope: DraftScope;
          count: number;
          pool: Pool;
          minutes?: number | "unlimited";
          allowPause: boolean;
          pace: DraftPace;
      }
    | {
          kind: "generated";
          name?: string;
          templateId: MockTemplateId;
          pool: Pool;
          minutes?: number | "unlimited";
          allowPause: boolean;
          excludeReservedMockYears: boolean;
          pace: DraftPace;
      }
    | {
          kind: "mock";
          name?: string;
          seriesId?: number;
          testId?: number;
          time?: number | "unlimited";
          allowPause: boolean;
          strictTiming: boolean;
          revealPerSegment: boolean;
          pace: DraftPace;
      };

export function draftRequiresAccount(draft: SessionDraft): boolean {
    if (draft.kind === "mock") return false;
    if (draft.kind === "timed" || draft.kind === "generated") {
        return draft.pool === "missed" || draft.pool === "attempted";
    }
    const settings = draft.settings;
    return (
        settings.timesSeen != null ||
        settings.timesReviewed != null ||
        settings.timesCorrect != null ||
        settings.timesSkipped != null ||
        settings.lastSubmissionDays != null ||
        settings.historyOrder === "oldest" ||
        (settings.lastOutcome != null && settings.lastOutcome !== "any") ||
        Boolean(
            settings.difficulty &&
            (settings.difficulty[0] !== RATING_RANGE[0] || settings.difficulty[1] !== RATING_RANGE[1]),
        ) ||
        (settings.adaptiveRange != null && settings.adaptiveRange !== ADAPTIVE_RANGE_DEFAULT)
    );
}

type QueryValue = string | number | boolean | readonly string[] | undefined | null;
type Parser<T> = (value: string) => T | undefined;
type Range = [number, number];

const version = "1";
const integer =
    (min: number, max: number): Parser<number> =>
    (value) => {
        if (!/^\d+$/.test(value)) return undefined;
        const n = Number(value);
        return Number.isSafeInteger(n) && n >= min && n <= max ? n : undefined;
    };
const id = integer(1, Number.MAX_SAFE_INTEGER);
const choice =
    <const T extends string>(...values: T[]): Parser<T> =>
    (value) =>
        values.find((candidate) => candidate === value);
const flag: Parser<boolean> = (value) => (value === "1" ? true : value === "0" ? false : undefined);
const range =
    (min: number, max: number): Parser<Range> =>
    (value) => {
        const match = /^(\d+)\.\.(\d+)$/.exec(value);
        if (!match) return undefined;
        const parse = integer(min, max);
        const lo = parse(match[1]);
        const hi = parse(match[2]);
        return lo != null && hi != null && lo <= hi ? [lo, hi] : undefined;
    };
const boundedText: Parser<string> = (value) => (value.trim() && value.length <= 200 ? value : undefined);
const clock =
    (min: number, max: number): Parser<number | "unlimited"> =>
    (value) =>
        value === "unlimited" ? value : integer(min, max)(value);
const codeForTopic: Parser<string> = (value) => {
    const query = value.toLowerCase().replaceAll("-", " ");
    return Object.entries(TOPIC_LABELS).find(
        ([code, label]) => code.toLowerCase() === query || label.toLowerCase() === query,
    )?.[0];
};

const practiceFields = {
    difficulty: ["rating", range(RATING_RANGE[0], RATING_RANGE[1]), [500, 2500]],
    verifiedOnly: ["verified", flag, false],
    computational: ["computational", flag, null],
    answerAvailability: ["answers", choice("with", "without", "any"), "with"],
    solutionAvailability: ["solutions", choice("with", "without", "any"), "any"],
    timesSeen: ["seen", range(0, MAX_HISTORY_COUNT), null],
    timesReviewed: ["reviewed", range(0, MAX_HISTORY_COUNT), null],
    timesCorrect: ["correct", range(0, MAX_HISTORY_COUNT), null],
    timesSkipped: ["skipped", range(0, MAX_HISTORY_COUNT), null],
    lastSubmissionDays: ["days", integer(1, 365), null],
    lastSubmissionWindow: ["window", choice("within", "outside"), "outside"],
    historyOrder: ["order", choice("random", "oldest"), "random"],
    lastOutcome: ["outcome", choice("any", "correct", "incorrect"), "any"],
    adaptive: ["adaptive", flag, true],
    adaptiveRange: [
        "adaptiveRange",
        integer(ADAPTIVE_RANGE_BOUNDS[0], ADAPTIVE_RANGE_BOUNDS[1]),
        ADAPTIVE_RANGE_DEFAULT,
    ],
    triesPerProblem: ["tries", integer(1, 5), 2],
    perProblemSeconds: ["problemSeconds", integer(15, 3600), null],
    focusMode: ["focus", flag, false],
} as const satisfies {
    [K in keyof PracticeSettings]?: readonly [string, Parser<NonNullable<PracticeSettings[K]>>, PracticeSettings[K]];
};

const practiceKeys = Object.keys(practiceFields) as (keyof typeof practiceFields)[];
const draftOnlyKeys = new Set<string>([
    "create",
    "v",
    "name",
    "topic",
    "tag",
    "tagMatch",
    "series",
    "test",
    "count",
    "problemPool",
    "minutes",
    "time",
    "pause",
    "strict",
    "reveal",
    "template",
    "reserveRecent",
    "targetPace",
    "targetPaceSeconds",
    ...Object.values(practiceFields).map(([param]) => param),
]);
const scopedKey = /^(?:division|format|numbers|years)\.(.+)$/;

export function parseSessionDraft(url: URL): { draft: SessionDraft | null; error?: string } {
    const params = url.searchParams;
    const format = params.get("create");
    if (params.has("session")) return { draft: null };
    if (format == null) {
        const { intent, hadLaunchParams, cleanedUrl } = parsePracticeLaunch(url);
        if (!intent)
            return hadLaunchParams ? { draft: null, error: "This mock test link is incomplete." } : { draft: null };
        cleanedUrl.searchParams.set("create", "mock");
        cleanedUrl.searchParams.set("v", version);
        cleanedUrl.searchParams.set("series", String(intent.seriesId));
        cleanedUrl.searchParams.set("test", String(intent.testId));
        return parseSessionDraft(cleanedUrl);
    }
    if ((params.get("v") ?? version) !== version) {
        return { draft: null, error: "This session link uses an unsupported version." };
    }

    let invalid = params.getAll("create").length !== 1 || params.getAll("v").length > 1;
    function read<T>(key: string, parse: Parser<T>): T | undefined {
        const values = params.getAll(key);
        if (!values.length) return undefined;
        const value = parse(values[0]);
        if (value === undefined || values.length !== 1) invalid = true;
        return value;
    }
    function list<T>(key: string, parse: Parser<T>): T[] {
        const out: T[] = [];
        for (const raw of params.getAll(key)) {
            const value = parse(raw);
            if (value === undefined) invalid = true;
            else out.push(value);
        }
        return [...new Set(out)];
    }
    function scope(): DraftScope {
        const seriesIds = list("series", (value) => id(value)?.toString());
        for (const key of params.keys()) {
            const match = scopedKey.exec(key);
            if (match && !seriesIds.includes(match[1])) invalid = true;
        }
        const seriesScopes: NonNullable<DraftScope["seriesScopes"]> = {};
        for (const seriesId of seriesIds) {
            const divisions = list(`division.${seriesId}`, boundedText);
            const formats = list(`format.${seriesId}`, boundedText);
            const problemNumbers = read(`numbers.${seriesId}`, range(1, Number.MAX_SAFE_INTEGER));
            const yearRange = read(`years.${seriesId}`, range(1, 9999));
            seriesScopes[seriesId] = { divisions, formats, problemNumbers, yearRange };
        }
        const tags = normalizeTagList(list("tag", (value) => (boundedText(value) ? canonicalTag(value) : undefined)));
        const tagMatch = tags.length > 0 ? (read("tagMatch", choice("any", "all")) ?? "any") : undefined;
        return {
            topic: list("topic", codeForTopic),
            ...(tags.length > 0 ? { tags, tagMatch } : {}),
            seriesIds,
            seriesScopes,
        };
    }

    const name = read("name", (value) => value.trim() || undefined);
    const targetPaceMode = read("targetPace", choice("auto", "custom", "off")) ?? "auto";
    const pace: DraftPace = {
        targetPaceMode,
        targetPaceSeconds:
            targetPaceMode === "custom"
                ? (read("targetPaceSeconds", integer(CUSTOM_PACE_MIN_SECONDS, CUSTOM_PACE_MAX_SECONDS)) ??
                  CUSTOM_PACE_DEFAULT_SECONDS)
                : null,
    };
    let draft: SessionDraft;
    switch (format) {
        case "practice": {
            const settings: PracticeDraftSettings = { ...scope(), ...pace };
            for (const key of practiceKeys) {
                const [param, parse, fallback] = practiceFields[key];
                const value = read<PracticeSettings[typeof key]>(param, parse) ?? fallback;
                Object.assign(settings, { [key]: value });
            }
            draft = { kind: format, name, settings };
            break;
        }
        case "timed":
            draft = {
                kind: format,
                name,
                scope: scope(),
                pace,
                count: read("count", integer(1, 25)) ?? 5,
                pool: read("problemPool", choice("never", "any", "missed", "attempted")) ?? "never",
                minutes: read("minutes", clock(5, 240)),
                allowPause: read("pause", flag) ?? false,
            };
            break;
        case "generated":
            draft = {
                kind: format,
                name,
                templateId:
                    read("template", choice("mock_aime", "mock_amc12", "mock_amc10", "ladder_5")) ?? "mock_aime",
                pool: read("problemPool", choice("never", "any", "missed", "attempted")) ?? "never",
                minutes: read("minutes", clock(5, 360)),
                allowPause: read("pause", flag) ?? false,
                excludeReservedMockYears: read("reserveRecent", flag) ?? true,
                pace,
            };
            break;
        case "mock": {
            const seriesId = read("series", id);
            const testId = read("test", id);
            if (testId != null && seriesId == null) invalid = true;
            draft = {
                kind: format,
                name,
                seriesId,
                testId,
                pace,
                time: read("time", clock(1, 240)),
                allowPause: read("pause", flag) ?? false,
                strictTiming: read("strict", flag) ?? true,
                revealPerSegment: read("reveal", flag) ?? false,
            };
            break;
        }
        default:
            return { draft: null, error: "This session link has an unknown format." };
    }
    return invalid ? { draft: null, error: "This session link contains invalid settings." } : { draft };
}

export function sessionPresetReturnPath(value: string | null): string | null {
    if (!value || (!value.startsWith("/practice?") && !value.startsWith("/tests?"))) {
        return null;
    }
    const url = new URL(value, "https://problemcloud.local");
    return parseSessionDraft(url).draft ? `${url.pathname}${url.search}${url.hash}` : null;
}

export function withSessionPresetReturn(path: string, returnTo: string | null): string {
    const next = sessionPresetReturnPath(returnTo);
    if (!next) return path;
    const params = new URLSearchParams({ next });
    return `${path}${path.includes("?") ? "&" : "?"}${params}`;
}

export function clearSessionDraft(current: URL): URL {
    const url = parsePracticeLaunch(current).cleanedUrl;
    if (url.searchParams.has("create")) {
        for (const key of [...url.searchParams.keys()]) {
            if (draftOnlyKeys.has(key) || scopedKey.test(key)) url.searchParams.delete(key);
        }
    }
    return url;
}

export function writeSessionDraft(current: URL, draft: SessionDraft): URL {
    const url = clearSessionDraft(current);
    const params = url.searchParams;
    function write(key: string, value: QueryValue) {
        if (value == null || value === "") return;
        if (typeof value === "boolean") params.set(key, value ? "1" : "0");
        else if (typeof value === "object") {
            params.delete(key);
            for (const item of value) params.append(key, item);
        } else params.set(key, String(value));
    }
    function writeScope(scope: DraftScope) {
        write(
            "topic",
            scope.topic.map((code) => TOPIC_LABELS[code]?.toLowerCase().replaceAll(" ", "-") ?? code),
        );
        const normalizedTags = normalizeTagList(scope.tags);
        if (normalizedTags.length > 0) {
            write("tag", normalizedTags);
            if (scope.tagMatch === "all") write("tagMatch", "all");
        }
        write("series", scope.seriesIds);
        for (const seriesId of scope.seriesIds ?? []) {
            const item = scope.seriesScopes?.[seriesId];
            write(`division.${seriesId}`, item?.divisions);
            write(`format.${seriesId}`, item?.formats);
            write(`numbers.${seriesId}`, item?.problemNumbers?.join(".."));
            write(`years.${seriesId}`, item?.yearRange?.join(".."));
        }
    }
    params.set("create", draft.kind);
    params.set("v", version);
    write("name", draft.name?.trim());
    const pace = draft.kind === "practice" ? draft.settings : draft.pace;
    if (pace.targetPaceMode !== "auto") write("targetPace", pace.targetPaceMode);
    if (pace.targetPaceMode === "custom") write("targetPaceSeconds", pace.targetPaceSeconds);

    switch (draft.kind) {
        case "practice":
            writeScope({ ...draft.settings, topic: draft.settings.topic ?? [] });
            for (const key of practiceKeys) {
                const [param, , fallback] = practiceFields[key];
                const value = draft.settings[key];
                if (value == null || JSON.stringify(value) === JSON.stringify(fallback)) continue;
                write(param, typeof value === "object" ? value.join("..") : value);
            }
            break;
        case "timed":
            writeScope(draft.scope);
            if (draft.count !== 5) write("count", draft.count);
            if (draft.pool !== "never") write("problemPool", draft.pool);
            write("minutes", draft.minutes);
            if (draft.allowPause) write("pause", true);
            break;
        case "generated":
            if (draft.templateId !== "mock_aime") write("template", draft.templateId);
            if (draft.pool !== "never") write("problemPool", draft.pool);
            write("minutes", draft.minutes);
            if (draft.allowPause) write("pause", true);
            if (!draft.excludeReservedMockYears) write("reserveRecent", false);
            break;
        case "mock":
            write("series", draft.seriesId);
            write("test", draft.testId);
            write("time", draft.time);
            if (draft.allowPause) write("pause", true);
            if (!draft.strictTiming) write("strict", false);
            if (draft.revealPerSegment) write("reveal", true);
            break;
    }
    return url;
}
