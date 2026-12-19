import { describe, expect, test } from "bun:test";
import type { AIProviderMessage, NormalizedAIMessage } from "../types";
import { buildProviderMessages, toProviderMessages } from "./messages";

const user = (text: string, renderedContext?: string): NormalizedAIMessage => ({
    id: text,
    role: "user",
    parts: [{ type: "text", text }],
    status: "complete",
    createdAt: "2026-08-07T00:00:00.000Z",
    renderedContext,
});

const assistant = (text: string, status: "complete" | "failed" = "complete"): NormalizedAIMessage => ({
    id: text,
    role: "assistant",
    parts: [{ type: "text", text }],
    status,
    createdAt: "2026-08-07T00:00:00.000Z",
});

const shape = (messages: AIProviderMessage[]) =>
    messages.map((message) => `${message.role}: ${message.content}`);

describe("provider message assembly", () => {
    test("places active context in system and keeps every user turn verbatim", () => {
        const messages = buildProviderMessages({
            requestId: "r-1",
            model: "auto",
            message: "what now?",
            policy: "coaching",
            systemContext: "## Problem\nFind $x$.",
            renderedContext: "",
            history: [
                user("How do I start?"),
                assistant("What have you tried?"),
                user("stuck"),
                assistant("Try splitting it up."),
            ],
        });

        expect(messages[0]?.role).toBe("system");
        expect(messages[0]?.content).toContain("## Problem\nFind $x$.");
        expect(shape(messages.slice(1))).toEqual([
            "user: How do I start?",
            "assistant: What have you tried?",
            "user: stuck",
            "assistant: Try splitting it up.",
            "user: what now?",
        ]);
    });

    test("attaches turn-local context cleanly to its user turn without synthetic assistant turns", () => {
        const messages = toProviderMessages(
            [],
            "What does this line mean?",
            "SYSTEM",
            "Selected text:\n> $a^2 - b^2$",
        );
        expect(shape(messages)).toEqual([
            "system: SYSTEM",
            "user: Selected text:\n> $a^2 - b^2$\n\nWhat does this line mean?",
        ]);
        expect(messages.filter((message) => message.role === "assistant")).toHaveLength(0);
    });

    test("never emits two messages of the same role in a row", () => {
        const messages = toProviderMessages(
            [
                user("first"),
                assistant("broken", "failed"),
                user("second", "Selected text:\n> chosen text"),
            ],
            "third",
            "SYSTEM",
        );
        const adjacent = messages.filter(
            (message, index) => index > 0 && messages[index - 1].role === message.role,
        );
        expect(adjacent).toEqual([]);
        expect(messages.filter((message) => message.role === "assistant")).toHaveLength(0);
        expect(shape(messages)).toEqual([
            "system: SYSTEM",
            "user: first\n\nSelected text:\n> chosen text\n\nsecond\n\nthird",
        ]);
    });

    test("drops empty turns", () => {
        const messages = toProviderMessages(
            [user("", "Selected text:\n> ignored"), assistant("hi")],
            "go on",
            "SYSTEM",
        );
        expect(shape(messages)).toEqual(["system: SYSTEM", "assistant: hi", "user: go on"]);
    });
});
