import type { EntryStatusCategory } from "#lib/practice/session-model.js";

export type EntryStatusVisual = {
    icon: string;
    fill: boolean;
    iconClass: string;
    activeIconClass: string;
};

export const ENTRY_STATUS_VISUAL: Record<EntryStatusCategory, EntryStatusVisual> = {
    solved: {
        icon: "check_circle",
        fill: true,
        iconClass: "text-correct",
        activeIconClass: "text-correct",
    },
    incorrect: {
        icon: "cancel",
        fill: true,
        iconClass: "text-destructive",
        activeIconClass: "text-destructive",
    },
    revealed: {
        icon: "book_5",
        fill: false,
        iconClass: "text-muted-foreground",
        activeIconClass: "text-primary-soft-foreground/80",
    },
    in_progress: {
        icon: "pending",
        fill: false,
        iconClass: "text-unsure",
        activeIconClass: "text-unsure",
    },
    unanswered: {
        icon: "circle",
        fill: false,
        iconClass: "text-muted-foreground/50",
        activeIconClass: "text-primary-soft-foreground/75",
    },
};
