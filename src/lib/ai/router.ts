import { HOSTED_PROVIDER_ID, MOCK_PROVIDER_ID, type AIModelReference, type NormalizedAIModel } from "./types";

export class AIModelRoutingError extends Error {
    constructor(
        readonly code: "no_eligible_model" | "model_unavailable" | "model_capability_missing",
        message: string,
    ) {
        super(message);
        this.name = "AIModelRoutingError";
    }
}

export function resolveModel(requested: AIModelReference, models: readonly NormalizedAIModel[]): NormalizedAIModel {
    const eligible = models.filter(
        (model) => model.available && model.capabilities.chat && model.capabilities.streaming,
    );
    if (requested === "auto") {
        // Priority:
        // 1. User's cloud BYOK key (OpenAI, OpenRouter, DeepSeek, Groq, Together) — avoids
        //    burning the shared hosted allowance once the user added a real cloud key.
        // 2. First-party hosted ProblemCloud — preferred over local `custom-*` endpoints
        //    (e.g. a small local GGUF server) so Auto stays reliable by default.
        // 3. Any remaining eligible model (local custom endpoint or dev mock).
        const isCloudByok = (model: NormalizedAIModel) =>
            model.providerId !== HOSTED_PROVIDER_ID &&
            model.providerId !== MOCK_PROVIDER_ID &&
            !model.providerId.startsWith("custom-");
        const preferred =
            eligible.find(isCloudByok) ??
            eligible.find((model) => model.providerId === HOSTED_PROVIDER_ID) ??
            eligible[0];
        if (!preferred) {
            throw new AIModelRoutingError("no_eligible_model", "No eligible model is available");
        }
        return preferred;
    }
    const model = models.find((candidate) => candidate.reference === requested);
    if (!model?.available) {
        throw new AIModelRoutingError("model_unavailable", "The selected model is unavailable");
    }
    if (!eligible.includes(model)) {
        throw new AIModelRoutingError("model_capability_missing", "The selected model does not support this request");
    }
    return model;
}
