import { describe, expect, test } from "bun:test";
import { defaultPracticeSettings } from "#lib/trainer.js";
import type { SeriesOption } from "#lib/practice/presets.js";
import { whiteboardKeyForEntry } from "#lib/practice/session-model.js";
import {
    backfillEntriesFromLegacySubmissions,
    extractLegacyMigrationPlan,
    legacyWorkspaceStorageKey,
    markLegacyMigrationComplete,
} from "#lib/practice/migration.js";

const SERIES: SeriesOption[] = [
    { value: "1", label: "AMC 10" },
    { value: "2", label: "AIME" },
];

function createMemoryStorage() {
    const map = new Map<string, string>();
    return {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
            map.set(k, v);
        },
        removeItem: (k: string) => {
            map.delete(k);
        },
    };
}

describe("legacy practice v1 -> v2 migration", () => {
    test("migrates workspace tracks, >250 attempts, drafts, dismissal flags, and clientKey whiteboard IDs", () => {
        const storage = createMemoryStorage();
        const attempts: Record<string, unknown> = {};
        for (let i = 1; i <= 265; i++) {
            attempts[`att-${i}`] = {
                id: `att-${i}`,
                problemId: 1000 + i,
                canonicalId: 1000 + i,
                sourceLabel: `2020 AIME I #${i}`,
                isRetry: false,
                status: i === 265 ? "open" : i % 2 === 0 ? "solved" : "open",
                draftAnswer: i === 265 ? "123" : "",
                selectedChoice: null,
                eliminatedChoices: [],
                wrongAnswers: i === 265 ? ["a:99"] : [],
                wrongLabels: i === 265 ? ["99"] : [],
                hintsUsed: i === 265 ? 1 : 0,
                assisted: i === 265,
                hasInk: i === 265,
                elapsedMs: i * 1000,
                dismissed: i === 3,
                tracks: ["aime_10_plus"],
                originTrackId: "aime_10_plus",
                createdAt: 1000 + i * 100,
                visitedAt: 1000 + i * 100,
                completedAt: i % 2 === 0 && i !== 265 ? 1000 + i * 100 : null,
                submissionId: i % 2 === 0 && i !== 265 ? i : null,
            };
        }
        attempts["att-deleted-track"] = {
            id: "att-deleted-track",
            problemId: 9001,
            canonicalId: 9001,
            sourceLabel: "2015 AMC 10A #12",
            isRetry: false,
            status: "open",
            draftAnswer: "24",
            selectedChoice: null,
            eliminatedChoices: [],
            wrongAnswers: [],
            wrongLabels: [],
            hintsUsed: 0,
            assisted: false,
            hasInk: false,
            elapsedMs: 5000,
            dismissed: false,
            tracks: [],
            originTrackId: "track-removed-long-ago",
            createdAt: 5000,
            visitedAt: 5000,
            completedAt: null,
            submissionId: null,
        };
        attempts["att-retry"] = {
            id: "att-retry",
            problemId: 777,
            canonicalId: 777,
            sourceLabel: "Retry",
            isRetry: true,
            status: "open",
            draftAnswer: "1",
            originTrackId: "aime_10_plus",
            createdAt: 999999,
            visitedAt: 999999,
        };

        storage.setItem(
            legacyWorkspaceStorageKey("user-1"),
            JSON.stringify({
                version: 1,
                activeTrackId: "aime_10_plus",
                currentAttemptId: "att-265",
                attempts,
                tracks: [
                    {
                        id: "aime_10_plus",
                        kind: "builtin",
                        name: "AIME 10+",
                        settings: null,
                        cursorAttemptId: "att-265",
                        createdAt: 1000,
                        updatedAt: 9000,
                    },
                    {
                        id: "track-geo",
                        kind: "saved",
                        name: "Geometry",
                        settings: { ...defaultPracticeSettings(), topic: ["G"] },
                        cursorAttemptId: null,
                        createdAt: 2000,
                        updatedAt: 2000,
                    },
                ],
            }),
        );

        const plan = extractLegacyMigrationPlan("user-1", SERIES, storage)!;
        expect(plan).not.toBeNull();
        expect(plan.activeLegacyTrackId).toBe("aime_10_plus");

        const aime = plan.sessions.find((s) => s.presetKey === "aime_10_plus")!;
        expect(aime.entries.length).toBe(265);
        expect(aime.currentPosition).toBe(265);
        expect(aime.entries[2]!.dismissed).toBe(true);
        expect(aime.entries[264]!.draftAnswer).toBe("123");
        expect(aime.entries[264]!.clientKey).toBe("att-265");
        expect(
            whiteboardKeyForEntry({
                id: "db-1",
                clientKey: aime.entries[264]!.clientKey,
            }),
        ).toBe("whiteboard:attempt:att-265");

        const geo = plan.sessions.find((s) => s.name === "Geometry");
        expect(geo).toBeDefined();
        expect(geo!.entries).toEqual([]);

        const recovered = plan.sessions.find((s) => s.name === "Recovered practice");
        expect(recovered).toBeDefined();
        expect(recovered!.entries[0]!.problemId).toBe(9001);

        // Idempotent once marked complete
        markLegacyMigrationComplete("user-1", storage);
        expect(extractLegacyMigrationPlan("user-1", SERIES, storage)).toBeNull();
    });

    test("backfills ordered entries from legacy submissions and pending current_problem_id", () => {
        const entries = backfillEntriesFromLegacySubmissions(
            "44",
            [
                {
                    id: 1,
                    problemId: 10,
                    canonicalId: 10,
                    sourceLabel: "2020 AIME I #1",
                    selectedChoice: null,
                    answer: "42",
                    isCorrect: true,
                    skipped: false,
                    hintsUsed: 0,
                    elapsedMs: 15000,
                    createdAt: "2026-08-01T00:00:00.000Z",
                },
                {
                    id: 2,
                    problemId: 11,
                    canonicalId: 11,
                    sourceLabel: "2020 AIME I #2",
                    selectedChoice: null,
                    answer: null,
                    isCorrect: null,
                    skipped: true,
                    hintsUsed: 0,
                    elapsedMs: 3000,
                    createdAt: "2026-08-01T00:05:00.000Z",
                },
            ],
            {
                problemId: 12,
                canonicalId: 12,
                sourceLabel: "2020 AIME I #3",
                elapsedMs: 9000,
            },
        );
        expect(entries.length).toBe(3);
        expect(entries.map((e) => [e.position, e.problemId, e.status])).toEqual([
            [1, 10, "solved"],
            [2, 11, "open"],
            [3, 12, "open"],
        ]);
        expect(entries[2]!.elapsedMs).toBe(9000);
    });
});
