import { describe, expect, test } from "bun:test";
import { createDebriefAutosave, type DebriefSaveStatus } from "./debrief-autosave";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Draft = {
    bottleneck: string | null;
    takeaway: string;
};

describe("createDebriefAutosave", () => {
    test("coalesces rapid text edits and stays in saved status", async () => {
        const writes: Draft[] = [];
        const statuses: DebriefSaveStatus[] = [];

        const writer = createDebriefAutosave<Draft>({
            initial: { bottleneck: null, takeaway: "" },
            delayMs: 25,
            write: async (draft) => {
                writes.push(draft);
            },
            onStatus: (status) => {
                statuses.push(status);
            },
        });

        writer.update({ bottleneck: null, takeaway: "Use" });
        writer.update({ bottleneck: null, takeaway: "Use sym" });
        writer.update({ bottleneck: null, takeaway: "Use symmetry" });

        expect(writes).toEqual([]);
        await sleep(50);

        expect(writes).toEqual([{ bottleneck: null, takeaway: "Use symmetry" }]);
        expect(statuses).toEqual(["saving", "saved"]);
        expect(writer.isDirty()).toBe(false);
    });

    test("immediate updates flush right away and cancel pending debounce", async () => {
        const writes: Draft[] = [];
        const writer = createDebriefAutosave<Draft>({
            initial: { bottleneck: null, takeaway: "" },
            delayMs: 500,
            write: async (draft) => {
                writes.push(draft);
            },
        });

        writer.update({ bottleneck: null, takeaway: "Check parity" });
        writer.update({ bottleneck: "missed_insight", takeaway: "Check parity" }, { immediate: true });
        await writer.flush();

        expect(writes).toEqual([{ bottleneck: "missed_insight", takeaway: "Check parity" }]);
    });

    test("serializes edits made while a write is in flight so nothing is lost", async () => {
        const writes: Draft[] = [];
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });

        const writer = createDebriefAutosave<Draft>({
            initial: { bottleneck: null, takeaway: "" },
            delayMs: 500,
            write: async (draft) => {
                writes.push(draft);
                if (writes.length === 1) {
                    await firstGate;
                }
            },
        });

        writer.update({ bottleneck: "slow_approach", takeaway: "" }, { immediate: true });
        await sleep(5);
        expect(writes).toEqual([{ bottleneck: "slow_approach", takeaway: "" }]);

        // User keeps typing while the first save is still in flight.
        writer.update({ bottleneck: "slow_approach", takeaway: "Spot telescoping" });
        releaseFirst();
        await writer.flush();

        expect(writes).toEqual([
            { bottleneck: "slow_approach", takeaway: "" },
            { bottleneck: "slow_approach", takeaway: "Spot telescoping" },
        ]);
    });

    test("reverting back to the saved value cancels pending write", async () => {
        const writes: Draft[] = [];
        const writer = createDebriefAutosave<Draft>({
            initial: { bottleneck: null, takeaway: "Keep this" },
            delayMs: 25,
            write: async (draft) => {
                writes.push(draft);
            },
        });

        writer.update({ bottleneck: null, takeaway: "Keep this edited" });
        writer.update({ bottleneck: null, takeaway: "Keep this" });
        await sleep(45);

        expect(writes).toEqual([]);
        expect(writer.isDirty()).toBe(false);
    });

    test("surfaces error status and retries cleanly on flush", async () => {
        let shouldFail = true;
        const statuses: Array<[DebriefSaveStatus, string | null]> = [];
        const writes: Draft[] = [];

        const writer = createDebriefAutosave<Draft>({
            initial: { bottleneck: null, takeaway: "" },
            delayMs: 500,
            write: async (draft) => {
                writes.push(draft);
                if (shouldFail) throw new Error("Network down");
            },
            onStatus: (status, err) => {
                statuses.push([status, err]);
            },
        });

        writer.update({ bottleneck: "misread", takeaway: "" }, { immediate: true });
        const firstOk = await writer.flush();
        expect(firstOk).toBe(false);
        expect(statuses).toEqual([
            ["saving", null],
            ["error", "Network down"],
        ]);
        expect(writer.isDirty()).toBe(true);

        shouldFail = false;
        const retryOk = await writer.flush();
        expect(retryOk).toBe(true);
        expect(statuses).toEqual([
            ["saving", null],
            ["error", "Network down"],
            ["saving", null],
            ["saved", null],
        ]);
        expect(writes).toHaveLength(2);
    });

    test("dispose flushes any pending draft even after unmount", async () => {
        const writes: Draft[] = [];
        const writer = createDebriefAutosave<Draft>({
            initial: { bottleneck: null, takeaway: "" },
            delayMs: 500,
            write: async (draft) => {
                writes.push(draft);
            },
        });

        writer.update({ bottleneck: null, takeaway: "Save before unmount" });
        writer.dispose();
        await sleep(10);

        expect(writes).toEqual([{ bottleneck: null, takeaway: "Save before unmount" }]);
    });

    test("per-update delayMs coalesces rapid discrete toggles into one write", async () => {
        const writes: Draft[] = [];
        const writer = createDebriefAutosave<Draft>({
            initial: { bottleneck: null, takeaway: "" },
            delayMs: 500,
            write: async (draft) => {
                writes.push(draft);
            },
        });

        writer.update({ bottleneck: "slow_approach", takeaway: "" }, { delayMs: 25 });
        writer.update({ bottleneck: "missed_insight", takeaway: "" }, { delayMs: 25 });
        expect(writes).toEqual([]);

        await sleep(50);
        expect(writes).toEqual([{ bottleneck: "missed_insight", takeaway: "" }]);
    });

    test("syncExternal updates clean baseline without firing a write", async () => {
        const writes: Draft[] = [];
        const writer = createDebriefAutosave<Draft>({
            initial: { bottleneck: null, takeaway: "" },
            delayMs: 25,
            write: async (draft) => {
                writes.push(draft);
            },
        });

        writer.syncExternal({ bottleneck: "algebra_slip", takeaway: "Check sign" });
        writer.update({ bottleneck: "algebra_slip", takeaway: "Check sign" }, { immediate: true });
        await writer.flush();

        expect(writes).toEqual([]);
    });
});
