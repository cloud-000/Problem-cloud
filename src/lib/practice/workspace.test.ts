import { describe, expect, test } from "bun:test";
import type { ProblemRow } from "#lib/library.js";
import { defaultPracticeSettings } from "#lib/trainer.js";
import { buildTrackSettings, type SeriesOption } from "#lib/practice/tracks.js";
import { SAVED_SELECTIONS_STORAGE_KEY } from "#lib/practice/saved-selections.js";
import {
    CASUAL_SKIP_WINDOW_MS,
    CUSTOM_TRACK_ID,
    MEANINGFUL_WORK_MS,
    activateAttempt,
    advanceUnfinishedPass,
    attemptStatusLabel,
    canStepBack,
    canStepForward,
    clearCasualSkips,
    consumePracticeHandoff,
    createAttemptForProblem,
    createBlankWorkspace,
    dismissAttemptFromQueue,
    exitUnfinishedPass,
    finalizeAttempt,
    findDuplicateTrack,
    findLatestAttemptForProblem,
    findOpenAttemptForProblem,
    findResumableAttemptForTrack,
    getUnfinishedQueue,
    isMeaningfulWork,
    isQueuedUnfinished,
    loadPracticeWorkspace,
    markAttemptSkipped,
    removeTrack,
    saveOrPromoteTrack,
    savePracticeWorkspace,
    startUnfinishedPass,
    stepBack,
    stepForward,
    validTrackCursor,
    writePracticeHandoff,
} from "#lib/practice/workspace.js";

const SERIES: SeriesOption[] = [
    { value: "1", label: "AMC 10" },
    { value: "2", label: "AIME" },
];

function makeProblem(
    id: number,
    n = 7,
    seriesId = 2,
    name = "2020 AIME I",
    extra?: { topic?: string; year?: number; rating?: number },
): ProblemRow {
    return {
        id,
        canonical_id: null,
        n,
        topic: extra?.topic ?? null,
        rating: extra?.rating != null ? { rating: extra.rating, rd: 60, attempts: 10 } : null,
        statement: `Problem ${id}`,
        tests: { id: 10, name, series_id: seriesId, year: extra?.year ?? 2020 },
    } as unknown as ProblemRow;
}

function makeMemoryStorage() {
    const map = new Map<string, string>();
    return {
        map,
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
            map.set(k, v);
        },
        removeItem: (k: string) => {
            map.delete(k);
        },
    };
}

describe("practice workspace", () => {
    test("per-track cursors resume open work while sharing the underlying problem attempt", () => {
        const state = createBlankWorkspace(1000);
        const p1 = makeProblem(101, 8, 2, "2020 AIME I", { topic: "G" }); // #9 AIME Geometry
        const p2 = makeProblem(102, 2, 2, "2020 AIME I", { topic: "A" }); // #3 AIME Algebra

        // Work on p1 in AIME 10+
        const a1 = createAttemptForProblem(state, p1, { trackId: "aime_10_plus", now: 1000 });
        activateAttempt(state, a1.id, { rememberBack: false, trackId: "aime_10_plus", now: 1000 });
        a1.draftAnswer = "12";
        a1.edited = true;

        // Switch to Warm up and work on p2
        const a2 = createAttemptForProblem(state, p2, { trackId: "warm_up", now: 2000 });
        activateAttempt(state, a2.id, { rememberBack: true, trackId: "warm_up", now: 2000 });
        a2.draftAnswer = "22";
        a2.edited = true;

        // Switching back to AIME 10+ finds a1 intact with draft 12
        const resumeAime = validTrackCursor(state, "aime_10_plus", SERIES, 2026);
        expect(resumeAime?.id).toBe(a1.id);
        expect(resumeAime?.draftAnswer).toBe("12");

        // Create a saved custom track whose scope (#6–12 AIME) includes p1 (#9) but not p2 (#3)
        const baseAime = buildTrackSettings("aime_10_plus", SERIES, { year: 2026 })!;
        const geoSettings = {
            ...baseAime,
            seriesScopes: {
                "2": {
                    ...baseAime.seriesScopes!["2"],
                    problemNumbers: [6, 12] as [number, number],
                },
            },
            topic: ["G"],
        };
        const { track: geoTrack, matchedExisting } = saveOrPromoteTrack(state, {
            mode: "persist",
            name: "AIME Geometry",
            settings: geoSettings,
            series: SERIES,
            year: 2026,
            now: 3000,
        });
        expect(matchedExisting).toBe(false);

        // Resuming the new custom track shares a1 directly (same attempt, not a duplicate!)
        const shared = findResumableAttemptForTrack(state, geoTrack.id, SERIES, 2026);
        expect(shared?.id).toBe(a1.id);
        activateAttempt(state, shared!.id, { trackId: geoTrack.id, now: 3100 });
        shared!.draftAnswer = "145";

        // Both tracks point to the updated draft, and solving once closes both cursors
        expect(validTrackCursor(state, "aime_10_plus", SERIES, 2026)?.draftAnswer).toBe("145");
        finalizeAttempt(state, a1.id, { status: "solved", elapsedMs: 60_000, hintsUsed: 0, now: 4000 });
        expect(validTrackCursor(state, "aime_10_plus", SERIES, 2026)).toBeNull();
        expect(validTrackCursor(state, geoTrack.id, SERIES, 2026)).toBeNull();
    });

    test("duplicate filter detection matches built-in and saved tracks regardless of name", () => {
        const state = createBlankWorkspace(1000);
        const warmSettings = buildTrackSettings("warm_up", SERIES, { year: 2026 })!;
        expect(findDuplicateTrack(state, warmSettings, SERIES, null, 2026)?.id).toBe("warm_up");

        const customSettings = {
            ...warmSettings,
            topic: ["C", "G"],
        };
        const created = saveOrPromoteTrack(state, {
            mode: "persist",
            name: "Geo + Combo",
            settings: customSettings,
            series: SERIES,
            year: 2026,
        });
        expect(created.matchedExisting).toBe(false);

        // Same filters in different order match the saved track
        const sameDiffOrder = {
            ...warmSettings,
            topic: ["G", "C"],
            focusMode: true,
        };
        const dup = findDuplicateTrack(state, sameDiffOrder, SERIES, null, 2026);
        expect(dup?.id).toBe(created.track.id);

        // Editing the track excludes itself from duplicate detection
        expect(findDuplicateTrack(state, sameDiffOrder, SERIES, created.track.id, 2026)).toBeNull();
    });

    test("temporary custom track can be promoted to saved and removing a track keeps attempts", () => {
        const state = createBlankWorkspace(1000);
        const settings = { ...defaultPracticeSettings(), topic: ["N"] };
        const temp = saveOrPromoteTrack(state, {
            mode: "temporary",
            settings,
            series: SERIES,
            now: 1000,
        });
        expect(temp.track.id).toBe(CUSTOM_TRACK_ID);

        const a = createAttemptForProblem(state, makeProblem(50), { trackId: CUSTOM_TRACK_ID, now: 1100 });
        activateAttempt(state, a.id, { trackId: CUSTOM_TRACK_ID, now: 1100 });

        const promoted = saveOrPromoteTrack(state, {
            mode: "persist",
            name: "Number Theory",
            settings,
            series: SERIES,
            now: 1200,
        });
        expect(promoted.matchedExisting).toBe(false);
        expect(promoted.track.kind).toBe("saved");
        expect(promoted.track.cursorAttemptId).toBe(a.id);
        expect(state.tracks.some((t) => t.id === CUSTOM_TRACK_ID)).toBe(false);
        expect(state.activeTrackId).toBe(promoted.track.id);

        expect(removeTrack(state, promoted.track.id)).toBe(true);
        expect(state.activeTrackId).toBe("aime_10_plus");
        expect(state.attempts[a.id]).toBeDefined();
    });

    test("skipping preserves work, orders meaningful work ahead of casual skips, and runs return pass", () => {
        const t0 = 10_000;
        const state = createBlankWorkspace(t0);

        const aCasual = createAttemptForProblem(state, makeProblem(1), { trackId: "aime_10_plus", now: t0 });
        activateAttempt(state, aCasual.id, { rememberBack: false, trackId: "aime_10_plus", now: t0 });
        markAttemptSkipped(state, aCasual.id, t0 + 1000);

        const aDraft = createAttemptForProblem(state, makeProblem(2), { trackId: "aime_10_plus", now: t0 + 2000 });
        activateAttempt(state, aDraft.id, { rememberBack: true, trackId: "aime_10_plus", now: t0 + 2000 });
        aDraft.draftAnswer = "42";
        aDraft.edited = true;
        markAttemptSkipped(state, aDraft.id, t0 + 3000);

        const aTime = createAttemptForProblem(state, makeProblem(3), { trackId: "aime_10_plus", now: t0 + 4000 });
        activateAttempt(state, aTime.id, { rememberBack: true, trackId: "aime_10_plus", now: t0 + 4000 });
        aTime.elapsedMs = MEANINGFUL_WORK_MS;

        expect(isMeaningfulWork(aCasual)).toBe(false);
        expect(isMeaningfulWork(aDraft)).toBe(true);
        expect(isMeaningfulWork(aTime)).toBe(true);

        const queue = getUnfinishedQueue(state, { now: t0 + 5000 });
        // Meaningful work first in chronological FIFO order (aDraft started before aTime), then casual skips
        expect(queue.map((x) => x.id)).toEqual([aDraft.id, aTime.id, aCasual.id]);

        // Casual skip falls out after 7 days; meaningful work remains
        expect(isQueuedUnfinished(aCasual, t0 + 1000 + CASUAL_SKIP_WINDOW_MS + 1)).toBe(false);
        expect(isQueuedUnfinished(aDraft, t0 + 1000 + CASUAL_SKIP_WINDOW_MS + 1)).toBe(true);

        // Start return pass -> visits meaningful items first in FIFO order, Previous works inside pass, Exit restores home
        const first = startUnfinishedPass(state, { now: t0 + 6000 });
        expect(first?.id).toBe(aDraft.id);
        expect(canStepBack(state)).toBe(false);

        const second = advanceUnfinishedPass(state, t0 + 7000);
        expect(second.done).toBe(false);
        expect(second.attempt?.id).toBe(aTime.id);
        expect(canStepBack(state)).toBe(true);

        const backToFirst = stepBack(state, t0 + 8000);
        expect(backToFirst?.id).toBe(aDraft.id);
        expect(canStepForward(state)).toBe(true);

        const forwardToSecond = stepForward(state, t0 + 8500);
        expect(forwardToSecond?.id).toBe(aTime.id);
        expect(canStepForward(state)).toBe(false);

        const home = exitUnfinishedPass(state, t0 + 9000);
        expect(state.pass).toBeNull();
        expect(home?.id).toBe(aTime.id);

        // Clear casual skips removes only aCasual, keeping meaningful drafts
        const cleared = clearCasualSkips(state, { now: t0 + 9000 });
        expect(cleared).toBe(1);
        expect(aCasual.dismissed).toBe(true);
        expect(aDraft.dismissed).toBe(false);
        dismissAttemptFromQueue(state, aDraft.id);
        expect(aDraft.dismissed).toBe(true);
    });

    test("opening a solved attempt while a blind retry is open marks the retry assisted", () => {
        const state = createBlankWorkspace(1000);
        const p = makeProblem(77);
        const orig = createAttemptForProblem(state, p, { trackId: "aime_10_plus", now: 1000 });
        activateAttempt(state, orig.id, { rememberBack: false, trackId: "aime_10_plus", now: 1000 });
        finalizeAttempt(state, orig.id, { status: "revealed", elapsedMs: 30_000, hintsUsed: 0, now: 2000 });
        expect(attemptStatusLabel(orig)).toBe("Solution viewed");

        const retry = createAttemptForProblem(state, p, { trackId: "aime_10_plus", isRetry: true, now: 3000 });
        activateAttempt(state, retry.id, { trackId: "aime_10_plus", attachToTrack: false, now: 3000 });
        expect(retry.assisted).toBe(false);
        expect(findOpenAttemptForProblem(state, 77, true)?.id).toBe(retry.id);
        expect(findOpenAttemptForProblem(state, 77, false)).toBeNull();

        // Peeking at the original attempt while retry is open marks retry as assisted
        activateAttempt(state, orig.id, { trackId: "aime_10_plus", now: 4000 });
        expect(retry.assisted).toBe(true);
    });

    test("persists workspace per user and migrates legacy saved selections once", () => {
        const storage = makeMemoryStorage();
        storage.setItem(
            SAVED_SELECTIONS_STORAGE_KEY,
            JSON.stringify([
                {
                    id: "legacy-1",
                    name: "Legacy AIME Geo",
                    settings: { ...defaultPracticeSettings(), topic: ["G"] },
                    createdAt: "2026-01-01T00:00:00.000Z",
                    updatedAt: "2026-01-01T00:00:00.000Z",
                },
            ]),
        );

        const loaded = loadPracticeWorkspace("user-1", storage, 5000);
        expect(loaded.tracks.some((t) => t.id === "legacy-1" && t.name === "Legacy AIME Geo")).toBe(true);

        const a = createAttemptForProblem(loaded, makeProblem(9), { trackId: "aime_10_plus", now: 5100 });
        activateAttempt(loaded, a.id, { trackId: "aime_10_plus", now: 5100 });
        a.draftAnswer = "311";
        a.edited = true;
        savePracticeWorkspace("user-1", loaded, storage, 5200);

        const reloaded = loadPracticeWorkspace("user-1", storage, 6000);
        expect(reloaded.currentAttemptId).toBe(a.id);
        expect(reloaded.attempts[a.id]?.draftAnswer).toBe("311");
    });

    test("stepBack pushes to forwardStack and stepForward returns without losing the latest problem", () => {
        const state = createBlankWorkspace(1000);
        const a1 = createAttemptForProblem(state, makeProblem(1), { trackId: "aime_10_plus", now: 1000 });
        activateAttempt(state, a1.id, { rememberBack: false, trackId: "aime_10_plus", now: 1000 });
        const a2 = createAttemptForProblem(state, makeProblem(2), { trackId: "aime_10_plus", now: 2000 });
        activateAttempt(state, a2.id, { rememberBack: true, trackId: "aime_10_plus", now: 2000 });

        expect(canStepBack(state)).toBe(true);
        expect(canStepForward(state)).toBe(false);

        // Press Back -> returns to a1, and Forward is now available to return to a2
        expect(stepBack(state, 3000)?.id).toBe(a1.id);
        expect(canStepBack(state)).toBe(false);
        expect(canStepForward(state)).toBe(true);

        // Press Forward -> returns to a2 without skipping or drawing a new problem
        expect(stepForward(state, 4000)?.id).toBe(a2.id);
        expect(canStepBack(state)).toBe(true);
        expect(canStepForward(state)).toBe(false);

        // Navigating to a brand-new problem after stepping back clears forwardStack
        expect(stepBack(state, 5000)?.id).toBe(a1.id);
        expect(canStepForward(state)).toBe(true);
        const a3 = createAttemptForProblem(state, makeProblem(3), { trackId: "aime_10_plus", now: 6000 });
        activateAttempt(state, a3.id, { rememberBack: true, trackId: "aime_10_plus", now: 6000 });
        expect(canStepForward(state)).toBe(false);
    });

    test("practice handoff writes and consumes once", () => {
        const storage = makeMemoryStorage();
        writePracticeHandoff(
            {
                name: "Goal Drill",
                settings: { ...defaultPracticeSettings(), topic: ["A"] },
                reviewProblemIds: [11, 22],
            },
            storage,
        );
        const first = consumePracticeHandoff(storage);
        expect(first?.name).toBe("Goal Drill");
        expect(first?.settings.topic).toEqual(["A"]);
        expect(first?.reviewProblemIds).toEqual([11, 22]);
        expect(consumePracticeHandoff(storage)).toBeNull();
    });

    test("topic, problemIds, and rating tracks do not wrongly adopt unrelated open problems", () => {
        const state = createBlankWorkspace(1000);
        const alg = makeProblem(201, 8, 2, "2020 AIME I", { topic: "A", rating: 1900 });
        const a1 = createAttemptForProblem(state, alg, { trackId: "aime_10_plus", now: 1000 });
        activateAttempt(state, a1.id, { rememberBack: false, trackId: "aime_10_plus", now: 1000 });
        a1.draftAnswer = "42";
        a1.edited = true;

        const { track: geoTrack } = saveOrPromoteTrack(state, {
            mode: "temporary",
            name: "Geometry drill",
            settings: { ...defaultPracticeSettings(), topic: ["G"] },
            series: SERIES,
            now: 2000,
        });
        expect(findResumableAttemptForTrack(state, geoTrack.id, SERIES, 2026)).toBeNull();

        const { track: fixedTrack } = saveOrPromoteTrack(state, {
            mode: "persist",
            name: "Fixed set",
            settings: { ...defaultPracticeSettings(), problemIds: [999] },
            series: SERIES,
            now: 2100,
        });
        expect(findResumableAttemptForTrack(state, fixedTrack.id, SERIES, 2026)).toBeNull();

        const { track: easyTrack } = saveOrPromoteTrack(state, {
            mode: "persist",
            name: "Easy rating",
            settings: { ...defaultPracticeSettings(), adaptive: false, difficulty: [800, 1200] },
            series: SERIES,
            now: 2200,
        });
        expect(findResumableAttemptForTrack(state, easyTrack.id, SERIES, 2026)).toBeNull();
    });

    test("findLatestAttemptForProblem stays chronological even when viewing an older attempt", () => {
        const state = createBlankWorkspace(1000);
        const p = makeProblem(301, 8, 2);
        const older = createAttemptForProblem(state, p, { trackId: "aime_10_plus", now: 1000 });
        activateAttempt(state, older.id, { rememberBack: false, trackId: "aime_10_plus", now: 1000 });
        finalizeAttempt(state, older.id, { status: "incorrect", elapsedMs: 30_000, hintsUsed: 0, now: 1500 });

        const newer = createAttemptForProblem(state, p, { trackId: "aime_10_plus", isRetry: true, now: 5000 });
        activateAttempt(state, newer.id, { rememberBack: true, trackId: "aime_10_plus", now: 5000 });
        finalizeAttempt(state, newer.id, { status: "solved", elapsedMs: 25_000, hintsUsed: 0, now: 6000 });

        // Viewing the older attempt moves it to visitedOrder[0], but newer is still latest
        activateAttempt(state, older.id, { rememberBack: true, trackId: "aime_10_plus", now: 7000 });
        expect(findLatestAttemptForProblem(state, 301)?.id).toBe(newer.id);
    });

    test("stepBack and stepForward do not hijack the active track cursor with off-track problems", () => {
        const state = createBlankWorkspace(1000);
        const trackProblem = createAttemptForProblem(state, makeProblem(401), {
            trackId: "aime_10_plus",
            now: 1000,
        });
        activateAttempt(state, trackProblem.id, {
            rememberBack: false,
            trackId: "aime_10_plus",
            attachToTrack: true,
            now: 1000,
        });

        // Open a Library/steered problem without attaching it to the track
        const offTrack = createAttemptForProblem(state, makeProblem(402, 1, 1, "2020 AMC 10A"), {
            trackId: "aime_10_plus",
            attachToTrack: false,
            now: 2000,
        });
        activateAttempt(state, offTrack.id, {
            rememberBack: true,
            trackId: "aime_10_plus",
            attachToTrack: false,
            now: 2000,
        });

        expect(stepBack(state, 3000)?.id).toBe(trackProblem.id);
        expect(stepForward(state, 4000)?.id).toBe(offTrack.id);
        expect(validTrackCursor(state, "aime_10_plus", SERIES, 2026)?.id).toBe(trackProblem.id);
        expect(offTrack.tracks).toEqual([]);
    });
});
