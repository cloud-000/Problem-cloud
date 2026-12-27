import { isMultipleChoice } from "#lib/utils.js";

export const RESPONSE_KINDS = [
    "mcq",
    "short_answer",
    "proof",
    "construction",
    "estimation",
    "interactive",
    "unknown",
] as const;

export type ResponseKind = (typeof RESPONSE_KINDS)[number];

export const ANSWER_STATUSES = ["known", "source_missing", "not_applicable", "needs_review"] as const;

export type AnswerStatus = (typeof ANSWER_STATUSES)[number];

export const PROBLEM_COUPLING_KINDS = ["relay", "cycle", "shared_context", "whole_test_only"] as const;

export type ProblemCouplingKind = (typeof PROBLEM_COUPLING_KINDS)[number];

export const TEST_COUPLING_MODES = ["independent", "partial_bundles", "bundled", "progressive"] as const;

export type TestCouplingMode = (typeof TEST_COUPLING_MODES)[number];

export type ResponseInputMode = "choice" | "short-text" | "long-text" | "unsupported";

export type SubmissionOutcome = "correct" | "incorrect" | "ungraded" | "skipped";

type ProblemResponseFields = {
    response_kind?: unknown;
    answer_status?: unknown;
    choices?: string[] | null;
    answer_index?: number | null;
};

type SubmissionOutcomeFields = {
    skipped?: boolean | null;
    is_correct?: boolean | null;
};

export function isResponseKind(value: unknown): value is ResponseKind {
    return typeof value === "string" && (RESPONSE_KINDS as readonly string[]).includes(value);
}

export function isAnswerStatus(value: unknown): value is AnswerStatus {
    return typeof value === "string" && (ANSWER_STATUSES as readonly string[]).includes(value);
}

export function isProblemCouplingKind(value: unknown): value is ProblemCouplingKind {
    return typeof value === "string" && (PROBLEM_COUPLING_KINDS as readonly string[]).includes(value);
}

export function isTestCouplingMode(value: unknown): value is TestCouplingMode {
    return typeof value === "string" && (TEST_COUPLING_MODES as readonly string[]).includes(value);
}

/**
 * Human-readable badge label for a non-standalone problem's coupling kind,
 * or `null` when the problem is standalone.
 */
export function couplingBadgeLabel(
    kind: ProblemCouplingKind | string | null | undefined,
    standalone: boolean | null | undefined,
): string | null {
    if (standalone !== false) return null;
    switch (kind) {
        case "relay":
            return "Relay";
        case "cycle":
            return "Linked cycle";
        case "shared_context":
            return "Requires round context";
        case "whole_test_only":
            return "Whole test only";
        default:
            return "Linked set";
    }
}

/**
 * Human-readable badge label for whole-paper coupled test modes (`bundled` /
 * `progressive`), or `null` for independent / partially bundled papers.
 */
export function testCouplingBadgeLabel(mode: TestCouplingMode | string | null | undefined): string | null {
    switch (mode) {
        case "bundled":
            return "Bundled";
        case "progressive":
            return "Progressive";
        default:
            return null;
    }
}

/**
 * Resolve a problem's response kind at the application boundary. Persisted problem
 * metadata wins; the choices fallback exists only for legacy rows and is never
 * written back by runtime code.
 */
export function resolveResponseKind(problem: ProblemResponseFields): ResponseKind {
    if (isResponseKind(problem.response_kind)) return problem.response_kind;
    if (isMultipleChoice(problem.choices)) return "mcq";
    if (problem.choices?.length === 1) return "short_answer";
    return "unknown";
}

export function inputModeFor(kind: ResponseKind): ResponseInputMode {
    switch (kind) {
        case "mcq":
            return "choice";
        case "short_answer":
        case "estimation":
        case "unknown":
            return "short-text";
        case "proof":
            return "long-text";
        case "construction":
        case "interactive":
            return "unsupported";
    }
}

/** True only when metadata says a key is known and the overloaded key is usable. */
export function hasComparableAnswer(problem: ProblemResponseFields): boolean {
    if (problem.answer_status !== "known") return false;
    const index = problem.answer_index;
    return Number.isInteger(index) && index != null && index >= 0 && index < (problem.choices?.length ?? 0);
}

/** Missing-answer contribution flows include ambiguity, never inapplicability. */
export function isReferenceAnswerMissing(problem: ProblemResponseFields): boolean {
    return problem.answer_status === "source_missing" || problem.answer_status === "needs_review";
}

export function submissionOutcome(submission: SubmissionOutcomeFields): SubmissionOutcome {
    if (submission.skipped === true) return "skipped";
    if (submission.is_correct === true) return "correct";
    if (submission.is_correct === false) return "incorrect";
    return "ungraded";
}
