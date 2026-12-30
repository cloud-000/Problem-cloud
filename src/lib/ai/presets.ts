import type { AIPresetId, AIProviderCapabilities } from "./types";

/**
 * Connection presets for OpenAI-compatible endpoints. Shared by the settings UI and
 * the server adapter, and free of secrets — a preset only describes where an endpoint
 * lives and what its models can do.
 *
 * Model existence is discovered from the endpoint's own `GET /models`; these tables
 * only decorate what discovery finds. An id missing here is still usable once pinned
 * on the connection, it just falls back to `defaultCapabilities` and a humanized label.
 */

export interface AIPresetModel {
    label: string;
    description?: string;
    tags: string[];
    capabilities: AIProviderCapabilities;
}

export interface AIProviderPreset {
    id: AIPresetId;
    label: string;
    /** Empty for `custom`, where the user supplies the endpoint. */
    baseURL: string;
    docsUrl: string;
    keyPlaceholder: string;
    /** Whether a key is required. Local endpoints are often keyless. */
    requiresKey: boolean;
    models: Record<string, AIPresetModel>;
    defaultCapabilities: AIProviderCapabilities;
}

const TEXT_ONLY: AIProviderCapabilities = {
    chat: true,
    streaming: true,
    tools: false,
    vision: false,
    structuredOutput: false,
};

const TEXT_AND_JSON: AIProviderCapabilities = { ...TEXT_ONLY, tools: true, structuredOutput: true };
const MULTIMODAL: AIProviderCapabilities = { ...TEXT_AND_JSON, vision: true };

export const AI_PROVIDER_PRESETS: Record<AIPresetId, AIProviderPreset> = {
    openai: {
        id: "openai",
        label: "OpenAI",
        baseURL: "https://api.openai.com/v1",
        docsUrl: "https://platform.openai.com/api-keys",
        keyPlaceholder: "sk-…",
        requiresKey: true,
        defaultCapabilities: TEXT_AND_JSON,
        models: {
            "gpt-6.3-astra": {
                label: "GPT-6.3 Astra",
                description: "Flagship reasoning model; strongest on hard math.",
                tags: ["reasoning", "math"],
                capabilities: MULTIMODAL,
            },
            "gpt-6.2-sol": {
                label: "GPT-6.2 Sol",
                description: "Balanced workhorse for everyday reasoning and coaching.",
                tags: ["general"],
                capabilities: MULTIMODAL,
            },
            "gpt-6.1-terra": {
                label: "GPT-6.1 Terra",
                description: "Fast visual reasoning; reads diagrams and images.",
                tags: ["fast", "vision"],
                capabilities: MULTIMODAL,
            },
            "gpt-6-luna": {
                label: "GPT-6 Luna",
                description: "Fast and lightweight; good for routine hints.",
                tags: ["fast"],
                capabilities: MULTIMODAL,
            },
        },
    },
    groq: {
        id: "groq",
        label: "Groq",
        baseURL: "https://api.groq.com/openai/v1",
        docsUrl: "https://console.groq.com/keys",
        keyPlaceholder: "gsk_…",
        requiresKey: true,
        defaultCapabilities: TEXT_ONLY,
        models: {
            "openai/gpt-oss-120b": {
                label: "GPT-OSS 120B",
                description: "Open-weight reasoning model; strong math at low latency.",
                tags: ["reasoning", "math"],
                capabilities: TEXT_AND_JSON,
            },
            "openai/gpt-oss-20b": {
                label: "GPT-OSS 20B",
                description: "Lightweight open-weight model for fast hints.",
                tags: ["fast"],
                capabilities: TEXT_AND_JSON,
            },
            "qwen/qwen3.8-27b": {
                label: "Qwen 3.8 27B",
                description: "Fast general chat and problem solving.",
                tags: ["general", "fast"],
                capabilities: TEXT_AND_JSON,
            },
            "llama-3.3-70b-versatile": {
                label: "Llama 3.3 70B",
                description: "Very fast general chat.",
                tags: ["general", "fast"],
                capabilities: TEXT_AND_JSON,
            },
        },
    },
    deepseek: {
        id: "deepseek",
        label: "DeepSeek",
        baseURL: "https://api.deepseek.com/v1",
        docsUrl: "https://platform.deepseek.com/api_keys",
        keyPlaceholder: "sk-…",
        requiresKey: true,
        defaultCapabilities: TEXT_ONLY,
        models: {
            "deepseek-chat": {
                label: "DeepSeek Chat",
                description: "Fast general-purpose chat model.",
                tags: ["general"],
                capabilities: TEXT_AND_JSON,
            },
            "deepseek-reasoner": {
                label: "DeepSeek Reasoner",
                description: "Chain-of-thought reasoning model; strong on competition math.",
                tags: ["reasoning", "math"],
                capabilities: TEXT_ONLY,
            },
        },
    },
    together: {
        id: "together",
        label: "Together AI",
        baseURL: "https://api.together.xyz/v1",
        docsUrl: "https://api.together.ai/settings/api-keys",
        keyPlaceholder: "…",
        requiresKey: true,
        defaultCapabilities: TEXT_ONLY,
        models: {
            "Qwen/Qwen4-Max": {
                label: "Qwen 4 Max",
                description: "Strong multimodal reasoning and math.",
                tags: ["general", "math"],
                capabilities: MULTIMODAL,
            },
            "deepseek-ai/DeepSeek-V4.1-Flash": {
                label: "DeepSeek V4.1 Flash",
                description: "Fast reasoning model for step-by-step math.",
                tags: ["reasoning", "fast"],
                capabilities: TEXT_AND_JSON,
            },
            "zai-org/GLM-5.3": {
                label: "GLM 5.3",
                description: "Strong reasoning model for competition math.",
                tags: ["reasoning", "math"],
                capabilities: TEXT_AND_JSON,
            },
            "meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8": {
                label: "Llama 4 Maverick",
                description: "Multimodal general chat.",
                tags: ["general"],
                capabilities: MULTIMODAL,
            },
        },
    },
    openrouter: {
        id: "openrouter",
        label: "OpenRouter",
        baseURL: "https://openrouter.ai/api/v1",
        docsUrl: "https://openrouter.ai/keys",
        keyPlaceholder: "sk-or-…",
        requiresKey: true,
        defaultCapabilities: TEXT_ONLY,
        models: {
            "anthropic/claude-sonnet-5.6": {
                label: "Claude Sonnet 5.6",
                description: "Strong reasoning and explanation quality.",
                tags: ["general", "math"],
                capabilities: MULTIMODAL,
            },
            "anthropic/claude-opus-5.6": {
                label: "Claude Opus 5.6",
                description: "Flagship reasoning for hard competition proofs.",
                tags: ["reasoning", "math"],
                capabilities: MULTIMODAL,
            },
            "openai/gpt-6.3-astra": {
                label: "GPT-6.3 Astra",
                description: "Flagship reasoning model; strongest on hard math.",
                tags: ["reasoning", "math"],
                capabilities: MULTIMODAL,
            },
            "openai/gpt-6.2-sol": {
                label: "GPT-6.2 Sol",
                description: "Balanced workhorse for everyday coaching.",
                tags: ["general"],
                capabilities: MULTIMODAL,
            },
            "google/gemini-4-neon": {
                label: "Gemini 4 Neon",
                description: "Deep multimodal reasoning for diagrams and hard math.",
                tags: ["reasoning", "math", "vision"],
                capabilities: MULTIMODAL,
            },
            "google/gemini-helium": {
                label: "Gemini Helium",
                description: "Fast multimodal model for quick hints and diagrams.",
                tags: ["fast", "vision"],
                capabilities: MULTIMODAL,
            },
            "deepseek/deepseek-v4.1-flash-1214": {
                label: "DeepSeek V4.1 Flash",
                description: "Fast, low-cost reasoning model for math.",
                tags: ["reasoning", "fast", "math"],
                capabilities: TEXT_AND_JSON,
            },
            "z-ai/glm-5.3:free": {
                label: "GLM 5.3 (Free)",
                description: "Free-tier reasoning model with a 1M context window.",
                tags: ["reasoning", "free"],
                capabilities: TEXT_AND_JSON,
            },
            "nvidia/nemotron-3-ultra-550b-a55b:free": {
                label: "Nemotron 3 Ultra (Free)",
                description: "Free-tier reasoning model strong on math.",
                tags: ["reasoning", "math", "free"],
                capabilities: TEXT_AND_JSON,
            },
        },
    },
    custom: {
        id: "custom",
        label: "Custom endpoint",
        baseURL: "",
        docsUrl: "",
        keyPlaceholder: "Optional for local endpoints",
        requiresKey: false,
        defaultCapabilities: TEXT_ONLY,
        // Discovery is the only source of truth here: we cannot know what a user's
        // vLLM/LiteLLM/Ollama deployment serves.
        models: {},
    },
};

export const AI_PRESET_IDS = Object.keys(AI_PROVIDER_PRESETS) as AIPresetId[];

export function presetFor(id: AIPresetId): AIProviderPreset {
    return AI_PROVIDER_PRESETS[id];
}

/** Fallback label for a discovered model absent from the curated table. */
export function humanizeModelId(modelId: string): string {
    const tail = modelId.split("/").at(-1) ?? modelId;
    return tail.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim() || modelId;
}
