import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";
import type { ContextSnapshot, FactRef, FactWarning, ProblemAnswerContext, ResolvedFact, ScopeRef } from "./facts";
import type { NormalizedAIMessage } from "../types";
import { hasComparableAnswer, resolveResponseKind } from "#lib/problem-response.js";
import { boundCoachHistory } from "../conversations";
import {
    joinContextSections,
    MAX_CONTEXT_CHARS,
    MAX_FACT_CHARS,
    renderFactSections,
    SECTION_SEPARATOR,
} from "./render";
import { NOTICE } from "../prompt";

type Supabase = SupabaseClient<Database>;
type ProblemAnswerFields = Pick<
    Database["public"]["Tables"]["problems"]["Row"],
    "response_kind" | "answer_status" | "choices" | "answer_index"
>;

export const HISTORY_CONTEXT_MAX_CHARS = MAX_CONTEXT_CHARS;

const missing = (what: string): FactWarning => ({
    code: "missing",
    message: NOTICE.unavailable(what),
});

/** A resolver outage is retryable and must never masquerade as a deleted fact. */
export class AIContextResolutionError extends Error {
    readonly code = "context_resolution_failed";

    constructor(readonly fact: string) {
        super(`Coach could not load ${fact} context. Please retry.`);
        this.name = "AIContextResolutionError";
    }
}

async function contextData<T>(fact: string, query: PromiseLike<{ data: T; error: unknown }>): Promise<T> {
    try {
        const { data, error } = await query;
        if (error) throw new AIContextResolutionError(fact);
        return data;
    } catch (error) {
        if (error instanceof AIContextResolutionError) throw error;
        throw new AIContextResolutionError(fact);
    }
}

function problemAnswerContext(row: ProblemAnswerFields): ProblemAnswerContext {
    const kind = resolveResponseKind(row);
    const [first, second, ...rest] = row.choices ?? [];
    const comparable = hasComparableAnswer({
        ...row,
        answer_status: row.answer_status ?? "known",
    });

    if (kind === "mcq" && first != null && second != null) {
        return {
            kind: "multiple-choice",
            options: [first, second, ...rest],
            correctIndex: comparable ? row.answer_index : null,
        };
    }
    if (
        (kind === "short_answer" || kind === "estimation") &&
        row.choices?.length === 1 &&
        first?.trim() &&
        comparable
    ) {
        return { kind: "short-value", value: first };
    }
    return { kind: "statement-only" };
}

type ProblemRow = Pick<
    Database["public"]["Tables"]["problems"]["Row"],
    "id" | "statement" | "choices" | "answer_index" | "response_kind" | "answer_status"
>;
type TestRow = { id: number; name: string; series: { name: string } | null };
type SeriesRow = Pick<Database["public"]["Tables"]["series"]["Row"], "id" | "name">;

/** Resolves durable refs; missing rows degrade, while query failures remain retryable. */
export async function resolveFacts(supabase: Supabase, refs: FactRef[]): Promise<ResolvedFact[]> {
    if (refs.length === 0) return [];

    const problemIds: number[] = [];
    const testIds: number[] = [];
    const seriesIds: number[] = [];
    const seenProblems = new Set<number>();
    const seenTests = new Set<number>();
    const seenSeries = new Set<number>();

    for (const ref of refs) {
        if (ref.kind === "problem" && !seenProblems.has(ref.id)) {
            seenProblems.add(ref.id);
            problemIds.push(ref.id);
        } else if (ref.kind === "test" && !seenTests.has(ref.id)) {
            seenTests.add(ref.id);
            testIds.push(ref.id);
        } else if (ref.kind === "series" && !seenSeries.has(ref.id)) {
            seenSeries.add(ref.id);
            seriesIds.push(ref.id);
        }
    }

    const [problemRows, testRows, seriesRows] = await Promise.all([
        problemIds.length > 0
            ? contextData(
                  "the problem",
                  supabase
                      .from("problems")
                      .select("id, statement, choices, answer_index, response_kind, answer_status")
                      .in("id", problemIds),
              )
            : Promise.resolve<ProblemRow[]>([]),
        testIds.length > 0
            ? contextData(
                  "the test",
                  supabase.from("tests").select("id, name, series(name)").in("id", testIds),
              )
            : Promise.resolve<TestRow[]>([]),
        seriesIds.length > 0
            ? contextData("the series", supabase.from("series").select("id, name").in("id", seriesIds))
            : Promise.resolve<SeriesRow[]>([]),
    ]);

    const problemsById = new Map<number, ProblemRow>(((problemRows as ProblemRow[] | null) ?? []).map((row) => [row.id, row]));
    const testsById = new Map<number, TestRow>(((testRows as unknown as TestRow[] | null) ?? []).map((row) => [row.id, row]));
    const seriesById = new Map<number, SeriesRow>(((seriesRows as SeriesRow[] | null) ?? []).map((row) => [row.id, row]));

    return refs.map((ref): ResolvedFact => {
        if (ref.kind === "selection") return ref;
        if (ref.kind === "problem") {
            const data = problemsById.get(ref.id);
            if (!data) {
                return {
                    kind: "problem",
                    id: ref.id,
                    statement: NOTICE.problemUnavailable,
                    answer: { kind: "statement-only" },
                    warnings: [missing(`Problem ${ref.id}`)],
                };
            }
            return {
                kind: "problem",
                id: data.id,
                statement: data.statement ?? NOTICE.statementUnavailable,
                answer: problemAnswerContext(data),
                warnings: [],
            };
        }
        if (ref.kind === "test") {
            const row = testsById.get(ref.id);
            return row
                ? { kind: "test", id: row.id, name: row.name, series: row.series?.name ?? null, warnings: [] }
                : {
                      kind: "test",
                      id: ref.id,
                      name: NOTICE.unavailableTest,
                      series: null,
                      warnings: [missing(`Test ${ref.id}`)],
                  };
        }
        if (ref.kind === "series") {
            const data = seriesById.get(ref.id);
            return data
                ? { kind: "series", id: data.id, name: data.name, warnings: [] }
                : {
                      kind: "series",
                      id: ref.id,
                      name: NOTICE.unavailableSeries,
                      warnings: [missing(`Series ${ref.id}`)],
                  };
        }

        return ref;
    });
}

/** Stable provenance key for a set of scope refs, independent of rendered prose. */
export function scopeKey(refs: ScopeRef[]): string {
    return refs
        .map((ref) => `${ref.kind}:${ref.id}`)
        .sort()
        .join("|");
}

/** Whether compiling these snapshots requires querying the database. */
export function hasContextRefs(history: readonly NormalizedAIMessage[], current: ContextSnapshot): boolean {
    const hasRefs = (snapshot?: ContextSnapshot) =>
        Boolean(snapshot && (snapshot.scope.length > 0 || snapshot.attachments.length > 0));
    return hasRefs(current) || history.some((item) => hasRefs(item.contextSnapshot));
}

export interface CompiledContext {
    /** Active scope (problem/test/series) to include in the system prompt. */
    systemContext: string;
    /** Turn-local attachments (e.g. selected text) for the current user message. */
    renderedContext: string;
    /** Bounded history with turn-local attachments and any superseded earlier scopes. */
    history: NormalizedAIMessage[];
}

/**
 * Resolves and budgets context for a turn:
 * - Active scope (`current.scope`) goes into `systemContext` so the model always sees the
 *   current problem in the system message and user turns stay pure student prose.
 * - Turn-local attachments (`selection`) stay on their owning user turn.
 * - Earlier scopes from a different problem in a multi-problem thread stay on the turn
 *   where they first appeared, sharing whatever character budget remains.
 * - The live request policy governs every fact so entering `test-locked` strips answer
 *   keys across the entire request.
 */
export async function compileContextFrames(
    supabase: Supabase,
    messages: NormalizedAIMessage[],
    current: ContextSnapshot,
): Promise<CompiledContext> {
    const bounded = boundCoachHistory(messages);
    const policy = current.policy;

    const sectionCache = new Map<string, Promise<string[]>>();
    const renderCached = (cacheKey: string, refs: FactRef[]): Promise<string[]> => {
        if (refs.length === 0) return Promise.resolve([]);
        let pending = sectionCache.get(cacheKey);
        if (!pending) {
            pending = resolveFacts(supabase, refs).then((facts) => renderFactSections(facts, policy));
            sectionCache.set(cacheKey, pending);
        }
        return pending;
    };
    const renderScope = (snapshot: ContextSnapshot) =>
        renderCached(`scope:${scopeKey(snapshot.scope)}`, snapshot.scope);
    const renderAttachments = (snapshot: ContextSnapshot) =>
        renderCached(`att:${JSON.stringify(snapshot.attachments)}`, snapshot.attachments);

    const userTurns = bounded.flatMap((message, index) =>
        message.role === "user" && message.contextSnapshot ? [{ index, snapshot: message.contextSnapshot }] : [],
    );

    const currentKey = scopeKey(current.scope);

    // Resolve the active scope and all turn-local attachments in parallel.
    const [activeScopeSections, currentAttachmentSections, historicalAttachments] = await Promise.all([
        renderScope(current),
        renderAttachments(current),
        Promise.all(
            userTurns.map(async (turn) => ({
                index: turn.index,
                sections: await renderAttachments(turn.snapshot),
            })),
        ),
    ]);

    const systemContext = joinContextSections(activeScopeSections, MAX_FACT_CHARS);
    let remaining = Math.max(0, HISTORY_CONTEXT_MAX_CHARS - systemContext.length);

    // Current-turn selection gets priority after active scope.
    const renderedContext =
        currentAttachmentSections.length > 0 && remaining > 0
            ? joinContextSections(currentAttachmentSections, remaining)
            : "";
    remaining = Math.max(0, remaining - renderedContext.length);

    // Historical turn-local attachments, newest first.
    const historySections = new Map<number, string[]>();
    for (let i = historicalAttachments.length - 1; i >= 0; i -= 1) {
        const entry = historicalAttachments[i];
        if (entry.sections.length === 0 || remaining <= 0) continue;
        const fitted = joinContextSections(entry.sections, remaining);
        if (!fitted) continue;
        historySections.set(entry.index, [fitted]);
        remaining = Math.max(0, remaining - fitted.length);
    }

    // Superseded scopes (only when a thread switched from a different problem/test), newest first.
    const superseded: { index: number; snapshot: ContextSnapshot }[] = [];
    let prevKey = "";
    for (const turn of userTurns) {
        const key = scopeKey(turn.snapshot.scope);
        if (key && key !== prevKey && key !== currentKey) {
            superseded.push(turn);
        }
        prevKey = key;
    }

    for (let i = superseded.length - 1; i >= 0; i -= 1) {
        const candidate = superseded[i];
        const existing = historySections.get(candidate.index) ?? [];
        const overhead = existing.length > 0 ? SECTION_SEPARATOR.length : 0;
        if (remaining <= overhead + 64) continue;
        const sections = await renderScope(candidate.snapshot);
        const fitted = joinContextSections(sections, remaining - overhead);
        if (!fitted) continue;
        historySections.set(candidate.index, [fitted, ...existing]);
        remaining = Math.max(0, remaining - fitted.length - overhead);
    }

    return {
        systemContext,
        renderedContext,
        history: bounded.map((message, index) => {
            const sections = historySections.get(index) ?? [];
            return {
                ...message,
                renderedContext: sections.length > 0 ? sections.join(SECTION_SEPARATOR) : undefined,
            };
        }),
    };
}
