import { describe, expect, test } from "bun:test";
import type { NormalizedAIModel } from "./types";
import { AIModelRoutingError, resolveModel } from "./router";

const model = (
    reference: `mock:${string}`,
    overrides: Partial<NormalizedAIModel> = {},
): NormalizedAIModel => ({
    reference,
    providerId: "mock",
    id: reference.split(":")[1],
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
});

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

    test("explicit selection honors the chosen model and rejects ineligible ones", () => {
        expect(resolveModel("mock:secondary", models).reference).toBe("mock:secondary");
        expect(() => resolveModel("mock:offline", models)).toThrow(AIModelRoutingError);
        expect(() => resolveModel("mock:non-streaming", models)).toThrow(AIModelRoutingError);
    });

    test("throws when no eligible model exists", () => {
        expect(() => resolveModel("auto", [models[2], models[3]])).toThrow(AIModelRoutingError);
    });
});
