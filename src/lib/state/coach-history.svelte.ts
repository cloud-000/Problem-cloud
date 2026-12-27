import {
    archiveConversation as apiArchiveConversation,
    fetchConversations as apiFetchConversations,
    normalizeCoachError,
} from "#lib/ai/client.js";
import { dedupeById, latestPreview, PREVIEW_MAX_CHARS } from "#lib/ai/conversations.js";
import { displayPromptFor } from "#lib/ai/quick-actions.js";
import type { AIErrorPart, ConversationSummary, NormalizedAIMessage } from "#lib/ai/types.js";

const CONVERSATION_PAGE_SIZE = 20;

export interface ToggleHistoryResult {
    ok: boolean;
    errorMessage?: string;
}

/**
 * Safely toggles server-side conversation history persistence.
 * Prevents unauthenticated 401 mutations and normalizes API errors so callers
 * can roll back checkbox state and toast without unhandled promise rejections.
 */
export async function safeToggleHistory(options: {
    isSignedIn: boolean;
    next: boolean;
    apply: (enabled: boolean) => Promise<void>;
    onEnabled?: () => void | Promise<void>;
}): Promise<ToggleHistoryResult> {
    if (!options.isSignedIn) {
        return { ok: false, errorMessage: "Sign in to save conversations." };
    }
    try {
        await options.apply(options.next);
        if (options.next) {
            void options.onEnabled?.();
        }
        return { ok: true };
    } catch (error) {
        const message =
            error instanceof Error && error.message && !error.message.startsWith("Request failed")
                ? error.message
                : "Could not update conversation saving preference. Please try again.";
        return { ok: false, errorMessage: message };
    }
}

export interface ConversationFeedState {
    readonly conversations: ConversationSummary[];
    readonly loaded: boolean;
    readonly cursor: string | undefined;
    readonly loading: boolean;
    readonly error: AIErrorPart | null;
}

/**
 * Owns the Coach's saved conversation list: lazy first-page load, cursor pagination,
 * history-panel visibility, optimistic summary updates, archive mutations, and an
 * independent problem-scoped feed so inline Practice history never mixes problems or
 * clobbers the global `/coach` rail.
 */
export class CoachHistoryState {
    conversations = $state<ConversationSummary[]>([]);
    loaded = $state(false);
    cursor = $state<string | undefined>(undefined);
    loading = $state(false);
    error = $state<AIErrorPart | null>(null);
    viewOpen = $state(false);

    // Problem-scoped feed (used by CoachInline in Practice & Test Review)
    scopedProblemId = $state<number | null>(null);
    problemConversations = $state<ConversationSummary[]>([]);
    problemLoadedFor = $state<number | null>(null);
    problemCursor = $state<string | undefined>(undefined);
    problemLoading = $state(false);
    problemError = $state<AIErrorPart | null>(null);

    feed(problemId?: number | null): ConversationFeedState {
        if (problemId != null) {
            const matches = this.problemLoadedFor === problemId;
            return {
                conversations: matches ? this.problemConversations : [],
                loaded: matches,
                cursor: matches ? this.problemCursor : undefined,
                loading: this.problemLoading,
                error: this.problemError,
            };
        }
        return {
            conversations: this.conversations,
            loaded: this.loaded,
            cursor: this.cursor,
            loading: this.loading,
            error: this.error,
        };
    }

    async ensure(historyEnabled: boolean, problemId?: number | null): Promise<void> {
        if (!historyEnabled) return;
        if (problemId != null) {
            if (this.problemLoadedFor === problemId || this.problemLoading) return;
            await this.#fetchForProblem(problemId);
            return;
        }
        if (this.loaded || this.loading) return;
        await this.#fetch();
    }

    async open(historyEnabled: boolean, problemId?: number | null): Promise<void> {
        this.scopedProblemId = problemId ?? null;
        this.viewOpen = true;
        await this.ensure(historyEnabled, problemId);
    }

    close(): void {
        this.viewOpen = false;
        this.scopedProblemId = null;
    }

    async loadMore(problemId?: number | null): Promise<void> {
        if (problemId != null) {
            if (this.problemLoadedFor !== problemId || !this.problemCursor || this.problemLoading) return;
            await this.#fetchForProblem(problemId, this.problemCursor);
            return;
        }
        if (!this.cursor || this.loading) return;
        await this.#fetch(this.cursor);
    }

    async retry(problemId?: number | null): Promise<void> {
        if (problemId != null) {
            if (this.problemLoading) return;
            const cursor = this.problemLoadedFor === problemId ? this.problemCursor : undefined;
            await this.#fetchForProblem(problemId, cursor);
            return;
        }
        if (this.loading) return;
        await this.#fetch(this.cursor);
    }

    async archive(id: string): Promise<boolean> {
        this.error = null;
        this.problemError = null;
        try {
            await apiArchiveConversation(id);
            this.conversations = this.conversations.filter((item) => item.id !== id);
            this.problemConversations = this.problemConversations.filter((item) => item.id !== id);
            return true;
        } catch (error) {
            const normalized = normalizeCoachError(error, "archive_failed");
            if (this.scopedProblemId != null) this.problemError = normalized;
            else this.error = normalized;
            return false;
        }
    }

    upsertSummary(
        id: string | undefined,
        prompt: string,
        messages: readonly NormalizedAIMessage[],
        historyEnabled: boolean,
        preferredTitle?: string,
        problemId?: number,
    ): void {
        if (!id || !historyEnabled) return;
        const now = new Date().toISOString();
        const existing =
            this.conversations.find((item) => item.id === id) ??
            this.problemConversations.find((item) => item.id === id);
        const cleanPrompt = displayPromptFor(prompt);
        const rawPreview = latestPreview([...messages]);
        const summary: ConversationSummary = {
            id,
            title: existing?.title ?? (preferredTitle?.trim() || cleanPrompt).slice(0, 80),
            preview: (rawPreview ? displayPromptFor(rawPreview) : cleanPrompt).slice(0, PREVIEW_MAX_CHARS),
            messageCount: messages.length,
            ...(problemId !== undefined
                ? { problemId }
                : existing?.problemId !== undefined
                  ? { problemId: existing.problemId }
                  : {}),
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
        };
        if (this.loaded) {
            this.conversations = [summary, ...this.conversations.filter((item) => item.id !== id)];
        }
        if (problemId !== undefined && this.problemLoadedFor === problemId) {
            this.problemConversations = [summary, ...this.problemConversations.filter((item) => item.id !== id)];
        }
    }

    async #fetch(cursor?: string): Promise<void> {
        this.loading = true;
        this.error = null;
        try {
            const payload = await apiFetchConversations(CONVERSATION_PAGE_SIZE, cursor);
            this.conversations = cursor
                ? dedupeById([...this.conversations, ...payload.conversations])
                : payload.conversations;
            this.cursor = payload.nextCursor;
            this.loaded = true;
        } catch (error) {
            this.error = normalizeCoachError(error, "conversation_unavailable");
        } finally {
            this.loading = false;
        }
    }

    async #fetchForProblem(problemId: number, cursor?: string): Promise<void> {
        this.problemLoading = true;
        this.problemError = null;
        if (!cursor && this.problemLoadedFor !== problemId) {
            this.problemConversations = [];
            this.problemCursor = undefined;
        }
        try {
            const payload = await apiFetchConversations(CONVERSATION_PAGE_SIZE, cursor, problemId);
            if (this.scopedProblemId !== null && this.scopedProblemId !== problemId) return;
            this.problemConversations = cursor
                ? dedupeById([...this.problemConversations, ...payload.conversations])
                : payload.conversations;
            this.problemCursor = payload.nextCursor;
            this.problemLoadedFor = problemId;
        } catch (error) {
            this.problemError = normalizeCoachError(error, "conversation_unavailable");
        } finally {
            this.problemLoading = false;
        }
    }
}
