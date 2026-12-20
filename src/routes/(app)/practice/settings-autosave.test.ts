import { afterEach, describe, expect, jest, mock, test } from "bun:test";
import { createSettingsAutosave } from "./settings-autosave";

afterEach(() => {
    jest.useRealTimers();
});

async function settleWrites() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
}

function setup(write = mock(async (_value: { tries: number }) => {})) {
    jest.useFakeTimers();
    const onError = mock(() => {});
    const saver = createSettingsAutosave({ initial: { tries: 2 }, write, onError });
    return { saver, write, onError };
}

describe("trainer settings autosave", () => {
    test("hydration is not written; edits debounce without drawing a problem", async () => {
        const { saver, write } = setup();
        saver.set({ tries: 2 });
        await saver.flush();
        expect(write).not.toHaveBeenCalled();
        saver.set({ tries: 3 });
        jest.advanceTimersByTime(200);
        saver.set({ tries: 4 });
        jest.advanceTimersByTime(299);
        expect(write).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        await saver.flush();
        expect(write.mock.calls).toEqual([[{ tries: 4 }]]);
        saver.dispose();
    });

    test("closing or leaving flushes the latest edit before its debounce", async () => {
        const { saver, write } = setup();
        const form = { tries: 3 };
        saver.set(form);
        form.tries = 5;
        await saver.flush();
        expect(write.mock.calls).toEqual([[{ tries: 3 }]]);
        saver.dispose();
    });

    test("writes are serialized and intermediate drafts are coalesced", async () => {
        const pending = Promise.withResolvers<void>();
        const write = mock(async (value: { tries: number }) => {
            if (value.tries === 3) await pending.promise;
        });
        const { saver } = setup(write);
        saver.set({ tries: 3 });
        const saving = saver.flush();
        await Promise.resolve();
        saver.set({ tries: 4 });
        saver.set({ tries: 5 });
        expect(saver.flush()).toBe(saving);
        expect(write).toHaveBeenCalledTimes(1);
        pending.resolve();
        await saving;
        expect(write.mock.calls).toEqual([[{ tries: 3 }], [{ tries: 5 }]]);
        saver.dispose();
    });

    test("returning to the initial value while a write is pending restores it", async () => {
        const pending = Promise.withResolvers<void>();
        const { saver, write } = setup(
            mock(async (value: { tries: number }) => {
                if (value.tries === 3) await pending.promise;
            }),
        );
        saver.set({ tries: 3 });
        const saving = saver.flush();
        await Promise.resolve();
        saver.set({ tries: 2 });
        pending.resolve();
        await saving;
        expect(write.mock.calls).toEqual([[{ tries: 3 }], [{ tries: 2 }]]);
        saver.dispose();
    });

    test("failed writes remain dirty and retry automatically", async () => {
        let failing = true;
        const { saver, write, onError } = setup(
            mock(async () => {
                if (failing) throw new Error("offline");
            }),
        );
        saver.set({ tries: 3 });
        await saver.flush();
        expect(onError).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(3000);
        await settleWrites();
        expect(write).toHaveBeenCalledTimes(2);
        expect(onError).toHaveBeenCalledTimes(1);
        failing = false;
        jest.advanceTimersByTime(3000);
        await settleWrites();
        expect(write).toHaveBeenCalledTimes(3);
        await saver.flush();
        expect(write).toHaveBeenCalledTimes(3);
        saver.dispose();
    });

    test("unmount finishes queued writes but does not keep retry timers alive", async () => {
        const pending = Promise.withResolvers<void>();
        const { saver, write, onError } = setup(
            mock(async (value: { tries: number }) => {
                if (value.tries === 3) await pending.promise;
                else throw new Error("offline");
            }),
        );
        saver.set({ tries: 3 });
        const saving = saver.flush();
        await Promise.resolve();
        saver.set({ tries: 4 });
        saver.dispose();
        pending.resolve();
        await saving;
        expect(write).toHaveBeenCalledTimes(2);
        jest.advanceTimersByTime(10000);
        await Promise.resolve();
        expect(write).toHaveBeenCalledTimes(2);
        expect(onError).not.toHaveBeenCalled();
    });
});
