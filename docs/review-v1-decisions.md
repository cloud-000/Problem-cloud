# Review v1 — unified competition-math review decisions

**Status** · Implemented in Review v1. Kept as a short record of durable behavioral rules and retired legacy systems.

## Core model

- **One review store (`problem_debriefs`) + factual counters (`problem_progress`).** Every `(user, canonical problem)` has at most one review record carrying `requeue_after`, `requeue_reason`, optional `bottleneck` + `takeaway`, and an orthogonal `bookmarked` flag.
- **Retired systems:**
  - **SM-2 spaced repetition** (`problem_progress.next_review_at`, `ease_factor`, `interval_days`, `repetitions`) is retired. Clean cold solves are never scheduled for review.
  - **Manual `mastery` and 4-state `engagement` ("Plan")** are retired from all UI surfaces and filters. Bookmarks are stored on `problem_debriefs.bookmarked` instead of hijacking `engagement = 'later'`. (Legacy `problem_progress` columns/RPCs remain inertly in the database for Offline v1 checkout wire compatibility until Offline v2 ships.)
  - **The `"Needs debrief"` inbox** is retired. Debrief (`bottleneck` + 1-line `takeaway`) is strictly optional and inline right after a Practice problem, inside `TestResults`, or in Problem Log (`/history`).
- **One derived 4-state problem status** (used identically by Coverage Grid, Library, Practice, and Progress):
  - `unseen` — never attempted (`times_seen = 0`).
  - `needs_work` — attempted, not yet conquered (`times_correct = 0` or `last_correct = false`).
  - `in_review` — solved before, still queued for blind re-solve (`times_correct > 0`, `last_correct = true`, `requeue_after != null`).
  - `mastered` — solved cleanly and not queued (`times_correct > 0`, `last_correct = true`, `requeue_after == null`).
  - Plus two orthogonal flags: **Due** (`requeue_after <= now`) and **Bookmarked** (`bookmarked = true`).

## Capture, cooldown & graduation

- **Default cooldown:** **5 days** (`DEFAULT_REQUEUE_DAYS = 5`). Override presets: `Off · 1d · 3d · 5d · 7d · 14d`.
- **Auto-queue (5d):**
  - **Practice:** wrong final answer, revealed/gave up, used hints/assistance, or multi-try (`triesUsed > 0`).
  - **Timed Tests / Mock Exams:** missed or skipped problems on test submission.
- **Slow solves** (correct, 0 hints, first try, `≥ 1.5×` target pace): do **not** auto-queue. Surfaces offer a one-click suggestion (`Slow · Re-solve in 5d?`).
- **Auto-graduation:** any clean cold solve (correct, 0 hints, first try, on pace — or any clean first-try blind retry) automatically clears `requeue_after = null` and promotes the problem to `mastered`.

## Surfaces

- **Practice (`PostAnswerBar`):** One review control showing the current schedule or slow-solve suggestion (click to adjust `Off / 1d / 3d / 5d / 7d / 14d`), plus an optional `Note` toggle editing *only* `bottleneck` and `takeaway`.
- **Practice topbar `N due` & `ReviewQueueModal`:** Quick-launch into the same due/upcoming blind re-solve queue.
- **Progress → Review (`/progress?view=review`):** One queue (**Due now** + **Cooling down**) launching blind re-solve practice or timed sets.
- **Home & Progress Overview:** Single **`Re-solve due (N)`** signal (no `"Debrief N"` inbox, no SM-2 count).
- **Problem Log (`/history`):** Searchable mistake notebook (filter by bottleneck, has/no note, slow solves, in review) with one-click blind re-solve.
- **Coverage Grid (`/progress?view=coverage`):** Drill-down series map (no top-level tab in Library or Progress; reachable from Progress's series overview and Library → Series) using the 4 derived states + Due ring + Bookmarked, with takeaway preview and direct Re-solve action.
- **Mock Exam Picker (`/tests`):** Shows per-paper coverage strips and a **Clean only** filter so students can pick untouched past papers for full mocks.
