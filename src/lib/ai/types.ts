import type { WorkAnchor } from "./session/anchor";
import type { CoachThreadKind } from "./session/tier";
import type { CoachContextDescriptor, ContextDiagramImage, ContextSnapshot, FactRef } from "./context/facts";
import type { Policy } from "./context/policy";
import type { AICoachToolDefinition, AICoachToolExecutor } from "./tools";

export type {
    AttachmentRef,
    CoachContextDescriptor,
    ContextDiagramImage,
    ContextSnapshot,
    FactRef,
    ScopeRef,
} from "./context/facts";
export type { Policy } from "./context/policy";
export type { AICoachToolDefinition, AICoachToolExecutionResult, AICoachToolExecutor } from "./tools";

export type AICoachConnectionState = "connected" | "disconnected" | "needs_reauth" | "quota_exhausted" | "error";

export type AIAuthMethod = "hosted" | "api_key" | "custom_endpoint";
export type AIMessageRole = "user" | "assistant" | "system" | "tool";
export type AIMessageStatus = "streaming" | "complete" | "failed" | "cancelled";
export type AIModelReference = "auto" | `${string}:${string}`;
export type AIContextSource = "route" | "trainer" | "modal" | "selection";

export interface AIProviderCapabilities {
    chat: boolean;
    streaming: boolean;
    tools: boolean;
    vision: boolean;
    structuredOutput: boolean;
}

export type AIPresetId = "openai" | "groq" | "deepseek" | "together" | "openrouter" | "custom";

/**
 * The development mock's provider id. Reserved: a user connection may never claim it,
 * and the client uses it to stand the mock down once real connections exist.
 */
export const MOCK_PROVIDER_ID = "mock";

/**
 * The first-party hosted connection's provider id. Reserved: a user connection
 * may never claim it. Requests for its models always go through `/api/ai/chat`,
 * which is what keeps the server's key off the client.
 */
export const HOSTED_PROVIDER_ID = "hosted";

/**
 * A user-supplied connection, sent from the browser on every AI request and used
 * in memory for the lifetime of that request only. Keys are held in the browser
 * (see `#lib/state/ai-credentials.svelte.js`); the server never persists, logs, or
 * echoes one back.
 */
export interface AIConnectionCredential {
    /** Provider half of `provider:model`. Matches /^[a-z0-9_-]{1,40}$/ and is never "mock". */
    id: string;
    preset: AIPresetId;
    label: string;
    baseURL: string;
    apiKey: string;
    /** Model ids pinned by the user beyond the preset's curated set. */
    models?: string[];
}

/** The browser-local record. Identical to the wire shape plus local bookkeeping. */
export interface StoredAIConnection extends AIConnectionCredential {
    createdAt: string;
}

export interface AIProviderSummary {
    id: string;
    label: string;
    authMethods: readonly AIAuthMethod[];
    capabilities: AIProviderCapabilities;
    connectionState: AICoachConnectionState;
    displayLabel?: string;
    blockingMessage?: string;
}

export interface NormalizedAIModel {
    reference: `${string}:${string}`;
    providerId: string;
    /** The connection's display name, used to group models by provider in pickers. */
    providerLabel?: string;
    id: string;
    label: string;
    description?: string;
    capabilities: AIProviderCapabilities;
    tags: string[];
    available: boolean;
    unavailableReason?: string;
}

export type AIImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface AIUserImage {
    /** Base64 data URL (`data:image/...;base64,...`). */
    dataUrl: string;
    mediaType: AIImageMediaType;
    /** Optional filename/label for alt text. */
    name?: string;
}

export interface AITextPart {
    type: "text";
    text: string;
}

export interface AIImagePart {
    type: "image";
    dataUrl: string;
    mediaType: AIImageMediaType;
    name?: string;
}

/** Transport completion is separate from whether the model finished its answer. */
export type AIFinishReason = "stop" | "length" | "tool-calls" | "content-filter" | "error" | "other";

export interface AICompletionPart {
    type: "completion";
    reason: AIFinishReason;
}

export interface AIStatusPart {
    type: "status";
    label: string;
}

export interface AIErrorPart {
    type: "error";
    code: string;
    message: string;
    retryable: boolean;
}

export interface AIToolPart {
    type: "tool";
    runId: string;
    tool: string;
    status: AIToolRunStatus;
    summary: string;
}

export type AIMessagePart = AITextPart | AIImagePart | AIStatusPart | AIErrorPart | AIToolPart | AICompletionPart;

/**
 * A turn's reasoning trace, kept in its own lane rather than as an `AIMessagePart`.
 *
 * As a part it would break the answer's contiguity: the store only appends a delta
 * to `parts.at(-1)` when that part is text, so a model that interleaves reasoning
 * would split one answer into two text parts — two `MathStatement`s, two KaTeX
 * boxes, one reply. A lane also makes "reasoning never reaches the persisted
 * answer" structural: `toProviderMessages` and the persisted transcript are both
 * built from text parts, which this is not.
 *
 * Runtime-only. Nothing writes it to `ai_messages`, so reopening a stored thread
 * shows the answer alone.
 */
export interface AIReasoningTrace {
    text: string;
    startedAt: string;
    /** Set when the trace ends — the answer starting, or the turn finishing. */
    endedAt?: string;
}

export interface NormalizedAIMessage {
    id: string;
    role: AIMessageRole;
    parts: AIMessagePart[];
    status: AIMessageStatus;
    createdAt: string;
    resolvedModel?: string;
    /** Durable, versioned context captured with a user turn; absent on assistant messages. */
    contextSnapshot?: ContextSnapshot;
    /** Runtime-only context frame compiled for this position. Never stored. */
    renderedContext?: string;
    /** Runtime-only reasoning trace for this turn. Never stored, never replayed. */
    reasoning?: AIReasoningTrace;
}

export interface CoachQuickAction {
    id: string;
    label: string;
    prompt: string;
    /** Whether selecting the action sends immediately (`"send"`, default) or prefills the composer (`"prefill"`). */
    mode?: "send" | "prefill";
    /** Material Symbols name for the action pill. */
    icon?: string;
}

export interface CoachContextLayer {
    ownerId: string;
    source: AIContextSource;
    priority: number;
    descriptors: CoachContextDescriptor[];
    quickActions: CoachQuickAction[];
    policy: Policy;
}

export type AIToolRunStatus = "proposed" | "confirmed" | "running" | "succeeded" | "cancelled" | "failed";

export interface AIUsage {
    inputTokens: number;
    outputTokens: number;
    cachedTokens?: number;
}

export type AIMockScenario =
    | "success"
    | "slow"
    | "mid_stream_error"
    | "refusal"
    | "auth_error"
    | "rate_limit"
    | "tool_proposal"
    | "tool_result"
    /** Streams a reasoning trace and a markdown-shaped answer. */
    | "reasoning";

export interface NormalizedAIRequest {
    requestId: string;
    conversationId?: string;
    model: AIModelReference;
    message: string;
    policy: Policy;
    /** Active scope (problem/test/series) appended to the system prompt. */
    systemContext?: string;
    /** Turn-local context (e.g. selected text) attached to the new user turn. */
    renderedContext: string;
    /** Active problem diagram images, in exact document order. */
    contextImages?: ContextDiagramImage[];
    /** Student-uploaded/pasted images attached to the current user turn. */
    images?: AIUserImage[];
    /** Prior turns supplied to the provider, oldest first, excluding the new prompt. */
    history: NormalizedAIMessage[];
    /** Read-only Coach tools available to the model for this turn. */
    tools?: AICoachToolDefinition[];
    /** Executor invoked when the model calls an available tool. */
    executeTool?: AICoachToolExecutor;
    /** Emit the finalized application-level message list for the local debug inspector. */
    debug?: boolean;
    signal?: AbortSignal;
    scenario?: AIMockScenario;
    /**
     * any-model `providerOptions`, keyed by provider id. Hosted uses this for
     * OpenRouter's `models` fallback array. Never parsed from the client body.
     */
    providerOptions?: Record<string, Record<string, unknown>>;
}

export interface AIProviderMessage {
    role: "system" | "user" | "assistant";
    content: string;
}

/** Runtime-only capture taken at the last application-controlled provider boundary. */
export interface AIRequestSnapshot {
    requestId: string;
    model: string;
    messages: AIProviderMessage[];
}

export type NormalizedAIEvent =
    | ({ type: "request.snapshot" } & AIRequestSnapshot)
    | {
          type: "message.start";
          messageId: string;
          conversationId: string;
          model: string;
      }
    | { type: "message.delta"; messageId: string; delta: string }
    /** A chunk of the model's reasoning. Separated at the provider boundary. */
    | { type: "reasoning.delta"; messageId: string; delta: string }
    | { type: "status"; messageId: string; label: string }
    | {
          type: "tool.proposed";
          messageId: string;
          runId: string;
          tool: string;
          summary: string;
      }
    | { type: "tool.started"; messageId: string; runId: string }
    | {
          type: "tool.result";
          messageId: string;
          runId: string;
          summary: string;
      }
    | { type: "usage"; messageId: string; usage: AIUsage }
    | {
          type: "error";
          messageId?: string;
          code: string;
          message: string;
          retryable: boolean;
      }
    | {
          type: "message.done";
          messageId: string;
          status: Exclude<AIMessageStatus, "streaming">;
          finishReason?: AIFinishReason;
      };

export interface AIEphemeralMessage {
    role: "user" | "assistant";
    text: string;
}

/**
 * Which thread a request is writing into, sent on every path that can create a
 * conversation row. Absent means an assist thread with no anchor — the default for
 * panel and `/coach` chats.
 *
 * The anchor travels on the wire rather than being derived server-side because only the
 * browser knows where the Coach was summoned; the server's job is to store it and let
 * the unique index enforce one live work thread per sitting.
 */
export interface AIThreadIdentity {
    kind: CoachThreadKind;
    /** Set only for `work`. Carries the canonical problem id. */
    anchor?: WorkAnchor;
}

/** A live work thread found by anchor, offered back as "continue or start new chat?". */
export interface WorkThreadSummary {
    id: string;
    title: string;
    preview: string;
    messageCount: number;
    /** Drives the staleness cutoff; the client turns it into `idleMs`. */
    lastActiveAt: string;
}

export interface WorkThreadResponse {
    conversation: WorkThreadSummary | null;
}

/**
 * A found thread being offered back to the student, plus the one thing the server
 * cannot know: whether the problem it is about has since been finished. That decides the
 * offer's framing — reviewing a sitting you finished, or picking one back up.
 */
export interface CoachResumeOffer extends WorkThreadSummary {
    concluded: boolean;
}

export interface AIChatRequestBody {
    /** Minted by the browser before the first token; the server creates the row if absent. */
    conversationId?: string;
    /** The browser's id for this prompt, which makes the save idempotent. */
    userMessageId?: string;
    model: AIModelReference;
    message: string;
    /** Student-uploaded/pasted images attached to the current user turn. */
    images?: AIUserImage[];
    contextSnapshot: ContextSnapshot;
    /** Ask the provider adapter to echo its finalized message list; never persisted. */
    debug?: boolean;
    /**
     * Whether this turn may be written to history at all. Defaults to true; send false
     * when history is off so the server streams without creating a conversation row.
     * Saving preferences still override it — false never becomes true.
     */
    persist?: boolean;
    /**
     * Client-supplied prior turns, accepted only when the turn is not persisted and
     * never stored. Ignored for persisted conversations, whose history is server-loaded.
     */
    ephemeralHistory?: AIEphemeralMessage[];
    /** Which thread this turn belongs to; applied only when the row is first created. */
    thread?: AIThreadIdentity;
}

/** A finished BYOK turn, handed to the server purely to be saved. */
export interface AIPersistTurnRequest {
    conversationId?: string;
    userMessageId?: string;
    contextSnapshot: ContextSnapshot;
    message: string;
    thread?: AIThreadIdentity;
    assistant: {
        /** The id the transcript already uses, so memory and storage agree. */
        id?: string;
        text: string;
        model: string;
        providerId: string;
        status: Exclude<AIMessageStatus, "streaming">;
        finishReason?: AIFinishReason;
        usage?: AIUsage;
        error?: { code: string; message: string; retryable: boolean };
    };
}

export interface ConversationSummary {
    id: string;
    title: string;
    preview: string;
    messageCount: number;
    /** Canonical problem id for `work` threads, absent for unanchored `assist` chats. */
    problemId?: number;
    createdAt: string;
    updatedAt: string;
}

export interface ConversationListResponse {
    conversations: ConversationSummary[];
    nextCursor?: string;
}

export interface ConversationDetailResponse {
    conversation: {
        id: string;
        title: string;
        /** Which family the stored thread belongs to, so reopening it restores its tier. */
        kind: CoachThreadKind;
        anchor?: WorkAnchor;
        createdAt: string;
        updatedAt: string;
        messages: NormalizedAIMessage[];
    };
}

/**
 * No `conversation` field, deliberately: assist threads do not auto-resume.
 * Opening the Coach starts a fresh thread and history is one click away, so bootstrap
 * has no transcript to carry. Work threads resume by anchor, not by recency.
 */
export interface AIBootstrap {
    enabled: boolean;
    /** Every connection the caller supplied, each with its own probed state. */
    connections: AIProviderSummary[];
    models: NormalizedAIModel[];
    defaultModel: AIModelReference;
    historyEnabled: boolean;
}
