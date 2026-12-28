<script lang="ts">
    import { resolve } from "$app/paths";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Subtabs } from "#lib/components/subtabs/index.js";
    import {
        sourceLinkIcon,
        sourceLinkShortLabel,
        type Filters as FilterValues,
        type Level,
        type SourceLink,
    } from "#lib/library.js";
    import { practiceLaunchHref } from "#lib/practice-launch.js";
    import { cn } from "#lib/utils.js";

    const TABS: { value: Level; label: string }[] = [
        { value: "problems", label: "Problems" },
        { value: "tests", label: "Tests" },
        { value: "series", label: "Series" },
    ];

    let {
        tab,
        filters,
        searchValue,
        wideDesktop,
        desktopSidebarOpen,
        mobileFiltersOpen,
        activeFilterCount,
        isLocalOffline,
        canPractice,
        seriesName,
        testName,
        testSourceLinks = [],
        mockSeriesId,
        onSelectTab,
        onToggleFilters,
        onSearchInput,
        onResetSearch,
        onLaunchPractice,
        onExitTestScope,
    }: {
        tab: Level;
        filters: FilterValues;
        searchValue: string;
        wideDesktop: boolean;
        desktopSidebarOpen: boolean;
        mobileFiltersOpen: boolean;
        activeFilterCount: number;
        isLocalOffline: boolean;
        canPractice: boolean;
        seriesName: string;
        testName: string;
        testSourceLinks?: readonly SourceLink[];
        mockSeriesId: number | null;
        onSelectTab: (next: Level) => void;
        onToggleFilters: () => void;
        onSearchInput: (event: Event) => void;
        onResetSearch: () => void;
        onLaunchPractice: () => void;
        onExitTestScope: () => void;
    } = $props();

    const searchPlaceholder = $derived(
        tab === "problems"
            ? "Search statements, contests (2023 AMC 10A #15), or IDs"
            : `Search ${tab} by name or ID`,
    );
</script>

<div
    class="sticky top-0 z-20 -mx-4 border-b border-border/70 bg-background/95 px-4 pt-3 pb-2.5 backdrop-blur-md sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8"
>
    <div class="flex flex-wrap items-center gap-2.5">
        <button
            type="button"
            aria-haspopup={wideDesktop ? undefined : "dialog"}
            aria-expanded={wideDesktop ? desktopSidebarOpen : mobileFiltersOpen}
            aria-controls="library-filters"
            title={wideDesktop
                ? desktopSidebarOpen
                    ? "Collapse filters"
                    : "Show filters"
                : "Open filters"}
            onclick={onToggleFilters}
            class={cn(
                "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 md:h-9",
                (wideDesktop && desktopSidebarOpen) || activeFilterCount > 0
                    ? "border-border bg-surface-container text-foreground"
                    : "border-border/80 bg-transparent text-muted-foreground hover:bg-surface-container-low hover:text-foreground",
            )}
        >
            <Icon name="tune" fontsize={16} />
            <span>Filters</span>
            {#if activeFilterCount > 0}
                <span
                    class="rounded-full bg-primary-soft px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-primary-soft-foreground tabular-nums"
                >
                    {activeFilterCount}
                </span>
            {/if}
        </button>

        <Subtabs variant="pill" size="sm" inline value={tab} onchange={(v) => onSelectTab(v as Level)}>
            <Subtabs.List aria-label="Library sections" class="h-10 md:h-9">
                {#each TABS as item (item.value)}
                    <Subtabs.Trigger value={item.value} class="h-full min-h-0 py-0 md:min-h-0">
                        {item.label}
                    </Subtabs.Trigger>
                {/each}
            </Subtabs.List>
        </Subtabs>

        <label class="relative min-w-[14rem] flex-1">
            <span class="sr-only">Search Library</span>
            <Icon
                name="search"
                fontsize={18}
                class="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-muted-foreground"
            />
            <Input
                value={searchValue}
                oninput={onSearchInput}
                placeholder={searchPlaceholder}
                class="h-10 md:h-9 pl-9 pr-9 md:pl-9 md:pr-9 text-sm"
            />
            {#if searchValue}
                <button
                    type="button"
                    class="absolute top-1/2 right-2 z-10 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                    aria-label="Reset search"
                    onclick={onResetSearch}
                >
                    <Icon name="close" fontsize={15} />
                </button>
            {/if}
        </label>

        {#if tab === "problems" && !isLocalOffline}
            <Button
                type="button"
                variant="primary"
                size="sm"
                class="h-10 shrink-0 gap-1.5 px-3.5 text-xs md:h-9"
                disabled={!canPractice}
                onclick={onLaunchPractice}
            >
                <Icon name="play_arrow" fontsize={16} />
                <span class="hidden sm:inline">Practice set</span>
                <span class="sm:hidden">Practice</span>
            </Button>
        {/if}
    </div>

    {#if filters.testId != null}
        <div class="mt-2 flex items-center justify-between gap-2 border-t border-border/60 pt-2">
            <div class="flex min-w-0 items-center gap-1.5 type-caption">
                {#if filters.seriesId != null}
                    <button
                        type="button"
                        class="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
                        onclick={onExitTestScope}
                    >
                        {seriesName}
                    </button>
                    <span class="text-border" aria-hidden="true">/</span>
                {/if}
                <span class="truncate font-semibold text-foreground">{testName}</span>
            </div>
            <div class="flex shrink-0 flex-wrap items-center justify-end gap-1">
                {#if !isLocalOffline && testSourceLinks.length > 0}
                    {#each testSourceLinks as link (link.url)}
                        <Button
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            variant="ghost"
                            size="xs"
                            class="h-7 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                            aria-label={`Open ${testName} — ${link.label}`}
                            title={link.label}
                        >
                            <Icon name={sourceLinkIcon(link.kind)} fontsize={14} />
                            <span class="hidden md:inline">{sourceLinkShortLabel(link)}</span>
                        </Button>
                    {/each}
                {/if}
                {#if !isLocalOffline && mockSeriesId != null}
                    <Button
                        href={practiceLaunchHref(
                            {
                                kind: "mock-test",
                                testId: filters.testId,
                                seriesId: mockSeriesId,
                            },
                            resolve("tests"),
                        )}
                        variant="outline"
                        size="xs"
                        class="h-7 gap-1 px-2 text-xs"
                    >
                        <Icon name="play_arrow" fontsize={14} />
                        Mock test
                    </Button>
                {/if}
                <Button
                    variant="ghost"
                    size="icon-xs"
                    class="size-7 text-muted-foreground hover:text-foreground"
                    aria-label={`Exit ${testName}`}
                    title={`Exit ${testName}`}
                    onclick={onExitTestScope}
                >
                    <Icon name="close" fontsize={15} />
                </Button>
            </div>
        </div>
    {/if}
</div>
