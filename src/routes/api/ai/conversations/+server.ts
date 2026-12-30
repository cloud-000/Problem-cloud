import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { aiCoachEnabled } from "#lib/server/ai/config.js";
import { ConversationCursorError, decodeCursor, parseLimit } from "#lib/server/ai/conversation-cursor.js";
import { listConversations, preferencesFor } from "#lib/server/ai/persistence.js";
import { assertRateLimit, requireAIUser, stableError } from "#lib/server/ai/security.js";

export const GET: RequestHandler = async ({ locals, url }) => {
    const user = await requireAIUser(locals);
    assertRateLimit(user.id, "ai.conversations", 60);
    if (!aiCoachEnabled()) return stableError("feature_disabled", "Coach is not enabled", 404);

    let limit: number;
    let cursor;
    let problemId: number | undefined;
    try {
        limit = parseLimit(url.searchParams.get("limit"));
        const raw = url.searchParams.get("cursor");
        cursor = raw ? decodeCursor(raw) : undefined;
        const rawProblemId = url.searchParams.get("problemId");
        if (rawProblemId !== null) {
            const parsed = Number(rawProblemId);
            if (!Number.isSafeInteger(parsed) || parsed <= 0) {
                return stableError("invalid_request", "problemId must be a positive integer", 400);
            }
            problemId = parsed;
        }
    } catch (error) {
        if (error instanceof ConversationCursorError) {
            return stableError(error.code, error.message, 400);
        }
        return stableError("invalid_cursor", "The conversation cursor is malformed", 400);
    }

    try {
        const preferences = await preferencesFor(user.id);
        if (!preferences.history_enabled) return json({ conversations: [] });
        return json(await listConversations(user.id, cursor, limit, problemId));
    } catch {
        return stableError("conversation_unavailable", "Conversation history is unavailable", 503);
    }
};
