import { describe, expect, test } from "bun:test";
import { defaultPracticeSettings } from "#lib/trainer.js";
import {
    PRACTICE_HANDOFF_V2_KEY,
    consumePracticeHandoff,
    writePracticeHandoff,
} from "#lib/practice/handoff.js";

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

describe("practice handoff codec", () => {
    test("writes and consumes goal, custom, and review-queue handoffs", () => {
        const storage = createMemoryStorage();
        const settings = { ...defaultPracticeSettings(), topic: ["G"] };

        writePracticeHandoff(
            { kind: "goal", goalId: 42, name: "Goal: Geometry", settings },
            storage,
        );
        const goalHandoff = consumePracticeHandoff(storage);
        expect(goalHandoff).toMatchObject({
            kind: "goal",
            goalId: 42,
            name: "Goal: Geometry",
        });
        expect(consumePracticeHandoff(storage)).toBeNull();

        writePracticeHandoff(
            { kind: "custom", name: "AMC 10 · Algebra", settings },
            storage,
        );
        expect(consumePracticeHandoff(storage)).toMatchObject({
            kind: "custom",
            name: "AMC 10 · Algebra",
        });

        writePracticeHandoff(
            { kind: "review-queue", name: "Re-solve (2)", problemIds: [11, 22] },
            storage,
        );
        expect(consumePracticeHandoff(storage)).toMatchObject({
            kind: "review-queue",
            problemIds: [11, 22],
        });
    });

    test("drops expired handoffs and reads legacy v1 handoffs cleanly", () => {
        const storage = createMemoryStorage();
        storage.setItem(
            PRACTICE_HANDOFF_V2_KEY,
            JSON.stringify({
                kind: "custom",
                name: "Old",
                settings: defaultPracticeSettings(),
                createdAt: 1000,
            }),
        );
        expect(consumePracticeHandoff(storage, 5000, 10_000)).toBeNull();

        storage.setItem(
            "problemcloud:practice:handoff:v1",
            JSON.stringify({
                name: "Legacy queue",
                settings: defaultPracticeSettings(),
                reviewProblemIds: [5, 6],
                createdAt: Date.now(),
            }),
        );
        expect(consumePracticeHandoff(storage)).toMatchObject({
            kind: "review-queue",
            problemIds: [5, 6],
        });
    });
});
