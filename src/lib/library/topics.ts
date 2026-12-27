import type { Option } from "#lib/components/combobox/index.js";

// Topic options: display label vs. the single-letter code stored in the DB / used
// in queries. The combobox binds the `value` (code) while showing the `label`.
export const TOPICS: Option[] = [
    { value: "A", label: "Algebra" },
    { value: "C", label: "Combinatorics" },
    { value: "G", label: "Geometry" },
    { value: "N", label: "Number Theory" },
    { value: "K", label: "Calculus" },
    { value: "O", label: "Other" },
];

/** Reverse lookup: stored topic code → display label. */
export const TOPIC_LABELS: Record<string, string> = Object.fromEntries(
    TOPICS.map((t) => {
        const o = t as { value: string; label: string };
        return [o.value, o.label];
    }),
);

/** Stored topic code → display label, falling back to the raw code. */
export function topicLabel(code: string | null | undefined): string | null {
    if (!code) return null;
    return TOPIC_LABELS[code] ?? code;
}
