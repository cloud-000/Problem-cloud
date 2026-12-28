<script lang="ts" module>
    import { cn, type WithElementRef } from "#lib/utils.js";
    import type { HTMLAttributes } from "svelte/elements";
    import type { Snippet } from "svelte";
    import { type SelectOption, type NormalizedSelectOption } from "./select.js";

    type ButtonSelectProps = WithElementRef<
        Omit<HTMLAttributes<HTMLButtonElement>, "onchange" | "value">,
        HTMLButtonElement
    > & {
        /** Show a search field inside the dropdown. */
        searchable?: boolean;
        searchPlaceholder?: string;
        triggerContent?: Snippet<[NormalizedSelectOption]>;
    };

    type InlineSelectProps = Pick<
        HTMLAttributes<HTMLInputElement>,
        "id" | "aria-label" | "aria-labelledby" | "aria-describedby"
    > & {
        /** Use the field itself to filter options. */
        searchable: "inline";
        ref?: never;
        searchPlaceholder?: never;
        triggerContent?: never;
    };

    export type SelectProps = (ButtonSelectProps | InlineSelectProps) & {
        class?: string;
        "data-slot"?: string;
        /** Optional form field name for inline/search inputs. */
        name?: string;
        /** Bindable selected value */
        value?: string;
        /** List of options */
        options?: SelectOption[];
        /** Placeholder text when nothing is selected */
        placeholder?: string;
        /** Disable the dropdown */
        disabled?: boolean;
        /** Screen reader validation state */
        "aria-invalid"?: boolean | "true" | "false" | null;
        /** Callback when value changes */
        onchange?: (value: string) => void;
        /** Custom snippet for rendering list options */
        optionItem?: Snippet<[NormalizedSelectOption, { active: boolean; selected: boolean }]>;
    };

    export { type SelectOption, type NormalizedSelectOption, type SelectSection } from "./select.js";
</script>

<script lang="ts">
    import { coerceOptions, filterOptions, groupOptions } from "./select.js";
    import { shouldCloseOnFocusOut } from "../combobox/combobox.js";
    import { Icon } from "#lib/components/icon/index.js";

    let {
        ref = $bindable(null),
        class: className,
        id,
        name,
        value = $bindable(),
        options = [],
        placeholder = "Select an option...",
        disabled = false,
        "aria-invalid": ariaInvalid = null,
        "aria-label": ariaLabel,
        "aria-labelledby": ariaLabelledby,
        "aria-describedby": ariaDescribedby,
        "data-slot": dataSlot = "select",
        searchable = false,
        searchPlaceholder = "Search...",
        onchange,
        triggerContent,
        optionItem,
        ...restProps
    }: SelectProps = $props();

    // --- ARIA unique ids ---
    const uid = $props.id();
    const listboxId = `${uid}-listbox`;
    const searchInputId = `${uid}-search`;
    const inlineInputId = $derived(id ?? `${uid}-input`);
    const inlineInputName = $derived(name ?? `${uid}-input`);
    const itemId = (i: number) => `${uid}-item-${i}`;

    // --- state ---
    let open = $state(false);
    let activeIndex = $state(-1);
    let optionEls: HTMLLIElement[] = $state([]);
    let containerEl = $state<HTMLDivElement | null>(null);
    let query = $state<string | null>(null);
    let searchEl = $state<HTMLInputElement | null>(null);
    // Pointer is down on the listbox. Not reactive — only event handlers read it.
    let listPointer = false;

    function handleWindowClick(e: MouseEvent) {
        if (!open) return;
        const target = e.target as HTMLElement;
        if (containerEl && !containerEl.contains(target)) {
            open = false;
        }
    }

    // --- derived option model ---
    const allOptions = $derived(coerceOptions(options));
    const inlineSearch = $derived(searchable === "inline");
    // The visible list is what keyboard nav, ids, and activeIndex all address, so a
    // filtered-out option can never be reached by an arrow key or committed by Enter.
    const visibleOptions = $derived(searchable ? filterOptions(allOptions, query ?? "") : allOptions);
    const hasVisibleOptions = $derived(visibleOptions.length > 0);
    const sections = $derived(groupOptions(visibleOptions));
    // Resolved against every option, not just the visible ones: the trigger must keep
    // showing the current selection while a query filters it out of the list.
    const selectedOption = $derived(allOptions.find((o) => o.value === value));
    const selectedIndex = $derived(visibleOptions.findIndex((o) => o.value === value));

    // Closing resets the query so the next open starts from the full list. Kept apart
    // from the sync effect below, which reads the query it would otherwise write.
    $effect(() => {
        if (!open) {
            activeIndex = -1;
            query = null;
        }
    });

    // Keep activeIndex synced when the dropdown opens, and re-anchor it whenever the
    // query narrows the list — an index into the old list would point at the wrong row.
    $effect(() => {
        if (open) {
            activeIndex = selectedIndex !== -1 ? selectedIndex : firstSelectable();
        }
    });

    // The search field is the point of opening a searchable dropdown; focus it so the
    // user can type immediately rather than having to click into it.
    $effect(() => {
        if (open && searchable === true) searchEl?.focus();
    });

    // Automatically scroll highlighted option into view
    $effect(() => {
        if (open && activeIndex >= 0 && optionEls[activeIndex]) {
            optionEls[activeIndex].scrollIntoView({ block: "nearest" });
        }
    });

    function firstSelectable(): number {
        return visibleOptions.findIndex((o) => !o.disabled);
    }

    function nextSelectable(current: number, dir: 1 | -1): number {
        const n = visibleOptions.length;
        if (n === 0) return -1;

        let start = current === -1 ? (dir === 1 ? -1 : n) : current;
        let i = (start + dir + n) % n;

        // Loop at most once around the list to find a selectable option
        for (let step = 0; step < n; step++) {
            if (!visibleOptions[i].disabled) return i;
            i = (i + dir + n) % n;
        }

        return current;
    }

    function commitOption(option: NormalizedSelectOption) {
        if (option.disabled) return;
        value = option.value;
        open = false;
        onchange?.(option.value);
        (inlineSearch ? searchEl : ref)?.focus();
    }

    function toggleOpen() {
        if (disabled) return;
        open = !open;
    }

    function commitActive() {
        if (activeIndex >= 0 && activeIndex < visibleOptions.length) {
            commitOption(visibleOptions[activeIndex]);
        }
    }

    /** Navigation shared by the trigger and the search field. */
    function handleNavKeydown(e: KeyboardEvent): boolean {
        switch (e.key) {
            case "ArrowDown":
                e.preventDefault();
                if (!open) open = true;
                else activeIndex = nextSelectable(activeIndex, 1);
                return true;
            case "ArrowUp":
                e.preventDefault();
                if (!open) open = true;
                else activeIndex = nextSelectable(activeIndex, -1);
                return true;
            case "Enter":
                e.preventDefault();
                if (!open) open = true;
                else commitActive();
                return true;
            case "Escape":
                if (!inlineSearch || open) e.preventDefault();
                if (open) {
                    if (inlineSearch) e.stopPropagation();
                    open = false;
                    if (!inlineSearch) ref?.focus();
                }
                return true;
            case "Tab":
                open = false;
                return true;
        }
        return false;
    }

    function handleKeydown(e: KeyboardEvent) {
        if (disabled) return;
        if (handleNavKeydown(e)) return;
        // Space toggles/commits from the trigger only. In the search field it is an
        // ordinary character, and swallowing it would make multi-word queries impossible.
        if (e.key === " ") {
            e.preventDefault();
            if (!open) open = true;
            else commitActive();
        }
    }

    function handleSearchKeydown(e: KeyboardEvent) {
        if (disabled || e.isComposing) return;
        handleNavKeydown(e);
    }

    function handleFocusOut(e: FocusEvent) {
        if (!shouldCloseOnFocusOut(e.relatedTarget, containerEl, listPointer)) {
            return;
        }
        open = false;
    }

    function beginListPointer() {
        listPointer = true;
    }

    function endListPointer() {
        // pointerup runs before click (and sometimes before a delayed blur).
        // Drop the flag on the next frame so the in-flight tap can still commit.
        requestAnimationFrame(() => {
            listPointer = false;
        });
    }

    const fieldClass =
        "border-input bg-surface-container-lowest text-foreground focus:border-ring focus:ring-ring/30 aria-invalid:ring-destructive/20 aria-invalid:border-destructive h-11 md:h-[var(--density-control-h,2.25rem)] w-full rounded-md border px-3 md:px-2.5 py-1.5 md:py-1 text-base md:text-[length:var(--density-text-sm,0.875rem)] shadow-xs transition-[color,border-color,box-shadow] duration-150 focus:ring-3 aria-expanded:border-ring aria-expanded:ring-3 aria-expanded:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 outline-none";
</script>

<svelte:window onclick={handleWindowClick} onpointerup={endListPointer} onpointercancel={endListPointer} />

<!-- Outer container that captures focusout to close the dropdown -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div bind:this={containerEl} class={cn("relative w-full min-w-0", className)} onfocusout={handleFocusOut}>
    {#if inlineSearch}
        <input
            bind:this={searchEl}
            id={inlineInputId}
            name={inlineInputName}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls={open && hasVisibleOptions ? listboxId : undefined}
            aria-owns={open && hasVisibleOptions ? listboxId : undefined}
            aria-haspopup="listbox"
            aria-autocomplete="list"
            aria-activedescendant={open && hasVisibleOptions && activeIndex >= 0 ? itemId(activeIndex) : undefined}
            aria-invalid={ariaInvalid}
            {disabled}
            {placeholder}
            autocomplete="off"
            spellcheck={false}
            data-slot={dataSlot}
            class={cn(fieldClass, "pr-9 placeholder:text-muted-foreground")}
            value={query ?? selectedOption?.label ?? ""}
            onfocus={() => searchEl?.select()}
            onclick={() => {
                if (!open) {
                    open = true;
                    searchEl?.select();
                }
            }}
            oninput={(e) => {
                query = e.currentTarget.value;
                open = true;
            }}
            onkeydown={handleSearchKeydown}
            aria-label={ariaLabel ?? (!ariaLabelledby && !id ? placeholder : undefined)}
            aria-labelledby={ariaLabelledby}
            aria-describedby={ariaDescribedby}
        />
        <Icon
            fontsize={20}
            name="keyboard_arrow_down"
            aria-hidden="true"
            class={cn(
                "pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground transition-transform duration-200",
                open && "rotate-180",
            )}
        />
    {:else}
        <button
            bind:this={ref}
            {id}
            {name}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-controls={open && hasVisibleOptions ? listboxId : undefined}
            aria-owns={open && hasVisibleOptions ? listboxId : undefined}
            aria-haspopup="listbox"
            aria-activedescendant={open && hasVisibleOptions && activeIndex >= 0 ? itemId(activeIndex) : undefined}
            aria-invalid={ariaInvalid}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledby}
            aria-describedby={ariaDescribedby}
            {disabled}
            data-slot={dataSlot}
            class={cn(fieldClass, "flex cursor-pointer select-none items-center justify-between text-left")}
            onkeydown={handleKeydown}
            onclick={toggleOpen}
            {...restProps}
        >
            {#if selectedOption}
                {#if triggerContent}
                    {@render triggerContent(selectedOption)}
                {:else}
                    <span class="truncate pr-2">{selectedOption.label}</span>
                {/if}
            {:else}
                <span class="text-muted-foreground truncate pr-2">{placeholder}</span>
            {/if}

            <Icon
                fontsize={20}
                class={cn(
                    "transition-transform duration-200 text-muted-foreground origin-center shrink-0",
                    open && "rotate-180",
                )}
                name="keyboard_arrow_down"
            />
        </button>
    {/if}

    {#snippet optionRow(option: NormalizedSelectOption, index: number)}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
            bind:this={optionEls[index]}
            id={itemId(index)}
            role="option"
            aria-selected={value === option.value}
            aria-disabled={option.disabled ? true : undefined}
            data-active={activeIndex === index ? "" : undefined}
            data-selected={value === option.value ? "" : undefined}
            class={cn(
                "flex min-h-11 md:min-h-[var(--density-control-sm-h,2.25rem)] items-center justify-between gap-2 rounded-md px-3 md:px-2.5 py-2 md:py-1.5 text-[15px] md:text-[length:var(--density-text-sm,0.875rem)] transition-colors",
                option.disabled
                    ? "text-muted-foreground opacity-50 cursor-not-allowed"
                    : "cursor-pointer hover:bg-surface-container/70 data-active:bg-surface-container-high data-active:text-foreground data-selected:bg-surface-container/50",
            )}
            onpointerdown={(e) => {
                // Keep mouse focus on the trigger/search.
                // Leave touch/pen pointerdown free to scroll.
                if (e.pointerType === "mouse") {
                    e.preventDefault();
                }
            }}
            onmousedown={(e) => {
                // Touch compatibility mousedown can arrive
                // after listPointer expires. Keep focus here
                // so blur cannot unmount the option before click.
                e.preventDefault();
            }}
            onclick={(e) => {
                e.preventDefault();
                if (!option.disabled) commitOption(option);
            }}
        >
            {#if optionItem}
                {@render optionItem(option, {
                    active: activeIndex === index,
                    selected: value === option.value,
                })}
            {:else}
                <span class={["truncate", { "font-medium": value === option.value }]}>{option.label}</span>
                {#if value === option.value}
                    <Icon class="h-4 w-4 shrink-0 text-muted-foreground" name="check" />
                {/if}
            {/if}
        </li>
    {/snippet}

    {#if open && (allOptions.length > 0 || searchable)}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <div
            data-slot="select-popover"
            class="absolute top-full right-0 left-0 z-90 mt-1.5 overflow-hidden rounded-xl border border-border bg-surface-container-lowest shadow-xl"
            onclick={(e) => {
                // Prevent an enclosing <label> from synthesizing a click on the trigger
                // button (which would immediately re-open the popover after selection).
                if (!(e.target instanceof HTMLInputElement)) {
                    e.preventDefault();
                }
            }}
        >
            {#if searchable === true}
                <div class="px-3 pt-2.5 pb-1">
                    <div
                        class="flex items-center gap-2 border-b border-border/70 pb-2 transition-colors focus-within:border-b-ring"
                    >
                        <Icon name="search" fontsize={16} aria-hidden="true" class="shrink-0 text-muted-foreground" />
                        <input
                            bind:this={searchEl}
                            bind:value={query}
                            id={searchInputId}
                            name={searchInputId}
                            type="text"
                            role="searchbox"
                            autocomplete="off"
                            spellcheck={false}
                            aria-label={searchPlaceholder}
                            aria-controls={hasVisibleOptions ? listboxId : undefined}
                            aria-owns={hasVisibleOptions ? listboxId : undefined}
                            aria-activedescendant={hasVisibleOptions && activeIndex >= 0
                                ? itemId(activeIndex)
                                : undefined}
                            placeholder={searchPlaceholder}
                            class="w-full min-w-0 border-0 bg-transparent p-0 text-base md:text-sm text-foreground outline-none focus:ring-0 placeholder:text-muted-foreground"
                            onkeydown={handleSearchKeydown}
                        />
                    </div>
                </div>
            {/if}

            {#if hasVisibleOptions}
                <ul
                    id={listboxId}
                    role="listbox"
                    tabindex={-1}
                    class="max-h-64 space-y-0.5 overflow-y-auto px-1.5 py-1.5 outline-none touch-manipulation"
                    onpointerdown={beginListPointer}
                >
                    {#each sections as section, sectionIdx (section.label ?? "")}
                        {#if section.label}
                            <li role="presentation">
                                <ul role="group" aria-labelledby={`${uid}-group-${sectionIdx}`} class="space-y-0.5">
                                    <li
                                        id={`${uid}-group-${sectionIdx}`}
                                        role="presentation"
                                        class="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase"
                                    >
                                        {section.label}
                                    </li>
                                    {#each section.options as { option, index } (option.value)}
                                        {@render optionRow(option, index)}
                                    {/each}
                                </ul>
                            </li>
                        {:else}
                            {#each section.options as { option, index } (option.value)}
                                {@render optionRow(option, index)}
                            {/each}
                        {/if}
                    {/each}
                </ul>
            {:else}
                <div role="status" class="px-2.5 py-3 text-center text-sm text-muted-foreground">No matches</div>
            {/if}
        </div>
    {/if}
</div>
