import { describe, expect, test } from "bun:test";
import { HOSTED_PROVIDER_ID } from "#lib/ai/types.js";
import { HostedProviderAdapter } from "./hosted";
import type { FetchFunction } from "#lib/ai/providers/openai-models.js";
import { HOSTED_PLAN, type HostedConnectionConfig } from "../hosted-plan";

function sseResponse(...chunks: unknown[]): Response {
    const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function hostedFetch(completion: (init?: RequestInit) => Promise<Response>): FetchFunction {
    return async (input, init) => {
        if (String(input).endsWith("/models")) {
            return new Response(JSON.stringify({ data: [{ id: "gpt-4o" }, { id: "gpt-4o-mini" }] }), { status: 200 });
        }
        return completion(init);
    };
}

const offer = {
    id: "auto",
    label: "Auto",
    description: "Picks a model and falls back if one is unavailable.",
};

const hosted = (fetchImpl?: FetchFunction, route: string[] = ["gpt-4o-mini", "gpt-4.1-mini"], visionRoute?: string[]) =>
    new HostedProviderAdapter({
        preset: "openai",
        label: "ProblemCloud",
        baseURL: "https://api.openai.com/v1",
        apiKey: "sk-hosted",
        offer,
        route,
        visionRoute,
        fetchImpl,
    } satisfies HostedConnectionConfig & { fetchImpl?: FetchFunction });

describe("hosted provider", () => {
    test("advertises a hosted connection and only the public offer", async () => {
        const provider = hosted(async (input) => {
            throw new Error(`listModels must not fetch ${String(input)}`);
        });
        expect(provider.id).toBe(HOSTED_PROVIDER_ID);
        expect(provider.authMethods).toEqual(["hosted"]);
        expect(await provider.validateConnection()).toBe("connected");
        const summary = await provider.connectionSummary();
        expect(summary.capabilities).toEqual({
            chat: true,
            streaming: true,
            tools: true,
            vision: true,
            structuredOutput: true,
        });
        const models = await provider.listModels();
        expect(models.map((model) => model.reference)).toEqual(["hosted:auto"]);
        expect(models[0]).toMatchObject({
            id: "auto",
            label: "Auto",
            available: true,
            capabilities: {
                chat: true,
                streaming: true,
                tools: true,
                vision: true,
                structuredOutput: true,
            },
        });
    });

    test("streams the OpenRouter fallback list through any-model and shows the offer", async () => {
        let body: Record<string, unknown> | undefined;
        let headers: Headers | undefined;
        const provider = hosted(
            hostedFetch(async (init) => {
                body = JSON.parse(String(init?.body));
                headers = new Headers(init?.headers);
                return sseResponse(
                    { choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: null }] },
                    {
                        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                        usage: { prompt_tokens: 4, completion_tokens: 2 },
                    },
                );
            }),
        );
        const events: unknown[] = [];
        const stream = await provider.stream({
            requestId: "request-1",
            conversationId: "conversation-1",
            model: "hosted:auto",
            message: "Hi",
            policy: "assist",
            renderedContext: "",
            history: [],
            debug: true,
        });
        for await (const event of stream) events.push(event);
        expect(body).toMatchObject({
            model: "gpt-4o-mini",
            models: ["gpt-4.1-mini"],
            reasoning: { effort: "medium" },
        });
        expect(body).not.toHaveProperty("route");
        expect(headers?.get("X-Title")).toBe("ProblemCloud");
        expect(headers?.get("HTTP-Referer")).toBe("https://problemcloud.app");
        expect(events[0]).toMatchObject({ type: "request.snapshot", model: "hosted:auto" });
        expect(events[1]).toMatchObject({ type: "message.start", model: "hosted:auto" });
        expect(events.some((event) => event && typeof event === "object" && "delta" in event)).toBe(true);
        expect(events.at(-1)).toMatchObject({ type: "message.done", status: "complete" });
    });

    test("omits the fallback array when the route is a single model", async () => {
        let body: Record<string, unknown> | undefined;
        const provider = hosted(
            hostedFetch(async (init) => {
                body = JSON.parse(String(init?.body));
                return sseResponse({ choices: [{ index: 0, delta: { content: "Hi" }, finish_reason: "stop" }] });
            }),
            ["gpt-4o-mini"],
        );
        const events: unknown[] = [];
        for await (const event of await provider.stream({
            requestId: "request-1",
            conversationId: "conversation-1",
            model: "hosted:auto",
            message: "Hi",
            policy: "assist",
            renderedContext: "",
            history: [],
        })) {
            events.push(event);
        }
        expect(body?.model).toBe("gpt-4o-mini");
        expect(body?.reasoning).toEqual({ effort: "medium" });
        expect(body).not.toHaveProperty("models");
        expect(body).not.toHaveProperty("route");
        expect(events[0]).toMatchObject({ type: "message.start", model: "hosted:auto" });
    });

    test("caps the OpenRouter models array at three fallbacks", async () => {
        let body: Record<string, unknown> | undefined;
        const provider = hosted(
            hostedFetch(async (init) => {
                body = JSON.parse(String(init?.body));
                return sseResponse({ choices: [{ index: 0, delta: { content: "Hi" }, finish_reason: "stop" }] });
            }),
            ["a/one", "b/two", "c/three", "d/four", "e/five", "f/six"],
        );
        for await (const _event of await provider.stream({
            requestId: "request-1",
            conversationId: "conversation-1",
            model: "hosted:auto",
            message: "Hi",
            policy: "assist",
            renderedContext: "",
            history: [],
        })) {
            /* drain */
        }
        expect(body?.model).toBe("a/one");
        expect(body?.models).toEqual(["b/two", "c/three", "d/four"]);
        expect(body?.reasoning).toEqual({ effort: "medium" });
    });

    test("routes diagram-bearing requests through visionRoute and attaches images", async () => {
        let body: Record<string, unknown> | undefined;
        const provider = hosted(
            hostedFetch(async (init) => {
                body = JSON.parse(String(init?.body));
                return sseResponse({
                    choices: [{ index: 0, delta: { content: "I see the diagram." }, finish_reason: "stop" }],
                });
            }),
            ["text/primary", "text/fallback"],
            ["vision/primary", "vision/fallback-1", "vision/fallback-2"],
        );
        for await (const _event of await provider.stream({
            requestId: "request-vision",
            conversationId: "conversation-1",
            model: "hosted:auto",
            message: "What is angle A?",
            policy: "assist",
            renderedContext: "",
            contextImages: [{ index: 1, url: "https://cdn.example.com/diagram.png" }],
            history: [],
        })) {
            /* drain */
        }
        expect(body?.model).toBe("vision/primary");
        expect(body?.models).toEqual(["vision/fallback-1", "vision/fallback-2"]);
        const messages = body?.messages as Array<{ role: string; content: unknown }>;
        expect(messages[1]).toEqual({
            role: "user",
            content: [
                { type: "text", text: "Diagram 1:" },
                { type: "image_url", image_url: { url: "https://cdn.example.com/diagram.png" } },
                { type: "text", text: "What is angle A?" },
            ],
        });
    });

    test("defaults visionRoute to HOSTED_PLAN.visionRoute when omitted from config", async () => {
        let body: Record<string, unknown> | undefined;
        const provider = hosted(
            hostedFetch(async (init) => {
                body = JSON.parse(String(init?.body));
                return sseResponse({ choices: [{ index: 0, delta: { content: "Ok" }, finish_reason: "stop" }] });
            }),
            ["text/primary"],
        );
        for await (const _event of await provider.stream({
            requestId: "request-vision-default",
            conversationId: "conversation-1",
            model: "hosted:auto",
            message: "Look at the figure",
            policy: "assist",
            renderedContext: "",
            contextImages: [{ index: 1, url: "https://cdn.example.com/fig.png" }],
            history: [],
        })) {
            /* drain */
        }
        expect(body?.model).toBe(HOSTED_PLAN.visionRoute[0]);
        expect(body?.models).toEqual(HOSTED_PLAN.visionRoute.slice(1, 4));
    });

    test("routes user-uploaded images through visionRoute and sends image_url data URLs", async () => {
        let body: Record<string, unknown> | undefined;
        const provider = hosted(
            hostedFetch(async (init) => {
                body = JSON.parse(String(init?.body));
                return sseResponse({
                    choices: [{ index: 0, delta: { content: "Nice solution!" }, finish_reason: "stop" }],
                });
            }),
            ["text/primary", "text/fallback"],
            ["vision/primary", "vision/fallback-1"],
        );
        for await (const _event of await provider.stream({
            requestId: "request-user-image",
            conversationId: "conversation-1",
            model: "hosted:auto",
            message: "Is step 2 right?",
            policy: "assist",
            renderedContext: "",
            images: [
                {
                    dataUrl: "data:image/png;base64,iVBORw0KGgo=",
                    mediaType: "image/png",
                    name: "step2.png",
                },
            ],
            history: [],
        })) {
            /* drain */
        }
        expect(body?.model).toBe("vision/primary");
        expect(body?.models).toEqual(["vision/fallback-1"]);
        const messages = body?.messages as Array<{ role: string; content: unknown }>;
        expect(messages[1]).toEqual({
            role: "user",
            content: [
                { type: "text", text: "Student image 1 (step2.png):" },
                { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
                { type: "text", text: "Is step 2 right?" },
            ],
        });
    });
});
