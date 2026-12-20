import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

const state = Object.assign(<T>(value: T): T => value, {
    snapshot: <T>(value: T): T => structuredClone(value),
});
Object.assign(globalThis, { $state: state });

const { DeferredLoading } = await import("./deferred-loading.svelte.js");

describe("DeferredLoading anti-flicker controller", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    test("shows immediately when delayMs is 0", () => {
        const loader = new DeferredLoading(true, { delayMs: 0 });
        expect(loader.showSkeleton).toBe(true);
        expect(loader.isLoading).toBe(true);
        loader.destroy();
    });

    test("defers skeleton when delayMs > 0", () => {
        const loader = new DeferredLoading(true, { delayMs: 40, minDurationMs: 50 });
        expect(loader.showSkeleton).toBe(false);

        jest.advanceTimersByTime(39);
        expect(loader.showSkeleton).toBe(false);

        jest.advanceTimersByTime(1);
        expect(loader.showSkeleton).toBe(true);
        loader.destroy();
    });

    test("suppresses skeleton completely if loading finishes before delayMs (anti-flicker)", () => {
        const loader = new DeferredLoading(true, { delayMs: 50, minDurationMs: 100 });
        expect(loader.showSkeleton).toBe(false);

        // Fast resolution in 20ms
        jest.advanceTimersByTime(20);
        loader.setLoading(false);

        // Wait past original delay threshold
        jest.advanceTimersByTime(50);
        expect(loader.showSkeleton).toBe(false);
        loader.destroy();
    });

    test("holds skeleton visible for minDurationMs once shown", () => {
        const loader = new DeferredLoading(true, { delayMs: 0, minDurationMs: 60 });
        expect(loader.showSkeleton).toBe(true);

        // Loading finishes almost immediately (10ms)
        jest.advanceTimersByTime(10);
        loader.setLoading(false);

        // Must still be visible to prevent micro-flicker
        expect(loader.showSkeleton).toBe(true);
        jest.advanceTimersByTime(49);
        expect(loader.showSkeleton).toBe(true);

        // Wait for minDurationMs to elapse
        jest.advanceTimersByTime(1);
        expect(loader.showSkeleton).toBe(false);
        loader.destroy();
    });
});
