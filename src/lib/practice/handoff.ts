import { normalizePracticeHistory, type PracticeSettings } from "#lib/trainer.js";

export const PRACTICE_HANDOFF_V2_KEY = "problemcloud:practice:handoff:v2";
const LEGACY_PRACTICE_HANDOFF_V1_KEY = "problemcloud:practice:handoff:v1";

export type PracticeHandoff =
    | {
          kind: "goal";
          goalId: number;
          name: string;
          settings: PracticeSettings;
          createdAt: number;
      }
    | {
          kind: "custom";
          name: string;
          settings: PracticeSettings;
          createdAt: number;
      }
    | {
          kind: "review-queue";
          name?: string;
          problemIds: number[];
          createdAt: number;
      };

export type PracticeHandoffInput =
    | Omit<Extract<PracticeHandoff, { kind: "goal" }>, "createdAt">
    | Omit<Extract<PracticeHandoff, { kind: "custom" }>, "createdAt">
    | Omit<Extract<PracticeHandoff, { kind: "review-queue" }>, "createdAt">;

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
    try {
        return typeof globalThis !== "undefined" && "localStorage" in globalThis
            ? globalThis.localStorage
            : null;
    } catch {
        return null;
    }
}

export function writePracticeHandoff(
    handoff: PracticeHandoffInput,
    storage: StorageLike | null = defaultStorage(),
): void {
    try {
        const now = Date.now();
        const payload: PracticeHandoff =
            handoff.kind === "review-queue"
                ? {
                      kind: "review-queue",
                      name: handoff.name,
                      problemIds: [...handoff.problemIds],
                      createdAt: now,
                  }
                : handoff.kind === "goal"
                  ? {
                        kind: "goal",
                        goalId: handoff.goalId,
                        name: handoff.name,
                        settings: normalizePracticeHistory(handoff.settings),
                        createdAt: now,
                    }
                  : {
                        kind: "custom",
                        name: handoff.name,
                        settings: normalizePracticeHistory(handoff.settings),
                        createdAt: now,
                    };
        storage?.setItem(PRACTICE_HANDOFF_V2_KEY, JSON.stringify(payload));
    } catch {
        // Ignore storage errors under SSR or quota limits.
    }
}

export function consumePracticeHandoff(
    storage: StorageLike | null = defaultStorage(),
    maxAgeMs = 5 * 60_000,
    now = Date.now(),
): PracticeHandoff | null {
    try {
        const rawV2 = storage?.getItem(PRACTICE_HANDOFF_V2_KEY);
        if (rawV2) {
            storage?.removeItem(PRACTICE_HANDOFF_V2_KEY);
            const parsed = JSON.parse(rawV2) as Partial<PracticeHandoff> & {
                settings?: PracticeSettings;
            };
            if (typeof parsed.createdAt === "number" && now - parsed.createdAt > maxAgeMs) {
                return null;
            }
            if (parsed.kind === "review-queue") {
                const problemIds = Array.isArray(parsed.problemIds)
                    ? parsed.problemIds.filter(
                          (id): id is number =>
                              typeof id === "number" && Number.isInteger(id) && id > 0,
                      )
                    : [];
                if (problemIds.length === 0) return null;
                return {
                    kind: "review-queue",
                    name: typeof parsed.name === "string" ? parsed.name : undefined,
                    problemIds,
                    createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : now,
                };
            }
            if (
                parsed.kind === "goal" &&
                typeof parsed.goalId === "number" &&
                Number.isSafeInteger(parsed.goalId) &&
                parsed.settings &&
                typeof parsed.settings === "object"
            ) {
                return {
                    kind: "goal",
                    goalId: parsed.goalId,
                    name:
                        typeof parsed.name === "string" && parsed.name.trim()
                            ? parsed.name.trim()
                            : "Goal",
                    settings: normalizePracticeHistory(parsed.settings),
                    createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : now,
                };
            }
            if (
                parsed.kind === "custom" &&
                parsed.settings &&
                typeof parsed.settings === "object"
            ) {
                return {
                    kind: "custom",
                    name:
                        typeof parsed.name === "string" && parsed.name.trim()
                            ? parsed.name.trim()
                            : "Custom",
                    settings: normalizePracticeHistory(parsed.settings),
                    createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : now,
                };
            }
        }

        // Backward-compatible read of any legacy v1 handoff written before upgrade.
        const rawV1 = storage?.getItem(LEGACY_PRACTICE_HANDOFF_V1_KEY);
        if (!rawV1) return null;
        storage?.removeItem(LEGACY_PRACTICE_HANDOFF_V1_KEY);
        const parsedV1 = JSON.parse(rawV1) as {
            name?: string;
            settings?: PracticeSettings;
            reviewProblemIds?: unknown;
            createdAt?: number;
        };
        if (!parsedV1 || typeof parsedV1 !== "object") return null;
        if (typeof parsedV1.createdAt === "number" && now - parsedV1.createdAt > maxAgeMs) {
            return null;
        }
        const reviewProblemIds = Array.isArray(parsedV1.reviewProblemIds)
            ? parsedV1.reviewProblemIds.filter(
                  (id): id is number =>
                      typeof id === "number" && Number.isInteger(id) && id > 0,
              )
            : [];
        if (reviewProblemIds.length > 0) {
            return {
                kind: "review-queue",
                name: typeof parsedV1.name === "string" ? parsedV1.name : undefined,
                problemIds: reviewProblemIds,
                createdAt: typeof parsedV1.createdAt === "number" ? parsedV1.createdAt : now,
            };
        }
        if (!parsedV1.settings || typeof parsedV1.settings !== "object") return null;
        return {
            kind: "custom",
            name:
                typeof parsedV1.name === "string" && parsedV1.name.trim()
                    ? parsedV1.name.trim()
                    : "Custom",
            settings: normalizePracticeHistory(parsedV1.settings),
            createdAt: typeof parsedV1.createdAt === "number" ? parsedV1.createdAt : now,
        };
    } catch {
        return null;
    }
}
