import { describe, expect, test } from "bun:test";
import { defaultPracticeSettings } from "#lib/trainer.js";
import { buildPresetSettings, type SeriesOption } from "#lib/practice/presets.js";
import {
    appendSessionEntry,
    applyDraftPatch,
    canGoBack,
    canGoForward,
    clearUnfinishedInSession,
    createPracticeSessionModel,
    createSessionEntry,
    dismissOpenEntry,
    entryDetailSubtitle,
    entryStatusLabel,
    finalizeSessionEntry,
    findDuplicateSession,
    findOpenEntryForCanonical,
    findSessionForGoal,
    findSessionForPreset,
    getCurrentEntry,
    getEntryDisplayPosition,
    getLatestEntry,
    getUnfinishedEntries,
    isAtLatest,
    isPresetCustomized,
    jumpToLatestPosition,
    jumpToPosition,
    nextAppendPosition,
    sessionUsesDefaultAimeMix,
    skipOpenEntry,
    stepBackPosition,
    stepForwardPosition,
    updateSessionFilters,
    whiteboardKeyForEntry,
} from "#lib/practice/session-model.js";

const SERIES: SeriesOption[] = [
    { value: "1", label: "AMC 10" },
    { value: "2", label: "AIME" },
];

function makeSessionWithCount(count: number) {
    const settings = buildPresetSettings("aime_10_plus", SERIES, { year: 2026 })!;
    const session = createPracticeSessionModel({
        id: "10",
        presetKey: "aime_10_plus",
        name: "AIME 10+",
        settings,
    });
    for (let i = 1; i <= count; i++) {
        appendSessionEntry(
            session,
            createSessionEntry({
                id: `e-${i}`,
                sessionId: session.id,
                position: i,
                problemId: 100 + i,
                canonicalId: 100 + i,
                sourceLabel: `2020 AIME I #${i}`,
            }),
        );
    }
    return session;
}

describe("practice v2 session model", () => {
    test("maintains fixed positions, boundaries, Back/Forward, and Jump to latest", () => {
        const session = makeSessionWithCount(12);
        expect(session.currentPosition).toBe(12);
        expect(canGoBack(session)).toBe(true);
        expect(canGoForward(session)).toBe(false);
        expect(isAtLatest(session)).toBe(true);

        // Jump to entry 3
        const three = jumpToPosition(session, 3);
        expect(three?.position).toBe(3);
        expect(session.currentPosition).toBe(3);
        expect(canGoBack(session)).toBe(true);
        expect(canGoForward(session)).toBe(true);
        expect(isAtLatest(session)).toBe(false);
        expect(getEntryDisplayPosition(session, three!)).toEqual({ index: 3, total: 12 });

        // Revisiting entry 3 never moves it in the list
        expect(session.entries.map((e) => e.position)).toEqual([
            1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
        ]);

        // Back -> 2, Forward -> 3 -> 4
        expect(stepBackPosition(session)?.position).toBe(2);
        expect(stepForwardPosition(session)?.position).toBe(3);
        expect(stepForwardPosition(session)?.position).toBe(4);

        // Jump to 1 disables Back
        jumpToPosition(session, 1);
        expect(canGoBack(session)).toBe(false);
        expect(canGoForward(session)).toBe(true);
        expect(stepBackPosition(session)).toBeNull();

        // Jump to latest restores 12 and disables Forward
        expect(jumpToLatestPosition(session)?.position).toBe(12);
        expect(canGoBack(session)).toBe(true);
        expect(canGoForward(session)).toBe(false);
        expect(stepForwardPosition(session)).toBeNull();
        expect(getLatestEntry(session)?.position).toBe(12);
    });

    test("Unfinished includes all open non-dismissed entries, Dismiss hides only from Unfinished, and Skip restores", () => {
        const session = makeSessionWithCount(4);
        // Every open entry appears in Unfinished in original order
        expect(getUnfinishedEntries(session).map((e) => e.position)).toEqual([1, 2, 3, 4]);
        expect(session.unfinishedCount).toBe(4);

        // Finalize entry 2 -> removed from Unfinished
        finalizeSessionEntry(session, "e-2", {
            status: "solved",
            elapsedMs: 12_000,
            hintsUsed: 0,
        });
        expect(getUnfinishedEntries(session).map((e) => e.position)).toEqual([1, 3, 4]);
        expect(session.unfinishedCount).toBe(3);

        // Dismiss entry 3 -> removed from Unfinished, stays editable in All
        expect(dismissOpenEntry(session, "e-3")).toBe(true);
        expect(getUnfinishedEntries(session).map((e) => e.position)).toEqual([1, 4]);
        expect(session.entries[2]!.status).toBe("open");
        expect(session.entries[2]!.dismissed).toBe(true);
        expect(entryDetailSubtitle(session.entries[2]!)).toBe("Dismissed");

        // Navigating, editing draft, or elapsed time NEVER clears or restores dismissed flag
        applyDraftPatch(session.entries[2]!, {
            draftAnswer: "42",
            elapsedMs: 150_000,
            hintsUsed: 1,
        });
        expect(session.entries[2]!.dismissed).toBe(true);
        expect(session.entries[2]!.draftAnswer).toBe("42");

        // Skip on entry 3 restores it to Unfinished and moves to entry 4
        jumpToPosition(session, 3);
        const skipMid = skipOpenEntry(session, "e-3");
        expect(skipMid.entry?.dismissed).toBe(false);
        expect(skipMid.nextEntry?.position).toBe(4);
        expect(session.currentPosition).toBe(4);
        expect(getUnfinishedEntries(session).map((e) => e.position)).toEqual([1, 3, 4]);

        // Skip at latest (entry 4) keeps it in Unfinished and leaves caller to draw 5
        const skipEnd = skipOpenEntry(session, "e-4");
        expect(skipEnd.entry?.position).toBe(4);
        expect(skipEnd.nextEntry).toBeNull();
        expect(nextAppendPosition(session)).toBe(5);

        // Bulk clear Unfinished leaves All intact
        const cleared = clearUnfinishedInSession(session);
        expect(cleared).toEqual(["e-1", "e-3", "e-4"]);
        expect(getUnfinishedEntries(session)).toEqual([]);
        expect(session.entries.length).toBe(4);
    });

    test("filter edits preserve existing entries and position, and track built-in customization", () => {
        const session = makeSessionWithCount(5);
        jumpToPosition(session, 3);
        expect(sessionUsesDefaultAimeMix(session, SERIES, 2026)).toBe(true);
        expect(isPresetCustomized(session, SERIES, 2026)).toBe(false);

        const customSettings = {
            ...session.settings,
            topic: ["G"],
        };
        updateSessionFilters(session, customSettings);

        expect(isPresetCustomized(session, SERIES, 2026)).toBe(true);
        expect(sessionUsesDefaultAimeMix(session, SERIES, 2026)).toBe(false);
        expect(session.entries.length).toBe(5);
        expect(session.currentPosition).toBe(3);
        expect(getCurrentEntry(session)?.id).toBe("e-3");
    });

    test("supports sessions longer than 250 entries without pruning or renumbering", () => {
        const session = makeSessionWithCount(320);
        expect(session.entries.length).toBe(320);
        expect(session.entryCount).toBe(320);
        expect(session.entries[0]!.position).toBe(1);
        expect(session.entries[319]!.position).toBe(320);
        expect(findOpenEntryForCanonical(session, 101)?.position).toBe(1);
    });

    test("lookup helpers find active preset, goal, duplicate sessions, and stable whiteboard keys", () => {
        const s1 = createPracticeSessionModel({
            id: "1",
            presetKey: "warm_up",
            name: "Warm up",
            settings: buildPresetSettings("warm_up", SERIES, { year: 2026 })!,
        });
        const s2 = createPracticeSessionModel({
            id: "2",
            goalId: 77,
            name: "Goal: Number Theory",
            settings: { ...defaultPracticeSettings(), topic: ["N"] },
        });
        const s3 = createPracticeSessionModel({
            id: "3",
            presetKey: "stretch",
            name: "Old stretch",
            status: "ended",
            settings: buildPresetSettings("stretch", SERIES, { year: 2026 })!,
        });

        expect(findSessionForPreset([s1, s2, s3], "warm_up")?.id).toBe("1");
        expect(findSessionForPreset([s1, s2, s3], "stretch")).toBeNull();
        expect(findSessionForGoal([s1, s2, s3], 77)?.id).toBe("2");
        expect(
            findDuplicateSession([s1, s2, s3], { ...defaultPracticeSettings(), topic: ["N"] })?.id,
        ).toBe("2");
        expect(
            findDuplicateSession([s1, s2, s3], { ...defaultPracticeSettings(), topic: ["N"] }, "2"),
        ).toBeNull();

        const entry = createSessionEntry({
            id: "42",
            sessionId: "1",
            position: 1,
            problemId: 500,
            canonicalId: 500,
            sourceLabel: "2020 AMC 10A #5",
            clientKey: "att-legacy-123",
            status: "solved",
            wrongAnswers: ["a:1"],
        });
        expect(whiteboardKeyForEntry(entry)).toBe("whiteboard:attempt:att-legacy-123");
        expect(entryStatusLabel(entry)).toBe("Solved on retry");
    });
});
