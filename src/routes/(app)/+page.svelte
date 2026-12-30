<script lang="ts">
    import type { PageData } from "./$types";
    import { onMount, untrack, type Component } from "svelte";
    import { browser } from "$app/env";
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Checklist } from "#lib/components/checklist/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import LazyLoadError from "#lib/components/LazyLoadError.svelte";
    import * as Page from "#lib/components/page/index.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { fetchAllSeries, fetchPlayerRating, type PlayerRating } from "#lib/library.js";
    import { fetchProblemStateSummary, type ProblemStateSummary } from "#lib/progress.js";
    import { countDueReviewDebriefs, fetchUserDebriefs, type ProblemDebrief } from "#lib/debrief.js";
    import { computeHomeTrainingPulse, fetchPaceSubmissions, type PaceSubmissionRow } from "#lib/pace-analytics.js";
    import { formatPaceDuration } from "#lib/pacing.js";
    import { fetchSessions, type PracticeSessionRow } from "#lib/sessions.js";
    import { writePracticeHandoff } from "#lib/practice/handoff.js";

    import {
        evaluateGoals,
        dataForGoal,
        fetchGoalProgress,
        fetchGoals,
        mapGoalRow,
        planGoalRequests,
        stampAchievedGoals,
        type Goal,
        type GoalFamilyResults,
        type GoalRequestPlan,
    } from "#lib/goals/index.js";
    import type { Database } from "#lib/types/database.types.js";
    import { practiceSessionName, practiceSettingsForGoal } from "#lib/goals/practice.js";
    import type { SeriesNames } from "#lib/goals/presentation.js";
    import {
        attentionGoal,
        primaryGoal,
        promoteGoals,
        type GoalSnapshot,
        type PromotedGoal,
    } from "#lib/goals/promote.js";
    import { goto } from "$app/navigation";
    import {
        decideNextUp,
        homeProgressMetrics,
        type NextUpAction,
        type NextUpSessionDraft,
    } from "#lib/home-next.js";
    import { readHomeSnapshot, writeHomeSnapshot } from "#lib/home-snapshot.js";
    import { loadTestDraft } from "./practice/test-state";

    import {
        buildFocusPracticeHandoff,
        completeTourStep,
        completeWelcome,
        decideHomePresentation,
        dismissGettingStarted,
        emptyOnboarding,
        fetchHasCoachConversation,
        fetchOnboarding,
        hasProductHistory,
        homeContextualTip,
        mapOnboardingRow,
        markOnboardingRowKnown,
        rankGettingStarted,
        resumeTourStep,
        saveOnboarding,
        showGettingStarted,
        skipWelcome,
        startTour,
        acknowledgeSetGoal,
        acknowledgeTipInState,
        contextualTipCopy,
        type ContextualTipId,
        type OnboardingState,
        type TourFocusId,
    } from "#lib/onboarding/index.js";
    import { cn } from "#lib/utils.js";
    import HomeGoalRow from "./HomeGoalRow.svelte";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import ContextualTip from "./ContextualTip.svelte";
    import type { ComponentProps } from "svelte";
    import type TourViewType from "./TourView.svelte";

    let { data }: { data: PageData } = $props();
    let { supabase, user, profile } = $derived(data);

    const initialUserId = untrack(() => data.user?.id ?? null);
    const initialSnapshot = browser && initialUserId ? readHomeSnapshot(initialUserId) : null;
    const initialGoalsNow = initialSnapshot?.goalNowIso ? new Date(initialSnapshot.goalNowIso) : new Date();
    const initialGoalEvaluation =
        initialSnapshot && initialSnapshot.goalResults
            ? {
                  plan: planGoalRequests(initialSnapshot.goals, { now: initialGoalsNow }),
                  results: initialSnapshot.goalResults,
              }
            : null;

    let rating = $state<PlayerRating | null>(initialSnapshot?.rating ?? null);
    let summary = $state<ProblemStateSummary | null>(initialSnapshot?.summary ?? null);
    let paceSubmissions = $state.raw<PaceSubmissionRow[]>(initialSnapshot?.paceSubmissions ?? []);
    let userDebriefs = $state.raw<ProblemDebrief[]>(initialSnapshot?.userDebriefs ?? []);
    let activeSession = $state<PracticeSessionRow | null>(initialSnapshot?.activeSession ?? null);
    let loading = $state(initialSnapshot === null);
    let onboarding = $state<OnboardingState>(initialSnapshot?.onboarding ?? emptyOnboarding());
    let onboardingFailed = $state(false);
    let hasAnyGoal = $state(initialSnapshot?.hasAnyGoal ?? false);
    let hasCoachConversation = $state(initialSnapshot?.hasCoachConversation ?? false);
    let whiteboardHasContent = $state(false);
    let TourViewComponent = $state<Component<ComponentProps<typeof TourViewType>> | null>(null);
    let tourLoadError = $state(false);
    let tourRetry = $state(0);

    // Goals are loaded on their own, not inside `loadHome`: they are the one
    // section that can fail without costing the student anything else on the
    // page, and a full-catalog scope resolution should never hold up the rest.
    let goals = $state<Goal[]>(initialSnapshot?.goals ?? []);
    let goalEvaluation = $state<{
        plan: GoalRequestPlan;
        results: GoalFamilyResults;
    } | null>(initialGoalEvaluation);
    let goalsLoaded = $state(initialSnapshot !== null);
    let startingGoal = $state(false);
    let startingTourPractice = $state(false);
    // One "now" for every goal in a render pass.
    let goalsNow = $state(initialGoalsNow);

    // Series names for rendering goal scopes. Fetched only when a goal actually
    // names a series — a student whose goals are all whole-catalog should not
    // pay for the series list to render the words "the whole catalog".
    let seriesNames = $state<SeriesNames>(new Map(initialSnapshot?.seriesNames ?? []));

    function persistHomeSnapshot() {
        if (!browser || !user || onboardingFailed || loading) return;
        // Only cache the returning-user home dashboard, never mid-onboarding.
        if (onboarding.welcomeStatus === "unseen") return;
        writeHomeSnapshot(user.id, {
            rating,
            summary,
            paceSubmissions,
            userDebriefs,
            activeSession,
            onboarding,
            hasAnyGoal,
            hasCoachConversation,
            goals,
            goalResults: goalEvaluation?.results ?? null,
            goalNowIso: goalEvaluation ? goalsNow.toISOString() : null,
            seriesNames: [...seriesNames.entries()],
        });
    }

    /**
     * What the promoter needs: each goal's evaluated result, plus the raw period
     * row for streaks. `todayCount` never reaches `GoalProgressResult` — "how
     * many more today" is the most actionable number on this page and cannot be
     * derived from a streak length, so it is read from the family data directly
     * (as `types.ts` says surfaces wanting it should).
     */
    let goalSnapshots = $derived.by<GoalSnapshot[]>(() => {
        const evaluation = goalEvaluation;
        if (!evaluation) return [];
        const progress = evaluateGoals(goals, evaluation.plan, evaluation.results);
        return goals.map((goal) => {
            const slot = evaluation.plan.slots.get(goal.id);
            return {
                goal,
                result: progress.get(goal.id) ?? null,
                familyData: dataForGoal(goal, evaluation.plan, evaluation.results),
                period: slot?.family === "period" ? (evaluation.results.period?.[slot.index] ?? null) : null,
            };
        });
    });

    // Destination and urgency deliberately answer different questions. The
    // primary remains stable while `attention` identifies the commitment with
    // the strongest reason to act today.
    let mainGoal = $derived(primaryGoal(goals));
    let attention = $derived(attentionGoal(goalSnapshots, goalsNow));
    let mainEntry = $derived.by<PromotedGoal | null>(() => {
        if (!mainGoal) return null;

        return (
            goalSnapshots
                .map((snapshot) => promoteGoals([snapshot], goalsNow, 1)[0] ?? null)
                .find((entry) => entry?.goal.id === mainGoal.id) ?? {
                goal: mainGoal,
                result: goalSnapshots.find((snapshot) => snapshot.goal.id === mainGoal.id)?.result ?? null,
                reason: "remaining",
            }
        );
    });

    let activeSessionDraft = $derived.by<NextUpSessionDraft | null>(() => {
        if (!browser || !activeSession) return null;
        const draft = loadTestDraft(window.localStorage, activeSession.id);
        if (!draft) return null;
        const total = draft.answers.length;
        let answered = 0;
        let elapsedMs = 0;
        let hasFlagged = false;
        for (const entry of draft.answers) {
            if (entry.selectedChoice != null || entry.answer.trim().length > 0) {
                answered += 1;
            }
            elapsedMs += entry.elapsedMs;
            if (entry.flagged) hasFlagged = true;
        }
        const hasActivity =
            answered > 0 || elapsedMs > 0 || hasFlagged || draft.historyIndex > 0 || draft.segmentIndex > 0;
        const settingsObj =
            typeof activeSession.settings === "object" &&
            activeSession.settings !== null &&
            !Array.isArray(activeSession.settings)
                ? (activeSession.settings as Record<string, unknown>)
                : null;
        const timeLimitSeconds =
            typeof settingsObj?.timeLimitSeconds === "number" &&
            Number.isFinite(settingsObj.timeLimitSeconds) &&
            settingsObj.timeLimitSeconds > 0
                ? settingsObj.timeLimitSeconds
                : null;
        const isSegmented =
            typeof settingsObj?.pacing === "object" &&
            settingsObj.pacing !== null &&
            (settingsObj.pacing as Record<string, unknown>).kind === "segmented";
        const remainingMs =
            timeLimitSeconds != null && !isSegmented ? Math.max(0, timeLimitSeconds * 1000 - elapsedMs) : null;
        return { answered, total, remainingMs, hasActivity };
    });

    let attentionEntry = $derived(attention?.goal.id !== mainGoal?.id ? attention : null);
    let next = $derived(
        decideNextUp({
            session: activeSession ? { ...activeSession, draft: activeSessionDraft } : null,
            reviewDue: summary?.review_due ?? 0,
            leadGoal: mainEntry,
            goalsReady: goalsLoaded,
        }),
    );
    let isEmptyActiveSession = $derived(
        next.action.kind === "continue_session" &&
            activeSession != null &&
            activeSession.times_seen === 0 &&
            !(activeSessionDraft && (activeSessionDraft.answered > 0 || activeSessionDraft.hasActivity)),
    );
    let progressMetrics = $derived(
        homeProgressMetrics({
            summary,
            rating,
        }),
    );
    let ratingMetric = $derived(progressMetrics.find((m) => m.key === "rating") ?? null);
    let leadSeriesId = $derived.by<number | null>(() => {
        const raw = mainGoal?.scope.seriesIds?.[0];
        if (!raw) return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
    });
    let trainingPulse = $derived(computeHomeTrainingPulse(paceSubmissions, userDebriefs, leadSeriesId));
    let showDueResolvePill = $derived(trainingPulse.dueResolveCount > 0 && next.action.kind !== "review_due");
    let showProgressSection = $derived(
        progressMetrics.length > 0 || paceSubmissions.length > 0 || showDueResolvePill,
    );
    let goalAction = $derived(next.action.kind === "goal_practice" ? next.action : null);
    let presentation = $derived.by(() => {
        if (onboardingFailed) return "home" as const;
        if (loading) return null;
        return decideHomePresentation({
            status: onboarding.welcomeStatus,
            hasProductHistory: hasProductHistory({
                attempted: summary?.attempted ?? 0,
                seen: summary?.seen ?? 0,
                sessionTimesSeen: activeSession?.times_seen ?? 0,
            }),
        });
    });
    let gettingStarted = $derived.by(() => {
        const card = rankGettingStarted({
            attempted: summary?.attempted ?? 0,
            hasGoal: hasAnyGoal,
            hasCoachConversation,
            whiteboardHasContent,
            acknowledgedTips: onboarding.acknowledgedTips,
        });
        if (data.aiCoachEnabled) return card;
        const items = card.items.filter((item) => item.id !== "coach");
        return {
            items,
            completedCount: items.filter((item) => item.done).length,
            total: items.length,
        };
    });
    let gettingStartedVisible = $derived(
        !onboardingFailed &&
            presentation === "home" &&
            showGettingStarted({
                welcomeOver: true,
                dismissed: onboarding.gettingStartedDismissedAt != null,
                card: gettingStarted,
            }),
    );
    let homeTip = $derived.by((): ContextualTipId | null => {
        if (onboardingFailed || presentation !== "home") return null;
        return homeContextualTip({
            acknowledgedTips: onboarding.acknowledgedTips,
            attempted: summary?.attempted ?? 0,
            reviewDue: summary?.review_due ?? 0,
            hasGoal: Boolean(mainGoal),
        });
    });

    type OnboardingRow = Database["public"]["Tables"]["user_onboarding"]["Row"];
    type GoalRow = Database["public"]["Tables"]["goals"]["Row"];

    type HomeDashboardRpcPayload = {
        rating: PlayerRating | null;
        summary: ProblemStateSummary | null;
        activeTestSession: PracticeSessionRow | null;
        onboarding: OnboardingRow | null;
        hasCoachConversation: boolean;
        paceSubmissions: PaceSubmissionRow[];
        debriefs: ProblemDebrief[];
        goals: GoalRow[];
    };

    function isMissingRpcError(err: unknown): boolean {
        if (!err || typeof err !== "object") return false;
        const e = err as { code?: string; status?: number; message?: string };
        return e.code === "PGRST202" || e.code === "42883" || e.status === 404;
    }

    async function loadGoals(preloadedRows?: Goal[]) {
        if (!user) {
            goalsLoaded = true;
            return;
        }
        try {
            const rows = preloadedRows ?? (await fetchGoals(supabase, { includeArchived: true }));
            hasAnyGoal = rows.length > 0;
            if (hasAnyGoal) acknowledgeSetGoal();
            const active = rows.filter((goal) => !goal.archivedAt);
            goalsNow = new Date();
            const plan = planGoalRequests(active, { now: goalsNow });
            const needsSeries = rows.some((goal) => (goal.scope.seriesIds ?? []).length > 0);
            const [results, series] = await Promise.all([
                fetchGoalProgress(supabase, plan),
                needsSeries ? fetchAllSeries(supabase) : Promise.resolve(null),
            ]);
            // Home stamps achievements too, through the same helper the goals
            // page uses: the student should see "Achieved" on the screen they
            // open first, and the write is idempotent so both surfaces racing is
            // a non-event.
            const outcome = await stampAchievedGoals(supabase, active, evaluateGoals(active, plan, results));
            goals = outcome.goals;
            goalEvaluation = { plan, results };
            for (const goal of outcome.stamped) {
                toasts.success(goal.title, { title: "Goal achieved" });
            }
            if (series) {
                seriesNames = new Map(series.map((row) => [String(row.id), row.name]));
            }
            persistHomeSnapshot();
        } catch {
            // Deliberately quiet: a goals section that could not load is a
            // missing section, not a broken home page.
            goals = [];
            goalEvaluation = null;
            hasAnyGoal = false;
        } finally {
            goalsLoaded = true;
        }
    }

    /** Hand off the goal into Practice so it starts or resumes that goal's session. */
    async function practiceGoal(goal: Goal) {
        if (!user || startingGoal) return;
        startingGoal = true;
        try {
            writePracticeHandoff({
                kind: "goal",
                goalId: goal.id,
                name: practiceSessionName(goal),
                settings: practiceSettingsForGoal(goal),
            });
            await goto(resolve("practice"));
        } catch (e) {
            toasts.error((e as Error).message || "Failed to start practice.");
            startingGoal = false;
        }
    }

    async function persistOnboarding(state: OnboardingState) {
        onboarding = state;
        if (!user) return;
        try {
            await saveOnboarding(supabase, user.id, state);
        } catch {
            // Acknowledgement is best-effort: a failed write must never block Home.
        }
    }

    function nowIso() {
        return new Date().toISOString();
    }

    function skipOnboarding() {
        void persistOnboarding(skipWelcome(onboarding, nowIso()));
    }

    function dismissStarted() {
        void persistOnboarding(dismissGettingStarted(onboarding, nowIso()));
    }

    function dismissTip(id: ContextualTipId) {
        void persistOnboarding(acknowledgeTipInState(onboarding, id));
    }

    function advanceTour(completedIndex: number) {
        void persistOnboarding(completeTourStep(onboarding, completedIndex));
    }

    function finishTour() {
        void persistOnboarding(completeWelcome(onboarding, nowIso()));
    }

    async function startPracticeFromTour(focusId: TourFocusId | null) {
        if (startingTourPractice) return;
        startingTourPractice = true;
        try {
            const persistTask = persistOnboarding(completeWelcome(onboarding, nowIso()));
            if (focusId) {
                const rows = await fetchAllSeries(supabase).catch(() => []);
                const handoff = buildFocusPracticeHandoff(
                    focusId,
                    rows.map((row) => ({ value: String(row.id), label: row.name })),
                );
                if (handoff) writePracticeHandoff(handoff);
            }
            await persistTask;
            await goto(resolve("practice"));
        } catch (e) {
            toasts.error((e as Error).message || "Failed to start practice.");
            startingTourPractice = false;
        }
    }

    async function loadHome(options?: { silent?: boolean }) {
        if (!user) {
            loading = false;
            onboardingFailed = true;
            goalsLoaded = true;
            return;
        }

        if (!options?.silent) {
            loading = true;
        }
        onboardingFailed = false;
        let goalsStarted = false;
        try {
            let nextRating: PlayerRating | null;
            let nextSummary: ProblemStateSummary | null;
            let nextActiveTestSession: PracticeSessionRow | null;
            let nextOnboarding: OnboardingState;
            let coachExists: boolean;
            let nextPaceSubs: PaceSubmissionRow[];
            let nextDebriefs: ProblemDebrief[];
            let preloadedGoals: Goal[] | undefined;

            const rpcRes = await supabase.rpc("home_dashboard", { p_pace_limit: 400 });
            if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === "object" && !Array.isArray(rpcRes.data)) {
                const payload = rpcRes.data as unknown as HomeDashboardRpcPayload;
                nextRating = payload.rating ?? null;
                nextSummary = payload.summary ?? null;
                nextActiveTestSession = payload.activeTestSession ?? null;
                if (payload.onboarding) {
                    markOnboardingRowKnown(user.id);
                    nextOnboarding = mapOnboardingRow(payload.onboarding);
                } else {
                    nextOnboarding = emptyOnboarding();
                }
                coachExists = Boolean(payload.hasCoachConversation);
                nextPaceSubs = Array.isArray(payload.paceSubmissions) ? payload.paceSubmissions : [];
                nextDebriefs = Array.isArray(payload.debriefs) ? payload.debriefs : [];
                preloadedGoals = Array.isArray(payload.goals) ? payload.goals.map(mapGoalRow) : [];
            } else if (!rpcRes.error || isMissingRpcError(rpcRes.error)) {
                // Fallback for older databases without the `home_dashboard` RPC.
                const [r, s, activeSessions, ob, coach, pace, debriefs] = await Promise.all([
                    fetchPlayerRating(supabase, user.id),
                    fetchProblemStateSummary(supabase),
                    fetchSessions(supabase, { status: "active" }),
                    fetchOnboarding(supabase, user.id).catch(() => {
                        onboardingFailed = true;
                        return emptyOnboarding();
                    }),
                    fetchHasCoachConversation(supabase).catch(() => false),
                    fetchPaceSubmissions(supabase, { limit: 400 }).catch(() => [] as PaceSubmissionRow[]),
                    fetchUserDebriefs(supabase, user.id).catch(() => [] as ProblemDebrief[]),
                ]);
                nextRating = r;
                nextSummary = s;
                nextActiveTestSession =
                    activeSessions.find((row) => {
                        const settings = row.settings;
                        return (
                            typeof settings === "object" &&
                            settings !== null &&
                            !Array.isArray(settings) &&
                            (settings as Record<string, unknown>).format === "test"
                        );
                    }) ?? null;
                nextOnboarding = ob;
                coachExists = coach;
                nextPaceSubs = pace;
                nextDebriefs = debriefs;
            } else {
                throw rpcRes.error;
            }

            // Kick off goal progress evaluation immediately (non-blocking) with the
            // already-fetched goals rows so we never wait on goal RPCs before painting.
            goalsStarted = true;
            void loadGoals(preloadedGoals);

            const dueResolveCount = countDueReviewDebriefs(nextDebriefs);
            rating = nextRating;
            summary = nextSummary ? { ...nextSummary, review_due: dueResolveCount } : null;
            paceSubmissions = nextPaceSubs;
            userDebriefs = nextDebriefs;
            activeSession = nextActiveTestSession;
            hasCoachConversation = coachExists;
            const hasStoredWhiteboard =
                typeof localStorage !== "undefined" &&
                Boolean(localStorage.getItem("whiteboard:scratch") || localStorage.getItem("whiteboard:page"));
            if (hasStoredWhiteboard) {
                const { restoreDocument } = await import("#lib/whiteboard/persistence.js");
                const scratch = restoreDocument("whiteboard:scratch");
                const pageBoard = restoreDocument("whiteboard:page");
                whiteboardHasContent = (scratch?.items.length ?? 0) > 0 || (pageBoard?.items.length ?? 0) > 0;
            } else {
                whiteboardHasContent = false;
            }
            if (!onboardingFailed) {
                onboarding = nextOnboarding;
                if (nextOnboarding.welcomeStatus === "unseen") {
                    const history = hasProductHistory({
                        attempted: nextSummary?.attempted ?? 0,
                        seen: nextSummary?.seen ?? 0,
                        sessionTimesSeen: activeSession?.times_seen ?? 0,
                    });
                    void persistOnboarding(
                        history ? skipWelcome(nextOnboarding, nowIso()) : startTour(nextOnboarding, nowIso()),
                    );
                }
            }
        } catch (e) {
            if (!goalsStarted) {
                void loadGoals();
            }
            if (!options?.silent) {
                toasts.error((e as Error).message || "Failed to load your home page.");
            }
        } finally {
            loading = false;
            persistHomeSnapshot();
        }
    }

    $effect(() => {
        void tourRetry;
        if (presentation !== "introduction" || TourViewComponent || tourLoadError) return;
        void import("./TourView.svelte")
            .then((mod) => {
                TourViewComponent = mod.default;
            })
            .catch(() => {
                tourLoadError = true;
            });
    });

    onMount(() => {
        void loadHome({ silent: initialSnapshot !== null });
    });

    function nextHref(action: NextUpAction): string | undefined {
        switch (action.kind) {
            case "continue_session":
                return resolve(`practice?session=${action.sessionId}`);
            case "review_due":
                return resolve("progress?view=review");
            case "start_practice":
                return resolve("practice");
            default:
                return undefined;
        }
    }

    function relativeDate(value: string) {
        const date = new Date(value);
        const today = new Date();
        const startToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        const startDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
        const days = Math.round((startToday.getTime() - startDate.getTime()) / 86_400_000);

        if (days === 0) return "Today";
        if (days === 1) return "Yesterday";
        return new Intl.DateTimeFormat(undefined, {
            month: "short",
            day: "numeric",
        }).format(date);
    }
</script>

<svelte:head>
    <title>Home · ProblemCloud</title>
</svelte:head>

{#if !user}
    <Page.Root width="standard">
        <Page.Header title="Practice as a guest" description="Guest practice is saved in this browser only." />
        <section class="rounded-xl border border-border bg-surface-container-lowest p-6 shadow-xs">
            <p class="max-w-prose type-secondary text-muted-foreground">
                Create a free account to keep your progress, goals, and sessions across browsers and devices.
            </p>
            <div class="mt-5 flex flex-wrap gap-2">
                <Button href={resolve("auth/signup")}>Create free account <Icon name="arrow_forward" /></Button>
                <Button href={resolve("practice")} variant="outline">Practice as a guest</Button>
                <Button href={resolve("library")} variant="ghost">Browse problems</Button>
            </div>

            <p class="mt-4 type-secondary text-muted-foreground">
                Already have an account?
                <a class="underline" href={resolve("auth/login")}>Log in</a>.
            </p>
        </section>
    </Page.Root>
{:else if presentation === "introduction"}
    {#if TourViewComponent}
        <TourViewComponent
            initialStep={resumeTourStep(onboarding.lastCompletedTourStep)}
            username={profile?.username ?? null}
            aiCoachEnabled={Boolean(data.aiCoachEnabled)}
            busy={startingTourPractice}
            onskip={skipOnboarding}
            onadvance={advanceTour}
            onfinish={finishTour}
            onstartpractice={startPracticeFromTour}
        />
    {:else if tourLoadError}
        <LazyLoadError
            title="Couldn't load introduction"
            fullHeight
            onRetry={() => {
                tourLoadError = false;
                tourRetry += 1;
            }}
            onClose={skipOnboarding}
            closeLabel="Skip"
        />
    {/if}
{:else}
    <!-- The header is deliberately outside the loading gate: it needs only
        `profile`, which the (app) layout already loads and SSRs. Gating it
        behind the dashboard's five client fetches left the first paint with
        no LCP-eligible text at all (the skeleton is bare divs), so LCP waited
        for the slowest fetch instead of landing with FCP. -->
    <Page.Root width="standard">
        <Page.Header title={`Welcome back${profile?.username ? `, ${profile.username}` : ""}`} />
        {#if loading}
            <div class="relative flex flex-col gap-10" role="status" aria-label="Loading your dashboard">
                <section
                    class="flex flex-col gap-5 rounded-xl border border-border bg-surface-container-lowest p-5 shadow-xs sm:p-6"
                >
                    <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div class="space-y-2">
                            <Skeleton class="h-6 w-36 rounded-md" />
                            <Skeleton class="h-4 w-64 rounded-sm" />
                        </div>
                        <Skeleton class="h-4 w-24 rounded-sm" />
                    </div>
                    <div class="border-t border-border/60 pt-5 space-y-3">
                        <div class="flex items-center justify-between">
                            <Skeleton class="h-4 w-40 rounded-sm" />
                            <Skeleton class="h-4 w-16 rounded-sm" />
                        </div>
                        <Skeleton class="h-2 w-full rounded-full" />
                    </div>
                    <div>
                        <Skeleton class="h-10 w-36 rounded-md" />
                    </div>
                </section>

                <section class="space-y-4">
                    <div class="flex items-center justify-between">
                        <Skeleton class="h-6 w-28 rounded-md" />
                        <Skeleton class="h-8 w-24 rounded-md" />
                    </div>
                    <div class="grid grid-cols-2 border-y border-border sm:grid-cols-3 sm:divide-x sm:divide-border">
                        <div class="space-y-2 py-4 pr-4 sm:pr-5">
                            <Skeleton class="h-3.5 w-16 rounded-sm" />
                            <Skeleton class="h-8 w-14 rounded-md" />
                            <Skeleton class="h-3.5 w-24 rounded-sm" />
                        </div>
                        <div class="space-y-2 border-l border-border py-4 pl-4 sm:border-l-0 sm:px-5">
                            <Skeleton class="h-3.5 w-24 rounded-sm" />
                            <Skeleton class="h-8 w-16 rounded-md" />
                            <Skeleton class="h-3.5 w-20 rounded-sm" />
                        </div>
                        <div
                            class="col-span-2 space-y-2 border-t border-border py-4 sm:col-span-1 sm:border-t-0 sm:pl-5"
                        >
                            <Skeleton class="h-3.5 w-14 rounded-sm" />
                            <Skeleton class="h-8 w-16 rounded-md" />
                            <Skeleton class="h-3.5 w-12 rounded-sm" />
                        </div>
                    </div>
                </section>
                <span class="sr-only">Loading your next step…</span>
            </div>
        {:else}
            <div class="flex flex-col gap-10 animate-fade-in">
                <section
                    aria-labelledby="next-up-title"
                    class="flex flex-col gap-5 rounded-xl border border-border bg-surface-container-lowest p-5 shadow-xs sm:p-6"
                >
                    <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                            <h2 id="next-up-title" class="type-section-title">
                                {next.work.title}
                            </h2>
                            {#if next.work.detail}
                                <p class="mt-1 type-secondary text-muted-foreground">
                                    {next.work.detail}
                                </p>
                            {/if}
                        </div>

                        {#if next.work.lastActiveAt}
                            <span class="type-caption text-muted-foreground">
                                Active {relativeDate(next.work.lastActiveAt)}
                            </span>
                        {/if}
                    </div>

                    {#if next.action.kind === "continue_session"}
                        <div class="flex flex-wrap items-center gap-2">
                            <Button href={nextHref(next.action)} class="max-sm:w-full">
                                {next.action.label}
                                <Icon name="arrow_forward" />
                            </Button>
                            {#if isEmptyActiveSession}
                                <Button href={resolve("tests")} variant="ghost" class="max-sm:w-full">
                                    All tests
                                </Button>
                            {/if}
                        </div>

                        {#if next.commitment.kind === "goal"}
                            <HomeGoalRow
                                entry={next.commitment.entry}
                                {seriesNames}
                                now={goalsNow}
                                busy={startingGoal}
                                onpractice={practiceGoal}
                                showAction={true}
                                hideFallbackCaption
                                class="border-t border-border/60 pt-5"
                            />
                        {:else if next.commitment.kind === "invitation"}
                            <p class="border-t border-border/60 pt-5 type-secondary text-muted-foreground">
                                No goal yet —
                                <a
                                    href={resolve("goals?new=1")}
                                    class="text-foreground underline decoration-border underline-offset-4 hover:text-foreground"
                                >
                                    Set a direction
                                </a>.
                            </p>
                        {/if}
                    {:else}
                        {#if next.commitment.kind === "goal"}
                            <HomeGoalRow
                                entry={next.commitment.entry}
                                {seriesNames}
                                now={goalsNow}
                                busy={startingGoal}
                                onpractice={practiceGoal}
                                showAction={false}
                                hideFallbackCaption
                                class="border-t border-border/60 pt-5"
                            />
                        {:else if next.commitment.kind === "invitation"}
                            <p class="border-t border-border/60 pt-5 type-secondary text-muted-foreground">
                                No goal yet —
                                <a
                                    href={resolve("goals?new=1")}
                                    class="text-foreground underline decoration-border underline-offset-4 hover:text-foreground"
                                >
                                    Set a direction
                                </a>.
                            </p>
                        {/if}

                        <div>
                            {#if goalAction}
                                <Button
                                    class="max-sm:w-full"
                                    onclick={() => {
                                        if (goalAction) void practiceGoal(goalAction.goal);
                                    }}
                                    disabled={startingGoal}
                                >
                                    {goalAction.label}
                                    <Icon name="arrow_forward" />
                                </Button>
                            {:else}
                                <Button href={nextHref(next.action)} class="max-sm:w-full">
                                    {next.action.label}
                                    <Icon name="arrow_forward" />
                                </Button>
                            {/if}
                        </div>
                    {/if}
                </section>

                {#if gettingStartedVisible}
                    <Checklist title="Getting started" items={gettingStarted.items} ondismiss={dismissStarted} />
                {/if}

                {#if homeTip}
                    {const tipId = $derived(homeTip)}
                    <ContextualTip body={contextualTipCopy(tipId).body} ondismiss={() => dismissTip(tipId)} />
                {/if}

                {#if attentionEntry}
                    <Page.Section title="Needs attention">
                        {#snippet actions()}
                            <Button href={resolve("goals")} variant="ghost" size="sm"
                                >All goals <Icon name="arrow_forward" /></Button
                            >
                        {/snippet}

                        <div class="divide-y divide-border border-y border-border">
                            <HomeGoalRow
                                entry={attentionEntry}
                                {seriesNames}
                                now={goalsNow}
                                busy={startingGoal}
                                onpractice={practiceGoal}
                                hideFallbackCaption
                                class="py-4"
                            />
                        </div>
                    </Page.Section>
                {/if}

                {#if showProgressSection}
                    <Page.Section title="Progress">
                        {#snippet actions()}
                            <Button href={resolve("progress")} variant="ghost" size="sm"
                                >View progress <Icon name="arrow_forward" /></Button
                            >
                        {/snippet}

                        {#if showDueResolvePill}
                            <div class="mb-3 flex flex-wrap items-center gap-2">
                                <a
                                    href={resolve("progress?view=review")}
                                    class="inline-flex min-h-10 md:min-h-8 items-center gap-2 md:gap-1.5 rounded-md border border-border bg-surface-container-lowest px-3.5 md:px-3 py-2 md:py-1.5 text-sm md:text-xs font-medium text-foreground shadow-xs transition-colors hover:border-input hover:bg-muted/40"
                                >
                                    <span>Re-solve due</span>
                                    <span
                                        class="rounded-sm bg-primary-soft px-1.5 py-0.5 font-mono text-xs md:text-[11px] font-semibold text-primary-soft-foreground tabular-nums"
                                    >
                                        {trainingPulse.dueResolveCount}
                                    </span>
                                </a>
                            </div>
                        {/if}

                        <dl class="grid grid-cols-2 border-y border-border sm:grid-cols-3 sm:divide-x sm:divide-border">
                            <div class="py-4 pr-4 sm:pr-5">
                                <dt class="type-caption text-muted-foreground">This week</dt>
                                <dd class="mt-1 type-display tabular-nums text-foreground">
                                    {trainingPulse.weekSolved}
                                </dd>
                                <p class="mt-1 type-caption text-muted-foreground">
                                    solved{#if trainingPulse.prevWeekSolved > 0}
                                        · {trainingPulse.weekDelta >= 0 ? "+" : ""}{trainingPulse.weekDelta} vs last wk{/if}
                                </p>
                            </div>

                            {#if trainingPulse.focusBand}
                                <div class="border-l border-border py-4 pl-4 sm:border-l-0 sm:px-5">
                                    <dt class="type-caption text-muted-foreground">
                                        {trainingPulse.focusBand.seriesName}
                                        {trainingPulse.focusBand.bandLabel}
                                    </dt>
                                    <dd class="mt-1 type-display tabular-nums text-foreground">
                                        {formatPaceDuration(trainingPulse.focusBand.medianTimeMs / 1000)}
                                    </dd>
                                    <p class="mt-1 type-caption text-muted-foreground">
                                        target {formatPaceDuration(trainingPulse.focusBand.targetSeconds)}
                                        {#if trainingPulse.focusBand.deltaMs != null && Math.abs(trainingPulse.focusBand.deltaMs) >= 30_000}
                                            · {trainingPulse.focusBand.deltaMs < 0 ? "↓" : "↑"}{formatPaceDuration(
                                                Math.abs(trainingPulse.focusBand.deltaMs) / 1000,
                                            )}
                                        {/if}
                                    </p>
                                </div>
                            {:else if trainingPulse.onPaceRate30d != null}
                                <div class="border-l border-border py-4 pl-4 sm:border-l-0 sm:px-5">
                                    <dt class="type-caption text-muted-foreground">On target (30d)</dt>
                                    <dd class="mt-1 type-display tabular-nums text-foreground">
                                        {Math.round(trainingPulse.onPaceRate30d * 100)}%
                                    </dd>
                                    <p class="mt-1 type-caption text-muted-foreground">
                                        {trainingPulse.onPaceSample30d} graded
                                    </p>
                                </div>
                            {/if}

                            {#if ratingMetric}
                                <div class="col-span-2 border-t border-border py-4 sm:col-span-1 sm:border-t-0 sm:pl-5">
                                    <dt class="type-caption text-muted-foreground">{ratingMetric.label}</dt>
                                    <dd class="mt-1 type-display tabular-nums text-foreground">
                                        {ratingMetric.value}
                                    </dd>
                                    {#if ratingMetric.caption}
                                        <p class="mt-1 type-caption text-muted-foreground">
                                            {ratingMetric.caption}
                                        </p>
                                    {/if}
                                </div>
                            {:else if trainingPulse.focusBand && trainingPulse.onPaceRate30d != null}
                                <div class="col-span-2 border-t border-border py-4 sm:col-span-1 sm:border-t-0 sm:pl-5">
                                    <dt class="type-caption text-muted-foreground">On target (30d)</dt>
                                    <dd class="mt-1 type-display tabular-nums text-foreground">
                                        {Math.round(trainingPulse.onPaceRate30d * 100)}%
                                    </dd>
                                    <p class="mt-1 type-caption text-muted-foreground">
                                        {trainingPulse.onPaceSample30d} graded
                                    </p>
                                </div>
                            {/if}
                        </dl>
                    </Page.Section>
                {/if}
            </div>
        {/if}
    </Page.Root>
{/if}
