/**
 * Pure domain helpers for structured test context blocks (Track 2A — Power
 * Rounds and shared-preamble papers) and multi-problem linked bundles
 * (Track 2B — Relays, Cyclic Guts triplets, Shared-Context sets).
 *
 * Pure module: no Svelte, no Supabase.
 */

import { hasComparableAnswer } from "#lib/problem-response.js";
import { isMultipleChoice } from "#lib/utils.js";

/**
 * Exact contract shared byte-for-byte with `math-catalog` and stored in
 * `public.tests.context_blocks` (JSONB array or NULL).
 */
export type TestContextBlock = {
    key: string;
    title: string | null;
    body: string;
    applies_from_n: number;
    applies_to_n: number | null;
    bundle_key: string | null;
};

export type ActiveContextBlocks = {
    allActive: TestContextBlock[];
    newlyIntroduced: TestContextBlock[];
    earlier: TestContextBlock[];
};

export type BundleKind = "relay" | "cycle" | "shared_context";

export type BundleProblemInput = {
    id: number;
    n: number;
    statement: string | null;
    bundle_key: string | null;
    coupling_kind: string | null;
    choices?: string[] | null;
    answer_index?: number | null;
    answer_status?: string | null;
    response_kind?: string | null;
};

export type TestBundleMember = {
    id: number;
    /** 0-based paper position (`problems.n`). */
    n: number;
    /** 1-based paper problem number (`n + 1`). */
    problemNumber: number;
    /** 0-based index into the input `problems` / `history` array. */
    testIndex: number;
};

export type TestBundle = {
    key: string;
    kind: BundleKind;
    label: string;
    /** Members in solve order (anchor-first for relays, `n`-order for cycles/shared_context). */
    members: TestBundleMember[];
    /**
     * Maps each member's `problem.id` to the 0-based input/history index(es) of
     * upstream member(s) that feed into it (explicit `"answer to problem N"` /
     * `"as in problem N"` references, or previous-in-chain for `TNYWR`).
     */
    upstreamMemberByProblemId: Map<number, number[]>;
};

export type CascadeHistoryEntry = {
    problem: Pick<BundleProblemInput, "id" | "n" | "choices" | "answer_index" | "answer_status" | "response_kind">;
    selectedChoice: number | null;
    answer: string;
    correct: boolean | null;
    submitted?: boolean;
    skipped?: boolean;
};

export type RelayCascadeUpstream = {
    problemId: number;
    problemNumber: number;
    historyIndex: number;
    status: "missed" | "skipped";
    officialAnswer: string | null;
};

const EXCLUDED_BUNDLE_KEY_RE = /^(?:power|whole-test|relay-isolated)$/i;
const BARE_TNYWR_RE = /\bTNYWR\b/i;
const EXPLICIT_RELAY_PHRASE_RE =
    /\b(?:the\s+)?(?:number|answer)\s+you\s+(?:will\s+)?received?\b|\bnumber\s+passed\b/i;
const ALPHABET_26_VARS_RE =
    /\bA\s*,\s*B\s*,\s*C\s*,\s*(?:\\(?:dots|ldots|cdots)|\.\.\.|…)\s*,?\s*Z\b|\b26\s+(?:nonzero\s+|positive\s+|distinct\s+)?(?:real|complex|integer)?\s*numbers\b/i;

const CROSS_ROUND_SUFFIX =
    "(?!\\s*(?:of|on|from)\\s+the\\s+(?:team|individual|guts|theme|general|power|algebra|geometry|combinatorics|number\\s+theory)\\s+round\\b)";

const EXPLICIT_ANSWER_REF_RE = new RegExp(
    `\\banswers?\\s+(?:to|of|from)\\s+(?:\\*\\*)?(?:(?:problem|question)\\s*(?:number\\s+)?|number\\s+)#?\\s*(\\d+)(?:\\*\\*)?${CROSS_ROUND_SUFFIX}`,
    "gi",
);

const EXPLICIT_PLURAL_ANSWER_REF_RE = new RegExp(
    `\\b(?:answers?\\s+(?:to|of|from)|from)\\s+(?:\\*\\*)?(?:problems?|questions?)\\s*#?\\s*(\\d+)\\s*(?:and|&)\\s*#?\\s*(\\d+)(?:\\*\\*)?${CROSS_ROUND_SUFFIX}`,
    "gi",
);

const EXPLICIT_CONTEXT_REF_RE = new RegExp(
    `\\b(?:as\\s+in|defined\\s+in|from|using|same\\s+as|following|refer(?:s|ring)?\\s+to|outlined\\s+in|found\\s+in|given\\s+in|conditions?\\s+in|wins?\\s+in|strategy\\s+of|described\\s+in)\\s+(?:\\*\\*)?(?:problem|question)(?:\\s+number)?\\s*#?\\s*(\\d+)(?:\\*\\*)?${CROSS_ROUND_SUFFIX}`,
    "gi",
);

const VAR_IN_PROBLEM_REF_RE = new RegExp(
    `\\bthe\\s+(?:\\$[^$\\n]{1,24}\\$|[A-Za-z0-9_'"-]{1,18})\\s+in\\s+(?:problem|question)\\s*#?\\s*(\\d+)\\b${CROSS_ROUND_SUFFIX}`,
    "gi",
);

const IN_PROBLEM_COLON_REF_RE = /\bin\s+problem\s*#?\s*(\d+)\s*:/gi;

const QUESTION_BELOW_RE = /\banswer\s+(?:of|to)\s+the\s+(?:question|problem)\s+below\b/i;
const QUESTION_ABOVE_RE =
    /\b(?:(?:of|to|in|from)\s+the\s+(?:question\s+above|above\s+question|problem\s+above|above\s+problem))\b/i;
const PREVIOUS_TWO_RE = /\bprevious\s+two\s+(?:problems|questions)\b/i;
const PREVIOUS_SINGLE_RE =
    /\b(?:(?:as\s+in|defined\s+in|from|in|answer\s+(?:to|of)|converse\s+of)\s+the\s+(?:previous|preceding)\s+(?:problem|question|statement)|carry\s+out\s+the\s+above\s+process)\b/i;

const LEADING_BRACKET_PAIR_RE = /^\s*(?:\*\*\[?|\[\s*)(\d+)-(\d+)\s*\]?(?:\*\*)?/;
const LEADING_FARML_RELAY_RE = /^\s*(?:\*\*\[?|\[\s*)R(\d+)\/(\d+)\s*\]?(?:\*\*)?/i;
const LEADING_PREFIXED_LABEL_RE = /^\s*(?:\*\*\[?|\[\s*)([A-Za-z]+[-_]?)(\d+)\s*\]?(?:\*\*)?/;

const TOP_LEVEL_MATH_ENV_RE = /\\begin\{(?:align\*?|alignat\*?|gather\*?|equation\*?|multline\*?|CD)\}/;
const RAW_LATEX_SIGNAL_RE = /\\[a-zA-Z]+|[\^_{}]/;

function hasUnescapedDollar(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        if (text[i] !== "$") continue;
        let backslashes = 0;
        for (let j = i - 1; j >= 0 && text[j] === "\\"; j--) backslashes++;
        if (backslashes % 2 === 0) return true;
    }
    return false;
}

/** True when `text` contains unescaped inline/display math delimiters KaTeX renders. */
export function hasInlineMathDelimiters(text: string): boolean {
    return (
        hasUnescapedDollar(text) ||
        text.includes("\\(") ||
        text.includes("\\[") ||
        TOP_LEVEL_MATH_ENV_RE.test(text)
    );
}

/**
 * Safely format an official answer string for inline KaTeX rendering:
 * - Outer `$$...$$` is converted to inline `$...$`.
 * - Strings that already contain unescaped math delimiters (`$`, `\(`, `\[`,
 *   or top-level math environments) are returned as-is (never double-wrapped).
 * - Raw LaTeX without delimiters (e.g. `\frac{3}{4}`, `2\sqrt{3}`, `x^2`) is
 *   wrapped in `$...$`.
 * - Plain numbers / text are returned unchanged.
 */
export function formatInlineMathAnswer(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return "";

    if (trimmed.startsWith("$$") && trimmed.endsWith("$$") && trimmed.length > 4) {
        const inner = trimmed.slice(2, -2);
        if (!inner.includes("$$")) {
            return `$${inner.trim()}$`;
        }
    }

    if (hasInlineMathDelimiters(trimmed)) {
        return trimmed;
    }

    if (RAW_LATEX_SIGNAL_RE.test(trimmed)) {
        return `$${trimmed}$`;
    }

    return trimmed;
}

/**
 * True when a problem's `bundle_key` represents a focused multi-problem bundle
 * (relay chain, cyclic triplet, or linked shared-context set) rather than a
 * whole-round bucket (`power`, `whole-test`, `relay-isolated`).
 */
export function isBundleableKey(bundleKey: string | null | undefined, couplingKind?: string | null): boolean {
    if (couplingKind === "whole_test_only") return false;
    const trimmed = typeof bundleKey === "string" ? bundleKey.trim() : "";
    if (!trimmed) return false;
    return !EXCLUDED_BUNDLE_KEY_RE.test(trimmed);
}

/**
 * Human-readable label derived from a single `bundle_key` (for session titles
 * when launching a focused bundle directly from a single problem).
 */
export function formatBundleKeyLabel(bundleKey: string, couplingKind?: string | null): string {
    const key = bundleKey.trim();
    if (!key) return "Linked Set";

    const singleRelay = /^relay-(\d+)$/i.exec(key);
    if (singleRelay) return `Relay ${singleRelay[1]}`;

    const rangeMatch = /^(relay|cycle|shared)-(\d+)-(\d+)$/i.exec(key);
    if (rangeMatch) {
        const prefix = rangeMatch[1].toLowerCase();
        const a = Number.parseInt(rangeMatch[2], 10);
        const b = Number.parseInt(rangeMatch[3], 10);
        const span = b === a + 1 || (prefix !== "relay" && b > a) ? `#${a}–#${b}` : `#${a}, #${b}`;
        if (prefix === "relay") return `Relay (${span})`;
        if (prefix === "cycle") return `Cycle (${span})`;
        return `Linked Set (${span})`;
    }

    if (couplingKind === "relay" || /^relay-/i.test(key)) return "Relay";
    if (couplingKind === "cycle" || /^cycle-/i.test(key)) return "Cycle";
    return "Linked Set";
}

/**
 * Safely validates and normalizes `public.tests.context_blocks` JSONB into a
 * sorted array of {@link TestContextBlock}. Malformed entries are dropped.
 */
export function parseTestContextBlocks(raw: unknown): TestContextBlock[] {
    if (!Array.isArray(raw)) return [];
    const seenKeys = new Set<string>();
    const blocks: Array<{ block: TestContextBlock; order: number }> = [];

    for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;

        const key = typeof rec.key === "string" ? rec.key.trim() : "";
        if (!key || seenKeys.has(key)) continue;

        const body = typeof rec.body === "string" ? rec.body : "";
        if (!body.trim()) continue;

        const fromN = rec.applies_from_n;
        if (typeof fromN !== "number" || !Number.isInteger(fromN) || fromN < 0) continue;

        let toN: number | null = null;
        if (rec.applies_to_n !== null && rec.applies_to_n !== undefined) {
            if (typeof rec.applies_to_n !== "number" || !Number.isInteger(rec.applies_to_n) || rec.applies_to_n < fromN) {
                continue;
            }
            toN = rec.applies_to_n;
        }

        const title = typeof rec.title === "string" && rec.title.trim().length > 0 ? rec.title.trim() : null;
        const bundleKey =
            typeof rec.bundle_key === "string" && rec.bundle_key.trim().length > 0 ? rec.bundle_key.trim() : null;

        seenKeys.add(key);
        blocks.push({
            block: {
                key,
                title,
                body,
                applies_from_n: fromN,
                applies_to_n: toN,
                bundle_key: bundleKey,
            },
            order: i,
        });
    }

    blocks.sort((a, b) => a.block.applies_from_n - b.block.applies_from_n || a.order - b.order);
    return blocks.map((entry) => entry.block);
}

/**
 * Human-readable problem range label for a {@link TestContextBlock}
 * (1-based display numbers, e.g. `"#5"`, `"#5–#9"`, or `"From #1"`).
 */
export function formatContextBlockRange(block: Pick<TestContextBlock, "applies_from_n" | "applies_to_n">): string {
    if (block.applies_to_n != null) {
        return block.applies_to_n === block.applies_from_n
            ? `#${block.applies_from_n + 1}`
            : `#${block.applies_from_n + 1}–#${block.applies_to_n + 1}`;
    }
    return `From #${block.applies_from_n + 1}`;
}

/**
 * Partition `blocks` into those active at 0-based `problemN`, separating
 * sections newly introduced at `problemN` from earlier cumulative sections.
 * When a block carries a non-null `bundle_key`, it only matches problems with
 * the exact same `problemBundleKey` so non-contiguous shared-context bundles
 * never leak onto unrelated problems in between.
 */
export function activeContextBlocksForProblem(
    blocks: readonly TestContextBlock[],
    problemN: number,
    problemBundleKey?: string | null,
): ActiveContextBlocks {
    const allActive: TestContextBlock[] = [];
    const newlyIntroduced: TestContextBlock[] = [];
    const earlier: TestContextBlock[] = [];
    const normalizedProblemKey = typeof problemBundleKey === "string" ? problemBundleKey.trim() : "";

    for (const block of blocks) {
        if (block.applies_from_n > problemN) continue;
        if (block.applies_to_n != null && problemN > block.applies_to_n) continue;
        if (block.bundle_key != null && normalizedProblemKey !== block.bundle_key) continue;
        allActive.push(block);
        if (block.applies_from_n === problemN) {
            newlyIntroduced.push(block);
        } else {
            earlier.push(block);
        }
    }

    return { allActive, newlyIntroduced, earlier };
}

function sanitizeStatementForRefs(statement: string | null | undefined): string {
    if (!statement) return "";
    return statement
        .replace(/\bNote:\s*The\s+(?:image\s+referenced|last\s+sentence)\s+in\s+(?:problem|question)\s+\d+[^\n]*/gi, " ")
        .replace(/<table\b[\s\S]*?<\/table>/gi, " ")
        .replace(/^=+\s*(?:Problem|Question)\s+\d+\s*=+/gim, " ");
}

function hasTnywrRef(cleanStatement: string): boolean {
    if (!cleanStatement) return false;
    return (
        EXPLICIT_RELAY_PHRASE_RE.test(cleanStatement) ||
        (BARE_TNYWR_RE.test(cleanStatement) && !ALPHABET_26_VARS_RE.test(cleanStatement))
    );
}

type StepTag = {
    group: string;
    step: number;
};

function parseStepTag(statement: string | null | undefined): StepTag | null {
    if (!statement) return null;
    const farml = LEADING_FARML_RELAY_RE.exec(statement);
    if (farml) {
        const step = Number.parseInt(farml[2], 10);
        if (Number.isInteger(step) && step > 0) return { group: `r${farml[1]}`, step };
    }
    const pair = LEADING_BRACKET_PAIR_RE.exec(statement);
    if (pair) {
        const step = Number.parseInt(pair[2], 10);
        if (Number.isInteger(step) && step > 0) return { group: `p${pair[1]}`, step };
    }
    return null;
}

function parsePrefixedLabel(statement: string | null | undefined): { prefix: string; num: number } | null {
    if (!statement) return null;
    const match = LEADING_PREFIXED_LABEL_RE.exec(statement);
    if (!match) return null;
    const num = Number.parseInt(match[2], 10);
    if (!Number.isInteger(num) || num < 1) return null;
    return { prefix: match[1].toLowerCase(), num };
}

/**
 * Extract distinct 1-based problem numbers explicitly referenced in `cleanStatement`
 * (aligned with `math-catalog/src/v2/calibration/coupling.ts`).
 */
function extractExplicitRefNumbers(cleanStatement: string): number[] {
    if (!cleanStatement) return [];
    const nums: number[] = [];
    const seen = new Set<number>();
    const add = (raw: string | undefined) => {
        if (!raw) return;
        const parsed = Number.parseInt(raw, 10);
        if (!Number.isInteger(parsed) || parsed < 1 || seen.has(parsed)) return;
        seen.add(parsed);
        nums.push(parsed);
    };

    for (const re of [EXPLICIT_ANSWER_REF_RE, EXPLICIT_CONTEXT_REF_RE, VAR_IN_PROBLEM_REF_RE, IN_PROBLEM_COLON_REF_RE]) {
        re.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = re.exec(cleanStatement)) !== null) {
            add(match[1]);
        }
    }

    EXPLICIT_PLURAL_ANSWER_REF_RE.lastIndex = 0;
    let plural: RegExpExecArray | null;
    while ((plural = EXPLICIT_PLURAL_ANSWER_REF_RE.exec(cleanStatement)) !== null) {
        add(plural[1]);
        add(plural[2]);
    }

    return nums;
}

function resolveBundleKind(key: string, items: ReadonlyArray<{ problem: BundleProblemInput }>): BundleKind {
    if (items.some((item) => item.problem.coupling_kind === "cycle") || /^cycle-/i.test(key)) {
        return "cycle";
    }
    if (items.some((item) => item.problem.coupling_kind === "relay") || /^relay-/i.test(key)) {
        return "relay";
    }
    return "shared_context";
}

function formatProblemSpan(ns: readonly number[]): string {
    const nums = [...new Set(ns.map((n) => n + 1))].sort((a, b) => a - b);
    if (nums.length === 0) return "";
    if (nums.length === 1) return String(nums[0]);
    const isContiguous = nums[nums.length - 1] - nums[0] + 1 === nums.length;
    return isContiguous ? `${nums[0]}–${nums[nums.length - 1]}` : nums.join(", ");
}

function formatBundleLabel(key: string, kind: BundleKind, members: readonly TestBundleMember[]): string {
    const span = formatProblemSpan(members.map((m) => m.n));
    if (kind === "relay") {
        const numbered = /^relay-(\d+)$/i.exec(key);
        if (numbered) return `Relay ${numbered[1]}`;
        return span ? `Relay Chain (${span})` : "Relay Chain";
    }
    if (kind === "cycle") {
        return span ? `Cycle (${span})` : "Cycle";
    }
    return span ? `Linked Set (${span})` : "Linked Set";
}

type IndexedBundleProblem = {
    problem: BundleProblemInput;
    testIndex: number;
    tnywr: boolean;
    stepTag: StepTag | null;
    explicitUpstreamIds: number[];
};

function relayPriorityTier(item: IndexedBundleProblem): number {
    // Tier 0: true anchors (no upstream references and no TNYWR).
    if (!item.tnywr && item.explicitUpstreamIds.length === 0) return 0;
    // Tier 1: resolved explicit-edge dependents follow their named predecessors
    // before unresolved bare-TNYWR tails (crucial for reversed-order chains like
    // #16 anchor -> #11 "answer to problem 16" -> #6 "TNYWR").
    if (item.explicitUpstreamIds.length > 0) return 1;
    // Tier 2: bare TNYWR items attach after the resolved chain.
    return 2;
}

function compareRelayTieBreak(a: IndexedBundleProblem, b: IndexedBundleProblem): number {
    const tierDiff = relayPriorityTier(a) - relayPriorityTier(b);
    if (tierDiff !== 0) return tierDiff;

    const aStep = a.stepTag?.step ?? null;
    const bStep = b.stepTag?.step ?? null;
    if (aStep != null && bStep != null && aStep !== bStep) {
        return aStep - bStep;
    }

    return a.problem.n - b.problem.n || a.testIndex - b.testIndex;
}

function orderRelayItems(items: IndexedBundleProblem[]): IndexedBundleProblem[] {
    const hasExplicitEdges = items.some((item) => item.explicitUpstreamIds.length > 0);
    if (!hasExplicitEdges) {
        return [...items].sort(compareRelayTieBreak);
    }

    // Kahn's topological sort over explicit/structural upstream edges, breaking ties cleanly.
    const byId = new Map<number, IndexedBundleProblem>(items.map((item) => [item.problem.id, item]));
    const inDegree = new Map<number, number>();
    const dependents = new Map<number, number[]>();

    for (const item of items) {
        inDegree.set(item.problem.id, 0);
        dependents.set(item.problem.id, []);
    }

    for (const item of items) {
        const uniqueParents = [...new Set(item.explicitUpstreamIds)].filter((pid) => byId.has(pid));
        inDegree.set(item.problem.id, uniqueParents.length);
        for (const pid of uniqueParents) {
            dependents.get(pid)!.push(item.problem.id);
        }
    }

    const ready: IndexedBundleProblem[] = [];
    for (const item of items) {
        if ((inDegree.get(item.problem.id) ?? 0) === 0) {
            ready.push(item);
        }
    }
    ready.sort(compareRelayTieBreak);

    const ordered: IndexedBundleProblem[] = [];
    const placed = new Set<number>();

    while (ready.length > 0) {
        const current = ready.shift()!;
        if (placed.has(current.problem.id)) continue;
        placed.add(current.problem.id);
        ordered.push(current);

        for (const childId of dependents.get(current.problem.id) ?? []) {
            const nextDeg = (inDegree.get(childId) ?? 1) - 1;
            inDegree.set(childId, nextDeg);
            if (nextDeg === 0) {
                const child = byId.get(childId);
                if (child) {
                    ready.push(child);
                    ready.sort(compareRelayTieBreak);
                }
            }
        }
    }

    // If a relay had an unexpected cycle in explicit refs, append remaining deterministically.
    if (ordered.length < items.length) {
        const remaining = items.filter((item) => !placed.has(item.problem.id)).sort(compareRelayTieBreak);
        ordered.push(...remaining);
    }

    return ordered;
}

/**
 * Group multi-problem linked bundles (`bundle_key` non-null, at least 2 members,
 * excluding whole-round keys `power` / `whole-test` / `relay-isolated`).
 *
 * Relay members are ordered in dependency / solve order (anchors first, then
 * dependents in chain order); cycles and shared-context sets preserve `n` order.
 */
export function groupTestBundles(problems: ReadonlyArray<BundleProblemInput>): TestBundle[] {
    const grouped = new Map<string, Array<{ problem: BundleProblemInput; testIndex: number }>>();

    for (let i = 0; i < problems.length; i++) {
        const problem = problems[i];
        if (!isBundleableKey(problem.bundle_key, problem.coupling_kind)) continue;
        const key = problem.bundle_key!.trim();
        const bucket = grouped.get(key);
        if (bucket) bucket.push({ problem, testIndex: i });
        else grouped.set(key, [{ problem, testIndex: i }]);
    }

    const bundles: Array<{ bundle: TestBundle; firstN: number }> = [];

    for (const [key, rawItems] of grouped) {
        if (rawItems.length < 2) continue;
        const kind = resolveBundleKind(key, rawItems);
        const byN = new Map<number, { problem: BundleProblemInput; testIndex: number }>(
            rawItems.map((item) => [item.problem.n, item]),
        );

        const sortedByN = [...rawItems].sort((a, b) => a.problem.n - b.problem.n || a.testIndex - b.testIndex);
        const posInNOrderById = new Map<number, number>(sortedByN.map((item, idx) => [item.problem.id, idx]));

        const stepTagById = new Map<number, StepTag>();
        const idByStepKey = new Map<string, number>();
        const prefixedById = new Map<number, { prefix: string; num: number }>();
        const idByPrefixedKey = new Map<string, number>();

        for (const { problem } of rawItems) {
            const st = parseStepTag(problem.statement);
            if (st) {
                stepTagById.set(problem.id, st);
                idByStepKey.set(`${st.group}:${st.step}`, problem.id);
            }
            const pref = parsePrefixedLabel(problem.statement);
            if (pref) {
                prefixedById.set(problem.id, pref);
                idByPrefixedKey.set(`${pref.prefix}${pref.num}`, problem.id);
            }
        }

        const enriched: IndexedBundleProblem[] = rawItems.map(({ problem, testIndex }) => {
            const clean = sanitizeStatementForRefs(problem.statement);
            const tnywr = hasTnywrRef(clean);
            const stepTag = stepTagById.get(problem.id) ?? null;
            const selfPrefixed = prefixedById.get(problem.id) ?? null;

            const upstreamIds: number[] = [];
            const seenUpstream = new Set<number>();
            const pushUpstream = (targetId: number | undefined) => {
                if (targetId == null || targetId === problem.id || seenUpstream.has(targetId)) return;
                seenUpstream.add(targetId);
                upstreamIds.push(targetId);
            };

            // 1. Explicit numbered references (with prefixed-label fallback like **[V-1]**)
            for (const refNum of extractExplicitRefNumbers(clean)) {
                const exact = byN.get(refNum - 1);
                if (exact && exact.problem.id !== problem.id) {
                    pushUpstream(exact.problem.id);
                } else if (selfPrefixed) {
                    pushUpstream(idByPrefixedKey.get(`${selfPrefixed.prefix}${refNum}`));
                }
            }

            // 2. Relative-position references resolved against `n`-order inside the bundle
            const nPos = posInNOrderById.get(problem.id) ?? -1;
            if (nPos >= 0) {
                if (QUESTION_BELOW_RE.test(clean) && nPos + 1 < sortedByN.length) {
                    pushUpstream(sortedByN[nPos + 1].problem.id);
                }
                if (PREVIOUS_TWO_RE.test(clean)) {
                    if (nPos >= 2) pushUpstream(sortedByN[nPos - 2].problem.id);
                    if (nPos >= 1) pushUpstream(sortedByN[nPos - 1].problem.id);
                } else if ((QUESTION_ABOVE_RE.test(clean) || PREVIOUS_SINGLE_RE.test(clean)) && nPos >= 1) {
                    pushUpstream(sortedByN[nPos - 1].problem.id);
                }
            }

            // 3. Structural relay step predecessor (e.g. [6-2] -> [6-1], [R1/3] -> [R1/2])
            if (kind === "relay" && upstreamIds.length === 0 && stepTag && stepTag.step >= 2) {
                pushUpstream(idByStepKey.get(`${stepTag.group}:${stepTag.step - 1}`));
            }

            return {
                problem,
                testIndex,
                tnywr,
                stepTag,
                explicitUpstreamIds: upstreamIds,
            };
        });

        const orderedItems =
            kind === "relay"
                ? orderRelayItems(enriched)
                : [...enriched].sort((a, b) => a.problem.n - b.problem.n || a.testIndex - b.testIndex);

        const positionById = new Map<number, number>(orderedItems.map((item, idx) => [item.problem.id, idx]));
        const testIndexById = new Map<number, number>(orderedItems.map((item) => [item.problem.id, item.testIndex]));

        const members: TestBundleMember[] = orderedItems.map((item) => ({
            id: item.problem.id,
            n: item.problem.n,
            problemNumber: item.problem.n + 1,
            testIndex: item.testIndex,
        }));

        const upstreamMemberByProblemId = new Map<number, number[]>();

        for (let pos = 0; pos < orderedItems.length; pos++) {
            const item = orderedItems[pos];
            let upstreamIndices: number[] = [];

            if (item.explicitUpstreamIds.length > 0) {
                const uniqueIds = [...new Set(item.explicitUpstreamIds)];
                uniqueIds.sort((a, b) => (positionById.get(a) ?? 0) - (positionById.get(b) ?? 0));
                upstreamIndices = uniqueIds
                    .map((id) => testIndexById.get(id))
                    .filter((idx): idx is number => idx != null);
            } else if (kind === "relay" && item.tnywr && pos > 0) {
                upstreamIndices = [orderedItems[pos - 1].testIndex];
            } else if (kind === "cycle") {
                upstreamIndices = orderedItems
                    .filter((other) => other.problem.id !== item.problem.id)
                    .map((other) => other.testIndex);
            }

            upstreamMemberByProblemId.set(item.problem.id, upstreamIndices);
        }

        const firstN = Math.min(...members.map((m) => m.n));
        bundles.push({
            firstN,
            bundle: {
                key,
                kind,
                label: formatBundleLabel(key, kind, members),
                members,
                upstreamMemberByProblemId,
            },
        });
    }

    bundles.sort((a, b) => a.firstN - b.firstN || a.bundle.key.localeCompare(b.bundle.key));
    return bundles.map((entry) => entry.bundle);
}

/**
 * Return the problems belonging to a single `bundleKey` in solve order
 * (anchor-first for relays, `n`-order for cycles and shared-context sets).
 */
export function orderBundleProblems<T extends BundleProblemInput>(problems: readonly T[], bundleKey: string): T[] {
    const trimmed = bundleKey.trim();
    if (!trimmed) return [];
    const matching = problems.filter((p) => (p.bundle_key ?? "").trim() === trimmed);
    if (matching.length <= 1) return [...matching];

    const grouped = groupTestBundles(matching);
    const bundle = grouped.find((b) => b.key === trimmed);
    if (!bundle) {
        return [...matching].sort((a, b) => a.n - b.n);
    }
    return bundle.members.map((m) => matching[m.testIndex]).filter((p): p is T => p != null);
}

/**
 * Canonical official answer string when `hasComparableAnswer(problem)` is true,
 * or `null` when no comparable answer key is available.
 */
export function officialAnswerText(
    problem: Pick<BundleProblemInput, "choices" | "answer_index" | "answer_status" | "response_kind">,
): string | null {
    if (!hasComparableAnswer(problem)) return null;
    const raw = problem.choices?.[problem.answer_index!];
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function hasEntryResponse(entry: CascadeHistoryEntry): boolean {
    const mcq = isMultipleChoice(entry.problem.choices);
    return mcq ? entry.selectedChoice != null : entry.answer.trim().length > 0;
}

function classifyUpstreamOutcome(entry: CascadeHistoryEntry): "missed" | "skipped" | "correct" | "ungraded" {
    if (entry.correct === true) return "correct";
    if (entry.correct === false) return "missed";
    if (entry.skipped === true) return "skipped";
    if (!hasEntryResponse(entry) && entry.submitted !== true) return "skipped";
    return "ungraded";
}

/**
 * Detailed upstream cascade diagnostics for post-test debrief: for each
 * non-correct downstream problem in a `relay` bundle whose upstream problem(s)
 * were missed or skipped (walking transitively across ungraded submitted
 * intermediate steps), returns the failing upstream problems and their official
 * answers (when known).
 */
export function findRelayCascadeInfo(
    history: readonly CascadeHistoryEntry[],
    bundles: readonly TestBundle[],
): Map<number, RelayCascadeUpstream[]> {
    const result = new Map<number, RelayCascadeUpstream[]>();
    if (history.length === 0 || bundles.length === 0) return result;

    const historyIndexById = new Map<number, number>();
    for (let i = 0; i < history.length; i++) {
        historyIndexById.set(history[i].problem.id, i);
    }

    for (const bundle of bundles) {
        if (bundle.kind !== "relay") continue;
        const memberByTestIndex = new Map<number, TestBundleMember>(bundle.members.map((m) => [m.testIndex, m]));
        const memberPosById = new Map<number, number>(bundle.members.map((m, idx) => [m.id, idx]));

        const resolveEntry = (member: TestBundleMember): { idx: number; entry: CascadeHistoryEntry } | null => {
            const direct = history[member.testIndex];
            if (direct && direct.problem.id === member.id) {
                return { idx: member.testIndex, entry: direct };
            }
            const fallbackIdx = historyIndexById.get(member.id);
            if (fallbackIdx == null) return null;
            return { idx: fallbackIdx, entry: history[fallbackIdx] };
        };

        for (const member of bundle.members) {
            // Never flag a downstream problem the student actually solved correctly.
            const selfResolved = resolveEntry(member);
            if (selfResolved?.entry.correct === true) continue;

            const directUpstreams = bundle.upstreamMemberByProblemId.get(member.id) ?? [];
            if (directUpstreams.length === 0) continue;

            const failedById = new Map<number, RelayCascadeUpstream>();
            const visited = new Set<number>([member.id]);
            const queue = [...directUpstreams];

            while (queue.length > 0) {
                const upTestIdx = queue.shift()!;
                const upMember = memberByTestIndex.get(upTestIdx);
                let resolvedIdx = upTestIdx;
                let upEntry = history[resolvedIdx];
                if (upMember) {
                    const found = resolveEntry(upMember);
                    if (!found) continue;
                    resolvedIdx = found.idx;
                    upEntry = found.entry;
                }
                if (!upEntry) continue;
                const upId = upEntry.problem.id;
                if (visited.has(upId)) continue;
                visited.add(upId);

                const outcome = classifyUpstreamOutcome(upEntry);
                if (outcome === "missed" || outcome === "skipped") {
                    failedById.set(upId, {
                        problemId: upId,
                        problemNumber: upEntry.problem.n + 1,
                        historyIndex: resolvedIdx,
                        status: outcome,
                        officialAnswer: officialAnswerText(upEntry.problem),
                    });
                } else if (outcome === "ungraded") {
                    // Walk transitively upstream through ungraded submitted intermediates.
                    const grandParents = bundle.upstreamMemberByProblemId.get(upId) ?? [];
                    for (const gp of grandParents) queue.push(gp);
                }
            }

            if (failedById.size > 0) {
                const ordered = [...failedById.values()].sort(
                    (a, b) => (memberPosById.get(a.problemId) ?? 0) - (memberPosById.get(b.problemId) ?? 0),
                );
                result.set(member.id, ordered);
            }
        }
    }

    return result;
}

/**
 * Identifies non-correct downstream `relay` problem IDs whose upstream
 * problem(s) were incorrect or skipped during a test session.
 */
export function detectCascadeImpactedIds(
    history: readonly CascadeHistoryEntry[],
    bundles: readonly TestBundle[],
): Set<number> {
    return new Set(findRelayCascadeInfo(history, bundles).keys());
}
