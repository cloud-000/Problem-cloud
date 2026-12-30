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
    import { guestPracticeRepository, type GuestSession } from "#lib/guest-practice/repository.js";
    import { offlineRepository } from "#lib/offline/browser.js";
    import { downloadFailureMessage, downloadOfflinePackage } from "#lib/offline/download.js";
    import { downloadGuestTestPackage } from "#lib/offline/guest-download.js";
    import { GUEST_OFFLINE_USER_ID } from "#lib/offline/limits.js";
    import type { SessionRecord } from "#lib/offline/schema.js";
    import { triggerOfflineSyncNow } from "#lib/offline/sync.js";
    import type { OfflineDownloadedTestSummary, OfflinePackageManifest } from "#lib/offline/types.js";
    import { offlineMode } from "#lib/state/offline-mode.svelte.js";
    import { createDownloadedTrainerDataSource } from "#lib/trainer-data-source.js";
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
        createSession,
        defaultTestSettings,
        defaultTimedSetSettings,
        drawGuestProblemSet,
        drawProblemSet,
        type MockTemplateId,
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
        getMockGeneratorTemplate,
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
        classifyTestSessionKind,
        computePastSessionScore,
        contestScoringRuleForMockTemplate,
        contestScoringRuleForSeries,
        formatMockTestName,
        isOlympiadProofContest,
        isProofContest,
        summarizeInProgressDraft,
    } from "../practice/contest-scoring";
    import TestCoverSheet from "./TestCoverSheet.svelte";
    import {
        countPastTestsByKind,
        curveToBarHeights,
        filterPastTests,
        formatPastTimeMeta,
        poolShortLabel,
        sessionTimeLimitSeconds,
        summarizeDrawnTopics,
        summarizeTopicQuotas,
        testSessionKindLabel,
        type PastTestFilter,
        type PreparedTestLaunch,
        type TestPoolMode,
    } from "./test-setup";

    let { data }: { data: PageData } = $props();
    let { supabase, user } = $derived(data);

    let isLocalMode = $derived(offlineMode.effective === "local");
    let isGuestOnline = $derived(!isLocalMode && !user);

    type LocalOfflineTestSession = {
        record: SessionRecord;
        userId: string;
        label: string | null;
    };

    type DialogMode = "official" | "generated" | "set";
    type DialogStep = "setup" | "cover";

    let sessions = $state<PracticeSessionRow[]>([]);
    let localOfflineTests = $state<LocalOfflineTestSession[]>([]);
    let downloadedTests = $state<OfflineDownloadedTestSummary[]>([]);
    let offlineManifests = $state<OfflinePackageManifest[]>([]);
    let offlineActiveUserId = $state<string | null>(null);
    let offlineActiveLabel = $state<string | null>(null);
    let syncingSessionId = $state<number | null>(null);
    let downloadingPaper = $state(false);
    let loading = $state(true);
    let errorMsg = $state<string | null>(null);
    let busy = $state(false);
    let building = $state(false);
    let pastFilter = $state<PastTestFilter>("all");

    function guestToSessionRow(g: GuestSession): PracticeSessionRow {
        return {
            id: g.id,
            user_id: "guest",
            name: g.name,
            is_root: false,
            preset_key: null,
            goal_id: null,
            is_ephemeral: false,
            settings: g.settings as unknown as PracticeSessionRow["settings"],
            status: g.status,
            started_at: g.started_at,
            created_at: g.started_at,
            updated_at: g.ended_at ?? g.started_at,
            last_active_at: g.ended_at ?? g.started_at,
            ended_at: g.ended_at,
            current_problem_id: g.current_problem_id,
            current_elapsed_ms: g.current_elapsed_ms,
            current_position: 0,
            last_submission_at: g.ended_at,
            times_seen: g.times_seen,
            times_reviewed: g.times_reviewed,
            times_correct: g.times_correct,
            times_skipped: g.times_skipped,
            total_time_ms: g.total_time_ms,
            entry_count: 0,
            unfinished_count: 0,
        };
    }

    function isTestFormatSession(s: PracticeSessionRow): boolean {
        const settings = s.settings;
        return (
            typeof settings === "object" &&
            settings !== null &&
            !Array.isArray(settings) &&
            (settings as Record<string, unknown>).format === "test"
        );
    }

    function testHref(s: PracticeSessionRow): string {
        if (s.user_id === "guest") return resolve(`practice?session=guest:${s.id}`);
        return resolve(`practice?session=${s.id}`);
    }

    let testSessions = $derived(sessions.filter(isTestFormatSession));
    let activeTests = $derived(testSessions.filter((s) => s.status === "active"));
    let pastTests = $derived(testSessions.filter((s) => s.status === "ended"));
    let pastCounts = $derived(countPastTestsByKind(pastTests));
    let filteredPastTests = $derived(filterPastTests(pastTests, pastFilter));
    let unsyncedOfflineTests = $derived(
        localOfflineTests.filter(
            (item) =>
                item.userId !== GUEST_OFFLINE_USER_ID &&
                item.record.status === "ended" &&
                item.record.testSyncState !== "synced",
        ),
    );

    // ── Unified Setup & Sealed Cover Sheet Modal ─────────────────────────────
    type SeriesOption = Awaited<ReturnType<typeof fetchAllSeries>>[number];

    let dialogOpen = $state(false);
    let dialogStep = $state<DialogStep>("setup");
    let dialogMode = $state<DialogMode>("official");
    let dialogName = $state("");
    let preparedLaunch = $state<PreparedTestLaunch | null>(null);
    let directOfflineCover = $state(false);

    // Official paper state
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

    // Generated mock state
    let selectedTemplateId = $state<MockTemplateId>("mock_aime");
    let genMinutes = $state(180);
    let genMinutesManual = $state(false);
    let genUnlimited = $state(false);
    let genPool = $state<TestPoolMode>("never");
    let genReserveRecent = $state(true);

    // Timed set state
    let setCount = $state(5);
    let setMinutes = $state(45);
    let setMinutesManual = $state(false);
    let setUnlimited = $state(false);
    let setPool = $state<TestPoolMode>("never");
    let setPaceMode = $state<TargetPaceMode>("auto");
    let setPaceSeconds = $state(CUSTOM_PACE_DEFAULT_SECONDS);

    let dialogError = $state<string | null>(null);
    let draftLoading = $state(false);
    let seriesLoaded = $state(false);
    let seriesRequest: Promise<void> | undefined;
    let testRequest = 0;
    let draftRevision = 0;
    let practiceForm = $state(createPracticeSettingsForm());

    const poolOptions = $derived(
        user || isLocalMode
            ? [
                  { value: "never", label: "Never attempted" },
                  { value: "missed", label: "Previously missed" },
                  { value: "attempted", label: "Attempted before" },
                  { value: "any", label: "Any" },
              ]
            : [{ value: "any", label: "Any" }],
    );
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

    let selectedTemplate = $derived(getMockGeneratorTemplate(selectedTemplateId));
    let selectedTemplateCurveBars = $derived(curveToBarHeights(selectedTemplate.curve));
    let selectedTemplateScoringRule = $derived(
        contestScoringRuleForMockTemplate(selectedTemplate.id, selectedTemplate.problemCount),
    );

    let draftReadTick = $state(0);

    function inProgressDetails(test: PracticeSessionRow): {
        subtitle: string;
        progressPercent: number | null;
    } {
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
            return {
                subtitle: `In progress · ${formatElapsed(test.current_elapsed_ms ?? 0)} elapsed`,
                progressPercent: null,
            };
        }
        const progressPart = `${summary.answered} of ${summary.total} answered`;
        const progressPercent = summary.total > 0 ? Math.round((summary.answered / summary.total) * 100) : null;
        if (summary.remainingMs != null) {
            return {
                subtitle: `${progressPart} · ${formatElapsed(summary.remainingMs)} left`,
                progressPercent,
            };
        }
        return {
            subtitle: `${progressPart} · ${formatElapsed(summary.elapsedMs)} elapsed`,
            progressPercent,
        };
    }

    $effect(() => {
        if (dialogMode !== "set" || setMinutesManual) return;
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
            dialogMode === "set" &&
            practiceForm.seriesIds.some((id) => !seriesOptions.some((option) => option.value === id)),
    );
    let canProceedSetup = $derived(
        !draftLoading &&
            !missingScope &&
            !(dialogMode === "generated" && isLocalMode) &&
            (dialogMode !== "official" || (selectedTest != null && invalidMockTime == null)),
    );

    function curvedTemplateBadge(template: MockGeneratorTemplate): string {
        if (template.relativeToPlayer) return user ? "Scaled to your level" : "Standard curve";
        const first = template.curve[0] ?? 1;
        const last = template.curve[template.curve.length - 1] ?? 10;
        return formatDifficultyBadgeRange([first, last]);
    }

    function applyGeneratedTemplate(templateId: MockTemplateId) {
        const tpl = getMockGeneratorTemplate(templateId);
        selectedTemplateId = tpl.id;
        genMinutes = tpl.timeLimitMinutes;
        genMinutesManual = false;
        genUnlimited = false;
        genReserveRecent = tpl.excludeReservedMockYears;
        dialogError = null;
    }

    function resetDialog(mode: DialogMode = "official") {
        dialogName = "";
        dialogMode = mode === "generated" && isLocalMode ? "official" : mode;
        dialogStep = "setup";
        preparedLaunch = null;
        directOfflineCover = false;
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
        selectedTemplateId = "mock_aime";
        genMinutes = getMockGeneratorTemplate("mock_aime").timeLimitMinutes;
        genMinutesManual = false;
        genUnlimited = false;
        genPool = user || isLocalMode ? "never" : "any";
        genReserveRecent = true;
        setCount = 5;
        setMinutes = 45;
        setMinutesManual = false;
        setUnlimited = false;
        setPool = user || isLocalMode ? "never" : "any";
        setPaceMode = "auto";
        setPaceSeconds = CUSTOM_PACE_DEFAULT_SECONDS;
        practiceForm = createPracticeSettingsForm();
    }

    function openDialog(mode: DialogMode = "official") {
        if (busy || building) return;
        resetDialog(mode);
        dialogOpen = true;
        if (series.length === 0) void loadSeries();
    }

    function openGeneratedTemplateDialog(template: MockGeneratorTemplate) {
        if (busy || building || isLocalMode) return;
        resetDialog("generated");
        applyGeneratedTemplate(template.id);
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
        setPool = user || isLocalMode ? "never" : "any";
        setPaceMode = "auto";
    }

    function openPresetDialog(preset: TimedSetPreset, matchedSeries: SeriesOption) {
        if (busy || building) return;
        resetDialog("set");
        applyTimedSetPreset(preset, matchedSeries);
        dialogOpen = true;
    }

    function loadSeries() {
        if (isLocalMode) {
            const unique = new Map<number, SeriesOption>();
            for (const t of downloadedTests) {
                if (t.seriesId != null && t.seriesName) {
                    unique.set(t.seriesId, { id: t.seriesId, name: t.seriesName } as SeriesOption);
                }
            }
            series = [...unique.values()].sort((a, b) => a.name.localeCompare(b.name));
            seriesLoaded = true;
            return Promise.resolve();
        }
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
        if (isLocalMode) {
            const numericId = Number(value);
            tests = downloadedTests
                .filter((t) => t.seriesId === numericId)
                .map(
                    (t) =>
                        ({
                            id: t.testId,
                            name: t.name,
                            series_id: t.seriesId,
                            division: t.division,
                            format: t.format,
                            year: t.year,
                            time_limit_seconds: t.timeLimitSeconds,
                            coupling_mode: t.couplingMode,
                            problemCount: t.problemCount,
                        }) as TestSummary,
                );
            return;
        }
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
        const targetMode: DialogMode =
            draft.kind === "timed" ? "set" : draft.kind === "generated" ? "generated" : "official";
        resetDialog(targetMode);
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

        if (draft.kind === "generated") {
            applyGeneratedTemplate(draft.templateId);
            genPool = draft.pool;
            genReserveRecent = draft.excludeReservedMockYears;
            genUnlimited = draft.minutes === "unlimited";
            if (typeof draft.minutes === "number") {
                genMinutes = draft.minutes;
                genMinutesManual = true;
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
        if (dialogMode === "set") {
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
        if (dialogMode === "generated") {
            return {
                kind: "generated",
                name,
                templateId: selectedTemplateId,
                pool: genPool,
                allowPause,
                excludeReservedMockYears: genReserveRecent,
                pace,
                minutes: genUnlimited ? "unlimited" : genMinutesManual ? genMinutes : undefined,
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
    const needsAccount = $derived(
        !user &&
            !isLocalMode &&
            ((dialogMode === "set" && (setPool === "missed" || setPool === "attempted")) ||
                (dialogMode === "generated" && (genPool === "missed" || genPool === "attempted"))),
    );
    const signInHref = $derived.by(() => {
        const preset = writeSessionDraft(currentUrl(), currentDraft);
        return withSessionPresetReturn(resolve("auth/login"), `${preset.pathname}${preset.search}${preset.hash}`);
    });

    function closeDraft() {
        ++draftRevision;
        ++testRequest;
        draftLoading = false;
        building = false;
        dialogOpen = false;
        dialogStep = "setup";
        preparedLaunch = null;
        directOfflineCover = false;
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

    async function loadOfflineState() {
        try {
            const repository = await offlineRepository();
            let marker = await repository.getAccountMarker();
            if (user && (!marker || marker.userId === GUEST_OFFLINE_USER_ID)) {
                const claimed = await repository.claimAccount(user.id, user.email ?? null);
                if (claimed !== "owner-mismatch") {
                    marker = await repository.getAccountMarker();
                }
            } else if (!user && !marker) {
                const status = await repository.ensureGuestUser();
                if (status === "ready") marker = await repository.getAccountMarker();
            }
            if (!marker) {
                offlineActiveUserId = null;
                offlineActiveLabel = null;
                offlineManifests = [];
                downloadedTests = [];
                localOfflineTests = [];
                return;
            }
            // Online signed-out sessions must never surface another signed-in account's offline tests.
            if (
                (user && marker.userId !== user.id) ||
                (!user && !isLocalMode && marker.userId !== GUEST_OFFLINE_USER_ID)
            ) {
                offlineActiveUserId = null;
                offlineActiveLabel = null;
                offlineManifests = [];
                downloadedTests = [];
                localOfflineTests = [];
                return;
            }
            offlineActiveUserId = marker.userId;
            offlineActiveLabel = marker.label;
            const [manifests, testsList, offlineSessions] = await Promise.all([
                repository.listPackages(marker.userId),
                repository.listDownloadedTests(marker.userId),
                repository.listTestSessions(marker.userId),
            ]);
            offlineManifests = manifests.filter((m) => m.state !== "incompatible");
            downloadedTests = testsList;
            localOfflineTests = offlineSessions.map((record) => ({
                record,
                userId: marker!.userId,
                label: marker!.label,
            }));
        } catch {
            // IndexedDB unavailable or restricted.
        }
    }

    async function loadTests() {
        loading = true;
        try {
            if (isLocalMode) {
                await loadOfflineState();
                sessions = localOfflineTests.map((item) => item.record.row);
                errorMsg = null;
                void loadSeries();
                return;
            }
            if (user) {
                const [, fetched] = await Promise.all([loadOfflineState(), fetchSessions(supabase)]);
                sessions = fetched;
                errorMsg = null;
            } else {
                const [, repo] = await Promise.all([loadOfflineState(), guestPracticeRepository()]);
                const guestRows = await repo.testSessions();
                sessions = guestRows.map(guestToSessionRow);
                errorMsg = null;
            }
        } catch (e) {
            errorMsg = (e as Error).message || "Failed to load tests";
        } finally {
            loading = false;
        }
    }

    async function syncOfflineTestToAccount(item: LocalOfflineTestSession) {
        if (syncingSessionId != null) return;
        if (!user) {
            toasts.warning("Sign in to sync offline tests to your account.");
            return;
        }
        if (typeof navigator !== "undefined" && !navigator.onLine) {
            toasts.info("Connect to the internet to sync this test.");
            return;
        }
        syncingSessionId = item.record.sessionId;
        try {
            const repository = await offlineRepository();
            await repository.enqueueTestSessionSync(item.userId, item.record.sessionId);
            const result = await triggerOfflineSyncNow({
                userId: item.userId,
                label: item.label,
            });
            if (result.state === "auth-required") {
                toasts.warning("Sign in again to sync this test.");
            } else if (result.state === "failed" || result.state === "retrying") {
                toasts.error(result.message);
            } else {
                toasts.success("Offline test synced to your account.");
            }
            await loadTests();
        } catch (e) {
            toasts.error((e as Error).message || "Could not sync offline test.");
        } finally {
            syncingSessionId = null;
        }
    }

    async function removeOfflineTest(item: LocalOfflineTestSession) {
        const confirmed = await modal.confirm({
            title: "Delete offline test",
            message: "Remove this unsynced offline test from this device? This cannot be undone.",
            confirmLabel: "Delete",
            confirmVariant: "destructive",
        });
        if (!confirmed) return;
        try {
            const repository = await offlineRepository();
            await repository.deleteTestSession(item.userId, item.record.sessionId);
            await loadTests();
        } catch (e) {
            toasts.error((e as Error).message || "Could not delete offline test.");
        }
    }

    const PACKAGE_NAMES_STORAGE_KEY = "pc:offline:packageNames:v1";

    function persistOfflinePackageName(packageId: string, label: string) {
        if (typeof localStorage === "undefined") return;
        try {
            const raw = localStorage.getItem(PACKAGE_NAMES_STORAGE_KEY);
            const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
            map[packageId] = label;
            localStorage.setItem(PACKAGE_NAMES_STORAGE_KEY, JSON.stringify(map));
        } catch {
            // Ignore restricted storage.
        }
    }

    async function downloadSelectedPaperForOffline() {
        if (downloadingPaper || !selectedTest || isLocalMode) return;
        downloadingPaper = true;
        try {
            const repository = await offlineRepository();
            const label = formatMockTestName(selectedTest.name, selectedTest.year);
            const existingPkg = offlineManifests.find((m) => m.scope.testIds?.includes(selectedTest.id));
            let lastState: string | null = null;
            let failureMessage: string | null = null;
            let savedPackageId: string | null = existingPkg?.packageId ?? null;

            if (user) {
                await downloadOfflinePackage({
                    repository,
                    userId: user.id,
                    label: user.email ?? null,
                    packageId: existingPkg?.packageId,
                    scope: {
                        topic: [],
                        seriesIds: selectedSeriesId ? [selectedSeriesId] : [],
                        seriesScopes: {},
                        testIds: [selectedTest.id],
                    },
                    confirm: async (created) => {
                        savedPackageId = created.packageId;
                        return true;
                    },
                    onProgress: (progress) => {
                        lastState = progress.state;
                        if (progress.state === "storage-full" || progress.state === "failed") {
                            failureMessage = progress.message;
                        }
                    },
                });
            } else {
                savedPackageId = await downloadGuestTestPackage({
                    supabase,
                    repository,
                    testId: selectedTest.id,
                    seriesId: selectedTest.series_id,
                    packageId: existingPkg?.packageId,
                    onProgress: (progress) => {
                        lastState = progress.state;
                        if (progress.state === "storage-full" || progress.state === "failed") {
                            failureMessage = progress.message;
                        }
                    },
                });
            }
            if (lastState === "ready") {
                if (savedPackageId) persistOfflinePackageName(savedPackageId, label);
                await loadOfflineState();
                toasts.success(`Downloaded ${label} for offline use.`);
            } else if (failureMessage) {
                toasts.error(failureMessage);
            }
        } catch (e) {
            toasts.error(downloadFailureMessage(e));
        } finally {
            downloadingPaper = false;
        }
    }

    async function getOfflineTrackSource() {
        if (!offlineActiveUserId || offlineManifests.length === 0) return null;
        const repository = await offlineRepository();
        return createDownloadedTrainerDataSource({
            repository,
            manifests: offlineManifests,
            accountLabel: offlineActiveLabel,
        });
    }

    async function loadOfflineSeriesDimensions(seriesId: number) {
        const source = await getOfflineTrackSource();
        return source ? source.getSeriesDimensions(seriesId) : [];
    }

    async function loadOfflineSeriesNumberLine(seriesId: number, scope?: { divisions: string[]; formats: string[] }) {
        const source = await getOfflineTrackSource();
        return source ? source.getSeriesNumberLine(seriesId, scope) : 0;
    }

    async function loadOfflineSeriesYearSpan(seriesId: number, scope?: { divisions: string[]; formats: string[] }) {
        const source = await getOfflineTrackSource();
        return source ? source.getSeriesYearSpan(seriesId, scope) : null;
    }

    /** Open the Sealed Cover Sheet for an offline downloaded paper instead of auto-launching. */
    function openDownloadedPaperCover(paper: OfflineDownloadedTestSummary) {
        if (busy || building || !offlineActiveUserId) return;
        const baseRule = resolveTimingRule({
            seriesName: paper.seriesName,
            format: paper.format,
            division: paper.division,
            problemCount: paper.problemCount,
            dbTimeLimitSeconds: paper.timeLimitSeconds,
        });
        const resolvedRule: TimingRule =
            baseRule.mode === "total-minutes" &&
            paper.timeLimitSeconds == null &&
            isOlympiadProofContest({
                seriesName: paper.seriesName,
                testName: paper.name,
                format: paper.format,
            })
                ? {
                      ...baseRule,
                      unitDefault: PROOF_CONTEST_DEFAULT_MINUTES,
                      unitMax: PROOF_CONTEST_MAX_MINUTES,
                  }
                : baseRule;
        const timeLimitSeconds = timingTotalSeconds(resolvedRule, resolvedRule.unitDefault);
        const pacing = timingPacing(resolvedRule, resolvedRule.unitDefault);
        const isProof = isProofContest({
            seriesName: paper.seriesName,
            testName: paper.name,
            format: paper.format,
        });
        const scoring = isProof
            ? "Proof contest — self-graded, not auto-scored."
            : contestScoringRuleForSeries(paper.seriesName, paper.problemCount);
        const settings = defaultTestSettings(
            paper.testId,
            timeLimitSeconds,
            pacing,
            true,
            false,
            false,
            "auto",
            null,
        );

        resetDialog("official");
        directOfflineCover = true;
        allowPause = false;
        preparedLaunch = {
            kind: "official",
            title: formatMockTestName(paper.name, paper.year),
            subtitle: `${paper.seriesName ?? "Downloaded paper"} · Offline copy`,
            settings,
            problemCount: paper.problemCount,
            requestedCount: paper.problemCount,
            shortfall: 0,
            timeLabel: timeLimitSeconds != null ? formatPaceDuration(timeLimitSeconds) : "Unlimited",
            balanceLabel: paper.isCompletePaper ? "Complete official paper" : "Partial downloaded paper",
            rulesLabel: "No pausing · Official timing",
            scoringNote: scoring,
            canBroadenPool: false,
            offlinePackageId: paper.packageId,
            isProofContest: isProof,
        };
        dialogStep = "cover";
        dialogOpen = true;
    }

    function toggleDirectOfflinePause(checked: boolean) {
        allowPause = checked;
        if (!preparedLaunch) return;
        preparedLaunch = {
            ...preparedLaunch,
            settings: {
                ...preparedLaunch.settings,
                allowPause: checked,
            },
            rulesLabel: `${checked ? "Pausing on" : "No pausing"} · Official timing`,
        };
    }

    onMount(() => {
        draftReadTick += 1;
        void loadTests();
        if (!isLocalMode) void loadSeries();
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

    function scopeSummaryLabel(): string {
        const primarySeriesId = practiceForm.seriesIds[0];
        const seriesName = primarySeriesId ? series.find((s) => String(s.id) === primarySeriesId)?.name : null;
        const numbers = primarySeriesId ? practiceForm.seriesScopes[primarySeriesId]?.problemNumbers : undefined;
        if (seriesName && numbers) return `${seriesName} #${numbers[0]}–${numbers[1]}`;
        if (seriesName) {
            return practiceForm.seriesIds.length > 1
                ? `${seriesName} +${practiceForm.seriesIds.length - 1}`
                : seriesName;
        }
        if (practiceForm.tags.length > 0) {
            const first = tagLabel(practiceForm.tags[0]!);
            return practiceForm.tags.length > 1 ? `${first} +${practiceForm.tags.length - 1}` : first;
        }
        return poolShortLabel(setPool);
    }

    /**
     * Step 2 → Step 3: Build/draw problems in memory (zero DB rows created yet)
     * and present the Sealed Exam Cover Sheet for final confirmation.
     */
    async function buildAndPreview(overridePool?: TestPoolMode) {
        if (busy || building || !canProceedSetup || needsAccount) return;
        dialogError = null;
        const customName = dialogName.trim() || null;

        if (dialogMode === "official") {
            if (!selectedTest) return;
            const testId = Number(selectedTestId);
            const timeLimitSeconds = unlimited || !rule ? null : timingTotalSeconds(rule, unitValue);
            const pacing: Pacing =
                unlimited || !rule ? { kind: "pooled", totalSeconds: null } : timingPacing(rule, unitValue);
            const settings = defaultTestSettings(
                testId,
                timeLimitSeconds,
                pacing,
                strictTiming,
                allowPause,
                pacing.kind === "segmented" && pacing.segmentSize === 1 ? revealPerSegment : false,
                setPaceMode,
                setPaceMode === "custom" ? setPaceSeconds : null,
            );
            const title = customName ?? formatMockTestName(selectedTest.name, selectedTest.year);
            const timeLabel =
                unlimited || !rule
                    ? "Unlimited"
                    : rule.mode === "total-minutes" && timeLimitSeconds != null
                      ? formatPaceDuration(timeLimitSeconds)
                      : timingSummary(rule, unitValue);
            const rulesParts = [allowPause ? "Pausing on" : "No pausing"];
            if (!unlimited && isSegmentedRule) {
                rulesParts.push(strictTiming ? "Strict segments" : "Lenient segments");
            }
            const scoringNote = selectedIsProofContest
                ? selectedIsOlympiadProofContest
                    ? "Proof contest — self-graded, not auto-scored. Default timing is 4h 30m per day."
                    : "Proof contest — self-graded, not auto-scored. Review your written solutions after submitting."
                : selectedScoringRule;
            const seenWarning =
                selectedTestCoverage && selectedTestCoverage.seen > 0
                    ? `You've already seen ${selectedTestCoverage.seen} of ${selectedTestCoverage.total} problems on this paper.`
                    : null;

            preparedLaunch = {
                kind: "official",
                title,
                subtitle: `${selectedSeriesName ?? "Official contest"} · Real contest paper`,
                settings,
                problemCount: selectedTest.problemCount,
                requestedCount: selectedTest.problemCount,
                shortfall: 0,
                timeLabel,
                balanceLabel: "Official paper order",
                rulesLabel: rulesParts.join(" · "),
                scoringNote,
                canBroadenPool: false,
                isProofContest: selectedIsProofContest,
                seenWarning,
            };
            dialogStep = "cover";
            return;
        }

        building = true;
        try {
            if (dialogMode === "generated") {
                const tpl = selectedTemplate;
                const activePool = overridePool ?? (user ? genPool : "any");
                if (overridePool) genPool = overridePool;
                const playerRating = user ? await fetchPlayerRating(supabase, user.id).catch(() => null) : null;
                const result = await generateCurvedMock(supabase, tpl, {
                    playerRating: playerRating?.rating ?? null,
                    pool: activePool,
                    excludeReservedMockYears: genReserveRecent,
                    isGuest: !user,
                });
                if (result.problems.length === 0) {
                    dialogError =
                        activePool !== "any"
                            ? "No matching unseen problems found for this template. Try broadening the problem pool."
                            : "No matching problems found to generate this mock.";
                    return;
                }
                const timeLimitSeconds = genUnlimited ? null : genMinutes * 60;
                const settings = defaultTimedSetSettings(
                    result.problems.map((p) => p.id),
                    timeLimitSeconds,
                    {
                        allowPause,
                        targetPaceMode: "auto",
                        mockTemplateId: tpl.id,
                    },
                );
                const scoringRule = contestScoringRuleForMockTemplate(tpl.id, result.problems.length);
                const title = customName ?? tpl.label;
                preparedLaunch = {
                    kind: "generated",
                    title,
                    subtitle: `${poolShortLabel(activePool)} · ${genReserveRecent ? "Recent official papers reserved" : "Includes all years"}`,
                    settings,
                    problemCount: result.problems.length,
                    requestedCount: tpl.problemCount,
                    shortfall: result.shortfall,
                    timeLabel: genUnlimited ? "Unlimited" : formatPaceDuration(genMinutes * 60),
                    balanceLabel: summarizeDrawnTopics(result.problems),
                    rulesLabel: `${allowPause ? "Pausing on" : "No pausing"} · Curved order`,
                    scoringNote: scoringRule,
                    curveBars: curveToBarHeights(tpl.curve),
                    curveRangeLabel: curvedTemplateBadge(tpl),
                    canBroadenPool: result.shortfall > 0 && activePool !== "any" && Boolean(user),
                };
                dialogStep = "cover";
                return;
            }

            // Timed set draw (in memory)
            const activePool = overridePool ?? (user || isLocalMode ? setPool : "any");
            if (overridePool) setPool = overridePool;
            const draft = currentDraft;
            if (draft.kind !== "timed") return;
            const drawSettings: PracticeSettings = {
                ...practiceSettingsFromForm(createPracticeSettingsForm(draft.scope)),
                adaptive: false,
                timesReviewed:
                    user || isLocalMode
                        ? activePool === "never"
                            ? [0, 0]
                            : activePool === "any"
                              ? null
                              : [1, MAX_HISTORY_COUNT]
                        : null,
                lastOutcome: user || isLocalMode ? (activePool === "missed" ? "incorrect" : "any") : "any",
                historyOrder: user || isLocalMode ? (activePool === "never" ? "random" : "oldest") : "random",
            };

            let drawnProblems: Array<{ id: number; topic?: string | null }> = [];
            if (isLocalMode) {
                if (!offlineActiveUserId || offlineManifests.length === 0) {
                    dialogError = "Download problems first to create an offline timed set.";
                    return;
                }
                const repository = await offlineRepository();
                const source = createDownloadedTrainerDataSource({
                    repository,
                    manifests: offlineManifests,
                    accountLabel: offlineActiveLabel,
                });
                const batch = await source.drawBatch!(drawSettings, createSession(), setCount);
                drawnProblems = batch
                    .map((r) => r.problem)
                    .filter((p): p is NonNullable<typeof p> => p != null)
                    .map((p) => ({ id: p.id, topic: p.topic }));
            } else if (user) {
                const playerRating = await fetchPlayerRating(supabase, user.id).catch(() => null);
                drawnProblems = await drawProblemSet(supabase, drawSettings, setCount, playerRating?.rating ?? null);
            } else {
                drawnProblems = await drawGuestProblemSet(supabase, drawSettings, setCount);
            }

            if (drawnProblems.length === 0) {
                dialogError = "No matching problems in this scope.";
                return;
            }
            const drawnIds = drawnProblems.map((p) => p.id);
            const shortfall = Math.max(0, setCount - drawnIds.length);
            const settings = defaultTimedSetSettings(drawnIds, setUnlimited ? null : setMinutes * 60, {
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
            });
            const title = customName ?? defaultSetSessionName(drawnIds.length);
            preparedLaunch = {
                kind: "set",
                title,
                subtitle: `${poolShortLabel(activePool)} · Pooled clock`,
                settings,
                problemCount: drawnIds.length,
                requestedCount: setCount,
                shortfall,
                timeLabel: setUnlimited ? "Unlimited" : formatPaceDuration(setMinutes * 60),
                balanceLabel: scopeSummaryLabel(),
                rulesLabel: `${allowPause ? "Pausing on" : "No pausing"} · Plain scoring`,
                scoringNote: null,
                canBroadenPool: shortfall > 0 && activePool !== "any" && Boolean(user || isLocalMode),
            };
            dialogStep = "cover";
        } catch (e) {
            dialogError = (e as Error).message || "Failed to build test";
        } finally {
            building = false;
        }
    }

    /**
     * Step 3 → Step 4 (Single Commitment Point): Persist the session and enter
     * the live exam with the timer starting cleanly at 0:00.
     */
    async function commitBeginExam() {
        if (busy || building || !preparedLaunch) return;
        busy = true;
        dialogError = null;
        try {
            const { title, settings, offlinePackageId } = preparedLaunch;
            if (isLocalMode) {
                if (!offlineActiveUserId) {
                    dialogError = "Offline storage is not ready on this device.";
                    busy = false;
                    return;
                }
                const repository = await offlineRepository();
                const created = await repository.createTestSession(offlineActiveUserId, {
                    name: title,
                    settings,
                    ...(offlinePackageId ? { packageId: offlinePackageId } : {}),
                });
                await goto(resolve(`practice?session=${created.sessionId}`), { replaceState: true });
            } else if (user) {
                const row = await startSession(supabase, user.id, { name: title, settings });
                await goto(resolve(`practice?session=${row.id}`), { replaceState: true });
            } else {
                const repo = await guestPracticeRepository();
                const created = await repo.create({ name: title, settings });
                await goto(resolve(`practice?session=guest:${created.id}`), { replaceState: true });
            }
        } catch (e) {
            dialogError = (e as Error).message || "Failed to start test";
            busy = false;
        }
    }

    function returnToSetup() {
        if (directOfflineCover) {
            closeDraft();
            return;
        }
        dialogError = null;
        dialogStep = "setup";
    }

    async function removeTest(s: PracticeSessionRow) {
        const confirmed = await modal.confirm({
            title: "Delete test record",
            message:
                s.user_id === "guest" || s.id < 0
                    ? "Remove this local test from this browser?"
                    : "Remove this test from your Tests list? Your individual problem submissions stay in your history.",
            confirmLabel: "Delete",
            confirmVariant: "destructive",
        });
        if (!confirmed) return;
        try {
            if (s.id < 0 && offlineActiveUserId) {
                const repository = await offlineRepository();
                await repository.deleteTestSession(offlineActiveUserId, s.id);
                await loadOfflineState();
            } else if (s.user_id === "guest") {
                const repo = await guestPracticeRepository();
                await repo.remove(s.id);
            } else {
                await deleteSession(supabase, s.id);
            }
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

    const modalTitle = $derived.by(() => {
        if (dialogStep === "cover") return "Ready to begin";
        if (dialogMode === "official") return "Configure official paper";
        if (dialogMode === "generated") return "Configure generated mock";
        return "Configure timed set";
    });
</script>

<svelte:head>
    <title>Tests · ProblemCloud</title>
</svelte:head>

<Page.Root width="standard">
    <h1 class="sr-only">Tests</h1>

    {#if loading && sessions.length === 0}
        <div class="space-y-4" role="status" aria-label="Loading tests">
            <div class="grid gap-3 sm:grid-cols-3">
                <Skeleton class="h-28 w-full rounded-xl" />
                <Skeleton class="h-28 w-full rounded-xl" />
                <Skeleton class="h-28 w-full rounded-xl" />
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
            {#if isGuestOnline}
                <div
                    class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-container-lowest px-4 py-3 shadow-xs"
                >
                    <p class="type-caption text-muted-foreground">
                        Taking tests as a guest — results stay saved in this browser. Sign in to sync across devices.
                    </p>
                    <div class="flex items-center gap-2">
                        <Button size="sm" variant="outline" href={resolve("offline")}>Downloads</Button>
                        <Button size="sm" href={resolve("auth/login")}>Sign in</Button>
                    </div>
                </div>
            {:else if isLocalMode}
                <div
                    class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-container-lowest px-4 py-3 shadow-xs"
                >
                    <div class="flex items-center gap-2">
                        <Icon name="download" fontsize={16} class="text-muted-foreground" />
                        <p class="type-caption text-muted-foreground">
                            Offline mode · Using downloaded content{offlineActiveUserId === GUEST_OFFLINE_USER_ID
                                ? " (guest)"
                                : ""}. Completed tests stay local until you sync them.
                        </p>
                    </div>
                    <Button size="sm" variant="outline" href={resolve("offline")}>Manage downloads</Button>
                </div>
            {/if}

            <!-- Unsynced Offline Tests (surfaced while online for signed-in accounts) -->
            {#if Boolean(user) && !isLocalMode && unsyncedOfflineTests.length > 0}
                <Page.Section title="Saved offline · Ready to sync">
                    <div class="flex flex-col gap-2">
                        {#each unsyncedOfflineTests as item (item.record.sessionId)}
                            {const pastScore = $derived(computePastSessionScore(item.record.row))}
                            {const isSyncing = $derived(syncingSessionId === item.record.sessionId)}
                            <div
                                class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary-soft/35 px-4 py-3 shadow-xs"
                            >
                                <a
                                    href={resolve(`practice?session=${item.record.sessionId}`)}
                                    class="min-w-0 flex-1"
                                >
                                    <div class="truncate text-sm font-semibold text-foreground">
                                        {item.record.row.name?.trim() || "Offline test"}
                                    </div>
                                    <p class="type-caption text-muted-foreground tabular-nums">
                                        {pastScore.formatted}
                                        · {formatShortDate(item.record.row.ended_at ?? item.record.row.started_at)}
                                        · Not synced yet
                                    </p>
                                </a>
                                <div class="flex items-center gap-2">
                                    <Button
                                        size="sm"
                                        variant="primary"
                                        disabled={isSyncing}
                                        onclick={() => void syncOfflineTestToAccount(item)}
                                        class="gap-1.5"
                                    >
                                        <Icon
                                            name={isSyncing ? "progress_activity" : "cloud"}
                                            fontsize={15}
                                            class={isSyncing ? "animate-spin" : ""}
                                        />
                                        {isSyncing ? "Syncing…" : "Sync to account"}
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        class="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                                        aria-label="Delete offline test"
                                        onclick={() => void removeOfflineTest(item)}
                                    >
                                        <Icon name="delete" fontsize={16} />
                                    </Button>
                                </div>
                            </div>
                        {/each}
                    </div>
                </Page.Section>
            {/if}

            <!-- Active Tests -->
            {#if activeTests.length > 0}
                <Page.Section title="In progress">
                    <div class="flex flex-col gap-2">
                        {#each activeTests as test (test.id)}
                            {const details = $derived(inProgressDetails(test))}
                            {const kind = $derived(classifyTestSessionKind(test))}
                            <div
                                class="flex items-center gap-2 rounded-xl border border-primary/25 bg-primary-soft/55 px-4 py-3 shadow-xs"
                            >
                                <a
                                    href={testHref(test)}
                                    class="flex min-w-0 flex-1 items-center justify-between gap-3"
                                >
                                    <div class="min-w-0 flex-1">
                                        <div class="flex items-center gap-2">
                                            <span class="truncate text-sm font-semibold text-foreground">
                                                {test.name?.trim() || "Timed test"}
                                            </span>
                                            <span
                                                class="shrink-0 rounded-full border border-border/70 bg-surface-container-lowest/80 px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                                            >
                                                {testSessionKindLabel(kind)}
                                            </span>
                                        </div>
                                        <p class="mt-0.5 type-caption text-muted-foreground tabular-nums">
                                            {details.subtitle}
                                        </p>
                                        {#if details.progressPercent != null}
                                            <div
                                                class="mt-1.5 h-1 w-full max-w-52 overflow-hidden rounded-full bg-border/70"
                                                aria-hidden="true"
                                            >
                                                <div
                                                    class="h-full rounded-full bg-primary transition-[width]"
                                                    style:width="{details.progressPercent}%"
                                                ></div>
                                            </div>
                                        {/if}
                                    </div>
                                    <span
                                        class="inline-flex shrink-0 items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                                    >
                                        Resume
                                        <Icon name="arrow_forward" fontsize={14} />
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

            <!-- Unified Start a Test Hub -->
            <Page.Section title="Start a test">
                <div class="grid gap-3 sm:grid-cols-3">
                    <button
                        type="button"
                        disabled={busy || building}
                        onclick={() => openDialog("official")}
                        class="group flex flex-col gap-3 rounded-xl border border-border bg-surface-container-lowest p-4 text-left shadow-xs transition-[border-color,background-color,box-shadow] duration-150 hover:border-input hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
                    >
                        <div class="flex items-center justify-between gap-2">
                            <span
                                class="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary-soft-foreground"
                            >
                                <Icon name="timer" fontsize={19} />
                            </span>
                            <Icon
                                name="arrow_forward"
                                fontsize={16}
                                class="shrink-0 text-muted-foreground/60 transition-[color,transform] duration-150 group-hover:translate-x-0.5 group-hover:text-foreground"
                            />
                        </div>
                        <div class="min-w-0">
                            <div class="text-sm font-semibold text-foreground">Official Paper</div>
                            <p class="mt-1 type-caption text-muted-foreground">
                                Past contest papers with official timing and scoring.
                            </p>
                        </div>
                    </button>

                    <button
                        type="button"
                        disabled={busy || building || isLocalMode}
                        onclick={() => openDialog("generated")}
                        class="group flex flex-col gap-3 rounded-xl border border-border bg-surface-container-lowest p-4 text-left shadow-xs transition-[border-color,background-color,box-shadow] duration-150 hover:border-input hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-55"
                    >
                        <div class="flex items-center justify-between gap-2">
                            <span
                                class="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-container text-foreground"
                            >
                                <Icon name="auto_awesome" fontsize={19} />
                            </span>
                            {#if isLocalMode}
                                <span
                                    class="rounded-full bg-surface-container px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                                >
                                    Online only
                                </span>
                            {:else}
                                <Icon
                                    name="arrow_forward"
                                    fontsize={16}
                                    class="shrink-0 text-muted-foreground/60 transition-[color,transform] duration-150 group-hover:translate-x-0.5 group-hover:text-foreground"
                                />
                            {/if}
                        </div>
                        <div class="min-w-0">
                            <div class="text-sm font-semibold text-foreground">Generated Mock</div>
                            <p class="mt-1 type-caption text-muted-foreground">
                                {isLocalMode
                                    ? "Requires an online connection."
                                    : "Curved AMC, AIME, or rating-scaled ladder."}
                            </p>
                        </div>
                    </button>

                    <button
                        type="button"
                        disabled={busy || building}
                        onclick={() => openDialog("set")}
                        class="group flex flex-col gap-3 rounded-xl border border-border bg-surface-container-lowest p-4 text-left shadow-xs transition-[border-color,background-color,box-shadow] duration-150 hover:border-input hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
                    >
                        <div class="flex items-center justify-between gap-2">
                            <span
                                class="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-container text-foreground"
                            >
                                <Icon name="schedule" fontsize={19} />
                            </span>
                            <Icon
                                name="arrow_forward"
                                fontsize={16}
                                class="shrink-0 text-muted-foreground/60 transition-[color,transform] duration-150 group-hover:translate-x-0.5 group-hover:text-foreground"
                            />
                        </div>
                        <div class="min-w-0">
                            <div class="text-sm font-semibold text-foreground">Timed Set</div>
                            <p class="mt-1 type-caption text-muted-foreground">
                                Custom problem set by series, range, or topic.
                            </p>
                        </div>
                    </button>
                </div>

                <!-- Structured Quick-Setup Shortcuts (borderless, grid-aligned, zero auto-launches) -->
                {#if !isLocalMode}
                    <div class="flex flex-col gap-2 pt-1">
                        <span class="text-xs font-medium text-muted-foreground">Generated templates</span>
                        <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
                            {#each MOCK_GENERATOR_TEMPLATES as template (template.id)}
                                <button
                                    type="button"
                                    disabled={busy || building}
                                    onclick={() => openGeneratedTemplateDialog(template)}
                                    class="flex flex-col gap-0.5 rounded-lg border border-border/70 bg-surface-container-low/55 px-3 py-2 text-left transition-colors hover:border-input hover:bg-surface-container-lowest disabled:opacity-50"
                                >
                                    <span class="truncate text-xs font-medium text-foreground">
                                        {template.shortLabel}
                                    </span>
                                    <span class="text-[11px] text-muted-foreground tabular-nums">
                                        {template.problemCount}Q · {formatPaceDuration(template.timeLimitMinutes * 60)}
                                    </span>
                                </button>
                            {/each}
                        </div>
                    </div>
                {/if}

                {#if availablePresets.length > 0}
                    <div class="flex flex-col gap-2 pt-1">
                        <span class="text-xs font-medium text-muted-foreground">Timed drills</span>
                        <div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
                            {#each availablePresets as item (item.preset.id)}
                                <button
                                    type="button"
                                    disabled={busy || building}
                                    onclick={() => openPresetDialog(item.preset, item.series)}
                                    class="flex flex-col gap-0.5 rounded-lg border border-border/70 bg-surface-container-low/55 px-3 py-2 text-left transition-colors hover:border-input hover:bg-surface-container-lowest disabled:opacity-50"
                                >
                                    <span class="truncate text-xs font-medium text-foreground">
                                        {item.preset.label}
                                    </span>
                                    <span class="text-[11px] text-muted-foreground tabular-nums">
                                        {item.preset.count}Q · {formatPaceDuration(item.preset.totalMinutes * 60)}
                                    </span>
                                </button>
                            {/each}
                        </div>
                    </div>
                {/if}
            </Page.Section>

            {#if isLocalMode}
                <Page.Section title="Downloaded papers">
                    {#if downloadedTests.length === 0}
                        <div
                            class="flex flex-col gap-3 rounded-xl border border-border bg-surface-container-lowest p-5 shadow-xs"
                        >
                            <p class="type-secondary text-muted-foreground">
                                No tests are downloaded on this device yet. Download an entire paper or problem set
                                while online to take timed tests offline.
                            </p>
                            <div>
                                <Button size="sm" href={resolve("offline")}>Open downloads</Button>
                            </div>
                        </div>
                    {:else}
                        <div class="grid gap-3 sm:grid-cols-2">
                            {#each downloadedTests as paper (paper.testId)}
                                <button
                                    type="button"
                                    disabled={busy || building}
                                    onclick={() => openDownloadedPaperCover(paper)}
                                    class="flex items-center gap-3.5 rounded-xl border border-border bg-surface-container-lowest p-4 text-left shadow-xs transition-[border-color,background-color,box-shadow] duration-150 hover:border-input hover:shadow-sm disabled:opacity-50"
                                >
                                    <span
                                        class="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary-soft-foreground"
                                    >
                                        <Icon name="timer" fontsize={20} />
                                    </span>
                                    <div class="min-w-0 flex-1">
                                        <div class="flex items-center justify-between gap-2">
                                            <span class="truncate text-sm font-semibold text-foreground">
                                                {formatMockTestName(paper.name, paper.year)}
                                            </span>
                                            <span
                                                class={cn(
                                                    "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                                                    paper.isCompletePaper
                                                        ? "bg-correct/15 text-correct"
                                                        : "bg-surface-container text-muted-foreground",
                                                )}
                                            >
                                                {paper.isCompletePaper
                                                    ? `Complete · ${paper.problemCount} Qs`
                                                    : `Partial · ${paper.problemCount} Qs`}
                                            </span>
                                        </div>
                                        <p class="mt-0.5 truncate type-caption text-muted-foreground">
                                            {paper.seriesName ?? "Downloaded test"} · Review rules before starting
                                        </p>
                                    </div>
                                    <Icon name="arrow_forward" fontsize={16} class="shrink-0 text-muted-foreground" />
                                </button>
                            {/each}
                        </div>
                    {/if}
                </Page.Section>
            {/if}

            <!-- Past Results -->
            <Page.Section title="Past results">
                {#snippet actions()}
                    {#if pastTests.length > 0}
                        <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Filter past results">
                            {#each [
                                { id: "all", label: "All", count: pastCounts.all },
                                { id: "official", label: "Official", count: pastCounts.official },
                                { id: "generated", label: "Generated", count: pastCounts.generated },
                                { id: "set", label: "Timed sets", count: pastCounts.set },
                            ] as opt (opt.id)}
                                {#if opt.id === "all" || opt.count > 0}
                                    <button
                                        type="button"
                                        aria-pressed={pastFilter === opt.id}
                                        onclick={() => (pastFilter = opt.id as PastTestFilter)}
                                        class={cn(
                                            "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                                            pastFilter === opt.id
                                                ? "border-foreground bg-foreground text-background"
                                                : "border-border bg-surface-container-lowest text-muted-foreground hover:text-foreground",
                                        )}
                                    >
                                        <span>{opt.label}</span>
                                        <span class="font-mono text-[10px] opacity-75 tabular-nums">{opt.count}</span>
                                    </button>
                                {/if}
                            {/each}
                        </div>
                    {/if}
                {/snippet}

                {#if pastTests.length === 0}
                    <p class="py-3 type-secondary text-muted-foreground">Your finished tests appear here.</p>
                {:else if filteredPastTests.length === 0}
                    <p class="py-3 type-secondary text-muted-foreground">No finished tests in this category yet.</p>
                {:else}
                    <div
                        class="divide-y divide-border/60 overflow-hidden rounded-xl border border-border bg-surface-container-lowest shadow-xs"
                    >
                        {#each filteredPastTests as test (test.id)}
                            {const pastScore = $derived(computePastSessionScore(test))}
                            {const kind = $derived(classifyTestSessionKind(test))}
                            {const timeMeta = $derived(
                                formatPastTimeMeta(test.total_time_ms, sessionTimeLimitSeconds(test)),
                            )}
                            {const offlineEntry = $derived(
                                test.id < 0
                                    ? (localOfflineTests.find((item) => item.record.sessionId === test.id) ?? null)
                                    : null,
                            )}
                            <div class="flex items-center gap-2 px-4 py-3 transition-colors hover:bg-muted/35">
                                <a
                                    href={testHref(test)}
                                    class="flex min-w-0 flex-1 items-center justify-between gap-3"
                                >
                                    <div class="min-w-0">
                                        <div class="flex flex-wrap items-center gap-1.5">
                                            <span class="truncate text-sm font-medium text-foreground">
                                                {test.name?.trim() || "Timed test"}
                                            </span>
                                            <span
                                                class={cn(
                                                    "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                                                    kind === "generated"
                                                        ? "bg-primary-soft/60 text-primary-soft-foreground"
                                                        : "bg-surface-container text-muted-foreground",
                                                )}
                                            >
                                                {testSessionKindLabel(kind)}
                                            </span>
                                            {#if offlineEntry && offlineEntry.userId !== GUEST_OFFLINE_USER_ID}
                                                <span
                                                    class={cn(
                                                        "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                                                        offlineEntry.record.testSyncState === "synced"
                                                            ? "bg-correct/15 text-correct"
                                                            : "bg-surface-container text-muted-foreground",
                                                    )}
                                                >
                                                    {offlineEntry.record.testSyncState === "synced"
                                                        ? "Synced"
                                                        : offlineEntry.record.testSyncState === "queued"
                                                          ? "Syncing"
                                                          : "Offline"}
                                                </span>
                                            {/if}
                                        </div>
                                        <p class="mt-0.5 type-caption text-muted-foreground tabular-nums">
                                            {formatShortDate(test.ended_at ?? test.started_at)}
                                            {#if timeMeta}
                                                · {timeMeta}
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
    title={modalTitle}
    size="md"
    class="flex min-h-0 flex-col"
    overflowVisible={dialogStep === "setup" && dialogMode === "official" && selectedSeriesId === ""}
>
    <div class="flex w-full flex-col gap-3 pb-2">
        {#if dialogError}
            <p class="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
                {dialogError}
            </p>
        {/if}

        {#if dialogStep === "cover" && preparedLaunch}
            <TestCoverSheet
                prepared={preparedLaunch}
                {busy}
                rebuilding={building}
                onBroadenPool={() => void buildAndPreview("any")}
            />
            {#if directOfflineCover}
                <div class="flex items-center justify-between gap-3 border-t border-border/40 pt-3">
                    <span class="text-xs font-medium text-muted-foreground">Allow pausing</span>
                    <Switch
                        bind:checked={
                            () => allowPause,
                            (checked) => toggleDirectOfflinePause(checked)
                        }
                        size="sm"
                    />
                </div>
            {/if}
        {:else}
            <Subtabs
                variant="pill"
                size="sm"
                bind:value={
                    () => dialogMode,
                    (v) => {
                        const next = v as DialogMode;
                        if (next === "generated" && isLocalMode) return;
                        dialogMode = next;
                        dialogError = null;
                    }
                }
            >
                <Subtabs.List
                    class={cn("grid w-full", isLocalMode ? "grid-cols-2" : "grid-cols-3")}
                    aria-label="Test mode"
                >
                    <Subtabs.Trigger value="official">Official</Subtabs.Trigger>
                    {#if !isLocalMode}
                        <Subtabs.Trigger value="generated">Generated</Subtabs.Trigger>
                    {/if}
                    <Subtabs.Trigger value="set">Timed set</Subtabs.Trigger>
                </Subtabs.List>
            </Subtabs>

            {#if dialogMode === "generated"}
                <div class="flex flex-col gap-3 pt-0.5">
                    <div class="flex flex-col gap-1.5">
                        <span class="text-xs font-medium text-muted-foreground">Template</span>
                        <div class="grid grid-cols-2 gap-2">
                            {#each MOCK_GENERATOR_TEMPLATES as tpl (tpl.id)}
                                {const isSelected = $derived(selectedTemplateId === tpl.id)}
                                <button
                                    type="button"
                                    onclick={() => applyGeneratedTemplate(tpl.id)}
                                    class={cn(
                                        "flex flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                                        isSelected
                                            ? "border-primary bg-primary-soft/55 text-foreground"
                                            : "border-border bg-surface-container-lowest text-foreground hover:border-input hover:bg-muted/40",
                                    )}
                                >
                                    <span class="text-xs font-semibold">{tpl.shortLabel}</span>
                                    <span class="text-[11px] text-muted-foreground tabular-nums">
                                        {tpl.problemCount}Q · {formatPaceDuration(tpl.timeLimitMinutes * 60)}
                                    </span>
                                </button>
                            {/each}
                        </div>
                    </div>

                    <!-- Mini Difficulty Curve & Balance Summary -->
                    <div class="rounded-lg border border-border/65 bg-surface-container-low/50 px-3 py-2">
                        <div class="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                            <span class="tabular-nums">{curvedTemplateBadge(selectedTemplate)}</span>
                            <span class="tabular-nums">
                                {summarizeTopicQuotas(selectedTemplate.topicQuotas)}
                            </span>
                        </div>
                        <div class="mt-1.5 flex h-5 items-end gap-0.5" aria-hidden="true">
                            {#each selectedTemplateCurveBars as pct, i (i)}
                                <span class="flex-1 rounded-t-[2px] bg-primary/65" style:height="{pct}%"></span>
                            {/each}
                        </div>
                        {#if selectedTemplateScoringRule}
                            <p class="mt-2 border-t border-border/50 pt-1.5 text-[11px] text-muted-foreground">
                                {selectedTemplateScoringRule}
                            </p>
                        {/if}
                    </div>

                    <section class="flex flex-col gap-2.5 border-t border-border/30 pt-2.5">
                        <div class="flex flex-col gap-1.5">
                            <span class="text-xs font-medium text-muted-foreground">Problem pool</span>
                            <Select
                                options={poolOptions}
                                value={genPool}
                                onchange={(v) => (genPool = v as TestPoolMode)}
                                aria-label="Problem pool"
                            />
                        </div>

                        <div class="flex items-center justify-between gap-3">
                            <span class="text-xs font-medium text-muted-foreground">Unlimited time</span>
                            <Switch bind:checked={genUnlimited} size="sm" />
                        </div>

                        {#if !genUnlimited}
                            <div class="flex flex-col gap-1.5">
                                <div class="flex items-center justify-between gap-2">
                                    <span class="text-xs font-medium text-muted-foreground">Total time</span>
                                    <span class="font-mono text-xs text-foreground/90 tabular-nums">
                                        {formatPaceDuration(genMinutes * 60)}
                                    </span>
                                </div>
                                <RangeSlider
                                    single
                                    bind:singleValue={
                                        () => genMinutes,
                                        (v) => {
                                            genMinutes = v;
                                            genMinutesManual = true;
                                        }
                                    }
                                    min={15}
                                    max={240}
                                    step={5}
                                    showBounds={false}
                                    label="Total mock time"
                                    formatValue={(v) => formatPaceDuration(v * 60)}
                                />
                            </div>
                        {/if}

                        <div class="flex items-center justify-between gap-3">
                            <span class="text-xs font-medium text-muted-foreground">Allow pausing</span>
                            <Switch bind:checked={allowPause} size="sm" />
                        </div>

                        <div class="flex items-center justify-between gap-3">
                            <div class="flex flex-col gap-0.5">
                                <span class="text-xs font-medium text-muted-foreground">
                                    Reserve recent official papers
                                </span>
                                <span class="type-caption text-muted-foreground">
                                    Avoids spoiling the latest official AMC &amp; AIME exams
                                </span>
                            </div>
                            <Switch bind:checked={genReserveRecent} size="sm" />
                        </div>
                    </section>
                </div>
            {:else if dialogMode === "set"}
                <div class="flex flex-col gap-4 pt-1">
                    {#if availablePresets.length > 0}
                        <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            {#each availablePresets as item (item.preset.id)}
                                <button
                                    type="button"
                                    onclick={() => applyTimedSetPreset(item.preset, item.series)}
                                    class="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-surface-container-low px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted"
                                >
                                    <span class="truncate font-medium">{item.preset.label}</span>
                                    <span class="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                                        {item.preset.count}Q · {formatPaceDuration(item.preset.totalMinutes * 60)}
                                    </span>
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
                            showTags={!isLocalMode}
                            {seriesOptions}
                            {supabase}
                            loadSeriesDimensions={isLocalMode ? loadOfflineSeriesDimensions : undefined}
                            loadSeriesNumberLine={isLocalMode ? loadOfflineSeriesNumberLine : undefined}
                            loadSeriesYearSpan={isLocalMode ? loadOfflineSeriesYearSpan : undefined}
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
                                    <span
                                        class="min-w-[2ch] text-right font-mono text-xs text-foreground/90 tabular-nums"
                                    >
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
                                options={poolOptions}
                                value={setPool}
                                onchange={(v) => (setPool = v as TestPoolMode)}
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
                                        <span class="text-xs font-medium text-muted-foreground">
                                            Target per problem
                                        </span>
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
                                Select a series to see clean &amp; attempted papers.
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
                            Progressive round — shared definitions and section context are included and appear
                            automatically as you progress through the paper.
                        </span>
                    </p>
                {:else if selectedTest?.coupling_mode === "bundled"}
                    <p
                        class="flex items-start gap-2 rounded-lg border border-border/60 bg-surface-container-low/70 px-3 py-2 text-xs text-muted-foreground"
                    >
                        <Icon name="route" fontsize={15} class="mt-0.5 shrink-0 text-primary-soft-foreground" />
                        <span>
                            {#if rule?.mode === "per-set-minutes" && !unlimited}
                                Timed relay sets ({timingSummary(rule, unitValue)}) — linked problems stay grouped with
                                your upstream answers shown in context.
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
                        {#if rule.mode !== "total-minutes"}
                            <p class="type-caption text-muted-foreground">
                                {timingSummary(rule, unitValue)}
                            </p>
                        {/if}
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
                            <span class="text-xs font-medium text-muted-foreground">Reveal after each problem</span>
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

            <div class="flex flex-col gap-1.5 border-t border-border/30 pt-3">
                <span class="text-xs font-medium text-muted-foreground">Custom name (optional)</span>
                <Input
                    bind:value={dialogName}
                    placeholder={dialogMode === "official"
                        ? "e.g. 2024 AIME I mock"
                        : dialogMode === "generated"
                          ? `e.g. ${selectedTemplate.label}`
                          : "e.g. Friday timed set"}
                />
            </div>
        {/if}
    </div>

    {#snippet footer()}
        {#if dialogStep === "cover"}
            {#if !directOfflineCover}
                <Button variant="ghost" size="sm" class="mr-auto gap-1" disabled={busy || building} onclick={returnToSetup}>
                    <Icon name="arrow_back" fontsize={14} />
                    Adjust
                </Button>
            {:else}
                <Button variant="ghost" size="sm" class="mr-auto" disabled={busy} onclick={closeDraft}>Cancel</Button>
            {/if}
            {#if !isLocalMode && dialogMode === "official" && selectedTest}
                <Button
                    variant="outline"
                    size="sm"
                    class="gap-1.5"
                    disabled={downloadingPaper || busy}
                    aria-label={downloadingPaper ? "Downloading paper" : "Save offline"}
                    title={downloadingPaper ? "Downloading…" : "Save offline"}
                    onclick={() => void downloadSelectedPaperForOffline()}
                >
                    <Icon
                        name={downloadingPaper ? "progress_activity" : "download"}
                        fontsize={15}
                        class={downloadingPaper ? "animate-spin" : ""}
                    />
                    <span class="hidden sm:inline">{downloadingPaper ? "Downloading…" : "Save offline"}</span>
                </Button>
            {/if}
            <Button size="sm" variant="primary" onclick={() => void commitBeginExam()} disabled={busy || building} class="gap-1.5">
                <Icon
                    name={busy ? "progress_activity" : "play_arrow"}
                    fontsize={15}
                    class={busy ? "animate-spin" : ""}
                />
                {busy ? "Starting…" : "Begin exam"}
            </Button>
        {:else}
            {#if !isLocalMode && dialogMode === "official" && selectedTest}
                <Button
                    variant="outline"
                    size="sm"
                    class="mr-auto gap-1.5"
                    disabled={downloadingPaper || busy || building}
                    aria-label={downloadingPaper ? "Downloading paper" : "Save offline"}
                    title={downloadingPaper ? "Downloading…" : "Save offline"}
                    onclick={() => void downloadSelectedPaperForOffline()}
                >
                    <Icon
                        name={downloadingPaper ? "progress_activity" : "download"}
                        fontsize={15}
                        class={downloadingPaper ? "animate-spin" : ""}
                    />
                    <span class="hidden sm:inline">{downloadingPaper ? "Downloading…" : "Save offline"}</span>
                </Button>
            {/if}
            <Button variant="ghost" size="sm" onclick={closeDraft}>Cancel</Button>
            {#if needsAccount}
                <Button size="sm" variant="primary" href={signInHref} disabled={draftLoading}>Sign in</Button>
            {:else}
                <Button
                    size="sm"
                    variant="primary"
                    onclick={() => void buildAndPreview()}
                    disabled={busy || building || !canProceedSetup}
                    class="gap-1.5"
                >
                    {#if building}
                        <Icon name="progress_activity" fontsize={15} class="animate-spin" />
                        Building…
                    {:else if dialogMode === "official"}
                        Review &amp; begin
                        <Icon name="arrow_forward" fontsize={14} />
                    {:else if dialogMode === "generated"}
                        Build exam
                        <Icon name="arrow_forward" fontsize={14} />
                    {:else}
                        Build set
                        <Icon name="arrow_forward" fontsize={14} />
                    {/if}
                </Button>
            {/if}
        {/if}
    {/snippet}
</Modal>
