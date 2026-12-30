import { describe, expect, test } from "bun:test";
import { HOSTED_PROVIDER_ID } from "#lib/ai/types.js";
import { isModelReference } from "#lib/ai/schemas.js";
import { presetFor } from "#lib/ai/presets.js";
import {
    HOSTED_PLAN,
    OPENROUTER_MAX_FALLBACKS,
    hostedFallbackOptions,
    hostedLimits,
    hostedOfferReference,
    hostedProviderOptions,
} from "./hosted-plan";

describe("hosted plan", () => {
    test("calls OpenRouter with one public offer and a private fallback route", () => {
        expect(HOSTED_PLAN.preset).toBe("openrouter");
        expect(presetFor(HOSTED_PLAN.preset).baseURL).toBe("https://openrouter.ai/api/v1");
        expect(hostedOfferReference()).toBe(`${HOSTED_PROVIDER_ID}:${HOSTED_PLAN.offer.id}`);
        expect(isModelReference(hostedOfferReference())).toBe(true);
        expect(HOSTED_PLAN.route.length).toBeGreaterThan(0);
        expect(HOSTED_PLAN.route.length).toBeLessThanOrEqual(1 + OPENROUTER_MAX_FALLBACKS);
        expect(HOSTED_PLAN.route[0]).not.toBe(HOSTED_PLAN.offer.id);
        for (const id of HOSTED_PLAN.route) {
            expect(id).toContain("/");
        }
        expect(HOSTED_PLAN.visionRoute.length).toBeGreaterThan(0);
        expect(HOSTED_PLAN.visionRoute.length).toBeLessThanOrEqual(1 + OPENROUTER_MAX_FALLBACKS);
        for (const id of HOSTED_PLAN.visionRoute) {
            expect(id).toContain("/");
        }
    });

    test("fallback extras are the rest of the route, not the primary", () => {
        expect(hostedFallbackOptions(["a"])).toBeUndefined();
        expect(hostedFallbackOptions(["a", "b", "c"])).toEqual({
            models: ["b", "c"],
        });
        expect(hostedFallbackOptions(["a", "b", "c"])).not.toHaveProperty("route");
    });

    test("OpenRouter only accepts three fallbacks", () => {
        expect(hostedFallbackOptions(["a", "b", "c", "d", "e", "f"])).toEqual({
            models: ["b", "c", "d"],
        });
    });

    test("provider options always cap reasoning effort and attach up to three fallbacks", () => {
        expect(hostedProviderOptions(["a"])).toEqual({
            reasoning: { effort: "medium" },
        });
        expect(hostedProviderOptions(["a"])).not.toHaveProperty("models");
        expect(hostedProviderOptions(["a", "b", "c", "d", "e"])).toEqual({
            reasoning: { effort: "medium" },
            models: ["b", "c", "d"],
        });
    });

    test("allowance is a monthly credit and turn cap", () => {
        const limits = hostedLimits();
        expect(limits).toEqual({
            period: "month",
            creditLimit: 500_000,
            turnLimit: 1_000,
            inputWeight: 1,
            outputWeight: 4,
        });
    });
});
