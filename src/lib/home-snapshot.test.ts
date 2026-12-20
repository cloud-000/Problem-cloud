import { describe, expect, test } from "bun:test";
import { emptyOnboarding } from "#lib/onboarding/index.js";
import {
    clearHomeSnapshot,
    readHomeSnapshot,
    writeHomeSnapshot,
    type HomeSnapshotData,
} from "./home-snapshot";

function memoryStorage() {
    const map = new Map<string, string>();
    return {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => {
            map.set(key, value);
        },
        removeItem: (key: string) => {
            map.delete(key);
        },
    };
}

const SAMPLE_DATA: HomeSnapshotData = {
    rating: { rating: 1620, rd: 65, matches: 14, last_match_at: "2026-10-01T00:00:00Z" },
    summary: {
        total: 100,
        unseen: 82,
        seen: 18,
        attempted: 14,
        skipped_only: 0,
        review_due: 2,
        unassessed: 2,
        needs_work: 3,
        learning: 4,
        confident: 5,
        no_plan: 90,
        working: 5,
        revisit: 2,
        later: 2,
        ignored: 1,
    },
    paceSubmissions: [],
    userDebriefs: [],
    activeSession: null,
    onboarding: { ...emptyOnboarding(), welcomeStatus: "completed" },
    hasAnyGoal: false,
    hasCoachConversation: false,
    goals: [],
    goalResults: null,
    goalNowIso: null,
    seriesNames: [["1", "AMC 10"]],
};

describe("home SWR snapshot", () => {
    test("round-trips for the owning user and rejects other users or expired entries", () => {
        const storage = memoryStorage();
        const now = 1_700_000_000_000;
        writeHomeSnapshot("user-a", SAMPLE_DATA, { storage, now });

        const hit = readHomeSnapshot("user-a", { storage, now: now + 60_000 });
        expect(hit?.rating?.rating).toBe(1620);
        expect(hit?.seriesNames).toEqual([["1", "AMC 10"]]);

        expect(readHomeSnapshot("user-b", { storage, now: now + 60_000 })).toBeNull();
        expect(readHomeSnapshot("user-a", { storage, now: now + 25 * 60 * 60 * 1000 })).toBeNull();

        clearHomeSnapshot(storage);
        expect(readHomeSnapshot("user-a", { storage, now })).toBeNull();
    });
});
