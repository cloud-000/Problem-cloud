import { describe, expect, test } from "bun:test";
import { statementPreviewText } from "./statement-preview";

describe("statementPreviewText", () => {
    test("strips Asymptote blocks, BBCode, choices, and LaTeX noise into a readable snippet", () => {
        const raw = `[asy]pair A=(0,0); draw(A--(1,0));[/asy] Let $\\triangle ABC$ have $\\angle A = 60^\\circ$ and $\\frac{AB}{AC} = \\sqrt{3}$. Find $BC$. \\textbf{(A) } 1 \\qquad \\textbf{(B) } 2`;
        const preview = statementPreviewText(raw);
        expect(preview).toBe("[diagram] Let △ ABC have ∠ A = 60° and (AB)/(AC) = √(3). Find BC.");
    });

    test("preserves Greek letters before subscripts, currency dollars, and strips markdown heading markers", () => {
        const raw = `## Sprint 27\nDefine circles $\\omega_1, \\omega_2, \\ldots$ and line $\\ell_1$ with $\\theta_1 = 30^\\circ$ costing $\\$9$.`;
        const preview = statementPreviewText(raw);
        expect(preview).toBe("Sprint 27 Define circles ω_1, ω_2, … and line ℓ_1 with θ_1 = 30° costing $9.");
    });

    test("clips long statements cleanly on a word boundary", () => {
        const long = "A student writes down the positive integers from 1 to 100 in a circle and repeatedly removes every second number until only one number remains at the end of the process.";
        const preview = statementPreviewText(long, 60);
        expect(preview.length).toBeLessThanOrEqual(60);
        expect(preview.endsWith("…")).toBe(true);
    });
});
