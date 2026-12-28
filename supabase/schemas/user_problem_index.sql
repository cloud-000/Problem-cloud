-- Caller-scoped catalog read model. Loaded LAST (after both submissions.sql and
-- ratings.sql) because it sits atop both: it flattens per-user progress AND the
-- live Glicko problem rating beside each catalog problem. Keeping it here avoids
-- a circular file dependency -- submissions.sql cannot reference problem_ratings
-- (defined later in ratings.sql), and ratings.sql's triggers need the submissions
-- table, so neither file can host a view spanning both.

-- Filter-oriented read model: one row per catalog problem with the current
-- caller's factual, scheduling, mastery and plan state flattened beside it.
-- This is not a second source of truth; every state column comes from
-- problem_progress and missing rows are normalized to zero activity/null intent.
create or replace view public.user_problem_index
with (security_invoker = on) as
select
  p.id as problem_id,
  p.n,
  p.test_id,
  t.series_id,
  t.division,
  t.format,
  t.year,
  p.topic,
  p.tags,
  p.difficulty,
  -- Live Glicko difficulty: the canonical's overall-scope problem rating (the
  -- authored `p.difficulty` column is dead -- every row is 0). NULL until the
  -- problem earns its first graded submission. The library Difficulty slider
  -- filters on this; see fetchProblems in src/lib/library.ts.
  pr.rating,
  p.quality,
  p.verified,
  p.is_computational,
  p.response_kind,
  p.answer_status,
  p.answer_index,
  (p.statement is not null) as has_statement,
  (p.choices is not null) as has_choices,
  (coalesce(cardinality(p.official_solutions), 0) > 0) as has_solution,
  coalesce(pp.times_seen, 0) as times_seen,
  coalesce(pp.times_reviewed, 0) as times_reviewed,
  coalesce(pp.times_correct, 0) as times_correct,
  coalesce(pp.times_skipped, 0) as times_skipped,
  coalesce(pp.total_time_ms, 0) as total_time_ms,
  pp.last_submission_at,
  pp.last_reviewed_at,
  pp.last_correct,
  pp.next_review_at,
  coalesce(pp.solved, false) as solved,
  pp.mastery,
  pp.engagement,
  coalesce(pp.engagement = 'ignored', false) as is_ignored,
  pd.requeue_after,
  pd.requeue_reason,
  pd.bottleneck,
  pd.takeaway,
  coalesce(pd.bookmarked, false) as bookmarked,
  case
    when coalesce(pp.times_seen, 0) = 0 then 'unseen'
    when not coalesce(pp.solved, false) or pp.last_correct is false then 'needs_work'
    when pd.requeue_after is not null then 'in_review'
    else 'mastered'
  end as review_status,
  -- The canonical this row shares state with (NULL when it is its own canonical).
  -- NOTE: pgdelta recreates this view (DROP+CREATE, never CREATE OR REPLACE) on any
  -- body change, which DROPS the grant below. The generated migration must re-add
  -- `grant select ... to authenticated` by hand -- pgdelta will not re-emit an
  -- otherwise-unchanged grant after the DROP.
  p.canonical_id,
  (p.standalone and coalesce(cp.standalone, true)) as standalone,
  coalesce(p.coupling_kind, cp.coupling_kind) as coupling_kind,
  p.bundle_key,
  t.coupling_mode
from public.problems p
left join public.problems cp on cp.id = p.canonical_id
left join public.tests t on t.id = p.test_id
-- Progress is keyed on the canonical, so an alias placement reflects the shared
-- progress of the real problem (submissions are canonicalized on insert, so an
-- alias never accrues its own progress row anyway).
left join public.problem_progress pp
  on pp.problem_id = coalesce(p.canonical_id, p.id) and pp.user_id = (select auth.uid())
-- Review/debrief/bookmark state is keyed on the canonical too.
left join public.problem_debriefs pd
  on pd.problem_id = coalesce(p.canonical_id, p.id) and pd.user_id = (select auth.uid())
-- Rating is keyed on the canonical too, so an alias placement reflects the shared
-- problem's live Glicko difficulty. `problem_ratings` is world-readable.
left join public.problem_ratings pr
  on pr.problem_id = coalesce(p.canonical_id, p.id) and pr.scope = 'overall';

revoke all on public.user_problem_index from public, anon;
grant select on public.user_problem_index to authenticated;

-- Current all-time snapshot for the Progress page. Factual time-ranged analytics
-- remain backed only by submission_facts/progress_breakdown.
create or replace function public.problem_state_summary(
  p_series_id bigint default null
) returns table (
  total bigint,
  unseen bigint,
  seen bigint,
  attempted bigint,
  skipped_only bigint,
  review_due bigint,
  unassessed bigint,
  needs_work bigint,
  learning bigint,
  confident bigint,
  no_plan bigint,
  working bigint,
  revisit bigint,
  later bigint,
  ignored bigint
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid           uuid := auth.uid();
  v_total         bigint := 0;
  v_seen          bigint := 0;
  v_attempted     bigint := 0;
  v_skipped_only  bigint := 0;
  v_review_due    bigint := 0;
  v_needs_work    bigint := 0;
  v_learning      bigint := 0;
  v_confident     bigint := 0;
  v_working       bigint := 0;
  v_revisit       bigint := 0;
  v_later         bigint := 0;
  v_ignored       bigint := 0;
begin
  if p_series_id is null then
    select
      coalesce((select pg_catalog.sum(t.problem_count)::bigint from public.tests t), 0)
      + (select pg_catalog.count(*) from public.problems p where p.test_id is null)
    into v_total;

    select
      pg_catalog.count(*) filter (where pp.times_seen > 0),
      pg_catalog.count(*) filter (where pp.times_reviewed > 0),
      pg_catalog.count(*) filter (where pp.times_seen > 0 and pp.times_reviewed = 0),
      pg_catalog.count(*) filter (where pp.mastery = 'needs_work'),
      pg_catalog.count(*) filter (where pp.mastery = 'learning'),
      pg_catalog.count(*) filter (where pp.mastery = 'confident'),
      pg_catalog.count(*) filter (where pp.engagement = 'working'),
      pg_catalog.count(*) filter (where pp.engagement = 'revisit'),
      pg_catalog.count(*) filter (where pp.engagement = 'later'),
      pg_catalog.count(*) filter (where pp.engagement = 'ignored')
    into
      v_seen, v_attempted, v_skipped_only,
      v_needs_work, v_learning, v_confident,
      v_working, v_revisit, v_later, v_ignored
    from public.problem_progress pp
    join public.problems p on coalesce(p.canonical_id, p.id) = pp.problem_id
    where pp.user_id = v_uid;

    select pg_catalog.count(*)
    into v_review_due
    from public.problem_debriefs pd
    join public.problems p on coalesce(p.canonical_id, p.id) = pd.problem_id
    where pd.user_id = v_uid
      and pd.requeue_after <= now();
  else
    select coalesce(pg_catalog.sum(t.problem_count), 0)::bigint
    into v_total
    from public.tests t
    where t.series_id = p_series_id;

    select
      pg_catalog.count(*) filter (where pp.times_seen > 0),
      pg_catalog.count(*) filter (where pp.times_reviewed > 0),
      pg_catalog.count(*) filter (where pp.times_seen > 0 and pp.times_reviewed = 0),
      pg_catalog.count(*) filter (where pp.mastery = 'needs_work'),
      pg_catalog.count(*) filter (where pp.mastery = 'learning'),
      pg_catalog.count(*) filter (where pp.mastery = 'confident'),
      pg_catalog.count(*) filter (where pp.engagement = 'working'),
      pg_catalog.count(*) filter (where pp.engagement = 'revisit'),
      pg_catalog.count(*) filter (where pp.engagement = 'later'),
      pg_catalog.count(*) filter (where pp.engagement = 'ignored')
    into
      v_seen, v_attempted, v_skipped_only,
      v_needs_work, v_learning, v_confident,
      v_working, v_revisit, v_later, v_ignored
    from public.problem_progress pp
    join public.problems p on coalesce(p.canonical_id, p.id) = pp.problem_id
    join public.tests t on t.id = p.test_id and t.series_id = p_series_id
    where pp.user_id = v_uid;

    select pg_catalog.count(*)
    into v_review_due
    from public.problem_debriefs pd
    join public.problems p on coalesce(p.canonical_id, p.id) = pd.problem_id
    join public.tests t on t.id = p.test_id and t.series_id = p_series_id
    where pd.user_id = v_uid
      and pd.requeue_after <= now();
  end if;

  total        := v_total;
  unseen       := greatest(0::bigint, v_total - v_seen);
  seen         := v_seen;
  attempted    := v_attempted;
  skipped_only := v_skipped_only;
  review_due   := v_review_due;
  unassessed   := greatest(0::bigint, v_total - (v_needs_work + v_learning + v_confident));
  needs_work   := v_needs_work;
  learning     := v_learning;
  confident    := v_confident;
  no_plan      := greatest(0::bigint, v_total - (v_working + v_revisit + v_later + v_ignored));
  working      := v_working;
  revisit      := v_revisit;
  later        := v_later;
  ignored      := v_ignored;
  return next;
end;
$$;

grant execute on function public.problem_state_summary(bigint) to authenticated;

-- Single-RTT practice draw RPC replacing multi-RTT count + offset + hydrate waterfalls.
create or replace function public.draw_practice_problems(p_params jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid               uuid := auth.uid();
  v_limit             integer := least(50, greatest(1, coalesce((p_params ->> 'limit')::integer, 1)));
  v_oldest            boolean := coalesce(p_params ->> 'historyOrder', 'random') = 'oldest';
  v_adaptive          boolean := coalesce((p_params ->> 'adaptive')::boolean, false);
  v_rating_lo         double precision := case
    when jsonb_typeof(p_params -> 'ratingBand') = 'array' and jsonb_array_length(p_params -> 'ratingBand') = 2
    then (p_params -> 'ratingBand' ->> 0)::double precision
  end;
  v_rating_hi         double precision := case
    when jsonb_typeof(p_params -> 'ratingBand') = 'array' and jsonb_array_length(p_params -> 'ratingBand') = 2
    then (p_params -> 'ratingBand' ->> 1)::double precision
  end;
  v_rating_center     double precision := (p_params ->> 'ratingCenter')::double precision;
  v_answer_avail      text := coalesce(p_params ->> 'answerAvailability', 'with');
  v_solution_avail    text := coalesce(p_params ->> 'solutionAvailability', 'any');
  v_include_non_standalone boolean := case
    when jsonb_typeof(p_params -> 'includeNonStandalone') = 'boolean'
    then (p_params ->> 'includeNonStandalone')::boolean
    else false
  end;
  v_verified_only     boolean := coalesce((p_params ->> 'verifiedOnly')::boolean, false);
  v_computational     boolean := case when p_params ? 'computational' and jsonb_typeof(p_params -> 'computational') = 'boolean'
    then (p_params ->> 'computational')::boolean end;
  v_topics            text[] := (
    select pg_catalog.array_agg(x)
    from pg_catalog.jsonb_array_elements_text(coalesce(p_params -> 'topic', '[]'::jsonb)) x
  );
  v_tags              text[] := (
    select pg_catalog.array_agg(x)
    from pg_catalog.jsonb_array_elements_text(coalesce(p_params -> 'tags', '[]'::jsonb)) x
  );
  v_tag_match         text := case when p_params ->> 'tagMatch' = 'all' then 'all' else 'any' end;
  v_tag_groups        jsonb := case
    when jsonb_typeof(p_params -> 'tagGroups') = 'array' and jsonb_array_length(p_params -> 'tagGroups') > 0
    then p_params -> 'tagGroups'
    else null
  end;
  v_has_tags          boolean := (v_tags is not null and cardinality(v_tags) > 0) or v_tag_groups is not null;
  v_has_series        boolean := exists (
    select 1
    from pg_catalog.jsonb_array_elements_text(coalesce(p_params -> 'seriesIds', '[]'::jsonb)) sid
    where sid ~ '^-?[0-9]+$'
  );
  v_seen_lo           integer := case when jsonb_typeof(p_params -> 'timesSeen') = 'array' then (p_params -> 'timesSeen' ->> 0)::integer end;
  v_seen_hi           integer := case when jsonb_typeof(p_params -> 'timesSeen') = 'array' then (p_params -> 'timesSeen' ->> 1)::integer end;
  v_rev_lo            integer := case when jsonb_typeof(p_params -> 'timesReviewed') = 'array' then (p_params -> 'timesReviewed' ->> 0)::integer end;
  v_rev_hi            integer := case when jsonb_typeof(p_params -> 'timesReviewed') = 'array' then (p_params -> 'timesReviewed' ->> 1)::integer end;
  v_cor_lo            integer := case when jsonb_typeof(p_params -> 'timesCorrect') = 'array' then (p_params -> 'timesCorrect' ->> 0)::integer end;
  v_cor_hi            integer := case when jsonb_typeof(p_params -> 'timesCorrect') = 'array' then (p_params -> 'timesCorrect' ->> 1)::integer end;
  v_skip_lo           integer := case when jsonb_typeof(p_params -> 'timesSkipped') = 'array' then (p_params -> 'timesSkipped' ->> 0)::integer end;
  v_skip_hi           integer := case when jsonb_typeof(p_params -> 'timesSkipped') = 'array' then (p_params -> 'timesSkipped' ->> 1)::integer end;
  v_last_cutoff       timestamptz := (p_params ->> 'lastSubmissionCutoff')::timestamptz;
  v_last_window       text := coalesce(p_params ->> 'lastSubmissionWindow', 'outside');
  v_last_outcome      text := coalesce(p_params ->> 'lastOutcome', 'any');
  v_history_eng       text := nullif(p_params ->> 'historyEngagement', '');
  v_mastery_all       text[] := (
    select pg_catalog.array_agg(x)
    from pg_catalog.jsonb_array_elements_text(coalesce(p_params -> 'mastery', '[]'::jsonb)) x
  );
  v_mastery_null      boolean := 'unassessed' = any(coalesce(v_mastery_all, '{}'::text[]));
  v_mastery_vals      text[] := (
    select pg_catalog.array_agg(x)
    from unnest(coalesce(v_mastery_all, '{}'::text[])) x
    where x <> 'unassessed'
  );
  v_exclude_ids       bigint[] := coalesce((
    select pg_catalog.array_agg(x::bigint)
    from pg_catalog.jsonb_array_elements_text(coalesce(p_params -> 'excludeIds', '[]'::jsonb)) x
    where x ~ '^-?[0-9]+$'
  ), '{}'::bigint[]);
  v_need_heap_filter  boolean := (
    v_topics is not null
    or v_has_tags
    or v_verified_only
    or v_computational is not null
    or v_answer_avail <> 'with'
    or v_solution_avail <> 'any'
  );
  v_picked_ids        bigint[] := '{}'::bigint[];
  v_picked_canonicals bigint[] := '{}'::bigint[];
  v_pass_ids          bigint[];
  v_pass_canonicals   bigint[];
  v_need              integer;
  v_result            jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  -- Fast path: unscoped + rating band + answerAvailability = 'with' + no
  -- heap-only filters + standalone-only -> pure index-only scan on
  -- problem_ratings_scope_rating_idx + problems_canonical_standalone_gradeable_idx
  -- (0 heap/TOAST fetches for candidates!).
  if not v_has_series and v_rating_lo is not null and v_rating_hi is not null and not v_need_heap_filter and not v_include_non_standalone then
    with chosen as (
      select pr.problem_id, pr.problem_id as canonical_id
      from public.problem_ratings pr
      left join public.problem_progress pp
        on pp.problem_id = pr.problem_id and pp.user_id = v_uid
      where pr.scope = 'overall'
        and pr.rating >= v_rating_lo and pr.rating <= v_rating_hi
        and exists (
          select 1 from public.problems c
          where c.id = pr.problem_id
            and c.canonical_id is null
            and c.standalone
            and public.is_gradeable(c.statement, c.answer_status, c.answer_index, c.choices)
        )
        and (cardinality(v_exclude_ids) = 0 or not (pr.problem_id = any(v_exclude_ids)))
        and (v_seen_lo is null or (coalesce(pp.times_seen, 0) >= v_seen_lo and coalesce(pp.times_seen, 0) <= v_seen_hi))
        and (v_rev_lo is null or (coalesce(pp.times_reviewed, 0) >= v_rev_lo and coalesce(pp.times_reviewed, 0) <= v_rev_hi))
        and (v_cor_lo is null or (coalesce(pp.times_correct, 0) >= v_cor_lo and coalesce(pp.times_correct, 0) <= v_cor_hi))
        and (v_skip_lo is null or (coalesce(pp.times_skipped, 0) >= v_skip_lo and coalesce(pp.times_skipped, 0) <= v_skip_hi))
        and (v_last_cutoff is null or (
          case v_last_window
            when 'within' then pp.last_submission_at >= v_last_cutoff
            else pp.last_submission_at is null or pp.last_submission_at < v_last_cutoff
          end
        ))
        and (v_last_outcome = 'any'
             or (v_last_outcome = 'correct' and pp.last_correct is true)
             or (v_last_outcome = 'incorrect' and pp.last_correct is false))
        and (
          v_mastery_all is null
          or (v_mastery_null and pp.mastery is null)
          or (v_mastery_vals is not null and pp.mastery = any(v_mastery_vals))
        )
        and (
          case when v_history_eng is not null then pp.engagement = v_history_eng
               else coalesce(pp.engagement = 'ignored', false) = false
          end
        )
      order by
        case when v_oldest then pp.last_submission_at end asc nulls first,
        case when v_oldest then pr.problem_id end asc,
        random()
      limit v_limit
    )
    select
      coalesce(pg_catalog.array_agg(problem_id), '{}'::bigint[]),
      coalesce(pg_catalog.array_agg(canonical_id), '{}'::bigint[])
    into v_pass_ids, v_pass_canonicals
    from chosen;
  else
  -- General Pass 1 (scoped by series or heap-filtered)
  with series_clauses as (
    select
      sid::bigint as series_id,
      (select pg_catalog.array_agg(d)
         from pg_catalog.jsonb_array_elements_text(
           coalesce(p_params -> 'seriesScopes' -> sid -> 'divisions', '[]'::jsonb)) d) as divisions,
      (select pg_catalog.array_agg(f)
         from pg_catalog.jsonb_array_elements_text(
           coalesce(p_params -> 'seriesScopes' -> sid -> 'formats', '[]'::jsonb)) f) as formats,
      case
        when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'problemNumbers') = 'array'
         and jsonb_array_length(p_params -> 'seriesScopes' -> sid -> 'problemNumbers') = 2
        then (p_params -> 'seriesScopes' -> sid -> 'problemNumbers' ->> 0)::integer
      end as n_lo,
      case
        when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'problemNumbers') = 'array'
         and jsonb_array_length(p_params -> 'seriesScopes' -> sid -> 'problemNumbers') = 2
        then (p_params -> 'seriesScopes' -> sid -> 'problemNumbers' ->> 1)::integer
      end as n_hi,
      case
        when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'yearRange') = 'array'
         and jsonb_array_length(p_params -> 'seriesScopes' -> sid -> 'yearRange') = 2
        then (p_params -> 'seriesScopes' -> sid -> 'yearRange' ->> 0)::integer
      end as year_lo,
      case
        when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'yearRange') = 'array'
         and jsonb_array_length(p_params -> 'seriesScopes' -> sid -> 'yearRange') = 2
        then (p_params -> 'seriesScopes' -> sid -> 'yearRange' ->> 1)::integer
      end as year_hi
    from pg_catalog.jsonb_array_elements_text(coalesce(p_params -> 'seriesIds', '[]'::jsonb)) as sid
    where sid ~ '^-?[0-9]+$'
  ),
  scoped_ids as (
    -- Branch A: Unscoped by series + rating band -> drive from problem_ratings_scope_rating_idx
    select p.id as problem_id, p.id as canonical_id
    from public.problem_ratings pr
    join public.problems p on p.id = pr.problem_id and p.canonical_id is null
    where not v_has_series
      and v_rating_lo is not null and v_rating_hi is not null
      and pr.scope = 'overall'
      and pr.rating >= v_rating_lo and pr.rating <= v_rating_hi
      and (v_include_non_standalone or p.standalone)
      and (not v_has_tags or v_tags is null or p.tags && v_tags)

    union all

    -- Branch B: Unscoped by series + no rating band + answerAvailability = 'with'
    -- -> drive from partial index problems_canonical_standalone_gradeable_idx (or problems_tags_gin_idx)
    select p.id as problem_id, p.id as canonical_id
    from public.problems p
    where not v_has_series
      and (v_rating_lo is null or v_rating_hi is null)
      and v_answer_avail = 'with'
      and p.canonical_id is null
      and (v_include_non_standalone or p.standalone)
      and public.is_gradeable(p.statement, p.answer_status, p.answer_index, p.choices)
      and (not v_has_tags or v_tags is null or p.tags && v_tags)

    union all

    -- Branch C: Unscoped by series + no rating band + answerAvailability <> 'with'
    select p.id as problem_id, p.id as canonical_id
    from public.problems p
    where not v_has_series
      and (v_rating_lo is null or v_rating_hi is null)
      and v_answer_avail <> 'with'
      and p.canonical_id is null
      and (v_include_non_standalone or p.standalone)
      and p.statement is not null
      and (not v_has_tags or v_tags is null or p.tags && v_tags)

    union all

    -- Branch D: Scoped by series -> drive from clauses -> tests -> problems
    select p.id as problem_id, coalesce(p.canonical_id, p.id) as canonical_id
    from series_clauses cl
    join public.tests t
      on t.series_id = cl.series_id
     and (cl.divisions is null or t.division = any(cl.divisions))
     and (cl.formats   is null or t.format   = any(cl.formats))
     and (cl.year_lo is null or cl.year_hi is null
          or (t.year is not null and t.year >= cl.year_lo and t.year <= cl.year_hi))
    join public.problems p
      on p.test_id = t.id
     and (v_include_non_standalone or p.standalone)
     and (cl.n_lo is null or cl.n_hi is null
          or (p.n >= cl.n_lo - 1 and p.n <= cl.n_hi - 1))
    where v_has_series
  ),
  filtered as (
    select
      s.problem_id,
      s.canonical_id,
      pp.last_submission_at
    from scoped_ids s
    left join public.problem_progress pp
      on pp.problem_id = s.canonical_id and pp.user_id = v_uid
    left join public.problem_ratings pr
      on pr.problem_id = s.canonical_id and pr.scope = 'overall'
    where (cardinality(v_exclude_ids) = 0
           or (not (s.problem_id = any(v_exclude_ids))
               and (not v_has_series or not (s.canonical_id = any(v_exclude_ids)))))
      and (
        v_include_non_standalone
        or s.problem_id = s.canonical_id
        or exists (
          select 1 from public.problems c
          where c.id = s.canonical_id
            and c.standalone
        )
      )
      and (
        v_answer_avail <> 'with'
        or exists (
          select 1 from public.problems c
          where c.id = s.problem_id
            and public.is_gradeable(c.statement, c.answer_status, c.answer_index, c.choices)
        )
      )
      and (
        not v_need_heap_filter
        or exists (
          select 1 from public.problems p
          where p.id = s.problem_id
            and (v_topics is null or p.topic = any(v_topics))
            and (
              not v_has_tags
              or (
                case
                  when v_tag_match = 'all' and v_tag_groups is not null then
                    not exists (
                      select 1
                      from pg_catalog.jsonb_array_elements(v_tag_groups) grp
                      where not (
                        coalesce(p.tags, '{}'::text[]) && (
                          select coalesce(pg_catalog.array_agg(v), '{}'::text[])
                          from pg_catalog.jsonb_array_elements_text(grp) v
                        )
                      )
                    )
                  when v_tag_match = 'all' then
                    coalesce(p.tags, '{}'::text[]) @> v_tags
                  else
                    coalesce(p.tags, '{}'::text[]) && v_tags
                end
              )
            )
            and (not v_verified_only or p.verified)
            and (v_computational is null or p.is_computational = v_computational)
            and (
              case v_answer_avail
                when 'with' then true
                when 'without' then p.statement is not null and btrim(p.statement) <> ''
                                    and p.answer_status in ('source_missing', 'needs_review')
                else p.statement is not null and btrim(p.statement) <> ''
              end
            )
            and (
              case v_solution_avail
                when 'with' then coalesce(cardinality(p.official_solutions), 0) > 0
                when 'without' then coalesce(cardinality(p.official_solutions), 0) = 0
                else true
              end
            )
        )
      )
      and (v_rating_lo is null or v_rating_hi is null
           or (pr.rating is not null and pr.rating >= v_rating_lo and pr.rating <= v_rating_hi))
      and (v_seen_lo is null or (coalesce(pp.times_seen, 0) >= v_seen_lo and coalesce(pp.times_seen, 0) <= v_seen_hi))
      and (v_rev_lo is null or (coalesce(pp.times_reviewed, 0) >= v_rev_lo and coalesce(pp.times_reviewed, 0) <= v_rev_hi))
      and (v_cor_lo is null or (coalesce(pp.times_correct, 0) >= v_cor_lo and coalesce(pp.times_correct, 0) <= v_cor_hi))
      and (v_skip_lo is null or (coalesce(pp.times_skipped, 0) >= v_skip_lo and coalesce(pp.times_skipped, 0) <= v_skip_hi))
      and (v_last_cutoff is null or (
        case v_last_window
          when 'within' then pp.last_submission_at >= v_last_cutoff
          else pp.last_submission_at is null or pp.last_submission_at < v_last_cutoff
        end
      ))
      and (v_last_outcome = 'any'
           or (v_last_outcome = 'correct' and pp.last_correct is true)
           or (v_last_outcome = 'incorrect' and pp.last_correct is false))
      and (
        v_mastery_all is null
        or (v_mastery_null and pp.mastery is null)
        or (v_mastery_vals is not null and pp.mastery = any(v_mastery_vals))
      )
      and (
        case when v_history_eng is not null then pp.engagement = v_history_eng
             else coalesce(pp.engagement = 'ignored', false) = false
        end
      )
  ),
  deduped as (
    select distinct on (canonical_id)
      problem_id, canonical_id, last_submission_at, random() as rnd
    from filtered
    order by canonical_id,
             case when v_oldest then last_submission_at end asc nulls first,
             random()
  ),
  chosen as (
    select problem_id, canonical_id
    from deduped
    order by
      case when v_oldest then last_submission_at end asc nulls first,
      case when v_oldest then problem_id end asc,
      rnd
    limit v_limit
  )
  select
    coalesce(pg_catalog.array_agg(problem_id), '{}'::bigint[]),
    coalesce(pg_catalog.array_agg(canonical_id), '{}'::bigint[])
  into v_pass_ids, v_pass_canonicals
  from chosen;
  end if;

  v_picked_ids := v_picked_ids || v_pass_ids;
  v_picked_canonicals := v_picked_canonicals || v_pass_canonicals;
  v_need := v_limit - cardinality(v_picked_ids);

  -- Pass 2: Adaptive nearest-rated fallback when band had fewer than `limit` rows
  if v_need > 0 and v_adaptive and v_rating_center is not null and v_rating_lo is not null then
    with series_clauses as (
      select
        sid::bigint as series_id,
        (select pg_catalog.array_agg(d)
           from pg_catalog.jsonb_array_elements_text(
             coalesce(p_params -> 'seriesScopes' -> sid -> 'divisions', '[]'::jsonb)) d) as divisions,
        (select pg_catalog.array_agg(f)
           from pg_catalog.jsonb_array_elements_text(
             coalesce(p_params -> 'seriesScopes' -> sid -> 'formats', '[]'::jsonb)) f) as formats,
        case
          when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'problemNumbers') = 'array'
           and jsonb_array_length(p_params -> 'seriesScopes' -> sid -> 'problemNumbers') = 2
          then (p_params -> 'seriesScopes' -> sid -> 'problemNumbers' ->> 0)::integer
        end as n_lo,
        case
          when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'problemNumbers') = 'array'
           and jsonb_array_length(p_params -> 'seriesScopes' -> sid -> 'problemNumbers') = 2
          then (p_params -> 'seriesScopes' -> sid -> 'problemNumbers' ->> 1)::integer
        end as n_hi,
        case
          when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'yearRange') = 'array'
           and jsonb_array_length(p_params -> 'seriesScopes' -> sid -> 'yearRange') = 2
          then (p_params -> 'seriesScopes' -> sid -> 'yearRange' ->> 0)::integer
        end as year_lo,
        case
          when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'yearRange') = 'array'
           and jsonb_array_length(p_params -> 'seriesScopes' -> sid -> 'yearRange') = 2
          then (p_params -> 'seriesScopes' -> sid -> 'yearRange' ->> 1)::integer
        end as year_hi
      from pg_catalog.jsonb_array_elements_text(coalesce(p_params -> 'seriesIds', '[]'::jsonb)) as sid
      where sid ~ '^-?[0-9]+$'
    ),
    scoped_ids as (
      select p.id as problem_id, p.id as canonical_id
      from public.problems p
      where not v_has_series and p.canonical_id is null
        and (v_include_non_standalone or p.standalone)
        and (not v_has_tags or v_tags is null or p.tags && v_tags)
      union all
      select p.id as problem_id, coalesce(p.canonical_id, p.id) as canonical_id
      from series_clauses cl
      join public.tests t
        on t.series_id = cl.series_id
       and (cl.divisions is null or t.division = any(cl.divisions))
       and (cl.formats   is null or t.format   = any(cl.formats))
       and (cl.year_lo is null or cl.year_hi is null
            or (t.year is not null and t.year >= cl.year_lo and t.year <= cl.year_hi))
      join public.problems p
        on p.test_id = t.id
       and (v_include_non_standalone or p.standalone)
       and (cl.n_lo is null or cl.n_hi is null
            or (p.n >= cl.n_lo - 1 and p.n <= cl.n_hi - 1))
      where v_has_series
    ),
    filtered as (
      select
        s.problem_id,
        s.canonical_id,
        abs(pr.rating - v_rating_center) as dist
      from scoped_ids s
      join public.problems p on p.id = s.problem_id
      left join public.problem_progress pp
        on pp.problem_id = s.canonical_id and pp.user_id = v_uid
      left join public.problem_ratings pr
        on pr.problem_id = s.canonical_id and pr.scope = 'overall'
      where not (s.canonical_id = any(v_picked_canonicals))
        and (v_include_non_standalone or p.standalone)
        and (
          v_include_non_standalone
          or s.problem_id = s.canonical_id
          or exists (
            select 1 from public.problems c
            where c.id = s.canonical_id
              and c.standalone
          )
        )
        and (cardinality(v_exclude_ids) = 0
             or (not (s.problem_id = any(v_exclude_ids))
                 and (not v_has_series or not (s.canonical_id = any(v_exclude_ids)))))
        and (v_topics is null or p.topic = any(v_topics))
        and (
          not v_has_tags
          or (
            case
              when v_tag_match = 'all' and v_tag_groups is not null then
                not exists (
                  select 1
                  from pg_catalog.jsonb_array_elements(v_tag_groups) grp
                  where not (
                    coalesce(p.tags, '{}'::text[]) && (
                      select coalesce(pg_catalog.array_agg(v), '{}'::text[])
                      from pg_catalog.jsonb_array_elements_text(grp) v
                    )
                  )
                )
              when v_tag_match = 'all' then
                coalesce(p.tags, '{}'::text[]) @> v_tags
              else
                coalesce(p.tags, '{}'::text[]) && v_tags
            end
          )
        )
        and (not v_verified_only or p.verified)
        and (v_computational is null or p.is_computational = v_computational)
        and (
          case v_answer_avail
            when 'with' then public.is_gradeable(p.statement, p.answer_status, p.answer_index, p.choices)
            when 'without' then p.statement is not null and btrim(p.statement) <> ''
                                and p.answer_status in ('source_missing', 'needs_review')
            else p.statement is not null and btrim(p.statement) <> ''
          end
        )
        and (
          case v_solution_avail
            when 'with' then coalesce(cardinality(p.official_solutions), 0) > 0
            when 'without' then coalesce(cardinality(p.official_solutions), 0) = 0
            else true
          end
        )
        and (v_seen_lo is null or (coalesce(pp.times_seen, 0) >= v_seen_lo and coalesce(pp.times_seen, 0) <= v_seen_hi))
        and (v_rev_lo is null or (coalesce(pp.times_reviewed, 0) >= v_rev_lo and coalesce(pp.times_reviewed, 0) <= v_rev_hi))
        and (v_cor_lo is null or (coalesce(pp.times_correct, 0) >= v_cor_lo and coalesce(pp.times_correct, 0) <= v_cor_hi))
        and (v_skip_lo is null or (coalesce(pp.times_skipped, 0) >= v_skip_lo and coalesce(pp.times_skipped, 0) <= v_skip_hi))
        and (v_last_cutoff is null or (
          case v_last_window
            when 'within' then pp.last_submission_at >= v_last_cutoff
            else pp.last_submission_at is null or pp.last_submission_at < v_last_cutoff
          end
        ))
        and (v_last_outcome = 'any'
             or (v_last_outcome = 'correct' and pp.last_correct is true)
             or (v_last_outcome = 'incorrect' and pp.last_correct is false))
        and (
          v_mastery_all is null
          or (v_mastery_null and pp.mastery is null)
          or (v_mastery_vals is not null and pp.mastery = any(v_mastery_vals))
        )
        and (
          case when v_history_eng is not null then pp.engagement = v_history_eng
               else coalesce(pp.engagement = 'ignored', false) = false
          end
        )
    ),
    deduped as (
      select distinct on (canonical_id)
        problem_id, canonical_id, dist
      from filtered
      order by canonical_id, dist asc nulls last, problem_id asc
    ),
    chosen as (
      select problem_id, canonical_id
      from deduped
      order by dist asc nulls last, random()
      limit v_need
    )
    select
      coalesce(pg_catalog.array_agg(problem_id), '{}'::bigint[]),
      coalesce(pg_catalog.array_agg(canonical_id), '{}'::bigint[])
    into v_pass_ids, v_pass_canonicals
    from chosen;

    v_picked_ids := v_picked_ids || v_pass_ids;
  end if;

  if cardinality(v_picked_ids) = 0 then
    return '[]'::jsonb;
  end if;

  -- Hydrate only the winning 1..50 problem rows in preserved pick order.
  select coalesce(pg_catalog.jsonb_agg(row_obj order by ord), '[]'::jsonb)
  into v_result
  from (
    select
      u.ord,
      (
        to_jsonb(p)
        || jsonb_build_object(
          'tests',
          case when t.id is null then null else jsonb_build_object(
            'name', t.name,
            'series_id', t.series_id,
            'series', case when se.id is null then null else jsonb_build_object('name', se.name) end,
            'aops_category_id', t.aops_category_id,
            'source_links', t.source_links,
            'division', t.division,
            'format', t.format,
            'coupling_mode', t.coupling_mode
          ) end,
          'progress',
          case when pp.user_id is null then null else jsonb_build_object(
            'times_seen', pp.times_seen,
            'times_correct', pp.times_correct,
            'times_reviewed', pp.times_reviewed,
            'times_skipped', pp.times_skipped,
            'last_correct', pp.last_correct,
            'last_reviewed_at', pp.last_reviewed_at,
            'last_submission_at', pp.last_submission_at,
            'next_review_at', pp.next_review_at,
            'solved', pp.solved,
            'mastery', pp.mastery,
            'engagement', pp.engagement
          ) end,
          'rating',
          case when pr.problem_id is null then null else jsonb_build_object(
            'rating', pr.rating,
            'rd', pr.rd,
            'attempts', pr.attempts
          ) end
        )
      ) as row_obj
    from unnest(v_picked_ids) with ordinality as u(pid, ord)
    join public.problems p on p.id = u.pid
    left join public.tests t on t.id = p.test_id
    left join public.series se on se.id = t.series_id
    left join public.problem_progress pp
      on pp.problem_id = coalesce(p.canonical_id, p.id) and pp.user_id = v_uid
    left join public.problem_ratings pr
      on pr.problem_id = coalesce(p.canonical_id, p.id) and pr.scope = 'overall'
  ) hydrated;

  return v_result;
end;
$$;

revoke all on function public.draw_practice_problems(jsonb) from public, anon;
grant execute on function public.draw_practice_problems(jsonb) to authenticated;

-- Single-RTT Home dashboard bootstrap RPC collapsing 8 startup queries into 1.
create or replace function public.home_dashboard(
  p_pace_limit integer default 400
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid         uuid := auth.uid();
  v_limit       integer := least(1000, greatest(1, coalesce(p_pace_limit, 400)));
  v_rating      jsonb;
  v_summary     jsonb;
  v_active_test jsonb;
  v_onboarding  jsonb;
  v_has_coach   boolean;
  v_pace_subs   jsonb;
  v_debriefs    jsonb;
  v_goals       jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  select to_jsonb(r) into v_rating
  from (
    select rating, rd, matches, last_match_at
    from public.player_ratings
    where user_id = v_uid and scope = 'overall'
    limit 1
  ) r;

  select to_jsonb(s) into v_summary
  from public.problem_state_summary(null) s
  limit 1;

  select to_jsonb(ps) into v_active_test
  from public.practice_sessions ps
  where ps.user_id = v_uid
    and ps.is_root = false
    and ps.status = 'active'
    and jsonb_typeof(ps.settings) = 'object'
    and ps.settings ->> 'format' = 'test'
  order by ps.started_at desc
  limit 1;

  select to_jsonb(ob) into v_onboarding
  from public.user_onboarding ob
  where ob.user_id = v_uid
  limit 1;

  select exists (
    select 1
    from public.ai_conversations c
    where c.user_id = v_uid
      and c.archived_at is null
  ) into v_has_coach;

  select coalesce(pg_catalog.jsonb_agg(row_obj), '[]'::jsonb) into v_pace_subs
  from (
    select jsonb_build_object(
      'id', s.id,
      'problem_id', s.problem_id,
      'canonical_id', coalesce(p.canonical_id, p.id),
      'n', p.n,
      'topic', p.topic,
      'series_id', coalesce(t.series_id, se.id),
      'series_name', se.name,
      'test_format', t.format,
      'is_correct', s.is_correct,
      'skipped', s.skipped,
      'elapsed_ms', s.elapsed_ms,
      'tries_used', coalesce(s.tries_used, 0),
      'hints_used', coalesce(s.hints_used, 0),
      'target_ms', s.target_ms,
      'source', s.source,
      'created_at', s.created_at
    ) as row_obj
    from (
      select sub.*
      from public.submissions sub
      where sub.user_id = v_uid
      order by sub.created_at desc, sub.id desc
      limit v_limit
    ) s
    join public.problems p on p.id = s.problem_id
    left join public.tests t on t.id = p.test_id
    left join public.series se on se.id = t.series_id
    order by s.created_at desc, s.id desc
  ) pace;

  select coalesce(pg_catalog.jsonb_agg(to_jsonb(d) order by d.updated_at desc), '[]'::jsonb)
  into v_debriefs
  from public.problem_debriefs d
  where d.user_id = v_uid;

  select coalesce(pg_catalog.jsonb_agg(to_jsonb(g) order by g.created_at desc), '[]'::jsonb)
  into v_goals
  from public.goals g
  where g.user_id = v_uid;

  return jsonb_build_object(
    'rating', v_rating,
    'summary', v_summary,
    'activeTestSession', v_active_test,
    'onboarding', v_onboarding,
    'hasCoachConversation', coalesce(v_has_coach, false),
    'paceSubmissions', v_pace_subs,
    'debriefs', v_debriefs,
    'goals', v_goals
  );
end;
$$;

revoke all on function public.home_dashboard(integer) from public;
grant execute on function public.home_dashboard(integer) to authenticated;

-- Slim 1-RTT summary for /history and ReviewWorkspace without problem statement/solution TOAST blobs.
create or replace function public.review_workspace_summary(
  p_limit integer default 300
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid           uuid := auth.uid();
  v_limit         integer := least(1000, greatest(1, coalesce(p_limit, 300)));
  v_submissions   jsonb;
  v_debriefs      jsonb;
  v_problems      jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  with recent_subs as materialized (
    select
      sub.id,
      sub.problem_id,
      sub.selected_choice,
      sub.answer,
      sub.is_correct,
      sub.skipped,
      sub.flagged,
      sub.elapsed_ms,
      sub.tries_used,
      sub.hints_used,
      sub.target_ms,
      sub.source,
      sub.created_at
    from public.submissions sub
    where sub.user_id = v_uid
    order by sub.created_at desc, sub.id desc
    limit v_limit
  ),
  user_debriefs as materialized (
    select d.*
    from public.problem_debriefs d
    where d.user_id = v_uid
    order by d.updated_at desc
  ),
  needed_problem_ids as materialized (
    select distinct problem_id as id from recent_subs
    union
    select distinct problem_id as id from user_debriefs where requeue_after is not null
  )
  select
    coalesce((
      select pg_catalog.jsonb_agg(
        jsonb_build_object(
          'id', s.id,
          'problem_id', s.problem_id,
          'selected_choice', s.selected_choice,
          'answer', s.answer,
          'is_correct', s.is_correct,
          'skipped', s.skipped,
          'flagged', s.flagged,
          'elapsed_ms', s.elapsed_ms,
          'tries_used', coalesce(s.tries_used, 0),
          'hints_used', coalesce(s.hints_used, 0),
          'target_ms', s.target_ms,
          'source', s.source,
          'created_at', s.created_at
        )
        order by s.created_at desc, s.id desc
      )
      from recent_subs s
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(to_jsonb(d) order by d.updated_at desc)
      from user_debriefs d
    ), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(
        jsonb_build_object(
          'id', p.id,
          'canonical_id', p.canonical_id,
          'test_id', p.test_id,
          'n', p.n,
          'topic', p.topic,
          'tags', p.tags,
          'answer_status', p.answer_status,
          'response_kind', p.response_kind,
          'standalone', (p.standalone and coalesce(cp.standalone, true)),
          'coupling_kind', coalesce(p.coupling_kind, cp.coupling_kind),
          'bundle_key', p.bundle_key,
          'has_solution', (coalesce(pg_catalog.cardinality(p.official_solutions), 0) > 0),
          'tests',
          case when t.id is null then null else jsonb_build_object(
            'name', t.name,
            'series_id', t.series_id,
            'format', t.format,
            'coupling_mode', t.coupling_mode,
            'series', case when se.id is null then null else jsonb_build_object('name', se.name) end
          ) end,
          'rating',
          case when pr.problem_id is null then null else jsonb_build_object(
            'rating', pr.rating,
            'rd', pr.rd,
            'attempts', pr.attempts
          ) end
        )
      )
      from needed_problem_ids np
      join public.problems p on p.id = np.id
      left join public.problems cp on cp.id = p.canonical_id
      left join public.tests t on t.id = p.test_id
      left join public.series se on se.id = t.series_id
      left join public.problem_ratings pr
        on pr.problem_id = coalesce(p.canonical_id, p.id) and pr.scope = 'overall'
    ), '[]'::jsonb)
  into v_submissions, v_debriefs, v_problems;

  return jsonb_build_object(
    'submissions', v_submissions,
    'debriefs', v_debriefs,
    'problems', v_problems
  );
end;
$$;

revoke all on function public.review_workspace_summary(integer) from public, anon;
grant execute on function public.review_workspace_summary(integer) to authenticated;

-- Single-RTT Practice workspace bootstrap RPC collapsing 3-4 sequential waves into 1.
create or replace function public.practice_bootstrap(
  p_requested_session_id bigint default null
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid                 uuid := auth.uid();
  v_state_active_id     bigint;
  v_resolved_session_id bigint;
  v_current_pos         integer;
  v_current_problem_id  bigint;
  v_sessions            jsonb;
  v_active_entries      jsonb := '[]'::jsonb;
  v_current_problem     jsonb;
  v_player_rating       jsonb;
  v_debriefs            jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  select pus.active_session_id into v_state_active_id
  from public.practice_user_state pus
  where pus.user_id = v_uid;

  with active_sessions as materialized (
    select ps.*
    from public.practice_sessions ps
    where ps.user_id = v_uid
      and ps.status = 'active'
      and ps.is_root = false
      and not (
        jsonb_typeof(ps.settings) = 'object'
        and ps.settings ->> 'format' = 'test'
      )
    order by ps.last_active_at desc
  )
  select
    coalesce((select pg_catalog.jsonb_agg(to_jsonb(s) order by s.last_active_at desc) from active_sessions s), '[]'::jsonb),
    coalesce(
      (select s.id from active_sessions s where p_requested_session_id is not null and s.id = p_requested_session_id limit 1),
      (select s.id from active_sessions s where v_state_active_id is not null and s.id = v_state_active_id limit 1),
      (select s.id from active_sessions s order by s.last_active_at desc limit 1)
    )
  into v_sessions, v_resolved_session_id;

  if v_resolved_session_id is not null then
    select ps.current_position into v_current_pos
    from public.practice_sessions ps
    where ps.id = v_resolved_session_id;

    with entries_page as materialized (
      select e.*
      from public.practice_session_entries e
      where e.session_id = v_resolved_session_id
        and e.user_id = v_uid
      order by e.position asc
      limit 1000
    )
    select
      coalesce((select pg_catalog.jsonb_agg(to_jsonb(e) order by e.position asc) from entries_page e), '[]'::jsonb),
      coalesce(
        (select e.problem_id from entries_page e where e.position = v_current_pos limit 1),
        (select e.problem_id from entries_page e order by e.position desc limit 1)
      )
    into v_active_entries, v_current_problem_id;

    if v_current_problem_id is not null then
      select (
        to_jsonb(p)
        || jsonb_build_object(
          'tests',
          case when t.id is null then null else jsonb_build_object(
            'name', t.name,
            'series_id', t.series_id,
            'series', case when se.id is null then null else jsonb_build_object('name', se.name) end,
            'aops_category_id', t.aops_category_id,
            'source_links', t.source_links,
            'division', t.division,
            'format', t.format,
            'coupling_mode', t.coupling_mode
          ) end,
          'progress',
          case when pp.user_id is null then null else jsonb_build_object(
            'times_seen', pp.times_seen,
            'times_correct', pp.times_correct,
            'times_reviewed', pp.times_reviewed,
            'times_skipped', pp.times_skipped,
            'last_correct', pp.last_correct,
            'last_reviewed_at', pp.last_reviewed_at,
            'last_submission_at', pp.last_submission_at,
            'next_review_at', pp.next_review_at,
            'solved', pp.solved,
            'mastery', pp.mastery,
            'engagement', pp.engagement
          ) end,
          'rating',
          case when pr.problem_id is null then null else jsonb_build_object(
            'rating', pr.rating,
            'rd', pr.rd,
            'attempts', pr.attempts
          ) end
        )
      )
      into v_current_problem
      from public.problems p
      left join public.tests t on t.id = p.test_id
      left join public.series se on se.id = t.series_id
      left join public.problem_progress pp
        on pp.problem_id = coalesce(p.canonical_id, p.id) and pp.user_id = v_uid
      left join public.problem_ratings pr
        on pr.problem_id = coalesce(p.canonical_id, p.id) and pr.scope = 'overall'
      where p.id = v_current_problem_id;
    end if;
  end if;

  select to_jsonb(r) into v_player_rating
  from (
    select rating, rd, matches, last_match_at
    from public.player_ratings
    where user_id = v_uid and scope = 'overall'
    limit 1
  ) r;

  select coalesce(pg_catalog.jsonb_agg(to_jsonb(d) order by d.updated_at desc), '[]'::jsonb)
  into v_debriefs
  from public.problem_debriefs d
  where d.user_id = v_uid;

  return jsonb_build_object(
    'activeSessionId', v_state_active_id,
    'resolvedSessionId', v_resolved_session_id,
    'sessions', v_sessions,
    'activeEntries', v_active_entries,
    'currentProblem', v_current_problem,
    'playerRating', v_player_rating,
    'debriefs', v_debriefs
  );
end;
$$;

revoke all on function public.practice_bootstrap(bigint) from public, anon;
grant execute on function public.practice_bootstrap(bigint) to authenticated;

-- Public tag catalog (canonical problems only) for Library & Practice tag pickers.
create or replace function public.catalog_tags()
returns table (
  tag text,
  problem_count bigint,
  primary_topic text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    t as tag,
    pg_catalog.count(*)::bigint as problem_count,
    pg_catalog.mode() within group (order by p.topic) as primary_topic
  from public.problems p
  cross join lateral pg_catalog.unnest(p.tags) as t
  where p.canonical_id is null
    and p.tags is not null
    and pg_catalog.cardinality(p.tags) > 0
  group by t
  order by problem_count desc, t asc;
$$;

revoke all on function public.catalog_tags() from public;
grant execute on function public.catalog_tags() to anon, authenticated;
