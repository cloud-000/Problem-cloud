import { HOSTED_PROVIDER_ID, type AIPresetId } from "#lib/ai/types.js";

/**
 * What the first-party hosted Coach actually serves. Edit this file to change
 * the offer, OpenRouter fallback order, allowance, and credit weights. The
 * OpenRouter key is the only secret, and the only thing that stays in env.
 *
 * `offer` is the one catalog entry the picker shows. `route` is the OpenRouter
 * model list, tried in order via any-model `providerOptions` (`models`).
 * OpenRouter accepts at most three entries in `models`, so keep `route` at
 * primary + up to three fallbacks. Slugs never appear in the catalog.
 */
export const HOSTED_PLAN = {
    preset: "openrouter" as const satisfies AIPresetId,
    label: "ProblemCloud",
    offer: {
        id: "auto",
        label: "ProblemCloud",
        description: "Picks a model and falls back if one is unavailable.",
    },
    route: [
        "deepseek/deepseek-v4.1-flash-1214",
        "z-ai/glm-5.3:free",
        "nvidia/nemotron-3-ultra-550b-a55b:free",
        "prime-intellect/intellect-4:free",
    ],
    visionRoute: [
        "deepseek/deepseek-v4.1-flash-1214",
        "nvidia/nemotron-3.5-super-vl:free",
        "google/gemma-4-31b-it:free",
        "inclusionai/lingsante-3.1-air-vl",
    ],
    creditLimit: 500_000,
    turnLimit: 1_000,
    period: "month" as const,
    inputWeight: 1,
    outputWeight: 4,
};

export type HostedLimits = Pick<
    typeof HOSTED_PLAN,
    "creditLimit" | "turnLimit" | "period" | "inputWeight" | "outputWeight"
>;

export interface HostedOffer {
    id: string;
    label: string;
    description?: string;
}

export interface HostedConnectionConfig {
    preset: AIPresetId;
    label: string;
    baseURL: string;
    apiKey: string;
    offer: HostedOffer;
    /** OpenRouter model ids, primary first. Not catalogued. Only the first four are sent. */
    route: string[];
    /** OpenRouter vision+tools model ids used when diagram images are attached. Defaults to HOSTED_PLAN.visionRoute. */
    visionRoute?: string[];
}

export function hostedOfferReference(): `${typeof HOSTED_PROVIDER_ID}:${string}` {
    return `${HOSTED_PROVIDER_ID}:${HOSTED_PLAN.offer.id}`;
}

export function hostedLimits(): HostedLimits {
    return {
        creditLimit: HOSTED_PLAN.creditLimit,
        turnLimit: HOSTED_PLAN.turnLimit,
        period: HOSTED_PLAN.period,
        inputWeight: HOSTED_PLAN.inputWeight,
        outputWeight: HOSTED_PLAN.outputWeight,
    };
}

/**
 * any-model `providerOptions` extras for OpenRouter's fallback array. `model` is
 * the primary (first of `route`); these are the rest, capped at three — OpenRouter
 * 400s a longer `models` array. Omitted when there is nothing to fall back to.
 */
export const OPENROUTER_MAX_FALLBACKS = 3;

/**
 * Caps hosted reasoning effort so reasoning-capable models do not burn
 * excessive completion tokens on routine coaching nudges.
 */
export const HOSTED_REASONING_EFFORT = "medium" as const;

export function hostedFallbackOptions(route: string[]): Record<string, unknown> | undefined {
    const fallbacks = route.slice(1, 1 + OPENROUTER_MAX_FALLBACKS);
    if (fallbacks.length === 0) return undefined;
    return { models: fallbacks };
}

/**
 * Full any-model `providerOptions` extras sent on hosted OpenRouter requests:
 * a bounded reasoning effort cap plus up to three fallback models.
 */
export function hostedProviderOptions(route: string[]): Record<string, unknown> {
    return {
        reasoning: { effort: HOSTED_REASONING_EFFORT },
        ...hostedFallbackOptions(route),
    };
}
