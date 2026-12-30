import { afterEach, describe, expect, test } from "bun:test";
import type { HostedAllowance } from "#lib/ai/hosted-allowance.js";
import { hostedAllowanceStore } from "./hosted-allowance.svelte";

function makeAllowance(remainingPct: number): HostedAllowance {
    return {
        period: "month",
        periodStart: "2026-12-01",
        resetsOn: "2027-01-01",
        remainingPct,
        credits: 100 - remainingPct,
        creditLimit: 100,
        turns: 10,
        turnLimit: 100,
    };
}

describe("hostedAllowanceStore", () => {
    afterEach(() => {
        hostedAllowanceStore.clear();
    });

    test("caches within TTL and bypasses TTL when force=true", async () => {
        let calls = 0;
        const fetcher = async () => {
            calls += 1;
            return makeAllowance(calls === 1 ? 100 : 75);
        };

        const first = await hostedAllowanceStore.load("user-a", fetcher);
        expect(first?.remainingPct).toBe(100);
        expect(hostedAllowanceStore.forUser("user-a")?.remainingPct).toBe(100);

        const cached = await hostedAllowanceStore.load("user-a", fetcher);
        expect(cached?.remainingPct).toBe(100);
        expect(calls).toBe(1);

        const refreshed = await hostedAllowanceStore.load("user-a", fetcher, { force: true });
        expect(refreshed?.remainingPct).toBe(75);
        expect(hostedAllowanceStore.forUser("user-a")?.remainingPct).toBe(75);
        expect(calls).toBe(2);
    });

    test("seed immediately updates reactive value for that user and isolates other users", () => {
        hostedAllowanceStore.seed("user-a", makeAllowance(40));
        expect(hostedAllowanceStore.forUser("user-a")?.remainingPct).toBe(40);
        expect(hostedAllowanceStore.forUser("user-b")).toBeNull();
        expect(hostedAllowanceStore.forUser(null)).toBeNull();
    });

    test("switching user clears prior user value immediately while new fetch is pending", async () => {
        hostedAllowanceStore.seed("user-a", makeAllowance(80));
        let resolveB!: (val: HostedAllowance | null) => void;
        const pendingB = hostedAllowanceStore.load(
            "user-b",
            () =>
                new Promise((resolve) => {
                    resolveB = resolve;
                }),
        );

        expect(hostedAllowanceStore.forUser("user-a")).toBeNull();
        expect(hostedAllowanceStore.forUser("user-b")).toBeNull();

        resolveB(makeAllowance(55));
        await pendingB;
        expect(hostedAllowanceStore.forUser("user-b")?.remainingPct).toBe(55);
    });
});
