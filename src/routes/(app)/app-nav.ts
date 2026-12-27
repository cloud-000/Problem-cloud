import type { Session, User } from "@supabase/supabase-js";
import type { DropdownOption } from "#lib/components/dropdown-menu/index.js";
import type { HostedAllowance } from "#lib/ai/hosted-allowance.js";
import { hostedUsageMenuLabel } from "#lib/ai/hosted-allowance.js";

export type NavTab = {
    readonly href: string;
    readonly icon: string;
    readonly label: string;
};

export type AccountMenuOption = DropdownOption & {
    readonly href?: string;
    readonly active?: boolean;
    readonly requiresAccount?: boolean;
};

export const BASE_PRIMARY_TABS: readonly NavTab[] = [
    { href: "", icon: "home", label: "Home" },
    { href: "practice", icon: "sprint", label: "Practice" },
    { href: "tests", icon: "timer", label: "Tests" },
    { href: "library", icon: "book_5", label: "Library" },
    { href: "progress", icon: "insights", label: "Progress" },
];

export const COACH_TAB: NavTab = {
    href: "coach",
    icon: "auto_awesome",
    label: "Coach",
};

export const SECONDARY_TABS: readonly NavTab[] = [
    { href: "goals", icon: "flag", label: "Goals" },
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

const PROFILE_ROUTES: readonly string[] = ["/settings", "/help", "/offline", "/usage", "/admin", "/testing-features"];

export function routeMatches(pathname: string, href: string): boolean {
    const normalizedHref = href === "" ? "/" : href.startsWith("/") ? href : `/${href}`;
    return normalizedHref === "/"
        ? pathname === "/"
        : pathname === normalizedHref || pathname.startsWith(`${normalizedHref}/`);
}

export function isGuestBlockedHref(href: string): boolean {
    const normalizedHref = href === "" ? "/" : href.startsWith("/") ? href : `/${href}`;
    return GUEST_ONLY_ACCOUNT_ROUTES.some((route) => routeMatches(normalizedHref, route));
}

export function primaryTabActive(pathname: string, href: string, override?: string | null): boolean {
    if (override) {
        const normalizedHref = href.replace(/^\//, "");
        const normalizedOverride = override.replace(/^\//, "");
        return normalizedHref === normalizedOverride;
    }
    if (href === "progress" || href === "/progress") {
        return routeMatches(pathname, href) || routeMatches(pathname, "/history");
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
    pathname: string;
    isDark: boolean;
    onToggleTheme: () => void;
    navigate: (href: string) => void;
    onFeedback: () => void;
    onLogout: () => void;
}): AccountMenuOption[] {
    const {
        profile,
        session,
        user,
        hostedAllowance,
        showBetaFeatures,
        pathname,
        isDark,
        onToggleTheme,
        navigate,
        onFeedback,
        onLogout,
    } = input;
    const list: AccountMenuOption[] = [];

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
        href: "settings",
        active: routeMatches(pathname, "/settings"),
        onclick: () => navigate("settings"),
    });
    list.push({
        label: isDark ? "Light mode" : "Dark mode",
        icon: isDark ? "light_mode" : "dark_mode",
        onclick: onToggleTheme,
    });
    if (hostedAllowance) {
        list.push({
            label: hostedUsageMenuLabel(hostedAllowance.remainingPct),
            icon: "data_usage",
            href: "usage",
            active: routeMatches(pathname, "/usage"),
            color: hostedAllowance.remainingPct === 0 ? "text-destructive" : undefined,
            onclick: () => navigate("usage"),
        });
    }
    list.push({
        label: "Help",
        icon: "help",
        href: "help",
        active: routeMatches(pathname, "/help"),
        onclick: () => navigate("help"),
    });
    list.push({
        label: "Downloaded content",
        icon: "download",
        href: "offline",
        active: routeMatches(pathname, "/offline"),
        requiresAccount: !user && isGuestBlockedHref("offline"),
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
            href: "admin",
            active: routeMatches(pathname, "/admin"),
            onclick: () => navigate("admin"),
        });
    }
    if (showBetaFeatures) {
        list.push({
            label: "Developer tools",
            icon: "labs",
            href: "testing-features",
            active: routeMatches(pathname, "/testing-features"),
            requiresAccount: !user && isGuestBlockedHref("testing-features"),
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
    } else {
        list.push({ type: "divider" });
        list.push({
            label: "Log in",
            icon: "login",
            href: "auth/login",
            active: routeMatches(pathname, "/auth/login"),
            onclick: () => navigate("auth/login"),
        });
        list.push({
            label: "Create account",
            icon: "person",
            href: "auth/signup",
            active: routeMatches(pathname, "/auth/signup"),
            onclick: () => navigate("auth/signup"),
        });
    }
    return list;
}
