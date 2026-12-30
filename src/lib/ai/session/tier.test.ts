import { describe, expect, test } from "bun:test";
import { COACH_THREAD_KINDS, type CoachThreadKind, type CoachTier } from "./tier";

describe("coach tiers", () => {
    test("storable thread kinds match the two persisted tiers", () => {
        const expected: readonly (CoachTier & CoachThreadKind)[] = ["work", "assist"];
        expect(COACH_THREAD_KINDS).toEqual(expected);
    });
});
