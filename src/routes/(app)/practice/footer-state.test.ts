import { describe, expect, test } from "bun:test";
import { deriveFooterViewState } from "./footer-state";

const base = {
    gradeImmediately: true,
    isLatest: true,
    submitted: false,
    paused: false,
    focusMode: false,
    canGoBack: true,
    canGoForward: false,
};

describe("footer view state", () => {
    for (const [input, mode] of [
        [{ ...base, gradeImmediately: false }, "test"],
        [{ ...base, isLatest: false, canGoForward: true, submitted: false }, "answering"],
        [{ ...base, isLatest: false, canGoForward: true, submitted: true }, "submitted"],
        [{ ...base, submitted: true }, "submitted"],
        [base, "answering"],
    ] as const) {
        test(`derives ${mode} mode`, () => {
            expect(deriveFooterViewState(input).mode).toBe(mode);
        });
    }

    test("keeps Back and Forward fixed at boundaries in practice and preserves test behavior", () => {
        const middle = deriveFooterViewState({
            ...base,
            isLatest: false,
            canGoBack: true,
            canGoForward: true,
        });
        expect(middle.showBack).toBe(true);
        expect(middle.backDisabled).toBe(false);
        expect(middle.showForward).toBe(true);
        expect(middle.forwardDisabled).toBe(false);

        const first = deriveFooterViewState({
            ...base,
            isLatest: false,
            canGoBack: false,
            canGoForward: true,
        });
        expect(first.showBack).toBe(true);
        expect(first.backDisabled).toBe(true);
        expect(first.showForward).toBe(true);
        expect(first.forwardDisabled).toBe(false);

        const latest = deriveFooterViewState({
            ...base,
            isLatest: true,
            canGoBack: true,
            canGoForward: false,
        });
        expect(latest.showForward).toBe(true);
        expect(latest.forwardDisabled).toBe(true);

        expect(deriveFooterViewState({ ...base, paused: true }).backDisabled).toBe(false);
        expect(
            deriveFooterViewState({ ...base, gradeImmediately: false, paused: true }).backDisabled,
        ).toBe(true);
        expect(
            deriveFooterViewState({
                ...base,
                gradeImmediately: false,
                isLatest: false,
                paused: true,
            }).forwardDisabled,
        ).toBe(true);

        expect(deriveFooterViewState({ ...base, focusMode: true, canGoBack: false }).showBack).toBe(false);
        expect(deriveFooterViewState({ ...base, focusMode: true }).compact).toBe(true);
        expect(
            deriveFooterViewState({ ...base, gradeImmediately: false, isLatest: false }).showForward,
        ).toBe(true);
    });
});
