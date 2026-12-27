<script lang="ts" module>
    export interface CoachLauncherProps {
        class?: string;
    }
</script>

<script lang="ts">
    import { MediaQuery } from "svelte/reactivity";
    import { page } from "$app/state";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { cn } from "#lib/utils.js";
    import { deviceDetails } from "#lib/mobile.svelte.js";
    import { coachShell, shouldHideCoachLauncher } from "#lib/state/coach-shell.svelte.js";
    import { shell } from "#lib/state/shell.svelte.js";
    import { utilityPanel } from "#lib/state/utility-panel.svelte.js";

    let { class: className }: CoachLauncherProps = $props();
    const portraitQuery = new MediaQuery("(orientation: portrait)", false);
    const mobilePortraitQuery = new MediaQuery("(max-width: 767px) and (orientation: portrait)", false);
    let blocked = $derived(coachShell.initialized && coachShell.connectionBlocked);
    let hiddenForRoute = $derived(shouldHideCoachLauncher(page.url.pathname, Boolean(page.data.user)));
    let visible = $derived(
        coachShell.enabled && shell.coachLauncherVisible && !hiddenForRoute && utilityPanel.activeView === null,
    );
    let clearMobileNav = $derived(
        shell.mobileNavVisible &&
            ((deviceDetails.isMobile && portraitQuery.current) || mobilePortraitQuery.current),
    );
</script>

{#if visible}
    <Button
        variant="primary"
        size="icon-lg"
        data-mobile-nav={shell.mobileNavVisible ? "true" : undefined}
        class={cn(
            "coach-fab fixed right-4 z-[15] size-12 rounded-full shadow-xl transition-transform active:scale-95",
            clearMobileNav ? "bottom-[calc(var(--mobile-nav-height)+1rem)]" : "bottom-4",
            className,
        )}
        onclick={(event: MouseEvent) => coachShell.toggleCoach(event.currentTarget as HTMLElement)}
        onpointerdown={(event: PointerEvent) => event.stopPropagation()}
        aria-label="Open Coach"
        title="Open Coach · Ctrl/Cmd+J"
    >
        <Icon name="auto_awesome" fontsize={20} fill />
        {#if blocked}
            <span
                class="absolute right-1 top-1 size-2.5 rounded-full border-2 border-background bg-destructive"
                aria-label="Coach needs attention"
            ></span>
        {/if}
    </Button>
{/if}

<style>
    /* Share the navigation's total height, including standalone clearance. */
    @media (max-width: 767px) and (orientation: portrait) {
        :global(.coach-fab[data-mobile-nav="true"]) {
            bottom: calc(var(--mobile-nav-height) + 1rem);
        }
    }
</style>
