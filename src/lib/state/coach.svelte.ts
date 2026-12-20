import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import { catalogFor, mergeModelCatalog, type AIModelCatalog } from "#lib/ai/catalog.js";
import * as api from "#lib/ai/client.js";
import {
    boundCoachHistory,
    boundEphemeralHistory,
    flushableTranscript,
} from "#lib/ai/conversations.js";
import {
    activeContextDescriptors,
    activeContextSnapshot,
    activeQuickActions,
    removeContextLayer,
    upsertContextLayer,
} from "#lib/ai/context/registry.js";
import { compileContextFrames, hasContextRefs, scopeKey } from "#lib/ai/context/resolve.js";
import { clientProviderById, clientProviderRegistry } from "#lib/ai/providers/client-registry.js";
import { reconstructProviderRequest } from "#lib/ai/request-snapshot.js";
import { resolveModel } from "#lib/ai/router.js";
import { sameAnchor, type WorkAnchor } from "#lib/ai/session/anchor.js";
import {
    evaluateWorkThreadOffer,
    workRetirable,
    type WorkAnchorState,
} from "#lib/ai/session/lifecycle.js";
import {
    promoteTier,
    threadKindFor,
    tierForPresentation,
    tierPersists,
    type CoachPresentation,
    type CoachTier,
} from "#lib/ai/session/tier.js";
import { applyStreamEvent, createTurnAccumulator } from "#lib/ai/stream-events.js";
import type {
    AIBootstrap,
    AIChatRequestBody,
    AIConnectionCredential,
    AIEphemeralMessage,
    AIErrorPart,
    AIModelReference,
    AIRequestSnapshot,
    AIThreadIdentity,
    CoachContextLayer,
    CoachResumeOffer,
    ContextSnapshot,
    ConversationSummary,
    NormalizedAIEvent,
    NormalizedAIMessage,
    ScopeRef,
} from "#lib/ai/types.js";
import { acknowledgeCoachSend } from "#lib/onboarding/acknowledge.js";
import { randomUUID } from "#lib/uuid.js";
import { aiCredentials } from "./ai-credentials.svelte";
import { CoachHistoryState } from "./coach-history.svelte";
import { coachShell } from "./coach-shell.svelte";
import { settings } from "./settings.svelte";
import { utilityPanel } from "./utility-panel.svelte";

interface InlineCoachTarget {
    isActive: () => boolean;
    open: () => void;
    focusComposer: () => void;
    /** Defaults to the trainer's `inline`; `/coach` passes `page` so escalation stays `assist`. */
    presentation?: CoachPresentation;
}

/**
 * Global Coach UI and session orchestrator.
 *
 * Transport, event reduction, history pagination, context compilation, and
 * lifecycle rules live in dedicated modules (`#lib/ai/client`, `stream-events`,
 * `coach-history.svelte`, `context/resolve`, `session/*`); this store coordinates
 * reactive surface state, generation guards, and turn orchestration.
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
    tier = $state<CoachTier>("one-shot");
    workAnchor = $state<WorkAnchor | null>(null);
    resumePrompt = $state<CoachResumeOffer | null>(null);
    draft = $state("");
    streaming = $state(false);
    error = $state<AIErrorPart | null>(null);
    liveAnnouncement = $state("");

    // Surface & context state
    contextLayers = $state<CoachContextLayer[]>([]);
    detachedContextIds = $state<string[]>([]);
    get quickAskOpen(): boolean {
        return coachShell.quickAskOpen;
    }
    set quickAskOpen(value: boolean) {
        coachShell.quickAskOpen = value;
    }
    loadingConversationId = $state<string | undefined>(undefined);

    // Debug inspector state (runtime-only, never persisted)
    lastRequestSnapshot = $state.raw<AIRequestSnapshot | null>(null);
    lastRequestSnapshotSource = $state<"captured" | "reconstructed" | null>(null);

    #selectedModel = $state<AIModelReference>("auto");
    #threadScope = $state.raw<ScopeRef[]>([]);
    #history = new CoachHistoryState();

    #quickAskInvoker: HTMLElement | null = null;
    #inlineTarget: InlineCoachTarget | null = null;
    #abortController: AbortController | null = null;
    #initializing: Promise<void> | null = null;
    #enableGate: PromiseWithResolvers<void> | null = null;
    #lastPrompt = "";
    #contextClient: SupabaseClient<Database> | null = null;
    #reconstructingRequest: { generation: number; promise: Promise<void> } | null = null;
    #pendingFlush = false;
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

    // ── Derived state ─────────────────────────────────────────────────────────

    get activeContexts() {
        return activeContextDescriptors(this.contextLayers, new Set(this.detachedContextIds));
    }

    get activeContextSnapshot(): ContextSnapshot {
        return activeContextSnapshot(this.contextLayers, new Set(this.detachedContextIds));
    }

    get quickActions() {
        return activeQuickActions(this.contextLayers);
    }

    get models() {
        return this.bootstrap?.models ?? [];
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
        return !this.bootstrap?.connections.some(
            (connection) => connection.connectionState === "connected",
        );
    }

    get blockingMessage(): string | undefined {
        return this.bootstrap?.connections.find(
            (connection) => connection.connectionState !== "connected",
        )?.blockingMessage;
    }

    get historyEnabled(): boolean {
        return this.bootstrap?.historyEnabled ?? false;
    }

    get persisted(): boolean {
        return this.historyEnabled && tierPersists(this.tier);
    }

    /** At most one transcript surface is visible; the panel hides the quick-ask. */
    get quickAskVisible(): boolean {
        return this.quickAskOpen && utilityPanel.activeView === null;
    }

    get inlineTargetAvailable(): boolean {
        return this.#inlineTarget !== null;
    }

    /** Whether an in-memory one-shot belongs to a scope the student has since left. */
    get oneShotStale(): boolean {
        if (tierPersists(this.tier) || this.messages.length === 0) return false;
        return scopeKey(this.activeContextSnapshot.scope) !== scopeKey(this.#threadScope);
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

    async #loadBootstrap(): Promise<void> {
        this.loading = true;
        this.error = null;
        try {
            const [server, clientCatalog] = await Promise.all([
                api.fetchBootstrap(),
                this.#clientCatalog(),
            ]);
            const merged = mergeModelCatalog(
                { providers: server.connections, models: server.models },
                clientCatalog,
            );
            this.bootstrap = {
                ...server,
                connections: merged.providers,
                models: merged.models,
            };
            // Direct field write avoids echoing the server's saved preference back.
            this.#selectedModel = server.defaultModel;
            this.initialized = true;
        } catch (error) {
            this.error = api.normalizeCoachError(error, "bootstrap_unavailable");
        } finally {
            this.loading = false;
        }
    }

    // ── Surface & presentation controls ───────────────────────────────────────

    openQuickAsk(invoker?: HTMLElement | null): void {
        if (!this.enabled) return;
        this.#quickAskInvoker =
            invoker ??
            (typeof document === "undefined"
                ? null
                : (document.activeElement as HTMLElement | null));
        this.quickAskOpen = true;
        void this.initialize();
    }

    closeQuickAsk(restoreFocus = true): void {
        if (!this.quickAskOpen) return;
        this.quickAskOpen = false;
        const target = this.#quickAskInvoker;
        this.#quickAskInvoker = null;
        if (restoreFocus && target) queueMicrotask(() => target.focus());
    }

    toggleQuickAsk(invoker?: HTMLElement | null): void {
        if (this.#inlineTarget?.isActive()) {
            this.closeQuickAsk(false);
            queueMicrotask(() => this.#inlineTarget?.focusComposer());
            return;
        }
        if (this.quickAskOpen) {
            this.closeQuickAsk();
            return;
        }
        if (utilityPanel.activeView === "coach") {
            utilityPanel.close();
            return;
        }
        if (utilityPanel.activeView) utilityPanel.close(false);
        this.openQuickAsk(invoker);
    }

    registerInlineTarget(target: InlineCoachTarget): () => void {
        this.#inlineTarget = target;
        return () => {
            if (this.#inlineTarget === target) this.#inlineTarget = null;
        };
    }

    continueInInline(): boolean {
        const target = this.#inlineTarget;
        if (!target) return false;
        this.closeQuickAsk(false);
        if (utilityPanel.activeView === "coach") utilityPanel.close(false);
        target.open();
        this.present(target.presentation ?? "inline");
        queueMicrotask(() => target.focusComposer());
        return true;
    }

    escalateToPanel(): boolean {
        const opened = utilityPanel.open("coach", this.#quickAskInvoker);
        if (opened) {
            this.quickAskOpen = false;
            this.#quickAskInvoker = null;
            this.present("panel");
        }
        return opened;
    }

    async escalateToHistory(): Promise<void> {
        if (!this.escalateToPanel()) return;
        await this.openConversationList();
    }

    present(presentation: CoachPresentation): void {
        this.#promote(tierForPresentation(presentation));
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

    // ── Messaging & streaming ─────────────────────────────────────────────────

    async send(prompt = this.draft): Promise<void> {
        const message = prompt.trim();
        if (!message || this.streaming) return;
        if (!this.initialized) await this.initialize();
        if (!this.bootstrap || this.connectionBlocked) {
            this.draft = message;
            this.error = {
                type: "error",
                code: "connection_unavailable",
                message:
                    this.blockingMessage ??
                    "No AI connection is configured. Add one in Settings to get started.",
                retryable: true,
            };
            return;
        }

        const contextSnapshot = this.activeContextSnapshot;
        this.#bindTurnScope(contextSnapshot);

        this.#lastPrompt = message;
        this.draft = "";
        this.error = null;
        this.streaming = true;
        this.liveAnnouncement = "Coach started responding";
        acknowledgeCoachSend();

        const ephemeralHistory = this.#ephemeralHistory();
        const userMessageId = randomUUID();
        this.messages.push({
            id: userMessageId,
            role: "user",
            parts: [{ type: "text", text: message }],
            status: "complete",
            createdAt: new Date().toISOString(),
            contextSnapshot,
        });

        // Capture turn identity before the first await so mid-stream clears or
        // conversation switches cannot divert persistence to the wrong thread.
        const generation = this.#generation;
        const conversationId = this.#ensureConversationId();
        const thread = this.#threadIdentity();
        const controller = new AbortController();
        this.#abortController = controller;

        try {
            const credential = this.#credentialForSelection();
            if (credential) {
                await this.#sendDirect({
                    message,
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
                    contextSnapshot,
                    thread,
                    ...(settings.debugMode ? { debug: true } : {}),
                    persist: conversationId !== undefined,
                    ephemeralHistory,
                };
                const stream = await api.openChatStream(
                    body,
                    controller.signal,
                    (winner) => this.#adoptWinner(winner, generation),
                );
                await this.#consumeEventStream(stream, generation);
            }
            if (generation === this.#generation) {
                this.#history.upsertSummary(
                    this.conversationId,
                    message,
                    this.messages,
                    this.historyEnabled,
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
                if (this.#pendingFlush) {
                    this.#pendingFlush = false;
                    if (this.conversationId) {
                        void this.#flushTranscript(this.conversationId, generation);
                    }
                }
            }
            if (this.#abortController === controller) this.#abortController = null;
        }
    }

    stop(): void {
        this.#abortController?.abort();
    }

    async retry(): Promise<void> {
        if (this.#lastPrompt) await this.send(this.#lastPrompt);
    }

    newConversation(): void {
        this.#invalidateActiveRequest();
        this.conversationId = undefined;
        this.messages = [];
        this.lastRequestSnapshot = null;
        this.lastRequestSnapshotSource = null;
        this.error = null;
        this.detachedContextIds = [];
        this.#history.close();
        this.resumePrompt = null;
        this.#pendingFlush = false;
        this.#threadScope = [];
    }

    async #sendDirect(turn: {
        message: string;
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
            : { history: rawHistory, systemContext: "", renderedContext: "" };

        const stream = await adapter.stream({
            requestId: randomUUID(),
            conversationId: turn.conversationId,
            model: model.reference,
            message: turn.message,
            policy: turn.contextSnapshot.policy,
            systemContext: compiled.systemContext,
            renderedContext: compiled.renderedContext,
            history: compiled.history,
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
                            ...(cancelled
                                ? {}
                                : { finishReason: summary.finishReason, error: summary.error }),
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

    async openWorkThread(
        anchor: WorkAnchor,
        state: Pick<WorkAnchorState, "submitted" | "skipped">,
    ): Promise<void> {
        const rejoining = sameAnchor(this.workAnchor, anchor);
        this.workAnchor = anchor;
        this.resumePrompt = null;

        // Discard an unrelated one-shot so it is neither filed into this sitting
        // nor allowed to suppress the resume lookup below.
        if (
            !tierPersists(this.tier) &&
            this.messages.length > 0 &&
            !this.streaming &&
            !this.#threadCovers(anchor.problemId)
        ) {
            this.newConversation();
        }

        const flushed = this.#promote("work");
        if (rejoining || flushed) return;

        // Leave behind any other persisted thread on screen before looking up this sitting.
        if (this.conversationId && !this.streaming) this.newConversation();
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
        this.newConversation();
        if (offered) await this.#retireThread(offered.id);
    }

    async releaseWorkAnchor(
        state: Pick<WorkAnchorState, "submitted" | "skipped">,
    ): Promise<void> {
        if (!this.workAnchor) return;
        const conversationId = this.conversationId;
        const retirable = workRetirable({ ...state, leftAnchor: true, idleMs: 0 });
        this.workAnchor = null;
        this.resumePrompt = null;
        this.newConversation();
        this.tier = utilityPanel.activeView === "coach" ? "assist" : "one-shot";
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

    async ensureConversations(): Promise<void> {
        await this.#history.ensure(this.historyEnabled);
    }

    async openConversationList(): Promise<void> {
        await this.#history.open(this.historyEnabled);
    }

    closeConversationList(): void {
        this.#history.close();
    }

    async loadMoreConversations(): Promise<void> {
        await this.#history.loadMore();
    }

    async retryConversationList(): Promise<void> {
        await this.#history.retry();
    }

    async selectConversation(id: string): Promise<void> {
        if (this.streaming) return;
        if (id === this.conversationId) {
            this.#history.close();
            return;
        }
        this.loadingConversationId = id;
        this.#history.error = null;
        const generation = this.#invalidateActiveRequest();
        try {
            const conversation = await api.fetchConversation(id);
            if (generation !== this.#generation) return;
            this.conversationId = conversation.id;
            this.messages = conversation.messages;
            this.lastRequestSnapshot = null;
            this.lastRequestSnapshotSource = null;
            this.error = null;
            this.detachedContextIds = [];
            this.#history.close();
            this.tier = conversation.kind;
            this.workAnchor = conversation.anchor ?? null;
            this.resumePrompt = null;
            this.#pendingFlush = false;
            await this.reconstructLatestRequest();
        } catch (error) {
            if (generation !== this.#generation) return;
            this.#history.error = api.normalizeCoachError(error, "conversation_not_found");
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

    #bindTurnScope(snapshot: ContextSnapshot): void {
        const changed = scopeKey(snapshot.scope) !== scopeKey(this.#threadScope);
        if (!tierPersists(this.tier) && changed && this.messages.length > 0) {
            this.newConversation();
        }
        this.#threadScope = snapshot.scope;
    }

    #threadCovers(problemId: number): boolean {
        return this.#threadScope.some((ref) => ref.kind === "problem" && ref.id === problemId);
    }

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

    #threadIdentity(): AIThreadIdentity | undefined {
        const kind = threadKindFor(this.tier);
        if (!kind) return undefined;
        return kind === "work" && this.workAnchor ? { kind, anchor: this.workAnchor } : { kind };
    }

    #promote(target: CoachTier): boolean {
        const wasEphemeral = !tierPersists(this.tier);
        if (wasEphemeral && !this.streaming && this.oneShotStale) this.newConversation();
        this.tier = promoteTier(this.tier, target);
        if (!wasEphemeral || !this.persisted || this.messages.length === 0) return false;
        const conversationId = this.#ensureConversationId();
        if (!conversationId) return false;
        if (this.streaming) {
            this.#pendingFlush = true;
            return true;
        }
        void this.#flushTranscript(conversationId, this.#generation);
        return true;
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

    async #flushTranscript(conversationId: string, generation: number): Promise<void> {
        if (generation !== this.#generation) return;
        const messages = flushableTranscript(this.messages);
        if (messages.length === 0) return;
        try {
            await api.flushTranscript(
                { conversationId, thread: this.#threadIdentity(), messages },
                (winner) => this.#adoptWinner(winner, generation),
            );
        } catch {
            // History is best-effort; a failed flush must never surface to the user.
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
