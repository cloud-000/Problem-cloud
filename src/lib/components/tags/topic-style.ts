import type { TopicCode } from "#lib/tags.js";

export const TOPIC_SHORT_LABELS: Readonly<Record<TopicCode, string>> = {
    A: "Alg",
    C: "Combo",
    G: "Geo",
    N: "NT",
    K: "Calc",
    O: "Other",
};

export function topicDotClass(topic: string | null | undefined): string {
    switch (topic) {
        case "A":
            return "bg-algebra";
        case "C":
            return "bg-combinatorics";
        case "G":
            return "bg-geometry";
        case "N":
            return "bg-number-theory";
        case "K":
            return "bg-primary";
        default:
            return "bg-muted-foreground/55";
    }
}
