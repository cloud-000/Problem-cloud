import {
    applyDraftPatch,
    finalizeSessionEntry,
    type PracticeSessionModel,
    type SessionEntry,
} from "#lib/practice/session-model.js";
import type { PracticeSessionStore } from "#lib/practice/session-store.js";
import type { PracticeAnswerState } from "./practice-state";

export type OverlayAttemptState = {
    draftAnswer: string;
    selectedChoice: number | null;
    eliminatedChoices: number[];
    wrongAnswers: string[];
    wrongLabels: string[];
    hintsUsed: number;
    assisted: boolean;
    submitted: boolean;
    correct: boolean | null;
    gaveUp: boolean;
    elapsedMs: number;
    submissionId: number | null;
};

export type TransientOverlay =
    | {
          kind: "problem";
          problemId: number;
          canonicalId: number;
          scratchKey: string;
          backLabel: string;
          state: OverlayAttemptState;
      }
    | {
          kind: "retry";
          problemId: number;
          canonicalId: number;
          queueIds: number[];
          queueIndex: number;
          scratchKey: string;
          backLabel: string;
          state: OverlayAttemptState;
      };

export type StageContext = {
    overlay: TransientOverlay | null;
    session: PracticeSessionModel | null;
    entry: SessionEntry | null;
    store: PracticeSessionStore | null;
};

export function stageTargetKey(
    overlay: Pick<TransientOverlay, "scratchKey"> | null,
    entry: Pick<SessionEntry, "id"> | null,
): string | null {
    if (overlay) return `overlay:${overlay.scratchKey}`;
    if (entry) return `entry:${entry.id}`;
    return null;
}

export function isStageTargetMounted(input: {
    hasProblem: boolean;
    mountedStageKey: string | null;
    overlay: Pick<TransientOverlay, "scratchKey"> | null;
    entry: Pick<SessionEntry, "id"> | null;
}): boolean {
    if (!input.hasProblem || !input.mountedStageKey) return false;
    return input.mountedStageKey === stageTargetKey(input.overlay, input.entry);
}

/**
 * Sync the live answer draft from the mounted stage back onto the matching
 * overlay or open session entry. Returns the changed draft payload when an open
 * session entry was mutated and should be persisted, or `null` when nothing
 * changed or the mounted stage does not match the active target (e.g. while an
 * async problem/session switch is in flight).
 */
export function syncStageDraft(
    ctx: StageContext,
    input: {
        hasProblem: boolean;
        mountedStageKey: string | null;
        submitted: boolean;
        draftAnswer: string;
        selectedChoice: number | null;
        eliminatedChoices: readonly number[];
    },
): {
    entryId: string;
    draftAnswer: string;
    selectedChoice: number | null;
    eliminatedChoices: number[];
    elapsedMs: number;
} | null {
    if (
        input.submitted ||
        !isStageTargetMounted({
            hasProblem: input.hasProblem,
            mountedStageKey: input.mountedStageKey,
            overlay: ctx.overlay,
            entry: ctx.entry,
        })
    ) {
        return null;
    }

    const eliminated = [...input.eliminatedChoices];
    if (ctx.overlay) {
        if (!ctx.overlay.state.submitted) {
            ctx.overlay.state.draftAnswer = input.draftAnswer;
            ctx.overlay.state.selectedChoice = input.selectedChoice;
            ctx.overlay.state.eliminatedChoices = eliminated;
        }
        return null;
    }

    const entry = ctx.entry;
    if (!entry || entry.status !== "open") return null;
    const changed =
        input.draftAnswer !== entry.draftAnswer ||
        input.selectedChoice !== entry.selectedChoice ||
        eliminated.length !== entry.eliminatedChoices.length ||
        eliminated.some((v, idx) => v !== entry.eliminatedChoices[idx]);
    if (!changed) return null;

    applyDraftPatch(entry, {
        draftAnswer: input.draftAnswer,
        selectedChoice: input.selectedChoice,
        eliminatedChoices: eliminated,
    });
    return {
        entryId: entry.id,
        draftAnswer: input.draftAnswer,
        selectedChoice: input.selectedChoice,
        eliminatedChoices: eliminated,
        elapsedMs: entry.elapsedMs,
    };
}

export function makeOverlayAttemptState(): OverlayAttemptState {
    return {
        draftAnswer: "",
        selectedChoice: null,
        eliminatedChoices: [],
        wrongAnswers: [],
        wrongLabels: [],
        hintsUsed: 0,
        assisted: false,
        submitted: false,
        correct: null,
        gaveUp: false,
        elapsedMs: 0,
        submissionId: null,
    };
}

export function formatGuessLabel(
    state: Pick<PracticeAnswerState, "selectedChoice" | "answer">,
    isMcq: boolean,
): string {
    if (isMcq && state.selectedChoice != null) {
        return `(${String.fromCharCode(65 + state.selectedChoice)})`;
    }
    return state.answer.trim();
}

export function formatDueLabel(requeueAfter: string | null | undefined): string {
    if (!requeueAfter) return "";
    const diffMs = Date.parse(requeueAfter) - Date.now();
    if (!Number.isFinite(diffMs)) return "";
    if (diffMs <= 0) return "Due now";
    const days = Math.max(1, Math.ceil(diffMs / 86_400_000));
    return days === 1 ? "Re-solve tomorrow" : `Re-solve in ${days}d`;
}

export function isStageAssisted(overlay: TransientOverlay | null, entry: SessionEntry | null): boolean {
    return Boolean(overlay ? overlay.state.assisted : entry?.assisted);
}

export function stageWrongLabels(overlay: TransientOverlay | null, entry: SessionEntry | null): readonly string[] {
    return overlay ? overlay.state.wrongLabels : (entry?.wrongLabels ?? []);
}

export function markStageAssisted(ctx: StageContext): void {
    if (ctx.overlay) {
        if (!ctx.overlay.state.submitted && !ctx.overlay.state.assisted) {
            ctx.overlay.state.assisted = true;
        }
        return;
    }
    if (ctx.entry && ctx.entry.status === "open" && !ctx.entry.assisted) {
        ctx.entry.assisted = true;
        void ctx.store?.updateEntry(ctx.entry.id, { assisted: true });
    }
}

export function recordStageHint(ctx: StageContext, hintLevel: number): void {
    if (ctx.overlay) {
        if (!ctx.overlay.state.submitted) {
            ctx.overlay.state.hintsUsed = hintLevel;
            ctx.overlay.state.assisted = true;
        }
        return;
    }
    if (ctx.entry && ctx.entry.status === "open") {
        ctx.entry.hintsUsed = hintLevel;
        ctx.entry.assisted = true;
        void ctx.store?.updateEntry(ctx.entry.id, {
            hintsUsed: hintLevel,
            assisted: true,
        });
    }
}

export function recordStageWrongTry(
    ctx: StageContext,
    input: {
        triedAnswers: readonly string[];
        guessLabel: string;
        elapsedMs: number;
    },
): void {
    const { triedAnswers, guessLabel, elapsedMs } = input;
    if (ctx.overlay) {
        if (!ctx.overlay.state.submitted) {
            ctx.overlay.state.wrongAnswers = [...triedAnswers];
            if (guessLabel && !ctx.overlay.state.wrongLabels.includes(guessLabel)) {
                ctx.overlay.state.wrongLabels = [...ctx.overlay.state.wrongLabels, guessLabel];
            }
            ctx.overlay.state.elapsedMs = elapsedMs;
        }
        return;
    }
    if (ctx.entry && ctx.entry.status === "open") {
        ctx.entry.wrongAnswers = [...triedAnswers];
        if (guessLabel && !ctx.entry.wrongLabels.includes(guessLabel)) {
            ctx.entry.wrongLabels = [...ctx.entry.wrongLabels, guessLabel];
        }
        ctx.entry.elapsedMs = elapsedMs;
        void ctx.store?.updateEntry(ctx.entry.id, {
            wrongAnswers: ctx.entry.wrongAnswers,
            wrongLabels: ctx.entry.wrongLabels,
            elapsedMs,
        });
    }
}

export function flushStageDraft(
    ctx: StageContext,
    patch: {
        draftAnswer: string;
        selectedChoice: number | null;
        eliminatedChoices: readonly number[];
        elapsedMs: number;
        hintsUsed: number;
    },
    persistNow: boolean,
): void {
    if (ctx.overlay) {
        if (!ctx.overlay.state.submitted) {
            ctx.overlay.state.draftAnswer = patch.draftAnswer;
            ctx.overlay.state.selectedChoice = patch.selectedChoice;
            ctx.overlay.state.eliminatedChoices = [...patch.eliminatedChoices];
            ctx.overlay.state.elapsedMs = patch.elapsedMs;
            ctx.overlay.state.hintsUsed = Math.max(ctx.overlay.state.hintsUsed, patch.hintsUsed);
        }
        return;
    }
    if (!ctx.entry || ctx.entry.status !== "open") return;
    applyDraftPatch(ctx.entry, {
        draftAnswer: patch.draftAnswer,
        selectedChoice: patch.selectedChoice,
        eliminatedChoices: [...patch.eliminatedChoices],
        elapsedMs: patch.elapsedMs,
        hintsUsed: Math.max(ctx.entry.hintsUsed, patch.hintsUsed),
    });
    if (persistNow && ctx.store) {
        void ctx.store.updateEntry(ctx.entry.id, {
            draftAnswer: ctx.entry.draftAnswer,
            selectedChoice: ctx.entry.selectedChoice,
            eliminatedChoices: ctx.entry.eliminatedChoices,
            elapsedMs: ctx.entry.elapsedMs,
            hintsUsed: ctx.entry.hintsUsed,
            assisted: ctx.entry.assisted,
        });
    }
}

export function finalizeStageAttempt(
    ctx: StageContext,
    input: {
        status: "solved" | "incorrect" | "revealed";
        correct: boolean | null;
        gaveUp: boolean;
        elapsedMs: number;
        hintsUsed: number;
    },
): void {
    if (ctx.overlay) {
        ctx.overlay.state.submitted = true;
        ctx.overlay.state.correct = input.correct;
        ctx.overlay.state.gaveUp = input.gaveUp;
        ctx.overlay.state.elapsedMs = input.elapsedMs;
        ctx.overlay.state.hintsUsed = input.hintsUsed;
        return;
    }
    if (!ctx.session || !ctx.entry) return;
    finalizeSessionEntry(ctx.session, ctx.entry.id, {
        status: input.status,
        elapsedMs: input.elapsedMs,
        hintsUsed: input.hintsUsed,
    });
    void ctx.store?.updateEntry(ctx.entry.id, {
        status: ctx.entry.status,
        dismissed: false,
        draftAnswer: ctx.entry.draftAnswer,
        selectedChoice: ctx.entry.selectedChoice,
        eliminatedChoices: ctx.entry.eliminatedChoices,
        wrongAnswers: ctx.entry.wrongAnswers,
        wrongLabels: ctx.entry.wrongLabels,
        hintsUsed: ctx.entry.hintsUsed,
        assisted: ctx.entry.assisted,
        elapsedMs: ctx.entry.elapsedMs,
        completedAt: ctx.entry.completedAt,
    });
}
