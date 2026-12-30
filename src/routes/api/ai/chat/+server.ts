import type { RequestHandler } from "./$types";
import { AISchemaError, parseChatRequest } from "#lib/ai/schemas.js";
import { HOSTED_PROVIDER_ID, type AIEphemeralMessage, type NormalizedAIMessage } from "#lib/ai/types.js";
import { createTurnAccumulator } from "#lib/ai/stream-events.js";
import { coachToolsForScope } from "#lib/ai/tools.js";
import { aiCoachEnabled } from "#lib/server/ai/config.js";
import { hostedLimits } from "#lib/server/ai/hosted-plan.js";
import { catalogFor } from "#lib/ai/catalog.js";
import { AIModelRoutingError, resolveModel } from "#lib/ai/router.js";
import {
    AIWorkAnchorConflict,
    conversationHistory,
    createServerToolExecutor,
    ensureConversation,
    preferencesFor,
    resolveTurnContext,
    saveAssistantMessage,
    saveUserMessage,
} from "#lib/server/ai/persistence.js";
import { AIContextResolutionError } from "#lib/ai/context/resolve.js";
import { providerRegistry } from "#lib/server/ai/providers/registry.js";
import {
    addAiHostedCredits,
    creditsFromUsage,
    HOSTED_QUOTA_MESSAGE,
    reserveAiHostedTurn,
} from "#lib/server/ai/hosted-usage.js";
import {
    anchorConflictResponse,
    assertRateLimit,
    assertSameOrigin,
    requireAIUser,
    stableError,
} from "#lib/server/ai/security.js";
import { encodeEventStream } from "#lib/server/ai/stream.js";

/** Converts already-validated ephemeral turns into the normalized provider shape. */
function ephemeralMessages(history: AIEphemeralMessage[] = []): NormalizedAIMessage[] {
    return history.map((entry) => ({
        id: crypto.randomUUID(),
        role: entry.role,
        parts: [{ type: "text", text: entry.text }],
        status: "complete",
        createdAt: new Date(0).toISOString(),
    }));
}

export const POST: RequestHandler = async ({ locals, request, url }) => {
    const user = await requireAIUser(locals);
    assertSameOrigin(request, url);
    assertRateLimit(user.id, "ai.chat", 20);
    if (!aiCoachEnabled()) return stableError("feature_disabled", "Coach is not enabled", 404);

    let body;
    try {
        body = parseChatRequest(await request.json());
    } catch (error) {
        const message = error instanceof AISchemaError ? error.message : "Invalid JSON request";
        return stableError("invalid_request", message, 400);
    }

    try {
        // Server-owned connections only. BYOK models are streamed by the browser straight
        // from the provider and never reach this endpoint.
        const providers = providerRegistry();
        const [{ models }, preferences] = await Promise.all([catalogFor(providers), preferencesFor(user.id)]);
        const model = resolveModel(body.model, models);
        const provider = providers.find((candidate) => candidate.id === model.providerId);
        if (!provider || (await provider.validateConnection()) !== "connected") {
            return stableError("connection_unavailable", "The selected AI connection is unavailable", 409);
        }

        // A one-shot asks not to be recorded and there is no row to write into;
        // saving preferences still veto it, so `persist: false` never becomes true.
        const shouldPersist = preferences.history_enabled && body.persist !== false;
        let conversationId = body.conversationId;
        let history: NormalizedAIMessage[] = [];
        let pendingUserSave: Promise<string> | null = null;
        if (shouldPersist) {
            // The browser owns the id; this creates the row on its first turn and
            // verifies ownership on every later one.
            conversationId = await ensureConversation({
                userId: user.id,
                conversationId,
                titleSource: body.message,
                thread: body.thread,
            });
            // Load before saving the new prompt so history holds only prior turns,
            // skipping the redundant ownership query already performed above.
            history = await conversationHistory(user.id, conversationId, { skipOwnershipCheck: true });
            // Persist the user turn in parallel with resolving context facts.
            pendingUserSave = saveUserMessage(conversationId, body.message, body.userMessageId, body.contextSnapshot);
        } else {
            conversationId = crypto.randomUUID();
            // Persisted conversations never trust a client transcript; an unrecorded
            // chat has no server copy, so bounded validated turns are the only source.
            history = ephemeralMessages(body.ephemeralHistory);
        }

        const [resolved] = await Promise.all([
            resolveTurnContext(body.contextSnapshot, history),
            pendingUserSave ?? Promise.resolve(null),
        ]);
        if (provider.id === HOSTED_PROVIDER_ID) {
            const reserved = await reserveAiHostedTurn(user.id);
            if (!reserved.allowed) {
                return stableError("quota_exhausted", HOSTED_QUOTA_MESSAGE, 429);
            }
        }
        const tools = coachToolsForScope(body.contextSnapshot.scope);
        const providerStream = await provider.stream({
            requestId: crypto.randomUUID(),
            conversationId,
            model: model.reference,
            message: body.message,
            policy: body.contextSnapshot.policy,
            systemContext: resolved.systemContext,
            renderedContext: resolved.renderedContext,
            contextImages: resolved.contextImages,
            images: body.images,
            history: resolved.history,
            tools: tools.length > 0 ? tools : undefined,
            executeTool: tools.length > 0 ? createServerToolExecutor(body.contextSnapshot.scope) : undefined,
            debug: body.debug,
            signal: request.signal,
        });

        const turn = createTurnAccumulator(model.reference);
        let saved = false;

        const persist = async () => {
            const summary = turn.snapshot();
            if (!shouldPersist || saved || !summary.messageId || !conversationId) return;
            saved = true;
            await saveAssistantMessage({
                id: summary.messageId,
                conversationId,
                text: summary.text,
                status: turn.finalStatus(),
                providerId: provider.id,
                model: summary.model,
                usage: summary.usage,
                finishReason: summary.finishReason,
                error: summary.error,
            });
        };

        const settleHosted = async () => {
            if (provider.id !== HOSTED_PROVIDER_ID) return;
            const usage = turn.snapshot().usage ?? { inputTokens: 0, outputTokens: 0 };
            await addAiHostedCredits(user.id, creditsFromUsage(usage, hostedLimits()));
        };

        const stream = encodeEventStream(
            providerStream,
            (event) => turn.record(event),
            async () => {
                try {
                    await persist();
                } finally {
                    await settleHosted();
                }
            },
        );

        return new Response(stream, {
            headers: {
                "content-type": "application/x-ndjson; charset=utf-8",
                "cache-control": "no-store, no-transform",
                "x-content-type-options": "nosniff",
            },
        });
    } catch (error) {
        if (error instanceof AIWorkAnchorConflict) return anchorConflictResponse(error);
        if (error instanceof AIModelRoutingError) return stableError(error.code, error.message, 409);
        if (error instanceof AIContextResolutionError) {
            return stableError(error.code, error.message, 503);
        }
        return stableError("chat_unavailable", "Coach could not start the request", 503);
    }
};
