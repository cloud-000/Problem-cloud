<script lang="ts">
    import type { PageData } from "./$types";
    import { Button } from "#lib/components/button/index.js";
    import * as Page from "#lib/components/page/index.js";
    import { Skeleton } from "#lib/components/skeleton/index.js";
    import { formatLevelRd, formatPlayerLevel } from "#lib/difficulty-scale.js";
    import { fetchLeaderboard, type LeaderboardEntry } from "#lib/leaderboard.js";
    import { playerRatingIsProvisional } from "#lib/library.js";

    let { data }: { data: PageData } = $props();
    let { supabase, user } = $derived(data);

    const PAGE_SIZE = 50;
    let entries = $state.raw<LeaderboardEntry[]>([]);
    let hasMore = $state(false);
    let loadingMore = $state(false);
    let mySummary = $state<{ rank: number; entry: LeaderboardEntry } | null>(null);
    let loading = $state(true);
    let errorMsg = $state<string | null>(null);
    let loadSeq = 0;

    async function loadMyRankFallback(userId: string, rows: LeaderboardEntry[], seq: number) {
        if (rows.some((e) => e.user_id === userId)) {
            if (seq === loadSeq) mySummary = null;
            return;
        }
        try {
            const { data: myRow, error: rowError } = await supabase
                .from("player_ratings")
                .select("user_id, rating, rd, matches, last_match_at, profiles!inner(username)")
                .eq("scope", "overall")
                .eq("user_id", userId)
                .maybeSingle();
            if (seq !== loadSeq || rowError || !myRow) {
                if (seq === loadSeq) mySummary = null;
                return;
            }
            const { count: aheadCount, error: countError } = await supabase
                .from("player_ratings")
                .select("user_id", { count: "exact", head: true })
                .eq("scope", "overall")
                .gt("matches", 0)
                .or(`rating.gt.${myRow.rating},and(rating.eq.${myRow.rating},matches.gt.${myRow.matches})`);
            if (seq !== loadSeq) return;
            if (countError || aheadCount === null) {
                mySummary = null;
                return;
            }
            mySummary = {
                rank: aheadCount + 1,
                entry: {
                    user_id: myRow.user_id,
                    username: myRow.profiles?.username ?? null,
                    rating: myRow.rating,
                    rd: myRow.rd,
                    matches: myRow.matches,
                    last_match_at: myRow.last_match_at,
                },
            };
        } catch {
            if (seq === loadSeq) mySummary = null;
        }
    }

    async function fetchPageViaRpc(offset: number): Promise<{
        entries: LeaderboardEntry[];
        hasMore: boolean;
        mySummary: { rank: number; entry: LeaderboardEntry } | null;
    } | null> {
        if (typeof supabase.rpc !== "function") return null;
        const { data: rpcData, error } = await supabase.rpc("leaderboard_page", {
            p_limit: PAGE_SIZE,
            p_offset: offset,
        });
        if (error || !rpcData || typeof rpcData !== "object") return null;
        const payload = rpcData as {
            entries?: Array<{
                user_id: string;
                rating: number;
                rd: number;
                matches: number;
                profiles?: { username?: string | null } | null;
            }>;
            hasMore?: boolean;
            mySummary?: { rating: number; rd: number; matches: number; rank: number } | null;
        };
        const mapped: LeaderboardEntry[] = (payload.entries ?? []).map((row) => ({
            user_id: row.user_id,
            username: row.profiles?.username ?? null,
            rating: row.rating,
            rd: row.rd,
            matches: row.matches,
            last_match_at: null,
        }));
        let summary: { rank: number; entry: LeaderboardEntry } | null = null;
        if (user && payload.mySummary && !mapped.some((e) => e.user_id === user.id)) {
            summary = {
                rank: Number(payload.mySummary.rank),
                entry: {
                    user_id: user.id,
                    username: data.profile?.username ?? null,
                    rating: payload.mySummary.rating,
                    rd: payload.mySummary.rd,
                    matches: payload.mySummary.matches,
                    last_match_at: null,
                },
            };
        }
        return { entries: mapped, hasMore: Boolean(payload.hasMore), mySummary: summary };
    }

    async function loadInitial() {
        const seq = ++loadSeq;
        loading = true;
        try {
            const rpc = await fetchPageViaRpc(0);
            if (seq !== loadSeq) return;
            if (rpc) {
                entries = rpc.entries;
                hasMore = rpc.hasMore;
                mySummary = rpc.mySummary;
                errorMsg = null;
                return;
            }
            const rows = await fetchLeaderboard(supabase, PAGE_SIZE);
            if (seq !== loadSeq) return;
            entries = rows;
            hasMore = rows.length >= PAGE_SIZE;
            errorMsg = null;
            if (user) {
                void loadMyRankFallback(user.id, rows, seq);
            } else {
                mySummary = null;
            }
        } catch (e) {
            if (seq !== loadSeq) return;
            errorMsg = (e as Error).message || "Failed to load leaderboard";
        } finally {
            if (seq === loadSeq) loading = false;
        }
    }

    async function loadMore() {
        if (loadingMore || !hasMore) return;
        const seq = loadSeq;
        loadingMore = true;
        try {
            const rpc = await fetchPageViaRpc(entries.length);
            if (seq !== loadSeq) return;
            if (rpc) {
                const seen = new Set(entries.map((e) => e.user_id));
                const next = [...entries, ...rpc.entries.filter((e) => !seen.has(e.user_id))];
                entries = next;
                hasMore = rpc.hasMore;
                if (user && next.some((e) => e.user_id === user.id)) {
                    mySummary = null;
                }
                return;
            }
            const nextLimit = entries.length + PAGE_SIZE;
            const rows = await fetchLeaderboard(supabase, nextLimit);
            if (seq !== loadSeq) return;
            entries = rows;
            hasMore = rows.length >= nextLimit;
            if (user && rows.some((e) => e.user_id === user.id)) {
                mySummary = null;
            }
        } catch (e) {
            if (seq === loadSeq) errorMsg = (e as Error).message || "Failed to load more players";
        } finally {
            if (seq === loadSeq) loadingMore = false;
        }
    }

    $effect(() => {
        void loadInitial();
    });
</script>

<svelte:head>
    <title>Leaderboard · ProblemCloud</title>
</svelte:head>

<Page.Root width="standard">
    <Page.Header
        title="Leaderboard"
        description="Ranked by skill level on the 0.5–10.0 difficulty scale. ± shows uncertainty (smaller means more confident); players with fewer rated problems or high uncertainty are marked Provisional."
    />

    <section aria-label="Ranked players">
        {#if loading && entries.length === 0}
            <div
                class="border-y border-border/60 divide-y divide-border/60"
                role="status"
                aria-label="Loading leaderboard"
            >
                {#each Array(6) as _, i (i)}
                    <div
                        class="grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-4 sm:grid-cols-[3rem_minmax(0,1fr)_auto] sm:gap-x-4"
                    >
                        <Skeleton class="h-5 w-6 rounded-sm" />
                        <div class="min-w-0 space-y-1">
                            <Skeleton class="h-4 w-32 rounded-sm" />
                            <Skeleton class="h-3 w-20 rounded-sm" />
                        </div>
                        <div class="space-y-1 text-right">
                            <Skeleton class="h-5 w-14 ml-auto rounded-sm" />
                            <Skeleton class="h-3 w-10 ml-auto rounded-sm" />
                        </div>
                    </div>
                {/each}
                <span class="sr-only">Loading leaderboard…</span>
            </div>
        {:else if errorMsg}
            <div
                class="flex flex-col gap-4 border-y border-border/60 py-4 sm:flex-row sm:items-center sm:justify-between"
                role="alert"
            >
                <p class="type-secondary text-destructive">{errorMsg}</p>
                <Button variant="outline" onclick={() => void loadInitial()} class="shrink-0">Try again</Button>
            </div>
        {:else if entries.length === 0}
            <div class="flex flex-col items-start gap-4 border-y border-border/60 py-8">
                <div>
                    <h2 class="type-section-title text-foreground">No ranked players yet</h2>
                    <p class="mt-1 type-secondary text-muted-foreground">
                        Ratings appear once players start solving graded problems.
                    </p>
                </div>
                <Button href="/practice">Go to practice</Button>
            </div>
        {:else}
            {#if mySummary}
                {const myProvisional = $derived(playerRatingIsProvisional(mySummary.entry))}
                <div
                    aria-label="Your rank"
                    class="mb-4 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 animate-fade-in"
                >
                    <p class="type-caption font-medium text-primary-soft-foreground">Your rank</p>
                    <div
                        class="mt-1 grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[3rem_minmax(0,1fr)_auto] sm:gap-x-4"
                    >
                        <span class="type-code text-foreground tabular-nums">#{mySummary.rank}</span>
                        <div class="min-w-0">
                            <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                                <span class="type-body truncate font-medium text-foreground">
                                    {mySummary.entry.username || "You"}
                                </span>
                                <span class="type-caption text-primary-soft-foreground">You</span>
                                {#if myProvisional}
                                    <span
                                        class="type-caption text-muted-foreground"
                                        title="Fewer rated problems or higher rating uncertainty"
                                    >
                                        Provisional
                                    </span>
                                {/if}
                            </div>
                            <p class="mt-0.5 type-secondary text-muted-foreground sm:hidden">
                                <span title="Level uncertainty — narrows as you solve more unassisted problems">
                                    ±{formatLevelRd(mySummary.entry.rd)}
                                </span>
                                · {mySummary.entry.matches}
                                {mySummary.entry.matches === 1 ? "problem" : "problems"}
                            </p>
                        </div>
                        <div class="text-right">
                            <p class="type-code text-foreground tabular-nums">
                                {formatPlayerLevel(mySummary.entry.rating)}
                            </p>
                            <p class="mt-0.5 hidden type-caption text-muted-foreground sm:block">
                                <span title="Level uncertainty — narrows as you solve more unassisted problems">
                                    ±{formatLevelRd(mySummary.entry.rd)}
                                </span>
                                · {mySummary.entry.matches}
                                {mySummary.entry.matches === 1 ? "problem" : "problems"}
                            </p>
                        </div>
                    </div>
                </div>
            {/if}

            <ol class="border-y border-border/60 divide-y divide-border/60 animate-fade-in">
                {#each entries as entry, index (entry.user_id)}
                    {const rank = $derived(index + 1)}
                    {const provisional = $derived(playerRatingIsProvisional(entry))}
                    {const isMe = $derived(entry.user_id === user?.id)}
                    <li
                        class="grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-4 sm:grid-cols-[3rem_minmax(0,1fr)_auto] sm:gap-x-4 {isMe
                            ? 'bg-primary/5'
                            : ''} {provisional ? 'opacity-60' : ''}"
                    >
                        <span class="type-code text-muted-foreground tabular-nums">
                            {rank}
                        </span>

                        <div class="min-w-0">
                            <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                                <span class="type-body truncate font-medium text-foreground">
                                    {entry.username || "Unknown"}
                                </span>
                                {#if isMe}
                                    <span class="type-caption text-primary-soft-foreground">You</span>
                                {/if}
                                {#if provisional}
                                    <span
                                        class="type-caption text-muted-foreground"
                                        title="Fewer rated problems or higher rating uncertainty"
                                    >
                                        Provisional
                                    </span>
                                {/if}
                            </div>
                            <p class="mt-0.5 type-secondary text-muted-foreground sm:hidden">
                                <span title="Level uncertainty — narrows as you solve more unassisted problems">
                                    ±{formatLevelRd(entry.rd)}
                                </span>
                                · {entry.matches}
                                {entry.matches === 1 ? "problem" : "problems"}
                            </p>
                        </div>

                        <div class="text-right">
                            <p class="type-code text-foreground tabular-nums">
                                {formatPlayerLevel(entry.rating)}
                            </p>
                            <p class="mt-0.5 hidden type-caption text-muted-foreground sm:block">
                                <span title="Level uncertainty — narrows as you solve more unassisted problems">
                                    ±{formatLevelRd(entry.rd)}
                                </span>
                                · {entry.matches}
                                {entry.matches === 1 ? "problem" : "problems"}
                            </p>
                        </div>
                    </li>
                {/each}
            </ol>

            {#if hasMore}
                <div class="flex justify-center pt-2">
                    <Button variant="outline" disabled={loadingMore} onclick={() => void loadMore()}>
                        {loadingMore ? "Loading…" : "Load more players"}
                    </Button>
                </div>
            {/if}
        {/if}
    </section>
</Page.Root>
