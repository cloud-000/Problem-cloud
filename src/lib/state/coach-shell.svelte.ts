import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "#lib/types/database.types.js";

const ALWAYS_HIDDEN_LAUNCHER_ROUTES: readonly string[] = ["/whiteboard", "/coach"];

const GUEST_GATED_LAUNCHER_ROUTES: readonly string[] = [
    "/progress",
    "/tests",
    "/goals",
    "/history",
    "/leaderboard",
    "/offline",
    "/usage",
    "/admin",
    "/testing-features",
];

function matchesRoutePrefix(pathname: string, prefix: string): boolean {
    return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Whether the floating Coach FAB should stay hidden for the current route.
 * Keeps the FAB off canvas/dedicated Coach surfaces and off account-gated walls
 * where unauthenticated guests only see a sign-up prompt.
 */
export function shouldHideCoachLauncher(pathname: string, isAuthenticated: boolean): boolean {
    if (ALWAYS_HIDDEN_LAUNCHER_ROUTES.some((route) => matchesRoutePrefix(pathname, route))) {
        return true;
    }
    if (!isAuthenticated && GUEST_GATED_LAUNCHER_ROUTES.some((route) => matchesRoutePrefix(pathname, route))) {
        return true;
    }
    return false;
}

/**
 * Lightweight reactive facade for the Coach UI shell (`(app)/+layout.svelte`
 * and `CoachLauncher`).
 *
 * Keeping these shell signals separate from `#lib/state/coach.svelte.js` keeps
 * the AI provider catalog, streaming client, and context resolvers (~185 KB)
 * out of the initial `(app)` layout bundle until Coach is actually opened or
 * a route that uses Coach loads it.
 */
export interface CoachRuntimeHandle {
    readonly connectionBlocked: boolean;
    configure(enabled: boolean): void;
    configureContextResolver(client: SupabaseClient<Database>): void;
    toggleCoach(invoker?: HTMLElement | null): void;
}

class CoachShellState {
    enabled = $state(false);
    initialized = $state(false);
    #runtime = $state.raw<CoachRuntimeHandle | null>(null);
    #supabaseClient: SupabaseClient<Database> | null = null;
    #loadingRuntime: Promise<CoachRuntimeHandle> | null = null;

    get connectionBlocked(): boolean {
        return this.#runtime ? this.#runtime.connectionBlocked : false;
    }

    configure(enabled: boolean, supabase?: SupabaseClient<Database>): void {
        this.enabled = enabled;
        if (supabase) this.#supabaseClient = supabase;
        if (this.#runtime) {
            this.#runtime.configure(enabled);
            if (supabase) this.#runtime.configureContextResolver(supabase);
        }
    }

    attachRuntime(runtime: CoachRuntimeHandle): void {
        this.#runtime = runtime;
        runtime.configure(this.enabled);
        if (this.#supabaseClient) {
            runtime.configureContextResolver(this.#supabaseClient);
        }
    }

    async ensureRuntime(): Promise<CoachRuntimeHandle> {
        if (this.#runtime) return this.#runtime;
        if (!this.#loadingRuntime) {
            this.#loadingRuntime = import("./coach.svelte.js")
                .then((mod) => mod.coach)
                .finally(() => {
                    this.#loadingRuntime = null;
                });
        }
        return this.#loadingRuntime;
    }

    toggleCoach(invoker?: HTMLElement | null): void {
        if (this.#runtime) {
            this.#runtime.toggleCoach(invoker);
            return;
        }
        if (!this.enabled) return;
        void this.ensureRuntime().then((runtime) => {
            runtime.toggleCoach(invoker);
        });
    }
}

export const coachShell = new CoachShellState();
