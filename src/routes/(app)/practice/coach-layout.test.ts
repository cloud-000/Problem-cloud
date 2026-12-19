import { describe, expect, test } from "bun:test";
import { computeEmptyCoachFootprint, STATEMENT_STACK_GAP_PX } from "./coach-layout";

describe("computeEmptyCoachFootprint", () => {
    test("returns 0 when submitted so open solutions never inflate compact Coach", () => {
        expect(
            computeEmptyCoachFootprint({
                submitted: true,
                answerBoxHeight: 650,
                problemRegionHeight: 720,
                statementContentHeight: 180,
            }),
        ).toBe(0);
    });

    test("matches answer box + stack gap for normal unsubmitted problems", () => {
        expect(
            computeEmptyCoachFootprint({
                submitted: false,
                answerBoxHeight: 180,
                problemRegionHeight: 800,
                statementContentHeight: 160,
            }),
        ).toBe(180 + STATEMENT_STACK_GAP_PX);
    });

    test("clamps oversized unsubmitted boxes so the statement is never squished to 48px", () => {
        const region = 600;
        const footprint = computeEmptyCoachFootprint({
            submitted: false,
            answerBoxHeight: 540,
            problemRegionHeight: region,
            statementContentHeight: 240,
        });
        // Keeps at least min(240 + 32, 300) = 272px for the statement shelf
        expect(footprint).toBe(region - 272);
        expect(region - footprint).toBeGreaterThanOrEqual(272);
    });

    test("caps the statement floor at half the region for very long statements", () => {
        const region = 600;
        const footprint = computeEmptyCoachFootprint({
            submitted: false,
            answerBoxHeight: 500,
            problemRegionHeight: region,
            statementContentHeight: 900,
        });
        expect(footprint).toBe(300);
    });
});
