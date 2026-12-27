<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import { topicLabel } from "#lib/library.js";
    import { tagLabel } from "#lib/tags.js";
    import {
        PRACTICE_PRESETS,
        buildPresetSettings,
        type BuiltInPresetId,
        type SeriesOption,
    } from "#lib/practice/presets.js";
    import {
        findSessionForPreset,
        isPresetCustomized,
        type PracticeSessionModel,
        type PracticeStoreState,
    } from "#lib/practice/session-model.js";
    import { cn } from "#lib/utils.js";

    let {
        storeState,
        seriesOptions,
        showReview = false,
        reviewDueCount = 0,
        reviewActive = false,
        onStartReviewQueue,
        onSelectPreset,
        onSelectSession,
        onCustomizePreset,
        onEditCustomSession,
    }: {
        storeState: PracticeStoreState;
        seriesOptions: SeriesOption[];
        showReview?: boolean;
        reviewDueCount?: number;
        reviewActive?: boolean;
        onStartReviewQueue?: () => void;
        onSelectPreset: (presetKey: BuiltInPresetId) => void;
        onSelectSession: (sessionId: string) => void;
        onCustomizePreset: (presetKey: BuiltInPresetId) => void;
        onEditCustomSession: (session: PracticeSessionModel) => void;
    } = $props();

    const visiblePresetIds = new Set<BuiltInPresetId>(PRACTICE_PRESETS.map((p) => p.id));

    let availablePresets = $derived(PRACTICE_PRESETS.filter((p) => buildPresetSettings(p.id, seriesOptions) !== null));

    let customSessions = $derived(
        storeState.sessions.filter((s) => s.status === "active" && (!s.presetKey || !visiblePresetIds.has(s.presetKey))),
    );

    function presetSubtitle(presetKey: BuiltInPresetId, description: string): string {
        const session = findSessionForPreset(storeState.sessions, presetKey);
        if (!session) return description;
        const customized = isPresetCustomized(session, seriesOptions);
        const suffix = customized ? " · Customized" : "";
        if (session.entryCount > 0) {
            const pos = Math.max(1, session.currentPosition || session.entryCount);
            return `#${pos} of ${session.entryCount}${suffix}`;
        }
        return `${description}${suffix}`;
    }

    function sessionScopeSummary(session: PracticeSessionModel): string | null {
        const parts: string[] = [];
        const tags = session.settings.tags ?? [];
        if (tags.length > 0) {
            const preview = tags.slice(0, 2).map((slug) => tagLabel(slug));
            parts.push(tags.length > 2 ? `${preview.join(", ")} +${tags.length - 2}` : preview.join(", "));
        } else if (session.settings.topic.length > 0) {
            const preview = session.settings.topic.slice(0, 2).map((code) => topicLabel(code) ?? code);
            parts.push(
                session.settings.topic.length > 2
                    ? `${preview.join(", ")} +${session.settings.topic.length - 2}`
                    : preview.join(", "),
            );
        }
        return parts.length > 0 ? parts.join(" · ") : null;
    }

    function customSessionSubtitle(session: PracticeSessionModel): string {
        const scope = sessionScopeSummary(session);
        if (session.entryCount > 0) {
            const pos = Math.max(1, session.currentPosition || session.entryCount);
            return scope ? `#${pos} of ${session.entryCount} · ${scope}` : `#${pos} of ${session.entryCount}`;
        }
        if (scope) return scope;
        if (session.goalId != null) return "Goal session";
        return session.isEphemeral ? "Temporary session" : "Saved session";
    }
</script>

{#snippet sessionRow({
    title,
    subtitle,
    isActive,
    settingsLabel,
    onSelect,
    onSettings,
}: {
    title: string;
    subtitle: string;
    isActive: boolean;
    settingsLabel: string;
    onSelect: () => void;
    onSettings: () => void;
})}
    <div
        class={cn(
            "group flex items-center rounded-lg transition-colors",
            isActive ? "bg-primary-soft text-primary-soft-foreground" : "text-foreground hover:bg-muted/70",
        )}
    >
        <button
            type="button"
            onclick={onSelect}
            aria-current={isActive ? "true" : undefined}
            class="flex min-h-12 md:min-h-0 min-w-0 flex-1 items-center justify-between gap-2.5 rounded-lg py-2.5 md:py-2 pl-3 pr-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40"
        >
            <div class="min-w-0 flex-1">
                <div class="truncate text-[15px] md:text-sm font-medium">{title}</div>
                <p
                    class={cn(
                        "truncate text-[13px] md:text-xs tabular-nums",
                        isActive ? "text-primary-soft-foreground/80" : "text-muted-foreground",
                    )}
                >
                    {subtitle}
                </p>
            </div>
            {#if isActive}
                <Icon name="check" fontsize={16} class="shrink-0 text-primary-soft-foreground" aria-hidden="true" />
            {/if}
        </button>

        <button
            type="button"
            onclick={onSettings}
            aria-label={settingsLabel}
            title={settingsLabel}
            class={cn(
                "mr-1.5 inline-flex size-9 md:size-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                isActive
                    ? "text-primary-soft-foreground/75 hover:bg-primary/15 hover:text-primary-soft-foreground"
                    : "text-muted-foreground/60 group-hover:text-muted-foreground hover:bg-background/70 hover:text-foreground focus-visible:text-foreground",
            )}
        >
            <Icon name="tune" fontsize={16} />
        </button>
    </div>
{/snippet}

<div class="flex flex-col">
    {#if showReview && onStartReviewQueue}
        <section class="flex flex-col gap-1" aria-label="Review">
            <button
                type="button"
                onclick={onStartReviewQueue}
                aria-current={reviewActive ? "true" : undefined}
                class={cn(
                    "flex min-h-12 md:min-h-0 w-full items-center justify-between gap-2.5 rounded-lg px-3 py-2.5 md:py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40",
                    reviewActive
                        ? "bg-primary-soft text-primary-soft-foreground"
                        : "text-foreground hover:bg-muted/70",
                )}
            >
                <div class="flex min-w-0 flex-1 items-center gap-2.5">
                    <Icon
                        name="replay"
                        fontsize={17}
                        class={cn(
                            "shrink-0",
                            reviewActive ? "text-primary-soft-foreground" : "text-muted-foreground",
                        )}
                        aria-hidden="true"
                    />
                    <div class="min-w-0 flex-1">
                        <div class="truncate text-[15px] md:text-sm font-medium">Review</div>
                        <p
                            class={cn(
                                "truncate text-[13px] md:text-xs",
                                reviewActive ? "text-primary-soft-foreground/80" : "text-muted-foreground",
                            )}
                        >
                            Blind re-solve queue
                        </p>
                    </div>
                </div>
                {#if reviewDueCount > 0}
                    <span
                        class={cn(
                            "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums",
                            reviewActive
                                ? "bg-background/60 text-primary-soft-foreground"
                                : "bg-primary-soft text-primary-soft-foreground",
                        )}
                    >
                        {reviewDueCount} due
                    </span>
                {:else}
                    <span
                        class={cn(
                            "shrink-0 text-[11px] font-medium",
                            reviewActive ? "text-primary-soft-foreground/80" : "text-muted-foreground",
                        )}
                    >
                        All caught up
                    </span>
                {/if}
            </button>
        </section>

        <div class="my-3 border-t border-border/60"></div>
    {/if}

    <section class="flex flex-col gap-1" aria-label="Presets">
        <h3 class="px-2 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">Presets</h3>
        {#each availablePresets as preset (preset.id)}
            {const existing = $derived(findSessionForPreset(storeState.sessions, preset.id))}
            {const isActive = $derived(!reviewActive && Boolean(existing && storeState.activeSessionId === existing.id))}
            {@render sessionRow({
                title: preset.label,
                subtitle: presetSubtitle(preset.id, preset.description),
                isActive,
                settingsLabel: `Configure ${preset.label}`,
                onSelect: () => onSelectPreset(preset.id),
                onSettings: () => onCustomizePreset(preset.id),
            })}
        {/each}
    </section>

    <div class="my-3 border-t border-border/60"></div>

    <section class="flex flex-col gap-1" aria-label="My sessions">
        <h3 class="px-2 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">My sessions</h3>
        {#if customSessions.length === 0}
            <p class="px-2 py-1 text-xs text-muted-foreground">
                Create a custom session to keep its own problem list and position.
            </p>
        {:else}
            {#each customSessions as session (session.id)}
                {const isActive = $derived(!reviewActive && storeState.activeSessionId === session.id)}
                {@render sessionRow({
                    title: session.name,
                    subtitle: customSessionSubtitle(session),
                    isActive,
                    settingsLabel: `Edit ${session.name}`,
                    onSelect: () => onSelectSession(session.id),
                    onSettings: () => onEditCustomSession(session),
                })}
            {/each}
        {/if}
    </section>
</div>
