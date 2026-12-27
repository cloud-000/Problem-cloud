import { parseProblemSearchIds } from "#lib/problem-filter-spec.js";

export type ParsedProblemSearch =
    | { kind: "ids"; ids: number[] }
    | {
          kind: "query";
          raw: string;
          year: number | null;
          /** 1-based displayed problem number (e.g. 15 for `#15`, which maps to `n = 14`). */
          problemNumber: number | null;
          tokens: string[];
      };

const CONTEST_NUMERIC_PREFIXES = new Set(
    "amc aime imo usamo usajmo mathcounts hmmt bmt pumac arml smt cmimc putnam bmmo jbmmo omc ukmt cemc pascal cayley fermat euclid gauss grade round day part test level div division".split(
        " ",
    ),
);

/** Escape Postgres ILIKE wildcard characters so user text matches literally. */
export function escapeIlikePattern(value: string): string {
    return value.replace(/[%_\\]/g, "\\$&");
}

/**
 * Parse a Problem Library search query into either exact numeric IDs or a
 * structured contest/year/number + keyword query.
 */
export function parseProblemSearch(input: string): ParsedProblemSearch | null {
    const trimmed = input.trim();
    if (!trimmed) return null;

    const exactIds = parseProblemSearchIds(trimmed);
    if (exactIds) return { kind: "ids", ids: exactIds };

    let working = trimmed;
    let problemNumber: number | null = null;
    let year: number | null = null;

    // 1. Explicit problem number markers: `#15`, `Problem 15`, `Prob. 15`, `No. 15`, `P15`, `Q15`.
    const explicitNumPatterns = [
        /#\s*([1-9]\d{0,2})\b/,
        /\b(?:problem|prob\.?|no\.?|num\.?|question)\s*#?\s*([1-9]\d{0,2})\b/i,
        /\b(?:p|q)\.?\s*([1-9]\d{0,2})\b/i,
    ];
    for (const pattern of explicitNumPatterns) {
        const match = pattern.exec(working);
        if (match) {
            const parsed = Number(match[1]);
            if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 999) {
                problemNumber = parsed;
                working = `${working.slice(0, match.index)} ${working.slice(match.index + match[0].length)}`;
                break;
            }
        }
    }

    // 2. Four-digit year (1900–2099).
    const yearMatch = /\b(19\d{2}|20\d{2})\b/.exec(working);
    if (yearMatch) {
        year = Number(yearMatch[1]);
        working = `${working.slice(0, yearMatch.index)} ${working.slice(yearMatch.index + yearMatch[0].length)}`;
    }

    // 3. Remaining tokens (alphanumeric/math words; strip punctuation noise).
    const tokens = working
        .split(/[\s,;/()]+/)
        .map((t) => t.replace(/^[-–—:#.]+|[-–—:#.]+$/g, "").trim())
        .filter(Boolean);

    // 4. Trailing bare integer after a contest+year reference (e.g. "2023 AMC 10A 15"),
    //    without misreading contest levels like "2023 AMC 8".
    if (problemNumber == null && year != null && tokens.length >= 2) {
        const last = tokens[tokens.length - 1]!;
        const prev = tokens[tokens.length - 2]!.toLowerCase();
        if (/^[1-9]\d{0,2}$/.test(last) && !CONTEST_NUMERIC_PREFIXES.has(prev)) {
            problemNumber = Number(last);
            tokens.pop();
        }
    }

    return {
        kind: "query",
        raw: trimmed,
        year,
        problemNumber,
        tokens,
    };
}

/**
 * Join adjacent split division tokens such as `["AMC", "10", "A"]` -> `["AMC", "10A"]`
 * as a fallback when direct token matching finds no tests.
 */
export function compactContestTokens(tokens: readonly string[]): string[] | null {
    const out: string[] = [];
    let changed = false;
    for (let i = 0; i < tokens.length; i += 1) {
        const cur = tokens[i]!;
        const next = tokens[i + 1];
        if (next && /^\d+$/.test(cur) && /^[A-Za-z]$/.test(next)) {
            out.push(`${cur}${next}`);
            i += 1;
            changed = true;
        } else {
            out.push(cur);
        }
    }
    return changed ? out : null;
}

/**
 * Build deduplicated subtitle metadata parts for a test row in the Library Tests
 * tab, omitting redundant series names (e.g. `AIME · 2026 · AIME · Computational`
 * becomes `AIME · 2026 · Computational`).
 */
export function formatTestSubtitleParts(
    test: {
        series?: { name: string } | null;
        year: number | null;
        type: string | null;
        is_computational: boolean;
    },
    answerKeyLabel: string | null,
): string[] {
    const rawParts = [
        test.series?.name,
        test.year ? String(test.year) : null,
        test.type,
        test.is_computational ? "Computational" : null,
        answerKeyLabel,
    ];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const part of rawParts) {
        const trimmed = part?.trim();
        if (!trimmed) continue;
        const key = trimmed.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(trimmed);
    }
    return out;
}
