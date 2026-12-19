import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { ProblemRow } from "#lib/library.js";
import { isReferenceAnswerMissing } from "#lib/problem-response.js";
import { modal } from "#lib/state/modal.svelte.js";
import { toasts } from "#lib/state/toast.svelte.js";
import ProblemReportModal from "./ProblemReportModal.svelte";

export function openProblemReportModal(options: {
    supabase: SupabaseClient<Database>;
    user: User | null;
    problem: ProblemRow | null;
    reportsEnabled: boolean;
    emphasizeAnswer?: boolean;
    unavailableMessage?: string;
}): void {
    const {
        supabase,
        user,
        problem,
        reportsEnabled,
        emphasizeAnswer = false,
        unavailableMessage = "Problem reports need an online practice session.",
    } = options;
    if (!problem) return;
    if (!reportsEnabled) {
        toasts.info(unavailableMessage);
        return;
    }
    if (!user) {
        toasts.error("Sign in to report a problem.");
        return;
    }
    modal.show(
        ProblemReportModal,
        {
            supabase,
            user,
            problemId: problem.id,
            choices: problem.choices ?? [],
            allowAnswerSuggestion: isReferenceAnswerMissing(problem),
            emphasizeAnswer,
        },
        {
            title: emphasizeAnswer ? "Report or suggest an answer" : "Report problem",
            size: "md",
        },
    );
}
