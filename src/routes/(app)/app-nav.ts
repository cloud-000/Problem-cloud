import type { Session, User } from "@supabase/supabase-js";
import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
import type { HostedAllowance } from "#lib/ai/hosted-allowance.js";
import { hostedUsageMenuLabel } from "#lib/ai/hosted-allowance.js";

export type NavTab = {
    readonly href: string;
    readonly icon: string;
    readonly label: string;
};

export const BASE_PRIMARY_TABS: readonly NavTab[] = [
    { href: "", icon: "home", label: "Home" },
    { href: "practice", icon: "sprint", label: "Practice" },
    { href: "library", icon: "book_5", label: "Library" },
    { href: "progress", icon: "insights", label: "Progress" },
    { href: "goals", icon: "flag", label: "Goals" },
];

export const COACH_TAB: NavTab = {
    href: "coach",
    icon: "auto_awesome",
    label: "Coach",
};

export const SECONDARY_TABS: readonly NavTab[] = [
    { href: "tests", icon: "timer", label: "Tests" },
    { href: "whiteboard", icon: "draw", label: "Whiteboard" },
    { href: "leaderboard", icon: "leaderboard", label: "Leaderboard" },
    { href: "roadmap", icon: "map", label: "Product roadmap" },
];

export const GUEST_ONLY_ACCOUNT_ROUTES: readonly string[] = [
    "/progress",
    "/goals",
    "/history",
    "/offline",
    "/usage",
    "/leaderboard",
    "/admin",
    "/testing-features",
];

const PROFILE_ROUTES: readonly string[] = [
    "/settings",
    "/help",
    "/offline",
    "/usage",
    "/admin",
    "/testing-features",
];

export function routeMatches(pathname: string, href: string): boolean {
    const normalizedHref =
        href === "" ? "/" : href.startsWith("/") ? href : `/${href}`;
    return normalizedHref === "/"
        ? pathname === "/"
        : pathname === normalizedHref || pathname.startsWith(`${normalizedHref}/`);
}

export function primaryTabActive(pathname: string, href: string): boolean {
    if (href === "progress" || href === "/progress") {
        return (
            routeMatches(pathname, href) || routeMatches(pathname, "/history")
        );
    }
    if (href === "library" || href === "/library") {
        return routeMatches(pathname, href) || routeMatches(pathname, "/find");
    }
    return routeMatches(pathname, href);
}

export function isProfileRoute(pathname: string): boolean {
    return PROFILE_ROUTES.some((route) => routeMatches(pathname, route));
}

export function buildAccountOptions(input: {
    profile: { username?: string | null; admin_rank?: number | null } | null;
    session: Session | null;
    user: User | null;
    hostedAllowance: HostedAllowance | null;
    showBetaFeatures: boolean;
    navigate: (href: string) => void;
    onFeedback: () => void;
    onLogout: () => void;
}): DropdownOption[] {
    const {
        profile,
        session,
        user,
        hostedAllowance,
        showBetaFeatures,
        navigate,
        onFeedback,
        onLogout,
    } = input;
    const list: DropdownOption[] = [];

    if (profile) {
        list.push({ label: profile.username || "User", type: "header" });
    }
    if (session?.user?.email) {
        list.push({ label: session.user.email, type: "header" });
    }
    if (profile || session?.user?.email) list.push({ type: "divider" });

    list.push({
        label: "Settings",
        icon: "settings",
        onclick: () => navigate("settings"),
    });
    if (hostedAllowance) {
        list.push({
            label: hostedUsageMenuLabel(hostedAllowance.remainingPct),
            icon: "data_usage",
            color:
                hostedAllowance.remainingPct === 0
                    ? "text-destructive"
                    : undefined,
            onclick: () => navigate("usage"),
        });
    }
    list.push({
        label: "Help",
        icon: "help",
        onclick: () => navigate("help"),
    });
    list.push({
        label: "Downloaded content",
        icon: "download",
        onclick: () => navigate("offline"),
    });
    if (user) {
        list.push({
            label: "Send feedback",
            icon: "feedback",
            onclick: onFeedback,
        });
    }
    if ((profile?.admin_rank ?? 0) > 0) {
        list.push({ type: "divider" });
        list.push({
            label: "Admin tools",
            icon: "admin_panel_settings",
            onclick: () => navigate("admin"),
        });
    }
    if (showBetaFeatures) {
        list.push({
            label: "Developer tools",
            icon: "labs",
            onclick: () => navigate("testing-features"),
        });
    }
    if (session) {
        list.push({ type: "divider" });
        list.push({
            label: "Log out",
            icon: "logout",
            color: "text-destructive",
            onclick: onLogout,
        });
    }
    return list;
}
