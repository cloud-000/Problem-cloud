# Training Loop — Timed Sets, Debrief, Review & Pace Progress

> **Status:** Milestone 1 in progress. Milestones 2–3 specified below.
>
> Designed around getting competition math students (especially AIME/AMC) from
> slow or inconsistent solving to reliable exam-pace execution.

## Core Loop

```text
1. Train   (Custom Timed Mini-Sets + Soft Pace Checkpoints)
     │
     ▼
2. Debrief (10-sec bottleneck tag + 1-line "trigger -> idea" + hints_used)
     │
     ▼
3. Review  (Unified Review: Needs Debrief | Blind Re-solve Queue | Problem Log)
     │
     ▼
4. Progress (Contest Band x Pace table, weekly speed trend, Home training pulse)
```

## Decisions Locked

1. **Slow-solve detection uses automatic contest-band defaults, overridable per set/session.**
   - Single source of truth: `src/lib/pacing.ts`.
   - AIME bands: `#1–3` (7m), `#4–5` (10m), `#6–8` (16m), `#9–10` (22m), `#11–15` (30m).
   - AMC 10/12 bands: `#1–10` (2m), `#11–15` (3m), `#16–20` (4m 30s), `#21–25` (6m).
   - AMC 8 bands: `#1–10` (1m), `#11–20` (2m), `#21–25` (3m).
   - MATHCOUNTS: Sprint `#1–15` (1m), `#16–25` (1m 30s), `#26–30` (2m 30s); Target (3m); Countdown (45s).
   - Fallback for other series: rating-based target (180s–1500s), or 600s when unrated.
   - Thresholds: `<80%` on pace, `80–100%` approaching, `>100%` over target, `>=150%` slow.
2. **Series Matrix moves out of Progress into Library as Coverage.**
   - Catalog coverage ("which past exams have I touched?") belongs with Library.
   - Progress stays focused on speed, accuracy, readiness, and review.
3. **AI Coach harness stays untouched for Milestones 1–3.**
   - Coach prompt/harness changes are tracked separately so they do not block the core training loop.

## Milestones

### Milestone 1 — Custom Timed Mini-Sets + Soft Pace Checkpoints
- **Custom Timed Sets:** Extend `format: "test"` to accept an explicit drawn `problemIds: number[]` list (with `testId: null`). Launched from Practice hub / New Session modal with one-click AIME/AMC presets, full `Track` scope, problem count, pooled time limit, history pool filter, and per-problem target pace override. Reuses the existing pooled test UI and `TestResults` time graph.
- **Soft Pace & Checkpoints in Practice:** Add `targetPaceMode` (`"auto" | "custom" | "off"`) and `targetPaceSeconds` override to `PracticeSettings`. Show live `elapsed / target` pace indicator in `PracticeTopbar` and a non-blocking checkpoint banner at 100% target time (Ask Coach, Skip & view solution, or Keep going). Raise hard countdown slider beyond 180s (up to 60m).
- **Test Results Pace Visibility:** Surface slow-solve counts and per-problem target comparison in `TestResults` (and use `1..N` indexing on the grid/graph for multi-test custom sets).

### Milestone 2 — 10-Second Debrief + Unified Review & Slow-Solve Re-Queue
- Schema: add `hints_used` and `target_ms` to `submissions`; add user-writable `problem_debriefs` keyed by `(user_id, canonical_problem_id)` (`bottleneck`, `takeaway`, `requeue_after`, `requeue_reason`).
- Inline 10-sec debrief card after grading/skipping in Practice + guided "Debrief missed & slow (N)" stepper at the top of `TestResults`.
- Replace fragmented `Progress -> Review` and flat `History` with one clean Review surface:
  - **Needs Debrief:** card-by-card review deck (`<-`/`->`) for recent misses/skips/slow solves missing a debrief.
  - **Re-solve Queue:** blind re-solve sets (answer hidden, fresh timer, old takeaway behind "Peek my note"). Graduation requires correct + 0 hints + under target pace.
  - **Problem Log:** grouped by problem with attempt timeline (`✗ 38m -> ✓ 21m -> ✓ 8m`), filterable by series, band, topic, bottleneck, slow-only, missed-only.

### Milestone 3 — Contest-Band Pace Progress + Coverage Move + Home Pulse
- Move Series Matrix under Library as **Coverage**.
- Upgrade `Progress -> Overview` with:
  - Series selector defaulting to primary goal's / most-active series.
  - **Contest Band x Pace** table (cold accuracy, median time vs target, on-pace solve %, one-click Timed Set launch per band).
  - **180-min AIME pace projection** & weekly speed/accuracy/mock trend.
  - **Bottleneck breakdown** from debriefs + median time in `By topic`.
- Add compact **Training Pulse** on Home (weekly volume, target band median pace delta, direct links to Needs Debrief & Re-solve Queue).
