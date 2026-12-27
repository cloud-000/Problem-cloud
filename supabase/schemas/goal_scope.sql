-- Goal scope resolution: the single definition of "which problems does this
-- slice of the catalog contain, and can we grade them?"
--
-- The scope resolver uses three objects:
--
--   * `is_gradeable(...)`      — eligibility, as an immutable function.
--   * `canonical_placements`   — one row per (placement, canonical) carrying the
--                                placement's contest coordinates and the
--                                canonical's gradeability.
--   * `goal_scope_canonicals(scope)` — THE resolver. Every goal family goes
--                                through it, so no surface can invent a second
--                                answer to "what is in scope?".
--
-- Nothing here is goal-specific in its data: it reads only the world-readable
-- catalog (`problems`/`tests`), so it is `security invoker` throughout and adds
-- no new read surface. Goals-owned tables arrive in a later file.

-- Eligibility, defined once. The TypeScript twin is
-- `hasComparableAnswer` (`src/lib/problem-response.ts`) plus the trainer's
-- non-blank-statement floor; this function is the definition and that one is
-- the mirror. `choices` is overloaded — length 1 means the lone element IS the
-- answer key — so the only safe test of a usable key is that `answer_index`
-- actually indexes the array, which is what the range check below does for both
-- the multiple-choice and free-response spellings at once.
--
-- IMMUTABLE (not STABLE) on purpose: it reads no tables, only its arguments, so
-- it can be inlined into a view and used in an index expression later if the
-- denominator ever needs one.
create or replace function public.is_gradeable(
  p_statement     text,
  p_answer_status text,
  p_answer_index  integer,
  p_choices       text[]
) returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select p_statement is not null
     and p_statement <> ''
     and p_answer_status = 'known'
     and p_answer_index is not null
     and p_answer_index >= 0
     and p_answer_index < coalesce(pg_catalog.cardinality(p_choices), 0);
$$;

-- Expression covering index on (id, is_gradeable(...)): lets canonical
-- gradeability lookups resolve via an Index-Only Scan without visiting the
-- heap or detoasting `statement` and `choices`.
create index problems_id_gradeable_idx
  on public.problems (
    id,
    public.is_gradeable(statement, answer_status, answer_index, choices)
  );

create index problems_id_gradeable_true_idx
  on public.problems(id)
  where public.is_gradeable(statement, answer_status, answer_index, choices);

create index problems_canonical_gradeable_idx
  on public.problems(id)
  where canonical_id is null
    and public.is_gradeable(statement, answer_status, answer_index, choices);

create index problems_canonical_standalone_gradeable_idx
  on public.problems(id)
  where canonical_id is null
    and standalone
    and public.is_gradeable(statement, answer_status, answer_index, choices);

-- Fast C-level timezone validation: replaces scanning pg_catalog.pg_timezone_names
-- (~25ms of zoneinfo filesystem scans per call) with a direct timestamptz cast
-- check (<0.01ms).
create or replace function public.safe_timezone(p_tz text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_tz is null or pg_catalog.btrim(p_tz) = '' then
    return 'UTC';
  end if;
  perform timestamptz '2020-01-01 00:00:00+00' at time zone p_tz;
  return p_tz;
exception when invalid_parameter_value then
  return 'UTC';
end;
$$;

-- One row per catalog placement, resolved to the canonical it shares state with.
-- A canonical with no aliases contributes exactly one row; a duplicated problem
-- contributes one row per test it appears under, all carrying the same
-- `canonical_id`.
--
-- Placement and canonical rows supply different facts:
--
--   * contest coordinates (series/division/format/year) and `topic` come from
--     the PLACEMENT — the whole point is that a canonical can be reached
--     through a test it does not itself live under;
--   * `gradeable` comes from the CANONICAL — an alias is its own `problems` row
--     with its own statement and choices, but practice always serves the
--     canonical, so the canonical's answer decides whether the problem can be
--     graded at all.
--
-- Deliberately NOT filtered to gradeable rows: eligibility applies to the set
-- family only, and event families must still resolve scope for work done
-- on a problem whose answer has since been withdrawn.
create or replace view public.canonical_placements
with (security_invoker = on) as
select
  coalesce(p.canonical_id, p.id) as canonical_id,
  p.id                           as placement_id,
  p.test_id,
  t.series_id,
  t.division,
  t.format,
  t.year,
  p.topic,
  public.is_gradeable(c.statement, c.answer_status, c.answer_index, c.choices) as gradeable,
  p.n
from public.problems p
left join public.tests t on t.id = p.test_id
-- The canonical row itself. An inner join is correct: `canonical_id` is a real
-- FK, so this only ever drops a row whose canonical vanished mid-transaction.
join public.problems c on c.id = coalesce(p.canonical_id, p.id);

-- NOTE: pgdelta DROP+CREATEs a view on any body change and does NOT re-emit its
-- grants. Any regenerated migration touching this view must re-add the grant by
-- hand.
grant select on public.canonical_placements to authenticated;

-- THE scope resolver. Takes a `GoalScope` — structurally
-- the practice Track — and answers, for every canonical the scope reaches,
-- whether it is gradeable.
--
--   {"topic": [...], "seriesIds": ["7", ...],
--    "seriesScopes": {"7": {"divisions": [...], "formats": [...],
--                           "problemNumbers": [21, 25],
--                           "yearRange": [2010, 2024]}}}
--
-- Semantics, in the order the WHERE clause states them:
--
--   * a semi-join, not a join: the question is *does this canonical have any
--     placement satisfying the scope?* Joining placements to events instead
--     would fan one submission into N rows and break every count;
--   * series clauses are OR-ed, each AND-ed with its OWN divisions/formats,
--     optional 1-based problemNumbers range (stored as problems.n + 1;
--     matched against the placement's 0-based n), and optional inclusive
--     yearRange on tests.year, so a division, #21–25, or 2010–2024 chosen
--     for one series never filters another with a different vocabulary,
--     number line, or year span. This mirrors `seriesScopeFilter` in
--     `src/lib/trainer.ts`, and where they disagree, THIS is right and the
--     client is the bug;
--   * topic narrows the result across all clauses;
--   * an empty axis means no narrowing on that axis. An empty scope therefore
--     selects the whole catalog, which is the intended reading of a Track with
--     nothing chosen.
--
-- `gradeable` is returned rather than applied: the set family filters on it to
-- build its denominator, and the event families ignore it.
--
-- Returned as a set-returning function rather than a view with a scope column
-- so that a batched, multi-scope family RPC can call it once per scope via
-- LATERAL and still issue one round trip.
create or replace function public.goal_scope_canonicals(p_scope jsonb)
returns table (canonical_id bigint, gradeable boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  with scope as (
    select
      coalesce(p_scope -> 'topic',        '[]'::jsonb) as topics,
      coalesce(p_scope -> 'seriesIds',    '[]'::jsonb) as series_ids,
      coalesce(p_scope -> 'seriesScopes', '{}'::jsonb) as series_scopes
  ),
  -- One row per selected series: the OR-ed clauses, each carrying its own
  -- division/format vocabulary, optional 1-based problem-number range, and
  -- optional inclusive year range.
  clauses as (
    select
      sid::bigint as series_id,
      (select pg_catalog.array_agg(d)
         from pg_catalog.jsonb_array_elements_text(
           coalesce(s.series_scopes -> sid -> 'divisions', '[]'::jsonb)) d) as divisions,
      (select pg_catalog.array_agg(f)
         from pg_catalog.jsonb_array_elements_text(
           coalesce(s.series_scopes -> sid -> 'formats', '[]'::jsonb)) f) as formats,
      case
        when pg_catalog.jsonb_typeof(s.series_scopes -> sid -> 'problemNumbers') = 'array'
         and pg_catalog.jsonb_array_length(s.series_scopes -> sid -> 'problemNumbers') = 2
        then (s.series_scopes -> sid -> 'problemNumbers' ->> 0)::integer
      end as n_lo,
      case
        when pg_catalog.jsonb_typeof(s.series_scopes -> sid -> 'problemNumbers') = 'array'
         and pg_catalog.jsonb_array_length(s.series_scopes -> sid -> 'problemNumbers') = 2
        then (s.series_scopes -> sid -> 'problemNumbers' ->> 1)::integer
      end as n_hi,
      case
        when pg_catalog.jsonb_typeof(s.series_scopes -> sid -> 'yearRange') = 'array'
         and pg_catalog.jsonb_array_length(s.series_scopes -> sid -> 'yearRange') = 2
        then (s.series_scopes -> sid -> 'yearRange' ->> 0)::integer
      end as year_lo,
      case
        when pg_catalog.jsonb_typeof(s.series_scopes -> sid -> 'yearRange') = 'array'
         and pg_catalog.jsonb_array_length(s.series_scopes -> sid -> 'yearRange') = 2
        then (s.series_scopes -> sid -> 'yearRange' ->> 1)::integer
      end as year_hi
    from scope s, pg_catalog.jsonb_array_elements_text(s.series_ids) as sid
    -- Scope is user-authored JSON reaching us through a jsonb column, so a
    -- non-numeric id must be skipped rather than raise: one malformed entry
    -- would otherwise fail the whole goals list.
    where sid ~ '^-?[0-9]+$'
  ),
  filters as (
    select
      (select pg_catalog.array_agg(t)
         from pg_catalog.jsonb_array_elements_text(s.topics) t) as topics,
      (select pg_catalog.count(*) from clauses) as clause_count
    from scope s
  ),
  matched as (
    -- Completely empty scope: canonicals directly without scanning aliases.
    select p.id as canonical_id
    from filters f
    join public.problems p on p.canonical_id is null
    where f.clause_count = 0 and f.topics is null

    union all

    -- Topic-only scope: scan matching topic placements and deduplicate.
    select distinct coalesce(p.canonical_id, p.id) as canonical_id
    from filters f
    join public.problems p on p.topic = any(f.topics)
    where f.clause_count = 0 and f.topics is not null

    union all

    -- Series-scoped: drive from clauses -> tests -> problems.
    select distinct coalesce(p.canonical_id, p.id) as canonical_id
    from filters f
    join clauses cl on f.clause_count > 0
    join public.tests t
      on t.series_id = cl.series_id
     and (cl.divisions is null or t.division = any(cl.divisions))
     and (cl.formats   is null or t.format   = any(cl.formats))
     and (
       cl.year_lo is null or cl.year_hi is null
       or (t.year is not null and t.year >= cl.year_lo and t.year <= cl.year_hi)
     )
    join public.problems p
      on p.test_id = t.id
     and (f.topics is null or p.topic = any(f.topics))
     and (
       cl.n_lo is null or cl.n_hi is null
       or (p.n >= cl.n_lo - 1 and p.n <= cl.n_hi - 1)
     )
  )
  select
    m.canonical_id,
    exists (
      select 1
      from public.problems c
      where c.id = m.canonical_id
        and public.is_gradeable(c.statement, c.answer_status, c.answer_index, c.choices)
    ) as gradeable
  from matched m;
$$;

-- Lightweight scope filter for event-based goal families (window / volume /
-- streak): filters an already-small array of the user's submitted canonical IDs
-- instead of scanning the entire 31k+ catalog or evaluating `is_gradeable`.
-- Implemented in PL/pgSQL so Postgres executes ONLY the active branch (empty,
-- topic-only, or series-scoped) instead of planning all three branches.
create or replace function public.goal_scope_filter_canonicals(
  p_scope         jsonb,
  p_canonical_ids bigint[]
) returns table (canonical_id bigint)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_topics       text[];
  v_has_series   boolean;
begin
  if p_canonical_ids is null or pg_catalog.cardinality(p_canonical_ids) = 0 then
    return;
  end if;

  select pg_catalog.array_agg(t) into v_topics
  from pg_catalog.jsonb_array_elements_text(coalesce(p_scope -> 'topic', '[]'::jsonb)) t;

  select exists (
    select 1
    from pg_catalog.jsonb_array_elements_text(coalesce(p_scope -> 'seriesIds', '[]'::jsonb)) sid
    where sid ~ '^-?[0-9]+$'
  ) into v_has_series;

  -- Empty scope: every submitted canonical matches with zero catalog scan.
  if not v_has_series and v_topics is null then
    return query
    select distinct u.cid
    from unnest(p_canonical_ids) as u(cid);
    return;
  end if;

  -- Topic-only scope: indexed lookup on just the submitted canonicals.
  if not v_has_series then
    return query
    select distinct coalesce(p.canonical_id, p.id)
    from public.problems p
    where coalesce(p.canonical_id, p.id) = any(p_canonical_ids)
      and p.topic = any(v_topics);
    return;
  end if;

  -- Series-scoped: indexed lookup on submitted canonicals -> tests -> clauses.
  return query
  with clauses as (
    select
      sid::bigint as series_id,
      (select pg_catalog.array_agg(d)
         from pg_catalog.jsonb_array_elements_text(
           coalesce(p_scope -> 'seriesScopes' -> sid -> 'divisions', '[]'::jsonb)) d) as divisions,
      (select pg_catalog.array_agg(f)
         from pg_catalog.jsonb_array_elements_text(
           coalesce(p_scope -> 'seriesScopes' -> sid -> 'formats', '[]'::jsonb)) f) as formats,
      case
        when pg_catalog.jsonb_typeof(p_scope -> 'seriesScopes' -> sid -> 'problemNumbers') = 'array'
         and pg_catalog.jsonb_array_length(p_scope -> 'seriesScopes' -> sid -> 'problemNumbers') = 2
        then (p_scope -> 'seriesScopes' -> sid -> 'problemNumbers' ->> 0)::integer
      end as n_lo,
      case
        when pg_catalog.jsonb_typeof(p_scope -> 'seriesScopes' -> sid -> 'problemNumbers') = 'array'
         and pg_catalog.jsonb_array_length(p_scope -> 'seriesScopes' -> sid -> 'problemNumbers') = 2
        then (p_scope -> 'seriesScopes' -> sid -> 'problemNumbers' ->> 1)::integer
      end as n_hi,
      case
        when pg_catalog.jsonb_typeof(p_scope -> 'seriesScopes' -> sid -> 'yearRange') = 'array'
         and pg_catalog.jsonb_array_length(p_scope -> 'seriesScopes' -> sid -> 'yearRange') = 2
        then (p_scope -> 'seriesScopes' -> sid -> 'yearRange' ->> 0)::integer
      end as year_lo,
      case
        when pg_catalog.jsonb_typeof(p_scope -> 'seriesScopes' -> sid -> 'yearRange') = 'array'
         and pg_catalog.jsonb_array_length(p_scope -> 'seriesScopes' -> sid -> 'yearRange') = 2
        then (p_scope -> 'seriesScopes' -> sid -> 'yearRange' ->> 1)::integer
      end as year_hi
    from pg_catalog.jsonb_array_elements_text(coalesce(p_scope -> 'seriesIds', '[]'::jsonb)) as sid
    where sid ~ '^-?[0-9]+$'
  )
  select distinct coalesce(p.canonical_id, p.id)
  from public.problems p
  join public.tests t on t.id = p.test_id
  join clauses cl
    on t.series_id = cl.series_id
   and (cl.divisions is null or t.division = any(cl.divisions))
   and (cl.formats   is null or t.format   = any(cl.formats))
   and (
     cl.year_lo is null or cl.year_hi is null
     or (t.year is not null and t.year >= cl.year_lo and t.year <= cl.year_hi)
   )
   and (
     cl.n_lo is null or cl.n_hi is null
     or (p.n >= cl.n_lo - 1 and p.n <= cl.n_hi - 1)
   )
  where coalesce(p.canonical_id, p.id) = any(p_canonical_ids)
    and (v_topics is null or p.topic = any(v_topics));
end;
$$;

grant execute on function public.is_gradeable(text, text, integer, text[])
  to authenticated;
grant execute on function public.safe_timezone(text) to authenticated;
grant execute on function public.goal_scope_canonicals(jsonb) to authenticated;
grant execute on function public.goal_scope_filter_canonicals(jsonb, bigint[]) to authenticated;
