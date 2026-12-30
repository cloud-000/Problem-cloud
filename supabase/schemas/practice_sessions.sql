-- Practice sessions: a named, bounded grouping of a user's practice work.
--
-- Every user has exactly one always-present "root" session (`is_root = true`) —
-- the "practice freely" grouping that ungrouped work attaches to. It is created
-- with the profile (see handle_new_user) and behaves like any other session; it
-- is never listed in the hub, ended, or deleted. A user also explicitly starts
-- named sessions (snapshotting the current practice settings into `settings`),
-- practices, and ends them; multiple sessions may be active at once and the
-- client decides which one new submissions attach to. (`session_id = null` on a
-- submission now only means library work, which belongs to no session.)
--
-- The aggregate counters are maintained by the submissions trigger
-- (`handle_new_submission` in submissions.sql), so app code only ever inserts a
-- submission and updates session metadata (name/status/ended_at) — the counters
-- maintain themselves, mirroring the submissions → problem_progress model.

create table public.practice_sessions (
  id                 bigint generated always as identity primary key,
  user_id            uuid   references public.profiles(id) on delete cascade not null,
  -- The user's single "practice freely" session. Exactly one per user (enforced
  -- by a partial unique index below). Never renamed to root by clients: `is_root`
  -- is intentionally excluded from the client column-level update grant.
  is_root            boolean not null default false,
  preset_key         text check (
                       preset_key is null
                       or preset_key in ('core_mix', 'aime_10_plus', 'warm_up', 'stretch', 'other_contests')
                     ),
  goal_id            bigint references public.goals(id) on delete set null,
  is_ephemeral       boolean not null default false,
  name               text,                                  -- optional user label
  settings           jsonb  not null default '{}'::jsonb,   -- PracticeSettings snapshot
  -- In-progress problem: the one shown but not yet answered or skipped. Lets a
  -- resume continue that exact problem (with its elapsed time) instead of
  -- generating a new one. Cleared once the problem is answered/skipped (it then
  -- lives in `submissions`). `on delete set null` keeps it robust to problem deletes.
  --
  -- Test-format sessions (settings.format = 'test') reuse these two columns with a
  -- broader meaning: `current_problem_id` is the on-screen problem and
  -- `current_elapsed_ms` is the test-wide accumulated time (not per-problem). The
  -- per-problem draft answers themselves are kept client-side (localStorage) until
  -- the test is submitted, since grading is deferred and submissions are append-only.
  current_problem_id bigint references public.problems(id) on delete set null,
  current_elapsed_ms integer not null default 0,            -- time already spent on it
  current_position   integer not null default 0 check (current_position >= 0),
  status             text   not null default 'active'
                       check (status in ('active', 'ended')),
  started_at         timestamp with time zone not null default now(),
  ended_at           timestamp with time zone,
  last_active_at     timestamp with time zone not null default now(),
  -- trigger-maintained aggregate (mirrors problem_progress counters)
  times_seen         integer not null default 0,   -- all submissions incl. skips
  times_reviewed     integer not null default 0,   -- graded attempts (non-skip, known outcome)
  times_correct      integer not null default 0,
  times_skipped      integer not null default 0,
  total_time_ms      bigint  not null default 0,
  last_submission_at timestamp with time zone,
  entry_count        integer not null default 0,
  unfinished_count   integer not null default 0,
  created_at         timestamp with time zone not null default now(),
  updated_at         timestamp with time zone not null default now()
);

create index practice_sessions_user_idx on public.practice_sessions(user_id, status);

-- At most one root session per user.
create unique index practice_sessions_one_root_per_user
  on public.practice_sessions(user_id) where is_root;

-- At most one active session per built-in preset or per goal for a user.
create unique index practice_sessions_one_active_preset_per_user
  on public.practice_sessions(user_id, preset_key)
  where status = 'active' and preset_key is not null;

create unique index practice_sessions_one_active_goal_per_user
  on public.practice_sessions(user_id, goal_id)
  where status = 'active' and goal_id is not null;

create index practice_sessions_user_active_idx
  on public.practice_sessions(user_id, last_active_at desc)
  where status = 'active' and not is_root;

-- Enable Row Level Security (RLS)
alter table public.practice_sessions enable row level security;

-- Policies (user-owned; clients manage their own sessions' lifecycle).
create policy "Users can view their own sessions."
  on public.practice_sessions for select
  to authenticated
  using ( (select auth.uid()) = user_id );

create policy "Users can insert their own sessions."
  on public.practice_sessions for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and (
      goal_id is null
      or exists (
        select 1 from public.goals g
        where g.id = practice_sessions.goal_id and g.user_id = (select auth.uid())
      )
    )
  );

create policy "Users can update their own sessions."
  on public.practice_sessions for update
  to authenticated
  using ( (select auth.uid()) = user_id )
  with check (
    (select auth.uid()) = user_id
    and (
      goal_id is null
      or exists (
        select 1 from public.goals g
        where g.id = practice_sessions.goal_id and g.user_id = (select auth.uid())
      )
    )
  );

create policy "Users can delete their own sessions."
  on public.practice_sessions for delete
  to authenticated
  using ( (select auth.uid()) = user_id );

-- Grants. Clients may only UPDATE metadata columns; the counter columns are
-- written exclusively by the security-definer submissions trigger. The
-- column-level update grant keeps "counters are read-only to clients" (the same
-- intent as problem_progress) without blocking renames/ends.
grant select, insert, delete on public.practice_sessions to authenticated;
grant update (
  name,
  status,
  ended_at,
  settings,
  current_problem_id,
  current_elapsed_ms,
  updated_at,
  preset_key,
  goal_id,
  is_ephemeral,
  current_position,
  last_active_at
) on public.practice_sessions to authenticated;
grant all on public.practice_sessions to service_role;

-- Ordered per-session problem entries and attempt state (Practice v2).
create table public.practice_session_entries (
  id                 bigint generated always as identity primary key,
  user_id            uuid   references public.profiles(id) on delete cascade not null,
  session_id         bigint references public.practice_sessions(id) on delete cascade not null,
  position           integer not null check (position >= 1),
  problem_id         bigint references public.problems(id) on delete cascade not null,
  canonical_id       bigint not null,
  source_label       text   not null,
  status             text   not null default 'open'
                       check (status in ('open', 'solved', 'incorrect', 'revealed')),
  dismissed          boolean not null default false,
  draft_answer       text    not null default '',
  selected_choice    integer,
  eliminated_choices integer[] not null default '{}'::integer[],
  wrong_answers      text[]    not null default '{}'::text[],
  wrong_labels       text[]    not null default '{}'::text[],
  hints_used         integer   not null default 0 check (hints_used >= 0),
  assisted           boolean   not null default false,
  elapsed_ms         integer   not null default 0 check (elapsed_ms >= 0),
  submission_id      bigint references public.submissions(id) on delete set null,
  client_key         text,
  created_at         timestamp with time zone not null default now(),
  completed_at       timestamp with time zone,
  updated_at         timestamp with time zone not null default now(),
  unique (session_id, position)
);

create index practice_session_entries_user_session_idx
  on public.practice_session_entries(user_id, session_id, position);

create index practice_session_entries_unfinished_idx
  on public.practice_session_entries(session_id, position)
  where status = 'open' and not dismissed;

create unique index practice_session_entries_session_client_key_uidx
  on public.practice_session_entries(session_id, client_key)
  where client_key is not null;

alter table public.practice_session_entries enable row level security;

create policy "Users can view their own practice session entries."
  on public.practice_session_entries for select
  to authenticated
  using ( (select auth.uid()) = user_id );

create policy "Users can insert their own practice session entries."
  on public.practice_session_entries for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.practice_sessions s
      where s.id = session_id and s.user_id = (select auth.uid())
    )
  );

create policy "Users can update their own practice session entries."
  on public.practice_session_entries for update
  to authenticated
  using ( (select auth.uid()) = user_id )
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.practice_sessions s
      where s.id = session_id and s.user_id = (select auth.uid())
    )
  );

create policy "Users can delete their own practice session entries."
  on public.practice_session_entries for delete
  to authenticated
  using ( (select auth.uid()) = user_id );

grant select, insert, update, delete on public.practice_session_entries to authenticated;
grant all on public.practice_session_entries to service_role;

create or replace function public.handle_practice_session_entry_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old_open integer;
  v_new_open integer;
begin
  if TG_OP = 'INSERT' then
    v_new_open := case when new.status = 'open' and not new.dismissed then 1 else 0 end;
    update public.practice_sessions
    set
      entry_count      = entry_count + 1,
      unfinished_count = unfinished_count + v_new_open
    where id = new.session_id;
    return new;
  elsif TG_OP = 'DELETE' then
    v_old_open := case when old.status = 'open' and not old.dismissed then 1 else 0 end;
    update public.practice_sessions
    set
      entry_count      = greatest(0, entry_count - 1),
      unfinished_count = greatest(0, unfinished_count - v_old_open)
    where id = old.session_id;
    return old;
  elsif TG_OP = 'UPDATE' then
    v_old_open := case when old.status = 'open' and not old.dismissed then 1 else 0 end;
    v_new_open := case when new.status = 'open' and not new.dismissed then 1 else 0 end;
    if v_new_open <> v_old_open then
      update public.practice_sessions
      set unfinished_count = greatest(0, unfinished_count + (v_new_open - v_old_open))
      where id = new.session_id;
    end if;
    return new;
  end if;
  return null;
end;
$$;

create or replace trigger on_practice_session_entry_changed
  after insert or update of status, dismissed or delete on public.practice_session_entries
  for each row
  execute function public.handle_practice_session_entry_change();

-- Private per-user active practice session pointer (profiles is publicly readable).
create table public.practice_user_state (
  user_id           uuid primary key references public.profiles(id) on delete cascade,
  active_session_id bigint references public.practice_sessions(id) on delete set null,
  updated_at        timestamp with time zone not null default now()
);

alter table public.practice_user_state enable row level security;

create policy "Users can view their own practice user state."
  on public.practice_user_state for select
  to authenticated
  using ( (select auth.uid()) = user_id );

create policy "Users can insert their own practice user state."
  on public.practice_user_state for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and (
      active_session_id is null
      or exists (
        select 1 from public.practice_sessions s
        where s.id = active_session_id and s.user_id = (select auth.uid())
      )
    )
  );

create policy "Users can update their own practice user state."
  on public.practice_user_state for update
  to authenticated
  using ( (select auth.uid()) = user_id )
  with check (
    (select auth.uid()) = user_id
    and (
      active_session_id is null
      or exists (
        select 1 from public.practice_sessions s
        where s.id = active_session_id and s.user_id = (select auth.uid())
      )
    )
  );

create policy "Users can delete their own practice user state."
  on public.practice_user_state for delete
  to authenticated
  using ( (select auth.uid()) = user_id );

grant select, insert, update, delete on public.practice_user_state to authenticated;
grant all on public.practice_user_state to service_role;

create or replace function public.practice_append_entry(
  p_session_id bigint,
  p_position integer,
  p_problem_id bigint,
  p_canonical_id bigint,
  p_source_label text,
  p_client_key text default null
) returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_entry public.practice_session_entries;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  insert into public.practice_session_entries (
    user_id,
    session_id,
    position,
    problem_id,
    canonical_id,
    source_label,
    client_key
  ) values (
    v_uid,
    p_session_id,
    p_position,
    p_problem_id,
    p_canonical_id,
    p_source_label,
    p_client_key
  )
  returning * into v_entry;

  update public.practice_sessions
  set
    current_position = p_position,
    last_active_at = now(),
    updated_at = now()
  where id = p_session_id
    and user_id = v_uid;

  return to_jsonb(v_entry);
end;
$$;

revoke all on function public.practice_append_entry(bigint, integer, bigint, bigint, text, text) from public, anon;
grant execute on function public.practice_append_entry(bigint, integer, bigint, bigint, text, text) to authenticated;
