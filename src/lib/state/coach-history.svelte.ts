import {
    archiveConversation as apiArchiveConversation,
    fetchConversations as apiFetchConversations,
    normalizeCoachError,
} from "#lib/ai/client.js";
import { dedupeById, latestPreview, PREVIEW_MAX_CHARS } from "#lib/ai/conversations.js";
import type { AIErrorPart, ConversationSummary, NormalizedAIMessage } from "#lib/ai/types.js";

const CONVERSATION_PAGE_SIZE = 20;

/**
 * Owns the Coach's saved conversation list: lazy first-page load, cursor pagination,
 * history-panel visibility, optimistic summary updates, and archive mutations.
 */
export class CoachHistoryState {
    conversations = $state<ConversationSummary[]>([]);
    loaded = $state(false);
    cursor = $state<string | undefined>(undefined);
    loading = $state(false);
    error = $state<AIErrorPart | null>(null);
    viewOpen = $state(false);

    async ensure(historyEnabled: boolean): Promise<void> {
        if (!historyEnabled || this.loaded || this.loading) return;
        await this.#fetch();
    }

    async open(historyEnabled: boolean): Promise<void> {
        this.viewOpen = true;
        await this.ensure(historyEnabled);
    }

    close(): void {
        this.viewOpen = false;
    }

    async loadMore(): Promise<void> {
        if (!this.cursor || this.loading) return;
        await this.#fetch(this.cursor);
    }

    async retry(): Promise<void> {
        if (this.loading) return;
        await this.#fetch(this.cursor);
    }

    async archive(id: string): Promise<boolean> {
        this.error = null;
        try {
            await apiArchiveConversation(id);
            this.conversations = this.conversations.filter((item) => item.id !== id);
            return true;
        } catch (error) {
            this.error = normalizeCoachError(error, "archive_failed");
            return false;
        }
    }

    upsertSummary(
        id: string | undefined,
        prompt: string,
        messages: readonly NormalizedAIMessage[],
        historyEnabled: boolean,
    ): void {
        if (!this.loaded || !id || !historyEnabled) return;
        const now = new Date().toISOString();
        const existing = this.conversations.find((item) => item.id === id);
        const summary: ConversationSummary = {
            id,
            title: existing?.title ?? prompt.slice(0, 80),
            preview: latestPreview([...messages]) || prompt.slice(0, PREVIEW_MAX_CHARS),
            messageCount: messages.length,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
        };
        this.conversations = [summary, ...this.conversations.filter((item) => item.id !== id)];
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
}
