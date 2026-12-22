import { describe, expect, test } from "bun:test";
import type { User } from "@supabase/supabase-js";
import { assertSameOrigin, requireAIUser } from "./security";

describe("AI endpoint security", () => {
    test("accepts exact same-origin writes", () => {
        const request = new Request("https://problemcloud.test/api/ai/chat", {
            method: "POST",
            headers: { origin: "https://problemcloud.test" },
        });
        expect(() => assertSameOrigin(request, new URL(request.url))).not.toThrow();
    });

    test("rejects missing or cross-origin writes", () => {
        const missing = new Request("https://problemcloud.test/api/ai/chat", { method: "POST" });
        const foreign = new Request("https://problemcloud.test/api/ai/chat", {
            method: "POST",
            headers: { origin: "https://attacker.test" },
        });
        expect(() => assertSameOrigin(missing, new URL(missing.url))).toThrow();
        expect(() => assertSameOrigin(foreign, new URL(foreign.url))).toThrow();
    });

    test("requireAIUser reuses locals.user without calling safeGetSession", async () => {
        const mockUser = { id: "user-123" } as User;
        let safeGetSessionCalls = 0;
        const locals = {
            user: mockUser,
            safeGetSession: async () => {
                safeGetSessionCalls += 1;
                return { session: null, user: mockUser };
            },
        } as unknown as App.Locals;

        const user = await requireAIUser(locals);
        expect(user).toBe(mockUser);
        expect(safeGetSessionCalls).toBe(0);
    });

    test("requireAIUser rejects null locals.user without calling safeGetSession", async () => {
        let safeGetSessionCalls = 0;
        const locals = {
            user: null,
            safeGetSession: async () => {
                safeGetSessionCalls += 1;
                return { session: null, user: null };
            },
        } as unknown as App.Locals;

        await expect(requireAIUser(locals)).rejects.toMatchObject({ status: 401 });
        expect(safeGetSessionCalls).toBe(0);
    });

    test("requireAIUser falls back to safeGetSession when locals.user is undefined", async () => {
        const mockUser = { id: "user-456" } as User;
        let safeGetSessionCalls = 0;
        const locals = {
            safeGetSession: async () => {
                safeGetSessionCalls += 1;
                return { session: null, user: mockUser };
            },
        } as unknown as App.Locals;

        const user = await requireAIUser(locals);
        expect(user).toBe(mockUser);
        expect(safeGetSessionCalls).toBe(1);
    });
});
