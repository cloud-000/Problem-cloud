export const STATEMENT_STACK_GAP_PX = 20;
export const MIN_STATEMENT_SHELF_PX = 48;
export const MIN_COACH_TRANSCRIPT_PX = 96;
export const STATEMENT_SHELF_OVERHEAD_PX = 80;

const COMPACT_STATEMENT_PADDING_PX = 32;

/**
 * Computes the reserved `min-height` for an empty (compact) Coach box so
 * entering Coach mode from an unsubmitted answer box is a smooth box-for-box
 * swap without shifting the centered statement.
 *
 * Once submitted, the statement is top-aligned (not vertically centered above
 * the answer/solution stack), so the empty Coach should simply use its natural
 * height rather than matching a tall post-answer/solution panel.
 */
export function computeEmptyCoachFootprint(params: {
    submitted: boolean;
    answerBoxHeight: number;
    problemRegionHeight: number;
    statementContentHeight: number;
}): number {
    const { submitted, answerBoxHeight, problemRegionHeight, statementContentHeight } = params;
    if (submitted || answerBoxHeight <= 0 || problemRegionHeight <= 0) return 0;

    const halfRegion = Math.round(problemRegionHeight * 0.5);
    const desiredStatementFloor =
        statementContentHeight > 0
            ? Math.min(statementContentHeight + COMPACT_STATEMENT_PADDING_PX, halfRegion)
            : halfRegion;
    const minStatementRoom = Math.max(MIN_STATEMENT_SHELF_PX, desiredStatementFloor);
    const maxFootprint = Math.max(0, problemRegionHeight - minStatementRoom);

    return Math.min(answerBoxHeight + STATEMENT_STACK_GAP_PX, maxFootprint);
}
