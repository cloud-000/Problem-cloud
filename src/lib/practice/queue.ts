import type {
    PracticeResult,
    PracticeSession,
    PracticeSettings,
} from "#lib/trainer.js";
import type { TrainerDataSource } from "#lib/trainer-data-source.js";
import {
    aime10PlusFallbackOrder,
    buildAime10PlusSlotSettings,
    chooseAime10PlusSlot,
    selectionKey,
    type Aime10PlusSlot,
    type BuiltInPresetId,
    type SeriesOption,
} from "#lib/practice/presets.js";

export type QueuedPracticeDraw = PracticeResult & {
    slot?: Aime10PlusSlot;
    preset?: BuiltInPresetId | null;
};

export interface PracticeQueueOptions {
    session: PracticeSession;
    source: TrainerDataSource;
    series: () => readonly SeriesOption[];
    ratingCenter?: () => number | null;
    targetBufferSize?: number;
    year?: number;
    random?: () => number;
}

const MAX_RECENT_SLOTS = 8;
const ALL_AIME_SLOTS: readonly Aime10PlusSlot[] = [
    "warm_up",
    "core",
    "stretch",
];

function cloneSettings(settings: PracticeSettings): PracticeSettings {
    // Plain-JSON clone safely unwraps Svelte 5 `$state` Proxies, which throw
    // DataCloneError under `structuredClone`.
    return JSON.parse(JSON.stringify(settings)) as PracticeSettings;
}

function canonicalIdOf(problem: { id: number; canonical_id?: number | null }): number {
    return problem.canonical_id ?? problem.id;
}

function selectionSignature(
    settings: PracticeSettings,
    preset: BuiltInPresetId | null,
): string {
    return `${preset ?? ""}:${selectionKey(settings)}`;
}

export function createPracticeQueue(options: PracticeQueueOptions) {
    const targetBufferSize = Math.max(1, Math.round(options.targetBufferSize ?? 3));

    let generation = 0;
    let currentSettings: PracticeSettings | null = null;
    let currentPreset: BuiltInPresetId | null = null;
    let currentSignature: string | null = null;
    let buffer: QueuedPracticeDraw[] = [];
    let exhausted = false;
    let recentSlots: Aime10PlusSlot[] = [];
    let exhaustedSlots = new Set<Aime10PlusSlot>();
    let attemptedFixedIds = new Set<number>();
    let takenIds = new Set<number>();
    let inFlight: { generation: number; promise: Promise<void> } | null = null;

    function isFixedList(settings: PracticeSettings | null): boolean {
        return settings?.problemIds != null;
    }

    function buildShadowSession(bypassSessionShown = false): PracticeSession {
        const shownIds = bypassSessionShown
            ? new Set<number>()
            : new Set(options.session.shownIds);
        for (const id of takenIds) {
            shownIds.add(id);
        }
        for (const item of buffer) {
            if (item.problem) {
                shownIds.add(canonicalIdOf(item.problem));
            }
        }
        return {
            shownIds,
            drawIndex: options.session.drawIndex + buffer.length,
        };
    }

    function recordRecentSlot(slot: Aime10PlusSlot): void {
        recentSlots.push(slot);
        if (recentSlots.length > MAX_RECENT_SLOTS) {
            recentSlots.splice(0, recentSlots.length - MAX_RECENT_SLOTS);
        }
    }

    async function drawSingleForSettings(
        settings: PracticeSettings,
        shadow: PracticeSession,
    ): Promise<PracticeResult | null> {
        if (options.source.drawBatch && !settings.adaptive) {
            const batch = await options.source.drawBatch(settings, shadow, 1);
            for (const item of batch) {
                if (item.problem && !shadow.shownIds.has(canonicalIdOf(item.problem))) {
                    return item;
                }
            }
            return null;
        }
        const result = await options.source.queryProblems({
            settings,
            session: shadow,
            ratingCenter: options.ratingCenter?.() ?? null,
        });
        if (result.problem && !shadow.shownIds.has(canonicalIdOf(result.problem))) {
            return result;
        }
        return null;
    }

    /**
     * Explicit `problemIds` (such as a blind review pass) deliberately bypass
     * ordinary new-problem `session.shownIds` exclusions so a problem you
     * previously attempted can always be retried. Only dedupe within this pass.
     */
    async function refillFixedProblemIds(
        gen: number,
        settings: PracticeSettings,
        preset: BuiltInPresetId | null,
        desiredBufferSize: number,
    ): Promise<void> {
        const ids = settings.problemIds ?? [];
        const shadow = buildShadowSession(true);

        for (const id of ids) {
            if (gen !== generation || buffer.length >= desiredBufferSize) return;
            if (shadow.shownIds.has(id) || attemptedFixedIds.has(id)) continue;

            attemptedFixedIds.add(id);
            const loaded = await options.source.getProblem(id);
            if (gen !== generation) return;
            if (!loaded?.problem || !loaded.problem.statement?.trim()) continue;

            const canonical = canonicalIdOf(loaded.problem);
            if (shadow.shownIds.has(canonical)) continue;

            shadow.shownIds.add(canonical);
            buffer.push({
                problem: loaded.problem,
                progress: loaded.progress,
                source: "review",
                preset,
            });
        }

        if (gen !== generation) return;
        const remaining = ids.some(
            (id) => !shadow.shownIds.has(id) && !attemptedFixedIds.has(id),
        );
        if (!remaining && buffer.length < desiredBufferSize) {
            exhausted = true;
        }
    }

    async function refillAime10Plus(
        gen: number,
        settings: PracticeSettings,
        desiredBufferSize: number,
    ): Promise<void> {
        const seriesList = options.series();
        const eligibleSlots = ALL_AIME_SLOTS.filter(
            (slot) =>
                !exhaustedSlots.has(slot) &&
                buildAime10PlusSlotSettings(slot, seriesList, settings, options.year) !=
                    null,
        );

        while (gen === generation && buffer.length < desiredBufferSize) {
            const availableSlots = eligibleSlots.filter(
                (slot) => !exhaustedSlots.has(slot),
            );
            if (availableSlots.length === 0) {
                exhausted = true;
                return;
            }

            const primary = chooseAime10PlusSlot({
                drawIndex: options.session.drawIndex + buffer.length,
                recentSlots,
                availableSlots,
                random: options.random,
            });
            if (!primary) {
                exhausted = true;
                return;
            }

            const shadow = buildShadowSession();
            let stepFilled = false;

            for (const candidateSlot of aime10PlusFallbackOrder(primary)) {
                if (gen !== generation) return;
                if (!availableSlots.includes(candidateSlot)) continue;
                const slotSettings = buildAime10PlusSlotSettings(
                    candidateSlot,
                    seriesList,
                    settings,
                    options.year,
                );
                if (!slotSettings) {
                    exhaustedSlots.add(candidateSlot);
                    continue;
                }

                const drawn = await drawSingleForSettings(slotSettings, shadow);
                if (gen !== generation) return;

                if (drawn?.problem) {
                    buffer.push({
                        ...drawn,
                        slot: candidateSlot,
                        preset: "aime_10_plus",
                    });
                    recordRecentSlot(candidateSlot);
                    stepFilled = true;
                    break;
                }

                exhaustedSlots.add(candidateSlot);
            }

            if (!stepFilled) {
                exhausted = true;
                return;
            }
        }
    }

    async function refillStandard(
        gen: number,
        settings: PracticeSettings,
        preset: BuiltInPresetId | null,
        desiredBufferSize: number,
    ): Promise<void> {
        if (options.source.drawBatch && !settings.adaptive) {
            const shadow = buildShadowSession();
            const batch = await options.source.drawBatch(
                settings,
                shadow,
                targetBufferSize,
            );
            if (gen !== generation) return;

            let added = 0;
            for (const item of batch) {
                if (!item.problem) continue;
                const canonical = canonicalIdOf(item.problem);
                if (shadow.shownIds.has(canonical)) continue;
                shadow.shownIds.add(canonical);
                buffer.push({ ...item, preset });
                added += 1;
                if (buffer.length >= targetBufferSize) break;
            }
            if (added === 0) {
                exhausted = true;
            }
            return;
        }

        while (gen === generation && buffer.length < desiredBufferSize) {
            const shadow = buildShadowSession();
            const result = await options.source.queryProblems({
                settings,
                session: shadow,
                ratingCenter: options.ratingCenter?.() ?? null,
            });
            if (gen !== generation) return;

            if (!result.problem || shadow.shownIds.has(canonicalIdOf(result.problem))) {
                exhausted = true;
                return;
            }
            buffer.push({ ...result, preset });
        }
    }

    async function runRefill(gen: number, desiredBufferSize: number): Promise<void> {
        const settings = currentSettings;
        const preset = currentPreset;
        if (!settings || gen !== generation || exhausted) return;

        if (settings.problemIds != null) {
            await refillFixedProblemIds(gen, settings, preset, desiredBufferSize);
            return;
        }
        if (preset === "aime_10_plus") {
            await refillAime10Plus(gen, settings, desiredBufferSize);
            return;
        }
        await refillStandard(gen, settings, preset, desiredBufferSize);
    }

    function startRefill(desiredBufferSize: number): Promise<void> {
        const gen = generation;
        if (inFlight && inFlight.generation === gen) {
            return inFlight.promise;
        }
        const promise = runRefill(gen, desiredBufferSize).finally(() => {
            if (inFlight?.promise === promise) {
                inFlight = null;
            }
        });
        inFlight = { generation: gen, promise };
        return promise;
    }

    function configure(
        settings: PracticeSettings,
        preset: BuiltInPresetId | null,
    ): void {
        const nextSignature = selectionSignature(settings, preset);
        if (currentSignature === nextSignature) {
            currentSettings = cloneSettings(settings);
            currentPreset = preset;
            return;
        }

        generation += 1;
        currentSettings = cloneSettings(settings);
        currentPreset = preset;
        currentSignature = nextSignature;
        buffer = [];
        exhausted = false;
        recentSlots = [];
        exhaustedSlots = new Set<Aime10PlusSlot>();
        attemptedFixedIds = new Set<number>();
        takenIds = new Set<number>();
        inFlight = null;
    }

    async function warm(): Promise<void> {
        const gen = generation;
        if (!currentSettings || exhausted) return;
        try {
            if (inFlight && inFlight.generation === gen) {
                await inFlight.promise;
            }
            if (gen !== generation || exhausted || buffer.length >= targetBufferSize) {
                return;
            }
            await startRefill(targetBufferSize);
        } catch {
            // Background prefetch errors stay silent so foreground take() can retry and surface them.
        }
    }

    async function take(): Promise<QueuedPracticeDraw> {
        const gen = generation;
        if (!currentSettings) {
            return { problem: null, source: "practice", progress: null, preset: currentPreset };
        }
        const bypassSessionShown = isFixedList(currentSettings);

        while (true) {
            while (buffer.length > 0) {
                const next = buffer.shift()!;
                if (next.problem) {
                    const cid = canonicalIdOf(next.problem);
                    const blocked = bypassSessionShown
                        ? takenIds.has(cid)
                        : options.session.shownIds.has(cid) || takenIds.has(cid);
                    if (!blocked) {
                        takenIds.add(cid);
                        if (!exhausted && buffer.length < Math.max(1, targetBufferSize - 1)) {
                            void warm();
                        }
                        return next;
                    }
                }
            }

            if (exhausted || gen !== generation) {
                return {
                    problem: null,
                    source: "practice",
                    progress: null,
                    preset: currentPreset,
                };
            }

            if (inFlight && inFlight.generation === gen) {
                await inFlight.promise;
            } else {
                await startRefill(1);
            }

            if (gen !== generation) {
                return {
                    problem: null,
                    source: "practice",
                    progress: null,
                    preset: currentPreset,
                };
            }
        }
    }

    function clear(): void {
        generation += 1;
        buffer = [];
        exhausted = false;
        exhaustedSlots = new Set<Aime10PlusSlot>();
        attemptedFixedIds = new Set<number>();
        takenIds = new Set<number>();
        inFlight = null;
    }

    function bufferedCount(): number {
        return buffer.length;
    }

    return {
        configure,
        take,
        warm,
        clear,
        bufferedCount,
    };
}
