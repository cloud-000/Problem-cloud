<script lang="ts">
    import type { PageData } from "./$types";
    import { goto } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { page } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Modal } from "#lib/components/modal/index.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import * as Page from "#lib/components/page/index.js";
    import { RangeSlider } from "#lib/components/range-slider/index.js";
    import { Select, type SelectOption } from "#lib/components/select/index.js";
    import { Switch } from "#lib/components/toggle/index.js";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import { fetchAllSeries, fetchPlayerRating, fetchTestsForSeries, type TestSummary } from "#lib/library.js";
    import {
        fetchSessions,
        startSession,
        renameSession,
        deleteSession,
        resumeSession,
        type PracticeSessionRow,
    } from "#lib/sessions.js";
    import {
        resolveTimingRule,
        timingPacing,
        timingSummary,
        timingTotalSeconds,
        type Pacing,
        type TimingRule,
    } from "#lib/test-timing.js";
    import {
        MAX_HISTORY_COUNT,
        defaultTestSettings,
        defaultTimedSetSettings,
        drawProblemSet,
        type PracticeSettings,
    } from "#lib/trainer.js";
    import {
        CUSTOM_PACE_DEFAULT_SECONDS,
        CUSTOM_PACE_MAX_SECONDS,
        CUSTOM_PACE_MIN_SECONDS,
        TIMED_SET_PRESETS,
        estimateSetMinutes,
        formatPaceDuration,
        type TargetPaceMode,
        type TimedSetPreset,
    } from "#lib/pacing.js";
    import {
        clearSessionDraft,
        draftRequiresAccount,
        parseSessionDraft,
        withSessionPresetReturn,
        writeSessionDraft,
        type SessionDraft,
    } from "#lib/practice-launch.js";
    import { cn } from "#lib/utils.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { guestPracticeRepository } from "#lib/guest-practice/repository.js";
    import { markGuestSeenAppShell } from "#lib/guest-app-shell.js";
    import { onDestroy, onMount, untrack } from "svelte";
    import SessionCard from "./SessionCard.svelte";
    import GuestSessionsView from "./GuestSessionsView.svelte";
    import PracticeFilters from "./PracticeFilters.svelte";
    import Track from "./Track.svelte";
    import { createPracticeSettingsForm, practiceSettingsFromForm } from "./practice-settings";

    let { data }: { data: PageData } = $props();
    let { supabase, user } = $derived(data);

    let sessions = $state<PracticeSessionRow[]>([]);
    let loading = $state(true);
    let errorMsg = $state<string | null>(null);
    let busy = $state(false);
    let activeSession = $derived(
        sessions.find((session) => session.status === "active") ?? null,
    );
    let savedSessions = $derived(
        activeSession
        ? sessions.filter((session) => session.id !== activeSession.id)
            : sessions,
    );

    // ---- New-session dialog ----------------------------------------------------
    type SeriesOption = Awaited<ReturnType<typeof fetchAllSeries>>[number];

    let dialogOpen = $state(false);
    let dialogName = $state("");
    let dialogFormat = $state<"practice" | "set" | "test">("practice");
    let series = $state<SeriesOption[]>([]);
    let tests = $state<TestSummary[]>([]);
    let testsLoading = $state(false);
    let selectedSeriesId = $state<string>(""); // stringified id for <Select>
    let selectedTestId = $state<string>("");
    // Slider value in the resolved rule's unit (min/pair, sec/problem, or total min).
    let unitValue = $state(0);
    let mockTimeManual = $state(false);
    let invalidMockTime = $state<number | null>(null);
    let unlimited = $state(false);
    // Segmented pacing only: strict expiry hard-locks + auto-advances each segment
    // at 0:00; lenient lets the clock run red and overrun until the user submits.
    let strictTiming = $state(true);
    // Test-format opt-ins (both default off, matching a real mock). `allowPause`
    // restores the pausable clock; `revealPerSegment` grades + reveals each
    // Countdown problem the moment its segment is submitted.
    let allowPause = $state(false);
    let revealPerSegment = $state(false);
    // Custom Timed Set options (pooled clock over a drawn set of problems).
    let setCount = $state(5);
    let setMinutes = $state(45);
    let setMinutesManual = $state(false);
    let setUnlimited = $state(false);
    let setPool = $state<"never" | "any" | "missed" | "attempted">("never");
    let setPaceMode = $state<TargetPaceMode>("auto");
    let setPaceSeconds = $state(CUSTOM_PACE_DEFAULT_SECONDS);
    let dialogError = $state<string | null>(null);
    let draftLoading = $state(false);
    let seriesLoaded = $state(false);
    let seriesRequest: Promise<void> | undefined;
    let testRequest = 0;
    let draftRevision = 0;
    let openingDraft = false;
    // Shared scope, history, and session options; the same form is used in-session.
    let practiceForm = $state(createPracticeSettingsForm());

    const setPoolOptions = [
        { value: "never", label: "Never attempted" },
        { value: "missed", label: "Previously missed" },
        { value: "attempted", label: "Attempted before" },
        { value: "any", label: "Any" },
    ];
    const setPaceModeOptions = [
        { value: "auto", label: "Auto (contest band)" },
        { value: "custom", label: "Custom per problem" },
        { value: "off", label: "Off" },
    ];

    let availablePresets = $derived.by(() =>
        TIMED_SET_PRESETS.flatMap((preset) => {
            const match = series.find((s) => preset.seriesMatcher.test(s.name));
            return match ? [{ preset, series: match }] : [];
        }),
    );

    // Auto-estimate pooled set duration from the chosen contest band & count
    // until the user explicitly drags the total-time slider.
    $effect(() => {
        if (dialogFormat !== "set" || setMinutesManual) return;
        const primarySeriesId = practiceForm.seriesIds[0];
        const seriesName = primarySeriesId
            ? (series.find((s) => String(s.id) === primarySeriesId)?.name ?? null)
            : null;
        const problemNumbers = primarySeriesId
            ? practiceForm.seriesScopes[primarySeriesId]?.problemNumbers
            : undefined;
        setMinutes = estimateSetMinutes({
            seriesName,
            problemNumbers,
            count: setCount,
            overridePerProblemSeconds: setPaceMode === "custom" ? setPaceSeconds : null,
        });
    });

    // Typed narrower than `SelectOption[]` (no bare-string variant) so this same
    // array can feed both the test-format `<Select>` below and the practice-format
    // `<Track>`, which needs the `{ value; label }` object shape.
    let seriesOptions = $derived<{ value: string; label: string }[]>(
        series.map((s) => ({ value: String(s.id), label: s.name })),
    );
    // Tests scoped to the chosen series, newest first (fetch order preserved).
    let seriesTests = $derived(
        selectedSeriesId === ""
            ? []
            : tests.filter((t) => String(t.series_id) === selectedSeriesId),
    );
    let testOptions = $derived<SelectOption[]>(
        seriesTests.map((t) => ({
            value: String(t.id),
            label: t.year ? `${t.name} (${t.year})` : t.name,
        })),
    );
    let selectedTest = $derived(
        seriesTests.find((t) => String(t.id) === selectedTestId) ?? null,
    );
    let selectedSeriesName = $derived(
        series.find((s) => String(s.id) === selectedSeriesId)?.name ?? null,
    );
    // The active timing rule for the chosen test — drives the slider's unit,
    // bounds, and label. Null until a test is picked.
    let rule = $derived<TimingRule | null>(
        selectedTest
            ? resolveTimingRule({
                  seriesName: selectedSeriesName,
                  format: selectedTest.format,
                  problemCount: selectedTest.problemCount,
                  dbTimeLimitSeconds: selectedTest.time_limit_seconds,
              })
            : null,
    );
    // Reads the reactive `rule`, so it re-runs when the slider unit changes.
    function sliderFormat(v: number): string {
        return rule?.mode === "per-problem-seconds" ? `${v}s` : `${v}m`;
    }
    // Segmented rules (Target pairs / Countdown problems) pace the test in
    // independently-timed segments, which is where strict/lenient timing applies.
    let isSegmentedRule = $derived(
        rule?.mode === "per-pair-minutes" || rule?.mode === "per-problem-seconds",
    );
    // Countdown (single-problem segments) is the only pacing where per-segment
    // reveal makes sense — a pair or a pooled clock reveals nothing mid-run.
    let isCountdownRule = $derived(rule?.mode === "per-problem-seconds");

    let missingScope = $derived(seriesLoaded && dialogFormat !== "test" &&
        practiceForm.seriesIds.some((id) => !seriesOptions.some((option) => option.value === id)),
    );
    let canCreate = $derived(!draftLoading && !missingScope &&
        (dialogFormat !== "test" || (selectedTest != null && invalidMockTime == null)),
    );

    function resetDialog(format: "practice" | "set" | "test" = "practice") {
        dialogName = "";
        dialogFormat = format;
        dialogError = null;
        selectedSeriesId = "";
        selectedTestId = "";
        tests = [];
        testsLoading = false;
        unitValue = 0;
        mockTimeManual = false;
        invalidMockTime = null;
        unlimited = false;
        strictTiming = true;
        allowPause = false;
        revealPerSegment = false;
        setCount = 5;
        setMinutes = 45;
        setMinutesManual = false;
        setUnlimited = false;
        setPool = "never";
        setPaceMode = "auto";
        setPaceSeconds = CUSTOM_PACE_DEFAULT_SECONDS;
        practiceForm = createPracticeSettingsForm();
    }

    function openDialog(format: "practice" | "set" | "test" = "practice") {
        if (busy) return;
        resetDialog(format);
        openingDraft = true;
        dialogOpen = true;
        if (series.length === 0) loadSeries();
    }

    function applyTimedSetPreset(preset: TimedSetPreset, matchedSeries: SeriesOption) {
        const id = String(matchedSeries.id);
        dialogName = preset.label;
        dialogError = null;
        practiceForm = createPracticeSettingsForm({
            seriesIds: [id],
            seriesScopes: {
                [id]: {
                    divisions: [],
                    formats: [],
                    problemNumbers: [...preset.problemNumbers],
                },
            },
            adaptive: false,
        });
        setCount = preset.count;
        setMinutes = preset.totalMinutes;
        setMinutesManual = true;
        setUnlimited = false;
        setPool = "never";
        setPaceMode = "auto";
    }

    function openPresetDialog(preset: TimedSetPreset, matchedSeries: SeriesOption) {
        if (!user || busy) return;
        resetDialog("set");
        applyTimedSetPreset(preset, matchedSeries);
        openingDraft = true;
        dialogOpen = true;
    }

    function loadSeries() {
        seriesRequest ??= fetchAllSeries(supabase).then((result) => {
            series = result;
            seriesLoaded = true;
        }).catch((error: Error) => {
            seriesRequest = undefined;
            errorMsg = error.message || "Failed to load series";
        });
        return seriesRequest;
    }

    async function onSeriesChange(value: string) {
        const request = ++testRequest;
        selectedSeriesId = value;
        selectedTestId = "";
        invalidMockTime = null;
        tests = [];
        testsLoading = false;
        dialogError = null;
        if (!value) return;
        testsLoading = true;
        try {
            const result = await fetchTestsForSeries(supabase, value);
            if (request === testRequest) tests = result;
        } catch (e) {
            if (request === testRequest) dialogError = (e as Error).message || "Failed to load tests";
        } finally {
            if (request === testRequest) testsLoading = false;
        }
    }

    // Seed the time slider from the chosen test's timing rule.
    function onTestChange(value: string) {
        selectedTestId = value;
        const test = seriesTests.find((t) => String(t.id) === value);
        if (!test) return;
        dialogError = null;
        unlimited = false;
        mockTimeManual = false;
        invalidMockTime = null;
        unitValue = resolveTimingRule({
            seriesName: selectedSeriesName,
            format: test.format,
            problemCount: test.problemCount,
            dbTimeLimitSeconds: test.time_limit_seconds,
        }).unitDefault;
    }

    async function applyDraft(draft: SessionDraft, revision: number) {
        resetDialog(draft.kind === "timed" ? "set" : draft.kind === "mock" ? "test" : "practice");
        dialogName = draft.name ?? "";
        dialogOpen = true;
        if (draft.kind === "practice") {
            practiceForm = createPracticeSettingsForm(draft.settings);
            return;
        }

        allowPause = draft.allowPause;
        setPaceMode = draft.pace.targetPaceMode ?? "auto";
        setPaceSeconds = draft.pace.targetPaceSeconds ?? CUSTOM_PACE_DEFAULT_SECONDS;
        if (draft.kind === "timed") {
            practiceForm = createPracticeSettingsForm(draft.scope);
            setCount = draft.count;
            setPool = draft.pool;
            setUnlimited = draft.minutes === "unlimited";
            if (typeof draft.minutes === "number") {
                setMinutes = draft.minutes;
                setMinutesManual = true;
            }
            return;
        }

        strictTiming = draft.strictTiming;
        revealPerSegment = draft.revealPerSegment;
        if (draft.seriesId != null) {
            const seriesId = String(draft.seriesId);
            await loadSeries();
            if (revision !== draftRevision) return;
            if (seriesOptions.some((option) => option.value === seriesId)) {
                await onSeriesChange(seriesId);
                if (revision !== draftRevision) return;
                if (draft.testId != null) {
                    const testId = String(draft.testId);
                    selectedTestId = testId;
                    if (selectedTest) onTestChange(testId);
                    else dialogError ??= "The test in this preset is unavailable. Choose another test.";
                }
            } else {
                selectedSeriesId = seriesId;
                selectedTestId = draft.testId?.toString() ?? "";
                dialogError = "The series in this preset is unavailable. Choose another series.";
            }
        }
        unlimited = draft.time === "unlimited";
        if (typeof draft.time === "number") {
            if (rule && draft.time >= rule.unitMin && draft.time <= rule.unitMax &&
                (draft.time - rule.unitMin) % rule.unitStep === 0) {
                unitValue = draft.time;
                mockTimeManual = true;
            } else {
                invalidMockTime = draft.time;
                if (rule) dialogError = "This preset's time is unavailable for the selected test. Adjust the time before starting.";
            }
        }
    }

    const currentDraft = $derived.by<SessionDraft>(() => {
        const name = dialogName;
        if (dialogFormat === "practice") {
            return { kind: "practice", name, settings: practiceSettingsFromForm(practiceForm) };
        }
        const pace = { targetPaceMode: setPaceMode, targetPaceSeconds: setPaceSeconds };
        if (dialogFormat === "set") {
            const { topic, seriesIds, seriesScopes } = practiceSettingsFromForm(practiceForm);
            return {
                kind: "timed", name, scope: { topic, seriesIds, seriesScopes },
                count: setCount, pool: setPool, allowPause, pace,
                minutes: setUnlimited ? "unlimited" : setMinutesManual ? setMinutes : undefined,
            };
        }
        return {
            kind: "mock", name, allowPause, strictTiming, revealPerSegment, pace,
            seriesId: selectedSeriesId ? Number(selectedSeriesId) : undefined,
            testId: selectedTestId ? Number(selectedTestId) : undefined,
            time: unlimited ? "unlimited" : invalidMockTime ?? (mockTimeManual ? unitValue : undefined),
        };
    });

    const currentUrl = () => new URL((page.shallow?.url ?? page.url).href);
    const needsAccount = $derived(!user && draftRequiresAccount(currentDraft));
    const signInHref = $derived.by(() => {
        const preset = writeSessionDraft(currentUrl(), currentDraft);
        return withSessionPresetReturn(resolve('auth/login'), `${preset.pathname}${preset.search}${preset.hash}`);
    });
    let authoredUrl: string | undefined;
    let urlWrites = Promise.resolve();
    function queueUrlWrite(write: () => Promise<void>) {
        urlWrites = urlWrites.then(write).catch((error: Error) => { toasts.error(error.message); });
    }

    async function navigateDraft(url: URL, replace: boolean, sessionDraftOpened = page.state.sessionDraftOpened) {
        authoredUrl = url.href;
        try {
            await goto(url, { shallow: true, replace, state: { ...page.state, sessionDraftOpened } });
        } finally {
            if (currentUrl().href !== url.href) authoredUrl = undefined;
        }
    }

    $effect(() => {
        if (!dialogOpen || draftLoading || busy) return;
        const draft = currentDraft;
        const revision = draftRevision;
        const timer = setTimeout(() => queueUrlWrite(async () => {
            if (revision !== draftRevision || !dialogOpen || busy) return;
            const url = currentUrl();
            const next = writeSessionDraft(url, draft);
            if (next.href === url.href) return;
            const push = openingDraft;
            await navigateDraft(next, !push, push || page.state.sessionDraftOpened);
            if (revision === draftRevision) openingDraft = false;
        }), openingDraft ? 0 : 150);
        return () => clearTimeout(timer);
    });

    function closeDraft() {
        const revision = ++draftRevision;
        ++testRequest;
        openingDraft = false;
        draftLoading = false;
        dialogOpen = false;
        queueUrlWrite(async () => {
            if (revision !== draftRevision) return;
            const url = currentUrl();
            const cleaned = clearSessionDraft(url);
            if (cleaned.href === url.href) return;
            if (page.state.sessionDraftOpened) history.back();
            else await navigateDraft(cleaned, true);
        });
    }

    async function copyPreset() {
        try {
            const url = currentUrl();
            url.search = "";
            url.hash = "";
            await navigator.clipboard.writeText(writeSessionDraft(url, currentDraft).href);
            toasts.success("Preset link copied.");
        } catch {
            toasts.error("Could not copy the preset link. You can copy it from the address bar.");
        }
    }

    function restoreDraft(url: URL) {
        const revision = ++draftRevision;
        ++testRequest;
        openingDraft = false;
        const { draft, error } = parseSessionDraft(url);
        if (!draft) {
            draftLoading = false;
            dialogOpen = false;
            if (error) toasts.error(error);
            return;
        }
        draftLoading = true;
        void applyDraft(draft, revision).finally(() => {
            if (revision === draftRevision) draftLoading = false;
        });
    }

    $effect(() => {
        // Shallow Back/Forward updates page state without calling afterNavigate.
        const url = currentUrl();
        if (url.href === authoredUrl) {
            authoredUrl = undefined;
            return;
        }
        untrack(() => restoreDraft(url));
    });

    onDestroy(() => { ++draftRevision; ++testRequest; });

    async function loadSessions() {
        if (!user) {
            loading = false;
            return;
        }
        loading = true;
        try {
            sessions = await fetchSessions(supabase);
            errorMsg = null;
        } catch (e) {
            errorMsg = (e as Error).message || "Failed to load sessions";
        } finally {
            loading = false;
        }
    }

    onMount(() => {
        void loadSessions();
        void loadSeries();
    });

    function defaultSetSessionName(count: number): string {
        const primarySeriesId = practiceForm.seriesIds[0];
        const seriesName = primarySeriesId
            ? series.find((s) => String(s.id) === primarySeriesId)?.name
            : null;
        const numbers = primarySeriesId
            ? practiceForm.seriesScopes[primarySeriesId]?.problemNumbers
            : undefined;
        if (seriesName && numbers) {
            return `${seriesName} #${numbers[0]}–${numbers[1]} (${count})`;
        }
        if (seriesName) {
            return `${seriesName} set (${count})`;
        }
        return `Timed set (${count})`;
    }

    async function confirmCreate() {
        if (busy || !canCreate || needsAccount) return;
        busy = true;
        dialogError = null;
        try {
            let name = dialogName.trim() || null;
            let settings: PracticeSettings = practiceSettingsFromForm(practiceForm);
            if (!user) {
                const repository = await guestPracticeRepository();
                const row = await repository.create({ name, settings: { ...settings, adaptive: false } });
                markGuestSeenAppShell();
                await goto(resolve(`practice?session=guest:${row.id}`), { replace: true });
                return;
            }
            const draft = currentDraft;
            if (draft.kind === "timed") {
                const drawSettings: PracticeSettings = {
                    ...practiceSettingsFromForm(createPracticeSettingsForm(draft.scope)),
                    adaptive: false,
                    timesReviewed:
                        setPool === "never"
                            ? [0, 0]
                            : setPool === "any"
                              ? null
                              : [1, MAX_HISTORY_COUNT],
                    lastOutcome: setPool === "missed" ? "incorrect" : "any",
                    historyOrder: setPool === "never" ? "random" : "oldest",
                };
                const playerRating = await fetchPlayerRating(supabase, user.id).catch(() => null);
                const drawn = await drawProblemSet(
                    supabase,
                    drawSettings,
                    setCount,
                    playerRating?.rating ?? null,
                );
                if (drawn.length === 0) {
                    dialogError = "No matching problems in this scope.";
                    busy = false;
                    return;
                }
                settings = defaultTimedSetSettings(
                    drawn.map((p) => p.id),
                    setUnlimited ? null : setMinutes * 60,
                    {
                        allowPause,
                        targetPaceMode: setPaceMode,
                        targetPaceSeconds:
                            setPaceMode === "custom" ? setPaceSeconds : null,
                        scope: {
                            seriesIds: drawSettings.seriesIds,
                            seriesScopes: drawSettings.seriesScopes,
                            topic: drawSettings.topic,
                        },
                    },
                );
                if (!name) {
                    name = defaultSetSessionName(drawn.length);
                }
            } else if (dialogFormat === "test") {
                const testId = Number(selectedTestId);
                const timeLimitSeconds =
                    unlimited || !rule
                        ? null
                        : timingTotalSeconds(rule, unitValue);
                // Unlimited overrides segmentation (no per-segment clocks either).
                const pacing: Pacing =
                    unlimited || !rule
                        ? { kind: "pooled", totalSeconds: null }
                        : timingPacing(rule, unitValue);
                settings = defaultTestSettings(
                    testId,
                    timeLimitSeconds,
                    pacing,
                    strictTiming,
                    allowPause,
                    // Only Countdown (single-problem segments) honors per-segment
                    // reveal; force it off otherwise so a stale toggle can't leak.
                    pacing.kind === "segmented" && pacing.segmentSize === 1
                        ? revealPerSegment
                        : false,
                    setPaceMode,
                    setPaceMode === "custom" ? setPaceSeconds : null,
                );
                if (!name && selectedTest) {
                    name = selectedTest.year
                        ? `${selectedTest.name} (${selectedTest.year})`
                        : selectedTest.name;
                }
            }

            const row = await startSession(supabase, user.id, { name, settings });

            await goto(resolve(`practice?session=${row.id}`), { replace: true });
        } catch(e) {
            dialogError = (e as Error).message || "Failed to start session";
            busy = false;
        }
    }

    function practiceFreely() {
        goto(resolve('practice?session=root'));
    }

    function sessionFormat(s: PracticeSessionRow): "practice" | "test" {
        const fmt = (s.settings as { format?: string } | null)?.format;
        return fmt === "test" ? "test" : "practice";
    }

    async function openSession(s: PracticeSessionRow) {
        if (busy) return;
        // Ended *practice* sessions are reopened so new work appends to them. An
        // ended test is final (submitted) — open it read-only to show results.
        if (s.status === "ended" && sessionFormat(s) !== "test") {
            busy = true;
            try {
                await resumeSession(supabase, s.id);
            } catch (e) {
                errorMsg = (e as Error).message || "Failed to resume session";
                busy = false;
                return;
            }
        }
        await goto(resolve(`practice?session=${s.id}`));
    }

    async function saveRename(s: PracticeSessionRow, name: string) {
        try {
            await renameSession(supabase, s.id, name);
            sessions = sessions.map((row) =>
                row.id === s.id ? { ...row, name: name || null } : row,
            );
        } catch (e) {
            errorMsg = (e as Error).message || "Failed to rename session";
        }
    }

    async function removeSession(s: PracticeSessionRow) {
        if (!await modal.confirm({
            title: "Delete session",
                message:
                    "Delete this session? Its problems stay in your history (they return to ungrouped).",
            confirmLabel: "Delete",
            confirmVariant: "destructive"
        })) return;

        try {
            await deleteSession(supabase, s.id);
            sessions = sessions.filter((row) => row.id !== s.id);
        } catch (e) {
            errorMsg = (e as Error).message || "Failed to delete session";
        }
    }
</script>

{#if !user}
    <GuestSessionsView onCreate={() => openDialog()} />
{:else}
    <Page.Root width="standard">
        <Page.Header title="Practice" />

        {#if loading && sessions.length === 0}
            <div class="border-y border-border/60 divide-y divide-border/60" role="status" aria-label="Loading sessions">
                {#each Array(3) as _, i (i)}
                    <div class="flex min-h-16 items-center gap-3 px-3 py-3 sm:px-4">
                        <Skeleton class="size-8 rounded-full shrink-0" />
                        <div class="min-w-0 flex-1 space-y-1.5">
                            <div class="flex items-center gap-2">
                                <Skeleton class="h-4 w-32 rounded-sm" />
                                <Skeleton class="h-4 w-12 rounded-full" />
                            </div>
                            <Skeleton class="h-3 w-48 rounded-sm" />
                        </div>
                        <Skeleton class="size-7 rounded-md shrink-0" />
                    </div>
                {/each}
                <span class="sr-only">Loading sessions…</span>
            </div>
        {:else if errorMsg}
            <div class="border-l-2 border-destructive py-2 pl-4 text-sm text-destructive">
                <p>{errorMsg}</p>
                <Button variant="ghost" size="sm" class="mt-2" onclick={loadSessions}>
                    Retry
                </Button>
            </div>
        {:else}
            <div class="space-y-12 animate-fade-in">
            <Page.Section
                title="Quick practice"
            >
                    {#snippet actions()}
                        <Button
                            variant={activeSession ? "outline" : "primary"}
                            onclick={practiceFreely}
                            class="shrink-0 gap-1.5"
                    >
                        Start practice
                        <Icon name="arrow_forward" />
                    </Button>
                    {/snippet}
                </Page.Section>

                {#if activeSession}
                <Page.Section
                    title="Continue"
                >
                        <div class="border-y border-border/60">
                            <SessionCard
                                userId={(user!).id}
                                session={activeSession}
                                supabase={supabase}
                                busy={busy}
                                featured
                                onContinue={() => openSession(activeSession)}
                                onRename={(name) => saveRename(activeSession, name)}
                                onDelete={() => removeSession(activeSession)}
                            />
                        </div>
                    </Page.Section>
                {/if}

            <Page.Section
                title="Saved sessions"
            >
                    {#if savedSessions.length === 0}
                    <p class="border-y border-border/60 py-5 type-secondary text-muted-foreground">
                            {activeSession
                                ? "No other saved sessions yet."
                                : "No saved sessions yet. Create one for a focused goal or topic."}
                        </p>
                    {:else}
                        <div class="border-y border-border/60">
                            {#each savedSessions as session (session.id)}
                                <SessionCard
                                    userId={(user!).id}
                                    session={session}
                                    supabase={supabase}
                                    busy={busy}
                                    onContinue={() => openSession(session)}
                                    onRename={(name) => saveRename(session, name)}
                                    onDelete={() => removeSession(session)}
                                />
                            {/each}
                        </div>
                    {/if}
                </Page.Section>

                <Page.Section title="Timed set">
                    {#snippet actions()}
                        <Button
                            variant="outline"
                            onclick={() => openDialog("set")}
                            disabled={busy}
                            class="shrink-0"
                        >
                            Custom set
                        </Button>
                    {/snippet}
                    {#if availablePresets.length > 0}
                        <div class="flex flex-wrap gap-2 border-t border-border/60 pt-4">
                            {#each availablePresets as item (item.preset.id)}
                                <button
                                    type="button"
                                    disabled={busy}
                                    onclick={() => openPresetDialog(item.preset, item.series)}
                                    class="inline-flex flex-col items-start rounded-lg border border-border/60 bg-surface-container-lowest px-3 py-2 text-left transition-colors hover:border-border hover:bg-surface-container-low disabled:opacity-50"
                                >
                                    <span class="text-xs font-medium text-foreground">{item.preset.label}</span>
                                    <span class="text-[11px] text-muted-foreground">{item.preset.subtitle}</span>
                                </button>
                            {/each}
                        </div>
                    {/if}
                </Page.Section>

                <Page.Section title="Create a session">
                <div class="flex items-center justify-between gap-6 border-t border-border/60 pt-4">
                    <p class="type-secondary text-muted-foreground">
                        Save settings and progress under a named practice goal.
                    </p>
                        <Button
                            variant="outline"
                            onclick={() => openDialog("practice")}
                            disabled={busy}
                            class="shrink-0"
                    >
                        Create session
                    </Button>
                    </div>
                </Page.Section>

                <Page.Section title="Take a mock test">
                <div class="flex items-center justify-between gap-6 border-t border-border/60 pt-4">
                    <p class="type-secondary text-muted-foreground">
                        Choose a test and configure its official pacing.
                    </p>
                        <Button
                            variant="ghost"
                            onclick={() => openDialog("test")}
                            disabled={busy}
                            class="shrink-0"
                    >
                        Choose test
                    </Button>
                    </div>
                </Page.Section>
            </div>
        {/if}
    </Page.Root>
{/if}

<!-- New-session dialog -->
<Modal
    bind:open={() => dialogOpen, (open) => { if (!open) closeDraft(); }}
    title="Start a new session"
    size="md"
    class="flex flex-col min-h-0"
    overflowVisible={dialogFormat === "test"}
>
    <div class="flex flex-col w-full h-full gap-2">
        <!-- Name -->
        <div class="flex flex-col gap-1.5">
            <span class="text-xs font-medium text-muted-foreground"
                >Name (optional)</span
            >
            <Input bind:value={dialogName} placeholder="e.g. Friday drill" />
        </div>

        <!-- Format -->
        <div class="flex flex-col gap-1.5">
            <span class="text-xs font-medium text-muted-foreground">Format</span
            >
            <div
                class="flex items-center gap-1 rounded-lg border border-border/60 bg-surface-container-low p-1"
                role="radiogroup"
                aria-label="Session format"
            >
                {#each [{ value: "practice", label: "Practice" }, { value: "set", label: "Timed set" }, { value: "test", label: "Mock test" }] as f (f.value)}
                    <button
                        type="button"
                        role="radio"
                        aria-checked={dialogFormat === f.value}
                        onclick={() => {
                            dialogFormat = f.value as "practice" | "set" | "test";
                            dialogError = null;
                        }}
                        class={cn("flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors", dialogFormat === f.value
                            ? "bg-surface-container-lowest text-foreground shadow-sm"
                                : "text-muted-foreground hover:text-foreground",
                        )}
                    >
                        {f.label}
                    </button>
                {/each}
            </div>
        </div>

        {#if dialogError}
            <p class="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
                {dialogError}
            </p>
        {/if}
        {#if missingScope}
            <p class="text-xs text-destructive" role="alert">A series in this preset is unavailable. Remove it to start.</p>
        {/if}

        {#if needsAccount}
            <p class="text-xs text-muted-foreground">
                {dialogFormat === "practice"
                    ? "Sign in to start with these history or rating filters."
                    : "Timed sets and mock tests require an account."}
            </p>
        {/if}

        <!-- The same practice controls as the in-session settings panel. -->
        {#if dialogFormat === "practice"}
            <PracticeFilters
                bind:form={practiceForm}
                seriesOptions={seriesOptions}
                {supabase}
                historyAvailable={!!user}
                adaptiveAvailable={!!user}
            />
        {/if}

        <!-- Custom Timed Set builder -->
        {#if dialogFormat === "set"}
            <div class="flex flex-col gap-4 pt-1">
                {#if availablePresets.length > 0}
                    <div class="flex flex-wrap gap-1.5">
                        {#each availablePresets as item (item.preset.id)}
                            <button
                                type="button"
                                onclick={() => applyTimedSetPreset(item.preset, item.series)}
                                class="rounded-md border border-border/60 bg-surface-container-low px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-muted"
                            >
                                {item.preset.label}
                                <span class="text-muted-foreground">· {item.preset.subtitle}</span>
                            </button>
                        {/each}
                    </div>
                {/if}

                <section class="flex flex-col gap-2.5 border-t border-border/30 pt-3" aria-label="Set scope">
                    <span class="text-xs font-semibold text-foreground">Scope</span>
                    <Track
                        bind:value={practiceForm}
                        {seriesOptions}
                        {supabase}
                    />
                </section>

                <section class="flex flex-col gap-3 border-t border-border/30 pt-3" aria-label="Set size and timing">
                    <div class="flex flex-col gap-2">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-medium text-muted-foreground">Problems ({setCount})</span>
                            <div class="flex items-center gap-1">
                                {#each [3, 5, 8, 10] as n (n)}
                                    <button
                                        type="button"
                                        onclick={() => { setCount = n; setMinutesManual = false; }}
                                        class={cn(
                                            "rounded px-2 py-0.5 text-xs font-mono transition-colors",
                                            setCount === n
                                                ? "bg-primary text-primary-foreground"
                                                : "bg-surface-container-low text-muted-foreground hover:text-foreground",
                                        )}
                                    >
                                        {n}
                                    </button>
                                {/each}
                            </div>
                        </div>
                        <RangeSlider
                            single
                            bind:singleValue={() => setCount, (v) => { setCount = v; setMinutesManual = false; }}
                            min={1}
                            max={25}
                            step={1}
                            label="Number of problems"
                        />
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <span class="text-xs font-medium text-muted-foreground">Problem pool</span>
                        <Select
                            options={setPoolOptions}
                            value={setPool}
                            onchange={(v) => setPool = v as typeof setPool}
                            aria-label="Problem pool"
                        />
                    </div>

                    <div class="flex items-center justify-between gap-3">
                        <span class="text-xs font-medium text-muted-foreground">Unlimited time</span>
                        <Switch bind:checked={setUnlimited} size="sm" />
                    </div>

                    {#if !setUnlimited}
                        <div class="flex flex-col gap-1.5">
                            <span class="text-xs font-medium text-muted-foreground">
                                Total time ({formatPaceDuration(setMinutes * 60)})
                            </span>
                            <RangeSlider
                                single
                                bind:singleValue={() => setMinutes, (v) => { setMinutes = v; setMinutesManual = true; }}
                                min={5}
                                max={240}
                                step={5}
                                label="Total set time"
                                formatValue={(v) => formatPaceDuration(v * 60)}
                            />
                        </div>
                    {/if}

                    <div class="flex flex-col gap-2">
                        <span class="text-xs font-medium text-muted-foreground">Slow-solve target</span>
                        <Select
                            options={setPaceModeOptions}
                            value={setPaceMode}
                            onchange={(v) => {
                                setPaceMode = v as TargetPaceMode;
                                setMinutesManual = false;
                            }}
                            aria-label="Slow-solve target"
                        />
                        {#if setPaceMode === "custom"}
                            <RangeSlider
                                single
                                bind:singleValue={() => setPaceSeconds, (v) => { setPaceSeconds = v; setMinutesManual = false; }}
                                min={CUSTOM_PACE_MIN_SECONDS}
                                max={CUSTOM_PACE_MAX_SECONDS}
                                step={60}
                                label="Custom target per problem"
                                formatValue={formatPaceDuration}
                            />
                        {/if}
                    </div>

                    <div class="flex items-center justify-between gap-3">
                        <span class="text-xs font-medium text-muted-foreground">Allow pausing</span>
                        <Switch bind:checked={allowPause} size="sm" />
                    </div>
                </section>
            </div>
        {/if}

        <!-- Test options -->
        {#if dialogFormat === "test"}
            {#if testsLoading || draftLoading}
                <div
                    class="flex items-center gap-2 text-xs text-muted-foreground py-2"
                >
                    <Icon name="progress_activity" class="animate-spin" />
                    Loading tests...
                </div>
            {:else}
                <!-- Series -->
                <div class="flex flex-col gap-1.5">
                    <span class="text-xs font-medium text-muted-foreground"
                        >Series</span
                    >
                    <Select
                        options={seriesOptions}
                        value={selectedSeriesId}
                        placeholder="Choose a series"
                        searchable="inline"
                        aria-label="Series"
                        onchange={onSeriesChange}
                    />
                </div>

                <!-- Test -->
                <div class="flex flex-col gap-1.5">
                    <span class="text-xs font-medium text-muted-foreground"
                        >Test</span
                    >
                    <Select
                        options={testOptions}
                        value={selectedTestId}
                        placeholder={selectedSeriesId === ""
                            ? "Select a series first"
                            : "Choose a test"}
                        disabled={selectedSeriesName == null}
                        searchable="inline"
                        aria-label="Test"
                        onchange={onTestChange}
                    />
                </div>
            {/if}

            <div class="flex items-center justify-between gap-3">
                <div class="flex flex-col gap-0">
                    <span class="text-xs font-medium text-muted-foreground"
                        >Unlimited time</span
                    >
                </div>
                <Switch bind:checked={() => unlimited, (value) => {
                    unlimited = value;
                    if (invalidMockTime != null) dialogError = null;
                    invalidMockTime = null;
                }} size="sm" />
            </div>

            {#if !unlimited && rule}
                <div class="flex flex-col gap-2">
                    <span class="text-xs font-medium text-muted-foreground">
                        {rule.unitLabel} ({sliderFormat(unitValue)})
                    </span>
                    <RangeSlider
                        single
                        bind:singleValue={() => unitValue, (value) => {
                            unitValue = value;
                            mockTimeManual = true;
                            if (invalidMockTime != null) dialogError = null;
                            invalidMockTime = null;
                        }}
                        min={rule.unitMin}
                        max={rule.unitMax}
                        step={rule.unitStep}
                        label={rule.unitLabel}
                        formatValue={sliderFormat}
                    />
                    <p class="text-xxs text-muted-foreground">
                        {timingSummary(rule, unitValue)}
                    </p>
                </div>
            {/if}

            {#if !unlimited && isSegmentedRule}
                <div class="flex items-center justify-between gap-3">
                    <div class="flex flex-col gap-0">
                        <span class="text-xs font-medium text-muted-foreground"
                            >Strict timing</span
                        >
                        <span class="text-xxs text-muted-foreground">
                            {strictTiming
                                ? "Locks each segment at 0:00"
                                : "Timer turns red; you may overrun"}
                        </span>
                    </div>
                    <Switch bind:checked={strictTiming} size="sm" />
                </div>
            {/if}

            {#if !unlimited && isCountdownRule}
                <div class="flex items-center justify-between gap-3">
                    <div class="flex flex-col gap-0">
                        <span class="text-xs font-medium text-muted-foreground"
                            >Reveal after each problem</span
                        >
                        <span class="text-xxs text-muted-foreground">
                            {revealPerSegment
                                ? "Show the answer before the next problem"
                                : "Grade everything at the end"}
                        </span>
                    </div>
                    <Switch bind:checked={revealPerSegment} size="sm" />
                </div>
            {/if}

            <div class="flex items-center justify-between gap-3">
                <div class="flex flex-col gap-0">
                    <span class="text-xs font-medium text-muted-foreground"
                        >Allow pausing</span
                    >
                </div>
                <Switch bind:checked={allowPause} size="sm" />
            </div>
        {/if}
    </div>
    {#snippet footer()}
        <Button variant="ghost" size="sm" class="mr-auto" aria-label="Copy preset link" onclick={copyPreset} disabled={draftLoading}>
            Copy link
        </Button>
        <Button
            variant="ghost"
            size="sm"
            onclick={closeDraft}
        >Cancel</Button>

        {#if needsAccount}
            <Button size="sm" variant="primary" href={signInHref} disabled={draftLoading}>
                Sign in
            </Button>
        {:else}
            <Button size="sm" variant="primary" onclick={confirmCreate} disabled={busy || !canCreate}>
                Start
            </Button>
        {/if}
    {/snippet}
</Modal>
