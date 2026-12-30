import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { catalogFor, mergeModelCatalog, type AIModelCatalog } from "#lib/ai/catalog.js";
import * as api from "#lib/ai/client.js";
import { boundCoachHistory, boundEphemeralHistory } from "#lib/ai/conversations.js";
import {
    activeContextDescriptors,
    activeContextSnapshot,
    activeQuickActions,
    removeContextLayer,
    upsertContextLayer,
} from "#lib/ai/context/registry.js";
import { compileContextFrames, hasContextRefs } from "#lib/ai/context/resolve.js";
import { DEFAULT_IMAGE_ONLY_PROMPT, MAX_USER_IMAGES, prepareCoachImage } from "#lib/ai/images.js";
import { clientProviderById, clientProviderRegistry } from "#lib/ai/providers/client-registry.js";
import { reconstructProviderRequest } from "#lib/ai/request-snapshot.js";
import { resolveModel } from "#lib/ai/router.js";
import { sameAnchor, type WorkAnchor } from "#lib/ai/session/anchor.js";
import { evaluateWorkThreadOffer, workRetirable, type WorkAnchorState } from "#lib/ai/session/lifecycle.js";
import type { CoachTier } from "#lib/ai/session/tier.js";
import { applyStreamEvent, createTurnAccumulator } from "#lib/ai/stream-events.js";
import { coachToolsForScope, createCoachToolExecutor } from "#lib/ai/tools.js";
import type {
    AIBootstrap,
    AIChatRequestBody,
    AIConnectionCredential,
    AIEphemeralMessage,
    AIErrorPart,
    AIImagePart,
    AIMessagePart,
    AIModelReference,
    AIRequestSnapshot,
    AIThreadIdentity,
    AIUserImage,
    CoachContextDescriptor,
    CoachContextLayer,
    CoachResumeOffer,
    ContextSnapshot,
    ConversationSummary,
    NormalizedAIEvent,
    NormalizedAIMessage,
} from "#lib/ai/types.js";
import { acknowledgeCoachSend } from "#lib/onboarding/acknowledge.js";
import { randomUUID } from "#lib/uuid.js";
import { aiCredentials } from "./ai-credentials.svelte";
import { CoachHistoryState, type ConversationFeedState } from "./coach-history.svelte";
import { coachShell } from "./coach-shell.svelte";
import { settings } from "./settings.svelte";
import { utilityPanel } from "./utility-panel.svelte";

interface InlineCoachTarget {
    isActive: () => boolean;
    open: () => void;
    focusComposer: () => void;
}

/**
 * Global Coach UI and session orchestrator.
 *
 * Three non-overlapping surfaces share this store:
 *  - Inline (`CoachInline`) in Practice & Test Review (`work` tier, problem-scoped)
 *  - Side panel (`CoachPanel`) everywhere else (`assist` tier, or `work` when opened from Library)
 *  - Full-screen `/coach` page (`assist` tier, docked history rail)
 */
class CoachStore {
    get enabled(): boolean {
        return coachShell.enabled;
    }
    set enabled(value: boolean) {
        coachShell.enabled = value;
    }
    get initialized(): boolean {
        return coachShell.initialized;
    }
    set initialized(value: boolean) {
        coachShell.initialized = value;
    }
    loading = $state(false);
    bootstrap = $state<AIBootstrap | null>(null);

    // Active thread state
    messages = $state<NormalizedAIMessage[]>([]);
    conversationId = $state<string | undefined>(undefined);
    tier = $state<CoachTier>("assist");
    workAnchor = $state<WorkAnchor | null>(null);
    resumePrompt = $state<CoachResumeOffer | null>(null);
    draft = $state("");
    draftImages = $state<AIUserImage[]>([]);
    streaming = $state(false);
    error = $state<AIErrorPart | null>(null);
    liveAnnouncement = $state("");

    // Surface & context state
    contextLayers = $state<CoachContextLayer[]>([]);
    detachedContextIds = $state<string[]>([]);
    loadingConversationId = $state<string | undefined>(undefined);

    // Debug inspector state (runtime-only, never persisted)
    lastRequestSnapshot = $state.raw<AIRequestSnapshot | null>(null);
    lastRequestSnapshotSource = $state<"captured" | "reconstructed" | null>(null);

    #selectedModel = $state<AIModelReference>("auto");
    #reopenedProblem = $state<{ id: number; label: string } | null>(null);
    #history = new CoachHistoryState();

    #inlineTarget: InlineCoachTarget | null = null;
    #abortController: AbortController | null = null;
    #initializing: Promise<void> | null = null;
    #refreshingConnections: Promise<void> | null = null;
    #serverCatalog: AIModelCatalog | null = null;
    #enableGate: PromiseWithResolvers<void> | null = null;
    #lastPrompt = "";
    #lastImages: AIUserImage[] = [];
    #contextClient: SupabaseClient<Database> | null = null;
    #reconstructingRequest: { generation: number; promise: Promise<void> } | null = null;
    #generation = 0;

    // ── Delegated history state ───────────────────────────────────────────────

    get conversations(): ConversationSummary[] {
        return this.#history.conversations;
    }
    set conversations(value: ConversationSummary[]) {
        this.#history.conversations = value;
    }

    get conversationsLoaded(): boolean {
        return this.#history.loaded;
    }
    set conversationsLoaded(value: boolean) {
        this.#history.loaded = value;
    }

    get conversationsCursor(): string | undefined {
        return this.#history.cursor;
    }
    set conversationsCursor(value: string | undefined) {
        this.#history.cursor = value;
    }

    get conversationListLoading(): boolean {
        return this.#history.loading;
    }
    set conversationListLoading(value: boolean) {
        this.#history.loading = value;
    }

    get conversationListError(): AIErrorPart | null {
        return this.#history.error;
    }
    set conversationListError(value: AIErrorPart | null) {
        this.#history.error = value;
    }

    get historyViewOpen(): boolean {
        return this.#history.viewOpen;
    }
    set historyViewOpen(value: boolean) {
        this.#history.viewOpen = value;
    }

    historyFeed(problemId?: number | null): ConversationFeedState {
        return this.#history.feed(problemId);
    }

    // ── Derived state ─────────────────────────────────────────────────────────

    #effectiveContextLayers(): CoachContextLayer[] {
        const reopened = this.#reopenedProblem;
        if (!reopened) return this.contextLayers;
        const descriptorId = `problem:${reopened.id}`;
        const alreadyCovered = this.contextLayers.some((layer) =>
            layer.descriptors.some((descriptor) => descriptor.id === descriptorId),
        );
        if (alreadyCovered) return this.contextLayers;
        return [
            ...this.contextLayers,
            {
                ownerId: "reopened:work-problem",
                source: "route",
                priority: 0,
                policy: "solving",
                descriptors: [
                    {
                        id: descriptorId,
                        label: reopened.label,
                        ref: { kind: "problem", id: reopened.id },
                    },
                ],
                quickActions: [],
            },
        ];
    }

    get activeContexts(): CoachContextDescriptor[] {
        return activeContextDescriptors(this.#effectiveContextLayers(), new Set(this.detachedContextIds));
    }

    get detachedContexts(): CoachContextDescriptor[] {
        if (this.detachedContextIds.length === 0) return [];
        const detached = new Set(this.detachedContextIds);
        return activeContextDescriptors(this.#effectiveContextLayers()).filter((descriptor) =>
            detached.has(descriptor.id),
        );
    }

    get activeContextSnapshot(): ContextSnapshot {
        return activeContextSnapshot(this.#effectiveContextLayers(), new Set(this.detachedContextIds));
    }

    get quickActions() {
        return activeQuickActions(this.contextLayers);
    }

    get models() {
        return this.bootstrap?.models ?? [];
    }

    get connections() {
        return this.bootstrap?.connections ?? [];
    }

    get selectedModel(): AIModelReference {
        return this.#selectedModel;
    }

    set selectedModel(reference: AIModelReference) {
        if (reference === this.#selectedModel) return;
        this.#selectedModel = reference;
        void api.patchPreferences({ defaultModel: reference }).catch(() => {
            // Remembering the picker is best-effort; never surface a failure.
        });
    }

    get connectionBlocked(): boolean {
        return !this.bootstrap?.connections.some((connection) => connection.connectionState === "connected");
    }

    get blockingMessage(): string | undefined {
        return this.bootstrap?.connections.find((connection) => connection.connectionState !== "connected")
            ?.blockingMessage;
    }

    get historyEnabled(): boolean {
        return this.bootstrap?.historyEnabled ?? false;
    }

    get persisted(): boolean {
        return this.historyEnabled;
    }

    get inlineTargetAvailable(): boolean {
        return this.#inlineTarget !== null;
    }

    // ── Configuration & bootstrap ─────────────────────────────────────────────

    configure(enabled: boolean): void {
        this.enabled = enabled;
        if (this.#enableGate) {
            this.#enableGate.resolve();
            this.#enableGate = null;
        }
    }

    configureContextResolver(client: SupabaseClient<Database>): void {
        this.#contextClient = client;
    }

    async initialize(force = false): Promise<void> {
        if (!this.enabled) {
            this.loading = true;
            this.#enableGate ??= Promise.withResolvers();
            await this.#enableGate.promise;
            if (!this.enabled) {
                this.loading = false;
                return;
            }
        }
        if (this.#initializing) {
            await this.#initializing;
            if (!force) return;
        }
        if (this.initialized && !force) return;

        this.#initializing = this.#loadBootstrap();
        try {
            await this.#initializing;
        } finally {
            this.#initializing = null;
        }
    }

    async #clientCatalog(): Promise<AIModelCatalog> {
        const credentials = aiCredentials.wireConnections;
        if (credentials.length === 0) return { providers: [], models: [] };
        return catalogFor(clientProviderRegistry(credentials));
    }

    async refreshConnections(): Promise<void> {
        if (!this.initialized || !this.bootstrap || !this.#serverCatalog) return;
        if (aiCredentials.wireConnections.length === 0) return;
        if (this.#refreshingConnections) return this.#refreshingConnections;

        this.#refreshingConnections = (async () => {
            try {
                const clientCatalog = await this.#clientCatalog();
                if (!this.bootstrap || !this.#serverCatalog) return;
                const merged = mergeModelCatalog(this.#serverCatalog, clientCatalog);
                this.bootstrap = {
                    ...this.bootstrap,
                    connections: merged.providers,
                    models: merged.models,
                };
            } catch {
                // Best-effort re-probe; never disrupt an active transcript.
            }
        })();

        try {
            await this.#refreshingConnections;
        } finally {
            this.#refreshingConnections = null;
        }
    }

    async #loadBootstrap(): Promise<void> {
        this.loading = true;
        this.error = null;
        try {
            const [server, clientCatalog] = await Promise.all([api.fetchBootstrap(), this.#clientCatalog()]);
            const serverCatalog: AIModelCatalog = { providers: server.connections, models: server.models };
            this.#serverCatalog = serverCatalog;
            const merged = mergeModelCatalog(serverCatalog, clientCatalog);
            this.bootstrap = {
                ...server,
                connections: merged.providers,
                models: merged.models,
            };
            // Direct field write avoids echoing the server's saved preference back.
            // Fall back to "auto" if the saved default (e.g. a BYOK model from another
            // device) is not available in this browser's merged catalog.
            const savedDefault = server.defaultModel;
            const defaultAvailable =
                savedDefault === "auto" ||
                merged.models.some((model) => model.reference === savedDefault && model.available);
            this.#selectedModel = defaultAvailable ? savedDefault : "auto";
            this.initialized = true;
        } catch (error) {
            this.error = api.normalizeCoachError(error, "bootstrap_unavailable");
        } finally {
            this.loading = false;
        }
    }

    // ── Surface & presentation controls ───────────────────────────────────────

    openPanel(invoker?: HTMLElement | null): boolean {
        if (!this.enabled) return false;
        if (utilityPanel.activeView && utilityPanel.activeView !== "coach") {
            utilityPanel.close(false);
        }
        const opened = utilityPanel.open("coach", invoker);
        if (opened) {
            void this.initialize();
        }
        return opened;
    }

    toggleCoach(invoker?: HTMLElement | null): void {
        if (!this.enabled) return;
        if (this.#inlineTarget) {
            if (!this.#inlineTarget.isActive()) {
                if (utilityPanel.activeView === "coach") utilityPanel.close(false);
                this.#inlineTarget.open();
            }
            queueMicrotask(() => this.#inlineTarget?.focusComposer());
            return;
        }
        if (utilityPanel.activeView === "coach") {
            utilityPanel.close();
            return;
        }
        this.openPanel(invoker);
    }

    registerInlineTarget(target: InlineCoachTarget): () => void {
        this.#inlineTarget = target;
        return () => {
            if (this.#inlineTarget === target) this.#inlineTarget = null;
        };
    }

    registerContext(layer: CoachContextLayer): () => void {
        this.contextLayers = upsertContextLayer(this.contextLayers, layer);
        return () => {
            this.contextLayers = removeContextLayer(this.contextLayers, layer.ownerId);
        };
    }

    detachContext(id: string): void {
        if (!this.detachedContextIds.includes(id)) {
            this.detachedContextIds = [...this.detachedContextIds, id];
        }
    }

    attachContext(id: string): void {
        if (this.detachedContextIds.includes(id)) {
            this.detachedContextIds = this.detachedContextIds.filter((item) => item !== id);
        }
    }

    // ── Messaging & streaming ─────────────────────────────────────────────────

    async addDraftImages(files: readonly File[]): Promise<string | null> {
        if (files.length === 0) return null;
        const limitMessage = `You can attach up to ${MAX_USER_IMAGES} images per message.`;
        const remaining = MAX_USER_IMAGES - this.draftImages.length;
        if (remaining <= 0) return limitMessage;

        let notice: string | null = files.length > remaining ? limitMessage : null;
        let firstError: string | null = null;
        const toProcess = files.slice(0, remaining);

        for (const file of toProcess) {
            if (this.draftImages.length >= MAX_USER_IMAGES) {
                notice ??= limitMessage;
                break;
            }
            try {
                const prepared = await prepareCoachImage(file);
                if (this.draftImages.length >= MAX_USER_IMAGES) {
                    notice ??= limitMessage;
                    break;
                }
                this.draftImages = [...this.draftImages, prepared];
            } catch (error) {
                firstError ??= error instanceof Error ? error.message : "Could not attach image.";
            }
        }

        return firstError ?? notice;
    }

    removeDraftImage(index: number): void {
        if (index < 0 || index >= this.draftImages.length) return;
        this.draftImages = this.draftImages.filter((_, i) => i !== index);
    }

    async send(prompt = this.draft, options?: { userMessageId?: string; images?: AIUserImage[] }): Promise<void> {
        const trimmedPrompt = prompt.trim();
        const attachedImages = options?.images ?? [...this.draftImages];
        if ((!trimmedPrompt && attachedImages.length === 0) || this.streaming) return;
        if (!this.initialized) await this.initialize();
        if (!this.bootstrap || this.connectionBlocked) {
            this.draft = trimmedPrompt;
            this.draftImages = attachedImages;
            this.error = {
                type: "error",
                code: "connection_unavailable",
                message: this.blockingMessage ?? "No AI connection is configured. Add one in Settings to get started.",
                retryable: true,
            };
            return;
        }

        const message = trimmedPrompt || DEFAULT_IMAGE_ONLY_PROMPT;
        const contextSnapshot = this.activeContextSnapshot;

        this.#lastPrompt = message;
        this.#lastImages = attachedImages;
        this.draft = "";
        this.draftImages = [];
        this.error = null;
        this.streaming = true;
        this.liveAnnouncement = "Coach started responding";
        acknowledgeCoachSend();

        const ephemeralHistory = this.#ephemeralHistory();
        const userMessageId = options?.userMessageId ?? randomUUID();
        const userParts: AIMessagePart[] = [
            ...attachedImages.map((img): AIImagePart => ({ type: "image", ...img })),
            { type: "text", text: message },
        ];
        this.messages.push({
            id: userMessageId,
            role: "user",
            parts: userParts,
            status: "complete",
            createdAt: new Date().toISOString(),
            contextSnapshot,
        });

        // Capture turn identity before the first await so mid-stream clears or
        // conversation switches cannot divert persistence to the wrong thread.
        const generation = this.#generation;
        const conversationId = this.#ensureConversationId();
        const thread = this.#threadIdentity();
        const preferredTitle =
            thread?.kind === "work" ? this.activeContexts.find((ctx) => ctx.ref.kind === "problem")?.label : undefined;
        const threadProblemId = thread?.kind === "work" ? thread.anchor?.problemId : undefined;
        const controller = new AbortController();
        this.#abortController = controller;
        const images = attachedImages.length > 0 ? attachedImages : undefined;

        try {
            const credential = this.#credentialForSelection();
            if (credential) {
                await this.#sendDirect({
                    message,
                    images,
                    userMessageId,
                    conversationId,
                    contextSnapshot,
                    thread,
                    credential,
                    controller,
                    generation,
                });
            } else {
                const body: AIChatRequestBody = {
                    conversationId,
                    userMessageId,
                    model: this.selectedModel,
                    message,
                    ...(images ? { images } : {}),
                    contextSnapshot,
                    thread,
                    ...(settings.debugMode ? { debug: true } : {}),
                    persist: conversationId !== undefined,
                    ephemeralHistory,
                };
                const stream = await api.openChatStream(body, controller.signal, (winner) =>
                    this.#adoptWinner(winner, generation),
                );
                await this.#consumeEventStream(stream, generation);
            }
            if (generation === this.#generation) {
                this.#history.upsertSummary(
                    this.conversationId,
                    message,
                    this.messages,
                    this.historyEnabled,
                    preferredTitle,
                    threadProblemId,
                );
            }
        } catch (error) {
            if (generation !== this.#generation) return;
            if (error instanceof DOMException && error.name === "AbortError") {
                const current = this.messages.findLast((item) => item.status === "streaming");
                if (current) current.status = "cancelled";
                this.liveAnnouncement = "Coach response stopped";
            } else {
                this.error = api.normalizeCoachError(error, "stream_interrupted");
                const current = this.messages.findLast((item) => item.status === "streaming");
                if (current) {
                    current.status = "failed";
                    current.parts.push(this.error);
                }
                this.liveAnnouncement = "Coach response failed";
            }
        } finally {
            if (generation === this.#generation) {
                this.streaming = false;
            }
            if (this.#abortController === controller) this.#abortController = null;
        }
    }

    stop(): void {
        this.#abortController?.abort();
    }

    async retry(): Promise<void> {
        if (this.streaming || !this.#lastPrompt) return;
        const prompt = this.#lastPrompt;
        const images = this.#lastImages.length > 0 ? [...this.#lastImages] : undefined;
        const last = this.messages.at(-1);
        if (last?.role === "assistant" && last.status === "failed") {
            this.messages.pop();
        }
        let reusedUserMessageId: string | undefined;
        const lastUser = this.messages.at(-1);
        if (lastUser?.role === "user") {
            const lastUserText = lastUser.parts
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("")
                .trim();
            if (lastUserText === prompt) {
                reusedUserMessageId = lastUser.id;
                this.messages.pop();
            }
        }
        await this.send(prompt, { userMessageId: reusedUserMessageId, images });
    }

    newConversation(options?: { preserveAnchor?: boolean }): void {
        this.#invalidateActiveRequest();
        this.conversationId = undefined;
        this.messages = [];
        this.draftImages = [];
        this.#lastImages = [];
        this.lastRequestSnapshot = null;
        this.lastRequestSnapshotSource = null;
        this.error = null;
        this.detachedContextIds = [];
        this.#reopenedProblem = null;
        this.#history.close();
        this.resumePrompt = null;

        const anchoredOnSurface =
            this.workAnchor !== null &&
            this.contextLayers.some((layer) =>
                layer.descriptors.some((descriptor) => descriptor.id === `problem:${this.workAnchor!.problemId}`),
            );
        if (!(options?.preserveAnchor ?? anchoredOnSurface)) {
            this.workAnchor = null;
            this.tier = "assist";
        }
    }

    async #sendDirect(turn: {
        message: string;
        images?: AIUserImage[];
        userMessageId: string;
        conversationId: string | undefined;
        contextSnapshot: ContextSnapshot;
        thread: AIThreadIdentity | undefined;
        credential: AIConnectionCredential;
        controller: AbortController;
        generation: number;
    }): Promise<void> {
        const model = resolveModel(this.selectedModel, this.models);
        const adapter = clientProviderById(turn.credential.id, [turn.credential]);
        if (!adapter) throw new Error("The selected AI connection is unavailable");

        const rawHistory = boundCoachHistory(this.messages.slice(0, -1));
        const client = this.#contextClient;
        if (!client && hasContextRefs(rawHistory, turn.contextSnapshot)) {
            throw new Error("Coach context resolver is unavailable");
        }
        const compiled = client
            ? await compileContextFrames(client, rawHistory, turn.contextSnapshot)
            : { history: rawHistory, systemContext: "", renderedContext: "", contextImages: [] };

        const tools = client ? coachToolsForScope(turn.contextSnapshot.scope) : [];
        const stream = await adapter.stream({
            requestId: randomUUID(),
            conversationId: turn.conversationId,
            model: model.reference,
            message: turn.message,
            ...(turn.images ? { images: turn.images } : {}),
            policy: turn.contextSnapshot.policy,
            systemContext: compiled.systemContext,
            renderedContext: compiled.renderedContext,
            contextImages: compiled.contextImages,
            history: compiled.history,
            tools: tools.length > 0 ? tools : undefined,
            executeTool:
                client && tools.length > 0 ? createCoachToolExecutor(client, turn.contextSnapshot.scope) : undefined,
            debug: settings.debugMode,
            signal: turn.controller.signal,
        });

        const accumulator = createTurnAccumulator(model.reference);
        const saveTurn = async (cancelled: boolean) => {
            if (!this.historyEnabled || !turn.conversationId || turn.generation !== this.#generation) {
                return;
            }
            const summary = accumulator.snapshot();
            try {
                await api.persistTurn(
                    {
                        conversationId: turn.conversationId,
                        userMessageId: turn.userMessageId,
                        contextSnapshot: turn.contextSnapshot,
                        thread: turn.thread,
                        message: turn.message,
                        assistant: {
                            id: summary.messageId || undefined,
                            text: summary.text,
                            model: model.reference,
                            providerId: turn.credential.id,
                            status: cancelled ? "cancelled" : accumulator.finalStatus(),
                            usage: summary.usage,
                            ...(cancelled ? {} : { finishReason: summary.finishReason, error: summary.error }),
                        },
                    },
                    (winner) => this.#adoptWinner(winner, turn.generation),
                );
            } catch {
                // History is best-effort; a failed write must never surface as a failed answer.
            }
        };

        try {
            const completed = await this.#consumeEventStream(stream, turn.generation, (event) => {
                accumulator.record(event);
            });
            if (!completed) return;
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") {
                await saveTurn(true);
            }
            throw error;
        }

        await saveTurn(false);
    }

    /**
     * Reads normalized events from either a direct BYOK provider or the NDJSON
     * decoder over `/api/ai/chat`. Returns false if superseded by a newer generation.
     */
    async #consumeEventStream(
        stream: ReadableStream<NormalizedAIEvent>,
        generation: number,
        onEvent?: (event: NormalizedAIEvent) => void,
    ): Promise<boolean> {
        const reader = stream.getReader();
        try {
            for (;;) {
                const { done, value: event } = await reader.read();
                if (done) return true;
                if (generation !== this.#generation) {
                    await reader.cancel().catch(() => {});
                    return false;
                }
                onEvent?.(event);
                this.#applyEvent(event, generation);
            }
        } finally {
            reader.releaseLock();
        }
    }

    #applyEvent(event: NormalizedAIEvent, generation: number): void {
        if (generation !== this.#generation) return;
        const effects = applyStreamEvent(this.messages, event);
        if (effects.requestSnapshot) {
            this.lastRequestSnapshot = effects.requestSnapshot;
            this.lastRequestSnapshotSource = "captured";
        }
        if (effects.error) this.error = effects.error;
        if (effects.liveAnnouncement) this.liveAnnouncement = effects.liveAnnouncement;
    }

    // ── Thread tiers & work-anchor lifecycle ──────────────────────────────────

    async openWorkThread(anchor: WorkAnchor, state: Pick<WorkAnchorState, "submitted" | "skipped">): Promise<void> {
        const rejoining = sameAnchor(this.workAnchor, anchor);
        this.workAnchor = anchor;
        this.resumePrompt = null;
        if (rejoining) return;

        // Leave behind any other thread on screen before looking up this sitting.
        if ((this.conversationId || this.messages.length > 0) && !this.streaming) {
            this.newConversation({ preserveAnchor: true });
        }
        if (this.messages.length === 0 && !this.conversationId) this.tier = "work";

        const generation = this.#generation;
        try {
            if (!this.initialized) await this.initialize();
            if (generation !== this.#generation || !sameAnchor(this.workAnchor, anchor)) return;
            if (!this.persisted) return;

            const existing = await api.fetchWorkThread(anchor);
            if (generation !== this.#generation || !sameAnchor(this.workAnchor, anchor)) return;

            // Student started typing before the lookup finished: retire the old anchor
            // holder so their fresh thread does not collide with it on 409 adoption.
            if (this.messages.length > 0 || this.streaming) {
                if (existing) await this.#retireThread(existing.id);
                return;
            }
            if (!existing) return;

            const decision = evaluateWorkThreadOffer(existing, state);
            if (decision.action === "offer") {
                this.resumePrompt = decision.offer;
            } else {
                await this.#retireThread(decision.conversationId);
            }
        } catch {
            // The lookup is an offer, never a blocker.
        }
    }

    async resumeWorkThread(): Promise<void> {
        const offered = this.resumePrompt;
        if (!offered) return;
        this.resumePrompt = null;
        await this.selectConversation(offered.id);
    }

    async startNewWorkThread(): Promise<void> {
        const offered = this.resumePrompt;
        this.resumePrompt = null;
        this.newConversation({ preserveAnchor: true });
        if (offered) await this.#retireThread(offered.id);
    }

    async releaseWorkAnchor(state: Pick<WorkAnchorState, "submitted" | "skipped">): Promise<void> {
        if (!this.workAnchor) return;
        const conversationId = this.conversationId;
        const retirable = workRetirable({ ...state, leftAnchor: true, idleMs: 0 });
        this.workAnchor = null;
        this.resumePrompt = null;
        this.newConversation({ preserveAnchor: false });
        if (retirable && conversationId && this.historyEnabled) {
            await this.#retireThread(conversationId);
        }
    }

    recordWorkConclusion(submission: Promise<number | null>, problemId: number): void {
        if (this.workAnchor?.problemId !== problemId || !this.conversationId) return;
        const conversationId = this.conversationId;
        void submission.then(async (submissionId) => {
            if (submissionId == null) return;
            try {
                await api.concludeConversation(conversationId, submissionId);
            } catch {
                // Reverse lookup is best-effort and must never surface as a failed grade.
            }
        });
    }

    // ── History & preferences ─────────────────────────────────────────────────

    async ensureConversations(problemId?: number | null): Promise<void> {
        await this.#history.ensure(this.historyEnabled, problemId);
    }

    async openConversationList(problemId?: number | null): Promise<void> {
        await this.#history.open(this.historyEnabled, problemId);
    }

    closeConversationList(): void {
        this.#history.close();
    }

    async loadMoreConversations(problemId?: number | null): Promise<void> {
        await this.#history.loadMore(problemId);
    }

    async retryConversationList(problemId?: number | null): Promise<void> {
        await this.#history.retry(problemId);
    }

    async selectConversation(id: string): Promise<void> {
        if (this.streaming) return;
        if (id === this.conversationId) {
            this.#history.close();
            return;
        }
        this.loadingConversationId = id;
        this.#history.error = null;
        this.#history.problemError = null;
        const generation = this.#invalidateActiveRequest();
        try {
            const conversation = await api.fetchConversation(id);
            if (generation !== this.#generation) return;
            this.conversationId = conversation.id;
            this.messages = conversation.messages;
            this.draftImages = [];
            this.#lastImages = [];
            this.lastRequestSnapshot = null;
            this.lastRequestSnapshotSource = null;
            this.error = null;
            this.detachedContextIds = [];
            this.#history.close();
            this.tier = conversation.kind;
            this.workAnchor = conversation.anchor ?? null;
            this.#reopenedProblem =
                conversation.kind === "work" && conversation.anchor
                    ? { id: conversation.anchor.problemId, label: conversation.title }
                    : null;
            this.resumePrompt = null;
            await this.reconstructLatestRequest();
        } catch (error) {
            if (generation !== this.#generation) return;
            const normalized = api.normalizeCoachError(error, "conversation_not_found");
            if (this.#history.scopedProblemId != null) this.#history.problemError = normalized;
            else this.#history.error = normalized;
        } finally {
            if (this.loadingConversationId === id) this.loadingConversationId = undefined;
        }
    }

    async archiveConversation(id: string): Promise<void> {
        if (this.streaming) return;
        const archived = await this.#history.archive(id);
        if (archived && this.conversationId === id) this.newConversation();
    }

    async setHistoryEnabled(enabled: boolean): Promise<void> {
        await api.patchPreferences({ historyEnabled: enabled });
        if (this.bootstrap) this.bootstrap.historyEnabled = enabled;
    }

    async reconstructLatestRequest(): Promise<void> {
        if (this.lastRequestSnapshot || this.messages.length === 0) return;
        const generation = this.#generation;
        if (this.#reconstructingRequest?.generation === generation) {
            return this.#reconstructingRequest.promise;
        }

        const pending = (async () => {
            try {
                const snapshot = await reconstructProviderRequest({
                    client: this.#contextClient,
                    messages: this.messages,
                    conversationId: this.conversationId,
                    selectedModel: this.selectedModel,
                });
                if (!snapshot || generation !== this.#generation || this.lastRequestSnapshot) {
                    return;
                }
                this.lastRequestSnapshot = snapshot;
                this.lastRequestSnapshotSource = "reconstructed";
            } catch {
                // Debug reconstruction is best-effort and must not make history unreadable.
            }
        })();

        this.#reconstructingRequest = { generation, promise: pending };
        try {
            await pending;
        } finally {
            if (this.#reconstructingRequest?.promise === pending) {
                this.#reconstructingRequest = null;
            }
        }
    }

    // ── Private helpers ───────────────────────────────────────────────────────

    #credentialForSelection(): AIConnectionCredential | undefined {
        const credentials = aiCredentials.wireConnections;
        if (credentials.length === 0) return undefined;
        const providerId =
            this.selectedModel === "auto"
                ? resolveModel("auto", this.models).providerId
                : this.selectedModel.slice(0, this.selectedModel.indexOf(":"));
        return credentials.find((credential) => credential.id === providerId);
    }

    #ensureConversationId(): string | undefined {
        if (!this.persisted) return undefined;
        this.conversationId ??= randomUUID();
        return this.conversationId;
    }

    #threadIdentity(): AIThreadIdentity {
        const kind = this.tier;
        return kind === "work" && this.workAnchor ? { kind, anchor: this.workAnchor } : { kind };
    }

    #adoptWinner(winnerId: string, generation: number): boolean {
        if (generation !== this.#generation) return false;
        this.conversationId = winnerId;
        return true;
    }

    async #retireThread(conversationId: string): Promise<void> {
        try {
            await api.retireConversation(conversationId);
        } catch {
            // Best-effort: a thread left live is offered once more and retired then.
        }
    }

    #invalidateActiveRequest(): number {
        this.#abortController?.abort();
        this.#abortController = null;
        this.streaming = false;
        this.#generation += 1;
        return this.#generation;
    }

    #ephemeralHistory(): AIEphemeralMessage[] | undefined {
        if (this.persisted) return undefined;
        const history = boundEphemeralHistory(this.messages);
        return history.length > 0 ? history : undefined;
    }
}

export const coach = new CoachStore();
coachShell.attachRuntime(coach);
