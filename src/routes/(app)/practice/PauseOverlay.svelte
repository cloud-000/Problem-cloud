<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { formatElapsed } from "#lib/utils.js";
    import { fade } from "svelte/transition";

    type Props = {
        timeMs: number;
        isTest?: boolean;
        canEndSession: boolean;
        endingSession: boolean;
        onResume: () => void;
        onOpenSettings: () => void;
        onEndSession: () => void;
    };

    let {
        timeMs,
        isTest = undefined,
        canEndSession,
        endingSession,
        onResume,
        onOpenSettings,
        onEndSession,
    }: Props = $props();

    let testMode = $derived(isTest ?? canEndSession);
</script>

<div
    class="absolute inset-0 z-30 flex items-center justify-center bg-background p-4 select-none"
    transition:fade={{ duration: 150 }}
>
    <section
        class="flex w-full max-w-sm flex-col items-center gap-5 rounded-2xl border border-border/70 bg-surface-container-lowest p-7 text-center shadow-lg"
        aria-label={testMode ? "Test paused" : "Practice paused"}
    >
        <div>
            <h2 class="type-page-title text-foreground">{testMode ? "Test paused" : "Paused"}</h2>
            <p class="mt-2 font-mono text-lg tabular-nums text-muted-foreground">
                {formatElapsed(timeMs)}
            </p>
        </div>

        <Button variant="primary" onclick={onResume} class="min-w-40 gap-2">
            <Icon name="play_arrow" />
            {testMode ? "Resume test" : "Resume practice"}
        </Button>

        <div class="flex items-center justify-center gap-1">
            <Button variant="ghost" size="sm" onclick={onOpenSettings} class="text-muted-foreground">
                <Icon name="tune" />
                {testMode ? "Test info" : "Settings"}
            </Button>
            {#if canEndSession}
                <Button
                    variant="ghost"
                    size="sm"
                    onclick={onEndSession}
                    disabled={endingSession}
                    class="text-destructive"
                >
                    <Icon name={endingSession ? "progress_activity" : "stop"} />
                    {testMode ? "Leave test" : "End session"}
                </Button>
            {/if}
        </div>
    </section>
</div>
