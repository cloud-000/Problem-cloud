import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
import { acknowledgePracticeSettingsOpen } from "#lib/onboarding/index.js";
import type { PracticeOverlayHeader } from "./PracticeTopbar.svelte";
import type { TransientOverlay } from "./practice-stage";

export function deriveOverlayHeader(
    overlay: TransientOverlay | null,
    onExit: () => void,
): PracticeOverlayHeader | null {
    if (!overlay) return null;
    return {
        title: overlay.kind === "retry" ? "Review" : "Problem",
        badge: overlay.kind === "retry" ? "Review" : null,
        backLabel: overlay.backLabel,
        onBack: onExit,
    };
}

export function deriveFooterCaption(
    overlay: TransientOverlay | null,
    headerSessionName: string,
    reviewPosition?: { index: number; total: number } | null,
): string {
    if (overlay?.kind === "retry") return "Review";
    if (overlay?.kind === "problem") return "Standalone problem";
    if (reviewPosition && reviewPosition.total > 1) {
        return `Review · ${reviewPosition.index} / ${reviewPosition.total}`;
    }
    return headerSessionName;
}

export function deriveNextButtonLabel(
    overlay: TransientOverlay | null,
    options?: { isReviewSession?: boolean; atLatest?: boolean },
): string {
    if (overlay) return "Return";
    if (options?.isReviewSession) return options.atLatest ? "Finish" : "Next";
    return "Next";
}

export function buildFallbackMoreOptions(input: {
    showTimer: boolean;
    hideSourceUntilSolved: boolean;
    focusMode: boolean;
    problemReportsEnabled: boolean;
    showSkipInFocus: boolean;
    showDebugOption: boolean;
    debugActive: boolean;
    onOpenPreferences: () => void;
    onToggleTimer: () => void;
    onToggleHideSource: () => void;
    onToggleFocusMode: () => void;
    onReport: () => void;
    onSkip: () => void;
    onToggleDebug: () => void;
}): DropdownOption[] {
    return [
        {
            label: "Practice filters",
            icon: "settings",
            onclick: () => {
                if (utilityPanel.activeView !== "practice-settings") {
                    acknowledgePracticeSettingsOpen();
                }
                utilityPanel.toggle("practice-settings");
            },
        },
        { type: "divider" },
        {
            label: "Solver preferences",
            icon: "tune",
            onclick: input.onOpenPreferences,
        },
        {
            label: input.showTimer ? "Hide timer" : "Show timer",
            icon: "timer",
            onclick: input.onToggleTimer,
        },
        {
            label: input.hideSourceUntilSolved ? "Show source while solving" : "Hide source until solved",
            icon: input.hideSourceUntilSolved ? "visibility" : "visibility_off",
            onclick: input.onToggleHideSource,
        },
        {
            label: input.focusMode ? "Disable Focus Mode" : "Focus Mode",
            icon: input.focusMode ? "center_focus_strong" : "center_focus_weak",
            iconFill: input.focusMode,
            onclick: input.onToggleFocusMode,
        },
        { type: "divider" },
        {
            label: input.problemReportsEnabled ? "Report" : "Report (online only)",
            icon: "report",
            disabled: !input.problemReportsEnabled,
            onclick: input.onReport,
        },
        ...(input.showSkipInFocus
            ? [
                  { type: "divider" as const },
                  {
                      label: "Skip problem",
                      icon: "skip_next",
                      onclick: input.onSkip,
                  },
              ]
            : []),
        ...(input.showDebugOption
            ? [
                  { type: "divider" as const },
                  {
                      label: input.debugActive ? "Disable Debug" : "Debug",
                      icon: "bug_report",
                      onclick: input.onToggleDebug,
                  },
              ]
            : []),
    ];
}
