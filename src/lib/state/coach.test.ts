import { beforeEach, describe, expect, mock, test } from "bun:test";

// Runes aren't compiled here, so `$state` is stubbed as identity (same pattern as
// shell.test.ts / whiteboard.test.ts). The Coach store uses `$state` only — the
// presentation rules under test are plain getters and methods.
const state = Object.assign(<T>(value: T): T => value, {
    snapshot: <T>(value: T): T => structuredClone(value),
    raw: <T>(value: T): T => value,
});
Object.assign(globalThis, { $state: state });

mock.module("$app/env", () => ({
    browser: false,
    dev: false,
    building: false,
    version: "test",
}));
mock.module("$app/environment", () => ({
    browser: false,
    dev: false,
    building: false,
    version: "test",
}));

const BOOTSTRAP = {
    enabled: true,
    connections: [],
    models: [],
    defaultModel: "auto",
    historyEnabled: false,
};

/**
 * A BYOK connection the store can select. Empty by default so every test above keeps
 * taking the server-proxied path, exactly as it did before these stubs existed.
 */
let wireConnections: unknown[] = [];
mock.module("./ai-credentials.svelte", () => ({
    aiCredentials: {
        get wireConnections() {
            return wireConnections;
        },
        get connections() {
            return [];
        },
        get hasAny() {
            return wireConnections.length > 0;
        },
    },
}));

/** Emits `message.start`, waits on the gate, then closes — so a test can interleave. */
let streamGate: PromiseWithResolvers<void> | null = null;
/** Reasoning chunks the mock stream emits before its answer delta. */
let streamReasoning: string[] = [];
let streamFinishReason: "stop" | "length" | "other" = "stop";
let directRequests: Array<Record<string, unknown>> = [];
let clientProviders: Array<{
    id: string;
    label: string;
    authMethods: readonly ("custom_endpoint" | "api_key")[];
    validateConnection: () => Promise<"connected" | "error">;
    connectionSummary: () => Promise<Record<string, unknown>>;
    listModels: () => Promise<unknown[]>;
    stream: () => Promise<ReadableStream>;
}> = [];
mock.module("#lib/ai/providers/client-registry.js", () => ({
    clientProviderRegistry: () => clientProviders,
    clientProviderById: () => ({
        id: "byok",
        label: "BYOK",
        authMethods: ["api_key"],
        stream: async (request: {
            requestId: string;
            message: string;
            images?: unknown[];
            debug?: boolean;
            signal?: AbortSignal;
        }) => {
            directRequests.push(request as Record<string, unknown>);
            return new ReadableStream({
                async start(controller) {
                    if (request.debug) {
                        controller.enqueue({
                            type: "request.snapshot",
                            requestId: request.requestId,
                            model: "byok:model-a",
                            messages: [
                                { role: "system", content: "SYSTEM" },
                                { role: "user", content: request.message },
                            ],
                        });
                    }
                    controller.enqueue({
                        type: "message.start",
                        messageId: "assistant-1",
                        conversationId: "provider-invented-id",
                        model: "byok:model-a",
                    });
                    for (const delta of streamReasoning) {
                        controller.enqueue({ type: "reasoning.delta", messageId: "assistant-1", delta });
                    }
                    controller.enqueue({ type: "message.delta", messageId: "assistant-1", delta: "hi" });
                    if (streamGate) await streamGate.promise;
                    // Mirrors OpenAICompatAdapter: a cancel surfaces as a stream error,
                    // which is the path that reaches #persistTurn with "cancelled".
                    if (request.signal?.aborted) {
                        controller.error(new DOMException("The operation was aborted", "AbortError"));
                        return;
                    }
                    controller.enqueue({
                        type: "message.done",
                        messageId: "assistant-1",
                        status: "complete",
                        finishReason: streamFinishReason,
                    });
                    controller.close();
                },
            });
        },
    }),
}));

interface RecordedRequest {
    url: string;
    body: Record<string, unknown>;
    authorization: string | null;
}

let bootstrapCalls = 0;
/** What `/api/ai/bootstrap` answers with — the saving preference is what varies. */
let bootstrapPayload: unknown = BOOTSTRAP;
let recorded: RecordedRequest[] = [];
let persistStatus = 200;
let chatFailOnce = false;
let chatStreamNdjson = false;
/** What the anchor lookup answers with; null is "this sitting has no thread yet". */
let workThread: Record<string, unknown> | null = null;
let workThreadCalls: string[] = [];
/** How many times the history list has been paged in. */
let conversationListCalls = 0;
let conversationListUrls: string[] = [];
/**
 * Arms one work-anchor 409: the next write that could create a row is told another
 * surface already owns this sitting, and which conversation won.
 */
let anchorConflictWinner: string | null = null;
const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
    });

globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.body) {
        recorded.push({
            url,
            body: JSON.parse(String(init.body)) as Record<string, unknown>,
            authorization: new Headers(init.headers).get("authorization"),
        });
    }
    if (url.includes("/api/ai/bootstrap")) {
        bootstrapCalls += 1;
        return json(bootstrapPayload);
    }
    if (url.includes("/api/ai/conversations?")) {
        conversationListCalls += 1;
        conversationListUrls.push(url);
        return json({ conversations: [] });
    }
    if (url.includes("/api/ai/work-thread")) {
        workThreadCalls.push(url);
        return json({ conversation: workThread });
    }
    if (anchorConflictWinner && (url.includes("/api/ai/messages") || url.includes("/api/ai/chat"))) {
        const winner = anchorConflictWinner;
        anchorConflictWinner = null;
        return json(
            {
                conversationId: winner,
                error: { code: "work_anchor_conflict", message: "already owned" },
            },
            409,
        );
    }
    if (url.includes("/api/ai/chat") && chatFailOnce) {
        chatFailOnce = false;
        return json({ error: { code: "chat_unavailable", message: "Temporary failure" } }, 503);
    }
    if (url.includes("/api/ai/chat") && chatStreamNdjson) {
        const ndjson = [
            JSON.stringify({
                type: "message.start",
                messageId: "assistant-chat-1",
                conversationId: "server-conv",
                model: "byok:model-a",
            }),
            JSON.stringify({ type: "message.delta", messageId: "assistant-chat-1", delta: "Try factoring." }),
            JSON.stringify({
                type: "message.done",
                messageId: "assistant-chat-1",
                status: "complete",
                finishReason: "stop",
            }),
        ].join("\n");
        return new Response(ndjson, {
            status: 200,
            headers: { "content-type": "application/x-ndjson" },
        });
    }
    if (url.includes("/api/ai/messages")) {
        return new Response(JSON.stringify({ conversationId: "server-invented-id" }), {
            status: persistStatus,
            headers: { "content-type": "application/json" },
        });
    }
    // A conversation detail read: /api/ai/conversations/<id>
    const detail = /\/api\/ai\/conversations\/([^?]+)$/.exec(url);
    if (detail && (!init?.method || init.method === "GET")) {
        return json({
            conversation: {
                id: detail[1],
                title: "Earlier chat",
                kind: "work",
                anchor: { problemId: 42, practiceSessionId: 7 },
                createdAt: "2026-08-05T00:00:00.000Z",
                updatedAt: "2026-08-05T00:00:00.000Z",
                messages: [
                    {
                        id: "11111111-1111-4111-8111-111111111111",
                        role: "user",
                        parts: [{ type: "text", text: "where do I start?" }],
                        status: "complete",
                        createdAt: "2026-08-05T00:00:00.000Z",
                    },
                ],
            },
        });
    }
    return new Response("{}", { headers: { "content-type": "application/json" } });
}) as unknown as typeof fetch;

const { problemContextLayer } = await import("#lib/ai/context/surfaces.js");
const { DEFAULT_IMAGE_ONLY_PROMPT, MAX_USER_IMAGES } = await import("#lib/ai/images.js");
const { coach } = await import("./coach.svelte");
const { settings } = await import("./settings.svelte");
const { utilityPanel } = await import("./utility-panel.svelte");

// The layout registers the real one; the store only cares that a "coach" view exists.
utilityPanel.register({
    view: "coach",
    ownerId: "test:coach",
    label: "Coach",
    content: (() => {}) as never,
});

beforeEach(() => {
    coach.configure(true);
    utilityPanel.close(false);
    coach.draft = "";
    coach.draftImages = [];
    coach.messages = [];
    coach.lastRequestSnapshot = null;
    coach.lastRequestSnapshotSource = null;
    coach.conversationId = undefined;
    coach.workAnchor = null;
    coach.tier = "assist";
    coach.contextLayers = [];
    coach.detachedContextIds = [];
    settings.debugMode = false;
    streamReasoning = [];
    streamFinishReason = "stop";
    directRequests = [];
});

describe("coach panel presentation", () => {
    test("opening the panel bootstraps lazily and shows the drawer", () => {
        expect(coach.openPanel(null)).toBe(true);
        expect(utilityPanel.activeView).toBe("coach");
        expect(coach.tier).toBe("assist");
    });

    test("a disabled Coach cannot open the panel", () => {
        coach.configure(false);
        expect(coach.openPanel(null)).toBe(false);
        expect(utilityPanel.activeView).toBe(null);
        coach.configure(true);
    });

    test("opening with no panel registered returns false cleanly", () => {
        utilityPanel.unregister("coach", "test:coach");
        expect(coach.openPanel(null)).toBe(false);
        expect(utilityPanel.activeView).toBe(null);
        utilityPanel.register({
            view: "coach",
            ownerId: "test:coach",
            label: "Coach",
            content: (() => {}) as never,
        });
    });
});

describe("coach chord", () => {
    test("toggles the side panel directly", () => {
        coach.toggleCoach(null);
        expect(utilityPanel.activeView).toBe("coach");
        coach.toggleCoach(null);
        expect(utilityPanel.activeView).toBe(null);
    });

    test("displaces another utility view with Coach", () => {
        utilityPanel.register({
            view: "whiteboard",
            ownerId: "test:whiteboard",
            label: "Scratch paper",
            content: (() => {}) as never,
        });
        utilityPanel.open("whiteboard");
        coach.toggleCoach(null);
        expect(utilityPanel.activeView).toBe("coach");
        utilityPanel.unregister("whiteboard", "test:whiteboard");
    });

    test("opens and focuses the inline target instead of opening the side panel", async () => {
        let opened = false;
        let focusCalls = 0;
        const unregister = coach.registerInlineTarget({
            isActive: () => opened,
            open: () => {
                opened = true;
            },
            focusComposer: () => {
                focusCalls += 1;
            },
        });

        coach.toggleCoach(null);
        await new Promise<void>((resolve) => queueMicrotask(() => resolve()));

        expect(opened).toBe(true);
        expect(focusCalls).toBe(1);
        expect(utilityPanel.activeView).toBe(null);
        unregister();
    });

    test("focuses an already-active inline composer without re-opening", async () => {
        let openCalls = 0;
        let focusCalls = 0;
        const unregister = coach.registerInlineTarget({
            isActive: () => true,
            open: () => {
                openCalls += 1;
            },
            focusComposer: () => {
                focusCalls += 1;
            },
        });

        coach.toggleCoach(null);
        await new Promise<void>((resolve) => queueMicrotask(() => resolve()));

        expect(openCalls).toBe(0);
        expect(focusCalls).toBe(1);
        expect(utilityPanel.activeView).toBe(null);
        unregister();
    });
});

describe("coach page presentation", () => {
    beforeEach(async () => {
        await coach.initialize();
        coach.bootstrap = { ...structuredClone(CONNECTED_BYOK), historyEnabled: true } as never;
        coach.newConversation();
        coach.conversations = [];
        coach.conversationsLoaded = false;
        conversationListCalls = 0;
        conversationListUrls = [];
    });

    test("fresh /coach session defaults to assist tier with no work anchor", () => {
        expect(coach.tier).toBe("assist");
        expect(coach.workAnchor).toBe(null);
        expect(utilityPanel.activeView).toBe(null);
    });

    test("the docked history rail loads the list without replacing the transcript", async () => {
        await coach.ensureConversations();
        expect(conversationListCalls).toBe(1);
        // The panel's history *view* is what stands in for the transcript; a rail
        // beside it must not turn that on.
        expect(coach.historyViewOpen).toBe(false);
        expect(coach.conversationsLoaded).toBe(true);

        // Opening the view afterwards is free — the page already paid for the fetch.
        await coach.openConversationList();
        expect(conversationListCalls).toBe(1);
        expect(coach.historyViewOpen).toBe(true);
        coach.closeConversationList();
    });

    test("problem-scoped history fetches with problemId and stays isolated from global history", async () => {
        await coach.ensureConversations();
        expect(conversationListUrls.at(-1)).not.toContain("problemId=");

        await coach.openConversationList(42);
        expect(conversationListUrls.at(-1)).toContain("problemId=42");
        expect(coach.historyViewOpen).toBe(true);
        expect(coach.historyFeed(42).loaded).toBe(true);
        coach.closeConversationList();
    });

    test("reopening a work thread on /coach re-attaches its problem context and supports detach/re-attach", async () => {
        await coach.selectConversation("22222222-2222-4222-8222-222222222222");

        expect(coach.workAnchor).toEqual({ problemId: 42, practiceSessionId: 7 });
        expect(coach.activeContexts).toEqual([
            { id: "problem:42", label: "Earlier chat", ref: { kind: "problem", id: 42 } },
        ]);

        coach.detachContext("problem:42");
        expect(coach.activeContexts).toHaveLength(0);
        expect(coach.detachedContexts).toEqual([
            { id: "problem:42", label: "Earlier chat", ref: { kind: "problem", id: 42 } },
        ]);

        coach.attachContext("problem:42");
        expect(coach.activeContexts).toHaveLength(1);
        expect(coach.detachedContexts).toHaveLength(0);

        // Starting a new chat on /coach (no problem registered on screen) drops the reopened anchor.
        coach.newConversation();
        expect(coach.workAnchor).toBeNull();
        expect(coach.tier).toBe("assist");
        expect(coach.activeContexts).toHaveLength(0);
    });
});

describe("coach bootstrap ownership", () => {
    test("initialize() runs once no matter how many entry points call it", async () => {
        // Every `openPanel` / `toggleCoach` above already called it, concurrently and
        // unawaited. Overlapping calls are held off by the in-flight guard and
        // later ones by `initialized`, so the whole file pays for one probe.
        await Promise.all([coach.initialize(), coach.initialize(), coach.initialize()]);
        await new Promise((resolve) => setTimeout(resolve, 0));
        await coach.initialize();
        expect(bootstrapCalls).toBe(1);
        expect(coach.initialized).toBe(true);
    });

    test("the mock stands down once the server offers a hosted connection", async () => {
        const capabilities = {
            chat: true,
            streaming: true,
            tools: false,
            vision: false,
            structuredOutput: false,
        };
        bootstrapPayload = {
            enabled: true,
            connections: [
                {
                    id: "mock",
                    label: "Mock",
                    authMethods: ["hosted"],
                    capabilities: { ...capabilities, tools: true, structuredOutput: true },
                    connectionState: "connected",
                },
                {
                    id: "hosted",
                    label: "ProblemCloud",
                    authMethods: ["hosted"],
                    capabilities,
                    connectionState: "connected",
                },
            ],
            models: [
                {
                    reference: "mock:coach-standard",
                    providerId: "mock",
                    id: "coach-standard",
                    label: "Coach Standard",
                    capabilities: { ...capabilities, structuredOutput: true },
                    tags: [],
                    available: true,
                },
                {
                    reference: "hosted:auto",
                    providerId: "hosted",
                    id: "auto",
                    label: "Auto",
                    capabilities,
                    tags: [],
                    available: true,
                },
            ],
            defaultModel: "auto",
            historyEnabled: true,
        };
        await coach.initialize(true);
        expect(coach.bootstrap?.connections.map((connection) => connection.id)).toEqual(["hosted"]);
        expect(coach.bootstrap?.models.map((model) => model.reference)).toEqual(["hosted:auto"]);
        bootstrapPayload = BOOTSTRAP;
    });

    test("initialize waits for configure instead of no-opping while disabled", async () => {
        // Refresh: the panel's onMount runs before the layout `$effect` that
        // calls configure(true). Returning here used to stick the gate on
        // "Connect Coach" until Retry.
        coach.configure(false);
        coach.initialized = false;
        coach.bootstrap = null;
        coach.error = null;
        const calls = bootstrapCalls;
        const pending = coach.initialize();
        expect(bootstrapCalls).toBe(calls);
        expect(coach.loading).toBe(true);
        expect(coach.initialized).toBe(false);
        coach.configure(true);
        await pending;
        expect(bootstrapCalls).toBe(calls + 1);
        expect(coach.initialized).toBe(true);
        expect(coach.loading).toBe(false);
    });

    test("configure(false) does not leave a waiting initialize hung", async () => {
        coach.configure(false);
        coach.initialized = false;
        coach.bootstrap = null;
        const pending = coach.initialize();
        coach.configure(false);
        await pending;
        expect(coach.initialized).toBe(false);
        expect(coach.loading).toBe(false);
    });
});

const CONNECTED_BYOK = {
    enabled: true,
    connections: [
        {
            id: "byok",
            label: "BYOK",
            authMethods: ["api_key"] as const,
            capabilities: {
                chat: true,
                streaming: true,
                tools: false,
                vision: false,
                structuredOutput: false,
            },
            connectionState: "connected" as const,
        },
    ],
    models: [
        {
            reference: "byok:model-a" as const,
            providerId: "byok",
            id: "model-a",
            label: "Model A",
            capabilities: {
                chat: true,
                streaming: true,
                tools: false,
                vision: false,
                structuredOutput: false,
            },
            tags: [],
            available: true,
        },
    ],
    defaultModel: "auto" as const,
    historyEnabled: true,
};

const persistCalls = () => recorded.filter((entry) => entry.url.includes("/api/ai/messages"));
const archiveCalls = () =>
    recorded.filter((entry) => entry.url.includes("/api/ai/conversations/") && entry.body.archived === true);
/** Releasing an anchor slot — deliberately a different write from deleting. */
const retireCalls = () =>
    recorded.filter((entry) => entry.url.includes("/api/ai/conversations/") && entry.body.retired === true);
const chatCalls = () => recorded.filter((entry) => entry.url.includes("/api/ai/chat"));
/** The library's "Ask about this problem" layer. */
const askedProblemLayer = (id: number) =>
    problemContextLayer({
        ownerId: "test:selection",
        source: "selection",
        problem: { id, n: 0, tests: { name: "AMC 10A" } },
        policy: "solving",
    });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("coach conversation identity", () => {
    beforeEach(async () => {
        await coach.initialize();
        wireConnections = [{ id: "byok", preset: "openai", label: "BYOK", baseURL: "https://x", apiKey: "k" }];
        coach.bootstrap = structuredClone(CONNECTED_BYOK) as never;
        coach.newConversation();
        recorded = [];
        persistStatus = 200;
        streamGate = null;
    });

    test("a browser-owned key never reaches the app while saving a BYOK turn", async () => {
        const apiKey = "fixture-browser-only-credential";
        wireConnections = [{ id: "byok", preset: "openai", label: "BYOK", baseURL: "https://x", apiKey }];
        streamGate = Promise.withResolvers<void>();
        const sending = coach.send("Explain");
        await tick();
        try {
            expect(chatCalls()).toHaveLength(0);
            expect(persistCalls()).toHaveLength(0);
        } finally {
            streamGate.resolve();
            await sending;
        }
        expect(chatCalls()).toHaveLength(0);
        expect(persistCalls()).toHaveLength(1);
        expect(JSON.stringify(recorded)).not.toContain(apiKey);
    });

    for (const reason of ["length", "other"] as const)
        test(`keeps ${reason} in the displayed transcript and saved turn`, async () => {
            streamFinishReason = reason;
            await coach.send("Explain");
            const reply = coach.messages.at(-1)!;
            expect(reply.parts).toContainEqual({ type: "text", text: "hi" });
            expect(reply.parts).toContainEqual({ type: "completion", reason });
            expect(reply.status).toBe("complete");
            expect(coach.error).toBeNull();
            expect(coach.liveAnnouncement).toContain(reason === "length" ? "token limit" : "Completion unconfirmed");
            expect(persistCalls()[0].body.assistant).toMatchObject({ finishReason: reason, text: "hi" });
        });

    test("a failed save cannot split the thread", async () => {
        // The id used to arrive from this response, so a 503 left the next turn
        // creating a second conversation and silently splitting the thread.
        persistStatus = 503;

        await coach.send("first");
        const conversationId = coach.conversationId;
        expect(conversationId).toMatch(/^[0-9a-f-]{36}$/i);

        await coach.send("second");

        expect(coach.conversationId).toBe(conversationId);
        const saves = persistCalls();
        expect(saves).toHaveLength(2);
        expect(saves[0].body.conversationId).toBe(conversationId);
        expect(saves[1].body.conversationId).toBe(conversationId);
    });

    test("the id the provider echoes back is never adopted", async () => {
        await coach.send("hello");
        expect(coach.conversationId).not.toBe("provider-invented-id");
        expect(coach.conversationId).not.toBe("server-invented-id");
    });

    test("the transcript and the saved turn share message ids", async () => {
        await coach.send("hello");
        const [save] = persistCalls();
        const user = coach.messages.find((message) => message.role === "user");
        expect(save.body.userMessageId).toBe(user?.id);
        expect((save.body.assistant as Record<string, unknown>).id).toBe("assistant-1");
    });

    test("debug mode captures the finalized provider request and clears it with the chat", async () => {
        settings.debugMode = true;

        await coach.send("show me the request");

        expect(coach.lastRequestSnapshot?.requestId).toMatch(/^[0-9a-f-]{36}$/i);
        expect(coach.lastRequestSnapshot).toEqual({
            requestId: coach.lastRequestSnapshot?.requestId,
            model: "byok:model-a",
            messages: [
                { role: "system", content: "SYSTEM" },
                { role: "user", content: "show me the request" },
            ],
        });
        expect(coach.lastRequestSnapshotSource).toBe("captured");
        coach.newConversation();
        expect(coach.lastRequestSnapshot).toBeNull();
        expect(coach.lastRequestSnapshotSource).toBeNull();
    });

    test("reload reconstructs the latest provider request from the saved transcript", async () => {
        coach.conversationId = undefined;

        await coach.selectConversation("22222222-2222-4222-8222-222222222222");

        expect(coach.lastRequestSnapshotSource).toBe("reconstructed");
        expect(coach.lastRequestSnapshot?.requestId).toBe("reconstructed:11111111-1111-4111-8111-111111111111");
        expect(coach.lastRequestSnapshot?.model).toBe("auto");
        expect(coach.lastRequestSnapshot?.messages).toHaveLength(2);
        expect(coach.lastRequestSnapshot?.messages[0].role).toBe("system");
        expect(coach.lastRequestSnapshot?.messages[1]).toEqual({
            role: "user",
            content: "where do I start?",
        });
    });

    test("a turn abandoned mid-stream is not written to the cleared thread", async () => {
        streamGate = Promise.withResolvers<void>();
        const sending = coach.send("hello");
        await tick();

        // Starting a new conversation used to let the abandoned turn's save run with a
        // freshly-read conversationId — minting a conversation from the partial turn and
        // adopting it, clobbering the empty thread the user just asked for.
        coach.newConversation();
        streamGate.resolve();
        await sending;

        expect(persistCalls()).toHaveLength(0);
        expect(coach.conversationId).toBeUndefined();
        expect(coach.messages).toHaveLength(0);
    });
});

describe("coach tiers", () => {
    beforeEach(async () => {
        await coach.initialize();
        wireConnections = [{ id: "byok", preset: "openai", label: "BYOK", baseURL: "https://x", apiKey: "k" }];
        coach.bootstrap = structuredClone(CONNECTED_BYOK) as never;
        coach.newConversation();
        coach.tier = "assist";
        recorded = [];
        persistStatus = 200;
        streamGate = null;
    });

    test("the proxied path requests a runtime snapshot only while debug mode is on", async () => {
        wireConnections = [];
        settings.debugMode = true;
        await coach.send("inspect this");
        expect(chatCalls()[0]?.body.debug).toBe(true);

        recorded = [];
        settings.debugMode = false;
        coach.newConversation();
        await coach.send("do not inspect this");
        expect(chatCalls()[0]?.body.debug).toBeUndefined();
        wireConnections = [{ id: "byok", preset: "openai", label: "BYOK", baseURL: "https://x", apiKey: "k" }];
    });

    test("persisted reflects historyEnabled across both tiers", () => {
        expect(coach.tier).toBe("assist");
        expect(coach.persisted).toBe(true);
        coach.tier = "work";
        expect(coach.persisted).toBe(true);

        coach.bootstrap = { ...structuredClone(CONNECTED_BYOK), historyEnabled: false } as never;
        expect(coach.persisted).toBe(false);
        coach.tier = "assist";
        expect(coach.persisted).toBe(false);
    });

    test("saving turned off keeps threads in memory without persisting", async () => {
        coach.bootstrap = { ...structuredClone(CONNECTED_BYOK), historyEnabled: false } as never;
        await coach.send("first");
        await coach.send("second");

        expect(coach.tier).toBe("assist");
        expect(coach.persisted).toBe(false);
        expect(coach.conversationId).toBeUndefined();
        expect(persistCalls()).toHaveLength(0);
    });

    test("bootstrapping resumes nothing", async () => {
        await coach.initialize(true);
        expect(coach.conversationId).toBeUndefined();
        expect(coach.messages).toHaveLength(0);
    });

    test("navigating does not end a persisted assist thread", async () => {
        wireConnections = [];
        coach.registerContext(askedProblemLayer(18));
        await coach.send("how do I start?");
        const first = coach.conversationId;

        coach.contextLayers = [];
        await coach.send("what should I review next?");

        expect(coach.conversationId).toBe(first);
        expect(coach.messages).toHaveLength(2);
    });

    test("a persisted thread keeps its transcript when the context changes", async () => {
        wireConnections = [];
        coach.registerContext(askedProblemLayer(18));
        await coach.send("how do I start?");
        coach.registerContext(askedProblemLayer(12));
        await coach.send("and this one?");

        expect(coach.messages).toHaveLength(2);
    });
});

describe("coach work threads", () => {
    const ANCHOR = { problemId: 42, practiceSessionId: 7 };
    const OPEN = { submitted: false, skipped: false };
    const offeredThread = (idleMs: number) => ({
        id: "22222222-2222-4222-8222-222222222222",
        title: "Earlier chat",
        preview: "where do I start?",
        messageCount: 2,
        lastActiveAt: new Date(Date.now() - idleMs).toISOString(),
    });

    beforeEach(async () => {
        await coach.initialize();
        wireConnections = [{ id: "byok", preset: "openai", label: "BYOK", baseURL: "https://x", apiKey: "k" }];
        coach.bootstrap = structuredClone(CONNECTED_BYOK) as never;
        coach.newConversation();
        coach.tier = "assist";
        coach.workAnchor = null;
        coach.resumePrompt = null;
        workThread = null;
        workThreadCalls = [];
        anchorConflictWinner = null;
        recorded = [];
        streamGate = null;
        bootstrapPayload = BOOTSTRAP;
    });

    test("a sitting with no thread opens blank, with no prompt", async () => {
        await coach.openWorkThread(ANCHOR, OPEN);
        expect(coach.tier).toBe("work");
        expect(coach.workAnchor).toEqual(ANCHOR);
        expect(coach.resumePrompt).toBeNull();
        expect(workThreadCalls).toHaveLength(1);
    });

    test("an unconcluded thread is offered back", async () => {
        workThread = offeredThread(60_000);
        await coach.openWorkThread(ANCHOR, OPEN);
        expect(coach.resumePrompt?.id).toBe(workThread.id as string);
        // Offering it is not attaching to it: nothing is adopted until the user answers.
        expect(coach.conversationId).toBeUndefined();
        expect(coach.messages).toHaveLength(0);
    });

    test("the first open after a page load still asks — the bootstrap is awaited", async () => {
        workThread = offeredThread(60_000);
        // A freshly loaded trainer: entering Coach mode is the first thing that touches
        // the store, so the saving preference has not arrived. Read off a null bootstrap
        // it says "saving is off", which used to skip the lookup entirely — no prompt on
        // the first open, which is exactly when a previous sitting is waiting.
        coach.initialized = false;
        coach.bootstrap = null;
        bootstrapPayload = { ...BOOTSTRAP, historyEnabled: true };
        await coach.openWorkThread(ANCHOR, OPEN);
        expect(workThreadCalls).toHaveLength(1);
        expect(coach.resumePrompt?.id).toBe(workThread.id as string);
    });

    test("a thread from another surface is left behind, not carried into the sitting", async () => {
        // A panel assist thread still on screen when the trainer takes over. It has its
        // own rows, so it is not this sitting's transcript — and while it stayed up, the
        // non-empty chat made the lookup stand down and no prompt was ever offered.
        coach.conversationId = "33333333-3333-4333-8333-333333333333";
        coach.messages = [
            {
                id: "m1",
                role: "user",
                parts: [{ type: "text", text: "what should I review?" }],
                status: "complete",
                createdAt: "2026-08-05T00:00:00.000Z",
            },
        ];
        workThread = offeredThread(60_000);
        await coach.openWorkThread(ANCHOR, OPEN);
        expect(coach.conversationId).toBeUndefined();
        expect(coach.messages).toHaveLength(0);
        expect(coach.resumePrompt?.id).toBe(workThread.id as string);
        // Left behind, not deleted: it is still in history, and still assist.
        expect(archiveCalls()).toHaveLength(0);
    });

    test("returning to a finished problem is offered its chat back", async () => {
        workThread = offeredThread(60_000);
        // The whole point of keeping the thread: "what was I struggling with here?".
        // Conclusion used to suppress this offer, which made a submitted or skipped
        // problem open blank however recently it was worked.
        await coach.openWorkThread(ANCHOR, { submitted: true, skipped: false });
        expect(coach.resumePrompt?.id).toBe(workThread.id as string);
        // The offer says which kind it is, so the prompt can read as a review.
        expect(coach.resumePrompt?.concluded).toBe(true);
        // Nothing is retired to make the offer: the thread is the answer, not an
        // obstacle to a fresh one.
        expect(retireCalls()).toHaveLength(0);
        expect(archiveCalls()).toHaveLength(0);
    });

    test("a skipped problem is offered back the same way", async () => {
        workThread = offeredThread(60_000);
        await coach.openWorkThread(ANCHOR, { submitted: false, skipped: true });
        expect(coach.resumePrompt?.id).toBe(workThread.id as string);
        expect(coach.resumePrompt?.concluded).toBe(true);
    });

    test("an unconcluded offer is framed as work in progress, not review", async () => {
        workThread = offeredThread(60_000);
        await coach.openWorkThread(ANCHOR, OPEN);
        expect(coach.resumePrompt?.concluded).toBe(false);
    });

    test("a retired thread stays in the history list", async () => {
        workThread = offeredThread(13 * 60 * 60 * 1000);
        coach.conversations = [
            {
                id: workThread.id as string,
                title: "Earlier chat",
                preview: "where do I start?",
                messageCount: 2,
                createdAt: "2026-08-05T00:00:00.000Z",
                updatedAt: "2026-08-05T00:00:00.000Z",
            },
        ];
        // Stale, so the anchor slot is released — but the list is what the student opens
        // to find an old chat. Retiring used to archive, which dropped it here and hid it
        // server-side too.
        await coach.openWorkThread(ANCHOR, OPEN);
        expect(retireCalls()).toHaveLength(1);
        expect(coach.conversations.map((item) => item.id)).toEqual([workThread.id as string]);
    });

    test("a stale thread is retired rather than offered", async () => {
        workThread = offeredThread(13 * 60 * 60 * 1000);
        await coach.openWorkThread(ANCHOR, OPEN);
        expect(coach.resumePrompt).toBeNull();
        expect(retireCalls()).toHaveLength(1);
        expect(archiveCalls()).toHaveLength(0);
    });

    test("re-entering Coach mode on the same sitting rejoins without asking", async () => {
        await coach.openWorkThread(ANCHOR, OPEN);
        workThreadCalls = [];
        // This is also what keeps a thread live and writable after submitting — the
        // moment the student most wants to ask "why?".
        await coach.openWorkThread({ ...ANCHOR }, { submitted: true, skipped: false });
        expect(workThreadCalls).toHaveLength(0);
        expect(coach.resumePrompt).toBeNull();
    });

    test("continuing attaches to the offered thread and its transcript", async () => {
        workThread = offeredThread(60_000);
        await coach.openWorkThread(ANCHOR, OPEN);
        await coach.resumeWorkThread();
        expect(coach.conversationId).toBe(workThread.id as string);
        expect(coach.messages).toHaveLength(1);
        // Reopened by anchor, so it comes back as the work thread it was stored as.
        expect(coach.tier).toBe("work");
        expect(coach.workAnchor).toEqual(ANCHOR);
        expect(coach.resumePrompt).toBeNull();
    });

    test("declining archives the old thread but keeps the anchor", async () => {
        workThread = offeredThread(60_000);
        await coach.openWorkThread(ANCHOR, OPEN);
        await coach.startNewWorkThread();
        expect(retireCalls()).toHaveLength(1);
        expect(archiveCalls()).toHaveLength(0);
        expect(coach.conversationId).toBeUndefined();
        expect(coach.messages).toHaveLength(0);
        // A new chat started from the trainer is another thread about the same sitting.
        expect(coach.workAnchor).toEqual(ANCHOR);
        expect(coach.tier).toBe("work");
    });

    test("a work turn tells the server which sitting it belongs to", async () => {
        await coach.openWorkThread(ANCHOR, OPEN);
        await coach.send("hint please");
        expect(persistCalls()[0].body.thread).toEqual({ kind: "work", anchor: ANCHOR });
    });

    test("an assist turn carries no anchor", async () => {
        await coach.send("what should I review?");
        expect(persistCalls()[0].body.thread).toEqual({ kind: "assist" });
    });

    test("losing the anchor race attaches to the winner instead of forking", async () => {
        await coach.openWorkThread(ANCHOR, OPEN);
        anchorConflictWinner = "33333333-3333-4333-8333-333333333333";
        await coach.send("hint please");

        const saves = persistCalls();
        expect(saves).toHaveLength(2);
        // The retry files the same turn into the thread that actually owns the sitting.
        expect(saves[1].body.conversationId).toBe("33333333-3333-4333-8333-333333333333");
        expect(coach.conversationId).toBe("33333333-3333-4333-8333-333333333333");
    });

    test("leaving a concluded anchor retires the thread", async () => {
        await coach.openWorkThread(ANCHOR, OPEN);
        await coach.send("hint please");
        recorded = [];
        await coach.releaseWorkAnchor({ submitted: true, skipped: false });

        expect(retireCalls()).toHaveLength(1);
        // The anchor slot is released; the conversation is not deleted.
        expect(archiveCalls()).toHaveLength(0);
        expect(coach.workAnchor).toBeNull();
        expect(coach.messages).toHaveLength(0);
        // The work presentation is over, so later chats return to unanchored assist.
        expect(coach.tier).toBe("assist");
    });

    test("leaving an unconcluded anchor keeps the thread for a return visit", async () => {
        await coach.openWorkThread(ANCHOR, OPEN);
        await coach.send("hint please");
        recorded = [];
        await coach.releaseWorkAnchor({ submitted: false, skipped: false });
        expect(retireCalls()).toHaveLength(0);
        expect(archiveCalls()).toHaveLength(0);
        expect(coach.workAnchor).toBeNull();
    });

    test("a skip concludes the sitting the same way a submission does", async () => {
        await coach.openWorkThread(ANCHOR, OPEN);
        await coach.send("hint please");
        recorded = [];
        await coach.releaseWorkAnchor({ submitted: false, skipped: true });
        expect(retireCalls()).toHaveLength(1);
        expect(archiveCalls()).toHaveLength(0);
    });

    test("out-typing the lookup keeps the question, not the old thread", async () => {
        // The offer lapses rather than proposing to discard what they just asked.
        workThread = offeredThread(60_000);
        const opening = coach.openWorkThread(ANCHOR, OPEN);
        await coach.send("hint please");
        await opening;
        expect(coach.resumePrompt).toBeNull();
        expect(coach.messages).toHaveLength(2);
        // And the thread they started is genuinely theirs: the old row lets go of the
        // anchor instead of winning the unique index and swallowing the turn.
        expect(retireCalls()).toHaveLength(1);
    });

    /**
     * The session-less slot — the library, where there is no practice session. The
     * index reserves it with `nulls not distinct`, so it is one slot per problem rather
     * than unlimited ones.
     */
    describe("library anchor", () => {
        const LIBRARY = { problemId: 18, practiceSessionId: null };

        test("a library chat is anchored to its problem with no session", async () => {
            await coach.openWorkThread(LIBRARY, OPEN);
            await coach.send("what is this asking?");

            expect(workThreadCalls[0]).not.toContain("practiceSessionId");
            expect(persistCalls()[0].body.thread).toEqual({ kind: "work", anchor: LIBRARY });
        });

        test("asking about a different problem leaves this chat for its own", async () => {
            await coach.openWorkThread(LIBRARY, OPEN);
            await coach.send("what is this asking?");
            const first = coach.conversationId;

            await coach.openWorkThread({ problemId: 12, practiceSessionId: null }, OPEN);

            // The reported bug: both problems used to accumulate in one saved chat.
            expect(coach.messages).toHaveLength(0);
            expect(coach.conversationId).toBeUndefined();
            await coach.send("and this one?");
            expect(coach.conversationId).not.toBe(first);
        });

        test("returning to a problem is offered the chat back", async () => {
            // The point of anchoring it: a second visit finds the first one.
            workThread = offeredThread(60_000);
            await coach.openWorkThread(LIBRARY, OPEN);
            expect(coach.resumePrompt?.id).toBe(workThread.id as string);

            await coach.resumeWorkThread();
            expect(coach.conversationId).toBe(workThread.id as string);
        });

        test("anchoring with the panel open still writes a work row", async () => {
            // An empty assist thread has nothing to preserve, so the assist→work rule
            // has nothing to protect — and leaving the tier at assist wrote a row with
            // no anchor, which the next visit's lookup could never find.
            coach.openPanel(null);
            expect(coach.tier).toBe("assist");

            await coach.openWorkThread(LIBRARY, OPEN);
            await coach.send("what is this asking?");

            expect(coach.tier).toBe("work");
            expect(persistCalls()[0].body.thread).toEqual({ kind: "work", anchor: LIBRARY });
        });

        test("anchoring from an assist thread opens a new one and leaves it alone", async () => {
            // Both halves of the assist→work rule: the assist thread keeps its rows and its id; the
            // anchored thread that replaces it on screen is a *new* work thread, not
            // that conversation relabelled.
            coach.openPanel(null);
            await coach.send("what should I review?");
            const assist = coach.conversationId;
            recorded = [];

            await coach.openWorkThread(LIBRARY, OPEN);
            await coach.send("what is this asking?");

            expect(coach.tier).toBe("work");
            expect(coach.conversationId).not.toBe(assist);
            expect(persistCalls()[0].body.thread).toEqual({ kind: "work", anchor: LIBRARY });
        });
    });

    test("an offer for an anchor the student already left is not sprung on them", async () => {
        workThread = offeredThread(60_000);
        const opening = coach.openWorkThread(ANCHOR, OPEN);
        await coach.releaseWorkAnchor(OPEN);
        await opening;
        expect(coach.resumePrompt).toBeNull();
    });
});

describe("coach model preference", () => {
    beforeEach(async () => {
        await coach.initialize();
        recorded = [];
    });

    test("choosing a model persists it", () => {
        coach.selectedModel = "byok:model-a";
        const patch = recorded.find((entry) => entry.url.includes("/api/ai/preferences"));
        expect(patch?.body.defaultModel).toBe("byok:model-a");
    });

    test("re-selecting the same model writes nothing", () => {
        coach.selectedModel = "byok:model-a";
        recorded = [];
        coach.selectedModel = "byok:model-a";
        expect(recorded).toHaveLength(0);
    });
});

describe("coach reasoning traces", () => {
    beforeEach(() => {
        wireConnections = [{ id: "byok", preset: "openai", label: "BYOK", baseURL: "https://x", apiKey: "k" }];
        coach.bootstrap = structuredClone(CONNECTED_BYOK) as never;
        coach.newConversation();
        recorded = [];
        streamGate = null;
    });

    test("reasoning lands in its own lane, never in the answer", async () => {
        streamReasoning = ["let me ", "check"];
        await coach.send("why?");

        const assistant = coach.messages.find((message) => message.role === "assistant");
        expect(assistant?.reasoning?.text).toBe("let me check");
        // The answer's parts are what the transcript renders and what gets replayed.
        expect(assistant?.parts).toEqual([
            { type: "text", text: "hi" },
            { type: "completion", reason: "stop" },
        ]);
    });

    test("the answer starting closes the trace", async () => {
        streamReasoning = ["thinking"];
        await coach.send("why?");

        const assistant = coach.messages.find((message) => message.role === "assistant");
        expect(assistant?.reasoning?.endedAt).toBeString();
    });

    test("a turn with no reasoning has no lane at all", async () => {
        await coach.send("why?");

        const assistant = coach.messages.find((message) => message.role === "assistant");
        expect(assistant?.reasoning).toBeUndefined();
    });

    test("reasoning is never sent to the server to be saved", async () => {
        // The lane is runtime-only: a save that carried it would put a trace in
        // history that no read path expects and no schema has a column for.
        streamReasoning = ["private working"];
        await coach.send("why?");

        const saved = recorded.filter((request) => request.url.includes("/api/ai/messages"));
        expect(saved.length).toBeGreaterThan(0);
        expect(JSON.stringify(saved)).not.toContain("private working");
    });
});

describe("coach quick-win fixes", () => {
    beforeEach(async () => {
        wireConnections = [];
        chatFailOnce = false;
        chatStreamNdjson = true;
        bootstrapPayload = structuredClone(CONNECTED_BYOK);
        await coach.initialize(true);
        coach.newConversation();
        recorded = [];
        streamGate = null;
    });

    test("retry replaces the failed turn without duplicating the user message", async () => {
        chatFailOnce = true;
        await coach.send("How do I factor this?");
        expect(coach.error?.message).toBe("Temporary failure");
        expect(coach.messages.filter((message) => message.role === "user")).toHaveLength(1);
        const firstUserId = coach.messages[0].id;

        await coach.retry();
        const userMessages = coach.messages.filter((message) => message.role === "user");
        expect(userMessages).toHaveLength(1);
        expect(userMessages[0].id).toBe(firstUserId);
        expect(coach.error).toBeNull();
        expect(coach.messages.at(-1)?.role).toBe("assistant");
    });

    test("stale saved defaultModel falls back to auto when missing from catalog", async () => {
        bootstrapPayload = {
            ...structuredClone(CONNECTED_BYOK),
            defaultModel: "missing-device-byok:gpt-4o",
        };
        await coach.initialize(true);
        expect(coach.selectedModel).toBe("auto");
    });

    test("work thread optimistic history summary uses the problem label", async () => {
        await coach.ensureConversations();
        const unregister = coach.registerContext(
            problemContextLayer({
                ownerId: "trainer:problem",
                source: "trainer",
                problem: { id: 42, n: 11, tests: { name: "2024 AMC 10A" } },
                policy: "solving",
            }),
        );
        try {
            await coach.openWorkThread({ problemId: 42, practiceSessionId: 7 }, { submitted: false, skipped: false });
            await coach.send(
                "Point me at the one thing in this problem I should be noticing — a structure, a constraint, a quantity worth naming. Do not tell me what to do with it, and do not name a technique yet.",
            );
            const summary = coach.conversations.find((item) => item.id === coach.conversationId);
            expect(summary?.title).toBe("2024 AMC 10A #12");
        } finally {
            unregister();
            await coach.releaseWorkAnchor({ submitted: false, skipped: false });
            chatStreamNdjson = false;
        }
    });

    test("refreshConnections recovers a BYOK endpoint that was offline during initial bootstrap", async () => {
        const capabilities = {
            chat: true,
            streaming: true,
            tools: false,
            vision: false,
            structuredOutput: false,
        };
        let online = false;
        wireConnections = [
            {
                id: "custom-local",
                preset: "custom",
                label: "Local LLM",
                baseURL: "https://localhost:8444/v1",
                apiKey: "",
            },
        ];
        clientProviders = [
            {
                id: "custom-local",
                label: "Local LLM",
                authMethods: ["custom_endpoint"],
                validateConnection: async () => (online ? "connected" : "error"),
                connectionSummary: async () => ({
                    id: "custom-local",
                    label: "Local LLM",
                    authMethods: ["custom_endpoint"],
                    capabilities,
                    connectionState: online ? "connected" : "error",
                    ...(online ? {} : { blockingMessage: "Offline" }),
                }),
                listModels: async () =>
                    online
                        ? [
                              {
                                  reference: "custom-local:voltron-mini",
                                  providerId: "custom-local",
                                  providerLabel: "Local LLM",
                                  id: "voltron-mini",
                                  label: "voltron mini",
                                  capabilities,
                                  tags: [],
                                  available: true,
                              },
                          ]
                        : [],
                stream: async () => new ReadableStream(),
            },
        ];

        try {
            bootstrapPayload = {
                enabled: true,
                connections: [
                    {
                        id: "hosted",
                        label: "ProblemCloud",
                        authMethods: ["hosted"],
                        capabilities: { ...capabilities, tools: true, vision: true, structuredOutput: true },
                        connectionState: "connected",
                    },
                ],
                models: [
                    {
                        reference: "hosted:auto",
                        providerId: "hosted",
                        providerLabel: "ProblemCloud",
                        id: "auto",
                        label: "ProblemCloud",
                        capabilities: { ...capabilities, tools: true, vision: true, structuredOutput: true },
                        tags: [],
                        available: true,
                    },
                ],
                defaultModel: "auto",
                historyEnabled: false,
            };

            await coach.initialize(true);
            expect(coach.connections.map((c) => c.id)).toEqual(["hosted", "custom-local"]);
            expect(coach.models.map((m) => m.reference)).toEqual(["hosted:auto"]);

            const bootstrapCallsBefore = bootstrapCalls;
            online = true;
            await coach.refreshConnections();

            // Re-probed BYOK without re-hitting /api/ai/bootstrap.
            expect(bootstrapCalls).toBe(bootstrapCallsBefore);
            expect(coach.models.map((m) => m.reference)).toEqual(["hosted:auto", "custom-local:voltron-mini"]);
        } finally {
            wireConnections = [];
            clientProviders = [];
        }
    });
});

describe("coach image attachments", () => {
    const SAMPLE_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const makePngFile = (name: string) => new File([SAMPLE_PNG_BYTES], name, { type: "image/png" });

    beforeEach(async () => {
        wireConnections = [];
        chatFailOnce = false;
        chatStreamNdjson = true;
        bootstrapPayload = structuredClone(CONNECTED_BYOK);
        await coach.initialize(true);
        coach.newConversation();
        recorded = [];
        directRequests = [];
        streamGate = null;
    });

    test("addDraftImages enforces the max count, handles unsupported files, and supports removal", async () => {
        const notice = await coach.addDraftImages([
            makePngFile("a.png"),
            makePngFile("b.png"),
            makePngFile("c.png"),
            makePngFile("d.png"),
            makePngFile("e.png"),
        ]);
        expect(notice).toBe(`You can attach up to ${MAX_USER_IMAGES} images per message.`);
        expect(coach.draftImages).toHaveLength(MAX_USER_IMAGES);
        expect(coach.draftImages.map((img) => img.name)).toEqual(["a.png", "b.png", "c.png", "d.png"]);

        coach.removeDraftImage(1);
        expect(coach.draftImages.map((img) => img.name)).toEqual(["a.png", "c.png", "d.png"]);

        const unsupported = new File(["hello"], "notes.txt", { type: "text/plain" });
        const errorNotice = await coach.addDraftImages([unsupported]);
        expect(errorNotice).toContain("Unsupported image format");
        expect(coach.draftImages).toHaveLength(3);
    });

    test("sending an image with text attaches image parts and sends images to /api/ai/chat", async () => {
        const notice = await coach.addDraftImages([makePngFile("work.png")]);
        expect(notice).toBeNull();
        const [expectedImage] = coach.draftImages;
        coach.draft = "Check step 2";

        await coach.send();

        expect(coach.draft).toBe("");
        expect(coach.draftImages).toEqual([]);
        const userMessage = coach.messages.find((message) => message.role === "user");
        expect(userMessage?.parts).toEqual([
            { type: "image", ...expectedImage },
            { type: "text", text: "Check step 2" },
        ]);
        expect(chatCalls()).toHaveLength(1);
        expect(chatCalls()[0].body.message).toBe("Check step 2");
        expect(chatCalls()[0].body.images).toEqual([expectedImage]);
    });

    test("sending an image-only turn uses DEFAULT_IMAGE_ONLY_PROMPT on hosted and BYOK while keeping persistence text-only", async () => {
        // Hosted path
        await coach.addDraftImages([makePngFile("diagram.png")]);
        const [hostedImage] = coach.draftImages;
        await coach.send();

        const hostedUser = coach.messages.find((message) => message.role === "user");
        expect(hostedUser?.parts).toEqual([
            { type: "image", ...hostedImage },
            { type: "text", text: DEFAULT_IMAGE_ONLY_PROMPT },
        ]);
        expect(chatCalls()[0].body.message).toBe(DEFAULT_IMAGE_ONLY_PROMPT);
        expect(chatCalls()[0].body.images).toEqual([hostedImage]);

        // BYOK path
        coach.newConversation();
        recorded = [];
        directRequests = [];
        wireConnections = [{ id: "byok", preset: "openai", label: "BYOK", baseURL: "https://x", apiKey: "k" }];
        await coach.addDraftImages([makePngFile("scratch.png")]);
        const [byokImage] = coach.draftImages;

        await coach.send();

        expect(directRequests).toHaveLength(1);
        expect(directRequests[0].message).toBe(DEFAULT_IMAGE_ONLY_PROMPT);
        expect(directRequests[0].images).toEqual([byokImage]);

        // Persist turn must remain text-only (never send base64 image payloads to /api/ai/messages).
        const saves = persistCalls();
        expect(saves).toHaveLength(1);
        expect(saves[0].body.message).toBe(DEFAULT_IMAGE_ONLY_PROMPT);
        expect(saves[0].body.images).toBeUndefined();
        expect(JSON.stringify(saves[0].body)).not.toContain(byokImage.dataUrl);
    });

    test("retry re-sends the last turn's attached images without duplicating the user message", async () => {
        await coach.addDraftImages([makePngFile("retry.png")]);
        const [image] = coach.draftImages;
        chatFailOnce = true;

        await coach.send("Help with this");
        expect(coach.error?.message).toBe("Temporary failure");
        expect(chatCalls()).toHaveLength(1);
        expect(chatCalls()[0].body.images).toEqual([image]);

        await coach.retry();

        expect(coach.error).toBeNull();
        expect(coach.messages.filter((message) => message.role === "user")).toHaveLength(1);
        expect(coach.messages[0].parts).toEqual([
            { type: "image", ...image },
            { type: "text", text: "Help with this" },
        ]);
        expect(chatCalls()).toHaveLength(2);
        expect(chatCalls()[1].body.images).toEqual([image]);
    });

    test("newConversation and selectConversation clear draftImages", async () => {
        await coach.addDraftImages([makePngFile("draft.png")]);
        expect(coach.draftImages).toHaveLength(1);

        coach.newConversation();
        expect(coach.draftImages).toEqual([]);

        await coach.addDraftImages([makePngFile("draft2.png")]);
        expect(coach.draftImages).toHaveLength(1);

        await coach.selectConversation("22222222-2222-4222-8222-222222222222");
        expect(coach.draftImages).toEqual([]);
    });

    test("blocked connection restores both draft text and draftImages", async () => {
        coach.bootstrap = { ...structuredClone(BOOTSTRAP), connections: [], models: [] } as never;
        await coach.addDraftImages([makePngFile("blocked.png")]);
        const [image] = coach.draftImages;
        coach.draft = "Check this";

        await coach.send();

        expect(coach.draft).toBe("Check this");
        expect(coach.draftImages).toEqual([image]);
        expect(coach.error?.code).toBe("connection_unavailable");
    });
});
