import { describe, expect, test } from "bun:test";
import { HOSTED_PROVIDER_ID, MOCK_PROVIDER_ID, type AIProviderSummary, type NormalizedAIModel } from "./types";
import { catalogFor, mergeModelCatalog } from "./catalog";
import { resolveModel } from "./router";
import type { AIProviderAdapter } from "./providers/types";

const capabilities = {
    chat: true,
    streaming: true,
    tools: false,
    vision: false,
    structuredOutput: false,
};

function stubProvider(id: string, models: Partial<NormalizedAIModel>[]): AIProviderAdapter {
    return {
        id,
        label: id,
        authMethods: ["api_key"],
        validateConnection: async () => "connected",
        connectionSummary: async () => ({
            id,
            label: id,
            authMethods: ["api_key"],
            capabilities,
            connectionState: "connected",
        }),
        listModels: async () =>
            models.map((model) => ({
                reference: `${id}:${model.id}`,
                providerId: id,
                id: model.id,
                label: model.id,
                capabilities,
                tags: [],
                available: true,
                ...model,
            })) as NormalizedAIModel[],
        stream: async () => new ReadableStream(),
    };
}

describe("model catalog", () => {
    test("merges every connection's models", async () => {
        const catalog = await catalogFor([
            stubProvider("openai", [{ id: "gpt-4o" }]),
            stubProvider("groq", [{ id: "llama-3.3-70b-versatile" }]),
        ]);
        expect(catalog.providers).toHaveLength(2);
        expect(catalog.models.map((model) => model.reference)).toEqual([
            "openai:gpt-4o",
            "groq:llama-3.3-70b-versatile",
        ]);
    });

    test("isolates a provider that returns unreadable models", async () => {
        // Previously one malformed model reference threw out of the catalog build and
        // surfaced as a blanket 503 on /api/ai/bootstrap, taking every connection with it.
        const broken = stubProvider("broken", [{ id: "bad id!" }]);
        const catalog = await catalogFor([broken, stubProvider("openai", [{ id: "gpt-4o" }])]);

        expect(catalog.models.map((model) => model.reference)).toEqual(["openai:gpt-4o"]);
        expect(catalog.providers.find((provider) => provider.id === "broken")).toMatchObject({
            connectionState: "error",
        });
        expect(catalog.providers.find((provider) => provider.id === "openai")).toMatchObject({
            connectionState: "connected",
        });
    });

    test("isolates a provider that throws outright", async () => {
        const exploding: AIProviderAdapter = {
            ...stubProvider("exploding", []),
            listModels: async () => {
                throw new Error("network down");
            },
        };
        const catalog = await catalogFor([exploding, stubProvider("openai", [{ id: "gpt-4o" }])]);

        expect(catalog.models).toHaveLength(1);
        expect(catalog.providers.find((provider) => provider.id === "exploding")).toMatchObject({
            connectionState: "error",
        });
    });

    test("mergeModelCatalog stands down the dev mock when a real connection exists", () => {
        const provider = (id: string): AIProviderSummary => ({
            id,
            label: id,
            authMethods: [id === "openai" ? "api_key" : "hosted"],
            capabilities,
            connectionState: "connected",
        });
        const entry = (providerId: string, id: string): NormalizedAIModel => ({
            reference: `${providerId}:${id}`,
            providerId,
            id,
            label: id,
            capabilities,
            tags: [],
            available: true,
        });

        const mockOnly = mergeModelCatalog(
            { providers: [provider(MOCK_PROVIDER_ID)], models: [entry(MOCK_PROVIDER_ID, "std")] },
            { providers: [], models: [] },
        );
        expect(mockOnly.providers.map((p) => p.id)).toEqual([MOCK_PROVIDER_ID]);

        const withByok = mergeModelCatalog(
            { providers: [provider(MOCK_PROVIDER_ID)], models: [entry(MOCK_PROVIDER_ID, "std")] },
            { providers: [provider("openai")], models: [entry("openai", "gpt-4o")] },
        );
        expect(withByok.providers.map((p) => p.id)).toEqual(["openai"]);
        expect(withByok.models.map((m) => m.reference)).toEqual(["openai:gpt-4o"]);

        const withHosted = mergeModelCatalog(
            {
                providers: [provider(MOCK_PROVIDER_ID), provider(HOSTED_PROVIDER_ID)],
                models: [entry(MOCK_PROVIDER_ID, "std"), entry(HOSTED_PROVIDER_ID, "auto")],
            },
            { providers: [], models: [] },
        );
        expect(withHosted.providers.map((p) => p.id)).toEqual([HOSTED_PROVIDER_ID]);
        expect(withHosted.models.map((m) => m.reference)).toEqual([`${HOSTED_PROVIDER_ID}:auto`]);
    });

    test("merged hosted + BYOK catalog routes auto to available BYOK and falls back to hosted", () => {
        const provider = (
            id: string,
            connectionState: AIProviderSummary["connectionState"] = "connected",
        ): AIProviderSummary => ({
            id,
            label: id,
            authMethods: [id === HOSTED_PROVIDER_ID ? "hosted" : "api_key"],
            capabilities,
            connectionState,
        });
        const entry = (providerId: string, id: string, available = true): NormalizedAIModel => ({
            reference: `${providerId}:${id}`,
            providerId,
            id,
            label: id,
            capabilities,
            tags: [],
            available,
        });

        const mergedAvailable = mergeModelCatalog(
            {
                providers: [provider(MOCK_PROVIDER_ID), provider(HOSTED_PROVIDER_ID)],
                models: [entry(MOCK_PROVIDER_ID, "std"), entry(HOSTED_PROVIDER_ID, "auto")],
            },
            {
                providers: [provider("openai")],
                models: [entry("openai", "gpt-4.1")],
            },
        );
        expect(mergedAvailable.models.map((m) => m.reference)).toEqual([
            `${HOSTED_PROVIDER_ID}:auto`,
            "openai:gpt-4.1",
        ]);
        expect(resolveModel("auto", mergedAvailable.models).reference).toBe("openai:gpt-4.1");

        const mergedUnavailableByok = mergeModelCatalog(
            {
                providers: [provider(HOSTED_PROVIDER_ID)],
                models: [entry(HOSTED_PROVIDER_ID, "auto")],
            },
            {
                providers: [provider("openai", "error")],
                models: [entry("openai", "gpt-4.1", false)],
            },
        );
        expect(resolveModel("auto", mergedUnavailableByok.models).reference).toBe(`${HOSTED_PROVIDER_ID}:auto`);
    });
});
