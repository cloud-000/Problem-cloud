-- Submission log + per-user-per-problem factual progress aggregates.
--
-- `submissions` is an append-only event log: one row per interaction (a graded
-- answer or a skip). `problem_progress` is a per-(user, problem) factual
-- aggregate maintained by the `handle_new_submission` trigger. Review
-- scheduling, bookmarks, and reflection notes live on `problem_debriefs`.

-- Append-only log of every problem interaction.
create table public.submissions (
  id              bigint generated always as identity primary key,
  user_id         uuid   references public.profiles(id) on delete cascade not null,
  problem_id      bigint references public.problems(id) on delete cascade not null,
  selected_choice integer,                 -- null for skips / non-MCQ
  -- The solver's free-text response for non-MCQ (computational / free-response)
  -- problems; null for MCQ (the choice is in selected_choice) and skips. Persisted
  -- so a graded answer stays auditable/re-gradable: grading happens in the client
  -- (answersMatch: lexical, then numeric value -- never symbolic algebra)
  -- and the stored correct answer can carry unit labels/LaTeX, so keeping the raw
  -- response lets a later re-grade + recompute_ratings repair a grading change, and
  -- lets the results screen show what was typed after a reload.
  answer          text,
  is_correct      boolean,                  -- null when ungraded, including skips
  skipped         boolean not null default false,
  flagged         boolean not null default false,
  elapsed_ms      integer,                  -- time spent on this attempt
  source          text,                     -- 'practice' | 'library' | 'review'
  session_id      bigint references public.practice_sessions(id) on delete set null,
  -- Browser-owned idempotency key used only by the closed offline sync RPC.
  -- The ordinary online insert path leaves it null.
  client_key      uuid,
  -- Bounded occurrence metadata for display/audit. Rating, progress, encounter,
  -- and session ordering continue to use server receipt-order created_at.
  occurred_at     timestamp with time zone,
  -- Multi-try practice: how many wrong attempts the user burned before this
  -- recorded (final) outcome. 0 = solved/answered on the first try. Client-sent
  -- (the trainer only logs a problem's final outcome, so intermediate wrong
  -- tries never become their own rows — this preserves the first-try signal that
  -- would otherwise be lost). Used by both analytics and rating purity rules.
  tries_used      integer not null default 0,
  -- Hint ladder rungs spent before this final outcome (0 = solved cold).
  hints_used      integer not null default 0,
  -- True when the solver used hints or AI Coach before submitting. Assisted
  -- submissions stay in history/progress/review but are excluded from Glicko.
  assisted        boolean not null default false,
  -- Active target solve time (ms) for this attempt, from contest-band defaults
  -- or session override. Null for legacy rows or when soft pacing is off.
  target_ms       integer,
  -- Derived rating annotations, filled by the set_submission_encounter trigger
  -- (see ratings.sql); clients never send them. Null on skips. `encounter` is
  -- the 1-based encounter index k for this (user, problem) pair, `attempt` the
  -- 1-based attempt index within that encounter, `encounter_ms` the cumulative
  -- graded time (ms) within the encounter up to and including this attempt.
  encounter       integer,
  attempt         integer,
  encounter_ms    bigint,
  created_at      timestamp with time zone default now() not null
);

create index submissions_user_problem_idx
  on public.submissions(user_id, problem_id, created_at, id);
-- Lifetime-first graded lookup for progress_breakdown, including a stable id
-- tie-break. The partial index skips ungraded history and covers the returned id.
create index submissions_user_problem_graded_idx
  on public.submissions(user_id, problem_id, created_at, id)
  where not skipped and is_correct is not null;
create index submissions_user_created_idx on public.submissions(user_id, created_at desc, id desc);
create index submissions_session_idx
  on public.submissions(session_id, id desc)
  where session_id is not null;
create unique index submissions_user_client_key_uidx
  on public.submissions(user_id, client_key) where client_key is not null;

comment on column public.submissions.is_correct is
  'Grading outcome: true for correct, false for incorrect, and null for ungraded submissions (including skips).';

-- A Test-format session records exactly one graded submission per problem, all
-- inserted in a single batch at submit time. This partial unique index makes that
-- submit idempotent: a retried submit (a reload after the session-end failed, or
-- a second tab) collides with the constraint and the whole batch rolls back,
-- instead of duplicating every row and double-counting progress. Practice/review
-- submissions (other `source` values) are intentionally unconstrained — they are
-- an append-only log of repeated attempts.
create unique index submissions_test_session_problem_uidx
  on public.submissions(session_id, problem_id)
  where source = 'test';

-- Canonicalize duplicate problems at the source. If the submitted problem is an
-- ALIAS (problems.canonical_id set), rewrite problem_id to the canonical BEFORE
-- any other trigger sees the row, so a single real-world problem has ONE shared
-- rating and ONE shared per-user progress no matter which test placement the user
-- solved it under (e.g. AMC 10A #18 vs AMC 12A #12). Everything downstream
-- (encounter annotation, factual progress, Glicko rating) then keys off the
-- canonical with zero further changes.
--
-- Ordering is load-bearing: Postgres fires BEFORE-row triggers in trigger-NAME
-- order, and set_submission_encounter's trigger is `on_submission_annotate`, so
-- this trigger's name MUST sort before it ('a_' < 'on_'). Do not rename without
-- preserving that order.
create or replace function public.canonicalize_submission_problem()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_canonical bigint;
begin
  select canonical_id into v_canonical
  from public.problems
  where id = new.problem_id;
  if v_canonical is not null then
    new.problem_id := v_canonical;
  end if;
  return new;
end;
$$;

create or replace trigger a_canonicalize_submission
  before insert on public.submissions
  for each row
  execute function public.canonicalize_submission_problem();

-- Per-(user, problem) factual aggregate maintained exclusively by triggers.
create table public.problem_progress (
  user_id            uuid   references public.profiles(id) on delete cascade not null,
  problem_id         bigint references public.problems(id) on delete cascade not null,
  -- counters
  times_seen         integer not null default 0,   -- all submissions incl. skips
  times_reviewed     integer not null default 0,   -- graded attempts (non-skip, known outcome)
  times_correct      integer not null default 0,
  times_skipped      integer not null default 0,
  total_time_ms      bigint  not null default 0,
  last_submission_at timestamp with time zone,
  last_reviewed_at   timestamp with time zone,
  last_correct       boolean,                       -- outcome of last graded attempt
  -- convenience (used by the Explore indicator)
  solved             boolean generated always as (times_correct > 0) stored,
  created_at         timestamp with time zone default now() not null,
  updated_at         timestamp with time zone default now() not null,
  primary key (user_id, problem_id)
);

-- Keep every progress write on the real problem's shared-state owner. Normal
-- submission writes already arrive canonicalized by a_canonicalize_submission,
-- and the organization RPCs below resolve the id explicitly so they can return
-- it to the caller. This trigger is defense in depth for service-role/internal
-- inserts and any future write path.
create or replace function public.canonicalize_problem_progress_problem()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_canonical bigint;
begin
  select canonical_id into v_canonical
  from public.problems
  where id = new.problem_id;
  if v_canonical is not null then
    new.problem_id := v_canonical;
  end if;
  return new;
end;
$$;

create or replace trigger a_canonicalize_problem_progress
  before insert or update of problem_id on public.problem_progress
  for each row
  execute function public.canonicalize_problem_progress_problem();

-- Maintain problem_progress factual counters from each inserted submission.
-- Review scheduling lives on problem_debriefs.
-- Runs as `security definer` so it can write problem_progress even though
-- `authenticated` has no direct write grant.
create or replace function public.handle_new_submission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_graded boolean := (not new.skipped and new.is_correct is not null);
  v_is_correct boolean := (v_is_graded and new.is_correct is true);
  v_elapsed   bigint := coalesce(new.elapsed_ms, 0);
begin
  -- Single atomic upsert instead of SELECT + INSERT ON CONFLICT.
  insert into public.problem_progress (
    user_id, problem_id, times_seen, times_reviewed, times_correct,
    times_skipped, total_time_ms, last_submission_at, last_reviewed_at,
    last_correct, created_at, updated_at
  ) values (
    new.user_id,
    new.problem_id,
    1,
    case when v_is_graded then 1 else 0 end,
    case when v_is_correct then 1 else 0 end,
    case when new.skipped then 1 else 0 end,
    v_elapsed,
    new.created_at,
    case when v_is_graded then new.created_at else null end,
    case when v_is_graded then new.is_correct else null end,
    now(),
    now()
  )
  on conflict (user_id, problem_id) do update set
    times_seen         = problem_progress.times_seen + 1,
    times_reviewed     = problem_progress.times_reviewed + (case when v_is_graded then 1 else 0 end),
    times_correct      = problem_progress.times_correct + (case when v_is_correct then 1 else 0 end),
    times_skipped      = problem_progress.times_skipped + (case when new.skipped then 1 else 0 end),
    total_time_ms      = problem_progress.total_time_ms + v_elapsed,
    last_submission_at = new.created_at,
    last_reviewed_at   = case when v_is_graded then new.created_at else problem_progress.last_reviewed_at end,
    last_correct       = case when v_is_graded then new.is_correct else problem_progress.last_correct end,
    updated_at         = now();

  -- Bump the session aggregate when this submission belongs to a session.
  -- Runs as security definer, so it can write the trigger-owned counter columns
  -- despite clients only holding a column-level update grant on metadata.
  if new.session_id is not null then
    update public.practice_sessions set
      times_seen         = times_seen + 1,
      times_reviewed     = times_reviewed + (case when v_is_graded then 1 else 0 end),
      times_correct      = times_correct + (case when v_is_correct then 1 else 0 end),
      times_skipped      = times_skipped + (case when new.skipped then 1 else 0 end),
      total_time_ms      = total_time_ms + v_elapsed,
      last_submission_at = new.created_at,
      updated_at         = now()
    where id = new.session_id;
  end if;

  -- Throttle profile activity writes to avoid 25-100x row lock/trigger
  -- amplification during bulk mock-test or offline-sync submissions.
  update public.profiles
     set last_active_at = now()
   where id = new.user_id
     and (last_active_at is null or last_active_at < now() - interval '1 minute');

  return new;
end;
$$;

create or replace trigger on_submission_created
  after insert on public.submissions
  for each row
  execute function public.handle_new_submission();

-- Enable Row Level Security (RLS)
alter table public.submissions      enable row level security;
alter table public.problem_progress enable row level security;

-- Policies for public.submissions (user-owned; append-only — no update/delete).
create policy "Users can view their own submissions."
  on public.submissions for select
  to authenticated
  using ( (select auth.uid()) = user_id );

create policy "Users can insert their own submissions."
  on public.submissions for insert
  to authenticated
  with check ( (select auth.uid()) = user_id );

-- Policies for public.problem_progress (read-only to clients; trigger writes).
create policy "Users can view their own progress."
  on public.problem_progress for select
  to authenticated
  using ( (select auth.uid()) = user_id );

-- Grant permissions for roles
grant select, insert on public.submissions to authenticated;
grant all on public.submissions to service_role;

grant select on public.problem_progress to authenticated;
grant all on public.problem_progress to service_role;

-- The `user_problem_index` view and its `problem_state_summary` consumer moved to
-- schemas/user_problem_index.sql -- the view now joins problem_ratings (ratings.sql,
-- loaded after this file), so it must live in a file loaded after both.

-- ---------------------------------------------------------------------------
-- Duplicate-problem backfill (one-time, admin-only).
--
-- Rebuilds a single (user, problem) problem_progress row by replaying that pair's
-- submissions in chronological order — the progress analogue of
-- recompute_ratings(). Used by canonicalize_existing_user_data() below to merge
-- an alias's history into its canonical, and reusable as a general repair tool.
-- ---------------------------------------------------------------------------
create or replace function public.recompute_problem_progress(
  p_user_id uuid,
  p_problem_id bigint
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s        record;
  ts       integer := 0;   -- times_seen
  tr       integer := 0;   -- times_reviewed
  tc       integer := 0;   -- times_correct
  tk       integer := 0;   -- times_skipped
  ttime    bigint  := 0;   -- total_time_ms
  last_sub timestamptz;
  last_rev timestamptz;
  last_cor boolean;
begin
  for s in
    select elapsed_ms, skipped, is_correct, created_at
    from public.submissions
    where user_id = p_user_id and problem_id = p_problem_id
    order by created_at asc, id asc
  loop
    ts    := ts + 1;
    ttime := ttime + coalesce(s.elapsed_ms, 0);
    last_sub := s.created_at;
    if s.skipped then
      tk := tk + 1;
    elsif s.is_correct is not null then
      tr := tr + 1;
      last_rev := s.created_at;
      last_cor := s.is_correct;
      if s.is_correct then
        tc := tc + 1;
      end if;
    end if;
  end loop;

  if ts = 0 then
    return;
  end if;

  insert into public.problem_progress (
    user_id, problem_id, times_seen, times_reviewed, times_correct,
    times_skipped, total_time_ms, last_submission_at, last_reviewed_at,
    last_correct, created_at, updated_at
  ) values (
    p_user_id, p_problem_id, ts, tr, tc, tk, ttime, last_sub, last_rev,
    last_cor, now(), now()
  )
  on conflict (user_id, problem_id) do update set
    times_seen = excluded.times_seen,
    times_reviewed = excluded.times_reviewed,
    times_correct = excluded.times_correct,
    times_skipped = excluded.times_skipped,
    total_time_ms = excluded.total_time_ms,
    last_submission_at = excluded.last_submission_at,
    last_reviewed_at = excluded.last_reviewed_at,
    last_correct = excluded.last_correct,
    updated_at = now();
end;
$$;

-- One-time migration of EXISTING user data onto canonical problems. Safe to run
-- only AFTER a content sync has populated problems.canonical_id (i.e. the scraper
-- has emitted canonical_sync_key). Idempotent: re-running is a near no-op because
-- submissions are already canonical. Steps:
--   1. Repoint historical submissions from each alias to its canonical.
--   2. Drop the now-stale alias-keyed progress + rating rows (rebuilt below).
--   3. Replay progress for every affected (user, canonical) pair.
--   4. recompute_ratings() to rebuild all ratings from the corrected log.
create or replace function public.canonicalize_existing_user_data()
returns table (
  submissions_moved      bigint,
  progress_rebuilt       bigint,
  alias_progress_dropped bigint,
  alias_ratings_dropped  bigint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_moved   bigint := 0;
  v_rebuilt bigint := 0;
  v_prog    bigint := 0;
  v_rat     bigint := 0;
  r         record;
begin
  -- Affected (user, canonical) pairs, captured BEFORE repointing.
  create temporary table _affected_pairs on commit drop as
  select distinct s.user_id, p.canonical_id as problem_id
  from public.submissions s
  join public.problems p on p.id = s.problem_id
  where p.canonical_id is not null;

  with moved as (
    update public.submissions s
    set problem_id = p.canonical_id
    from public.problems p
    where p.id = s.problem_id and p.canonical_id is not null
    returning 1
  )
  select pg_catalog.count(*) into v_moved from moved;

  with d as (
    delete from public.problem_progress pp
    using public.problems p
    where p.id = pp.problem_id and p.canonical_id is not null
    returning 1
  )
  select pg_catalog.count(*) into v_prog from d;

  with d as (
    delete from public.problem_ratings rr
    using public.problems p
    where p.id = rr.problem_id and p.canonical_id is not null
    returning 1
  )
  select pg_catalog.count(*) into v_rat from d;

  delete from public.problem_rating_stats st
  using public.problems p
  where p.id = st.problem_id and p.canonical_id is not null;

  delete from public.problem_rating_history h
  using public.problems p
  where p.id = h.problem_id and p.canonical_id is not null;

  for r in select user_id, problem_id from _affected_pairs loop
    perform public.recompute_problem_progress(r.user_id, r.problem_id);
    v_rebuilt := v_rebuilt + 1;
  end loop;

  perform public.recompute_ratings();

  return query select v_moved, v_rebuilt, v_prog, v_rat;
end;
$$;

revoke all on function public.recompute_problem_progress(uuid, bigint) from public;
revoke all on function public.canonicalize_existing_user_data() from public;
grant execute on function public.recompute_problem_progress(uuid, bigint) to service_role;
grant execute on function public.canonicalize_existing_user_data() to service_role;
