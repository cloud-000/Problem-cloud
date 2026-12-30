import { describe, expect, test } from "bun:test";
import {
    AMC_10_12_RULE_SUMMARY,
    AMC_8_RULE_SUMMARY,
    AIME_RULE_SUMMARY,
    classifyTestSessionKind,
    computeContestScore,
    computePastSessionScore,
    contestScoringRuleForMockTemplate,
    contestScoringRuleForSeries,
    detectContestScoringKind,
    formatMockTestName,
    formatScoreNumber,
    isOlympiadProofContest,
    isProofContest,
    summarizeInProgressDraft,
} from "./contest-scoring";

describe("contest-scoring", () => {
    test("formats integers without decimals and halves with one decimal place", () => {
        expect(formatScoreNumber(96)).toBe("96");
        expect(formatScoreNumber(40.5)).toBe("40.5");
        expect(formatScoreNumber(37.5)).toBe("37.5");
        expect(formatScoreNumber(150)).toBe("150");
        expect(formatScoreNumber(0)).toBe("0");
    });

    test("computes official AMC 10 and AMC 12 scores (6*correct + 1.5*blank out of 150)", () => {
        const partial = computeContestScore({
            correct: 1,
            incorrect: 1,
            skipped: 23,
            total: 25,
            seriesName: "AMC 10",
            testName: "2024 AMC 10A",
        });
        expect(partial.kind).toBe("amc10_12");
        expect(partial.score).toBe(40.5);
        expect(partial.maxScore).toBe(150);
        expect(partial.formatted).toBe("40.5 / 150");
        expect(partial.isOfficialFormula).toBe(true);
        expect(partial.ruleSummary).toBe(AMC_10_12_RULE_SUMMARY);

        const integerScore = computeContestScore({
            correct: 15,
            incorrect: 6,
            skipped: 4,
            total: 25,
            seriesName: "AMC 12",
            testName: "2023 AMC 12B",
        });
        expect(integerScore.score).toBe(96);
        expect(integerScore.formatted).toBe("96 / 150");

        const allBlank = computeContestScore({
            correct: 0,
            incorrect: 0,
            skipped: 25,
            total: 25,
            testName: "2022 AMC 10B",
        });
        expect(allBlank.score).toBe(37.5);
        expect(allBlank.formatted).toBe("37.5 / 150");

        const perfect = computeContestScore({
            correct: 25,
            incorrect: 0,
            skipped: 0,
            total: 25,
            seriesName: "AMC 12",
        });
        expect(perfect.score).toBe(150);
        expect(perfect.formatted).toBe("150 / 150");
    });

    test("computes AMC 8 (out of 25) and AIME (out of 15) official scores", () => {
        const amc8 = computeContestScore({
            correct: 19,
            incorrect: 4,
            skipped: 2,
            total: 25,
            seriesName: "AMC 8",
            testName: "2024 AMC 8",
        });
        expect(amc8.kind).toBe("amc8");
        expect(amc8.formatted).toBe("19 / 25");
        expect(amc8.ruleSummary).toBe(AMC_8_RULE_SUMMARY);

        const aime = computeContestScore({
            correct: 11,
            incorrect: 2,
            skipped: 2,
            total: 15,
            seriesName: "AIME",
            testName: "2024 AIME I",
        });
        expect(aime.kind).toBe("aime");
        expect(aime.formatted).toBe("11 / 15");
        expect(aime.ruleSummary).toBe(AIME_RULE_SUMMARY);
    });

    test("uses plain correct/total for custom timed sets and other contests", () => {
        const timedSet = computeContestScore({
            correct: 3,
            incorrect: 1,
            skipped: 1,
            total: 5,
            seriesName: "AMC 10",
            isCustomSet: true,
        });
        expect(timedSet.kind).toBe("plain");
        expect(timedSet.formatted).toBe("3 / 5");
        expect(timedSet.isOfficialFormula).toBe(false);

        // Even a 25-problem custom set shouldn't apply AMC mock formula.
        expect(
            detectContestScoringKind({
                seriesName: "AMC 10",
                problemCount: 25,
                isCustomSet: true,
            }),
        ).toBe("plain");

        const sprint = computeContestScore({
            correct: 24,
            incorrect: 3,
            skipped: 3,
            total: 30,
            seriesName: "MATHCOUNTS",
            testName: "2024 Chapter Sprint",
        });
        expect(sprint.kind).toBe("plain");
        expect(sprint.formatted).toBe("24 / 30");
    });

    test("returns pre-start scoring rules for AMC 10/12, AMC 8, and AIME", () => {
        expect(contestScoringRuleForSeries("AMC 10", 25)).toBe(AMC_10_12_RULE_SUMMARY);
        expect(contestScoringRuleForSeries("AMC 12")).toBe(AMC_10_12_RULE_SUMMARY);
        expect(contestScoringRuleForSeries("AMC 8", 25)).toBe(AMC_8_RULE_SUMMARY);
        expect(contestScoringRuleForSeries("AIME", 15)).toBe(AIME_RULE_SUMMARY);
        expect(contestScoringRuleForSeries("MATHCOUNTS", 30)).toBeNull();
    });

    test("derives official past-session scores even when submitted early", () => {
        // Early-submitted AMC 10A mock: 1 correct, 1 wrong, 23 unattempted -> 40.5 / 150
        const amcPast = computePastSessionScore({
            name: "2025 AMC 10A",
            settings: { format: "test", testId: 101 } as never,
            times_correct: 1,
            times_reviewed: 2,
            times_seen: 2,
        });
        expect(amcPast.formatted).toBe("40.5 / 150");
        expect(amcPast.isOfficialFormula).toBe(true);

        // Custom timed set keeps its problemIds total
        const timedPast = computePastSessionScore({
            name: "AMC 10 #18–25 Drill",
            settings: { format: "test", testId: null, problemIds: [1, 2, 3, 4, 5] } as never,
            times_correct: 3,
            times_reviewed: 4,
            times_seen: 5,
        });
        expect(timedPast.formatted).toBe("3 / 5");
        expect(timedPast.isOfficialFormula).toBe(false);
    });

    test("detects proof-only olympiad contests separately from shorter tournament Proof rounds", () => {
        expect(isProofContest({ seriesName: "USAMO" })).toBe(true);
        expect(isProofContest({ seriesName: "USAJMO" })).toBe(true);
        expect(isProofContest({ seriesName: "USAMTS" })).toBe(true);
        expect(isProofContest({ seriesName: "MPFG Olympiad" })).toBe(true);
        expect(isProofContest({ seriesName: "IMO" })).toBe(true);
        expect(isProofContest({ seriesName: "HMMT", format: "Proof" })).toBe(true);
        expect(isProofContest({ seriesName: "AMC 10" })).toBe(false);
        expect(isProofContest({ seriesName: "AIME" })).toBe(false);
        expect(isProofContest({ seriesName: "MATHCOUNTS", format: "Sprint" })).toBe(false);

        expect(isOlympiadProofContest({ seriesName: "USAMO" })).toBe(true);
        expect(isOlympiadProofContest({ seriesName: "HMIC" })).toBe(true);
        expect(isOlympiadProofContest({ seriesName: "Putnam" })).toBe(true);
        expect(isOlympiadProofContest({ seriesName: "HMMT", format: "Proof" })).toBe(false);
        expect(isOlympiadProofContest({ seriesName: "CHMMC", format: "Proof" })).toBe(false);
    });

    test("avoids duplicate years in auto-generated mock titles", () => {
        expect(formatMockTestName("2026 AMC 10A", 2026)).toBe("2026 AMC 10A");
        expect(formatMockTestName("AMC 10A", 2026)).toBe("AMC 10A (2026)");
        expect(formatMockTestName("Custom Paper", null)).toBe("Custom Paper");
    });

    test("summarizes in-progress local test drafts with answered count and remaining time", () => {
        const summary = summarizeInProgressDraft(
            {
                historyIndex: 1,
                segmentIndex: 0,
                answers: [
                    { problemId: 1, selectedChoice: 2, answer: "", elapsedMs: 30_000, flagged: false },
                    { problemId: 2, selectedChoice: null, answer: "42", elapsedMs: 55_000, flagged: true },
                    { problemId: 3, selectedChoice: null, answer: "", elapsedMs: 0, flagged: false },
                ],
            },
            900,
        );
        expect(summary).toEqual({
            answered: 2,
            total: 3,
            elapsedMs: 85_000,
            remainingMs: 815_000,
        });

        expect(summarizeInProgressDraft(null, 900)).toBeNull();
    });

    test("scores full-length generated AMC/AIME mocks with official contest formulas and classifies session kinds", () => {
        expect(contestScoringRuleForMockTemplate("mock_amc12", 25)).toBe(AMC_10_12_RULE_SUMMARY);
        expect(contestScoringRuleForMockTemplate("mock_amc10", 20)).toBeNull();
        expect(contestScoringRuleForMockTemplate("mock_aime", 15)).toBe(AIME_RULE_SUMMARY);
        expect(contestScoringRuleForMockTemplate("ladder_5", 5)).toBeNull();

        const generatedAmcPast = computePastSessionScore({
            name: "Friday Mock AMC 12",
            settings: {
                format: "test",
                testId: null,
                mockTemplateId: "mock_amc12",
                problemIds: Array.from({ length: 25 }, (_, i) => i + 1),
            } as never,
            times_correct: 15,
            times_reviewed: 21,
            times_seen: 25,
        });
        expect(generatedAmcPast.kind).toBe("amc10_12");
        expect(generatedAmcPast.formatted).toBe("96 / 150");
        expect(generatedAmcPast.isOfficialFormula).toBe(true);

        const generatedAimeLive = computeContestScore({
            correct: 10,
            incorrect: 3,
            skipped: 2,
            total: 15,
            isCustomSet: true,
            mockTemplateId: "mock_aime",
        });
        expect(generatedAimeLive.kind).toBe("aime");
        expect(generatedAimeLive.formatted).toBe("10 / 15");

        expect(
            classifyTestSessionKind({
                name: "2024 AIME I",
                settings: { format: "test", testId: 42 } as never,
            }),
        ).toBe("official");
        expect(
            classifyTestSessionKind({
                name: "Custom Named Mock",
                settings: { format: "test", testId: null, mockTemplateId: "mock_aime", problemIds: [1] } as never,
            }),
        ).toBe("generated");
        expect(
            classifyTestSessionKind({
                name: "Generated Mock AMC 10",
                settings: { format: "test", testId: null, problemIds: [1] } as never,
            }),
        ).toBe("generated");
        expect(
            classifyTestSessionKind({
                name: "AMC 10 #18–25 Drill",
                settings: { format: "test", testId: null, problemIds: [1] } as never,
            }),
        ).toBe("set");
    });
});
