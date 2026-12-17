export type FooterMode = "test" | "submitted" | "answering";

export type FooterViewState = {
    mode: FooterMode;
    compact: boolean;
    showBack: boolean;
    backDisabled: boolean;
    showForward: boolean;
    forwardDisabled: boolean;
};

export function deriveFooterViewState(input: {
    gradeImmediately: boolean;
    isLatest: boolean;
    submitted: boolean;
    paused: boolean;
    focusMode: boolean;
    canGoBack: boolean;
    canGoForward?: boolean;
}): FooterViewState {
    const mode: FooterMode = !input.gradeImmediately
        ? "test"
        : input.submitted
          ? "submitted"
          : "answering";
    const canGoForward = input.canGoForward ?? !input.isLatest;
    return {
        mode,
        compact: input.focusMode,
        showBack: !input.focusMode || input.canGoBack,
        backDisabled: !input.canGoBack || (!input.gradeImmediately && input.paused),
        showForward: mode === "test" ? !input.isLatest : !input.focusMode,
        forwardDisabled:
            (!input.gradeImmediately && input.paused) ||
            (mode !== "test" && !canGoForward),
    };
}
