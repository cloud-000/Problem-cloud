import { describe, expect, test } from "bun:test";
import {
    MAX_RECORDED_ELAPSED_MS,
    clampElapsedMs,
    contestBandsForSeries,
    estimateSetMinutes,
    formatPaceDuration,
    isOnTarget,
    isSlowSolve,
    paceStatus,
    resolveSessionTargetPace,
    resolveTargetPace,
} from "./pacing";

describe("contest-band target pacing", () => {
    test("maps AIME problem numbers into calibrated target bands", () => {
        const aime = (num: number) => ({
            n: num - 1,
            tests: { series: { name: "AIME" } },
        });
        expect(resolveTargetPace(aime(1))).toMatchObject({ seconds: 420, origin: "band", label: "AIME #1–3" });
        expect(resolveTargetPace(aime(3))).toMatchObject({ seconds: 420, origin: "band" });
        expect(resolveTargetPace(aime(4))).toMatchObject({ seconds: 600, origin: "band", label: "AIME #4–5" });
        expect(resolveTargetPace(aime(7))).toMatchObject({ seconds: 960, origin: "band", label: "AIME #6–8" });
        expect(resolveTargetPace(aime(10))).toMatchObject({ seconds: 1320, origin: "band", label: "AIME #9–10" });
        expect(resolveTargetPace(aime(14))).toMatchObject({ seconds: 1800, origin: "band", label: "AIME #11–15" });
    });

    test("maps AMC 10/12, AMC 8, and MATHCOUNTS formats", () => {
        expect(resolveTargetPace({ n: 20, tests: { series: { name: "AMC 10" } } }).seconds).toBe(360);
        expect(resolveTargetPace({ n: 17, tests: { series: { name: "AMC 12" } } }).seconds).toBe(270);
        expect(resolveTargetPace({ n: 5, tests: { series: { name: "AMC 8" } } }).seconds).toBe(60);
        expect(
            resolveTargetPace({ n: 0, tests: { format: "Countdown", series: { name: "MATHCOUNTS" } } }).seconds,
        ).toBe(45);
        expect(resolveTargetPace({ n: 0, tests: { format: "Target", series: { name: "MATHCOUNTS" } } }).seconds).toBe(
            180,
        );
        expect(resolveTargetPace({ n: 27, tests: { format: "Sprint", series: { name: "MATHCOUNTS" } } }).seconds).toBe(
            150,
        );
    });

    test("explicit override beats contest band, and rating/fallback cover unknown series", () => {
        const aime5 = { n: 4, tests: { series: { name: "AIME" } }, rating: { rating: 1900 } };
        expect(resolveTargetPace(aime5, 720)).toEqual({
            seconds: 720,
            origin: "override",
            label: "Custom (12m)",
        });

        // Calibrated Elo ladder: d < 3.0 (1100) -> 150s, d < 4.0 (1300) -> 300s,
        // d < 5.25 (1550) -> 540s, d < 6.5 (1800) -> 960s, else 1500s.
        expect(resolveTargetPace({ n: 0, rating: { rating: 1099 } })).toMatchObject({
            seconds: 150,
            origin: "rating",
        });
        expect(resolveTargetPace({ n: 0, rating: { rating: 1100 } })).toMatchObject({
            seconds: 300,
            origin: "rating",
        });
        expect(resolveTargetPace({ n: 0, rating: { rating: 1300 } })).toMatchObject({
            seconds: 540,
            origin: "rating",
        });
        expect(resolveTargetPace({ n: 0, rating: { rating: 1550 } })).toMatchObject({
            seconds: 960,
            origin: "rating",
        });
        expect(resolveTargetPace({ n: 0, rating: { rating: 1800 } })).toMatchObject({
            seconds: 1500,
            origin: "rating",
        });
        expect(resolveTargetPace({ n: 0, rating: { rating: 1900 } })).toMatchObject({
            seconds: 1500,
            origin: "rating",
        });
        expect(resolveTargetPace({ n: 0 })).toMatchObject({
            seconds: 600,
            origin: "fallback",
        });
    });

    test("resolveSessionTargetPace respects off/auto/custom modes", () => {
        const aime4 = { n: 3, tests: { series: { name: "AIME" } } };
        expect(resolveSessionTargetPace(aime4, "off", 300)).toBeNull();
        expect(resolveSessionTargetPace(aime4, "auto", 300)?.seconds).toBe(600);
        expect(resolveSessionTargetPace(aime4, undefined)?.seconds).toBe(600);
        expect(resolveSessionTargetPace(aime4, "custom", 480)?.seconds).toBe(480);
    });

    test("classifies pace states, on-target (<= 1.0x), and slow solves (>= 1.5x)", () => {
        expect(paceStatus(479_000, 600)).toBe("on_pace");
        expect(paceStatus(480_000, 600)).toBe("approaching");
        expect(paceStatus(600_000, 600)).toBe("over");
        expect(paceStatus(899_000, 600)).toBe("over");
        expect(paceStatus(900_000, 600)).toBe("slow");
        expect(isOnTarget(480_000, 600)).toBe(true);
        expect(isOnTarget(600_000, 600)).toBe(true);
        expect(isOnTarget(600_001, 600)).toBe(false);
        expect(isOnTarget(750_000, 600)).toBe(false);
        expect(isSlowSolve(900_000, 600)).toBe(true);
        expect(isSlowSolve(899_000, 600)).toBe(false);
    });

    test("clamps recorded elapsed times to [0, MAX_RECORDED_ELAPSED_MS]", () => {
        expect(MAX_RECORDED_ELAPSED_MS).toBe(2 * 60 * 60 * 1000);
        expect(clampElapsedMs(-5000)).toBe(0);
        expect(clampElapsedMs(Number.NaN)).toBe(0);
        expect(clampElapsedMs(12_345.6)).toBe(12_346);
        expect(clampElapsedMs(MAX_RECORDED_ELAPSED_MS)).toBe(MAX_RECORDED_ELAPSED_MS);
        expect(clampElapsedMs(12 * 60 * 60 * 1000)).toBe(MAX_RECORDED_ELAPSED_MS);
    });

    test("estimates sensible pooled set durations from contest bands", () => {
        expect(estimateSetMinutes({ seriesName: "AIME", problemNumbers: [1, 5], count: 5 })).toBe(40);
        expect(estimateSetMinutes({ seriesName: "AIME", problemNumbers: [6, 10], count: 4 })).toBe(75);
        expect(estimateSetMinutes({ seriesName: "AMC 10", problemNumbers: [18, 25], count: 5 })).toBe(25);
        expect(
            estimateSetMinutes({
                seriesName: "AIME",
                problemNumbers: [1, 5],
                count: 5,
                overridePerProblemSeconds: 720,
            }),
        ).toBe(60);
    });

    test("formats durations cleanly", () => {
        expect(formatPaceDuration(45)).toBe("45s");
        expect(formatPaceDuration(270)).toBe("4m 30s");
        expect(formatPaceDuration(600)).toBe("10m");
        expect(formatPaceDuration(4500)).toBe("1h 15m");
        expect(formatPaceDuration(544 * 60 + 26)).toBe("9h 04m");
        expect(formatPaceDuration(7200)).toBe("2h");
    });

    test("returns null bands for unrecognized series", () => {
        expect(contestBandsForSeries("Putnam")).toBeNull();
    });
});
