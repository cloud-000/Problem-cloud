<script lang="ts">
    import type { PageData } from "./$types";
    import LazyLoadError from "#lib/components/LazyLoadError.svelte";
    import * as Page from "#lib/components/page/index.js";
    import { Subtabs } from "#lib/components/subtabs/index.js";
    import ProblemReports from "./problem-reports.svelte";

    let { data }: { data: PageData } = $props();
    let { supabase, user, profile } = $derived(data);

    let activeTab = $state("problem-reports");
    let tabRetry = $state(0);
    let isHighAdmin = $derived((profile?.admin_rank ?? 0) >= 10);
</script>

<svelte:head>
    <title>Admin tools · ProblemCloud</title>
</svelte:head>

<Page.Root width="unbounded" class="gap-8">
    <Page.Header title="Admin tools" description="Review community input, manage accounts, and maintain rating data." />

    <Subtabs bind:value={activeTab} variant="line">
        <Page.Toolbar class="border-b border-border">
            <Subtabs.List>
                <Subtabs.Trigger value="problem-reports">Problem reports</Subtabs.Trigger>
                <Subtabs.Trigger value="user-feedback">Feedback</Subtabs.Trigger>
                <Subtabs.Trigger value="users">Users</Subtabs.Trigger>
                <Subtabs.Trigger value="announcements">Announcements</Subtabs.Trigger>
                {#if isHighAdmin}
                    <Subtabs.Trigger value="ai-coach">AI Coach</Subtabs.Trigger>
                {/if}
                <Subtabs.Trigger value="settings">Ratings</Subtabs.Trigger>
            </Subtabs.List>
        </Page.Toolbar>

        <Subtabs.Content value="problem-reports">
            <ProblemReports {supabase} />
        </Subtabs.Content>

        <Subtabs.Content value="user-feedback">
            {#if activeTab === "user-feedback"}
                {#key tabRetry}
                    {#await import("./user-feedback.svelte") then { default: UserFeedback }}
                        <UserFeedback {supabase} />
                    {:catch}
                        <LazyLoadError title="Couldn't load feedback" onRetry={() => (tabRetry += 1)} />
                    {/await}
                {/key}
            {/if}
        </Subtabs.Content>

        <Subtabs.Content value="users">
            {#if activeTab === "users"}
                {#key tabRetry}
                    {#await import("./user-list.svelte") then { default: UserList }}
                        <UserList {supabase} {profile} />
                    {:catch}
                        <LazyLoadError title="Couldn't load users" onRetry={() => (tabRetry += 1)} />
                    {/await}
                {/key}
            {/if}
        </Subtabs.Content>

        <Subtabs.Content value="announcements">
            {#if activeTab === "announcements"}
                {#key tabRetry}
                    {#await import("./announcements.svelte") then { default: Announcements }}
                        <Announcements {supabase} {user} />
                    {:catch}
                        <LazyLoadError title="Couldn't load announcements" onRetry={() => (tabRetry += 1)} />
                    {/await}
                {/key}
            {/if}
        </Subtabs.Content>

        {#if isHighAdmin}
            <Subtabs.Content value="ai-coach">
                {#if activeTab === "ai-coach"}
                    {#key tabRetry}
                        {#await import("./ai-coach-admin.svelte") then { default: AiCoachAdmin }}
                            <AiCoachAdmin {supabase} {profile} />
                        {:catch}
                            <LazyLoadError title="Couldn't load AI Coach admin" onRetry={() => (tabRetry += 1)} />
                        {/await}
                    {/key}
                {/if}
            </Subtabs.Content>
        {/if}

        <Subtabs.Content value="settings">
            {#if activeTab === "settings"}
                {#key tabRetry}
                    {#await import("./ratings-admin.svelte") then { default: RatingsAdmin }}
                        <RatingsAdmin {supabase} />
                    {:catch}
                        <LazyLoadError title="Couldn't load ratings tools" onRetry={() => (tabRetry += 1)} />
                    {/await}
                {/key}
            {/if}
        </Subtabs.Content>
    </Subtabs>
</Page.Root>
