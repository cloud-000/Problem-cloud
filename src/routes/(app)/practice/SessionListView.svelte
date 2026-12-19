<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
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
        onNewCustomSession,
    }: {
        storeState: PracticeStoreState;
        seriesOptions: SeriesOption[];
        onSelectPreset: (presetKey: BuiltInPresetId) => void;
        onSelectSession: (sessionId: string) => void;
        onCustomizePreset: (presetKey: BuiltInPresetId) => void;
        onEditCustomSession: (session: PracticeSessionModel) => void;
        onNewCustomSession: () => void;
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
            const isHere = storeState.activeSessionId === session.id;
            const pos = Math.max(1, session.currentPosition || session.entryCount);
            return `${isHere ? "Here" : "Resume"} · #${pos} of ${session.entryCount}${suffix}`;
        }
        return `${description}${suffix}`;
    }

    function customSessionSubtitle(session: PracticeSessionModel): string {
        const isHere = storeState.activeSessionId === session.id;
        if (session.entryCount > 0) {
            const pos = Math.max(1, session.currentPosition || session.entryCount);
            return `${isHere ? "Here" : "Resume"} · #${pos} of ${session.entryCount}`;
        }
        if (session.goalId != null) return "Goal session";
        return session.isEphemeral ? "Temporary session" : "Saved session";
    }
</script>

<div class="flex flex-col">
    <section class="flex flex-col gap-1" aria-label="Built-in sessions">
        {#each availablePresets as preset (preset.id)}
            {@const existing = findSessionForPreset(storeState.sessions, preset.id)}
            {@const isActive = Boolean(existing && storeState.activeSessionId === existing.id)}
            <div class="flex items-center gap-1">
                <button
                    type="button"
                    onclick={() => onSelectPreset(preset.id)}
                    class={cn(
                        "flex min-h-13 md:min-h-0 min-w-0 flex-1 items-center justify-between gap-3 rounded-xl md:rounded-lg px-3.5 md:px-3 py-3 md:py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                        isActive
                            ? "bg-primary-soft text-primary-soft-foreground"
                            : "text-foreground hover:bg-muted/70",
                    )}
                >
                    <div class="min-w-0 flex-1">
                        <div class="text-[15px] md:text-sm font-medium">{preset.label}</div>
                        <p
                            class={cn(
                                "truncate text-[13px] md:text-xs",
                                isActive
                                    ? "text-primary-soft-foreground/80"
                                    : "text-muted-foreground",
                            )}
                        >
                            {presetSubtitle(preset.id, preset.description)}
                        </p>
                    </div>
                    <Icon
                        name={isActive ? "check" : "chevron_right"}
                        fontsize={16}
                        class={cn(
                            "shrink-0",
                            isActive ? "text-primary-soft-foreground" : "text-muted-foreground",
                        )}
                        aria-hidden="true"
                    />
                </button>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    class="size-9 shrink-0 text-muted-foreground hover:text-foreground"
                    aria-label={`Customize ${preset.label}`}
                    title={`Customize ${preset.label}`}
                    onclick={() => onCustomizePreset(preset.id)}
                >
                    <Icon name="tune" fontsize={16} />
                </Button>
            </div>
        {/each}
    </section>

    <div class="my-3 border-t border-border/60"></div>

    <section class="mb-3 flex flex-col gap-1" aria-label="My sessions">
        <div class="flex items-center justify-between px-2 pb-1">
            <h3 class="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                My sessions
            </h3>
            <button
                type="button"
                onclick={onNewCustomSession}
                aria-label="New session"
                title="New session"
                class="inline-flex min-h-9 md:min-h-0 items-center gap-1 rounded-md px-2.5 md:px-1.5 py-1 md:py-0.5 text-sm md:text-xs font-medium text-primary-soft-foreground transition-colors hover:bg-primary-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            >
                <Icon name="add" fontsize={16} aria-hidden="true" />
                <span>New</span>
            </button>
        </div>
        {#if customSessions.length === 0}
            <p class="px-2 py-1 text-xs text-muted-foreground">
                Create a custom session to keep its own problem list and position.
            </p>
        {:else}
            {#each customSessions as session (session.id)}
                {@const isActive = storeState.activeSessionId === session.id}
                <div class="flex items-center gap-1">
                    <button
                        type="button"
                        onclick={() => onSelectSession(session.id)}
                        class={cn(
                            "flex min-h-13 md:min-h-0 min-w-0 flex-1 items-center justify-between gap-3 rounded-xl md:rounded-lg px-3.5 md:px-3 py-2.5 md:py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                            isActive
                                ? "bg-primary-soft text-primary-soft-foreground"
                                : "text-foreground hover:bg-muted/70",
                        )}
                    >
                        <div class="min-w-0 flex-1">
                            <div class="truncate text-[15px] md:text-sm font-medium">{session.name}</div>
                            <p
                                class={cn(
                                    "truncate text-[13px] md:text-xs",
                                    isActive
                                        ? "text-primary-soft-foreground/80"
                                        : "text-muted-foreground",
                                )}
                            >
                                {customSessionSubtitle(session)}
                            </p>
                        </div>
                        <Icon
                            name={isActive ? "check" : "chevron_right"}
                            fontsize={16}
                            class={cn(
                                "shrink-0",
                                isActive
                                    ? "text-primary-soft-foreground"
                                    : "text-muted-foreground",
                            )}
                            aria-hidden="true"
                        />
                    </button>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        class="size-9 shrink-0 text-muted-foreground hover:text-foreground"
                        aria-label={`Edit ${session.name}`}
                        title="Edit session"
                        onclick={() => onEditCustomSession(session)}
                    >
                        <Icon name="more_horiz" fontsize={16} />
                    </Button>
                </div>
            {/each}
        {/if}
    </section>

    <Button
        variant="outline"
        class="w-full justify-center gap-2 text-primary-soft-foreground border-border hover:bg-primary-soft/60"
        onclick={onNewCustomSession}
    >
        <Icon name="add" fontsize={16} aria-hidden="true" />
        <span>Customize practice</span>
    </Button>
</div>
