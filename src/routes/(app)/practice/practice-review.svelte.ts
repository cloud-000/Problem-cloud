import type { SupabaseClient, User } from "@supabase/supabase-js";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import type { Database } from "#lib/types/database.types.js";
import type { ProblemRow } from "#lib/library.js";
import type { ProblemProgress } from "#lib/trainer.js";
import type { TrainerDataSource } from "#lib/trainer-data-source.js";
import {
    DEFAULT_REQUEUE_DAYS,
    REQUEUE_PRESET_DAYS,
    canonicalProblemId,
    dueReviewProblemIds,
    fetchBookmarkedProblemIds,
    fetchProblemDebrief,
    fetchUserDebriefs,
    graduateRequeuedProblem,
    requeueStateFor,
    schedulePracticeRetry,
    setProblemBookmark,
    type ProblemDebrief,
    type RequeueReason,
} from "#lib/debrief.js";
import {
    formatProblemSourceLabel,
    type PracticeSessionModel,
    type PracticeStoreState,
    type SessionEntry,
} from "#lib/practice/session-model.js";
import { toasts } from "#lib/state/toast.svelte.js";
import type { BookmarkedProblemSummary } from "./SessionProblemsModal.svelte";
import type { ReviewQueueItem } from "./ReviewQueueModal.svelte";
import { formatDueLabel, type TransientOverlay } from "./practice-stage";

export type PracticeReviewDeps = {
    getSupabase: () => SupabaseClient<Database>;
    getUser: () => User | null;
    getSource: () => TrainerDataSource;
    getStoreState: () => PracticeStoreState;
    getActiveSession: () => PracticeSessionModel | null;
    getProblem: () => ProblemRow | null;
    getCurrentProgress: () => ProblemProgress | null;
    getTransientOverlay: () => TransientOverlay | null;
    getSubmissionDependencies: (problemId: number) => Promise<string[] | undefined>;
};

/**
 * Owns global bookmarks, problem debriefs, and the spaced-retry review queue
 * for PracticeView.
 */
export class PracticeReviewController {
    // Bookmarks
    bookmarkBusy = $state(false);
    bookmarkedCanonicalIds = new SvelteSet<number>();
    extraBookmarks = $state<BookmarkedProblemSummary[]>([]);
    bookmarksLoading = $state(false);

    // Debriefs & Review queue
    allDebriefs = $state<ProblemDebrief[]>([]);
    currentDebrief = $state<ProblemDebrief | null>(null);
    reviewProblemLabels = new SvelteMap<number, string>();
    reviewQueueLoading = $state(false);
    reviewSaving = $state(false);

    #deps: PracticeReviewDeps;
    #debriefLoadSeq = 0;

    constructor(deps: PracticeReviewDeps) {
        this.#deps = deps;
    }

    get isOnlineAuth(): boolean {
        return Boolean(this.#deps.getUser() && this.#deps.getSource().kind === "online");
    }

    get isBookmarked(): boolean {
        const problem = this.#deps.getProblem();
        return problem ? this.bookmarkedCanonicalIds.has(canonicalProblemId(problem)) : false;
    }

    get reviewDueIds(): number[] {
        return dueReviewProblemIds(this.allDebriefs);
    }

    get topbarDueCount(): number {
        const overlay = this.#deps.getTransientOverlay();
        const currentCid = overlay?.kind === "retry" && !overlay.state.submitted ? overlay.canonicalId : null;
        return this.reviewDueIds.filter((id) => id !== currentCid).length;
    }

    get isInReview(): boolean {
        return Boolean(this.currentDebrief?.requeue_after);
    }

    get currentReviewLabel(): string {
        return formatDueLabel(this.currentDebrief?.requeue_after) || `Re-solve in ${DEFAULT_REQUEUE_DAYS}d`;
    }

    get currentReviewDays(): number | null {
        const iso = this.currentDebrief?.requeue_after;
        if (!iso) return null;
        const diffDays = Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000);
        if (!Number.isFinite(diffDays) || diffDays <= 0) return 0;
        return REQUEUE_PRESET_DAYS.reduce((best, d) => (Math.abs(d - diffDays) < Math.abs(best - diffDays) ? d : best));
    }

    get reviewQueueItems(): ReviewQueueItem[] {
        const scheduled = this.allDebriefs
            .filter((d) => d.requeue_after != null)
            .sort((a, b) => Date.parse(a.requeue_after!) - Date.parse(b.requeue_after!));
        return scheduled.map((d) => {
            const entryMatch = this.findEntryByCanonicalAnywhere(d.problem_id);
            const label =
                entryMatch?.sourceLabel ?? this.reviewProblemLabels.get(d.problem_id) ?? `Problem #${d.problem_id}`;
            return {
                problemId: entryMatch?.problemId ?? d.problem_id,
                canonicalId: d.problem_id,
                sourceLabel: label,
                isDue: requeueStateFor(d.requeue_after) === "due",
                dueLabel: formatDueLabel(d.requeue_after),
            };
        });
    }

    findEntryByCanonicalAnywhere(cid: number): SessionEntry | null {
        const activeSession = this.#deps.getActiveSession();
        if (activeSession) {
            const inActive = activeSession.entries.find((e) => e.canonicalId === cid);
            if (inActive) return inActive;
        }
        for (const s of this.#deps.getStoreState().sessions) {
            const found = s.entries.find((e) => e.canonicalId === cid);
            if (found) return found;
        }
        return null;
    }

    async loadServerBookmarkIds(): Promise<void> {
        const user = this.#deps.getUser();
        if (!user || this.#deps.getSource().kind !== "online") return;
        try {
            const ids = await fetchBookmarkedProblemIds(this.#deps.getSupabase(), user.id);
            this.bookmarkedCanonicalIds.clear();
            for (const id of ids) {
                this.bookmarkedCanonicalIds.add(id);
            }
        } catch {
            // Non-blocking
        }
    }

    async hydrateExtraBookmarks(): Promise<void> {
        if (!this.isOnlineAuth) return;
        const activeSession = this.#deps.getActiveSession();
        const missing: number[] = [];
        for (const cid of this.bookmarkedCanonicalIds) {
            if (!activeSession?.entries.some((e) => e.canonicalId === cid)) {
                missing.push(cid);
            }
        }
        if (missing.length === 0) {
            this.extraBookmarks = [];
            return;
        }
        this.bookmarksLoading = true;
        try {
            const rows = await this.#deps.getSource().getProblemsByIds(missing.slice(0, 60));
            this.extraBookmarks = rows.map((p) => {
                const cid = canonicalProblemId(p);
                const otherEntry = this.findEntryByCanonicalAnywhere(cid);
                return {
                    problemId: otherEntry?.problemId ?? p.id,
                    canonicalId: cid,
                    sourceLabel: formatProblemSourceLabel(p),
                    subtitle: otherEntry ? "From another session" : "Saved in Library",
                };
            });
        } catch {
            // Non-blocking
        } finally {
            this.bookmarksLoading = false;
        }
    }

    async toggleBookmark(): Promise<void> {
        const problem = this.#deps.getProblem();
        const user = this.#deps.getUser();
        if (!problem || !user || this.bookmarkBusy || !this.isOnlineAuth) return;
        const cid = canonicalProblemId(problem);
        const wasSaved = this.bookmarkedCanonicalIds.has(cid);
        const nextSaved = !wasSaved;
        this.bookmarkBusy = true;
        if (nextSaved) this.bookmarkedCanonicalIds.add(cid);
        else this.bookmarkedCanonicalIds.delete(cid);
        try {
            const updated = await setProblemBookmark(this.#deps.getSupabase(), user.id, cid, nextSaved);
            this.upsertSavedDebrief(updated);
            toasts.info(wasSaved ? "Bookmark removed" : "Bookmarked · Find it in Problems");
        } catch (e) {
            console.error("Failed to update bookmark:", e);
            if (wasSaved) this.bookmarkedCanonicalIds.add(cid);
            else this.bookmarkedCanonicalIds.delete(cid);
            toasts.error("Could not update bookmark.");
        } finally {
            this.bookmarkBusy = false;
        }
    }

    seedDebriefs(debriefs: ProblemDebrief[]): void {
        this.allDebriefs = debriefs;
        this.bookmarkedCanonicalIds.clear();
        for (const d of debriefs) {
            if (d.bookmarked) {
                this.bookmarkedCanonicalIds.add(d.problem_id);
            }
        }
    }

    async refreshDebriefs(): Promise<void> {
        const user = this.#deps.getUser();
        if (!user || this.#deps.getSource().kind !== "online") return;
        try {
            const rows = await fetchUserDebriefs(this.#deps.getSupabase(), user.id);
            this.allDebriefs = rows;
            if (rows.length === 0 || rows.some((d) => typeof d.bookmarked === "boolean")) {
                this.bookmarkedCanonicalIds.clear();
                for (const d of rows) {
                    if (d.bookmarked) this.bookmarkedCanonicalIds.add(d.problem_id);
                }
            }
        } catch {
            // Non-blocking
        }
    }

    syncActiveProblemDebrief(problem: ProblemRow | null): void {
        const user = this.#deps.getUser();
        if (!problem || !user || this.#deps.getSource().kind !== "online") {
            this.currentDebrief = null;
            return;
        }
        const seq = ++this.#debriefLoadSeq;
        const cid = canonicalProblemId(problem);
        this.currentDebrief = this.allDebriefs.find((d) => d.problem_id === cid) ?? null;
        fetchProblemDebrief(this.#deps.getSupabase(), user.id, cid)
            .then((row) => {
                if (seq === this.#debriefLoadSeq) this.currentDebrief = row;
            })
            .catch(() => {
                if (seq === this.#debriefLoadSeq) this.currentDebrief = null;
            });
    }

    async hydrateReviewQueueLabels(): Promise<void> {
        if (!this.isOnlineAuth) return;
        this.reviewQueueLoading = true;
        try {
            await this.refreshDebriefs();
            const missingIds = this.allDebriefs
                .filter(
                    (d) =>
                        d.requeue_after != null &&
                        !this.findEntryByCanonicalAnywhere(d.problem_id) &&
                        !this.reviewProblemLabels.has(d.problem_id),
                )
                .map((d) => d.problem_id);
            if (missingIds.length > 0) {
                const rows = await this.#deps.getSource().getProblemsByIds(missingIds.slice(0, 60));
                for (const p of rows) {
                    this.reviewProblemLabels.set(canonicalProblemId(p), formatProblemSourceLabel(p));
                }
            }
        } finally {
            this.reviewQueueLoading = false;
        }
    }

    upsertSavedDebrief(saved: ProblemDebrief): void {
        this.currentDebrief = saved;
        const idx = this.allDebriefs.findIndex((d) => d.problem_id === saved.problem_id);
        this.allDebriefs =
            idx >= 0 ? this.allDebriefs.map((d, i) => (i === idx ? saved : d)) : [...this.allDebriefs, saved];
    }

    async scheduleRetry(canonicalId: number, reason: RequeueReason | null, days = DEFAULT_REQUEUE_DAYS): Promise<void> {
        const user = this.#deps.getUser();
        if (!user || this.#deps.getSource().kind !== "online") return;
        this.reviewSaving = true;
        try {
            const updated = await schedulePracticeRetry(this.#deps.getSupabase(), user.id, canonicalId, reason, days);
            const problem = this.#deps.getProblem();
            if (problem && canonicalProblemId(problem) === canonicalId) {
                this.currentDebrief = updated;
            }
            const idx = this.allDebriefs.findIndex((d) => d.problem_id === canonicalId);
            if (idx >= 0) {
                this.allDebriefs = this.allDebriefs.map((d, i) => (i === idx ? updated : d));
            } else {
                this.allDebriefs = [updated, ...this.allDebriefs];
            }
        } catch (e) {
            console.error("Failed to update review schedule:", e);
            toasts.error("Could not update review queue.");
        } finally {
            this.reviewSaving = false;
        }
    }

    graduateProblem(canonicalId: number): void {
        const user = this.#deps.getUser();
        if (!user || this.#deps.getSource().kind !== "online") return;
        void graduateRequeuedProblem(this.#deps.getSupabase(), user.id, canonicalId)
            .then((graduated) => {
                if (!graduated) return;
                if (this.currentDebrief?.problem_id === canonicalId) {
                    this.currentDebrief = {
                        ...this.currentDebrief,
                        requeue_after: null,
                        requeue_reason: null,
                    };
                }
                this.allDebriefs = this.allDebriefs.map((d) =>
                    d.problem_id === canonicalId ? { ...d, requeue_after: null, requeue_reason: null } : d,
                );
                toasts.success("Cleared from review");
            })
            .catch(() => undefined);
    }

    setReviewScheduleForCurrent(
        days: number | null,
        status: { gaveUp: boolean; correct: boolean | null; isSlow?: boolean },
    ): void {
        const problem = this.#deps.getProblem();
        if (!problem || this.reviewSaving || !this.isOnlineAuth) return;
        const cid = canonicalProblemId(problem);
        if (days == null) {
            void this.scheduleRetry(cid, null, DEFAULT_REQUEUE_DAYS);
            return;
        }
        const reason: RequeueReason = status.gaveUp
            ? "skipped"
            : status.correct === false
              ? "missed"
              : status.isSlow
                ? "slow"
                : (this.currentDebrief?.requeue_reason ?? "manual");
        void this.scheduleRetry(cid, reason, days);
    }

    toggleReviewForCurrent(status: { gaveUp: boolean; correct: boolean | null; isSlow?: boolean }): void {
        this.setReviewScheduleForCurrent(this.isInReview ? null : DEFAULT_REQUEUE_DAYS, status);
    }
}
