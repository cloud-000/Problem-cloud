import { completionNotice } from "./completion";
import { parseAIEvent } from "./schemas";
import type {
    AIErrorPart,
    AIFinishReason,
    AIMessageStatus,
    AIRequestSnapshot,
    AIUsage,
    NormalizedAIEvent,
    NormalizedAIMessage,
} from "./types";

export interface TurnSummary {
    messageId: string;
    model: string;
    text: string;
    status: AIMessageStatus;
    usage?: AIUsage;
    finishReason?: AIFinishReason;
    error?: { code: string; message: string; retryable: boolean };
}

/**
 * Accumulates assistant turn metadata from normalized stream events.
 * Shared by `/api/ai/chat` (server persistence + hosted billing) and client-side
 * BYOK streaming so both paths track completion state identically.
 */
export function createTurnAccumulator(initialModel = "") {
    const state: TurnSummary = {
        messageId: "",
        model: initialModel,
        text: "",
        status: "streaming",
    };

    return {
        record(event: NormalizedAIEvent): void {
            switch (event.type) {
                case "message.start":
                    state.messageId = event.messageId;
                    state.model = event.model;
                    break;
                case "message.delta":
                    state.text += event.delta;
                    break;
                case "usage":
                    state.usage = event.usage;
                    break;
                case "error":
                    state.error = {
                        code: event.code,
                        message: event.message,
                        retryable: event.retryable,
                    };
                    state.status = "failed";
                    break;
                case "message.done":
                    state.status = event.status;
                    state.finishReason = event.finishReason;
                    break;
            }
        },
        snapshot(): TurnSummary {
            return state;
        },
        finalStatus(): Exclude<AIMessageStatus, "streaming"> {
            return state.status === "streaming" ? "cancelled" : state.status;
        },
    };
}

/**
 * Decodes an NDJSON byte stream from `/api/ai/chat` into `NormalizedAIEvent`s,
 * matching the exact `ReadableStream<NormalizedAIEvent>` produced by direct BYOK
 * provider adapters. Uses a reader rather than `for await` for Safari compatibility.
 */
export function decodeNDJSONEvents(
    stream: ReadableStream<Uint8Array>,
): ReadableStream<NormalizedAIEvent> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    return new ReadableStream<NormalizedAIEvent>({
        async pull(controller) {
            for (;;) {
                const { value, done } = await reader.read();
                buffer += decoder.decode(value, { stream: !done });
                const lines = buffer.split("\n");
                buffer = lines.pop() ?? "";

                let emitted = false;
                for (const line of lines) {
                    if (!line.trim()) continue;
                    controller.enqueue(parseAIEvent(JSON.parse(line)));
                    emitted = true;
                }
                if (done) {
                    if (buffer.trim()) {
                        controller.enqueue(parseAIEvent(JSON.parse(buffer)));
                    }
                    controller.close();
                    return;
                }
                if (emitted) return;
            }
        },
        async cancel(reason) {
            await reader.cancel(reason).catch(() => {});
        },
    });
}

export interface StreamEventEffects {
    requestSnapshot?: AIRequestSnapshot;
    error?: AIErrorPart;
    liveAnnouncement?: string;
}

/**
 * Applies a single normalized stream event to an in-memory transcript array.
 * Mutates `messages` in place for fine-grained reactive updates and returns any
 * side-channel UI state changes (debug snapshot, error banner, live announcement).
 */
export function applyStreamEvent(
    messages: NormalizedAIMessage[],
    event: NormalizedAIEvent,
): StreamEventEffects {
    if (event.type === "request.snapshot") {
        return {
            requestSnapshot: {
                requestId: event.requestId,
                model: event.model,
                messages: event.messages,
            },
        };
    }

    if (event.type === "message.start") {
        // `event.conversationId` is deliberately ignored: conversation identity is owned
        // by the caller before the stream begins.
        messages.push({
            id: event.messageId,
            role: "assistant",
            parts: [],
            status: "streaming",
            createdAt: new Date().toISOString(),
            resolvedModel: event.model,
        });
        return {};
    }

    const messageId = "messageId" in event ? event.messageId : undefined;
    const message = messageId ? messages.find((item) => item.id === messageId) : undefined;

    switch (event.type) {
        case "message.delta": {
            if (!message) return {};
            if (message.reasoning && !message.reasoning.endedAt) {
                message.reasoning.endedAt = new Date().toISOString();
            }
            const last = message.parts.at(-1);
            if (last?.type === "text") last.text += event.delta;
            else message.parts.push({ type: "text", text: event.delta });
            return {};
        }
        case "reasoning.delta": {
            if (!message) return {};
            if (message.reasoning) {
                message.reasoning.text += event.delta;
                return {};
            }
            message.reasoning = { text: event.delta, startedAt: new Date().toISOString() };
            return { liveAnnouncement: "Coach is thinking" };
        }
        case "status":
            return message ? { liveAnnouncement: event.label } : {};
        case "tool.proposed": {
            if (!message) return {};
            message.parts.push({
                type: "tool",
                runId: event.runId,
                tool: event.tool,
                status: "proposed",
                summary: event.summary,
            });
            return { liveAnnouncement: "Coach activity requires attention" };
        }
        case "tool.started": {
            const tool = message?.parts.find(
                (part) => part.type === "tool" && part.runId === event.runId,
            );
            if (tool?.type === "tool") tool.status = "running";
            return {};
        }
        case "tool.result": {
            const tool = message?.parts.find(
                (part) => part.type === "tool" && part.runId === event.runId,
            );
            if (tool?.type === "tool") {
                tool.status = "succeeded";
                tool.summary = event.summary;
            }
            return message ? { liveAnnouncement: "Coach activity complete" } : {};
        }
        case "error": {
            const error: AIErrorPart = {
                type: "error",
                code: event.code,
                message: event.message,
                retryable: event.retryable,
            };
            if (message) message.parts.push(error);
            return { error };
        }
        case "message.done": {
            if (!message) return {};
            message.status = event.status;
            if (event.finishReason) {
                message.parts.push({ type: "completion", reason: event.finishReason });
            }
            if (message.reasoning && !message.reasoning.endedAt) {
                message.reasoning.endedAt = new Date().toISOString();
            }
            return {
                liveAnnouncement:
                    completionNotice(event.finishReason) ??
                    (event.status === "complete"
                        ? "Coach response complete"
                        : "Coach response ended"),
            };
        }
        case "usage":
            return {};
    }
}
