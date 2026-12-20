<script lang="ts" module>
    export type SolverPreferencesValue = {
        hideSourceUntilSolved: boolean;
        showTimer: boolean;
        triesPerProblem: number;
    };
</script>

<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import PracticeSheet from "./PracticeSheet.svelte";
    import { Switch } from "#lib/components/toggle/index.js";
    import { cn } from "#lib/utils.js";

    const TRIES_CHOICES = [1, 2, 3, 5] as const;

    let {
        open = $bindable(false),
        anchorEl = null,
        preferences,
        onChange,
    }: {
        open?: boolean;
        anchorEl?: HTMLElement | null;
        preferences: SolverPreferencesValue;
        onChange: (next: SolverPreferencesValue) => void;
    } = $props();
</script>

<PracticeSheet bind:open title="Solver preferences" align="right" {anchorEl} widthPx={372}>
    <div class="flex flex-col divide-y divide-border/50">
        <div class="flex items-start justify-between gap-4 pb-4">
            <div class="flex flex-col gap-0.5">
                <span class="text-[15px] md:text-sm font-medium text-foreground">
                    Hide source until solved
                </span>
                <p class="text-[13px] md:text-xs text-muted-foreground">
                    Attempt problems without seeing the contest or problem number first.
                </p>
            </div>
            <Switch
                size="sm"
                class="mt-0.5"
                checked={preferences.hideSourceUntilSolved}
                aria-label="Hide source until solved"
                onclick={() =>
                    onChange({
                        ...preferences,
                        hideSourceUntilSolved: !preferences.hideSourceUntilSolved,
                    })}
            />
        </div>

        <div class="flex items-start justify-between gap-4 py-4">
            <div class="flex flex-col gap-0.5">
                <span class="text-[15px] md:text-sm font-medium text-foreground">
                    Show elapsed timer
                </span>
                <p class="text-[13px] md:text-xs text-muted-foreground">
                    Display the problem clock in the top bar. Time still pauses when you leave.
                </p>
            </div>
            <Switch
                size="sm"
                class="mt-0.5"
                checked={preferences.showTimer}
                aria-label="Show elapsed timer"
                onclick={() =>
                    onChange({
                        ...preferences,
                        showTimer: !preferences.showTimer,
                    })}
            />
        </div>

        <div class="flex flex-col gap-2.5 pt-4">
            <div class="flex flex-col gap-0.5">
                <span class="text-[15px] md:text-sm font-medium text-foreground">
                    Tries per problem
                </span>
                <p class="text-[13px] md:text-xs text-muted-foreground">
                    How many attempts before a problem finalizes.
                </p>
            </div>
            <div
                class="flex items-center gap-2"
                role="group"
                aria-label="Tries per problem"
            >
                {#each TRIES_CHOICES as n (n)}
                    {const active = $derived(preferences.triesPerProblem === n)}
                    <Button
                        variant={active ? "primary" : "outline"}
                        size="sm"
                        aria-pressed={active}
                        class={cn(
                            "h-10 md:h-8 min-w-11 md:min-w-10 font-mono text-sm md:text-xs tabular-nums",
                            !active && "text-muted-foreground hover:text-foreground",
                        )}
                        onclick={() =>
                            onChange({
                                ...preferences,
                                triesPerProblem: n,
                            })}
                    >
                        {n}
                    </Button>
                {/each}
            </div>
        </div>
    </div>
</PracticeSheet>
