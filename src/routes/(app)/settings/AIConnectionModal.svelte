<script lang="ts">
    import { untrack } from "svelte";
    import { Button } from "#lib/components/button/index.js";
    import { Icon } from "#lib/components/icon/index.js";
    import { Input } from "#lib/components/input/index.js";
    import { Select } from "#lib/components/select/index.js";
    import { AI_PRESET_IDS, presetFor } from "#lib/ai/presets.js";
    import type { AIPresetId } from "#lib/ai/types.js";
    import { aiCredentials } from "#lib/state/ai-credentials.svelte.js";
    import { coach } from "#lib/state/coach.svelte.js";
    import { modal } from "#lib/state/modal.svelte.js";
    import { toasts } from "#lib/state/toast.svelte.js";
    import { testConnection } from "./test-connection";

    let { existingId, onSaved }: { existingId?: string; onSaved?: (id: string) => void } = $props();

    // modal.show() mounts a fresh instance per open, so the edited connection is a
    // one-time snapshot: the form owns its fields from here and must not be clobbered
    // by later store writes.
    const existing = untrack(() => (existingId ? aiCredentials.get(existingId) : undefined));

    let preset = $state<AIPresetId>(existing?.preset ?? "openai");
    let label = $state(existing?.label ?? presetFor("openai").label);
    let baseURL = $state(existing?.baseURL ?? presetFor("openai").baseURL);
    // Left blank when editing: the stored key is never written back into the DOM, so a
    // blank field means "keep the existing key" rather than "clear it".
    let apiKey = $state("");
    let testing = $state(false);
    let testStatus = $state<"idle" | "ok" | "fail">("idle");

    let activePreset = $derived(presetFor(preset));
    let isCustom = $derived(preset === "custom");
    let keyRequired = $derived(activePreset.requiresKey && !existing);
    let baseURLError = $derived.by<string | null>(() => {
        const trimmed = baseURL.trim();
        if (!trimmed) return "Enter an endpoint URL.";
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
                return "Endpoint URL must start with http:// or https://.";
            }
            return null;
        } catch {
            return "Enter a valid URL starting with http:// or https://.";
        }
    });
    let canSave = $derived(
        label.trim().length > 0 && baseURLError === null && (!keyRequired || apiKey.trim().length > 0),
    );

    const presetOptions = AI_PRESET_IDS.map((id) => ({ value: id, label: presetFor(id).label }));

    function selectPreset(value: string) {
        const next = value as AIPresetId;
        // Keep a name the user actually typed; replace one that is still a preset default.
        const untouched = !label.trim() || AI_PRESET_IDS.some((id) => label === presetFor(id).label);
        preset = next;
        if (untouched) label = presetFor(next).label;
        baseURL = presetFor(next).baseURL;
        testStatus = "idle";
    }

    /** The effective connection being described, for save and for test. */
    function draft() {
        return {
            preset,
            label: label.trim(),
            baseURL: baseURL.trim().replace(/\/$/, ""),
            apiKey: apiKey.trim() || existing?.apiKey || "",
            models: existing?.models,
        };
    }

    async function test() {
        if (!canSave || testing) return;
        testing = true;
        testStatus = "idle";
        try {
            const ok = await testConnection({ ...draft(), id: existing?.id ?? "probe" });
            testStatus = ok ? "ok" : "fail";
        } catch {
            testStatus = "fail";
        } finally {
            testing = false;
        }
    }

    async function handleSubmit(event: SubmitEvent) {
        event.preventDefault();
        if (!canSave) return;
        if (existing) {
            aiCredentials.update(existing.id, draft());
            onSaved?.(existing.id);
            toasts.success("Connection updated.");
        } else {
            const addedId = aiCredentials.add(draft());
            onSaved?.(addedId);
            toasts.success("Connection added.");
        }
        modal.close();
        await coach.initialize(true);
    }
</script>

<form onsubmit={handleSubmit} class="space-y-4">
    <div class="flex items-start gap-2.5 rounded-lg border border-border/70 bg-surface-container-low p-3">
        <Icon name="shield" fontsize="16px" class="mt-0.5 shrink-0 text-muted-foreground" />
        <p class="type-caption text-muted-foreground">
            Stored in this browser only; requests go directly to the provider.
        </p>
    </div>

    <div class="space-y-1.5">
        <label for="ai-connection-preset" class="block type-caption text-muted-foreground"> Provider </label>
        <Select
            id="ai-connection-preset"
            value={preset}
            options={presetOptions}
            onchange={selectPreset}
            disabled={Boolean(existing)}
            class="w-full"
        />
    </div>

    <div class="space-y-1.5">
        <label for="ai-connection-label" class="block type-caption text-muted-foreground"> Name </label>
        <Input id="ai-connection-label" bind:value={label} maxlength={60} placeholder="My OpenAI" />
    </div>

    <div class="space-y-1.5">
        <label for="ai-connection-url" class="block type-caption text-muted-foreground"> Endpoint </label>
        <Input
            id="ai-connection-url"
            bind:value={baseURL}
            readonly={!isCustom}
            aria-invalid={Boolean(isCustom && baseURL.trim().length > 0 && baseURLError)}
            oninput={() => (testStatus = "idle")}
            placeholder="http://localhost:11434/v1"
            class={isCustom ? "" : "text-muted-foreground"}
        />
        {#if isCustom && baseURL.trim().length > 0 && baseURLError}
            <p role="alert" class="type-caption text-destructive">{baseURLError}</p>
        {:else if isCustom}
            <p class="type-caption text-muted-foreground">
                Any endpoint that speaks the OpenAI Chat Completions API. Local addresses work, since the request is
                made by this browser.
            </p>
        {/if}
    </div>

    <div class="space-y-1.5">
        <label for="ai-connection-key" class="block type-caption text-muted-foreground"> API key </label>
        <Input
            id="ai-connection-key"
            type="password"
            bind:value={apiKey}
            autocomplete="off"
            oninput={() => (testStatus = "idle")}
            placeholder={existing ? "Leave blank to keep the current key" : activePreset.keyPlaceholder}
        />
        {#if activePreset.docsUrl}
            <p class="type-caption text-muted-foreground">
                <a
                    href={activePreset.docsUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    class="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground"
                >
                    Get a key from {activePreset.label}
                    <Icon name="open_in_new" fontsize="13px" />
                </a>
            </p>
        {/if}
    </div>

    {#if testStatus === "ok"}
        <p role="status" class="flex items-center gap-1.5 type-caption text-correct">
            <Icon name="check_circle" fontsize="15px" />
            Connection succeeded.
        </p>
    {:else if testStatus === "fail"}
        <p role="alert" class="flex items-center gap-1.5 type-caption text-destructive">
            <Icon name="error" fontsize="15px" />
            Connection test failed. Check your endpoint and API key.
        </p>
    {/if}

    <div class="flex justify-end gap-2 border-t border-border/60 pt-4">
        <Button type="button" variant="outline" onclick={() => modal.close()}>Cancel</Button>
        <Button type="button" variant="outline" onclick={test} disabled={!canSave || testing}>
            {#if testing}
                <Icon name="progress_activity" class="animate-spin" fontsize="16px" />
                Testing…
            {:else}
                Test
            {/if}
        </Button>
        <Button type="submit" disabled={!canSave}>
            <Icon name="check" fontsize="16px" />
            {existing ? "Save" : "Add connection"}
        </Button>
    </div>
</form>
