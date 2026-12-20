import { describe, expect, test } from "bun:test";
import { promoteTier, threadKindFor, tierForPresentation, tierPersists } from "./tier";

describe("coach tiers", () => {
    test("the presentation decides the tier", () => {
        expect(tierForPresentation("panel")).toBe("assist");
        expect(tierForPresentation("inline")).toBe("work");
    });

    test("the /coach page is the panel's full-screen twin, not a fourth tier", () => {
        // Anchored to nothing, so it must never resolve to `work` — that would file an
        // unanchored thread into the sessionless anchor slot.
        expect(tierForPresentation("page")).toBe("assist");
    });

    test("both assist and work threads persist when saving is enabled", () => {
        expect(tierPersists("assist")).toBe(true);
        expect(tierPersists("work")).toBe(true);
        expect(threadKindFor("assist")).toBe("assist");
        expect(threadKindFor("work")).toBe("work");
    });

    test("a persisted thread keeps its tier", () => {
        // No assist → work promotion: starting practice from an assist thread opens a
        // *new* work thread and leaves this one alone.
        expect(promoteTier("assist", "work")).toBe("assist");
        expect(promoteTier("work", "assist")).toBe("work");
    });
});
