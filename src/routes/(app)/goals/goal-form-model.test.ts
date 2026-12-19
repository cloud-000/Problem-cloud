import { describe, expect, test } from "bun:test";
import {
    activeGoalFieldError,
    buildGoalTarget,
    cloneGoalScope,
    defaultGoalFields,
    goalFieldsFromTarget,
    validateGoalFields,
} from "./goal-form-model";

describe("goal-form-model", () => {
    test("validates count against eligibleTotal and bounds", () => {
        const fields = defaultGoalFields();
        fields.count = "50";
        expect(validateGoalFields(fields, 40).count).toBe(
            "Only 40 problems in this scope can be graded.",
        );
        expect(validateGoalFields(fields, 50).count).toBeNull();
        fields.count = "1.5";
        expect(validateGoalFields(fields).count).toBe("Must be a whole number.");
    });

    test("round-trips volume rolling target through goalFieldsFromTarget and buildGoalTarget", () => {
        const target = {
            type: "volume" as const,
            count: 75,
            period: { kind: "rolling" as const, days: 14 },
        };
        const fields = goalFieldsFromTarget(target);
        expect(buildGoalTarget("volume", fields, "America/Los_Angeles")).toEqual(
            target,
        );
        expect(activeGoalFieldError("volume", validateGoalFields(fields))).toBeNull();
    });

    test("cloneGoalScope detaches arrays and nested seriesScopes", () => {
        const original = {
            topic: ["geometry"],
            seriesIds: ["1"],
            seriesScopes: {
                "1": {
                    divisions: ["A"],
                    formats: ["AMC"],
                    problemNumbers: [1, 10] as [number, number],
                },
            },
        };
        const copy = cloneGoalScope(original);
        copy.topic.push("algebra");
        copy.seriesScopes["1"]!.divisions.push("B");
        expect(original.topic).toEqual(["geometry"]);
        expect(original.seriesScopes["1"]!.divisions).toEqual(["A"]);
    });
});
