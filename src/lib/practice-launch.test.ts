import { describe, expect, test } from "bun:test";
import {
    clearSessionDraft,
    draftRequiresAccount,
    parsePracticeLaunch,
    parseSessionDraft,
    practiceLaunchHref,
    sessionPresetReturnPath,
    withSessionPresetReturn,
    writeSessionDraft,
} from "./practice-launch";

describe("practice launch URLs", () => {
    test("serializes a mock-test intent", () => {
        expect(practiceLaunchHref({ kind: "mock-test", testId: 42, seriesId: 7 })).toBe(
            "/practice?mock_test=42&series_id=7",
        );
    });

    test("parses a mock-test intent and preserves unrelated query state", () => {
        const parsed = parsePracticeLaunch(
            new URL("https://problem.test/practice?mock_test=42&series_id=7&source=library"),
        );

        expect(parsed.intent).toEqual({ kind: "mock-test", testId: 42, seriesId: 7 });
        expect(parsed.hadLaunchParams).toBe(true);
        expect(parsed.cleanedUrl.href).toBe("https://problem.test/practice?source=library");
    });

    test("strips malformed or incomplete launch parameters without acting", () => {
        const parsed = parsePracticeLaunch(new URL("https://problem.test/practice?mock_test=nope&keep=1"));

        expect(parsed.intent).toBeNull();
        expect(parsed.hadLaunchParams).toBe(true);
        expect(parsed.cleanedUrl.href).toBe("https://problem.test/practice?keep=1");
    });

    test("leaves ordinary Practice URLs alone", () => {
        const parsed = parsePracticeLaunch(new URL("https://problem.test/practice?session=12"));

        expect(parsed.intent).toBeNull();
        expect(parsed.hadLaunchParams).toBe(false);
        expect(parsed.cleanedUrl.href).toBe("https://problem.test/practice?session=12");
    });
});

describe("session preset URLs", () => {
    const base = "https://problem.test/practice";

    function roundTrip(query: string) {
        const url = new URL(`${base}?${query}`);
        const { draft, error } = parseSessionDraft(url);
        expect(error).toBeUndefined();
        if (!draft) throw new Error("Expected a preset");
        const encoded = writeSessionDraft(url, draft);
        expect(parseSessionDraft(encoded).draft).toEqual(draft);
        return { draft, encoded };
    }

    test("restores Practice scope, history, and per-problem settings", () => {
        const { draft, encoded } = roundTrip(
            "create=practice&v=1&topic=geometry&topic=A&series=7&series=9&numbers.7=11..15&years.9=2020..2024&division.9=State&format.7=Target&reviewed=1..2147483647&days=14&window=within&outcome=incorrect&adaptive=0&rating=1000..1750&answers=any&computational=0&tries=3&targetPace=custom&targetPaceSeconds=300&problemSeconds=900&focus=1&name=Friday+drill&source=library",
        );
        expect(draft).toMatchObject({
            kind: "practice",
            name: "Friday drill",
            settings: {
                topic: ["G", "A"],
                seriesIds: ["7", "9"],
                seriesScopes: {
                    "7": { formats: ["Target"], problemNumbers: [11, 15] },
                    "9": { divisions: ["State"], yearRange: [2020, 2024] },
                },
                timesReviewed: [1, 2147483647],
                lastSubmissionDays: 14,
                lastSubmissionWindow: "within",
                lastOutcome: "incorrect",
                adaptive: false,
                difficulty: [1000, 1750],
                answerAvailability: "any",
                computational: false,
                triesPerProblem: 3,
                targetPaceSeconds: 300,
                perProblemSeconds: 900,
                focusMode: true,
            },
        });
        expect(clearSessionDraft(encoded).search).toBe("?source=library");
    });

    test("round-trips canonical tags and tagMatch in practice and timed drafts", () => {
        const { draft: practiceDraft } = roundTrip(
            "create=practice&v=1&tag=polynomial&tag=Triangles&tag=polynomials&tagMatch=all",
        );
        expect(practiceDraft).toMatchObject({
            kind: "practice",
            settings: {
                tags: ["polynomials", "triangles"],
                tagMatch: "all",
            },
        });
        const { draft: timedDraft } = roundTrip("create=timed&v=1&tag=modular%20arithmetic&tag=divisibility&count=5");
        expect(timedDraft).toMatchObject({
            kind: "timed",
            scope: {
                tags: ["modular-arithmetic", "divisibility"],
                tagMatch: "any",
            },
            count: 5,
        });
        expect(parseSessionDraft(new URL(`${base}?create=practice&tag=triangles&tagMatch=bogus`)).draft).toBeNull();
    });

    test("timed sets preserve the pool and all three clock choices", () => {
        const query = "create=timed&series=7&numbers.7=11..15&count=8&problemPool=missed&pause=1&targetPace=off";
        expect(roundTrip(query).draft).toMatchObject({
            kind: "timed",
            count: 8,
            pool: "missed",
            allowPause: true,
            minutes: undefined,
        });
        expect(roundTrip(`${query}&minutes=25`).draft).toMatchObject({ minutes: 25 });
        expect(roundTrip(`${query}&minutes=unlimited`).draft).toMatchObject({ minutes: "unlimited" });
    });

    test("existing mock links become editable v1 drafts", () => {
        const { draft, encoded } = roundTrip("mock_test=42&series_id=7&source=library");
        expect(draft).toMatchObject({ kind: "mock", seriesId: 7, testId: 42 });
        expect(encoded.search).toBe("?source=library&create=mock&v=1&series=7&test=42");
        expect(roundTrip("create=mock&series=7&test=42&time=45&strict=0&pause=1&reveal=1").draft).toMatchObject({
            time: 45,
            strictTiming: false,
            allowPause: true,
            revealPerSegment: true,
        });
    });

    test("generated mock drafts round-trip template, pool, time, pause, and reserveRecent", () => {
        const { draft } = roundTrip(
            "create=generated&v=1&template=mock_amc12&problemPool=missed&minutes=75&pause=1&reserveRecent=0&name=Sunday+Mock",
        );
        expect(draft).toMatchObject({
            kind: "generated",
            name: "Sunday Mock",
            templateId: "mock_amc12",
            pool: "missed",
            minutes: 75,
            allowPause: true,
            excludeReservedMockYears: false,
        });
        expect(roundTrip("create=generated&minutes=unlimited").draft).toMatchObject({
            kind: "generated",
            templateId: "mock_aime",
            pool: "never",
            minutes: "unlimited",
            excludeReservedMockYears: true,
        });
    });

    test("invalid presets never become a broader session draft", () => {
        for (const query of [
            "create=mock&test=42",
            "create=timed&count=26",
            "create=practice&topic=unknown",
            "create=practice&reviewed=10..2",
            "create=timed&v=2",
            "create=mock&series=7&series=8&test=42",
            "create=timed&numbers.7=11..15",
        ]) {
            const { draft, error } = parseSessionDraft(new URL(`${base}?${query}`));
            expect(draft).toBeNull();
            expect(error).toBeTruthy();
        }
        expect(parseSessionDraft(new URL(`${base}?session=12&create=practice`))).toEqual({ draft: null });
    });

    test("sign-in preserves valid presets and accepts only local preset return paths", () => {
        const preset = "/practice?create=timed&v=1&count=8&minutes=25";
        const action = new URL(withSessionPresetReturn("?/password", preset), "https://problem.test/auth/login");
        expect(sessionPresetReturnPath(action.searchParams.get("next"))).toBe(preset);
        const testsPreset = "/tests?create=mock&v=1&series=7&test=42";
        const testsAction = new URL(
            withSessionPresetReturn("?/password", testsPreset),
            "https://problem.test/auth/login",
        );
        expect(sessionPresetReturnPath(testsAction.searchParams.get("next"))).toBe(testsPreset);
        for (const next of [
            "//outside.test/practice?create=timed",
            "https://outside.test/tests?create=timed",
            "/practice?session=12",
            "/tests?create=mock&test=42",
        ]) {
            expect(withSessionPresetReturn("/auth/login", next)).toBe("/auth/login");
        }
    });

    test("guests can run catalog-based Practice presets and tests, and must sign in for account-history filters", () => {
        const needsAccount = (query: string) => draftRequiresAccount(roundTrip(query).draft);
        expect(needsAccount("create=practice&topic=geometry&tries=3&problemSeconds=900")).toBe(false);
        expect(needsAccount("create=practice&reviewed=0..0")).toBe(true);
        expect(needsAccount("create=practice&rating=1000..1600&adaptive=0")).toBe(true);
        expect(needsAccount("create=timed&count=8")).toBe(false);
        expect(needsAccount("create=timed&count=8&problemPool=missed")).toBe(true);
        expect(needsAccount("create=timed&count=8&problemPool=attempted")).toBe(true);
        expect(needsAccount("create=generated&template=mock_aime")).toBe(false);
        expect(needsAccount("create=generated&template=mock_aime&problemPool=missed")).toBe(true);
        expect(needsAccount("create=generated&template=ladder_5&problemPool=attempted")).toBe(true);
        expect(needsAccount("create=mock&series=7&test=42")).toBe(false);
    });
});
