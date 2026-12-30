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
    requeueStateFor,
    type Bottleneck,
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
 * for PracticeView — working identically in online and Offline v2 modes via
 * `TrainerDataSource`.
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
    #debriefsSeeded = false;

    constructor(deps: PracticeReviewDeps) {
        this.#deps = deps;
    }

    /** True whenever Review v1 (bookmarks, debrief notes, re-solve queue) is enabled. */
    get isOnlineAuth(): boolean {
        const source = this.#deps.getSource();
        if (!source.capabilities.review) return false;
        return source.kind === "offline" || Boolean(this.#deps.getUser());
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
        const source = this.#deps.getSource();
        if (!this.isOnlineAuth || !source.getBookmarkedProblemIds) return;
        try {
            const ids = await source.getBookmarkedProblemIds();
            this.bookmarkedCanonicalIds.clear();
            for (const id of ids) {
                this.bookmarkedCanonicalIds.add(id);
            }
        } catch {
            // Non-blocking
        }
    }

    /**
     * Fetch only `(id, canonical_id, n, tests(name))` for bookmark & review-queue
     * label hydration on online sources, avoiding downloading 60 full problem
     * statements + official_solutions (~300 KB -> ~3 KB).
     */
    async #fetchSlimProblemLabels(ids: number[]): Promise<Pick<ProblemRow, "id" | "canonical_id" | "n" | "tests">[]> {
        const sliced = ids.slice(0, 60);
        if (sliced.length === 0) return [];
        const source = this.#deps.getSource();
        if (source.kind === "online") {
            const supabase = this.#deps.getSupabase();
            const { data, error } = await supabase
                .from("problems")
                .select("id, canonical_id, n, tests(name)")
                .in("id", sliced);
            if (!error && Array.isArray(data)) {
                const order = new Map(sliced.map((id, i) => [id, i]));
                return (data as unknown as Pick<ProblemRow, "id" | "canonical_id" | "n" | "tests">[]).sort(
                    (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
                );
            }
        }
        return source.getProblemsByIds(sliced);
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
            const rows = await this.#fetchSlimProblemLabels(missing);
            this.extraBookmarks = rows.map((p) => {
                const cid = canonicalProblemId(p);
                const otherEntry = this.findEntryByCanonicalAnywhere(cid);
                return {
                    problemId: otherEntry?.problemId ?? p.id,
                    canonicalId: cid,
                    sourceLabel: formatProblemSourceLabel(p as ProblemRow),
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
        const source = this.#deps.getSource();
        if (!problem || this.bookmarkBusy || !this.isOnlineAuth || !source.setBookmark) return;
        const cid = canonicalProblemId(problem);
        const wasSaved = this.bookmarkedCanonicalIds.has(cid);
        const nextSaved = !wasSaved;
        this.bookmarkBusy = true;
        if (nextSaved) this.bookmarkedCanonicalIds.add(cid);
        else this.bookmarkedCanonicalIds.delete(cid);
        try {
            const updated = await source.setBookmark(cid, nextSaved);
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
        this.#debriefsSeeded = true;
        this.allDebriefs = debriefs;
        this.bookmarkedCanonicalIds.clear();
        for (const d of debriefs) {
            if (d.bookmarked) {
                this.bookmarkedCanonicalIds.add(d.problem_id);
            }
        }
    }

    async refreshDebriefs(): Promise<void> {
        const source = this.#deps.getSource();
        if (!this.isOnlineAuth || !source.getDebriefs) return;
        try {
            const rows = await source.getDebriefs();
            this.#debriefsSeeded = true;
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
        const source = this.#deps.getSource();
        if (!problem || !this.isOnlineAuth || !source.getDebrief) {
            this.currentDebrief = null;
            return;
        }
        const seq = ++this.#debriefLoadSeq;
        const cid = canonicalProblemId(problem);
        this.currentDebrief = this.allDebriefs.find((d) => d.problem_id === cid) ?? null;
        // Once all user debriefs are seeded (via practice_bootstrap or refreshDebriefs)
        // and kept current by local mutations, avoid firing a redundant per-problem RTT.
        if (this.#debriefsSeeded) return;
        source
            .getDebrief(cid)
            .then((row) => {
                if (seq === this.#debriefLoadSeq) this.currentDebrief = row;
            })
            .catch(() => {
                if (seq === this.#debriefLoadSeq) this.currentDebrief = null;
            });
    }

    resolveProblemLabel(problemId: number, canonicalId?: number | null): string {
        const cid = canonicalId ?? problemId;
        const entryMatch = this.findEntryByCanonicalAnywhere(cid);
        if (entryMatch?.sourceLabel) return entryMatch.sourceLabel;
        return this.reviewProblemLabels.get(problemId) ?? this.reviewProblemLabels.get(cid) ?? `Problem #${problemId}`;
    }

    async hydrateReviewQueueLabels(extraProblemIds: readonly number[] = []): Promise<void> {
        if (!this.isOnlineAuth) return;
        this.reviewQueueLoading = true;
        try {
            await this.refreshDebriefs();
            const candidateIds = new Set<number>();
            for (const d of this.allDebriefs) {
                if (d.requeue_after != null) candidateIds.add(d.problem_id);
            }
            for (const id of extraProblemIds) {
                if (Number.isInteger(id) && id > 0) candidateIds.add(id);
            }
            const missingIds = Array.from(candidateIds).filter(
                (id) => !this.findEntryByCanonicalAnywhere(id) && !this.reviewProblemLabels.has(id),
            );
            if (missingIds.length > 0) {
                const rows = await this.#fetchSlimProblemLabels(missingIds);
                for (const p of rows) {
                    const label = formatProblemSourceLabel(p as ProblemRow);
                    this.reviewProblemLabels.set(p.id, label);
                    this.reviewProblemLabels.set(canonicalProblemId(p), label);
                }
            }
        } finally {
            this.reviewQueueLoading = false;
        }
    }

    upsertSavedDebrief(saved: ProblemDebrief): void {
        const problem = this.#deps.getProblem();
        if (problem && canonicalProblemId(problem) === saved.problem_id) {
            this.currentDebrief = saved;
        }
        const idx = this.allDebriefs.findIndex((d) => d.problem_id === saved.problem_id);
        this.allDebriefs =
            idx >= 0 ? this.allDebriefs.map((d, i) => (i === idx ? saved : d)) : [...this.allDebriefs, saved];
    }

    async saveNotes(
        canonicalId: number,
        input: { bottleneck: Bottleneck | null; takeaway: string | null },
    ): Promise<ProblemDebrief> {
        const source = this.#deps.getSource();
        if (!this.isOnlineAuth || !source.saveDebriefNotes) {
            throw new Error("Debrief notes are unavailable.");
        }
        const saved = await source.saveDebriefNotes(canonicalId, input);
        this.upsertSavedDebrief(saved);
        return saved;
    }

    async scheduleRetry(canonicalId: number, reason: RequeueReason | null, days = DEFAULT_REQUEUE_DAYS): Promise<void> {
        const source = this.#deps.getSource();
        if (!this.isOnlineAuth || !source.scheduleRetry) return;
        this.reviewSaving = true;
        try {
            const updated = await source.scheduleRetry(canonicalId, reason, days);
            this.upsertSavedDebrief(updated);
        } catch (e) {
            console.error("Failed to update review schedule:", e);
            toasts.error("Could not update review queue.");
        } finally {
            this.reviewSaving = false;
        }
    }

    graduateProblem(canonicalId: number): void {
        const source = this.#deps.getSource();
        if (!this.isOnlineAuth || !source.graduateProblem) return;
        void source
            .graduateProblem(canonicalId)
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
