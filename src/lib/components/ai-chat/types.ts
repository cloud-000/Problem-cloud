import type {
    AIErrorPart,
    AIModelReference,
    AIProviderSummary,
    AIUserImage,
    NormalizedAIMessage,
    NormalizedAIModel,
} from "#lib/ai/types.js";

export interface AIChatController {
    messages: NormalizedAIMessage[];
    draft: string;
    draftImages?: AIUserImage[];
    addDraftImages?: (files: readonly File[]) => Promise<string | null>;
    removeDraftImage?: (index: number) => void;
    selectedModel: AIModelReference;
    models: readonly NormalizedAIModel[];
    connections?: readonly AIProviderSummary[];
    refreshConnections?: () => Promise<void>;
    streaming: boolean;
    error: AIErrorPart | null;
    liveAnnouncement: string;
    send(prompt?: string): void | Promise<void>;
    stop(): void;
    retry(): void | Promise<void>;
}

export interface AIChatQuickAction {
    id: string;
    label: string;
    prompt: string;
    /** Whether selecting the action sends immediately (`"send"`, default) or prefills the composer (`"prefill"`). */
    mode?: "send" | "prefill";
    /** Material Symbols name, shown by the `stack` layout. Must be in app.html's subset. */
    icon?: string;
}
