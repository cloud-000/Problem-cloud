# Practice v2 — decisions & deferred scope

**Status** · Implemented in Practice v2. Kept as a short record of durable behavioral rules and deferred items.

## Core model

- **A session is an ordered list of problems with a saved position.** Returning to a session lands on its saved position; Back (`←`) and Forward (`→`) step through `All` in original order and are disabled at `1` and `N`. Revisiting an entry never moves it.
- **Presets seed sessions.** Choosing **AIME 10+**, **Warm up**, **Stretch**, or **Explore** creates its session on first use and resumes it thereafter. Built-in sessions can be customized in place (with restore-to-default). Editing filters only affects future draws.
- **Problems dialog (`All` · `Unfinished` · `Bookmarks`).** Every open, non-dismissed entry appears in `Unfinished` in original order—no separate pass mode and no elapsed-time/age heuristics. Dismiss hides an entry from `Unfinished` while keeping it editable in `All`; **Skip** leaves the problem unsubmitted (preserving draft/hints/ink/time), clears any dismissal, and advances.
- **Difficulty steering** (**Easier**, **Similar**, **Harder**) applies to a single appended draw at the end of the session.
- **Transient entry points.** Opening a problem from **Library**, **Bookmarks**, **Review**, or a **History** retry runs as a transient view without creating a session or disturbing the active session's position (except revisiting an unfinished entry already in the current session jumps directly to it). **Goals** and **Progress** targeted practice open/resume their matching session. **Tests** remain independent.

## Open / deferred

- **Offline v2:** Implemented. Downloaded/offline practice now shares the exact Practice v2 multi-session workspace (`createOfflinePracticeSessionStore`), Review v1 debriefs/bookmarks/re-solve queue, and full history/filter engine (`offline_sync_v2`). Legacy `?offlinePackage=`, `OfflinePracticeRoute`, and the separate offline session landing page are retired.
- **Legacy `?create=practice` preset links:** `/practice?create=practice&...` is currently ignored by `src/routes/(app)/practice/+page.svelte` (affecting `e2e/practice-preset-guest.e2e.ts`); decide whether to wire it into the v2 custom session dialog or retire those links/tests.
- **Deferred features:** Start fresh action, browsing archived sessions in History (schema supports archival), cross-device scratchpad sync, adaptive selection, curriculum progression, daily sets, summaries, and analytics.
