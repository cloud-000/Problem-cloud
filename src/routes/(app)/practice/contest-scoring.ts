import type { PracticeSessionRow } from "#lib/sessions.js";
import type { MockTemplateId, PracticeSettings } from "#lib/trainer.js";
import type { TestDraft } from "./test-state";

export type TestSessionKind = "official" | "generated" | "set";
export type ContestScoringKind = "amc10_12" | "amc8" | "aime" | "plain";

export type ContestScore = {
    kind: ContestScoringKind;
    score: number;
    maxScore: number;
    /** Formatted score ratio, e.g. "40.5 / 150", "96 / 150", "18 / 25", "11 / 15", "3 / 5". */
    formatted: string;
    /** Numeric score formatted without trailing `.0`, e.g. "40.5" or "96". */
    scoreText: string;
    /** Short human label for the score system, e.g. "AMC score", "AMC 8 score", "AIME score", "Score". */
    label: string;
    /** Concise explanation of the official scoring formula, or null for plain count scoring. */
    ruleSummary: string | null;
    /** True when official scoring uses a non-trivial weighted formula (e.g. AMC 10/12). */
    isOfficialFormula: boolean;
};

export const AMC_10_12_RULE_SUMMARY = "AMC scoring: +6 correct, +1.5 blank, 0 wrong (max 150)";
export const AMC_8_RULE_SUMMARY = "AMC 8 scoring: +1 correct, 0 wrong or blank (max 25)";
export const AIME_RULE_SUMMARY = "AIME scoring: +1 correct, 0 wrong or blank (max 15)";

/** Default duration (4h 30m per day) and slider ceiling (6h) for proof-based olympiad contests. */
export const PROOF_CONTEST_DEFAULT_MINUTES = 270;
export const PROOF_CONTEST_MAX_MINUTES = 360;

const AMC_10_12_RE = /\bamc\s*(10|12)(?:\b|[ab]\b)/i;
const AMC_8_RE = /\bamc\s*8\b/i;
const AIME_RE = /\baime\b/i;
const LEGACY_GENERATED_MOCK_NAME_RE = /^(?:generated mock (?:aime|amc\s*10|amc\s*12)|5-problem ladder)$/i;
const OLYMPIAD_PROOF_CONTEST_RE =
    /\b(usamo|usajmo|usamts|mpfg\s+olympiad|hmic|imo|elmo|tstst|tst|rmm|egmo|apmo|putnam|olympiad)\b/i;
const PROOF_CONTEST_RE =
    /\b(usamo|usajmo|usamts|mpfg\s+olympiad|hmic|imo|elmo|tstst|tst|rmm|egmo|apmo|putnam|olympiad|proof)\b/i;

export function formatScoreNumber(value: number): string {
    if (!Number.isFinite(value)) return "0";
    const rounded = Math.round(value * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Classify a test-format session into one of the three user-facing modes:
 * - `"official"` — pinned to a historical contest paper (`testId != null`)
 * - `"generated"` — curved mock built from a generator template (`mockTemplateId`
 *   or legacy default template title)
 * - `"set"` — custom timed set / drill
 */
export function classifyTestSessionKind(
    session: Pick<PracticeSessionRow, "name" | "settings">,
): TestSessionKind {
    const rawSettings =
        typeof session.settings === "object" && session.settings !== null && !Array.isArray(session.settings)
            ? (session.settings as Partial<PracticeSettings>)
            : null;
    if (rawSettings?.testId != null) return "official";
    if (rawSettings?.mockTemplateId) return "generated";
    const name = session.name?.trim() ?? "";
    if (name && LEGACY_GENERATED_MOCK_NAME_RE.test(name)) return "generated";
    return "set";
}

/**
 * Official scoring rule description for a generated mock template, or null when
 * plain count scoring applies (e.g. 5-Problem Ladder or shortened pool).
 */
export function contestScoringRuleForMockTemplate(
    templateId: MockTemplateId | null | undefined,
    problemCount?: number | null,
): string | null {
    if (!templateId) return null;
    if ((templateId === "mock_amc10" || templateId === "mock_amc12") && (problemCount == null || problemCount === 25)) {
        return AMC_10_12_RULE_SUMMARY;
    }
    if (templateId === "mock_aime" && (problemCount == null || problemCount === 15)) {
        return AIME_RULE_SUMMARY;
    }
    return null;
}

/**
 * Identify whether a mock exam uses official AMC 10/12, AMC 8, AIME, or plain
 * correct/total scoring. Custom timed sets always use plain correct/total, while
 * full-length generated AMC/AIME mocks inherit their matching contest formula.
 */
export function detectContestScoringKind(input: {
    seriesName?: string | null;
    testName?: string | null;
    problemCount: number;
    isCustomSet?: boolean;
    mockTemplateId?: MockTemplateId | null;
}): ContestScoringKind {
    if (input.mockTemplateId) {
        if ((input.mockTemplateId === "mock_amc10" || input.mockTemplateId === "mock_amc12") && input.problemCount === 25) {
            return "amc10_12";
        }
        if (input.mockTemplateId === "mock_aime" && input.problemCount === 15) {
            return "aime";
        }
        return "plain";
    }
    if (input.isCustomSet) return "plain";
    const label = `${input.seriesName ?? ""} ${input.testName ?? ""}`.trim();
    if (!label) return "plain";
    if (AMC_10_12_RE.test(label) && input.problemCount === 25) return "amc10_12";
    if (AMC_8_RE.test(label) && input.problemCount === 25) return "amc8";
    if (AIME_RE.test(label) && input.problemCount === 15) return "aime";
    return "plain";
}

/**
 * Official scoring rule description shown before starting a mock exam.
 */
export function contestScoringRuleForSeries(
    seriesName: string | null | undefined,
    problemCount?: number | null,
): string | null {
    const name = seriesName?.trim() ?? "";
    if (!name) return null;
    if (AMC_10_12_RE.test(name) && (problemCount == null || problemCount === 25)) {
        return AMC_10_12_RULE_SUMMARY;
    }
    if (AMC_8_RE.test(name) && (problemCount == null || problemCount === 25)) {
        return AMC_8_RULE_SUMMARY;
    }
    if (AIME_RE.test(name) && (problemCount == null || problemCount === 15)) {
        return AIME_RULE_SUMMARY;
    }
    return null;
}

/**
 * Compute official contest score from graded counts.
 * - AMC 10 / 12 (25 problems): `6 * correct + 1.5 * skipped` out of 150
 * - AMC 8 (25 problems): `correct` out of 25
 * - AIME (15 problems): `correct` out of 15
 * - Timed sets / other contests: `correct` out of `total`
 */
export function computeContestScore(input: {
    correct: number;
    incorrect: number;
    skipped: number;
    ungraded?: number;
    total: number;
    seriesName?: string | null;
    testName?: string | null;
    isCustomSet?: boolean;
    mockTemplateId?: MockTemplateId | null;
}): ContestScore {
    const correct = Math.max(0, Math.round(input.correct));
    const skipped = Math.max(0, Math.round(input.skipped));
    const total = Math.max(0, Math.round(input.total));
    const kind = detectContestScoringKind({
        seriesName: input.seriesName,
        testName: input.testName,
        problemCount: total,
        isCustomSet: input.isCustomSet,
        mockTemplateId: input.mockTemplateId,
    });

    if (kind === "amc10_12") {
        const score = 6 * correct + 1.5 * skipped;
        const scoreText = formatScoreNumber(score);
        return {
            kind,
            score,
            maxScore: 150,
            scoreText,
            formatted: `${scoreText} / 150`,
            label: "AMC score",
            ruleSummary: AMC_10_12_RULE_SUMMARY,
            isOfficialFormula: true,
        };
    }

    if (kind === "amc8") {
        const scoreText = String(correct);
        return {
            kind,
            score: correct,
            maxScore: 25,
            scoreText,
            formatted: `${scoreText} / 25`,
            label: "AMC 8 score",
            ruleSummary: AMC_8_RULE_SUMMARY,
            isOfficialFormula: false,
        };
    }

    if (kind === "aime") {
        const scoreText = String(correct);
        return {
            kind,
            score: correct,
            maxScore: 15,
            scoreText,
            formatted: `${scoreText} / 15`,
            label: "AIME score",
            ruleSummary: AIME_RULE_SUMMARY,
            isOfficialFormula: false,
        };
    }

    const scoreText = String(correct);
    return {
        kind: "plain",
        score: correct,
        maxScore: total,
        scoreText,
        formatted: `${scoreText} / ${total}`,
        label: "Score",
        ruleSummary: null,
        isOfficialFormula: false,
    };
}

/**
 * Derive an official contest score for a completed session row shown on `/tests -> Past results`.
 * Full mocks that ended early may have fewer `times_seen` rows than the paper's full length;
 * for recognized AMC/AIME mock exams we account for unattempted problems as blank.
 */
export function computePastSessionScore(
    session: Pick<PracticeSessionRow, "name" | "settings" | "times_correct" | "times_reviewed" | "times_seen">,
): ContestScore {
    const rawSettings =
        typeof session.settings === "object" && session.settings !== null && !Array.isArray(session.settings)
            ? (session.settings as Partial<PracticeSettings>)
            : null;
    const isCustomSet =
        rawSettings?.testId == null && Array.isArray(rawSettings?.problemIds) && rawSettings.problemIds.length > 0;
    const name = session.name?.trim() ?? "";

    let total: number;
    if (isCustomSet && rawSettings?.problemIds) {
        total = rawSettings.problemIds.length;
    } else if (!isCustomSet && AMC_10_12_RE.test(name)) {
        total = 25;
    } else if (!isCustomSet && AMC_8_RE.test(name)) {
        total = 25;
    } else if (!isCustomSet && AIME_RE.test(name)) {
        total = 15;
    } else {
        total = Math.max(0, session.times_seen ?? 0);
    }

    const correct = Math.max(0, session.times_correct ?? 0);
    const answered = Math.min(total, Math.max(correct, session.times_reviewed ?? 0));
    const incorrect = Math.max(0, answered - correct);
    const skipped = Math.max(0, total - answered);

    return computeContestScore({
        correct,
        incorrect,
        skipped,
        total,
        testName: name,
        isCustomSet,
        mockTemplateId: rawSettings?.mockTemplateId ?? null,
    });
}

/** True when a series, test name, or paper format represents a self-graded proof contest. */
export function isProofContest(input: {
    seriesName?: string | null;
    testName?: string | null;
    format?: string | null;
}): boolean {
    const combined = `${input.seriesName ?? ""} ${input.testName ?? ""} ${input.format ?? ""}`.trim();
    return combined.length > 0 && PROOF_CONTEST_RE.test(combined);
}

/**
 * True for full-day Olympiad proof contests (USAMO, USAJMO, IMO, Putnam, MPFG
 * Olympiad, HMIC, USAMTS, etc.) that default to 4h 30m (270 min). Excludes
 * shorter tournament Proof/Oral rounds (e.g. HMMT Proof, CHMMC Proof) which
 * carry their own 60-minute contest defaults.
 */
export function isOlympiadProofContest(input: {
    seriesName?: string | null;
    testName?: string | null;
    format?: string | null;
}): boolean {
    const combined = `${input.seriesName ?? ""} ${input.testName ?? ""} ${input.format ?? ""}`.trim();
    return combined.length > 0 && OLYMPIAD_PROOF_CONTEST_RE.test(combined);
}

/** Format a mock exam's default title without duplicating a year already embedded in the paper name. */
export function formatMockTestName(name: string, year?: number | null): string {
    const trimmed = name.trim();
    if (!year) return trimmed;
    if (trimmed.includes(String(year))) return trimmed;
    return `${trimmed} (${year})`;
}

export type InProgressDraftSummary = {
    answered: number;
    total: number;
    elapsedMs: number;
    remainingMs: number | null;
};

/** Summarize an in-progress local test draft for `/tests -> In progress` cards. */
export function summarizeInProgressDraft(
    draft: TestDraft | null,
    timeLimitSeconds: number | null,
    fallbackElapsedMs = 0,
): InProgressDraftSummary | null {
    if (!draft || draft.answers.length === 0) return null;
    const total = draft.answers.length;
    let answered = 0;
    let elapsedMs = 0;
    for (const item of draft.answers) {
        if (item.selectedChoice != null || item.answer.trim().length > 0) {
            answered += 1;
        }
        elapsedMs += Math.max(0, item.elapsedMs || 0);
    }
    if (elapsedMs === 0 && fallbackElapsedMs > 0) {
        elapsedMs = fallbackElapsedMs;
    }
    const remainingMs =
        timeLimitSeconds != null && timeLimitSeconds > 0 ? Math.max(0, timeLimitSeconds * 1000 - elapsedMs) : null;
    return { answered, total, elapsedMs, remainingMs };
}
