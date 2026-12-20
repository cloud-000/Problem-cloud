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
        isPresetCustomized,
        type PracticeSessionModel,
        type PracticeStoreState,
    } from "#lib/practice/session-model.js";
    import { cn } from "#lib/utils.js";

    let {
        storeState,
        seriesOptions,
        onSelectPreset,
        onSelectSession,
        onCustomizePreset,
        onEditCustomSession,
    }: {
        storeState: PracticeStoreState;
        seriesOptions: SeriesOption[];
        onSelectPreset: (presetKey: BuiltInPresetId) => void;
        onSelectSession: (sessionId: string) => void;
        onCustomizePreset: (presetKey: BuiltInPresetId) => void;
        onEditCustomSession: (session: PracticeSessionModel) => void;
    } = $props();

    let availablePresets = $derived(
        PRACTICE_PRESETS.filter(
            (p) => buildPresetSettings(p.id, seriesOptions) !== null,
        ),
    );

    let customSessions = $derived(
        storeState.sessions.filter((s) => s.status === "active" && !s.presetKey),
    );

    function presetSubtitle(
        presetKey: BuiltInPresetId,
        description: string,
    ): string {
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

    function customSessionSubtitle(session: PracticeSessionModel): string {
        if (session.entryCount > 0) {
            const pos = Math.max(1, session.currentPosition || session.entryCount);
            return `#${pos} of ${session.entryCount}`;
        }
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
            isActive
                ? "bg-primary-soft text-primary-soft-foreground"
                : "text-foreground hover:bg-muted/70",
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
                        isActive
                            ? "text-primary-soft-foreground/80"
                            : "text-muted-foreground",
                    )}
                >
                    {subtitle}
                </p>
            </div>
            {#if isActive}
                <Icon
                    name="check"
                    fontsize={16}
                    class="shrink-0 text-primary-soft-foreground"
                    aria-hidden="true"
                />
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
    <section class="flex flex-col gap-1" aria-label="Presets">
        <h3 class="px-2 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            Presets
        </h3>
        {#each availablePresets as preset (preset.id)}
            {const existing = $derived(findSessionForPreset(storeState.sessions, preset.id))}
            {const isActive = $derived(Boolean(existing && storeState.activeSessionId === existing.id))}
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
        <h3 class="px-2 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            My sessions
        </h3>
        {#if customSessions.length === 0}
            <p class="px-2 py-1 text-xs text-muted-foreground">
                Create a custom session to keep its own problem list and position.
            </p>
        {:else}
            {#each customSessions as session (session.id)}
                {const isActive = $derived(storeState.activeSessionId === session.id)}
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
