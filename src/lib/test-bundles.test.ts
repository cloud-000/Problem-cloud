import { describe, expect, test } from "bun:test";
import {
    activeContextBlocksForProblem,
    detectCascadeImpactedIds,
    findRelayCascadeInfo,
    formatBundleKeyLabel,
    formatContextBlockRange,
    formatInlineMathAnswer,
    groupTestBundles,
    hasInlineMathDelimiters,
    isBundleableKey,
    officialAnswerText,
    orderBundleProblems,
    parseTestContextBlocks,
    type BundleProblemInput,
    type CascadeHistoryEntry,
    type TestContextBlock,
} from "./test-bundles";

function makeProblem(overrides: Partial<BundleProblemInput> & { id: number; n: number }): BundleProblemInput {
    return {
        statement: `Problem ${overrides.n + 1}`,
        bundle_key: null,
        coupling_kind: null,
        choices: ["10"],
        answer_index: 0,
        answer_status: "known",
        response_kind: "short_answer",
        ...overrides,
    };
}

describe("parseTestContextBlocks", () => {
    test("returns empty array for null, non-array, or malformed inputs", () => {
        expect(parseTestContextBlocks(null)).toEqual([]);
        expect(parseTestContextBlocks(undefined)).toEqual([]);
        expect(parseTestContextBlocks({})).toEqual([]);
        expect(parseTestContextBlocks("intro")).toEqual([]);
    });

    test("validates, normalizes, deduplicates by key, and sorts stably by applies_from_n", () => {
        const parsed = parseTestContextBlocks([
            {
                key: "sec-2",
                title: " Section 2 ",
                body: "Suppose $x > 0$.",
                applies_from_n: 4,
                applies_to_n: 8,
                bundle_key: "  shared-5-9 ",
            },
            {
                key: "intro-a",
                title: "Overview",
                body: "Definitions for the entire round.",
                applies_from_n: 0,
                applies_to_n: null,
                bundle_key: null,
            },
            {
                key: "intro-b",
                title: "   ",
                body: "Additional notation.",
                applies_from_n: 0,
                applies_to_n: null,
                bundle_key: "",
            },
            // Invalid records that must be filtered out:
            { key: "", title: "Empty key", body: "x", applies_from_n: 0, applies_to_n: null, bundle_key: null },
            { key: "blank-body", title: "Blank", body: "   ", applies_from_n: 0, applies_to_n: null, bundle_key: null },
            { key: "neg-from", title: "Bad from", body: "x", applies_from_n: -1, applies_to_n: null, bundle_key: null },
            { key: "bad-range", title: "Bad range", body: "x", applies_from_n: 5, applies_to_n: 3, bundle_key: null },
            // Duplicate key must be dropped:
            { key: "intro-a", title: "Duplicate", body: "Dup", applies_from_n: 0, applies_to_n: null, bundle_key: null },
        ]);

        expect(parsed).toEqual([
            {
                key: "intro-a",
                title: "Overview",
                body: "Definitions for the entire round.",
                applies_from_n: 0,
                applies_to_n: null,
                bundle_key: null,
            },
            {
                key: "intro-b",
                title: null,
                body: "Additional notation.",
                applies_from_n: 0,
                applies_to_n: null,
                bundle_key: null,
            },
            {
                key: "sec-2",
                title: "Section 2",
                body: "Suppose $x > 0$.",
                applies_from_n: 4,
                applies_to_n: 8,
                bundle_key: "shared-5-9",
            },
        ]);
    });

    test("formatContextBlockRange formats open, single, and bounded ranges", () => {
        expect(formatContextBlockRange({ applies_from_n: 0, applies_to_n: null })).toBe("From #1");
        expect(formatContextBlockRange({ applies_from_n: 4, applies_to_n: 4 })).toBe("#5");
        expect(formatContextBlockRange({ applies_from_n: 4, applies_to_n: 8 })).toBe("#5–#9");
    });
});

describe("activeContextBlocksForProblem", () => {
    const blocks: TestContextBlock[] = [
        { key: "intro", title: "Definitions", body: "Global def.", applies_from_n: 0, applies_to_n: null, bundle_key: null },
        { key: "sec-1", title: "Part 1", body: "Part 1 setup.", applies_from_n: 0, applies_to_n: 2, bundle_key: null },
        { key: "sec-2", title: "Part 2", body: "Part 2 setup.", applies_from_n: 3, applies_to_n: 5, bundle_key: null },
    ];

    test("splits newlyIntroduced vs earlier blocks cleanly across problem indices", () => {
        const at0 = activeContextBlocksForProblem(blocks, 0);
        expect(at0.allActive.map((b) => b.key)).toEqual(["intro", "sec-1"]);
        expect(at0.newlyIntroduced.map((b) => b.key)).toEqual(["intro", "sec-1"]);
        expect(at0.earlier).toEqual([]);

        const at2 = activeContextBlocksForProblem(blocks, 2);
        expect(at2.allActive.map((b) => b.key)).toEqual(["intro", "sec-1"]);
        expect(at2.newlyIntroduced).toEqual([]);
        expect(at2.earlier.map((b) => b.key)).toEqual(["intro", "sec-1"]);

        const at3 = activeContextBlocksForProblem(blocks, 3);
        expect(at3.allActive.map((b) => b.key)).toEqual(["intro", "sec-2"]);
        expect(at3.newlyIntroduced.map((b) => b.key)).toEqual(["sec-2"]);
        expect(at3.earlier.map((b) => b.key)).toEqual(["intro"]);

        const at6 = activeContextBlocksForProblem(blocks, 6);
        expect(at6.allActive.map((b) => b.key)).toEqual(["intro"]);
        expect(at6.newlyIntroduced).toEqual([]);
        expect(at6.earlier.map((b) => b.key)).toEqual(["intro"]);
    });

    test("restricts bundle-scoped context blocks to matching problemBundleKey (non-contiguous shared_context)", () => {
        const scopedBlocks: TestContextBlock[] = [
            { key: "global", title: "Global", body: "Applies everywhere.", applies_from_n: 0, applies_to_n: null, bundle_key: null },
            {
                key: "shared-3-7",
                title: "Shared Setup",
                body: "Applies only to #3 and #7.",
                applies_from_n: 2,
                applies_to_n: 6,
                bundle_key: "shared-3-7",
            },
        ];

        // Problem #3 (n=2) in shared-3-7 sees both global and shared-3-7
        expect(activeContextBlocksForProblem(scopedBlocks, 2, "shared-3-7").allActive.map((b) => b.key)).toEqual([
            "global",
            "shared-3-7",
        ]);
        // Unrelated problem #5 (n=4) in between MUST NOT receive shared-3-7
        expect(activeContextBlocksForProblem(scopedBlocks, 4, null).allActive.map((b) => b.key)).toEqual(["global"]);
        expect(activeContextBlocksForProblem(scopedBlocks, 4, "other-bundle").allActive.map((b) => b.key)).toEqual([
            "global",
        ]);
        // Problem #7 (n=6) in shared-3-7 sees shared-3-7 as earlier
        const at7 = activeContextBlocksForProblem(scopedBlocks, 6, "shared-3-7");
        expect(at7.earlier.map((b) => b.key)).toEqual(["global", "shared-3-7"]);
    });
});

describe("isBundleableKey", () => {
    test("accepts real bundle keys and excludes whole-round / isolated keys", () => {
        expect(isBundleableKey("relay-1", "relay")).toBe(true);
        expect(isBundleableKey("cycle-19-21", "cycle")).toBe(true);
        expect(isBundleableKey("shared-8-12", "shared_context")).toBe(true);
        expect(isBundleableKey("power", "shared_context")).toBe(false);
        expect(isBundleableKey("whole-test", "whole_test_only")).toBe(false);
        expect(isBundleableKey("relay-isolated", "relay")).toBe(false);
        expect(isBundleableKey("shared-1-2", "whole_test_only")).toBe(false);
        expect(isBundleableKey(null, "relay")).toBe(false);
        expect(isBundleableKey("   ", "relay")).toBe(false);
    });
});

describe("groupTestBundles & orderBundleProblems", () => {
    test("orders out-of-order 2018 CMIMC Team relay anchor-first ([6-1]/#16 -> [6-2]/#6)", () => {
        const problems: BundleProblemInput[] = [
            makeProblem({
                id: 106,
                n: 5,
                coupling_kind: "relay",
                bundle_key: "relay-6-16",
                statement: "[6-2] Let $T = TNYWR$. Compute the number of ordered triples.",
                choices: ["42"],
            }),
            makeProblem({
                id: 116,
                n: 15,
                coupling_kind: "relay",
                bundle_key: "relay-6-16",
                statement: "[6-1] Jan rolls a fair six-sided die and calls the result $r$.",
                choices: ["6"],
            }),
        ];

        const bundles = groupTestBundles(problems);
        expect(bundles).toHaveLength(1);
        expect(bundles[0].key).toBe("relay-6-16");
        expect(bundles[0].kind).toBe("relay");
        expect(bundles[0].label).toBe("Relay Chain (6, 16)");
        // Anchor (#16, testIndex 1) MUST come before dependent (#6, testIndex 0)
        expect(bundles[0].members.map((m) => m.problemNumber)).toEqual([16, 6]);
        expect(bundles[0].members.map((m) => m.id)).toEqual([116, 106]);
        expect(bundles[0].upstreamMemberByProblemId.get(116)).toEqual([]);
        expect(bundles[0].upstreamMemberByProblemId.get(106)).toEqual([1]);

        const ordered = orderBundleProblems(problems, "relay-6-16");
        expect(ordered.map((p) => p.id)).toEqual([116, 106]);
    });

    test("handles FARML 3-problem TNYWR relay chains with clean labels", () => {
        const problems: BundleProblemInput[] = [
            makeProblem({ id: 1, n: 0, coupling_kind: "relay", bundle_key: "relay-1", statement: "**[R1/1]** Compute $x$.", choices: ["6"] }),
            makeProblem({ id: 2, n: 1, coupling_kind: "relay", bundle_key: "relay-1", statement: "**[R1/2]** Let $T = TNYWR$. Compute $T+1$.", choices: ["7"] }),
            makeProblem({ id: 3, n: 2, coupling_kind: "relay", bundle_key: "relay-1", statement: "**[R1/3]** Let $T = TNYWR$. Compute $2T$.", choices: ["14"] }),
            makeProblem({ id: 4, n: 3, coupling_kind: "relay", bundle_key: "relay-2", statement: "**[R2/1]** Area of square.", choices: ["9"] }),
            makeProblem({ id: 5, n: 4, coupling_kind: "relay", bundle_key: "relay-2", statement: "**[R2/2]** Let $T = TNYWR$.", choices: ["18"] }),
            makeProblem({ id: 6, n: 5, coupling_kind: "relay", bundle_key: "relay-2", statement: "**[R2/3]** Let $T = TNYWR$.", choices: ["27"] }),
        ];

        const bundles = groupTestBundles(problems);
        expect(bundles.map((b) => b.label)).toEqual(["Relay 1", "Relay 2"]);
        expect(bundles[0].members.map((m) => m.problemNumber)).toEqual([1, 2, 3]);
        expect(bundles[0].upstreamMemberByProblemId.get(1)).toEqual([]);
        expect(bundles[0].upstreamMemberByProblemId.get(2)).toEqual([0]);
        expect(bundles[0].upstreamMemberByProblemId.get(3)).toEqual([1]);
    });

    test("detects multi-parent DAG dependencies in BMT Relay", () => {
        const problems: BundleProblemInput[] = [
            makeProblem({ id: 10, n: 9, coupling_kind: "relay", bundle_key: "relay-10-13", statement: "Water cups." }),
            makeProblem({ id: 11, n: 10, coupling_kind: "relay", bundle_key: "relay-10-13", statement: "4-digit square." }),
            makeProblem({ id: 12, n: 11, coupling_kind: "relay", bundle_key: "relay-10-13", statement: "Binary rearrangements." }),
            makeProblem({
                id: 13,
                n: 12,
                coupling_kind: "relay",
                bundle_key: "relay-10-13",
                statement:
                    "Let $N_{10}$ be the answer to question 10, $N_{11}$ be the sum of the digits of the answer to question 11, and $N_{12}$ be the answer to question 12.",
            }),
        ];

        const bundles = groupTestBundles(problems);
        expect(bundles).toHaveLength(1);
        expect(bundles[0].label).toBe("Relay Chain (10–13)");
        expect(bundles[0].upstreamMemberByProblemId.get(10)).toEqual([]);
        expect(bundles[0].upstreamMemberByProblemId.get(11)).toEqual([]);
        expect(bundles[0].upstreamMemberByProblemId.get(12)).toEqual([]);
        expect(bundles[0].upstreamMemberByProblemId.get(13)).toEqual([0, 1, 2]);
    });

    test("groups BMT/SMT Guts 3-cycles and detects explicit upstream refs excluding self", () => {
        const problems: BundleProblemInput[] = [
            makeProblem({
                id: 19,
                n: 18,
                coupling_kind: "cycle",
                bundle_key: "cycle-19-21",
                statement: "Let $a$ be the answer to **Problem 19**, $b$ be the answer to **Problem 20**, and $c$ be the answer to **Problem 21**.",
            }),
            makeProblem({
                id: 20,
                n: 19,
                coupling_kind: "cycle",
                bundle_key: "cycle-19-21",
                statement: "Let $a$ be the answer to **Problem 19**, $b$ be the answer to **Problem 20**, and $c$ be the answer to **Problem 21**.",
            }),
            makeProblem({
                id: 21,
                n: 20,
                coupling_kind: "cycle",
                bundle_key: "cycle-19-21",
                statement: "Let $a$ be the answer to **Problem 19**, $b$ be the answer to **Problem 20**, and $c$ be the answer to **Problem 21**.",
            }),
        ];

        const bundles = groupTestBundles(problems);
        expect(bundles).toHaveLength(1);
        expect(bundles[0].kind).toBe("cycle");
        expect(bundles[0].label).toBe("Cycle (19–21)");
        expect(bundles[0].members.map((m) => m.problemNumber)).toEqual([19, 20, 21]);
        expect(bundles[0].upstreamMemberByProblemId.get(19)).toEqual([1, 2]);
        expect(bundles[0].upstreamMemberByProblemId.get(20)).toEqual([0, 2]);
        expect(bundles[0].upstreamMemberByProblemId.get(21)).toEqual([0, 1]);
    });

    test("groups shared_context sets, ignores whole-round keys and singletons", () => {
        const problems: BundleProblemInput[] = [
            makeProblem({ id: 1, n: 0, coupling_kind: "shared_context", bundle_key: "power" }),
            makeProblem({ id: 2, n: 1, coupling_kind: "shared_context", bundle_key: "power" }),
            makeProblem({ id: 3, n: 2, coupling_kind: "relay", bundle_key: "relay-isolated" }),
            makeProblem({ id: 4, n: 3, coupling_kind: "relay", bundle_key: "relay-singleton" }),
            makeProblem({ id: 8, n: 7, coupling_kind: "shared_context", bundle_key: "shared-8-12", statement: "Setup." }),
            makeProblem({ id: 9, n: 8, coupling_kind: "shared_context", bundle_key: "shared-8-12", statement: "As in problem 8, find $y$." }),
            makeProblem({ id: 10, n: 9, coupling_kind: "shared_context", bundle_key: "shared-8-12", statement: "Find $z$." }),
        ];

        const bundles = groupTestBundles(problems);
        expect(bundles).toHaveLength(1);
        expect(bundles[0].kind).toBe("shared_context");
        expect(bundles[0].label).toBe("Linked Set (8–10)");
        expect(bundles[0].upstreamMemberByProblemId.get(9)).toEqual([4]);
        expect(bundles[0].upstreamMemberByProblemId.get(10)).toEqual([]);
    });

    test("orders reversed-order mixed explicit + TNYWR relay chains cleanly (#16 -> #11 -> #6)", () => {
        const problems: BundleProblemInput[] = [
            makeProblem({
                id: 106,
                n: 5,
                coupling_kind: "relay",
                bundle_key: "relay-6-16",
                statement: "Let $T = TNYWR$. Find $T + 3$.",
            }),
            makeProblem({
                id: 111,
                n: 10,
                coupling_kind: "relay",
                bundle_key: "relay-6-16",
                statement: "Let $A$ be the answer to problem 16. Find $2A$.",
            }),
            makeProblem({
                id: 116,
                n: 15,
                coupling_kind: "relay",
                bundle_key: "relay-6-16",
                statement: "Compute the anchor value.",
            }),
        ];

        const bundles = groupTestBundles(problems);
        expect(bundles).toHaveLength(1);
        expect(bundles[0].members.map((m) => m.problemNumber)).toEqual([16, 11, 6]);
        expect(bundles[0].upstreamMemberByProblemId.get(116)).toEqual([]);
        expect(bundles[0].upstreamMemberByProblemId.get(111)).toEqual([2]);
        expect(bundles[0].upstreamMemberByProblemId.get(106)).toEqual([1]);
    });

    test("supports plural refs, answer-to-number, relative refs, prefixed labels, and ignores cross-round refs", () => {
        const pluralProblems: BundleProblemInput[] = [
            makeProblem({ id: 1, n: 0, coupling_kind: "relay", bundle_key: "relay-1-3", statement: "Anchor 1." }),
            makeProblem({ id: 2, n: 1, coupling_kind: "relay", bundle_key: "relay-1-3", statement: "Let $x$ be the answer to number 1." }),
            makeProblem({
                id: 3,
                n: 2,
                coupling_kind: "relay",
                bundle_key: "relay-1-3",
                statement: "Using the answers to problems 1 and 2 (ignoring the answer to problem 2 of the Individual Round), compute $z$.",
            }),
        ];
        const pluralBundles = groupTestBundles(pluralProblems);
        expect(pluralBundles[0].upstreamMemberByProblemId.get(2)).toEqual([0]);
        expect(pluralBundles[0].upstreamMemberByProblemId.get(3)).toEqual([0, 1]);

        // Cross-round negative lookahead must not create a false dependency on #1
        const crossRound: BundleProblemInput[] = [
            makeProblem({
                id: 10,
                n: 0,
                coupling_kind: "relay",
                bundle_key: "relay-1-2",
                statement: "Let $k$ be the answer to problem 2 of the Individual Round. Compute $k^2$.",
            }),
            makeProblem({
                id: 11,
                n: 1,
                coupling_kind: "relay",
                bundle_key: "relay-1-2",
                statement: "Let $T$ be the answer you receive. Compute $T + 1$.",
            }),
        ];
        const crossBundles = groupTestBundles(crossRound);
        expect(crossBundles[0].members.map((m) => m.id)).toEqual([10, 11]);
        expect(crossBundles[0].upstreamMemberByProblemId.get(10)).toEqual([]);
        expect(crossBundles[0].upstreamMemberByProblemId.get(11)).toEqual([0]);

        // Relative refs (question below / question above) + prefixed labels (**[V-1]**, **[V-2]**)
        const relativeCycle: BundleProblemInput[] = [
            makeProblem({
                id: 21,
                n: 0,
                coupling_kind: "cycle",
                bundle_key: "cycle-1-2",
                statement: "Let $b$ be the answer to the question below.",
            }),
            makeProblem({
                id: 22,
                n: 1,
                coupling_kind: "cycle",
                bundle_key: "cycle-1-2",
                statement: "Let $a$ be the answer to the question above.",
            }),
        ];
        const relBundles = groupTestBundles(relativeCycle);
        expect(relBundles[0].upstreamMemberByProblemId.get(21)).toEqual([1]);
        expect(relBundles[0].upstreamMemberByProblemId.get(22)).toEqual([0]);

        const prefixed: BundleProblemInput[] = [
            makeProblem({
                id: 31,
                n: 10,
                coupling_kind: "relay",
                bundle_key: "shared-v-1-v-2",
                statement: "**[V-1]** Compute $x$.",
            }),
            makeProblem({
                id: 32,
                n: 11,
                coupling_kind: "relay",
                bundle_key: "shared-v-1-v-2",
                statement: "**[V-2]** Let $T$ be the answer to problem 1. Compute $2T$.",
            }),
        ];
        const prefBundles = groupTestBundles(prefixed);
        expect(prefBundles[0].upstreamMemberByProblemId.get(32)).toEqual([0]);
    });
});

describe("detectCascadeImpactedIds & findRelayCascadeInfo", () => {
    test("flags downstream relay problems whose upstream was missed or skipped, ignoring cycles", () => {
        const problems: BundleProblemInput[] = [
            makeProblem({ id: 1, n: 0, coupling_kind: "relay", bundle_key: "relay-1", statement: "Anchor", choices: ["6"] }),
            makeProblem({ id: 2, n: 1, coupling_kind: "relay", bundle_key: "relay-1", statement: "Let $T = TNYWR$.", choices: ["12"] }),
            makeProblem({ id: 3, n: 2, coupling_kind: "relay", bundle_key: "relay-1", statement: "Let $T = TNYWR$.", choices: ["24"] }),
            makeProblem({ id: 4, n: 3, coupling_kind: "cycle", bundle_key: "cycle-4-5", statement: "Uses answer to problem 5." }),
            makeProblem({ id: 5, n: 4, coupling_kind: "cycle", bundle_key: "cycle-4-5", statement: "Uses answer to problem 4." }),
        ];
        const bundles = groupTestBundles(problems);

        const history: CascadeHistoryEntry[] = [
            { problem: problems[0], selectedChoice: null, answer: "5", correct: false, submitted: true, skipped: false },
            { problem: problems[1], selectedChoice: null, answer: "", correct: null, submitted: false, skipped: true },
            { problem: problems[2], selectedChoice: null, answer: "20", correct: false, submitted: true, skipped: false },
            { problem: problems[3], selectedChoice: null, answer: "1", correct: false, submitted: true, skipped: false },
            { problem: problems[4], selectedChoice: null, answer: "2", correct: false, submitted: true, skipped: false },
        ];

        const impacted = detectCascadeImpactedIds(history, bundles);
        expect([...impacted].sort((a, b) => a - b)).toEqual([2, 3]);

        const info = findRelayCascadeInfo(history, bundles);
        expect(info.get(2)).toEqual([
            { problemId: 1, problemNumber: 1, historyIndex: 0, status: "missed", officialAnswer: "6" },
        ]);
        expect(info.get(3)).toEqual([
            { problemId: 2, problemNumber: 2, historyIndex: 1, status: "skipped", officialAnswer: "12" },
        ]);
    });

    test("does not flag downstream problem when upstream was solved correctly", () => {
        const problems: BundleProblemInput[] = [
            makeProblem({ id: 1, n: 0, coupling_kind: "relay", bundle_key: "relay-1", statement: "Anchor", choices: ["6"] }),
            makeProblem({ id: 2, n: 1, coupling_kind: "relay", bundle_key: "relay-1", statement: "Let $T = TNYWR$.", choices: ["12"] }),
        ];
        const bundles = groupTestBundles(problems);
        const history: CascadeHistoryEntry[] = [
            { problem: problems[0], selectedChoice: null, answer: "6", correct: true, submitted: true, skipped: false },
            { problem: problems[1], selectedChoice: null, answer: "99", correct: false, submitted: true, skipped: false },
        ];

        expect(detectCascadeImpactedIds(history, bundles).size).toBe(0);
    });

    test("does not flag a downstream problem solved correctly, and walks transitively through ungraded intermediates", () => {
        const problems: BundleProblemInput[] = [
            makeProblem({ id: 1, n: 0, coupling_kind: "relay", bundle_key: "relay-1", statement: "Anchor", choices: ["6"] }),
            makeProblem({
                id: 2,
                n: 1,
                coupling_kind: "relay",
                bundle_key: "relay-1",
                statement: "Let $T = TNYWR$.",
                choices: null,
                answer_index: -1,
                answer_status: "source_missing",
            }),
            makeProblem({ id: 3, n: 2, coupling_kind: "relay", bundle_key: "relay-1", statement: "Let $T = TNYWR$.", choices: ["24"] }),
            makeProblem({ id: 4, n: 3, coupling_kind: "relay", bundle_key: "relay-1", statement: "Let $T = TNYWR$.", choices: ["48"] }),
        ];
        const bundles = groupTestBundles(problems);
        const history: CascadeHistoryEntry[] = [
            // #1 missed
            { problem: problems[0], selectedChoice: null, answer: "5", correct: false, submitted: true, skipped: false },
            // #2 ungraded submitted (no official key)
            { problem: problems[1], selectedChoice: null, answer: "10", correct: null, submitted: true, skipped: false },
            // #3 missed -> must trace transitively back through ungraded #2 to missed #1!
            { problem: problems[2], selectedChoice: null, answer: "20", correct: false, submitted: true, skipped: false },
            // #4 solved correctly -> must NOT be flagged!
            { problem: problems[3], selectedChoice: null, answer: "48", correct: true, submitted: true, skipped: false },
        ];

        const impacted = detectCascadeImpactedIds(history, bundles);
        expect([...impacted].sort((a, b) => a - b)).toEqual([2, 3]);
        expect(impacted.has(4)).toBe(false);

        const info = findRelayCascadeInfo(history, bundles);
        expect(info.get(3)).toEqual([
            { problemId: 1, problemNumber: 1, historyIndex: 0, status: "missed", officialAnswer: "6" },
        ]);
    });
});

describe("formatInlineMathAnswer & formatBundleKeyLabel", () => {
    test("formats inline math answers without double-wrapping existing delimiters", () => {
        expect(formatInlineMathAnswer(" 6 ")).toBe("6");
        expect(hasInlineMathDelimiters(formatInlineMathAnswer("6"))).toBe(false);

        expect(formatInlineMathAnswer("\\frac{3}{4}")).toBe("$\\frac{3}{4}$");
        expect(formatInlineMathAnswer("2\\sqrt{3}")).toBe("$2\\sqrt{3}$");
        expect(formatInlineMathAnswer("x^2 + 1")).toBe("$x^2 + 1$");
        expect(formatInlineMathAnswer("$$\\frac{1}{2}$$")).toBe("$\\frac{1}{2}$");

        // Already delimited answers MUST NOT be double-wrapped
        expect(formatInlineMathAnswer("$12$ cm")).toBe("$12$ cm");
        expect(hasInlineMathDelimiters(formatInlineMathAnswer("$12$ cm"))).toBe(true);
        expect(formatInlineMathAnswer("\\(\\pi\\)")).toBe("\\(\\pi\\)");
        expect(formatInlineMathAnswer("\\[x+1\\]")).toBe("\\[x+1\\]");

        // Escaped currency dollar is not an unescaped math delimiter
        expect(formatInlineMathAnswer("\\$5")).toBe("\\$5");
        expect(hasInlineMathDelimiters(formatInlineMathAnswer("\\$5"))).toBe(false);
    });

    test("formats raw bundle keys into human-readable session labels", () => {
        expect(formatBundleKeyLabel("relay-1", "relay")).toBe("Relay 1");
        expect(formatBundleKeyLabel("relay-6-16", "relay")).toBe("Relay (#6, #16)");
        expect(formatBundleKeyLabel("cycle-19-21", "cycle")).toBe("Cycle (#19–#21)");
        expect(formatBundleKeyLabel("shared-8-12", "shared_context")).toBe("Linked Set (#8–#12)");
    });
});

describe("officialAnswerText", () => {
    test("returns trimmed canonical answer when comparable, else null", () => {
        expect(officialAnswerText({ choices: [" 6 "], answer_index: 0, answer_status: "known" })).toBe("6");
        expect(officialAnswerText({ choices: ["A", "B", "12"], answer_index: 2, answer_status: "known" })).toBe("12");
        expect(officialAnswerText({ choices: ["6"], answer_index: 0, answer_status: "source_missing" })).toBeNull();
        expect(officialAnswerText({ choices: ["6"], answer_index: -1, answer_status: "known" })).toBeNull();
        expect(officialAnswerText({ choices: null, answer_index: 0, answer_status: "not_applicable" })).toBeNull();
    });
});
