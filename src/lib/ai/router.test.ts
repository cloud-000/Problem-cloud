import { describe, expect, test } from "bun:test";
import { HOSTED_PROVIDER_ID, type NormalizedAIModel } from "./types";
import { AIModelRoutingError, resolveModel } from "./router";

const model = (reference: `${string}:${string}`, overrides: Partial<NormalizedAIModel> = {}): NormalizedAIModel => {
    const sep = reference.indexOf(":");
    return {
        reference,
        providerId: reference.slice(0, sep),
        id: reference.slice(sep + 1),
        label: reference,
        capabilities: {
            chat: true,
            streaming: true,
            tools: false,
            vision: false,
            structuredOutput: true,
        },
        tags: [],
        available: true,
        ...overrides,
    };
};

describe("AI model routing", () => {
    const models = [
        model("mock:standard"),
        model("mock:secondary"),
        model("mock:offline", { available: false }),
        model("mock:non-streaming", {
            capabilities: {
                chat: true,
                streaming: false,
                tools: false,
                vision: false,
                structuredOutput: false,
            },
        }),
    ];

    test("auto selects the first eligible model in catalog order", () => {
        expect(resolveModel("auto", models).reference).toBe("mock:standard");
    });

    test("auto prefers an eligible BYOK model over hosted even when hosted appears first", () => {
        const catalog = [model(`${HOSTED_PROVIDER_ID}:auto`), model("openai:gpt-4.1"), model("groq:llama-3.3-70b")];
        expect(resolveModel("auto", catalog).reference).toBe("openai:gpt-4.1");
    });

    test("auto prefers hosted over a local custom endpoint when no cloud BYOK key exists", () => {
        const catalog = [model("custom-local:voltron-mini"), model(`${HOSTED_PROVIDER_ID}:auto`)];
        expect(resolveModel("auto", catalog).reference).toBe(`${HOSTED_PROVIDER_ID}:auto`);
    });

    test("auto still falls back to a local custom endpoint when hosted is absent", () => {
        const catalog = [model("custom-local:voltron-mini")];
        expect(resolveModel("auto", catalog).reference).toBe("custom-local:voltron-mini");
    });

    test("auto falls back to hosted when BYOK models are unavailable or ineligible", () => {
        const catalog = [
            model(`${HOSTED_PROVIDER_ID}:auto`),
            model("openai:gpt-4.1", { available: false }),
            model("custom:local", {
                capabilities: {
                    chat: true,
                    streaming: false,
                    tools: false,
                    vision: false,
                    structuredOutput: false,
                },
            }),
        ];
        expect(resolveModel("auto", catalog).reference).toBe(`${HOSTED_PROVIDER_ID}:auto`);
    });

    test("explicit selection honors the chosen model and rejects ineligible ones", () => {
        expect(resolveModel("mock:secondary", models).reference).toBe("mock:secondary");
        expect(
            resolveModel(`${HOSTED_PROVIDER_ID}:auto`, [model(`${HOSTED_PROVIDER_ID}:auto`), model("openai:gpt-4.1")])
                .reference,
        ).toBe(`${HOSTED_PROVIDER_ID}:auto`);
        expect(() => resolveModel("mock:offline", models)).toThrow(AIModelRoutingError);
        expect(() => resolveModel("mock:non-streaming", models)).toThrow(AIModelRoutingError);
    });

    test("throws when no eligible model exists", () => {
        expect(() => resolveModel("auto", [models[2], models[3]])).toThrow(AIModelRoutingError);
    });
});
