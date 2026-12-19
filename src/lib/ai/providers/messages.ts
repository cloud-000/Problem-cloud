import type { AIProviderMessage, NormalizedAIMessage, NormalizedAIRequest } from "../types";
import { buildSystemMessage, formatUserTurn } from "../prompt";

/**
 * Flattens normalized history into the messages array handed to a model.
 *
 * Active problem/test/series context lives in the `system` message so user turns
 * remain strictly what the student wrote (with only turn-local selections or
 * superseded earlier scopes attached where needed).
 *
 * Failed and cancelled assistant turns are dropped; adjacent same-role turns that
 * result are merged so strict chat templates (DeepSeek, vLLM) always receive
 * alternating user/assistant roles.
 */
export function toProviderMessages(
    history: NormalizedAIMessage[],
    message: string,
    system: string,
    currentContext = "",
): AIProviderMessage[] {
    const turns: AIProviderMessage[] = [];

    const push = (role: "user" | "assistant", content: string) => {
        const previous = turns.at(-1);
        if (previous?.role === role) previous.content += `\n\n${content}`;
        else turns.push({ role, content });
    };

    for (const entry of history) {
        if (entry.role !== "user" && entry.role !== "assistant") continue;
        if (entry.role === "assistant" && entry.status !== "complete") continue;
        const text = entry.parts
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n")
            .trim();
        if (!text) continue;
        push(
            entry.role,
            entry.role === "user" ? formatUserTurn(text, entry.renderedContext) : text,
        );
    }

    push("user", formatUserTurn(message, currentContext));

    return [{ role: "system", content: system }, ...turns];
}

/** The final normalized message list shared by provider serialization and debug inspection. */
export function buildProviderMessages(request: NormalizedAIRequest): AIProviderMessage[] {
    return toProviderMessages(
        request.history,
        request.message,
        buildSystemMessage(request.policy, request.systemContext),
        request.renderedContext,
    );
}
