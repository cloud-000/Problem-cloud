# Practice v2 — sessions and navigation

**Status** · Design aligned December 16, 2026. This document defines the intended behavior for the refactor and supersedes the Practice v1 prototype where they differ.

**A session is an ordered list of problems with a saved position.** If I leave AIME on problem 3 of 12, practice Geometry, then return to AIME, I land on 3. Back takes me to 2. Forward takes me to 4. All twelve problems still occupy their original positions.

## Keep the two dialogs

Keep the current solver, anchored dialogs and mobile sheets. A student can open Practice and start solving immediately.

| Control | What it opens | What selecting a row does |
| --- | --- | --- |
| Session name, e.g. **AIME 10+** | The existing switcher, with active built-in sessions, custom sessions and customization | Open that session at its saved position |
| **Problems** (formerly Recent) | The current session's **All** and **Unfinished** views, plus global **Bookmarks** | Jump to that problem in the session (or open the bookmarked problem) |

Show the session position separately from the source label (e.g. `3 of 12` alongside `2018 AIME I #8`). Show the current row, outcome or draft state, and a **Jump to latest** shortcut when viewing an earlier entry. Latest means the last problem added. Revisiting an entry never moves it in the list.

## Starting, switching and resuming

- A **preset** supplies initial selection rules. A **session** owns its settings, problems, attempts and position. Retire "track" as a separate user-facing concept.
- Open Practice at the last active session and exact position, even after a long absence or a completed answer. On first use, open the default session and draw its first problem.
- Choosing **AIME 10+**, **Warm up**, **Stretch** or **Explore** starts its session on first use and resumes it in one tap thereafter. Built-in sessions can be customized in place (with an option to restore default preset filters). Keep custom practice available through the existing dialog, including practicing once without naming a session.
- Sessions are open-ended. Custom sessions can be archived or deleted; keep the Practice switcher focused on active sessions while preserving archived work (exposed in History later). No automatic expiration, required name, setup screen or mandatory finish step.
- Editing filters only affects future draws. Save the current attempt before leaving. Switching sessions never imports another session's draft just because it matches the filters.

## Moving through a session

Assign each problem a stable position when it is first shown. Prefetching creates no positions. Keep `[ ← ]` and `[ → ]` in fixed locations on the left, disabled at their respective boundaries (`1` and `N`). Keep **Skip** separate from **Forward**.

| Action | On entry 3 of 12 | On entry 12 of 12 |
| --- | --- | --- |
| Back | Go to 2 | Go to 11 |
| Forward | Go to 4 | Disabled |
| Next after finishing | Go to 4 | Draw and append 13 |
| Skip while unfinished | Keep 3 in Unfinished (clearing dismissal) and go to 4 | Keep 12 in Unfinished (clearing dismissal) and draw 13 |
| Easier, Similar or Harder after finishing | Unavailable | Append one problem at the requested relative difficulty |

A difficulty choice applies to one draw. The new entry belongs to the session like any other. The following draw uses the session's usual rules. If a draw fails or runs out of matches, keep the current problem and position available. Never create a blank entry or discard earlier work.

## Skip and Unfinished

**Skip** moves on from an unfinished problem without submitting it. Keep the draft, guesses, hints, scratchwork and elapsed time. Skip creates no submission, penalty or scheduled review.

**Unfinished** filters the session's open (unsubmitted), non-dismissed entries in their original order. It has no independent position, traversal mode or automatic replay. Choosing a row lands on its original position. The arrows still visit its immediate neighbors in **All**.

- Every open entry in the session appears in **Unfinished** automatically — whether skipped or navigated away from — until completed or dismissed.
- **Dismiss** hides only that entry from **Unfinished**. Clearing unfinished items applies the same rule in bulk. The original entry and work stay editable in **All**.
- Pressing **Skip** on a previously dismissed open entry restores it to **Unfinished**.
- Completing the attempt, including revealing the solution, removes it from **Unfinished**. Existing grading and retry rules apply.
- Navigating, opening a draft, switching sessions and the passage of time leave dismissal flags unchanged. No elapsed-time threshold decides intent.

**Bookmark** saves a problem globally (accessible from the **Bookmarks** tab in **Problems** and from Library). **Review** schedules a separate attempt with previous work hidden. Both are independent of **Unfinished**.

## Other ways into Practice

| Entry point | Behavior |
| --- | --- |
| Library or bookmark | Open the individual problem as a transient view with a back button to return. Do not create a new session; preserve the active session's list and position. |
| Goal | Start or resume that goal's active session. |
| Targeted practice from Progress | Start or resume the matching active custom session using the requested filters. |
| Review or a retry from History | Run as a transient blind retry with prior work hidden (do not create a new session). Return to the original session and position on exit. Revisiting an unfinished entry already in the current session jumps to that entry instead of creating a new session or duplicate entry. |
| Mock exam or timed set | Keep the independent Tests flow, clock and results. Preserve Practice. |

## State and migration

Store the active session, each session's settings, ordered entries and current position, and each entry's attempt state and dismissal flag. Derive arrow availability, counts, and both **All** and **Unfinished** views from that state. Retire global back and forward stacks, shared track pointers and the separate Unfinished pass.

Persist signed-in sessions across devices on the backend (adapting `practice_sessions` with an ordered session-entries table, keeping schema support for archival). Share the same v2 session model locally for guests and for offline/downloaded practice (**Offline v2**). Keep scratchpad/whiteboard ink local-only for this refactor while preserving existing local ink during migration.

Preserve drafts, scratchwork, attempt history, saved selections and existing links during migration. Keep recoverable legacy work accessible when the original order is unknown. Never silently drop or renumber entries when a local cache is pruned.

## Acceptance walkthrough

1. Leave a draft on AIME entry 3 of 12. Open Warm up for the first time. Back is disabled on its first entry. Return to AIME, then repeat with an existing Warm up session. Both returns restore entry 3 and its work.
2. Skip 3, finish 4 and jump to 3 through **Unfinished**. Forward goes to 4, including its completed answer. Dismiss 3, navigate away and back, then reload. It stays dismissed and editable in **All**; skipping 3 again brings it back to **Unfinished**.
3. From 12 request Harder, skip 13 and return to 3. Confirm 13 appears in **Unfinished** and the next ordinary draw uses the original filters. Editing filters (including on a built-in session) leaves all existing entries intact.
4. Open Library, a bookmark, Review, a History retry and a test in turn. Confirm none creates a new session and returning from each restores the same practice position. A retry starts with prior work hidden and leaves the original attempt intact.
5. Resume a signed-in session on another device, a guest session after a local reload, and a downloaded offline session. Verify order, current position, dismissal flags and drafts. Exercise migration and a session longer than the old 250-attempt cache limit.

Deferred / outside this refactor: **Start fresh** action, browsing archived sessions in History, cross-device scratchpad sync, adaptive selection, curriculum progression, daily sets, summaries and analytics.
