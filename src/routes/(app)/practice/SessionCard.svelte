<script lang="ts">
    import type { SupabaseClient } from "@supabase/supabase-js";
    import type { Database } from "#lib/types/database.types.js";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { ProblemReview } from "#lib/components/problem/index.js";
    import { StatusTag } from "#lib/components/status-tag/index.js";
    import type { PracticeSessionRow } from "#lib/sessions.js";
    import { DropdownMenu, type DropdownOption } from "#lib/components/dropdown-menu/index.js";
    import {
        fetchSessionSubmissions,
        reconcileSessionSubmissions,
        reviewEntryFromSubmission,
        type RecentSubmissionRow,
    } from "#lib/progress.js";
    import { fetchProblemsByIds, fetchTestProblems, type PracticeSettings } from "#lib/trainer.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import DownloadOfflineModal from "./DownloadOfflineModal.svelte";

    let {
        session,
        supabase,
        busy = false,
        featured = false,
        onContinue,
        onRename,
        onDelete,
        userId,
    }: {
        session: PracticeSessionRow;
        supabase: SupabaseClient<Database>;
        busy?: boolean;
        featured?: boolean;
        onContinue: () => void;
        onRename: (name: string) => void;
        onDelete: () => void;
        userId: string;
    } = $props();

    const settings = $derived(
        session.settings as Partial<Pick<PracticeSettings, "format" | "testId" | "problemIds">> | null,
    );
    const isTest = $derived(settings?.format === "test");
    const sessionType = $derived(
        settings?.testId != null ? "Mock test" : settings?.problemIds?.length ? "Timed set" : "Test",
    );
    // Self-contained per-card UI state.
    let expanded = $state(false);
    let submissions = $state<RecentSubmissionRow[] | null | undefined>(
        undefined,
    );
    let editing = $state(false);
    let editName = $state("");

    const menuOptions = $derived<DropdownOption[]>([
        ...(!isTest ? [{
            label: "Download for offline",
            icon: "download",
            onclick: () => {
                modal.show(DownloadOfflineModal, { userId, session }, {
                    title: "Download for offline",
                    size: "sm",
                });
            },
        } satisfies DropdownOption] : []),
        {
            label: "Rename",
            icon: "edit",
            onclick: () => beginRename(),
        },
        {
            label: "Delete",
            icon: "delete",
            color: "var(--destructive)",
            onclick: () => onDelete(),
        },
    ]);

    function beginRename() {
        editName = session.name ?? "";
        editing = true;
    }

    function saveRename() {
        editing = false;
        onRename(editName.trim());
    }

    async function toggleExpand() {
        if (expanded) {
            expanded = false;
            return;
        }
        expanded = true;
        if (submissions === undefined) {
            submissions = null; // mark loading
            try {
                const rows = await fetchSessionSubmissions(
                    supabase,
                    session.id,
                );
                const testId = settings?.testId;
                const problemIds = settings?.problemIds;
                if (testId != null) {
                    try {
                        const testProblems = await fetchTestProblems(supabase, testId);
                        submissions = reconcileSessionSubmissions(testProblems, rows);
                    } catch {
                        submissions = rows;
                    }
                } else if (problemIds?.length) {
                    try {
                        const setProblems = await fetchProblemsByIds(supabase, problemIds);
                        submissions = reconcileSessionSubmissions(setProblems, rows);
                    } catch {
                        submissions = rows;
                    }
                } else {
                    submissions = rows;
                }
            } catch {
                submissions = [];
            }
        }
    }

    function accuracy(s: PracticeSessionRow): string {
        return `${Math.round((s.times_correct / s.times_reviewed) * 100)}%`;
    }

    function formatTime(ms: number): string {
        const totalSec = Math.floor(ms / 1000);
        const hrs = Math.floor(totalSec / 3600);
        const mins = Math.floor((totalSec % 3600) / 60);
        const secs = totalSec % 60;
        if (hrs > 0) return `${hrs}h ${mins}m`;
        if (mins > 0) return `${mins}m ${secs}s`;
        return `${secs}s`;
    }

    function formatDate(iso: string): string {
        return new Date(iso).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
            hour: "numeric",
            minute: "2-digit",
        });
    }
</script>

{#snippet activity()}
    {#if session.times_seen === 0}
        <span>No attempts</span>
    {:else}
        <span>{session.times_seen} {session.times_seen === 1 ? "attempt" : "attempts"}</span>
        {#if session.times_reviewed > 0}
            <span aria-hidden="true">·</span>
            <span>{accuracy(session)}<span class="sr-only"> accuracy</span></span>
        {/if}
        <span aria-hidden="true">·</span>
        <span>{formatTime(session.total_time_ms)}</span>
    {/if}
{/snippet}

<div class={featured ? "bg-surface-container-low" : "border-b border-border/60 last:border-b-0"}>
    <!-- Session summary row -->
    {#if editing}
        <div class="flex items-center gap-2 px-4 py-3">
            <!-- svelte-ignore a11y_autofocus -->
            <input
                class="flex-1 min-w-0 rounded-md border border-border/60 bg-surface-container-low px-3 py-1.5 text-sm outline-none focus:border-primary"
                placeholder="Session name"
                bind:value={editName}
                autofocus
                onkeydown={(e) => {
                    if (e.key === "Enter") saveRename();
                    if (e.key === "Escape") editing = false;
                }}
            />
            <Button
                size="sm"
                variant="primary"
                onclick={saveRename}
            >
                Save
            </Button>
            <Button size="sm" variant="ghost" onclick={() => (editing = false)}>
                Cancel
            </Button>
        </div>
    {:else}
        <div class="flex min-h-16 items-center gap-3 px-3 py-3 sm:px-4">
            <Button
                size={featured ? "sm" : "icon-sm"}
                variant={featured ? "primary" : "ghost"}
                disabled={busy}
                onclick={onContinue}
                aria-label={session.status === "active"
                    ? "Continue session"
                    : isTest
                      ? "View test results"
                      : "Resume session"}
                title={session.status === "active"
                    ? "Continue session"
                    : isTest
                      ? "View test results"
                      : "Resume session"}
                class="shrink-0 gap-1.5"
            >
                <Icon
                    name={session.status === "active"
                        ? "play_arrow"
                        : isTest
                          ? "visibility"
                          : "restart_alt"}
                    fontsize={24}
                />
                {#if featured}<span>Continue</span>{/if}
            </Button>

            <button
                type="button"
                onclick={toggleExpand}
                aria-expanded={expanded}
                class="group flex min-w-0 flex-1 cursor-pointer select-none items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span class="truncate text-sm font-medium text-foreground group-hover:underline">
                        {session.name ?? "Untitled session"}
                    </span>
                    <span class="flex flex-wrap items-center gap-x-2 type-caption text-muted-foreground">
                        {#if isTest}
                            <span class="rounded-full bg-surface-container-high px-2 py-0.5 text-foreground">
                                {sessionType}
                            </span>
                        {/if}
                        <time datetime={session.started_at}>{formatDate(session.started_at)}</time>
                    </span>
                </span>
                <span class="hidden shrink-0 items-center gap-1.5 type-caption text-muted-foreground tabular-nums sm:flex">
                    {@render activity()}
                </span>
                <Icon
                    name={expanded ? "expand_less" : "expand_more"}
                    class="shrink-0 text-muted-foreground group-hover:text-foreground"
                    aria-hidden="true"
                />
            </button>

            <DropdownMenu options={menuOptions}>
                <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="More actions"
                    class="shrink-0 cursor-pointer"
                >
                    <Icon name="more_vert" class="size-[1.1em] leading-none" />
                </Button>
            </DropdownMenu>
        </div>
    {/if}

    <!-- Expanded: session submissions -->
    {#if expanded}
        <div
            class="space-y-4 border-t border-border/60 px-4 py-5"
        >
            {#if session.times_seen > 0}
                <div class="flex flex-wrap items-center gap-1.5 type-caption text-muted-foreground tabular-nums sm:hidden">
                    {@render activity()}
                </div>
            {/if}

            {#if submissions === null || submissions === undefined}
                <div
                    class="flex items-center justify-center py-6 gap-2 text-xs text-muted-foreground"
                >
                    <Icon name="progress_activity" class="animate-spin" />
                    Loading submissions...
                </div>
            {:else if submissions.length === 0}
                <p
                    class="text-xs text-muted-foreground italic py-4 text-center"
                >
                    No submissions recorded in this session.
                </p>
            {:else}
                <div class="space-y-2">
                    {#each submissions as sub (sub.id)}
                        {#if sub.problems}
                            <ProblemReview
                                entry={reviewEntryFromSubmission(
                                    sub,
                                    sub.problems,
                                )}
                                autoRevealSolution={false}
                            />
                        {:else}
                            <div
                                class="rounded-lg border border-border/50 bg-surface-container-lowest p-4"
                            >
                                <div
                                    class="flex items-center gap-2 mb-3 text-xs"
                                >
                                    <StatusTag
                                        size="sm"
                                        status={sub.skipped
                                            ? "skipped"
                                            : sub.is_correct === null
                                              ? "ungraded"
                                              : sub.is_correct
                                                ? "correct"
                                                : "incorrect"}
                                    />
                                    {#if sub.flagged}
                                        <Icon
                                            name="flag"
                                            class="text-unsure size-[1.1em]"
                                            fill
                                        />
                                    {/if}
                                </div>
                                <p class="text-xs text-muted-foreground italic">
                                    Problem details could not be loaded.
                                </p>
                            </div>
                        {/if}
                    {/each}
                </div>
            {/if}
        </div>
    {/if}
</div>
