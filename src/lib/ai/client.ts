import { parseBootstrap, parseConversationDetail, parseConversationList, parseWorkThreadResponse } from "./schemas";
import { decodeNDJSONEvents } from "./stream-events";
import type { WorkAnchor } from "./session/anchor";
import type {
    AIBootstrap,
    AIChatRequestBody,
    AIConversationFlushRequest,
    AIErrorPart,
    AIModelReference,
    AIPersistTurnRequest,
    ConversationDetailResponse,
    ConversationListResponse,
    NormalizedAIEvent,
    WorkThreadSummary,
} from "./types";

const JSON_HEADERS = {
    "content-type": "application/json",
    accept: "application/json",
} as const;

export class CoachApiError extends Error {
    constructor(
        message: string,
        readonly code?: string,
    ) {
        super(message);
        this.name = "CoachApiError";
    }
}

export async function readResponseError(response: Response): Promise<CoachApiError> {
    const payload = await response.json().catch(() => null);
    return new CoachApiError(
        payload?.error?.message ?? `Request failed (${response.status})`,
        typeof payload?.error?.code === "string" ? payload.error.code : undefined,
    );
}

export function normalizeCoachError(error: unknown, fallbackCode: string): AIErrorPart {
    return {
        type: "error",
        code:
            typeof error === "object" && error && "code" in error && typeof error.code === "string"
                ? error.code
                : fallbackCode,
        message: error instanceof Error ? error.message : "Coach is temporarily unavailable.",
        retryable: true,
    };
}

/**
 * Handles a 409 `work_anchor_conflict` response by adopting the winning conversation id
 * and retrying the request once against that id.
 */
async function withAnchorConflictRetry(
    send: (conversationId: string | undefined) => Promise<Response>,
    initialConversationId: string | undefined,
    onAdoptWinner: (winnerId: string) => boolean,
): Promise<Response> {
    const response = await send(initialConversationId);
    if (response.ok || response.status !== 409) return response;
    const payload = await response
        .clone()
        .json()
        .catch(() => null);
    const winner = payload?.conversationId;
    if (payload?.error?.code !== "work_anchor_conflict" || typeof winner !== "string") {
        return response;
    }
    if (!onAdoptWinner(winner)) return response;
    return send(winner);
}

export async function fetchBootstrap(): Promise<AIBootstrap> {
    const response = await fetch("/api/ai/bootstrap", {
        headers: { accept: "application/json" },
    });
    if (!response.ok) throw await readResponseError(response);
    return parseBootstrap(await response.json());
}

export async function patchPreferences(patch: {
    defaultModel?: AIModelReference;
    historyEnabled?: boolean;
}): Promise<void> {
    const response = await fetch("/api/ai/preferences", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
    });
    if (!response.ok) throw await readResponseError(response);
}

export async function fetchConversations(
    limit: number,
    cursor?: string,
    problemId?: number,
): Promise<ConversationListResponse> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    if (problemId !== undefined) params.set("problemId", String(problemId));
    const response = await fetch(`/api/ai/conversations?${params}`, {
        headers: { accept: "application/json" },
    });
    if (!response.ok) throw await readResponseError(response);
    return parseConversationList(await response.json());
}

export async function fetchConversation(id: string): Promise<ConversationDetailResponse["conversation"]> {
    const response = await fetch(`/api/ai/conversations/${id}`, {
        headers: { accept: "application/json" },
    });
    if (!response.ok) throw await readResponseError(response);
    return parseConversationDetail(await response.json()).conversation;
}

export async function archiveConversation(id: string): Promise<void> {
    const response = await fetch(`/api/ai/conversations/${id}`, {
        method: "PATCH",
        headers: JSON_HEADERS,
        body: JSON.stringify({ archived: true }),
    });
    if (!response.ok) throw await readResponseError(response);
}

export async function retireConversation(id: string): Promise<void> {
    await fetch(`/api/ai/conversations/${id}`, {
        method: "PATCH",
        headers: JSON_HEADERS,
        body: JSON.stringify({ retired: true }),
    });
}

export async function concludeConversation(id: string, submissionId: number): Promise<void> {
    await fetch(`/api/ai/conversations/${id}`, {
        method: "PATCH",
        headers: JSON_HEADERS,
        body: JSON.stringify({ concludedSubmissionId: submissionId }),
    });
}

export async function fetchWorkThread(anchor: WorkAnchor): Promise<WorkThreadSummary | null> {
    const params = new URLSearchParams({ problemId: String(anchor.problemId) });
    if (anchor.practiceSessionId !== null) {
        params.set("practiceSessionId", String(anchor.practiceSessionId));
    }
    const response = await fetch(`/api/ai/work-thread?${params}`, {
        headers: { accept: "application/json" },
    });
    if (!response.ok) throw await readResponseError(response);
    return parseWorkThreadResponse(await response.json()).conversation;
}

export async function flushTranscript(
    payload: AIConversationFlushRequest,
    onAdoptWinner: (winnerId: string) => boolean,
): Promise<void> {
    await withAnchorConflictRetry(
        (conversationId) =>
            fetch("/api/ai/conversations", {
                method: "POST",
                headers: JSON_HEADERS,
                body: JSON.stringify({ ...payload, conversationId }),
            }),
        payload.conversationId,
        onAdoptWinner,
    );
}

export async function persistTurn(
    payload: AIPersistTurnRequest,
    onAdoptWinner: (winnerId: string) => boolean,
): Promise<void> {
    await withAnchorConflictRetry(
        (conversationId) =>
            fetch("/api/ai/messages", {
                method: "POST",
                headers: JSON_HEADERS,
                body: JSON.stringify({ ...payload, conversationId }),
            }),
        payload.conversationId,
        onAdoptWinner,
    );
}

export async function openChatStream(
    payload: AIChatRequestBody,
    signal: AbortSignal,
    onAdoptWinner: (winnerId: string) => boolean,
): Promise<ReadableStream<NormalizedAIEvent>> {
    const response = await withAnchorConflictRetry(
        (conversationId) =>
            fetch("/api/ai/chat", {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    accept: "application/x-ndjson",
                },
                body: JSON.stringify({ ...payload, conversationId }),
                signal,
            }),
        payload.conversationId,
        onAdoptWinner,
    );
    if (!response.ok || !response.body) throw await readResponseError(response);
    return decodeNDJSONEvents(response.body);
}
