<script lang="ts">
    import { Icon } from "#lib/components/icon/index.js";
    import {
        PRACTICE_PRESETS,
        buildPresetSettings,
        type BuiltInPresetId,
        type SeriesOption,
    } from "#lib/practice/presets.js";
    import {
        findSessionForPreset,
        type PracticeSessionModel,
        type PracticeStoreState,
    } from "#lib/practice/session-model.js";
    import { cn } from "#lib/utils.js";
    import { formatSessionCountBadge, presetShortLabel, summarizeSessionScope } from "./session-meta";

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
        onRemoveCustomSession,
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
        onRemoveCustomSession?: (session: PracticeSessionModel) => void;
    } = $props();

    const visiblePresetIds = new Set<BuiltInPresetId>(PRACTICE_PRESETS.map((p) => p.id));

    let availablePresets = $derived(PRACTICE_PRESETS.filter((p) => buildPresetSettings(p.id, seriesOptions) !== null));

    let customSessions = $derived(
        storeState.sessions.filter((s) => s.status === "active" && (!s.presetKey || !visiblePresetIds.has(s.presetKey))),
    );
</script>

{#snippet sessionRow({
    title,
    subtitle = null,
    temporary = false,
    count = null,
    isActive,
    settingsLabel,
    removeLabel = null,
    onSelect,
    onSettings,
    onRemove = null,
}: {
    title: string;
    subtitle?: string | null;
    temporary?: boolean;
    count?: string | null;
    isActive: boolean;
    settingsLabel: string;
    removeLabel?: string | null;
    onSelect: () => void;
    onSettings: () => void;
    onRemove?: (() => void) | null;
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
            class="flex min-h-10 md:min-h-0 min-w-0 flex-1 items-center justify-between gap-2 rounded-lg py-2 md:py-1.5 pl-2.5 pr-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40"
        >
            <div class="min-w-0 flex-1">
                <div class="flex min-w-0 items-center gap-1.5">
                    <span class="truncate text-sm font-medium">{title}</span>
                    {#if temporary}
                        <span
                            class={cn(
                                "shrink-0 text-[11px] font-normal",
                                isActive ? "text-primary-soft-foreground/70" : "text-muted-foreground/70",
                            )}
                        >
                            Temp
                        </span>
                    {/if}
                </div>
                {#if subtitle}
                    <p
                        class={cn(
                            "truncate text-xs",
                            isActive ? "text-primary-soft-foreground/75" : "text-muted-foreground/85",
                        )}
                    >
                        {subtitle}
                    </p>
                {/if}
            </div>

            {#if isActive}
                <Icon name="check" fontsize={15} class="shrink-0 text-primary-soft-foreground" aria-hidden="true" />
            {:else if count}
                <span class="shrink-0 text-[11px] text-muted-foreground/65 tabular-nums group-hover:hidden">
                    {count}
                </span>
            {/if}
        </button>

        <div class="mr-1 flex shrink-0 items-center gap-0.5">
            {#if onRemove && removeLabel}
                <button
                    type="button"
                    onclick={onRemove}
                    aria-label={removeLabel}
                    title={removeLabel}
                    class={cn(
                        "inline-flex md:hidden md:group-hover:inline-flex md:group-focus-within:inline-flex size-8 md:size-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                        isActive
                            ? "text-primary-soft-foreground/65 hover:bg-destructive/15 hover:text-destructive"
                            : "text-muted-foreground/60 hover:bg-destructive/10 hover:text-destructive",
                    )}
                >
                    <Icon name="delete" fontsize={15} />
                </button>
            {/if}

            <button
                type="button"
                onclick={onSettings}
                aria-label={settingsLabel}
                title={settingsLabel}
                class={cn(
                    "inline-flex size-8 md:size-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                    isActive
                        ? "text-primary-soft-foreground/75 hover:bg-primary/15 hover:text-primary-soft-foreground"
                        : "text-muted-foreground/45 group-hover:text-muted-foreground hover:bg-background/70 hover:text-foreground focus-visible:text-foreground",
                )}
            >
                <Icon name="tune" fontsize={15} />
            </button>
        </div>
    </div>
{/snippet}

<div class="flex flex-col">
    {#if showReview && onStartReviewQueue}
        <section class="flex flex-col" aria-label="Review">
            <button
                type="button"
                onclick={onStartReviewQueue}
                aria-current={reviewActive ? "true" : undefined}
                class={cn(
                    "flex min-h-10 md:min-h-0 w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40",
                    reviewActive
                        ? "bg-primary-soft text-primary-soft-foreground"
                        : "text-foreground hover:bg-muted/70",
                )}
            >
                <div class="flex min-w-0 items-center gap-2">
                    <Icon
                        name="replay"
                        fontsize={16}
                        class={cn(
                            "shrink-0",
                            reviewActive ? "text-primary-soft-foreground" : "text-muted-foreground",
                        )}
                        aria-hidden="true"
                    />
                    <span class="truncate text-sm font-medium">Review</span>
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
                            "shrink-0 text-[11px]",
                            reviewActive ? "text-primary-soft-foreground/80" : "text-muted-foreground/75",
                        )}
                    >
                        Caught up
                    </span>
                {/if}
            </button>
        </section>

        <div class="my-2.5 border-t border-border/50"></div>
    {/if}

    <section class="flex flex-col gap-0.5" aria-label="Presets">
        <h3 class="px-2.5 pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground/80 uppercase">Presets</h3>
        {#each availablePresets as preset (preset.id)}
            {const existing = $derived(findSessionForPreset(storeState.sessions, preset.id))}
            {const isActive = $derived(!reviewActive && Boolean(existing && storeState.activeSessionId === existing.id))}
            {@render sessionRow({
                title: preset.label,
                subtitle: presetShortLabel(preset.id, preset.description),
                count: existing ? formatSessionCountBadge(existing) : null,
                isActive,
                settingsLabel: `Configure ${preset.label}`,
                onSelect: () => onSelectPreset(preset.id),
                onSettings: () => onCustomizePreset(preset.id),
            })}
        {/each}
    </section>

    <div class="my-2.5 border-t border-border/50"></div>

    <section class="flex flex-col gap-0.5" aria-label="My sessions">
        <h3 class="px-2.5 pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground/80 uppercase">
            My sessions
        </h3>
        {#if customSessions.length === 0}
            <p class="px-2.5 py-1 text-xs text-muted-foreground/80">No custom sessions yet.</p>
        {:else}
            {#each customSessions as session (session.id)}
                {const isActive = $derived(!reviewActive && storeState.activeSessionId === session.id)}
                {@render sessionRow({
                    title: session.name,
                    subtitle: summarizeSessionScope(session, seriesOptions),
                    temporary: session.isEphemeral,
                    count: formatSessionCountBadge(session),
                    isActive,
                    settingsLabel: `Edit ${session.name}`,
                    removeLabel: onRemoveCustomSession ? `Remove ${session.name}` : null,
                    onSelect: () => onSelectSession(session.id),
                    onSettings: () => onEditCustomSession(session),
                    onRemove: onRemoveCustomSession ? () => onRemoveCustomSession(session) : null,
                })}
            {/each}
        {/if}
    </section>
</div>
