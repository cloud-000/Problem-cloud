import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { boundCoachHistory, messageText } from "./conversations";
import { compileContextFrames, hasContextRefs } from "./context/resolve";
import { buildProviderMessages } from "./providers/messages";
import type { AIModelReference, AIRequestSnapshot, NormalizedAIMessage } from "./types";

/**
 * Rebuilds the provider request for the most recent user turn in a loaded transcript.
 *
 * Rendered prompt prose is never stored; the durable transcript and each user turn's
 * typed context snapshot are enough to re-run the same context and message compilers.
 * Returns null if the transcript has no user turn or requires a Supabase resolver that
 * is not available.
 */
export async function reconstructProviderRequest(options: {
    client: SupabaseClient<Database> | null;
    messages: readonly NormalizedAIMessage[];
    conversationId: string | undefined;
    selectedModel: AIModelReference;
}): Promise<AIRequestSnapshot | null> {
    const { client, messages, conversationId, selectedModel } = options;
    const transcript = [...messages];

    let userIndex = -1;
    for (let index = transcript.length - 1; index >= 0; index -= 1) {
        if (transcript[index].role === "user" && messageText(transcript[index])) {
            userIndex = index;
            break;
        }
    }
    if (userIndex < 0) return null;

    const user = transcript[userIndex];
    const prompt = messageText(user);
    const snapshot = user.contextSnapshot ?? {
        version: 2 as const,
        policy: "assist" as const,
        scope: [],
        attachments: [],
    };
    const rawHistory = boundCoachHistory(transcript.slice(0, userIndex));
    if (!client && hasContextRefs(rawHistory, snapshot)) return null;

    const compiled = client
        ? await compileContextFrames(client, rawHistory, snapshot)
        : { history: rawHistory, systemContext: "", renderedContext: "" };

    const assistant = transcript
        .slice(userIndex + 1)
        .find((message) => message.role === "assistant");
    const requestId = `reconstructed:${user.id}`;
    return {
        requestId,
        model: assistant?.resolvedModel ?? selectedModel,
        messages: buildProviderMessages({
            requestId,
            conversationId,
            model: selectedModel,
            message: prompt,
            policy: snapshot.policy,
            systemContext: compiled.systemContext,
            renderedContext: compiled.renderedContext,
            history: compiled.history,
        }),
    };
}
