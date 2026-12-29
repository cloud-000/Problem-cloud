/**
 * Single source of truth for the human-facing competition-math difficulty scale
 * (1.0–10.0, aligned with AoPS / AMCTrivial benchmarks) and its exact monotone
 * bijection with ProblemCloud's internal Glicko Elo rating domain.
 *
 * Bijection (mirrored verbatim in `math-catalog`'s problem-cloud export adapter):
 *   elo(d) = 500 + 200 * d
 *   d(elo) = (elo - 500) / 200
 *
 * Key properties:
 *   - d = 1.0  ->  700 Elo  (early AMC 8 / MATHCOUNTS Chapter Sprint)
 *   - d = 3.0  -> 1100 Elo  (late AMC 8 / mid AMC 10)
 *   - d = 5.0  -> 1500 Elo  (Glicko default center: late AMC 10 / AIME #4-5)
 *   - d = 7.0  -> 1900 Elo  (late AIME #12 / hard invitational)
 *   - d = 10.0 -> 2500 Elo  (USAMO #3/#6 / IMO-level)
 *   - Every +1.0 step = +200 Elo (~76% vs 24% expected solve probability).
 */

export const DIFFICULTY_SCALE_MIN = 0.5;
export const DIFFICULTY_SCALE_MAX = 10.0;
export const DIFFICULTY_SCALE_STEP = 0.5;

export const DIFFICULTY_SCALE_RANGE: readonly [number, number] = [DIFFICULTY_SCALE_MIN, DIFFICULTY_SCALE_MAX];

/** Elo bounds corresponding to `[0.0, 10.0]` / slider floor-ceiling (`[500, 2500]`). */
export const ELO_BASE = 500;
export const ELO_PER_LEVEL = 200;
export const ELO_SCALE_RANGE: readonly [number, number] = [500, 2500];

/** Canonical 1–5 star quality filter bounds (0 = unrated / any). */
export const QUALITY_SCALE_RANGE: readonly [number, number] = [0, 5];

/** Convert a universal difficulty level `d` (typically 0.5–10.0) into Glicko Elo. */
export function difficultyToElo(level: number): number {
    return Math.round(ELO_BASE + ELO_PER_LEVEL * level);
}

/** Convert a Glicko Elo rating into the exact, unclamped difficulty level (`(elo - 500) / 200`). */
export function eloToLevel(elo: number): number {
    return (elo - ELO_BASE) / ELO_PER_LEVEL;
}

/** Convert a Glicko rating deviation (RD) into level-scale uncertainty (`rd / 200`). */
export function eloRdToLevelRd(rd: number): number {
    return rd / ELO_PER_LEVEL;
}

/** Convert a Glicko Elo delta into a level-scale delta (`deltaElo / 200`). */
export function eloDeltaToLevelDelta(deltaElo: number): number {
    return deltaElo / ELO_PER_LEVEL;
}

/** Convert a Glicko Elo rating into the universal difficulty scale (rounded to 0.1). */
export function eloToDifficulty(elo: number): number {
    const raw = eloToLevel(elo);
    return Math.round(raw * 10) / 10;
}

/** Format an unclamped player skill level on the competition scale (2 decimals, e.g. `"5.14"`). */
export function formatPlayerLevel(elo: number | null | undefined, digits = 2): string {
    if (elo == null || !Number.isFinite(elo)) return "—";
    return eloToLevel(elo).toFixed(digits);
}

/** Format a Glicko RD on the competition scale (2 decimals, e.g. `"0.35"`). */
export function formatLevelRd(rd: number | null | undefined, digits = 2): string {
    if (rd == null || !Number.isFinite(rd)) return "—";
    return Math.max(0, eloRdToLevelRd(rd)).toFixed(digits);
}

/** Format a signed level delta from an Elo delta (e.g. `"+0.18"`, `"-0.09"`, or `""` when zero). */
export function formatLevelDelta(deltaElo: number | null | undefined, digits = 2): string {
    if (deltaElo == null || !Number.isFinite(deltaElo)) return "";
    const levelDelta = eloDeltaToLevelDelta(deltaElo);
    const factor = 10 ** digits;
    const rounded = Math.round(levelDelta * factor) / factor;
    if (rounded === 0) return "";
    return `${rounded > 0 ? "+" : ""}${rounded.toFixed(digits)}`;
}

/** Clamp an Elo rating into the displayed `[DIFFICULTY_SCALE_MIN, DIFFICULTY_SCALE_MAX]` slider domain. */
export function eloToClampedDifficulty(elo: number): number {
    const d = eloToDifficulty(elo);
    return Math.max(DIFFICULTY_SCALE_MIN, Math.min(DIFFICULTY_SCALE_MAX, d));
}

/** Convert a `[minLevel, maxLevel]` difficulty range to a `[minElo, maxElo]` band. */
export function difficultyRangeToElo(range: readonly [number, number]): [number, number] {
    const lo = Math.min(range[0], range[1]);
    const hi = Math.max(range[0], range[1]);
    return [difficultyToElo(lo), difficultyToElo(hi)];
}

/** Convert a `[minElo, maxElo]` band to a clamped `[minLevel, maxLevel]` range snapped to `step`. */
export function eloRangeToDifficulty(
    range: readonly [number, number],
    step = DIFFICULTY_SCALE_STEP,
): [number, number] {
    const snap = (v: number) => Math.round(v / step) * step;
    const rawLo = snap(eloToClampedDifficulty(Math.min(range[0], range[1])));
    const rawHi = snap(eloToClampedDifficulty(Math.max(range[0], range[1])));
    const lo = Math.max(DIFFICULTY_SCALE_MIN, Math.min(DIFFICULTY_SCALE_MAX, Number(rawLo.toFixed(2))));
    const hi = Math.max(lo, Math.min(DIFFICULTY_SCALE_MAX, Number(rawHi.toFixed(2))));
    return [lo, hi];
}

/** Format a Glicko Elo rating on the human 1–10 difficulty scale (e.g. `"5.4"`). */
export function formatDifficultyFromElo(elo: number | null | undefined, digits = 1): string {
    if (elo == null || !Number.isFinite(elo)) return "—";
    const clamped = Math.max(0.5, Math.min(10.0, eloToDifficulty(elo)));
    return clamped.toFixed(digits);
}

/** Format a difficulty scale number directly (e.g. `5` -> `"5.0"`, `5.5` -> `"5.5"`). */
export function formatDifficultyLevel(level: number, digits = 1): string {
    if (!Number.isFinite(level)) return "—";
    return level.toFixed(digits);
}

/** Format a difficulty range cleanly (e.g. `"4.0–6.5"`). */
export function formatDifficultyRange(range: readonly [number, number]): string {
    return `${formatDifficultyLevel(range[0])}–${formatDifficultyLevel(range[1])}`;
}

/** Canonical compact difficulty badge label from Elo (e.g. `"Diff 3.0"`). */
export function formatDifficultyBadgeFromElo(elo: number | null | undefined, digits = 1): string {
    return `Diff ${formatDifficultyFromElo(elo, digits)}`;
}

/** Canonical compact difficulty badge label for a range (e.g. `"Diff 4.0–8.5"`). */
export function formatDifficultyBadgeRange(range: readonly [number, number]): string {
    return `Diff ${formatDifficultyRange(range)}`;
}

/** Human-meaningful competition benchmark label for a difficulty level `d`. */
export function difficultyAnchorLabel(level: number): string {
    if (!Number.isFinite(level)) return "";
    if (level < 1.75) return "AMC 8 early";
    if (level < 2.75) return "AMC 8 / AMC 10 early";
    if (level < 3.75) return "AMC 10 mid";
    if (level < 4.5) return "AMC 10–12 late / AIME #1–2";
    if (level < 5.5) return "AMC 12 late / AIME #3–5";
    if (level < 6.5) return "AIME #6–10";
    if (level < 7.5) return "AIME #11–13";
    if (level < 8.5) return "AIME #14–15 / Hard Invit.";
    return "Olympiad";
}

/** Convenience anchor label directly from Glicko Elo. */
export function difficultyAnchorFromElo(elo: number | null | undefined): string {
    if (elo == null || !Number.isFinite(elo)) return "";
    return difficultyAnchorLabel(eloToDifficulty(elo));
}
