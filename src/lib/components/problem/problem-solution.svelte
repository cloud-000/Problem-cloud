<script lang="ts">
    import { MathStatement } from "#lib/components/math-statement/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Button } from "#lib/components/button/index.js";
    import {
        DropdownMenu,
        type DropdownOption,
    } from "#lib/components/dropdown-menu/index.js";
    import { slide } from "svelte/transition";
    import { untrack } from "svelte";
    import { cn } from "#lib/utils.js";
    import { partitionProblemSolutions } from "./problem-solutions";
    import {
        loadSelectedSolutionIndex,
        saveSelectedSolutionIndex,
        type ProblemSolutionKey,
    } from "./solution-selection";
    import {
        fetchVideoMetadata,
        formatVideoSubtitle,
        formatVideoTitle,
        getCachedVideoMetadata,
        type VideoMetadata,
    } from "./video-metadata";

    type Props = {
        /** The problem's `official_solutions`; the panel self-hides when empty. */
        solutions?: string[] | null;
        /**
         * Stable identifier (e.g. `problem.id`) used to remember the selected
         * solution index across Hide/See toggles, Coach switches, and navigation.
         */
        problemId?: ProblemSolutionKey;
        /**
         * Initial expanded state. Pass `true` on an incorrect answer so the work
         * is shown immediately; correct/ungraded outcomes leave it collapsed.
         * Read once at mount — callers key the panel per problem so it re-seeds.
         */
        defaultOpen?: boolean;
        /** Hide the built-in collapsible "Solution(s)" toggle header when controlled externally. */
        hideHeader?: boolean;
        class?: string;
    };

    let {
        solutions = null,
        problemId = null,
        defaultOpen = false,
        hideHeader = false,
        class: className,
    }: Props = $props();

    // Video links share the source column with written solutions, but are a
    // separate resource rather than another numbered solution.
    let partitioned = $derived(partitionProblemSolutions(solutions));
    let items = $derived(partitioned.written);
    let videoLinks = $derived(partitioned.videoLinks);
    let count = $derived(items.length);
    let totalCount = $derived(count + videoLinks.length);

    // One-time seed: the panel mounts fresh per problem (callers key it), so the
    // initial-value read is deliberate, not a stale-closure bug. Reading the
    // persisted selection synchronously avoids a 1-frame flash from Solution 1.
    let expanded = $state(untrack(() => defaultOpen));
    let selected = $state(
        untrack(() => loadSelectedSolutionIndex(problemId, items.length)),
    );
    let lastProblemId = untrack(() => problemId);
    let videoMetadata = $state<Record<string, VideoMetadata | null>>(
        untrack(() => {
            const initial: Record<string, VideoMetadata | null> = {};
            for (const link of videoLinks) {
                const cached = getCachedVideoMetadata(link);
                if (cached !== undefined) initial[link] = cached;
            }
            return initial;
        }),
    );

    let isExpanded = $derived(hideHeader || expanded);

    function selectSolution(index: number) {
        selected = index;
        saveSelectedSolutionIndex(problemId, index);
    }

    $effect(() => {
        if (problemId !== lastProblemId) {
            lastProblemId = problemId;
            selected = loadSelectedSolutionIndex(problemId, count);
            return;
        }
        if (count > 0 && selected >= count) {
            selected = 0;
        }
    });

    $effect(() => {
        if (!isExpanded) return;

        for (const link of videoLinks) {
            if (link in videoMetadata) continue;
            const cached = getCachedVideoMetadata(link);
            if (cached !== undefined) {
                videoMetadata = { ...videoMetadata, [link]: cached };
                continue;
            }
            fetchVideoMetadata(link).then((meta) => {
                videoMetadata = { ...videoMetadata, [link]: meta };
            });
        }
    });

    // Above this count the numbered pills would crowd the header, so the switcher
    // collapses to a compact dropdown instead.
    const PILL_LIMIT = 4;
    let useDropdown = $derived(count > PILL_LIMIT);

    const toggleIconCls =
        "shrink-0 !text-[1em] leading-none transition-transform duration-200";

    let dropdownOptions = $derived<DropdownOption[]>(
        items.map((_, i) => ({
            label: `Solution ${i + 1}`,
            icon: i === selected ? "check" : null,
            onclick: () => selectSolution(i),
        })),
    );
</script>

{#if totalCount > 0}
    <div class={cn("mx-auto w-full max-w-4xl shrink-0", className)}>
        {#if !hideHeader}
            <button
                type="button"
                class="flex w-full select-none items-center gap-1.5 border-t border-border/60 pt-3 text-left text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
                aria-expanded={expanded}
                onclick={() => (expanded = !expanded)}
            >
                <Icon
                    name="expand_more"
                    opticalSize={20}
                    class={cn(toggleIconCls, expanded && "rotate-180")}
                />
                <span>{totalCount > 1 ? "Solutions" : "Solution"}</span>
            </button>
        {/if}

        {#if isExpanded}
            <div transition:slide={{ duration: hideHeader ? 0 : 180 }} class={cn(!hideHeader && "pt-2")}>
                {#if count > 1}
                    <div class="mb-2 flex items-center gap-1">
                        {#if useDropdown}
                            <DropdownMenu options={dropdownOptions}>
                                <span
                                    class="inline-flex select-none items-center gap-1 rounded-md border border-border/60 bg-surface-container-low px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-surface-container"
                                >
                                    Solution {selected + 1}
                                    <Icon
                                        name="expand_more"
                                        class="size-[1.05em] text-muted-foreground"
                                    />
                                </span>
                            </DropdownMenu>
                        {:else}
                            {#each items as _, i (i)}
                                <button
                                    type="button"
                                    onclick={() => selectSolution(i)}
                                    aria-label={`Solution ${i + 1}`}
                                    aria-pressed={selected === i}
                                    class={cn(
                                        "size-9 md:size-8 select-none rounded-md text-sm md:text-xs font-semibold tabular-nums transition-colors",
                                        selected === i
                                            ? "bg-primary-soft text-primary-soft-foreground"
                                            : "text-muted-foreground hover:bg-muted hover:text-foreground",
                                    )}
                                >
                                    {i + 1}
                                </button>
                            {/each}
                        {/if}
                    </div>
                {/if}

                {#if count > 0}
                    <div class="[overflow-anchor:none]">
                        <MathStatement
                            text={items[selected] ?? ""}
                            class="text-left font-serif text-base leading-relaxed text-foreground md:text-lg"
                        />
                    </div>
                {/if}

                {#if videoLinks.length > 0}
                    <section
                        class={cn(
                            count > 0 && "mt-5 border-t border-border/50 pt-4",
                        )}
                    >
                        <h3 class="text-sm font-semibold text-foreground">
                            {videoLinks.length > 1
                                ? "Video solutions"
                                : "Video solution"}
                        </h3>
                        <ul class="mt-2 flex flex-col gap-1.5">
                            {#each videoLinks as link, i (link)}
                                <li>
                                    <Button
                                        href={link}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        variant="outline"
                                        title={videoMetadata[link]?.title ?? link}
                                        class="group h-auto w-full min-w-0 justify-start gap-3 bg-surface-container-lowest px-3 py-2.5 text-left shadow-xs hover:border-input hover:bg-surface-container-low hover:text-foreground"
                                    >
                                        <Icon
                                            name="play_circle"
                                            fill
                                            class="shrink-0 text-[1.35em] text-destructive"
                                        />
                                        <span class="flex min-w-0 flex-1 flex-col">
                                            <span class="line-clamp-2 text-sm font-medium text-foreground">
                                                {formatVideoTitle(
                                                    link,
                                                    i,
                                                    videoLinks.length,
                                                    videoMetadata[link],
                                                )}
                                            </span>
                                            <span
                                                class="truncate text-xs font-normal text-muted-foreground"
                                            >
                                                {formatVideoSubtitle(
                                                    link,
                                                    videoMetadata[link],
                                                )}
                                            </span>
                                        </span>
                                        <Icon
                                            name="open_in_new"
                                            class="ml-auto shrink-0 text-[1em] text-foreground/70 transition-colors group-hover:text-foreground"
                                        />
                                    </Button>
                                </li>
                            {/each}
                        </ul>
                    </section>
                {/if}
            </div>
        {/if}
    </div>
{/if}
