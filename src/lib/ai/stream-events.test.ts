import { describe, expect, test } from "bun:test";
import type { NormalizedAIEvent, NormalizedAIMessage } from "./types";
import { applyStreamEvent, createTurnAccumulator, decodeNDJSONEvents } from "./stream-events";

function ndjsonStream(...lines: string[]): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    return new ReadableStream({
        start(controller) {
            for (const line of lines) controller.enqueue(encoder.encode(line));
            controller.close();
        },
    });
}

describe("createTurnAccumulator", () => {
    test("tracks message identity, text, usage, finish reason, and status", () => {
        const acc = createTurnAccumulator("hosted:auto");
        acc.record({
            type: "message.start",
            messageId: "m-1",
            conversationId: "c-1",
            model: "hosted:auto",
        });
        acc.record({ type: "message.delta", messageId: "m-1", delta: "Try " });
        acc.record({ type: "message.delta", messageId: "m-1", delta: "factoring." });
        acc.record({
            type: "usage",
            messageId: "m-1",
            usage: { inputTokens: 10, outputTokens: 5 },
        });
        acc.record({
            type: "message.done",
            messageId: "m-1",
            status: "complete",
            finishReason: "stop",
        });

        expect(acc.snapshot()).toEqual({
            messageId: "m-1",
            model: "hosted:auto",
            text: "Try factoring.",
            status: "complete",
            usage: { inputTokens: 10, outputTokens: 5 },
            finishReason: "stop",
        });
        expect(acc.finalStatus()).toBe("complete");
    });

    test("treats an unfinished stream as cancelled", () => {
        const acc = createTurnAccumulator("openai:gpt-4o");
        acc.record({
            type: "message.start",
            messageId: "m-1",
            conversationId: "c-1",
            model: "openai:gpt-4o",
        });
        acc.record({ type: "message.delta", messageId: "m-1", delta: "Partial" });
        expect(acc.finalStatus()).toBe("cancelled");
    });
});

describe("decodeNDJSONEvents", () => {
    test("decodes chunk-split NDJSON lines into normalized events", async () => {
        const start = JSON.stringify({
            type: "message.start",
            messageId: "m-1",
            conversationId: "c-1",
            model: "hosted:auto",
        });
        const delta = JSON.stringify({
            type: "message.delta",
            messageId: "m-1",
            delta: "Hello",
        });
        const stream = decodeNDJSONEvents(
            ndjsonStream(start.slice(0, 12), `${start.slice(12)}\n\n`, delta),
        );
        const reader = stream.getReader();
        const events: NormalizedAIEvent[] = [];
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            events.push(value);
        }
        expect(events).toEqual([
            {
                type: "message.start",
                messageId: "m-1",
                conversationId: "c-1",
                model: "hosted:auto",
            },
            { type: "message.delta", messageId: "m-1", delta: "Hello" },
        ]);
    });
});

describe("applyStreamEvent", () => {
    test("keeps reasoning in its own lane and closes it once answer text starts", () => {
        const messages: NormalizedAIMessage[] = [];
        applyStreamEvent(messages, {
            type: "message.start",
            messageId: "m-1",
            conversationId: "ignored",
            model: "byok:r1",
        });
        const openEffects = applyStreamEvent(messages, {
            type: "reasoning.delta",
            messageId: "m-1",
            delta: "step 1",
        });
        expect(openEffects.liveAnnouncement).toBe("Coach is thinking");
        expect(messages[0]?.reasoning?.endedAt).toBeUndefined();

        applyStreamEvent(messages, {
            type: "message.delta",
            messageId: "m-1",
            delta: "Answer",
        });
        expect(messages[0]?.reasoning?.endedAt).toBeTruthy();
        expect(messages[0]?.parts).toEqual([{ type: "text", text: "Answer" }]);

        const doneEffects = applyStreamEvent(messages, {
            type: "message.done",
            messageId: "m-1",
            status: "complete",
            finishReason: "length",
        });
        expect(messages[0]?.status).toBe("complete");
        expect(messages[0]?.parts).toEqual([
            { type: "text", text: "Answer" },
            { type: "completion", reason: "length" },
        ]);
        expect(doneEffects.liveAnnouncement).toContain("token limit");
    });
});
