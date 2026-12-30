import { describe, expect, test } from "bun:test";
import type { AIProviderMessage, NormalizedAIMessage } from "../types";
import { buildProviderMessages, toModelMessages, toProviderMessages } from "./messages";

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

const shape = (messages: AIProviderMessage[]) => messages.map((message) => `${message.role}: ${message.content}`);

describe("provider message assembly", () => {
    test("places active context in system and keeps every user turn verbatim", () => {
        const messages = buildProviderMessages({
            requestId: "r-1",
            model: "auto",
            message: "what now?",
            policy: "solving",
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
        const messages = toProviderMessages([], "What does this line mean?", "SYSTEM", "Selected text:\n> $a^2 - b^2$");
        expect(shape(messages)).toEqual([
            "system: SYSTEM",
            "user: Selected text:\n> $a^2 - b^2$\n\nWhat does this line mean?",
        ]);
        expect(messages.filter((message) => message.role === "assistant")).toHaveLength(0);
    });

    test("never emits two messages of the same role in a row", () => {
        const messages = toProviderMessages(
            [user("first"), assistant("broken", "failed"), user("second", "Selected text:\n> chosen text")],
            "third",
            "SYSTEM",
        );
        const adjacent = messages.filter((message, index) => index > 0 && messages[index - 1].role === message.role);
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

    test("attaches diagram images in exact document order on the first user message", () => {
        const base: AIProviderMessage[] = [
            { role: "system", content: "SYSTEM" },
            { role: "user", content: "First question" },
            { role: "assistant", content: "First answer" },
            { role: "user", content: "Follow-up" },
        ];

        const modelMessages = toModelMessages(base, [
            { index: 1, url: "https://cdn.example.com/fig1.png" },
            { index: 2, url: "https://cdn.example.com/fig2.png", alt: "triangle ABC" },
        ]);

        expect(modelMessages).toEqual([
            { role: "system", content: "SYSTEM" },
            {
                role: "user",
                content: [
                    { type: "text", text: "Diagram 1:" },
                    { type: "image", image: "https://cdn.example.com/fig1.png" },
                    { type: "text", text: "Diagram 2 (triangle ABC):" },
                    { type: "image", image: "https://cdn.example.com/fig2.png" },
                    { type: "text", text: "First question" },
                ],
            },
            { role: "assistant", content: "First answer" },
            { role: "user", content: "Follow-up" },
        ]);
    });

    test("omits tool guidance when tools are not enabled and includes it when enabled", () => {
        const withoutTools = buildProviderMessages(
            {
                requestId: "r-2",
                model: "auto",
                message: "hint?",
                policy: "solving",
                systemContext: "## Problem\nProblem ID: 1\nFind $x$.\nOfficial solutions available: yes",
                renderedContext: "",
                history: [],
            },
            { toolsEnabled: false },
        );
        expect(withoutTools[0]?.content).not.toContain("get_official_solutions");

        const withTools = buildProviderMessages(
            {
                requestId: "r-3",
                model: "auto",
                message: "hint?",
                policy: "solving",
                systemContext: "## Problem\nProblem ID: 1\nFind $x$.\nOfficial solutions available: yes",
                renderedContext: "",
                history: [],
            },
            { toolsEnabled: true },
        );
        expect(withTools[0]?.content).toContain("get_official_solutions");
    });

    test("returns plain text model messages when no diagram images are present", () => {
        const base: AIProviderMessage[] = [
            { role: "system", content: "SYSTEM" },
            { role: "user", content: "Hello" },
        ];
        expect(toModelMessages(base, [])).toEqual(base);
        expect(toModelMessages(base)).toEqual(base);
    });

    test("attaches student-uploaded images in upload order on the last user message", () => {
        const base: AIProviderMessage[] = [
            { role: "system", content: "SYSTEM" },
            { role: "user", content: "First turn" },
            { role: "assistant", content: "First reply" },
            { role: "user", content: "Check my work" },
        ];

        const modelMessages = toModelMessages(base, undefined, [
            { dataUrl: "data:image/png;base64,AAAA", mediaType: "image/png", name: "work-1.png" },
            { dataUrl: "data:image/jpeg;base64,BBBB", mediaType: "image/jpeg" },
        ]);

        expect(modelMessages).toEqual([
            { role: "system", content: "SYSTEM" },
            { role: "user", content: "First turn" },
            { role: "assistant", content: "First reply" },
            {
                role: "user",
                content: [
                    { type: "text", text: "Student image 1 (work-1.png):" },
                    { type: "image", image: "data:image/png;base64,AAAA", mediaType: "image/png" },
                    { type: "text", text: "Student image 2:" },
                    { type: "image", image: "data:image/jpeg;base64,BBBB", mediaType: "image/jpeg" },
                    { type: "text", text: "Check my work" },
                ],
            },
        ]);
    });

    test("attaches context diagrams on the first user turn and student images on the last user turn", () => {
        const base: AIProviderMessage[] = [
            { role: "system", content: "SYSTEM" },
            { role: "user", content: "How do I start?" },
            { role: "assistant", content: "Try labeling the angles." },
            { role: "user", content: "Here is my sketch" },
        ];

        const modelMessages = toModelMessages(
            base,
            [{ index: 1, url: "https://cdn.example.com/diagram.png", alt: "problem figure" }],
            [{ dataUrl: "data:image/webp;base64,CCCC", mediaType: "image/webp", name: "sketch.webp" }],
        );

        expect(modelMessages).toEqual([
            { role: "system", content: "SYSTEM" },
            {
                role: "user",
                content: [
                    { type: "text", text: "Diagram 1 (problem figure):" },
                    { type: "image", image: "https://cdn.example.com/diagram.png" },
                    { type: "text", text: "How do I start?" },
                ],
            },
            { role: "assistant", content: "Try labeling the angles." },
            {
                role: "user",
                content: [
                    { type: "text", text: "Student image 1 (sketch.webp):" },
                    { type: "image", image: "data:image/webp;base64,CCCC", mediaType: "image/webp" },
                    { type: "text", text: "Here is my sketch" },
                ],
            },
        ]);
    });

    test("emits context diagrams before student images on a single-turn message", () => {
        const base: AIProviderMessage[] = [
            { role: "system", content: "SYSTEM" },
            { role: "user", content: "Did I set up the ratio right?" },
        ];

        const modelMessages = toModelMessages(
            base,
            [{ index: 1, url: "https://cdn.example.com/fig1.png" }],
            [
                { dataUrl: "data:image/png;base64,DDDD", mediaType: "image/png", name: "attempt.png" },
                { dataUrl: "data:image/png;base64,EEEE", mediaType: "image/png" },
            ],
        );

        expect(modelMessages).toEqual([
            { role: "system", content: "SYSTEM" },
            {
                role: "user",
                content: [
                    { type: "text", text: "Diagram 1:" },
                    { type: "image", image: "https://cdn.example.com/fig1.png" },
                    { type: "text", text: "Student image 1 (attempt.png):" },
                    { type: "image", image: "data:image/png;base64,DDDD", mediaType: "image/png" },
                    { type: "text", text: "Student image 2:" },
                    { type: "image", image: "data:image/png;base64,EEEE", mediaType: "image/png" },
                    { type: "text", text: "Did I set up the ratio right?" },
                ],
            },
        ]);
    });
});
