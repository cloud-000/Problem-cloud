import { MediaQuery } from "svelte/reactivity";
import type { ProblemRow } from "#lib/library.js";
import type { AIChatQuickAction } from "#lib/components/ai-chat/index.js";
import { anchorFor } from "#lib/ai/session/anchor.js";
import { PROBLEM_REVIEW_ACTIONS, PROBLEM_SUPPORT_ACTIONS } from "#lib/ai/quick-actions.js";
import { FIRST_HINT_PROMPT, NEXT_HINT_PROMPT, adaptiveHintAction, isHintActionId } from "#lib/ai/hints.js";
import { coach } from "#lib/state/coach.svelte.js";
import { utilityPanel } from "#lib/state/utility-panel.svelte.js";
import {
    openTrainerAnchor,
    releasedTrainerAnchor,
    trainerAnchorLeft,
    trainerAnchorWork,
    type TrainerCoachAnchor,
} from "./coach-anchor";
import {
    computeEmptyCoachFootprint,
    MIN_COACH_TRANSCRIPT_PX,
    MIN_STATEMENT_SHELF_PX,
    STATEMENT_SHELF_OVERHEAD_PX,
} from "./coach-layout";

export type PracticeCoachDeps = {
    getCoachCapability: () => boolean;
    getProblem: () => ProblemRow | null;
    getPaused: () => boolean;
    getSubmitted: () => boolean;
    getCurrentSessionNumericId: () => number | null;
    onHintTaken: (nextLevel: number) => void;
    onAssistantReplied: () => void;
};

/**
 * Owns inline Coach mode, work-thread anchor lifecycle, adaptive hint tracking,
 * and statement-shelf height calculations when Coach expands below the problem.
 */
export class PracticeCoachController {
    coachModeProblemId = $state<number | null>(null);
    coachComposer = $state<HTMLTextAreaElement | null>(null);
    coachAnchor = $state<TrainerCoachAnchor>(releasedTrainerAnchor());
    statementCollapsed = $state(false);

    // Hints
    hintLevel = $state(0);
    hintFlashToken = $state(0);

    // Shelf measurements
    problemRegionHeight = $state(0);
    answerBoxHeight = $state(0);
    coachCompactHeight = $state(0);
    coachChromeHeight = $state(0);
    statementContent = $state<HTMLDivElement | undefined>(undefined);
    statementContentHeight = $state(0);
    answerStatementPosition = $state({ marginTop: 0, precedingHeight: 0 });

    #deps: PracticeCoachDeps;
    #reducedMotion = new MediaQuery("(prefers-reduced-motion: reduce)", false);
    #mobileQuery = new MediaQuery("(max-width: 767px)", false);

    constructor(deps: PracticeCoachDeps) {
        this.#deps = deps;
    }

    get isMobile(): boolean {
        return this.#mobileQuery.current;
    }

    get panelIntro() {
        return this.#reducedMotion.current ? { duration: 0 } : { y: 4, delay: 40, duration: 160 };
    }

    get panelOutro() {
        return { duration: this.#reducedMotion.current ? 0 : 100 };
    }

    get available(): boolean {
        return this.#deps.getCoachCapability() && coach.enabled;
    }

    get modeAvailable(): boolean {
        return this.available && Boolean(this.#deps.getProblem());
    }

    get active(): boolean {
        const problem = this.#deps.getProblem();
        return this.modeAvailable && this.coachModeProblemId === problem?.id;
    }

    get expanded(): boolean {
        return this.active && (coach.messages.length > 0 || coach.historyViewOpen);
    }

    get hintsAvailable(): boolean {
        return this.modeAvailable;
    }

    get quickActions(): AIChatQuickAction[] {
        if (this.#deps.getSubmitted()) {
            return [...PROBLEM_REVIEW_ACTIONS];
        }
        const hasAssistantReply = coach.messages.some((m) => m.role === "assistant");
        return [adaptiveHintAction(hasAssistantReply), ...PROBLEM_SUPPORT_ACTIONS];
    }

    get emptyCoachFootprint(): number {
        return computeEmptyCoachFootprint({
            submitted: this.#deps.getSubmitted(),
            answerBoxHeight: this.answerBoxHeight,
            problemRegionHeight: this.problemRegionHeight,
            statementContentHeight: this.statementContentHeight,
        });
    }

    get compactStatementShelfHeight(): number {
        return Math.max(0, this.problemRegionHeight - Math.max(this.coachCompactHeight, this.emptyCoachFootprint));
    }

    get compactStatementMarginTop(): number {
        if (this.#deps.getSubmitted()) return 0;
        return Math.max(
            0,
            Math.min(
                this.answerStatementPosition.marginTop,
                this.compactStatementShelfHeight -
                    this.answerStatementPosition.precedingHeight -
                    this.statementContentHeight,
            ),
        );
    }

    get statementShelfHeight(): string {
        const maxShelfVh = this.isMobile ? "26dvh" : "42dvh";
        const maxShelfRem = this.isMobile ? "13rem" : "22rem";
        const shelfOverhead = this.isMobile ? 44 : STATEMENT_SHELF_OVERHEAD_PX;
        if (this.expanded) {
            if (this.statementCollapsed) return `${MIN_STATEMENT_SHELF_PX}px`;
            const contentPart =
                this.statementContentHeight > 0 ? `${this.statementContentHeight + shelfOverhead}px` : maxShelfRem;
            const remaining = Math.max(
                MIN_STATEMENT_SHELF_PX,
                this.problemRegionHeight - this.coachChromeHeight - MIN_COACH_TRANSCRIPT_PX,
            );
            return `min(${contentPart}, ${maxShelfVh}, ${maxShelfRem}, ${remaining}px)`;
        }
        if (this.active && this.problemRegionHeight > 0) {
            return `${this.compactStatementShelfHeight}px`;
        }
        return "100%";
    }

    measureCompactCoach = (height: number | undefined): void => {
        if (!this.expanded && height != null) this.coachCompactHeight = height;
    };

    measureAnswerBox = (height: number | undefined): void => {
        if (height != null && height > 0) this.answerBoxHeight = height;
    };

    resetForProblem(hintsUsed: number): void {
        this.coachModeProblemId = null;
        this.statementCollapsed = false;
        this.hintLevel = hintsUsed;
        this.hintFlashToken = 0;
        this.answerBoxHeight = 0;
        this.answerStatementPosition = { marginTop: 0, precedingHeight: 0 };
    }

    closeMode(): void {
        this.coachModeProblemId = null;
    }

    closeIfEmpty(): void {
        if (!this.expanded) {
            this.coachModeProblemId = null;
        }
    }

    flashHint(): void {
        this.hintFlashToken += 1;
    }

    markAnchorSkipped(problemId: number): void {
        if (this.coachAnchor.problemId === problemId) {
            this.coachAnchor.skipped = true;
        }
    }

    markAnchorSubmitted(problemId: number | undefined, submitted: boolean): void {
        if (this.coachAnchor.problemId !== problemId || !submitted) return;
        this.coachAnchor.submitted = true;
    }

    releaseIfProblemLeft(onScreenProblemId: number | undefined): void {
        if (!trainerAnchorLeft(this.coachAnchor, onScreenProblemId)) return;
        const state = trainerAnchorWork(this.coachAnchor);
        this.coachModeProblemId = null;
        this.coachAnchor = releasedTrainerAnchor();
        void coach.releaseWorkAnchor(state);
    }

    releaseOnDestroy(): void {
        if (this.coachAnchor.problemId == null) return;
        void coach.releaseWorkAnchor(trainerAnchorWork(this.coachAnchor));
    }

    checkAssistantActivity(): void {
        if (this.active && coach.messages.some((m) => m.role === "assistant")) {
            this.#deps.onAssistantReplied();
        }
    }

    setMode(enabled: boolean): Promise<void> {
        const problem = this.#deps.getProblem();
        if (!problem || !this.modeAvailable) return Promise.resolve();
        if (enabled && this.#deps.getPaused()) return Promise.resolve();
        if (enabled && !this.active && this.statementContent?.parentElement) {
            const stack = this.statementContent.parentElement;
            const top =
                this.statementContent.getBoundingClientRect().top - stack.getBoundingClientRect().top + stack.scrollTop;
            const marginTop = this.statementContent.previousElementSibling
                ? parseFloat(getComputedStyle(this.statementContent).marginTop)
                : top;
            this.answerStatementPosition = {
                marginTop,
                precedingHeight: top - marginTop,
            };
        }
        this.coachModeProblemId = enabled ? problem.id : null;
        if (!enabled) return Promise.resolve();
        if (utilityPanel.activeView === "coach") utilityPanel.close(false);
        this.coachAnchor = openTrainerAnchor(this.coachAnchor, problem.id, this.#deps.getSubmitted());
        const opening = coach.openWorkThread(
            anchorFor(problem, this.#deps.getCurrentSessionNumericId()),
            trainerAnchorWork(this.coachAnchor),
        );
        void coach.initialize();
        if (!this.isMobile) {
            queueMicrotask(() => this.coachComposer?.focus());
        }
        return opening;
    }

    toggleMode(): void {
        void this.setMode(!this.active);
    }

    selectQuickAction(action: AIChatQuickAction): void {
        if (isHintActionId(action.id)) {
            void this.takeHint();
            return;
        }
        if (action.mode === "prefill") {
            coach.draft = action.prompt;
            queueMicrotask(() => {
                const input = this.coachComposer;
                if (!input) return;
                input.focus();
                input.setSelectionRange(input.value.length, input.value.length);
            });
            return;
        }
        void coach.send(action.prompt);
    }

    async takeHint(): Promise<void> {
        const problem = this.#deps.getProblem();
        if (!problem || !this.hintsAvailable) return;
        if (!this.active) await this.setMode(true);
        await coach.initialize();
        if (coach.connectionBlocked) return;
        if (coach.resumePrompt) await coach.resumeWorkThread();
        const hasAssistantReply = coach.messages.some((m) => m.role === "assistant");
        const prompt = hasAssistantReply ? NEXT_HINT_PROMPT : FIRST_HINT_PROMPT;
        this.hintLevel += 1;
        this.#deps.onHintTaken(this.hintLevel);
        void coach.send(prompt);
    }
}
