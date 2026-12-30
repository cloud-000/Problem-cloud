import {
    AnyModelError,
    AuthError,
    ContentFilterError,
    ContextLengthError,
    createRegistry,
    RateLimitError,
    UnsupportedFeatureError,
    type AssistantContentPart,
    type Message,
    type Tool,
    type ToolResultPart,
} from "@any-model/core";
import { openAICompatible } from "@any-model/openai-compat";
import { randomUUID } from "#lib/uuid.js";
import { humanizeModelId, presetFor } from "../presets";
import { isModelReference } from "../schemas";
import type {
    AIAuthMethod,
    AIFinishReason,
    AICoachConnectionState,
    AIConnectionCredential,
    AIProviderCapabilities,
    AIProviderSummary,
    AIUsage,
    NormalizedAIEvent,
    NormalizedAIModel,
    NormalizedAIRequest,
} from "../types";
import { isChatModelId, probeModels, type FetchFunction, type ModelProbeResult } from "./openai-models";
import { buildProviderMessages, toModelMessages } from "./messages";
import { createReasoningDemux, type LaneChunk } from "./reasoning";
import type { AIProviderAdapter } from "./types";

/**
 * Serves one user-supplied connection through any-model's OpenAI-compatible provider.
 * Every preset and every custom endpoint runs through this single class — they differ
 * only by id, label, and base URL.
 *
 * User-facing error text is fixed per code and never taken from the provider —
 * bodies sometimes echo the request (or a key prefix). The raw payload is
 * logged, with secrets stripped, so a hosted failure is visible in the server
 * terminal and a BYOK failure in the browser console.
 */

const MAX_TOOL_ROUNDS = 2;

export interface OpenAICompatAdapterOptions {
    credential: AIConnectionCredential;
    /** Injectable transport for tests. */
    fetchImpl?: FetchFunction;
    /** Optional capability overrides (e.g., hosted adapter enabling tools + vision). */
    capabilitiesOverride?: Partial<AIProviderCapabilities>;
}

interface PendingToolCall {
    toolCallId: string;
    toolName: string;
    rawArgs: string;
    parsedArgs?: Record<string, unknown>;
}

interface ErrorMapping {
    code: string;
    message: string;
    retryable: boolean;
}

function redactSecrets(text: string, secrets: string[]): string {
    let out = text;
    for (const secret of secrets) {
        if (secret.length >= 8) out = out.split(secret).join("<redacted>");
    }
    return out.replace(/sk-[a-zA-Z0-9_-]{8,}/g, "<redacted>");
}

function providerErrorSnapshot(error: unknown): unknown {
    if (error instanceof AnyModelError) {
        return {
            name: error.name,
            message: error.message,
            provider: error.provider,
            statusCode: error.statusCode,
            isRetryable: error.isRetryable,
            raw: error.raw,
        };
    }
    if (error instanceof Error) return { name: error.name, message: error.message };
    return { value: String(error) };
}

function logProviderError(error: unknown, apiKey: string): void {
    if (isAbort(error)) return;
    try {
        console.error("AI provider error", redactSecrets(JSON.stringify(providerErrorSnapshot(error)), [apiKey]));
    } catch {
        console.error("AI provider error", error instanceof Error ? error.name : "unknown");
    }
}

function logToolsFallback(error: unknown, apiKey: string): void {
    try {
        console.warn(
            "AI provider rejected tools; retrying without tools",
            redactSecrets(JSON.stringify(providerErrorSnapshot(error)), [apiKey]),
        );
    } catch {
        console.warn("AI provider rejected tools; retrying without tools");
    }
}

const VISION_UNSUPPORTED_PATTERN = /\b(image|images|image_url|vision|multimodal)\b/i;

function isVisionUnsupportedError(error: unknown, hasUserImages: boolean): boolean {
    if (!hasUserImages) return false;
    if (!(error instanceof AnyModelError) || error.statusCode !== 400) return false;
    if (VISION_UNSUPPORTED_PATTERN.test(error.message)) return true;
    if (error.raw !== undefined) {
        try {
            const rawText = typeof error.raw === "string" ? error.raw : JSON.stringify(error.raw);
            if (VISION_UNSUPPORTED_PATTERN.test(rawText)) return true;
        } catch {
            // ignore non-serializable raw error
        }
    }
    return false;
}

function isToolsUnsupportedError(error: unknown): boolean {
    if (error instanceof UnsupportedFeatureError) return true;
    if (error instanceof AnyModelError && error.statusCode === 400) return true;
    return false;
}

function asArgsRecord(value: unknown): Record<string, unknown> {
    if (value && typeof value === "object" && !Array.isArray(value)) {
        return value as Record<string, unknown>;
    }
    return {};
}

function parseToolArgs(raw: string, preParsed?: Record<string, unknown>): Record<string, unknown> {
    if (preParsed) return preParsed;
    if (!raw.trim()) return {};
    try {
        return asArgsRecord(JSON.parse(raw));
    } catch {
        return {};
    }
}

function toolStartSummary(toolName: string): string {
    if (toolName === "get_official_solutions") return "Checking reference solution…";
    return `Running ${toolName}…`;
}

/** Provider failures, normalized to codes the Coach client already handles. */
function mapError(error: unknown, apiKey: string, hasUserImages = false): ErrorMapping {
    logProviderError(error, apiKey);
    if (isVisionUnsupportedError(error, hasUserImages)) {
        return {
            code: "vision_unsupported",
            message:
                "The selected model does not support image uploads. Switch to ProblemCloud or a vision-capable model.",
            retryable: false,
        };
    }
    if (error instanceof AuthError) {
        return {
            code: "connection_needs_reauth",
            message: "This provider rejected the API key for this connection.",
            retryable: false,
        };
    }
    if (error instanceof RateLimitError) {
        return {
            code: "provider_rate_limited",
            message: "This provider is rate limiting the connection. Try again shortly.",
            retryable: true,
        };
    }
    if (error instanceof ContextLengthError) {
        return {
            code: "context_length_exceeded",
            message: "This conversation is too long for the selected model.",
            retryable: false,
        };
    }
    if (error instanceof ContentFilterError) {
        return {
            code: "content_filtered",
            message: "The provider's safety filter blocked this response.",
            retryable: false,
        };
    }
    if (error instanceof UnsupportedFeatureError) {
        return {
            code: "feature_unsupported",
            message: "The selected model does not support this request.",
            retryable: false,
        };
    }
    if (error instanceof AnyModelError) {
        return {
            code: "provider_error",
            message: "The provider could not complete this request.",
            retryable: error.isRetryable,
        };
    }
    return {
        code: "provider_stream_interrupted",
        message: "The response stream was interrupted.",
        retryable: true,
    };
}

function isAbort(error: unknown): boolean {
    return error instanceof DOMException && error.name === "AbortError";
}

export class OpenAICompatAdapter implements AIProviderAdapter {
    readonly id: string;
    readonly label: string;
    readonly authMethods: readonly AIAuthMethod[];
    /** Reaches `openAICompatible` and the probe, and nothing else. */
    readonly #credential: AIConnectionCredential;
    readonly #fetchImpl: FetchFunction;
    readonly #capabilitiesOverride?: Partial<AIProviderCapabilities>;
    /** Shared by connectionSummary/listModels/validateConnection: one probe per instance. */
    #probe?: Promise<ModelProbeResult>;

    constructor({ credential, fetchImpl = fetch, capabilitiesOverride }: OpenAICompatAdapterOptions) {
        this.#credential = credential;
        this.#fetchImpl = fetchImpl;
        this.#capabilitiesOverride = capabilitiesOverride;
        this.id = credential.id;
        this.label = credential.label;
        this.authMethods = credential.preset === "custom" ? ["custom_endpoint"] : ["api_key"];
    }

    #probeOnce(): Promise<ModelProbeResult> {
        this.#probe ??= probeModels(this.#credential.baseURL, this.#credential.apiKey, this.#fetchImpl);
        return this.#probe;
    }

    async validateConnection(): Promise<AICoachConnectionState> {
        return (await this.#probeOnce()).state;
    }

    async connectionSummary(): Promise<AIProviderSummary> {
        const preset = presetFor(this.#credential.preset);
        const { state, blockingMessage } = await this.#probeOnce();
        return {
            id: this.id,
            label: this.label,
            authMethods: this.authMethods,
            capabilities: { ...preset.defaultCapabilities, ...this.#capabilitiesOverride },
            connectionState: state,
            displayLabel: preset.label,
            blockingMessage,
        };
    }

    async listModels(): Promise<NormalizedAIModel[]> {
        const preset = presetFor(this.#credential.preset);
        const { state, modelIds } = await this.#probeOnce();
        const curated = preset.models;
        const pinned = this.#credential.models ?? [];

        // Discovery decides what exists; the curated table only decorates it. Nothing the
        // endpoint serves is hidden — a picker that omits a model the user is entitled to
        // is indistinguishable from a broken one, and curated tables go stale the day a
        // provider ships something new. The picker is searchable, so a long list is fine.
        const curatedIds = Object.keys(curated);
        const validPinned = pinned.filter((id) => isModelReference(`${this.id}:${id}`));
        // Curated ids keep the table's authored order (best first); everything else falls
        // in alphabetically behind them. Showing everything costs nothing if the models
        // worth reaching for are still at the top.
        const rank = new Map(curatedIds.map((id, index) => [id, index]));
        // Drop ids we cannot turn into a `provider:model` reference rather than letting
        // one exotic id (OpenRouter serves `~vendor/model-latest`) fail the whole catalog,
        // and drop families that cannot chat at all (embeddings, speech, image).
        const usable = modelIds.filter((id) => isModelReference(`${this.id}:${id}`) && isChatModelId(id));
        // Always include user-pinned valid ids even when /models omits them; if the
        // endpoint could not enumerate (404, or an unparseable body), fall back to the
        // curated table plus pinned ids.
        const ids =
            usable.length > 0
                ? [...new Set([...usable, ...validPinned])]
                : [...new Set([...curatedIds, ...validPinned])];

        const available = state === "connected";
        return ids
            .map((id) => {
                const entry = curated[id];
                return {
                    reference: `${this.id}:${id}` as const,
                    providerId: this.id,
                    providerLabel: this.label,
                    id,
                    label: entry?.label ?? humanizeModelId(id),
                    description: entry?.description,
                    capabilities: {
                        ...(entry?.capabilities ?? preset.defaultCapabilities),
                        ...this.#capabilitiesOverride,
                    },
                    tags: entry?.tags ?? [],
                    available,
                    unavailableReason: available ? undefined : "Connection unavailable",
                };
            })
            .sort((a, b) => {
                const rankA = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
                const rankB = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
                if (rankA !== rankB) return rankA - rankB;
                return a.label.localeCompare(b.label);
            });
    }

    async stream(request: NormalizedAIRequest): Promise<ReadableStream<NormalizedAIEvent>> {
        const messageId = randomUUID();
        const conversationId = request.conversationId ?? randomUUID();
        const reference = request.model;
        // resolveModel() runs before this and always hands over a concrete reference.
        const modelId = reference.startsWith(`${this.id}:`) ? reference.slice(this.id.length + 1) : reference;

        const preset = presetFor(this.#credential.preset);
        const capabilities: AIProviderCapabilities = {
            ...(preset.models[modelId]?.capabilities ?? preset.defaultCapabilities),
            ...this.#capabilitiesOverride,
        };

        const hasUserImages = Boolean(request.images?.length);

        const registry = createRegistry().use(
            openAICompatible({
                id: this.id,
                baseURL: this.#credential.baseURL,
                apiKey: this.#credential.apiKey,
                fetch: this.#fetchImpl,
                capabilities: {
                    streaming: true,
                    tools: capabilities.tools,
                    vision: capabilities.vision || hasUserImages,
                    jsonSchema: capabilities.structuredOutput,
                },
            }),
        );

        let activeTools: Tool[] | undefined =
            capabilities.tools && request.tools?.length && request.executeTool
                ? request.tools.map((tool) => ({
                      name: tool.name,
                      description: tool.description,
                      inputSchema: tool.inputSchema,
                  }))
                : undefined;

        const baseMessages = buildProviderMessages(request, { toolsEnabled: Boolean(activeTools?.length) });
        const conversationMessages: Message[] = toModelMessages(
            baseMessages,
            capabilities.vision ? request.contextImages : undefined,
            request.images,
        );

        const model = registry.languageModel(`${this.id}:${modelId}`);

        return new ReadableStream<NormalizedAIEvent>({
            start: async (controller) => {
                const send = (event: NormalizedAIEvent) => controller.enqueue(event);
                let totalInputTokens = 0;
                let totalOutputTokens = 0;
                let totalCachedTokens: number | undefined;
                let emittedAnyContent = false;

                // The one place reasoning and answer are told apart. Everything
                // downstream — the transcript, the persisted turn, the replayed
                // history — reads the answer lane, so a trace can only reach them
                // by escaping this.
                let demux = createReasoningDemux();
                const emit = (chunks: LaneChunk[]) => {
                    for (const chunk of chunks) {
                        // Empty deltas are stream-fatal downstream (`parseAIEvent`),
                        // and the demux can legitimately produce one.
                        if (!chunk.text) continue;
                        emittedAnyContent = true;
                        send({
                            type: chunk.lane === "reasoning" ? "reasoning.delta" : "message.delta",
                            messageId,
                            delta: chunk.text,
                        });
                    }
                };

                const accumulateUsage = (usage: {
                    inputTokens?: number;
                    outputTokens?: number;
                    cachedInputTokens?: number;
                }) => {
                    totalInputTokens += usage.inputTokens ?? 0;
                    totalOutputTokens += usage.outputTokens ?? 0;
                    if (usage.cachedInputTokens !== undefined) {
                        totalCachedTokens = (totalCachedTokens ?? 0) + usage.cachedInputTokens;
                    }
                };

                const currentUsage = (): AIUsage => ({
                    inputTokens: totalInputTokens,
                    outputTokens: totalOutputTokens,
                    ...(totalCachedTokens !== undefined ? { cachedTokens: totalCachedTokens } : {}),
                });

                const finish = (status: "complete" | "failed", finishReason: AIFinishReason) => {
                    // Anything the demux is still holding for tag matching belongs
                    // to the turn; release it before the terminal events.
                    emit(demux.end());
                    send({ type: "usage", messageId, usage: currentUsage() });
                    send({ type: "message.done", messageId, status, finishReason });
                    controller.close();
                };

                if (request.debug) {
                    send({
                        type: "request.snapshot",
                        requestId: request.requestId,
                        model: reference,
                        messages: baseMessages,
                    });
                }
                send({ type: "message.start", messageId, conversationId, model: reference });

                for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
                    if (request.signal?.aborted) {
                        controller.error(new DOMException("The operation was aborted", "AbortError"));
                        return;
                    }

                    demux = createReasoningDemux();
                    const roundTools = round < MAX_TOOL_ROUNDS ? activeTools : undefined;
                    let roundText = "";
                    let roundFinishReason: AIFinishReason | null = null;
                    let retryWithoutTools = false;
                    const toolCallsById = new Map<string, PendingToolCall>();
                    const toolCallOrder: string[] = [];

                    try {
                        // `providerOptions[this.id]` is any-model's extra-body hatch
                        // (OpenRouter `models` fallbacks). Unknown keys are ignored.
                        const providerStream = model.stream({
                            messages: conversationMessages,
                            ...(roundTools ? { tools: roundTools } : {}),
                            abortSignal: request.signal,
                            ...(request.providerOptions ? { providerOptions: request.providerOptions } : {}),
                        });

                        for await (const part of providerStream) {
                            switch (part.type) {
                                case "text-delta":
                                    // Not sent straight through: R1-family weights served by
                                    // a plain OpenAI-compatible endpoint put their trace in
                                    // `<think>…</think>` at the head of ordinary content.
                                    roundText += part.text;
                                    emit(demux.answer(part.text));
                                    break;
                                case "reasoning-delta":
                                    // `delta.reasoning_content` (DeepSeek), already separated.
                                    emit(demux.reasoning(part.text));
                                    break;
                                case "tool-call-start": {
                                    toolCallsById.set(part.toolCallId, {
                                        toolCallId: part.toolCallId,
                                        toolName: part.toolName,
                                        rawArgs: "",
                                    });
                                    toolCallOrder.push(part.toolCallId);
                                    break;
                                }
                                case "tool-call-delta": {
                                    const pending = toolCallsById.get(part.toolCallId);
                                    if (pending) pending.rawArgs += part.argsDelta;
                                    break;
                                }
                                case "tool-call-end": {
                                    const pending = toolCallsById.get(part.toolCallId);
                                    if (pending && part.args !== undefined) {
                                        pending.parsedArgs = asArgsRecord(part.args);
                                    }
                                    break;
                                }
                                case "finish": {
                                    accumulateUsage(part.usage);
                                    roundFinishReason = part.finishReason;
                                    break;
                                }
                                case "error": {
                                    if (
                                        round === 0 &&
                                        roundTools &&
                                        !emittedAnyContent &&
                                        !isVisionUnsupportedError(part.error, hasUserImages) &&
                                        isToolsUnsupportedError(part.error)
                                    ) {
                                        logToolsFallback(part.error, this.#credential.apiKey);
                                        activeTools = undefined;
                                        retryWithoutTools = true;
                                        break;
                                    }
                                    const mapped = mapError(part.error, this.#credential.apiKey, hasUserImages);
                                    send({ type: "error", messageId, ...mapped });
                                    finish("failed", "error");
                                    return;
                                }
                                case "raw":
                                    break;
                            }
                            if (retryWithoutTools) break;
                        }
                    } catch (error) {
                        // Check the signal before the error shape: an aborted fetch may surface
                        // wrapped in a ProviderError, and treating a user cancel as a failure
                        // would persist the turn as failed instead of cancelled.
                        if (request.signal?.aborted || isAbort(error)) {
                            controller.error(new DOMException("The operation was aborted", "AbortError"));
                            return;
                        }
                        if (
                            round === 0 &&
                            roundTools &&
                            !emittedAnyContent &&
                            !isVisionUnsupportedError(error, hasUserImages) &&
                            isToolsUnsupportedError(error)
                        ) {
                            logToolsFallback(error, this.#credential.apiKey);
                            activeTools = undefined;
                            round -= 1;
                            continue;
                        }
                        const mapped = mapError(error, this.#credential.apiKey, hasUserImages);
                        send({ type: "error", messageId, ...mapped });
                        finish("failed", "error");
                        return;
                    }

                    if (retryWithoutTools) {
                        round -= 1;
                        continue;
                    }

                    if (roundFinishReason === "content-filter") {
                        send({
                            type: "error",
                            messageId,
                            code: "content_filtered",
                            message: "The provider's safety filter blocked this response.",
                            retryable: false,
                        });
                        finish("failed", "content-filter");
                        return;
                    }
                    if (roundFinishReason === "error") {
                        send({
                            type: "error",
                            messageId,
                            code: "provider_error",
                            message: "The provider could not complete this request.",
                            retryable: true,
                        });
                        finish("failed", "error");
                        return;
                    }

                    const completedToolCalls = toolCallOrder
                        .map((id) => toolCallsById.get(id))
                        .filter((entry): entry is PendingToolCall => Boolean(entry))
                        .map((entry) => ({
                            toolCallId: entry.toolCallId,
                            toolName: entry.toolName,
                            args: parseToolArgs(entry.rawArgs, entry.parsedArgs),
                        }));

                    if (
                        roundFinishReason === "tool-calls" &&
                        completedToolCalls.length > 0 &&
                        round < MAX_TOOL_ROUNDS &&
                        request.executeTool
                    ) {
                        emit(demux.end());

                        const assistantContent: AssistantContentPart[] = [];
                        if (roundText) assistantContent.push({ type: "text", text: roundText });
                        for (const call of completedToolCalls) {
                            assistantContent.push({
                                type: "tool-call",
                                toolCallId: call.toolCallId,
                                toolName: call.toolName,
                                args: call.args,
                            });
                        }

                        const toolResultParts: ToolResultPart[] = [];
                        for (const call of completedToolCalls) {
                            const runId =
                                call.toolCallId && call.toolCallId.length <= 80 ? call.toolCallId : randomUUID();
                            emittedAnyContent = true;
                            send({
                                type: "tool.proposed",
                                messageId,
                                runId,
                                tool: call.toolName,
                                summary: toolStartSummary(call.toolName),
                            });
                            send({ type: "tool.started", messageId, runId });

                            try {
                                const execution = await request.executeTool({
                                    toolName: call.toolName,
                                    args: call.args,
                                });
                                send({
                                    type: "tool.result",
                                    messageId,
                                    runId,
                                    summary: execution.summary,
                                });
                                toolResultParts.push({
                                    type: "tool-result",
                                    toolCallId: call.toolCallId,
                                    toolName: call.toolName,
                                    result: execution.result,
                                });
                            } catch (toolError) {
                                if (request.signal?.aborted || isAbort(toolError)) {
                                    controller.error(new DOMException("The operation was aborted", "AbortError"));
                                    return;
                                }
                                send({
                                    type: "tool.result",
                                    messageId,
                                    runId,
                                    summary: "Could not check reference solution",
                                });
                                toolResultParts.push({
                                    type: "tool-result",
                                    toolCallId: call.toolCallId,
                                    toolName: call.toolName,
                                    result: { error: "Tool execution failed." },
                                    isError: true,
                                });
                            }
                        }

                        conversationMessages.push({
                            role: "assistant",
                            content: assistantContent,
                        });
                        conversationMessages.push({
                            role: "tool",
                            content: toolResultParts,
                        });
                        continue;
                    }

                    // The transport ended (or closed without a terminal chunk). Keep partial
                    // text in follow-up history so the student can ask the model to continue.
                    finish("complete", roundFinishReason ?? "other");
                    return;
                }
            },
        });
    }
}
