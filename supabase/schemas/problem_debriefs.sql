-- Per-(user, canonical problem) post-problem debrief and blind re-solve queue.
--
-- Kept separate from trigger-owned `problem_progress` so students can write
-- their own bottleneck tag, 1-line "trigger -> idea" takeaway, and re-solve
-- cooldown directly under self-only RLS without weakening `problem_progress`.

create table public.problem_debriefs (
  user_id          uuid   references public.profiles(id) on delete cascade not null,
  problem_id       bigint references public.problems(id) on delete cascade not null,
  bottleneck       text   check (bottleneck in (
                            'clean',
                            'slow_approach',
                            'missed_insight',
                            'missing_technique',
                            'algebra_slip',
                            'misread',
                            'time_out'
                          )),
  takeaway         text,
  requeue_after    timestamp with time zone,
  requeue_reason   text   check (requeue_reason in (
                            'missed',
                            'skipped',
                            'slow',
                            'hinted',
                            'manual'
                          )),
  bookmarked       boolean not null default false,
  last_debriefed_at timestamp with time zone,
  created_at       timestamp with time zone not null default now(),
  updated_at       timestamp with time zone not null default now(),
  primary key (user_id, problem_id)
);

create index problem_debriefs_user_requeue_idx
  on public.problem_debriefs(user_id, requeue_after)
  where requeue_after is not null;

create index problem_debriefs_user_bookmarked_idx
  on public.problem_debriefs(user_id)
  where bookmarked;

create index problem_debriefs_user_updated_idx
  on public.problem_debriefs(user_id, updated_at desc);

-- Keep debrief rows anchored to the canonical problem when an alias id is sent.
create or replace function public.canonicalize_problem_debrief_problem()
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
  new.updated_at := now();
  return new;
end;
$$;

create or replace trigger a_canonicalize_problem_debrief
  before insert or update on public.problem_debriefs
  for each row
  execute function public.canonicalize_problem_debrief_problem();

alter table public.problem_debriefs enable row level security;

create policy "Users can view their own debriefs."
  on public.problem_debriefs for select
  to authenticated
  using ( (select auth.uid()) = user_id );

create policy "Users can insert their own debriefs."
  on public.problem_debriefs for insert
  to authenticated
  with check ( (select auth.uid()) = user_id );

create policy "Users can update their own debriefs."
  on public.problem_debriefs for update
  to authenticated
  using ( (select auth.uid()) = user_id )
  with check ( (select auth.uid()) = user_id );

create policy "Users can delete their own debriefs."
  on public.problem_debriefs for delete
  to authenticated
  using ( (select auth.uid()) = user_id );

grant select, insert, update, delete on public.problem_debriefs to authenticated;
grant all on public.problem_debriefs to service_role;
