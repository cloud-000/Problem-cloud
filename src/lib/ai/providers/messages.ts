import type { Message, UserContentPart } from "@any-model/core";
import type {
    AIProviderMessage,
    AIUserImage,
    ContextDiagramImage,
    NormalizedAIMessage,
    NormalizedAIRequest,
} from "../types";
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
        push(entry.role, entry.role === "user" ? formatUserTurn(text, entry.renderedContext) : text);
    }

    push("user", formatUserTurn(message, currentContext));

    return [{ role: "system", content: system }, ...turns];
}

/** The final normalized message list shared by provider serialization and debug inspection. */
export function buildProviderMessages(
    request: NormalizedAIRequest,
    options?: { toolsEnabled?: boolean },
): AIProviderMessage[] {
    const toolsEnabled = options?.toolsEnabled ?? Boolean(request.tools?.length);
    return toProviderMessages(
        request.history,
        request.message,
        buildSystemMessage(request.policy, request.systemContext, { toolsEnabled }),
        request.renderedContext,
    );
}

/**
 * Converts text-only provider messages into `@any-model/core` messages:
 * - Problem diagram `contextImages` attach in exact document order on the first `user`
 *   message (for OpenAI-compat compatibility and prompt cache reuse).
 * - Student-uploaded `userImages` attach in exact upload order on the last (current)
 *   `user` message, right before the student's text.
 * - When there is a single `user` message and both exist, `contextImages` precede
 *   `userImages` so the model never confuses a problem diagram with student work.
 */
export function toModelMessages(
    messages: AIProviderMessage[],
    contextImages?: readonly ContextDiagramImage[],
    userImages?: readonly AIUserImage[],
): Message[] {
    const hasContextImages = Boolean(contextImages && contextImages.length > 0);
    const hasUserImages = Boolean(userImages && userImages.length > 0);
    if (!hasContextImages && !hasUserImages) {
        return messages.map((message) => ({ role: message.role, content: message.content }));
    }

    const firstUserIndex = hasContextImages ? messages.findIndex((message) => message.role === "user") : -1;
    let lastUserIndex = -1;
    if (hasUserImages) {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
            if (messages[i]?.role === "user") {
                lastUserIndex = i;
                break;
            }
        }
    }

    if (firstUserIndex === -1 && lastUserIndex === -1) {
        return messages.map((message) => ({ role: message.role, content: message.content }));
    }

    return messages.map((message, index): Message => {
        const attachContext = index === firstUserIndex && hasContextImages;
        const attachUser = index === lastUserIndex && hasUserImages;
        if ((!attachContext && !attachUser) || message.role !== "user") {
            return { role: message.role, content: message.content };
        }
        const parts: UserContentPart[] = [];
        if (attachContext && contextImages) {
            for (const img of contextImages) {
                const alt = img.alt?.trim();
                parts.push({ type: "text", text: alt ? `Diagram ${img.index} (${alt}):` : `Diagram ${img.index}:` });
                parts.push({ type: "image", image: img.url });
            }
        }
        if (attachUser && userImages) {
            for (let i = 0; i < userImages.length; i += 1) {
                const img = userImages[i]!;
                const name = img.name?.trim();
                parts.push({
                    type: "text",
                    text: name ? `Student image ${i + 1} (${name}):` : `Student image ${i + 1}:`,
                });
                parts.push({ type: "image", image: img.dataUrl, mediaType: img.mediaType });
            }
        }
        parts.push({ type: "text", text: message.content });
        return { role: "user", content: parts };
    });
}
