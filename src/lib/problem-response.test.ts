import { describe, expect, test } from "bun:test";
import {
    ANSWER_STATUSES,
    PROBLEM_COUPLING_KINDS,
    RESPONSE_KINDS,
    TEST_COUPLING_MODES,
    couplingBadgeLabel,
    hasComparableAnswer,
    inputModeFor,
    isAnswerStatus,
    isProblemCouplingKind,
    isReferenceAnswerMissing,
    isResponseKind,
    isTestCouplingMode,
    resolveResponseKind,
    submissionOutcome,
    testCouplingBadgeLabel,
} from "./problem-response";

describe("response metadata values", () => {
    test("accepts every declared value and rejects invalid database strings", () => {
        for (const kind of RESPONSE_KINDS) expect(isResponseKind(kind)).toBe(true);
        for (const status of ANSWER_STATUSES) expect(isAnswerStatus(status)).toBe(true);

        for (const value of [null, undefined, "", "essay", 1]) {
            expect(isResponseKind(value)).toBe(false);
        }
        for (const value of [null, undefined, "", "missing", false]) {
            expect(isAnswerStatus(value)).toBe(false);
        }
    });
});

describe("resolveResponseKind", () => {
    test("uses valid problem metadata before any legacy inference", () => {
        expect(
            resolveResponseKind({
                response_kind: "proof",
                choices: ["not", "an", "mcq"],
            }),
        ).toBe("proof");
    });

    test("infers legacy choice shapes without treating a lone key as MCQ", () => {
        expect(resolveResponseKind({ choices: ["A", "B"] })).toBe("mcq");
        expect(resolveResponseKind({ choices: ["42"] })).toBe("short_answer");
        expect(resolveResponseKind({ choices: [] })).toBe("unknown");
        expect(resolveResponseKind({ choices: null })).toBe("unknown");
    });

    test("ignores invalid metadata and never infers proof from answer status", () => {
        expect(
            resolveResponseKind({
                response_kind: "essay",
                answer_status: "not_applicable",
                choices: null,
            }),
        ).toBe("unknown");
    });
});

describe("inputModeFor", () => {
    test("maps every response kind to its initial capture mode", () => {
        expect(RESPONSE_KINDS.map((kind) => [kind, inputModeFor(kind)])).toEqual([
            ["mcq", "choice"],
            ["short_answer", "short-text"],
            ["proof", "long-text"],
            ["construction", "unsupported"],
            ["estimation", "short-text"],
            ["interactive", "unsupported"],
            ["unknown", "short-text"],
        ]);
    });
});

describe("reference-answer coverage", () => {
    test("requires known status and an in-range key", () => {
        expect(
            hasComparableAnswer({
                answer_status: "known",
                choices: ["A", "B"],
                answer_index: 1,
            }),
        ).toBe(true);
        expect(
            hasComparableAnswer({
                answer_status: "known",
                choices: ["42"],
                answer_index: 0,
            }),
        ).toBe(true);
        expect(
            hasComparableAnswer({
                answer_status: "known",
                choices: ["A"],
                answer_index: 1,
            }),
        ).toBe(false);
        expect(
            hasComparableAnswer({
                answer_status: "source_missing",
                choices: ["A"],
                answer_index: 0,
            }),
        ).toBe(false);
    });

    test("only missing and review statuses enter contribution flows", () => {
        expect(isReferenceAnswerMissing({ answer_status: "source_missing" })).toBe(true);
        expect(isReferenceAnswerMissing({ answer_status: "needs_review" })).toBe(true);
        expect(isReferenceAnswerMissing({ answer_status: "known" })).toBe(false);
        expect(isReferenceAnswerMissing({ answer_status: "not_applicable" })).toBe(false);
        expect(isReferenceAnswerMissing({ answer_status: "invalid" })).toBe(false);
        expect(isReferenceAnswerMissing({ answer_status: null })).toBe(false);
    });
});

describe("submissionOutcome", () => {
    test("resolves all four persisted outcomes without boolean truthiness", () => {
        expect(submissionOutcome({ skipped: true, is_correct: null })).toBe("skipped");
        expect(submissionOutcome({ skipped: false, is_correct: null })).toBe("ungraded");
        expect(submissionOutcome({ skipped: false, is_correct: true })).toBe("correct");
        expect(submissionOutcome({ skipped: false, is_correct: false })).toBe("incorrect");
    });

    test("skip wins over inconsistent correctness and absent values are ungraded", () => {
        expect(submissionOutcome({ skipped: true, is_correct: false })).toBe("skipped");
        expect(submissionOutcome({})).toBe("ungraded");
    });
});

describe("coupling metadata & badges", () => {
    test("validates problem coupling kinds and test coupling modes", () => {
        for (const kind of PROBLEM_COUPLING_KINDS) expect(isProblemCouplingKind(kind)).toBe(true);
        for (const mode of TEST_COUPLING_MODES) expect(isTestCouplingMode(mode)).toBe(true);

        for (const bad of [null, undefined, "", "chained", 1]) {
            expect(isProblemCouplingKind(bad)).toBe(false);
            expect(isTestCouplingMode(bad)).toBe(false);
        }
    });

    test("couplingBadgeLabel returns null for standalone problems and maps non-standalone kinds", () => {
        expect(couplingBadgeLabel("relay", true)).toBeNull();
        expect(couplingBadgeLabel("relay", null)).toBeNull();
        expect(couplingBadgeLabel("relay", undefined)).toBeNull();

        expect(couplingBadgeLabel("relay", false)).toBe("Relay");
        expect(couplingBadgeLabel("cycle", false)).toBe("Linked cycle");
        expect(couplingBadgeLabel("shared_context", false)).toBe("Requires round context");
        expect(couplingBadgeLabel("whole_test_only", false)).toBe("Whole test only");
        expect(couplingBadgeLabel(null, false)).toBe("Linked set");
        expect(couplingBadgeLabel(undefined, false)).toBe("Linked set");
    });

    test("testCouplingBadgeLabel signposts bundled and progressive papers only", () => {
        expect(testCouplingBadgeLabel("bundled")).toBe("Bundled");
        expect(testCouplingBadgeLabel("progressive")).toBe("Progressive");
        expect(testCouplingBadgeLabel("independent")).toBeNull();
        expect(testCouplingBadgeLabel("partial_bundles")).toBeNull();
        expect(testCouplingBadgeLabel(null)).toBeNull();
        expect(testCouplingBadgeLabel(undefined)).toBeNull();
    });
});
