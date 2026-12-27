<script lang="ts">
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import type { Database } from "#lib/types/database.types.js";
    import type { GeneralFeedbackType } from "#lib/admin.js";
    import { cn } from "#lib/utils.js";
    import type { SupabaseClient, User } from "@supabase/supabase-js";

    let {
        supabase,
        user,
    }: {
        supabase: SupabaseClient<Database>;
        user: User;
    } = $props();

    const categories: {
        value: GeneralFeedbackType;
        label: string;
        icon: string;
        description: string;
    }[] = [
        {
            value: "bug_report",
            label: "Bug",
            icon: "bug_report",
            description: "Something is broken or behaving unexpectedly.",
        },
        {
            value: "feature_suggestion",
            label: "Feature",
            icon: "lightbulb",
            description: "An idea or improvement you'd like to see.",
        },
        {
            value: "general",
            label: "General",
            icon: "chat",
            description: "Any other comment or feedback.",
        },
    ];

    let category = $state<GeneralFeedbackType>("bug_report");
    let message = $state("");
    let submitting = $state(false);

    async function handleSubmit(e: SubmitEvent) {
        e.preventDefault();
        if (submitting) return;
        if (!message.trim()) {
            toasts.error("Please write a message before submitting.");
            return;
        }
        submitting = true;
        try {
            const { error } = await supabase.from("user_submitted_feedback").insert({
                user_id: user.id,
                type: category,
                message: message.trim(),
                problem_id: null,
            });
            if (error) {
                toasts.error("Couldn't submit — please try again.");
                return;
            }
            toasts.success("Thanks — your feedback has been sent.");
            modal.close();
        } catch {
            toasts.error("Couldn't submit — please try again.");
        } finally {
            submitting = false;
        }
    }

    let activeCategory = $derived(categories.find((c) => c.value === category) ?? categories[0]);
</script>

<form onsubmit={handleSubmit} class="space-y-4">
    <fieldset class="space-y-2">
        <legend class="mb-1.5 type-caption text-muted-foreground"> Category </legend>
        <div class="grid grid-cols-3 gap-2">
            {#each categories as option (option.value)}
                {const isActive = $derived(category === option.value)}
                <button
                    type="button"
                    aria-pressed={isActive}
                    onclick={() => (category = option.value)}
                    class={cn(
                        "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border p-3 text-sm font-medium shadow-xs transition-colors outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/30",
                        isActive
                            ? "border-primary bg-primary-soft font-semibold text-primary-soft-foreground"
                            : "border-border bg-surface-container-lowest text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                    )}
                >
                    <Icon name={option.icon} fontsize="1.25rem" fill={isActive} />
                    {option.label}
                </button>
            {/each}
        </div>
        <p class="type-caption text-muted-foreground">
            {activeCategory.description}
        </p>
    </fieldset>

    <div class="space-y-1.5">
        <label for="feedback-message" class="block type-caption text-muted-foreground"> Message </label>
        <textarea
            id="feedback-message"
            bind:value={message}
            rows={5}
            disabled={submitting}
            placeholder="Describe it in as much detail as you like…"
            class="w-full resize-y rounded-md border border-input bg-surface-container-lowest px-3 py-2 text-base shadow-xs transition-[color,border-color,box-shadow] duration-150 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50 md:text-[length:var(--density-text-sm,0.875rem)]"
        ></textarea>
    </div>

    <div class="flex justify-end gap-2 border-t border-border/60 pt-4">
        <Button type="button" variant="outline" onclick={() => modal.close()}>Cancel</Button>
        <Button type="submit" disabled={!message.trim() || submitting}>
            {#if submitting}
                <Icon name="progress_activity" class="animate-spin" fontsize="16px" />
                Sending…
            {:else}
                <Icon name="send" fontsize="16px" />
                Send feedback
            {/if}
        </Button>
    </div>
</form>
