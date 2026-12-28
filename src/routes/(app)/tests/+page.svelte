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
    import { Select } from "#lib/components/select/index.js";
    import { Subtabs } from "#lib/components/subtabs/index.js";
    import { Switch } from "#lib/components/toggle/index.js";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import { fetchAllSeries, fetchPlayerRating, fetchTestsForSeries, type TestSummary } from "#lib/library.js";
    import { fetchSeriesReview, summarizeSeriesTestCoverage, type TestCoverageSummary } from "#lib/series-review.js";
    import { fetchSessions, startSession, deleteSession, type PracticeSessionRow } from "#lib/sessions.js";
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
        parseSessionDraft,
        withSessionPresetReturn,
        writeSessionDraft,
        type SessionDraft,
    } from "#lib/practice-launch.js";
    import {
        MOCK_GENERATOR_TEMPLATES,
        generateCurvedMock,
        type MockGeneratorTemplate,
    } from "#lib/mock-generator.js";
    import { formatDifficultyBadgeRange } from "#lib/difficulty-scale.js";
    import { testCouplingBadgeLabel } from "#lib/problem-response.js";
    import { tagLabel } from "#lib/tags.js";
    import { cn, formatElapsed } from "#lib/utils.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { onDestroy, onMount, untrack } from "svelte";
    import Track from "../practice/Track.svelte";
    import { createPracticeSettingsForm, practiceSettingsFromForm } from "../practice/practice-settings";
    import { loadTestDraft } from "../practice/test-state";
    import {
        PROOF_CONTEST_DEFAULT_MINUTES,
        PROOF_CONTEST_MAX_MINUTES,
        computePastSessionScore,
        contestScoringRuleForSeries,
        formatMockTestName,
        isOlympiadProofContest,
        isProofContest,
        summarizeInProgressDraft,
    } from "../practice/contest-scoring";

    let { data }: { data: PageData } = $props();
    let { supabase, user } = $derived(data);

    let sessions = $state<PracticeSessionRow[]>([]);
    let loading = $state(true);
    let errorMsg = $state<string | null>(null);
    let busy = $state(false);
    let generatingTemplateId = $state<string | null>(null);

    function isTestFormatSession(s: PracticeSessionRow): boolean {
        const settings = s.settings;
        return (
            typeof settings === "object" &&
            settings !== null &&
            !Array.isArray(settings) &&
            (settings as Record<string, unknown>).format === "test"
        );
    }

    let testSessions = $derived(sessions.filter(isTestFormatSession));
    let activeTests = $derived(testSessions.filter((s) => s.status === "active"));
    let pastTests = $derived(testSessions.filter((s) => s.status === "ended"));

    // ── Test & Timed Set Dialog ───────────────────────────────────────────────
    type SeriesOption = Awaited<ReturnType<typeof fetchAllSeries>>[number];

    let dialogOpen = $state(false);
    let dialogName = $state("");
    let dialogFormat = $state<"set" | "test">("test");
    let series = $state<SeriesOption[]>([]);
    let tests = $state<TestSummary[]>([]);
    let testCoverageById = $state<Map<number, TestCoverageSummary>>(new Map());
    let mockTestSearch = $state("");
    let cleanMocksOnly = $state(false);
    let testsLoading = $state(false);
    let selectedSeriesId = $state<string>("");
    let selectedTestId = $state<string>("");
    let unitValue = $state(0);
    let mockTimeManual = $state(false);
    let invalidMockTime = $state<number | null>(null);
    let unlimited = $state(false);
    let strictTiming = $state(true);
    let allowPause = $state(false);
    let revealPerSegment = $state(false);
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

    const AMC_8_TIMED_PRESET: TimedSetPreset = {
        id: "amc8-16-25-drill",
        label: "AMC 8 #16–25 Drill",
        subtitle: "5 problems · 15m",
        seriesMatcher: /\bamc\s*8\b/i,
        problemNumbers: [16, 25],
        count: 5,
        totalMinutes: 15,
    };

    const ALL_TIMED_SET_PRESETS: readonly TimedSetPreset[] = [...TIMED_SET_PRESETS, AMC_8_TIMED_PRESET];

    let availablePresets = $derived.by(() =>
        ALL_TIMED_SET_PRESETS.flatMap((preset) => {
            const match = series.find((s) => preset.seriesMatcher.test(s.name));
            return match ? [{ preset, series: match }] : [];
        }),
    );

    let draftReadTick = $state(0);

    function inProgressSubtitle(test: PracticeSessionRow): string {
        void draftReadTick;
        const storage = typeof window !== "undefined" ? window.localStorage : null;
        const settings =
            typeof test.settings === "object" && test.settings !== null && !Array.isArray(test.settings)
                ? (test.settings as Partial<PracticeSettings>)
                : null;
        const timeLimitSeconds = settings?.timeLimitSeconds ?? null;
        const draft = loadTestDraft(storage, test.id);
        const summary = summarizeInProgressDraft(draft, timeLimitSeconds, test.current_elapsed_ms ?? 0);
        if (!summary) {
            return `In progress · ${formatElapsed(test.current_elapsed_ms ?? 0)} elapsed`;
        }
        const progressPart = `${summary.answered} of ${summary.total} answered`;
        if (summary.remainingMs != null) {
            return `${progressPart} · ${formatElapsed(summary.remainingMs)} left`;
        }
        return `${progressPart} · ${formatElapsed(summary.elapsedMs)} elapsed`;
    }

    $effect(() => {
        if (dialogFormat !== "set" || setMinutesManual) return;
        const primarySeriesId = practiceForm.seriesIds[0];
        const seriesName = primarySeriesId
            ? (series.find((s) => String(s.id) === primarySeriesId)?.name ?? null)
            : null;
        const problemNumbers = primarySeriesId ? practiceForm.seriesScopes[primarySeriesId]?.problemNumbers : undefined;
        setMinutes = estimateSetMinutes({
            seriesName,
            problemNumbers,
            count: setCount,
            overridePerProblemSeconds: setPaceMode === "custom" ? setPaceSeconds : null,
        });
    });

    let seriesOptions = $derived<{ value: string; label: string }[]>(
        series.map((s) => ({
            value: String(s.id),
            label: isProofContest({ seriesName: s.name }) ? `${s.name} (Proof)` : s.name,
        })),
    );
    let seriesTests = $derived(
        selectedSeriesId === "" ? [] : tests.filter((t) => String(t.series_id) === selectedSeriesId),
    );
    let hasCoverageData = $derived(testCoverageById.size > 0);
    let cleanMockCount = $derived(seriesTests.filter((t) => testCoverageById.get(t.id)?.isClean).length);
    let visibleMockTests = $derived.by(() => {
        const q = mockTestSearch.trim().toLowerCase();
        return seriesTests.filter((t) => {
            if (cleanMocksOnly && hasCoverageData && !testCoverageById.get(t.id)?.isClean) {
                return false;
            }
            if (!q) return true;
            const label = t.year ? `${t.name} ${t.year}` : t.name;
            return label.toLowerCase().includes(q);
        });
    });
    let selectedTest = $derived(seriesTests.find((t) => String(t.id) === selectedTestId) ?? null);
    let selectedTestCoverage = $derived(selectedTest ? (testCoverageById.get(selectedTest.id) ?? null) : null);
    let selectedSeriesName = $derived(series.find((s) => String(s.id) === selectedSeriesId)?.name ?? null);
    let selectedIsProofContest = $derived(
        isProofContest({
            seriesName: selectedSeriesName,
            testName: selectedTest?.name,
            format: selectedTest?.format,
        }),
    );
    let selectedIsOlympiadProofContest = $derived(
        isOlympiadProofContest({
            seriesName: selectedSeriesName,
            testName: selectedTest?.name,
            format: selectedTest?.format,
        }),
    );
    let selectedScoringRule = $derived(
        selectedIsProofContest ? null : contestScoringRuleForSeries(selectedSeriesName, selectedTest?.problemCount),
    );
    function resolveMockTimingRule(test: TestSummary): TimingRule {
        const base = resolveTimingRule({
            seriesName: selectedSeriesName,
            format: test.format,
            division: test.division,
            problemCount: test.problemCount,
            dbTimeLimitSeconds: test.time_limit_seconds,
        });
        if (
            base.mode === "total-minutes" &&
            test.time_limit_seconds == null &&
            isOlympiadProofContest({
                seriesName: selectedSeriesName,
                testName: test.name,
                format: test.format,
            })
        ) {
            return {
                ...base,
                unitDefault: PROOF_CONTEST_DEFAULT_MINUTES,
                unitMax: PROOF_CONTEST_MAX_MINUTES,
            };
        }
        return base;
    }
    let rule = $derived<TimingRule | null>(selectedTest ? resolveMockTimingRule(selectedTest) : null);
    function sliderFormat(v: number): string {
        if (rule?.mode === "per-problem-seconds") return `${v}s`;
        if (rule?.mode === "total-minutes") return formatPaceDuration(v * 60);
        return `${v}m`;
    }
    let isSegmentedRule = $derived(
        rule?.mode === "per-pair-minutes" ||
            rule?.mode === "per-problem-seconds" ||
            rule?.mode === "per-set-minutes",
    );
    let isCountdownRule = $derived(rule?.mode === "per-problem-seconds");

    let missingScope = $derived(
        seriesLoaded &&
            dialogFormat === "set" &&
            practiceForm.seriesIds.some((id) => !seriesOptions.some((option) => option.value === id)),
    );
    let canCreate = $derived(
        !draftLoading &&
            !missingScope &&
            (dialogFormat !== "test" || (selectedTest != null && invalidMockTime == null)),
    );

    function resetDialog(format: "set" | "test" = "test") {
        dialogName = "";
        dialogFormat = format;
        dialogError = null;
        selectedSeriesId = "";
        selectedTestId = "";
        tests = [];
        testCoverageById = new Map();
        mockTestSearch = "";
        cleanMocksOnly = false;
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

    function openDialog(format: "set" | "test" = "test") {
        if (busy) return;
        resetDialog(format);
        dialogOpen = true;
        if (series.length === 0) void loadSeries();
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
        if (busy) return;
        resetDialog("set");
        applyTimedSetPreset(preset, matchedSeries);
        dialogOpen = true;
    }

    function loadSeries() {
        seriesRequest ??= fetchAllSeries(supabase)
            .then((result) => {
                series = result;
                seriesLoaded = true;
            })
            .catch((error: Error) => {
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
        testCoverageById = new Map();
        mockTestSearch = "";
        cleanMocksOnly = false;
        testsLoading = false;
        dialogError = null;
        if (!value) return;
        testsLoading = true;
        try {
            const numericId = Number(value);
            const [result, reviewTests] = await Promise.all([
                fetchTestsForSeries(supabase, value),
                user && Number.isFinite(numericId) && numericId > 0
                    ? fetchSeriesReview(supabase, numericId).catch(() => [])
                    : Promise.resolve([]),
            ]);
            if (request === testRequest) {
                tests = result;
                testCoverageById = summarizeSeriesTestCoverage(reviewTests);
            }
        } catch (e) {
            if (request === testRequest) {
                dialogError = (e as Error).message || "Failed to load tests";
            }
        } finally {
            if (request === testRequest) testsLoading = false;
        }
    }

    function onTestChange(value: string) {
        selectedTestId = value;
        const test = seriesTests.find((t) => String(t.id) === value);
        if (!test) return;
        dialogError = null;
        unlimited = false;
        strictTiming = true;
        revealPerSegment = false;
        mockTimeManual = false;
        invalidMockTime = null;
        unitValue = resolveMockTimingRule(test).unitDefault;
    }

    async function applyDraft(draft: SessionDraft, revision: number) {
        if (draft.kind === "practice") return;
        resetDialog(draft.kind === "timed" ? "set" : "test");
        dialogName = draft.name ?? "";
        dialogOpen = true;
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
            if (
                rule &&
                draft.time >= rule.unitMin &&
                draft.time <= rule.unitMax &&
                (draft.time - rule.unitMin) % rule.unitStep === 0
            ) {
                unitValue = draft.time;
                mockTimeManual = true;
            } else {
                invalidMockTime = draft.time;
                if (rule) {
                    dialogError =
                        "This preset's time is unavailable for the selected test. Adjust the time before starting.";
                }
            }
        }
    }

    const currentDraft = $derived.by<SessionDraft>(() => {
        const name = dialogName;
        const pace = { targetPaceMode: setPaceMode, targetPaceSeconds: setPaceSeconds };
        if (dialogFormat === "set") {
            const { topic, tags, tagMatch, seriesIds, seriesScopes } = practiceSettingsFromForm(practiceForm);
            return {
                kind: "timed",
                name,
                scope: { topic, tags, tagMatch, seriesIds, seriesScopes },
                count: setCount,
                pool: setPool,
                allowPause,
                pace,
                minutes: setUnlimited ? "unlimited" : setMinutesManual ? setMinutes : undefined,
            };
        }
        return {
            kind: "mock",
            name,
            allowPause,
            strictTiming,
            revealPerSegment,
            pace,
            seriesId: selectedSeriesId ? Number(selectedSeriesId) : undefined,
            testId: selectedTestId ? Number(selectedTestId) : undefined,
            time: unlimited ? "unlimited" : (invalidMockTime ?? (mockTimeManual ? unitValue : undefined)),
        };
    });

    const currentUrl = () => new URL((page.shallow?.url ?? page.url).href);
    const needsAccount = $derived(!user);
    const signInHref = $derived.by(() => {
        const preset = writeSessionDraft(currentUrl(), currentDraft);
        return withSessionPresetReturn(resolve("auth/login"), `${preset.pathname}${preset.search}${preset.hash}`);
    });

    function closeDraft() {
        ++draftRevision;
        ++testRequest;
        draftLoading = false;
        dialogOpen = false;
        const cleaned = clearSessionDraft(currentUrl());
        if (cleaned.href !== currentUrl().href) {
            void goto(cleaned, { replaceState: true });
        }
    }

    function restoreDraft(url: URL) {
        const revision = ++draftRevision;
        ++testRequest;
        const { draft, error } = parseSessionDraft(url);
        if (!draft || draft.kind === "practice") {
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
        const url = currentUrl();
        untrack(() => restoreDraft(url));
    });

    onDestroy(() => {
        ++draftRevision;
        ++testRequest;
    });

    async function loadTests() {
        if (!user) {
            loading = false;
            return;
        }
        loading = true;
        try {
            sessions = await fetchSessions(supabase);
            errorMsg = null;
        } catch (e) {
            errorMsg = (e as Error).message || "Failed to load tests";
        } finally {
            loading = false;
        }
    }

    onMount(() => {
        draftReadTick += 1;
        void loadTests();
        void loadSeries();
    });

    function defaultSetSessionName(count: number): string {
        const primarySeriesId = practiceForm.seriesIds[0];
        const seriesName = primarySeriesId ? series.find((s) => String(s.id) === primarySeriesId)?.name : null;
        const numbers = primarySeriesId ? practiceForm.seriesScopes[primarySeriesId]?.problemNumbers : undefined;
        if (seriesName && numbers) {
            return `${seriesName} #${numbers[0]}–${numbers[1]} (${count})`;
        }
        if (seriesName) return `${seriesName} set (${count})`;
        if (practiceForm.tags.length > 0) {
            const firstTag = tagLabel(practiceForm.tags[0]!);
            return practiceForm.tags.length > 1
                ? `${firstTag} +${practiceForm.tags.length - 1} set (${count})`
                : `${firstTag} set (${count})`;
        }
        return `Timed set (${count})`;
    }

    async function confirmCreate() {
        if (busy || !canCreate || !user) return;
        busy = true;
        dialogError = null;
        try {
            let name = dialogName.trim() || null;
            let settings: PracticeSettings;
            const draft = currentDraft;
            if (draft.kind === "timed") {
                const drawSettings: PracticeSettings = {
                    ...practiceSettingsFromForm(createPracticeSettingsForm(draft.scope)),
                    adaptive: false,
                    timesReviewed: setPool === "never" ? [0, 0] : setPool === "any" ? null : [1, MAX_HISTORY_COUNT],
                    lastOutcome: setPool === "missed" ? "incorrect" : "any",
                    historyOrder: setPool === "never" ? "random" : "oldest",
                };
                const playerRating = await fetchPlayerRating(supabase, user.id).catch(() => null);
                const drawn = await drawProblemSet(supabase, drawSettings, setCount, playerRating?.rating ?? null);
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
                        targetPaceSeconds: setPaceMode === "custom" ? setPaceSeconds : null,
                        scope: {
                            seriesIds: drawSettings.seriesIds,
                            seriesScopes: drawSettings.seriesScopes,
                            topic: drawSettings.topic,
                            tags: drawSettings.tags,
                            tagMatch: drawSettings.tagMatch,
                        },
                    },
                );
                if (!name) name = defaultSetSessionName(drawn.length);
            } else {
                const testId = Number(selectedTestId);
                const timeLimitSeconds = unlimited || !rule ? null : timingTotalSeconds(rule, unitValue);
                const pacing: Pacing =
                    unlimited || !rule ? { kind: "pooled", totalSeconds: null } : timingPacing(rule, unitValue);
                settings = defaultTestSettings(
                    testId,
                    timeLimitSeconds,
                    pacing,
                    strictTiming,
                    allowPause,
                    pacing.kind === "segmented" && pacing.segmentSize === 1 ? revealPerSegment : false,
                    setPaceMode,
                    setPaceMode === "custom" ? setPaceSeconds : null,
                );
                if (!name && selectedTest) {
                    name = formatMockTestName(selectedTest.name, selectedTest.year);
                }
            }

            const row = await startSession(supabase, user.id, { name, settings });
            await goto(resolve(`practice?session=${row.id}`), { replaceState: true });
        } catch (e) {
            dialogError = (e as Error).message || "Failed to start test";
            busy = false;
        }
    }

    function curvedTemplateBadge(template: MockGeneratorTemplate): string {
        if (template.relativeToPlayer) return "Scaled to your level";
        const first = template.curve[0] ?? 1;
        const last = template.curve[template.curve.length - 1] ?? 10;
        return formatDifficultyBadgeRange([first, last]);
    }

    async function launchCurvedMock(template: MockGeneratorTemplate) {
        if (busy || !user) return;
        busy = true;
        generatingTemplateId = template.id;
        try {
            const playerRating = await fetchPlayerRating(supabase, user.id).catch(() => null);
            const result = await generateCurvedMock(supabase, template, {
                playerRating: playerRating?.rating ?? null,
            });
            if (result.problems.length === 0) {
                toasts.error("No matching problems found to generate this mock.");
                busy = false;
                generatingTemplateId = null;
                return;
            }
            if (result.shortfall > 0) {
                toasts.info(
                    `Built ${result.problems.length} of ${template.problemCount} problems from the available pool.`,
                );
            }
            const settings = defaultTimedSetSettings(
                result.problems.map((p) => p.id),
                template.timeLimitMinutes * 60,
                {
                    allowPause: false,
                    targetPaceMode: "auto",
                },
            );
            const row = await startSession(supabase, user.id, {
                name: template.label,
                settings,
            });
            await goto(resolve(`practice?session=${row.id}`), { replaceState: true });
        } catch (e) {
            toasts.error((e as Error).message || "Could not generate curved mock.");
            busy = false;
            generatingTemplateId = null;
        }
    }

    async function removeTest(s: PracticeSessionRow) {
        const confirmed = await modal.confirm({
            title: "Delete test record",
            message: "Remove this test from your Tests list? Your individual problem submissions stay in your history.",
            confirmLabel: "Delete",
            confirmVariant: "destructive",
        });
        if (!confirmed) return;
        try {
            await deleteSession(supabase, s.id);
            sessions = sessions.filter((row) => row.id !== s.id);
        } catch (e) {
            errorMsg = (e as Error).message || "Failed to delete test";
        }
    }

    function formatShortDate(iso: string | null | undefined): string {
        if (!iso) return "";
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return "";
        return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }
</script>

<svelte:head>
    <title>Tests · ProblemCloud</title>
</svelte:head>

<Page.Root width="standard">
    <h1 class="sr-only">Tests</h1>

    {#if !user}
        <div class="flex flex-col gap-4 rounded-xl border border-border bg-surface-container-lowest p-6 shadow-xs">
            <h2 class="type-section-title text-foreground">Sign in to take timed tests</h2>
            <p class="max-w-prose type-secondary text-muted-foreground">
                Full mock exams, timed problem sets, and saved test results require an account. Your casual practice
                stays saved in this browser.
            </p>
            <div class="flex flex-wrap gap-2">
                <Button href={resolve("auth/login")}>Sign in</Button>
                <Button variant="outline" href={resolve("practice")}>Back to Practice</Button>
            </div>
        </div>
    {:else if loading && sessions.length === 0}
        <div class="space-y-4" role="status" aria-label="Loading tests">
            <div class="grid gap-3 sm:grid-cols-2">
                <Skeleton class="h-20 w-full rounded-xl" />
                <Skeleton class="h-20 w-full rounded-xl" />
            </div>
            <Skeleton class="h-36 w-full rounded-xl" />
        </div>
    {:else if errorMsg}
        <div class="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
            <p>{errorMsg}</p>
            <Button variant="ghost" size="sm" class="mt-2" onclick={loadTests}>Retry</Button>
        </div>
    {:else}
        <div class="flex flex-col gap-10 animate-fade-in">
            <!-- Active Tests -->
            {#if activeTests.length > 0}
                <Page.Section title="In progress">
                    <div class="flex flex-col gap-2">
                        {#each activeTests as test (test.id)}
                            <div
                                class="flex items-center gap-2 rounded-xl border border-primary/25 bg-primary-soft/55 px-4 py-3 shadow-xs"
                            >
                                <a
                                    href={resolve(`practice?session=${test.id}`)}
                                    class="flex min-w-0 flex-1 items-center justify-between gap-3"
                                >
                                    <div class="min-w-0">
                                        <div class="truncate text-sm font-semibold text-foreground">
                                            {test.name?.trim() || "Timed test"}
                                        </div>
                                        <p class="type-caption text-muted-foreground tabular-nums">
                                            {inProgressSubtitle(test)}
                                        </p>
                                    </div>
                                    <span
                                        class="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary-soft-foreground"
                                    >
                                        Resume
                                        <Icon name="arrow_forward" fontsize={15} />
                                    </span>
                                </a>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    class="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                                    aria-label="Delete test"
                                    onclick={() => void removeTest(test)}
                                >
                                    <Icon name="delete" fontsize={16} />
                                </Button>
                            </div>
                        {/each}
                    </div>
                </Page.Section>
            {/if}

            <!-- Start a Test -->
            <Page.Section title="Timed exams & sets">
                <div class="grid gap-3 sm:grid-cols-2">
                    <button
                        type="button"
                        disabled={busy}
                        onclick={() => openDialog("test")}
                        class="flex items-center gap-3.5 rounded-xl border border-border bg-surface-container-lowest p-4 text-left shadow-xs transition-[border-color,background-color,box-shadow] duration-150 hover:border-input hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    >
                        <span
                            class="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary-soft-foreground"
                        >
                            <Icon name="timer" fontsize={20} />
                        </span>
                        <div class="min-w-0 flex-1">
                            <div class="text-sm font-semibold text-foreground">Full Mock Exam</div>
                            <p class="mt-0.5 type-caption text-muted-foreground">
                                Official contest paper under exam timing
                            </p>
                        </div>
                        <Icon name="arrow_forward" fontsize={16} class="shrink-0 text-muted-foreground" />
                    </button>

                    <button
                        type="button"
                        disabled={busy}
                        onclick={() => openDialog("set")}
                        class="flex items-center gap-3.5 rounded-xl border border-border bg-surface-container-lowest p-4 text-left shadow-xs transition-[border-color,background-color,box-shadow] duration-150 hover:border-input hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    >
                        <span
                            class="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-container text-foreground"
                        >
                            <Icon name="schedule" fontsize={20} />
                        </span>
                        <div class="min-w-0 flex-1">
                            <div class="text-sm font-semibold text-foreground">Timed Set</div>
                            <p class="mt-0.5 type-caption text-muted-foreground">
                                Custom problem set with a pooled clock
                            </p>
                        </div>
                        <Icon name="arrow_forward" fontsize={16} class="shrink-0 text-muted-foreground" />
                    </button>
                </div>

                {#if availablePresets.length > 0}
                    <div class="flex flex-wrap gap-2">
                        {#each availablePresets as item (item.preset.id)}
                            <button
                                type="button"
                                disabled={busy}
                                onclick={() => openPresetDialog(item.preset, item.series)}
                                class="inline-flex flex-col items-start rounded-lg border border-border bg-surface-container-lowest px-3 py-2 text-left shadow-xs transition-colors hover:border-input hover:bg-muted/40 disabled:opacity-50"
                            >
                                <span class="text-xs font-medium text-foreground">{item.preset.label}</span>
                                <span class="text-[11px] text-muted-foreground">{item.preset.subtitle}</span>
                            </button>
                        {/each}
                    </div>
                {/if}
            </Page.Section>

            <!-- Curved Mock Generator -->
            <Page.Section title="Curved mock generator">
                <div class="grid gap-3 sm:grid-cols-2">
                    {#each MOCK_GENERATOR_TEMPLATES as template (template.id)}
                        {const isGenerating = $derived(generatingTemplateId === template.id)}
                        <button
                            type="button"
                            disabled={busy}
                            onclick={() => void launchCurvedMock(template)}
                            class="flex items-center gap-3.5 rounded-xl border border-border bg-surface-container-lowest p-4 text-left shadow-xs transition-[border-color,background-color,box-shadow] duration-150 hover:border-input hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
                        >
                            <span
                                class="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-container text-foreground"
                            >
                                <Icon
                                    name={isGenerating
                                        ? "progress_activity"
                                        : template.relativeToPlayer
                                          ? "trending_up"
                                          : "auto_awesome"}
                                    fontsize={20}
                                    class={isGenerating ? "animate-spin" : ""}
                                />
                            </span>
                            <div class="min-w-0 flex-1">
                                <div class="flex items-center justify-between gap-2">
                                    <span class="truncate text-sm font-semibold text-foreground">
                                        {template.label}
                                    </span>
                                    <span
                                        class="shrink-0 rounded-full bg-surface-container px-2 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums"
                                    >
                                        {curvedTemplateBadge(template)}
                                    </span>
                                </div>
                                <p class="mt-0.5 truncate type-caption text-muted-foreground">
                                    {template.description}
                                </p>
                            </div>
                            <Icon name="arrow_forward" fontsize={16} class="shrink-0 text-muted-foreground" />
                        </button>
                    {/each}
                </div>
            </Page.Section>

            <!-- Past Results -->
            <Page.Section title="Past results">
                {#if pastTests.length === 0}
                    <p class="py-3 type-secondary text-muted-foreground">Your finished tests appear here.</p>
                {:else}
                    <div
                        class="divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-surface-container-lowest shadow-xs"
                    >
                        {#each pastTests as test (test.id)}
                            {const pastScore = $derived(computePastSessionScore(test))}
                            <div class="flex items-center gap-2 px-4 py-3 transition-colors hover:bg-muted/35">
                                <a
                                    href={resolve(`practice?session=${test.id}`)}
                                    class="flex min-w-0 flex-1 items-center justify-between gap-3"
                                >
                                    <div class="min-w-0">
                                        <div class="truncate text-sm font-medium text-foreground">
                                            {test.name?.trim() || "Timed test"}
                                        </div>
                                        <p class="type-caption text-muted-foreground tabular-nums">
                                            {formatShortDate(test.ended_at ?? test.started_at)}
                                            {#if test.total_time_ms > 0}
                                                · {formatElapsed(test.total_time_ms)} elapsed
                                            {/if}
                                            {#if pastScore.isOfficialFormula}
                                                · {test.times_correct} correct
                                            {/if}
                                        </p>
                                    </div>
                                    <span
                                        class="inline-flex shrink-0 items-center gap-1.5 font-mono text-xs font-medium text-foreground tabular-nums"
                                        title={pastScore.ruleSummary ?? pastScore.label}
                                    >
                                        {pastScore.formatted}
                                        <Icon name="chevron_right" fontsize={16} class="text-muted-foreground" />
                                    </span>
                                </a>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    class="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                                    aria-label="Delete test result"
                                    onclick={() => void removeTest(test)}
                                >
                                    <Icon name="delete" fontsize={16} />
                                </Button>
                            </div>
                        {/each}
                    </div>
                {/if}
            </Page.Section>
        </div>
    {/if}
</Page.Root>

<Modal
    bind:open={
        () => dialogOpen,
        (open) => {
            if (!open) closeDraft();
        }
    }
    title={dialogFormat === "test" ? "Start a mock exam" : "Start a timed set"}
    size="md"
    class="flex min-h-0 flex-col"
    overflowVisible={dialogFormat === "test"}
>
    <div class="flex w-full flex-col gap-3 pb-2">
        <div class="flex flex-col gap-1.5">
            <span class="text-xs font-medium text-muted-foreground">Name (optional)</span>
            <Input
                bind:value={dialogName}
                placeholder={dialogFormat === "test" ? "e.g. 2024 AIME I mock" : "e.g. Friday timed set"}
            />
        </div>

        <Subtabs
            variant="pill"
            size="sm"
            bind:value={
                () => (dialogFormat === "test" ? "mock" : "set"),
                (v) => {
                    dialogFormat = v === "set" ? "set" : "test";
                    dialogError = null;
                }
            }
        >
            <Subtabs.List class="grid w-full grid-cols-2" aria-label="Test mode">
                <Subtabs.Trigger value="mock">Mock exam</Subtabs.Trigger>
                <Subtabs.Trigger value="set">Timed set</Subtabs.Trigger>
            </Subtabs.List>
        </Subtabs>

        {#if dialogError}
            <p class="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
                {dialogError}
            </p>
        {/if}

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

                <section class="flex flex-col gap-2.5 border-t border-border/30 pt-3">
                    <span class="text-xs font-semibold text-foreground">Scope</span>
                    <Track
                        bind:value={practiceForm}
                        bind:tags={practiceForm.tags}
                        bind:tagMatch={practiceForm.tagMatch}
                        showTags
                        {seriesOptions}
                        {supabase}
                    />
                </section>

                <section class="flex flex-col gap-3 border-t border-border/30 pt-3">
                    <div class="flex flex-col gap-2">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-medium text-muted-foreground">Problems</span>
                            <div class="flex items-center gap-2">
                                <div class="flex items-center gap-1">
                                    {#each [3, 5, 8, 10] as n (n)}
                                        <button
                                            type="button"
                                            onclick={() => {
                                                setCount = n;
                                                setMinutesManual = false;
                                            }}
                                            class={cn(
                                                "rounded px-2 py-0.5 font-mono text-xs transition-colors",
                                                setCount === n
                                                    ? "bg-primary-soft text-primary-soft-foreground"
                                                    : "bg-surface-container-low text-muted-foreground hover:text-foreground",
                                            )}
                                        >
                                            {n}
                                        </button>
                                    {/each}
                                </div>
                                <span class="h-3 w-px bg-border/60" aria-hidden="true"></span>
                                <span class="min-w-[2ch] text-right font-mono text-xs text-foreground/90 tabular-nums">
                                    {setCount}
                                </span>
                            </div>
                        </div>
                        <RangeSlider
                            single
                            bind:singleValue={
                                () => setCount,
                                (v) => {
                                    setCount = v;
                                    setMinutesManual = false;
                                }
                            }
                            min={1}
                            max={25}
                            step={1}
                            showBounds={false}
                            label="Number of problems"
                        />
                    </div>

                    <div class="flex flex-col gap-1.5">
                        <span class="text-xs font-medium text-muted-foreground">Problem pool</span>
                        <Select
                            options={setPoolOptions}
                            value={setPool}
                            onchange={(v) => (setPool = v as typeof setPool)}
                            aria-label="Problem pool"
                        />
                    </div>

                    <div class="flex items-center justify-between gap-3">
                        <span class="text-xs font-medium text-muted-foreground">Unlimited time</span>
                        <Switch bind:checked={setUnlimited} size="sm" />
                    </div>

                    {#if !setUnlimited}
                        <div class="flex flex-col gap-1.5">
                            <div class="flex items-center justify-between gap-2">
                                <span class="text-xs font-medium text-muted-foreground">Total time</span>
                                <span class="font-mono text-xs text-foreground/90 tabular-nums">
                                    {formatPaceDuration(setMinutes * 60)}
                                </span>
                            </div>
                            <RangeSlider
                                single
                                bind:singleValue={
                                    () => setMinutes,
                                    (v) => {
                                        setMinutes = v;
                                        setMinutesManual = true;
                                    }
                                }
                                min={5}
                                max={240}
                                step={5}
                                showBounds={false}
                                label="Total set time"
                                formatValue={(v) => formatPaceDuration(v * 60)}
                            />
                        </div>
                    {/if}

                    <div class="flex flex-col gap-2">
                        <div class="flex flex-col gap-0.5">
                            <span class="text-xs font-medium text-muted-foreground">Slow-solve target</span>
                            <span class="type-caption text-muted-foreground">
                                Flags problems that take ≥1.5× the target pace for review.
                            </span>
                        </div>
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
                            <div class="flex flex-col gap-1.5">
                                <div class="flex items-center justify-between gap-2">
                                    <span class="text-xs font-medium text-muted-foreground">Target per problem</span>
                                    <span class="font-mono text-xs text-foreground/90 tabular-nums">
                                        {formatPaceDuration(setPaceSeconds)}
                                    </span>
                                </div>
                                <RangeSlider
                                    single
                                    bind:singleValue={
                                        () => setPaceSeconds,
                                        (v) => {
                                            setPaceSeconds = v;
                                            setMinutesManual = false;
                                        }
                                    }
                                    min={CUSTOM_PACE_MIN_SECONDS}
                                    max={CUSTOM_PACE_MAX_SECONDS}
                                    step={60}
                                    showBounds={false}
                                    label="Custom target per problem"
                                    formatValue={formatPaceDuration}
                                />
                            </div>
                        {/if}
                    </div>

                    <div class="flex items-center justify-between gap-3">
                        <span class="text-xs font-medium text-muted-foreground">Allow pausing</span>
                        <Switch bind:checked={allowPause} size="sm" />
                    </div>
                </section>
            </div>
        {:else}
            {#if testsLoading || draftLoading}
                <div class="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                    <Icon name="progress_activity" class="animate-spin" />
                    Loading tests…
                </div>
            {:else}
                <div class="flex flex-col gap-1.5">
                    <span class="text-xs font-medium text-muted-foreground">Series</span>
                    <Select
                        options={seriesOptions}
                        value={selectedSeriesId}
                        placeholder="Choose a series"
                        searchable="inline"
                        aria-label="Series"
                        onchange={onSeriesChange}
                    />
                </div>

                <div class="flex flex-col gap-2">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <span class="text-xs font-medium text-muted-foreground">
                            Paper{#if selectedSeriesId && seriesTests.length > 0}&nbsp;({visibleMockTests.length}){/if}
                        </span>
                        {#if selectedSeriesId && hasCoverageData}
                            <button
                                type="button"
                                aria-pressed={cleanMocksOnly}
                                onclick={() => (cleanMocksOnly = !cleanMocksOnly)}
                                class={cn(
                                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                                    cleanMocksOnly
                                        ? "border-correct/40 bg-correct/15 text-correct"
                                        : "border-border bg-surface-container-low text-muted-foreground hover:text-foreground",
                                )}
                            >
                                <span>Clean only</span>
                                <span class="font-mono tabular-nums">{cleanMockCount}</span>
                            </button>
                        {/if}
                    </div>

                    {#if selectedSeriesId === ""}
                        <p
                            class="rounded-lg border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground"
                        >
                            Select a series to see clean & attempted papers.
                        </p>
                    {:else}
                        {#if seriesTests.length > 6}
                            <Input
                                bind:value={mockTestSearch}
                                placeholder="Filter papers (e.g. 2024, II)…"
                                aria-label="Filter papers"
                                class="h-8 text-xs"
                            />
                        {/if}

                        {#if visibleMockTests.length === 0}
                            <div
                                class="flex flex-col items-center gap-1.5 rounded-lg border border-border/70 px-3 py-5 text-center text-xs text-muted-foreground"
                            >
                                <span>
                                    {cleanMocksOnly
                                        ? "No completely untouched papers left in this series."
                                        : "No matching papers."}
                                </span>
                                {#if cleanMocksOnly || mockTestSearch}
                                    <button
                                        type="button"
                                        class="font-medium text-foreground underline underline-offset-2"
                                        onclick={() => {
                                            cleanMocksOnly = false;
                                            mockTestSearch = "";
                                        }}
                                    >
                                        Show all papers
                                    </button>
                                {/if}
                            </div>
                        {:else}
                            <div
                                role="listbox"
                                aria-label="Test"
                                class="max-h-56 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/70 bg-surface-container-lowest"
                            >
                                {#each visibleMockTests as t (t.id)}
                                    {const isPicked = $derived(selectedTestId === String(t.id))}
                                    {const cov = $derived(testCoverageById.get(t.id) ?? null)}
                                    {const couplingLabel = $derived(testCouplingBadgeLabel(t.coupling_mode))}
                                    <button
                                        type="button"
                                        role="option"
                                        aria-selected={isPicked}
                                        onclick={() => onTestChange(String(t.id))}
                                        class={cn(
                                            "flex w-full flex-col gap-1.5 px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
                                            isPicked
                                                ? "bg-primary-soft/75 text-foreground"
                                                : "hover:bg-muted/50 text-foreground",
                                        )}
                                    >
                                        <div class="flex items-center justify-between gap-2">
                                            <div class="flex min-w-0 items-center gap-1.5">
                                                <span class="min-w-0 truncate text-xs font-medium">
                                                    {t.year && !t.name.includes(String(t.year))
                                                        ? `${t.name} (${t.year})`
                                                        : t.name}
                                                </span>
                                                {#if couplingLabel}
                                                    <span
                                                        class="shrink-0 rounded-md border border-border/80 bg-surface-container-low px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground"
                                                    >
                                                        {couplingLabel}
                                                    </span>
                                                {/if}
                                            </div>
                                            {#if cov}
                                                {#if cov.isClean}
                                                    <span
                                                        class="shrink-0 rounded-full bg-correct/15 px-2 py-0.5 text-[10px] font-semibold text-correct"
                                                    >
                                                        Clean · 0/{cov.total}
                                                    </span>
                                                {:else if cov.seen === cov.total}
                                                    <span
                                                        class="shrink-0 rounded-full bg-surface-container px-2 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums"
                                                    >
                                                        {cov.mastered}/{cov.total} mastered
                                                    </span>
                                                {:else}
                                                    <span
                                                        class="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums"
                                                    >
                                                        {cov.seen}/{cov.total} seen
                                                    </span>
                                                {/if}
                                            {:else}
                                                <span
                                                    class="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums"
                                                >
                                                    {t.problemCount} Qs
                                                </span>
                                            {/if}
                                        </div>

                                        {#if cov && cov.cells.length > 0}
                                            <div class="flex h-1.5 w-full gap-0.5" aria-hidden="true">
                                                {#each cov.cells as cell (cell.problemId)}
                                                    <span
                                                        class={cn(
                                                            "flex-1 rounded-[1px]",
                                                            cell.status === "mastered"
                                                                ? "bg-correct"
                                                                : cell.status === "in_review"
                                                                  ? "bg-unsure"
                                                                  : cell.status === "needs_work"
                                                                    ? "bg-destructive/80"
                                                                    : "bg-border/60",
                                                        )}
                                                    ></span>
                                                {/each}
                                            </div>
                                        {/if}
                                    </button>
                                {/each}
                            </div>
                        {/if}

                        {#if selectedTestCoverage && selectedTestCoverage.seen > 0}
                            <p
                                class="flex items-center justify-between gap-2 rounded-md border border-unsure/35 bg-unsure-container/25 px-2.5 py-1.5 text-[11px] text-foreground"
                            >
                                <span>
                                    You've already seen {selectedTestCoverage.seen} of {selectedTestCoverage.total} problems
                                    on this paper.
                                </span>
                                {#if cleanMockCount > 0 && !cleanMocksOnly}
                                    <button
                                        type="button"
                                        class="shrink-0 font-medium underline underline-offset-2 hover:text-primary-soft-foreground"
                                        onclick={() => (cleanMocksOnly = true)}
                                    >
                                        Show clean
                                    </button>
                                {/if}
                            </p>
                        {/if}
                    {/if}
                </div>
            {/if}

            {#if selectedIsProofContest}
                <div
                    class="flex items-start gap-2 rounded-lg border border-unsure/45 bg-unsure-container/35 px-3 py-2 text-xs text-foreground"
                    role="status"
                >
                    <Icon name="warning" fontsize={16} class="mt-0.5 shrink-0 text-unsure" />
                    <div class="min-w-0">
                        <span class="font-medium">Proof contest — self-graded, not auto-scored.</span>
                        <span class="text-muted-foreground">
                            {#if selectedIsOlympiadProofContest}
                                Default timing is 4h 30m per day; review your written solutions after submitting.
                            {:else}
                                Review your written solutions after submitting.
                            {/if}
                        </span>
                    </div>
                </div>
            {:else if selectedScoringRule}
                <p
                    class="flex items-center gap-1.5 rounded-lg border border-border/60 bg-surface-container-low/70 px-3 py-2 text-xs text-muted-foreground"
                >
                    <Icon name="score" fontsize={15} class="shrink-0 text-primary-soft-foreground" />
                    <span>{selectedScoringRule}</span>
                </p>
            {/if}

            {#if selectedTest?.coupling_mode === "progressive"}
                <p
                    class="flex items-start gap-2 rounded-lg border border-border/60 bg-surface-container-low/70 px-3 py-2 text-xs text-muted-foreground"
                >
                    <Icon name="book_5" fontsize={15} class="mt-0.5 shrink-0 text-primary-soft-foreground" />
                    <span>
                        Progressive round — shared definitions and section context are included and appear automatically
                        as you progress through the paper.
                    </span>
                </p>
            {:else if selectedTest?.coupling_mode === "bundled"}
                <p
                    class="flex items-start gap-2 rounded-lg border border-border/60 bg-surface-container-low/70 px-3 py-2 text-xs text-muted-foreground"
                >
                    <Icon name="route" fontsize={15} class="mt-0.5 shrink-0 text-primary-soft-foreground" />
                    <span>
                        {#if rule?.mode === "per-set-minutes" && !unlimited}
                            Timed relay sets ({timingSummary(rule, unitValue)}) — linked problems stay grouped with your
                            upstream answers shown in context.
                        {:else}
                            Bundled round — linked relays and sets stay grouped in solve order with your upstream
                            answers shown in context.
                        {/if}
                    </span>
                </p>
            {:else if selectedTest?.coupling_mode === "partial_bundles"}
                <p
                    class="flex items-start gap-2 rounded-lg border border-border/60 bg-surface-container-low/70 px-3 py-2 text-xs text-muted-foreground"
                >
                    <Icon name="link" fontsize={15} class="mt-0.5 shrink-0 text-primary-soft-foreground" />
                    <span>
                        Contains linked problem sets — coupled relays and cycles stay connected with in-context
                        navigation.
                    </span>
                </p>
            {/if}

            <div class="flex items-center justify-between gap-3">
                <span class="text-xs font-medium text-muted-foreground">Unlimited time</span>
                <Switch
                    bind:checked={
                        () => unlimited,
                        (value) => {
                            unlimited = value;
                            if (invalidMockTime != null) dialogError = null;
                            invalidMockTime = null;
                        }
                    }
                    size="sm"
                />
            </div>

            {#if !unlimited && rule}
                <div class="flex flex-col gap-2">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-xs font-medium text-muted-foreground">
                            {rule.unitLabel}
                        </span>
                        <span class="font-mono text-xs text-foreground/90 tabular-nums">
                            {sliderFormat(unitValue)}
                        </span>
                    </div>
                    <RangeSlider
                        single
                        bind:singleValue={
                            () => unitValue,
                            (value) => {
                                unitValue = value;
                                mockTimeManual = true;
                                if (invalidMockTime != null) dialogError = null;
                                invalidMockTime = null;
                            }
                        }
                        min={rule.unitMin}
                        max={rule.unitMax}
                        step={rule.unitStep}
                        showBounds={false}
                        label={rule.unitLabel}
                        formatValue={sliderFormat}
                    />
                    <p class="type-caption text-muted-foreground">
                        {timingSummary(rule, unitValue)}
                    </p>
                </div>
            {/if}

            {#if !unlimited && isSegmentedRule}
                <div class="flex items-center justify-between gap-3">
                    <div class="flex flex-col gap-0.5">
                        <span class="text-xs font-medium text-muted-foreground">Strict timing</span>
                        <span class="type-caption text-muted-foreground">
                            {strictTiming ? "Locks each segment at 0:00" : "Timer turns red; you may overrun"}
                        </span>
                    </div>
                    <Switch bind:checked={strictTiming} size="sm" />
                </div>
            {/if}

            {#if !unlimited && isCountdownRule}
                <div class="flex items-center justify-between gap-3">
                    <div class="flex flex-col gap-0.5">
                        <span class="text-xs font-medium text-muted-foreground"> Reveal after each problem </span>
                        <span class="type-caption text-muted-foreground">
                            {revealPerSegment
                                ? "Show the answer before the next problem"
                                : "Grade everything at the end"}
                        </span>
                    </div>
                    <Switch bind:checked={revealPerSegment} size="sm" />
                </div>
            {/if}

            <div class="flex items-center justify-between gap-3">
                <span class="text-xs font-medium text-muted-foreground">Allow pausing</span>
                <Switch bind:checked={allowPause} size="sm" />
            </div>
        {/if}
    </div>

    {#snippet footer()}
        <Button variant="ghost" size="sm" onclick={closeDraft}>Cancel</Button>
        {#if needsAccount}
            <Button size="sm" variant="primary" href={signInHref} disabled={draftLoading}>Sign in</Button>
        {:else}
            <Button size="sm" variant="primary" onclick={confirmCreate} disabled={busy || !canCreate}>
                Start test
            </Button>
        {/if}
    {/snippet}
</Modal>
