import { describe, expect, test } from "bun:test";
import {
    AISchemaError,
    EPHEMERAL_HISTORY_MAX_MESSAGES,
    EPHEMERAL_HISTORY_MAX_MESSAGE_CHARS,
    EPHEMERAL_HISTORY_MAX_TOTAL_CHARS,
    parseAIEvent,
    parseBootstrap,
    parseChatRequest,
    parseConnectionCredential,
    parseConversationDetail,
    parseConversationList,
    parseEphemeralHistory,
    parseMessagePart,
    parseModelReference,
    parsePolicy,
    parseThreadIdentity,
    parseWorkThreadResponse,
} from "./schemas";
import { MAX_USER_IMAGES } from "./images";

describe("AI runtime schemas", () => {
    test("accepts a minimal provider-neutral chat request", () => {
        expect(parseChatRequest({ model: "auto", message: "Hello" })).toEqual({
            model: "auto",
            message: "Hello",
            contextSnapshot: {
                version: 2,
                policy: "assist",
                scope: [],
                attachments: [],
            },
            // Recording a turn is the default; history-disabled chats opt out.
            persist: true,
        });
    });

    test("a non-persisted turn asks not to be recorded", () => {
        expect(parseChatRequest({ model: "auto", message: "Hello", persist: false }).persist).toBe(false);
        expect(() => parseChatRequest({ model: "auto", message: "Hello", persist: "no" })).toThrow(AISchemaError);
    });

    test("debug request capture is explicit and boolean", () => {
        expect(parseChatRequest({ model: "auto", message: "Hello", debug: true }).debug).toBe(true);
        expect(() => parseChatRequest({ model: "auto", message: "Hello", debug: "yes" })).toThrow(AISchemaError);
    });

    test("rejects provider-shaped and oversized request data", () => {
        expect(() => parseChatRequest({ model: "not a ref", message: "Hello" })).toThrow(AISchemaError);
        expect(() => parseChatRequest({ model: "auto", message: "x".repeat(8_001) })).toThrow(AISchemaError);
        expect(() => parseChatRequest({ model: "auto", message: "   " })).toThrow(AISchemaError);
    });

    test("drops client-supplied providerOptions so OpenRouter extras cannot be spoofed", () => {
        const parsed = parseChatRequest({
            model: "hosted:auto",
            message: "Hello",
            providerOptions: { hosted: { models: ["evil/model"] } },
        });
        expect(parsed).not.toHaveProperty("providerOptions");
    });

    test("accepts vendor-namespaced model references", () => {
        for (const reference of [
            "openai:gpt-4o",
            "openrouter:openai/gpt-4o",
            "together:meta-llama/Llama-3.3-70B-Instruct-Turbo",
            "custom-lab:ns/model:v2",
        ]) {
            expect(parseModelReference(reference)).toBe(reference);
        }
        expect(parseModelReference("auto")).toBe("auto");
    });

    test("rejects malformed model references", () => {
        for (const reference of ["gpt-4o", "openai:", ":gpt-4o", "open ai:gpt-4o"]) {
            expect(() => parseModelReference(reference)).toThrow(AISchemaError);
        }
    });

    test("accepts a well-formed connection credential", () => {
        const connection = parseConnectionCredential({
            id: "openai",
            preset: "openai",
            label: "My OpenAI",
            baseURL: "https://api.openai.com/v1",
            apiKey: "sk-secret",
        });
        expect(connection.baseURL).toBe("https://api.openai.com/v1");
    });

    test("allows a keyless custom endpoint but requires keys for presets", () => {
        const base = {
            id: "local",
            preset: "custom",
            label: "Local",
            baseURL: "https://llm.example.com/v1",
        };
        expect(parseConnectionCredential(base).apiKey).toBe("");
        expect(() => parseConnectionCredential({ ...base, id: "openai", preset: "openai" })).toThrow(AISchemaError);
    });

    test("allows local endpoints, which the user's own browser reaches", () => {
        for (const baseURL of ["http://localhost:11434/v1", "http://127.0.0.1:8000/v1", "https://192.168.1.10/v1"]) {
            expect(parseConnectionCredential({ id: "local", preset: "custom", label: "Local", baseURL }).baseURL).toBe(
                baseURL,
            );
        }
    });

    test("rejects unsafe or malformed connections", () => {
        const valid = {
            id: "openai",
            preset: "openai",
            label: "My OpenAI",
            baseURL: "https://api.openai.com/v1",
            apiKey: "sk-secret",
        };
        // "mock" and "hosted" are reserved for server-owned adapters.
        expect(() => parseConnectionCredential({ ...valid, id: "mock" })).toThrow(AISchemaError);
        expect(() => parseConnectionCredential({ ...valid, id: "hosted" })).toThrow(AISchemaError);
        expect(() => parseConnectionCredential({ ...valid, id: "Not Valid" })).toThrow(AISchemaError);
        for (const baseURL of ["not a url", "ftp://example.com/v1", "file:///etc/passwd"]) {
            expect(() => parseConnectionCredential({ ...valid, baseURL })).toThrow(AISchemaError);
        }
    });

    test("validates per-turn fact snapshots without accepting rendered prose", () => {
        const parsed = parseChatRequest({
            model: "auto",
            message: "Check this",
            policy: "solving",
            contextSnapshot: [
                { kind: "problem", id: 42 },
                {
                    kind: "attempt",
                    problemId: 42,
                    answer: "B",
                    triesUsed: 1,
                    submitted: false,
                    revealed: false,
                    elapsedMs: 5000,
                },
            ],
        });
        expect(parsed.contextSnapshot.scope).toEqual([{ kind: "problem", id: 42 }]);
        expect(parsed.contextSnapshot.attachments).toEqual([]);
        expect(parsed.contextSnapshot.policy).toBe("solving");
        const authoritative = parseChatRequest({
            model: "auto",
            message: "Check this too",
            policy: "solving",
            contextSnapshot: {
                version: 2,
                policy: "reviewing",
                scope: [{ kind: "problem", id: 42 }],
                attachments: [],
            },
        });
        expect(authoritative.contextSnapshot.policy).toBe("reviewing");
        const stripped = parseChatRequest({
            model: "auto",
            message: "Nope",
            contextSnapshot: [{ kind: "problem", id: 42, rendered: "trust me" }],
        });
        expect(stripped.contextSnapshot.scope[0]).toEqual({ kind: "problem", id: 42 });
    });

    test("accepts solving, reviewing, and assist policies and maps legacy DB policies to solving", () => {
        expect(parsePolicy("solving")).toBe("solving");
        expect(parsePolicy("reviewing")).toBe("reviewing");
        expect(parsePolicy("assist")).toBe("assist");
        expect(parsePolicy(undefined)).toBe("assist");
        expect(parsePolicy("coaching")).toBe("solving");
        expect(parsePolicy("test-locked")).toBe("solving");
        expect(() => parsePolicy("unknown")).toThrow(AISchemaError);

        const historical = parseConversationDetail({
            conversation: {
                id: "conversation-legacy",
                title: "Legacy Thread",
                createdAt: "2026-07-16T10:00:00Z",
                updatedAt: "2026-07-16T11:00:00Z",
                messages: [
                    {
                        id: "msg-1",
                        role: "user",
                        parts: [{ type: "text", text: "Hint?" }],
                        status: "complete",
                        createdAt: "2026-07-16T10:00:00Z",
                        contextSnapshot: {
                            version: 2,
                            policy: "coaching",
                            scope: [{ kind: "problem", id: 42 }],
                            attachments: [],
                        },
                    },
                    {
                        id: "msg-2",
                        role: "user",
                        parts: [{ type: "text", text: "Clarify?" }],
                        status: "complete",
                        createdAt: "2026-07-16T10:01:00Z",
                        contextSnapshot: {
                            version: 2,
                            policy: "test-locked",
                            scope: [{ kind: "problem", id: 42 }],
                            attachments: [],
                        },
                    },
                ],
            },
        });
        expect(historical.conversation.messages[0]?.contextSnapshot?.policy).toBe("solving");
        expect(historical.conversation.messages[1]?.contextSnapshot?.policy).toBe("solving");
    });

    test("validates normalized stream events", () => {
        expect(parseAIEvent({ type: "message.delta", messageId: "message-1", delta: "Hi" })).toEqual({
            type: "message.delta",
            messageId: "message-1",
            delta: "Hi",
        });
        expect(
            parseAIEvent({
                type: "request.snapshot",
                requestId: "request-1",
                model: "openai:gpt-4o",
                messages: [
                    { role: "system", content: "System" },
                    { role: "user", content: "Question" },
                ],
            }),
        ).toEqual({
            type: "request.snapshot",
            requestId: "request-1",
            model: "openai:gpt-4o",
            messages: [
                { role: "system", content: "System" },
                { role: "user", content: "Question" },
            ],
        });
        expect(() => parseAIEvent({ type: "provider.raw", payload: {} })).toThrow(AISchemaError);
    });

    test("validates provider catalog, tool, and permission boundaries", () => {
        const capabilities = {
            chat: true,
            streaming: true,
            tools: false,
            vision: false,
            structuredOutput: true,
        };
        expect(
            parseBootstrap({
                enabled: true,
                connections: [
                    {
                        id: "preview",
                        label: "Preview",
                        authMethods: ["hosted"],
                        capabilities,
                        connectionState: "connected",
                    },
                ],
                models: [
                    {
                        reference: "preview:model",
                        providerId: "preview",
                        id: "model",
                        label: "Model",
                        capabilities,
                        tags: [],
                        available: true,
                    },
                ],
                defaultModel: "auto",
                historyEnabled: true,
            }).models[0]?.reference,
        ).toBe("preview:model");
    });
});

describe("ephemeral history validation", () => {
    const turn = (role: string, text: string) => ({ role, text });

    test("accepts bounded text-only user and assistant turns", () => {
        expect(parseEphemeralHistory([turn("user", "Hi"), turn("assistant", " There ")])).toEqual([
            { role: "user", text: "Hi" },
            { role: "assistant", text: "There" },
        ]);
    });

    test("treats absent history as empty", () => {
        expect(parseEphemeralHistory(undefined)).toEqual([]);
        expect(parseEphemeralHistory(null)).toEqual([]);
    });

    test("rejects non-arrays, bad roles, blank text, and non-text content", () => {
        expect(() => parseEphemeralHistory("nope")).toThrow(AISchemaError);
        expect(() => parseEphemeralHistory([turn("system", "hi")])).toThrow(AISchemaError);
        expect(() => parseEphemeralHistory([turn("tool", "hi")])).toThrow(AISchemaError);
        expect(() => parseEphemeralHistory([turn("user", "   ")])).toThrow(AISchemaError);
        expect(() => parseEphemeralHistory([{ role: "user", parts: [{ type: "text" }] }])).toThrow(AISchemaError);
    });

    test("rejects too many messages", () => {
        const history = Array.from({ length: EPHEMERAL_HISTORY_MAX_MESSAGES }, () => turn("user", "hi"));
        expect(parseEphemeralHistory(history)).toHaveLength(EPHEMERAL_HISTORY_MAX_MESSAGES);
        expect(() => parseEphemeralHistory([...history, turn("user", "one too many")])).toThrow(AISchemaError);
    });

    test("rejects an oversized single message", () => {
        const text = "x".repeat(EPHEMERAL_HISTORY_MAX_MESSAGE_CHARS + 1);
        expect(() => parseEphemeralHistory([turn("user", text)])).toThrow(AISchemaError);
    });

    test("rejects history over the total character budget", () => {
        const chunk = "x".repeat(EPHEMERAL_HISTORY_MAX_MESSAGE_CHARS);
        const count = Math.ceil(EPHEMERAL_HISTORY_MAX_TOTAL_CHARS / EPHEMERAL_HISTORY_MAX_MESSAGE_CHARS) + 1;
        const history = Array.from({ length: count }, () => turn("user", chunk));
        expect(() => parseEphemeralHistory(history)).toThrow(AISchemaError);
    });

    test("carries validated history through a chat request", () => {
        const body = parseChatRequest({
            model: "auto",
            message: "Continue",
            ephemeralHistory: [turn("user", "Earlier")],
        });
        expect(body.ephemeralHistory).toEqual([{ role: "user", text: "Earlier" }]);
        expect(() =>
            parseChatRequest({ model: "auto", message: "Continue", ephemeralHistory: [turn("system", "x")] }),
        ).toThrow(AISchemaError);
    });
});

describe("conversation list and detail responses", () => {
    test("parses a list page with a cursor", () => {
        const payload = parseConversationList({
            conversations: [
                {
                    id: "conversation-1",
                    title: "Factoring",
                    preview: "Try a difference of squares",
                    messageCount: 4,
                    createdAt: "2026-07-16T10:00:00Z",
                    updatedAt: "2026-07-16T11:00:00Z",
                },
            ],
            nextCursor: "abc",
        });
        expect(payload.conversations).toHaveLength(1);
        expect(payload.nextCursor).toBe("abc");
    });

    test("tolerates an empty preview and a missing cursor", () => {
        const payload = parseConversationList({
            conversations: [
                {
                    id: "conversation-1",
                    title: "New conversation",
                    preview: "",
                    messageCount: 0,
                    createdAt: "2026-07-16T10:00:00Z",
                    updatedAt: "2026-07-16T10:00:00Z",
                },
            ],
        });
        expect(payload.conversations[0].preview).toBe("");
        expect(payload.nextCursor).toBeUndefined();
    });

    test("parses detail messages and rejects a malformed shape", () => {
        const payload = parseConversationDetail({
            conversation: {
                id: "conversation-1",
                title: "Factoring",
                createdAt: "2026-07-16T10:00:00Z",
                updatedAt: "2026-07-16T11:00:00Z",
                messages: [
                    {
                        id: "message-1",
                        role: "user",
                        parts: [{ type: "text", text: "Hello" }],
                        status: "complete",
                        createdAt: "2026-07-16T10:00:00Z",
                    },
                ],
            },
        });
        expect(payload.conversation.messages[0].parts[0]).toEqual({ type: "text", text: "Hello" });
        expect(() => parseConversationDetail({ conversation: { id: "x" } })).toThrow(AISchemaError);
    });
});

describe("thread identity", () => {
    test("an assist thread has no anchor", () => {
        expect(parseThreadIdentity({ kind: "assist" })).toEqual({ kind: "assist" });
    });

    test("a work anchor carries the problem and the sitting", () => {
        expect(
            parseThreadIdentity({
                kind: "work",
                anchor: { problemId: 42, practiceSessionId: 7 },
            }),
        ).toEqual({ kind: "work", anchor: { problemId: 42, practiceSessionId: 7 } });
    });

    test("library work has a null sitting rather than a missing one", () => {
        // Null is a single index slot (`nulls not distinct`), so it has to survive
        // the round trip as null rather than as undefined.
        expect(parseThreadIdentity({ kind: "work", anchor: { problemId: 42 } })?.anchor).toEqual({
            problemId: 42,
            practiceSessionId: null,
        });
    });

    test("an assist thread may not smuggle an anchor into the work index", () => {
        expect(() => parseThreadIdentity({ kind: "assist", anchor: { problemId: 42 } })).toThrow(AISchemaError);
    });

    test("a one-shot is not a storable kind", () => {
        expect(() => parseThreadIdentity({ kind: "one-shot" })).toThrow(AISchemaError);
    });

    test("rejects ids that would land in a bigint column wrong", () => {
        // A stringified id is the dangerous one: `practice_session_id` has no FK, so a
        // bad value would store fine and never match the anchor lookup again.
        expect(() => parseThreadIdentity({ kind: "work", anchor: { problemId: "42" } })).toThrow(AISchemaError);
        expect(() => parseThreadIdentity({ kind: "work", anchor: { problemId: 4.2 } })).toThrow(AISchemaError);
    });

    test("a chat request carries the thread it writes into", () => {
        const request = parseChatRequest({
            message: "hint please",
            thread: { kind: "work", anchor: { problemId: 42, practiceSessionId: 7 } },
        });
        expect(request.thread?.anchor?.problemId).toBe(42);
    });
});

describe("work thread lookups", () => {
    test("no thread for this sitting is an ordinary answer", () => {
        expect(parseWorkThreadResponse({ conversation: null }).conversation).toBeNull();
    });

    test("parses the offered thread", () => {
        const payload = parseWorkThreadResponse({
            conversation: {
                id: "conversation-1",
                title: "AMC 10A #18",
                preview: "where do I start?",
                messageCount: 4,
                lastActiveAt: "2026-08-05T10:00:00Z",
            },
        });
        expect(payload.conversation?.lastActiveAt).toBe("2026-08-05T10:00:00Z");
    });
});

describe("stored thread kind", () => {
    test("a reopened work thread comes back with its anchor", () => {
        const payload = parseConversationDetail({
            conversation: {
                id: "conversation-1",
                title: "AMC 10A #18",
                kind: "work",
                anchor: { problemId: 42, practiceSessionId: 7 },
                createdAt: "2026-08-05T10:00:00Z",
                updatedAt: "2026-08-05T11:00:00Z",
                messages: [],
            },
        });
        expect(payload.conversation.kind).toBe("work");
        expect(payload.conversation.anchor).toEqual({ problemId: 42, practiceSessionId: 7 });
    });

    test("a conversation with no kind reads as assist", () => {
        const payload = parseConversationDetail({
            conversation: {
                id: "conversation-1",
                title: "Factoring",
                createdAt: "2026-08-05T10:00:00Z",
                updatedAt: "2026-08-05T11:00:00Z",
                messages: [],
            },
        });
        expect(payload.conversation.kind).toBe("assist");
        expect(payload.conversation.anchor).toBeUndefined();
    });
});

describe("chat image attachments and image message parts", () => {
    const validPng = {
        dataUrl: "data:image/png;base64,iVBORw0KGgo=",
        mediaType: "image/png" as const,
        name: "scratch.png",
    };

    test("accepts valid images on chat requests up to the limit", () => {
        const images = Array.from({ length: MAX_USER_IMAGES }, (_, i) => ({
            ...validPng,
            name: `page-${i + 1}.png`,
        }));
        const parsed = parseChatRequest({
            model: "hosted:auto",
            message: "Check my steps",
            images,
        });
        expect(parsed.images).toEqual(images);
    });

    test("omits images when empty or absent", () => {
        const parsed = parseChatRequest({ model: "auto", message: "Hello", images: [] });
        expect(parsed.images).toBeUndefined();
    });

    test("rejects too many images, unsupported media types, SVG, and malformed data URLs", () => {
        const tooMany = Array.from({ length: MAX_USER_IMAGES + 1 }, () => validPng);
        expect(() => parseChatRequest({ model: "auto", message: "Hi", images: tooMany })).toThrow(AISchemaError);

        // SVG and non-image types must be rejected.
        expect(() =>
            parseChatRequest({
                model: "auto",
                message: "Hi",
                images: [{ dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", mediaType: "image/svg+xml" }],
            }),
        ).toThrow(AISchemaError);

        // Mismatched mediaType vs data URL header
        expect(() =>
            parseChatRequest({
                model: "auto",
                message: "Hi",
                images: [{ dataUrl: "data:image/png;base64,iVBORw0KGgo=", mediaType: "image/jpeg" }],
            }),
        ).toThrow(AISchemaError);

        // Malformed / non-base64 data URL
        expect(() =>
            parseChatRequest({
                model: "auto",
                message: "Hi",
                images: [{ dataUrl: "data:image/png;base64,not valid!!", mediaType: "image/png" }],
            }),
        ).toThrow(AISchemaError);

        // Overlong image name
        expect(() =>
            parseChatRequest({
                model: "auto",
                message: "Hi",
                images: [{ ...validPng, name: "x".repeat(121) }],
            }),
        ).toThrow(AISchemaError);
    });

    test("parses valid image message parts and rejects malformed ones", () => {
        expect(parseMessagePart({ type: "image", ...validPng })).toEqual({
            type: "image",
            ...validPng,
        });
        expect(
            parseMessagePart({
                type: "image",
                dataUrl: "data:image/webp;base64,UklGRg==",
                mediaType: "image/webp",
            }),
        ).toEqual({
            type: "image",
            dataUrl: "data:image/webp;base64,UklGRg==",
            mediaType: "image/webp",
        });
        expect(() =>
            parseMessagePart({
                type: "image",
                dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
                mediaType: "image/svg+xml",
            }),
        ).toThrow(AISchemaError);
        expect(() =>
            parseMessagePart({
                type: "image",
                dataUrl: "https://example.com/nope.png",
                mediaType: "image/png",
            }),
        ).toThrow(AISchemaError);
    });
});
