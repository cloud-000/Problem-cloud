-- Caller-scoped catalog read model. Loaded LAST (after both submissions.sql and
-- ratings.sql) because it sits atop both: it flattens per-user progress AND the
-- live Glicko problem rating beside each catalog problem. Keeping it here avoids
-- a circular file dependency -- submissions.sql cannot reference problem_ratings
-- (defined later in ratings.sql), and ratings.sql's triggers need the submissions
-- table, so neither file can host a view spanning both.

-- Filter-oriented read model: one row per catalog problem with the current
-- caller's factual progress and unified review state flattened beside it.
-- This is not a second source of truth; every state column comes from
-- problem_progress / problem_debriefs and missing rows are normalized to zero activity.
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
  -- Live Glicko difficulty: the canonical's overall-scope problem rating
  -- (sole difficulty source of truth; NULL until seeded or rated).
  -- The library Difficulty slider filters on this; see fetchProblems in src/lib/library.ts.
  pr.rating,
  p.quality,
  p.verified,
  p.is_computational,
  p.response_kind,
  p.answer_status,
  p.answer_index,
  (p.statement is not null) as has_statement,
  (p.choices is not null) as has_choices,
  p.has_solution,
  coalesce(pp.times_seen, 0) as times_seen,
  coalesce(pp.times_reviewed, 0) as times_reviewed,
  coalesce(pp.times_correct, 0) as times_correct,
  coalesce(pp.times_skipped, 0) as times_skipped,
  coalesce(pp.total_time_ms, 0) as total_time_ms,
  pp.last_submission_at,
  pp.last_reviewed_at,
  pp.last_correct,
  coalesce(pp.solved, false) as solved,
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

-- Current all-time snapshot for the Home/Progress pages. Factual time-ranged
-- analytics remain backed only by submission_facts/progress_breakdown.
create or replace function public.problem_state_summary(
  p_series_id bigint default null
) returns table (
  total bigint,
  unseen bigint,
  seen bigint,
  attempted bigint,
  skipped_only bigint,
  review_due bigint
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
begin
  if p_series_id is null then
    select
      coalesce((select pg_catalog.sum(t.problem_count)::bigint from public.tests t), 0)
      + (select pg_catalog.count(*) from public.problems p where p.test_id is null)
    into v_total;

    select
      pg_catalog.count(*) filter (where pp.times_seen > 0),
      pg_catalog.count(*) filter (where pp.times_reviewed > 0),
      pg_catalog.count(*) filter (where pp.times_seen > 0 and pp.times_reviewed = 0)
    into
      v_seen, v_attempted, v_skipped_only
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
      pg_catalog.count(*) filter (where pp.times_seen > 0 and pp.times_reviewed = 0)
    into
      v_seen, v_attempted, v_skipped_only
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
  v_uid                    uuid := auth.uid();
  v_limit                  integer := least(50, greatest(1, coalesce((p_params ->> 'limit')::integer, 1)));
  v_oldest                 boolean := coalesce(p_params ->> 'historyOrder', 'random') = 'oldest';
  v_adaptive               boolean := coalesce((p_params ->> 'adaptive')::boolean, false);
  v_rating_lo              double precision := case
    when jsonb_typeof(p_params -> 'ratingBand') = 'array' and jsonb_array_length(p_params -> 'ratingBand') = 2
    then (p_params -> 'ratingBand' ->> 0)::double precision
  end;
  v_rating_hi              double precision := case
    when jsonb_typeof(p_params -> 'ratingBand') = 'array' and jsonb_array_length(p_params -> 'ratingBand') = 2
    then (p_params -> 'ratingBand' ->> 1)::double precision
  end;
  v_rating_center          double precision := (p_params ->> 'ratingCenter')::double precision;
  v_answer_avail           text := coalesce(p_params ->> 'answerAvailability', 'with');
  v_solution_avail         text := coalesce(p_params ->> 'solutionAvailability', 'any');
  v_include_non_standalone boolean := case
    when jsonb_typeof(p_params -> 'includeNonStandalone') = 'boolean'
    then (p_params -> 'includeNonStandalone')::boolean
    else false
  end;
  v_verified_only          boolean := coalesce((p_params ->> 'verifiedOnly')::boolean, false);
  v_computational          boolean := case when p_params ? 'computational' and jsonb_typeof(p_params -> 'computational') = 'boolean'
    then (p_params ->> 'computational')::boolean end;
  v_topics                 text[] := (
    select pg_catalog.array_agg(x)
    from pg_catalog.jsonb_array_elements_text(
      case when jsonb_typeof(p_params -> 'topic') = 'array' then p_params -> 'topic' else '[]'::jsonb end
    ) x
  );
  v_tags                   text[] := (
    select pg_catalog.array_agg(x)
    from pg_catalog.jsonb_array_elements_text(
      case when jsonb_typeof(p_params -> 'tags') = 'array' then p_params -> 'tags' else '[]'::jsonb end
    ) x
  );
  v_tag_match              text := case when p_params ->> 'tagMatch' = 'all' then 'all' else 'any' end;
  v_tag_groups             jsonb := case
    when jsonb_typeof(p_params -> 'tagGroups') = 'array' and jsonb_array_length(p_params -> 'tagGroups') > 0
    then p_params -> 'tagGroups'
    else null
  end;
  v_has_tags               boolean := (v_tags is not null and cardinality(v_tags) > 0) or v_tag_groups is not null;
  v_has_series             boolean := exists (
    select 1
    from pg_catalog.jsonb_array_elements_text(
      case when jsonb_typeof(p_params -> 'seriesIds') = 'array' then p_params -> 'seriesIds' else '[]'::jsonb end
    ) sid
    where sid ~ '^-?[0-9]+$'
  );
  v_seen_lo                integer := case when jsonb_typeof(p_params -> 'timesSeen') = 'array' then (p_params -> 'timesSeen' ->> 0)::integer end;
  v_seen_hi                integer := case when jsonb_typeof(p_params -> 'timesSeen') = 'array' then (p_params -> 'timesSeen' ->> 1)::integer end;
  v_rev_lo                 integer := case when jsonb_typeof(p_params -> 'timesReviewed') = 'array' then (p_params -> 'timesReviewed' ->> 0)::integer end;
  v_rev_hi                 integer := case when jsonb_typeof(p_params -> 'timesReviewed') = 'array' then (p_params -> 'timesReviewed' ->> 1)::integer end;
  v_cor_lo                 integer := case when jsonb_typeof(p_params -> 'timesCorrect') = 'array' then (p_params -> 'timesCorrect' ->> 0)::integer end;
  v_cor_hi                 integer := case when jsonb_typeof(p_params -> 'timesCorrect') = 'array' then (p_params -> 'timesCorrect' ->> 1)::integer end;
  v_skip_lo                integer := case when jsonb_typeof(p_params -> 'timesSkipped') = 'array' then (p_params -> 'timesSkipped' ->> 0)::integer end;
  v_skip_hi                integer := case when jsonb_typeof(p_params -> 'timesSkipped') = 'array' then (p_params -> 'timesSkipped' ->> 1)::integer end;
  v_last_cutoff            timestamptz := (p_params ->> 'lastSubmissionCutoff')::timestamptz;
  v_last_window            text := coalesce(p_params ->> 'lastSubmissionWindow', 'outside');
  v_last_outcome           text := coalesce(p_params ->> 'lastOutcome', 'any');
  v_exclude_ids            bigint[] := coalesce((
    select pg_catalog.array_agg(x::bigint)
    from pg_catalog.jsonb_array_elements_text(
      case when jsonb_typeof(p_params -> 'excludeIds') = 'array' then p_params -> 'excludeIds' else '[]'::jsonb end
    ) x
    where x ~ '^-?[0-9]+$'
  ), '{}'::bigint[]);
  v_need_heap_filter       boolean := (
    v_topics is not null
    or v_has_tags
    or v_verified_only
    or v_computational is not null
    or v_answer_avail <> 'with'
    or v_solution_avail <> 'any'
  );
  v_picked_ids             bigint[] := '{}'::bigint[];
  v_picked_canonicals      bigint[] := '{}'::bigint[];
  v_pass_ids               bigint[];
  v_pass_canonicals        bigint[];
  v_need                   integer;
  v_result                 jsonb;
  v_slot                   jsonb;
  v_slot_params            jsonb;
  v_slot_rows              jsonb;
  v_batch_results          jsonb := '[]'::jsonb;
  v_batch_excludes         bigint[];
  v_slot_excludes          bigint[];
  v_sample_limit           integer;
  v_slice_ids              bigint[];
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  -- Batch multi-slot mode: run up to 16 slot draws in 1 single RTT while
  -- deduplicating canonicals across slots (eliminates 3-RTT core_mix/aime waterfalls).
  if jsonb_typeof(p_params -> 'slots') = 'array' and jsonb_array_length(p_params -> 'slots') > 0 then
    v_batch_excludes := v_exclude_ids;
    for v_slot in
      select value
      from pg_catalog.jsonb_array_elements(p_params -> 'slots')
      limit 16
    loop
      if jsonb_typeof(v_slot) <> 'object' then
        continue;
      end if;
      v_slot_excludes := v_batch_excludes;
      if jsonb_typeof(v_slot -> 'excludeIds') = 'array' then
        select v_slot_excludes || coalesce(pg_catalog.array_agg(x::bigint), '{}'::bigint[])
        into v_slot_excludes
        from pg_catalog.jsonb_array_elements_text(v_slot -> 'excludeIds') x
        where x ~ '^-?[0-9]+$';
      end if;
      v_slot_params := (p_params - 'slots') || (v_slot - 'slots') || jsonb_build_object(
        'excludeIds', coalesce(to_jsonb(v_slot_excludes), '[]'::jsonb)
      );
      v_slot_rows := public.draw_practice_problems(v_slot_params);
      v_batch_results := v_batch_results || jsonb_build_array(v_slot_rows);
      select v_batch_excludes || coalesce(pg_catalog.array_agg(distinct coalesce((el ->> 'canonical_id')::bigint, (el ->> 'id')::bigint)), '{}'::bigint[])
      into v_batch_excludes
      from pg_catalog.jsonb_array_elements(v_slot_rows) el;
    end loop;
    return v_batch_results;
  end if;

  -- Fast path: unscoped + rating band + standalone + gradeable + no heap filters.
  -- When not ordering by oldest, use exact uniform rejection sampling on the
  -- Index-Only Scan of problem_ratings_scope_rating_idx BEFORE touching the
  -- problems heap (preserving mathematically identical uniform randomness to
  -- ORDER BY random(), while avoiding 13,000+ unnecessary heap fetches).
  if not v_has_series and v_rating_lo is not null and v_rating_hi is not null and not v_need_heap_filter and not v_include_non_standalone then
    if not v_oldest then
      v_sample_limit := greatest(v_limit * 6, 32);

      with sampled as materialized (
        select pr.problem_id, row_number() over () as ord
        from (
          select pr.problem_id
          from public.problem_ratings pr
          where pr.scope = 'overall'
            and pr.rating >= v_rating_lo and pr.rating <= v_rating_hi
            and (cardinality(v_exclude_ids) = 0 or not (pr.problem_id = any(v_exclude_ids)))
          order by random()
          limit v_sample_limit
        ) pr
      ),
      eligible as (
        select s.problem_id, s.ord
        from sampled s
        where exists (
          select 1 from public.problems c
          where c.id = s.problem_id
            and c.canonical_id is null
            and c.standalone
            and public.is_gradeable(c.statement, c.answer_status, c.answer_index, c.choices)
        )
        and (
          (v_seen_lo is null and v_rev_lo is null and v_cor_lo is null and v_skip_lo is null and v_last_cutoff is null and v_last_outcome = 'any')
          or (
            -- Fast unseen check (the common Practice 'new' mode) via NOT EXISTS anti-join
            v_seen_lo = 0 and v_seen_hi = 0
            and v_rev_lo is null and v_cor_lo is null and v_skip_lo is null and v_last_cutoff is null and v_last_outcome = 'any'
            and not exists (
              select 1 from public.problem_progress pp
              where pp.user_id = v_uid and pp.problem_id = s.problem_id and pp.times_seen > 0
            )
          )
          or exists (
            select 1
            from (select 1) _dummy
            left join public.problem_progress pp
              on pp.problem_id = s.problem_id and pp.user_id = v_uid
            where (v_seen_lo is null or (coalesce(pp.times_seen, 0) >= v_seen_lo and coalesce(pp.times_seen, 0) <= v_seen_hi))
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
          )
        )
        order by s.ord
        limit v_limit
      )
      select coalesce(pg_catalog.array_agg(problem_id), '{}'::bigint[])
      into v_pass_ids
      from eligible;

      -- Exact uniform top-up when eligibility density is low (e.g. heavy user
      -- who has seen >90% of a narrow band, or tight history/outcome filter).
      if cardinality(v_pass_ids) < v_limit then
        select coalesce(pg_catalog.array_agg(problem_id), '{}'::bigint[])
        into v_slice_ids
        from (
          select pr.problem_id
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
            and (cardinality(v_pass_ids) = 0 or not (pr.problem_id = any(v_pass_ids)))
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
          order by random()
          limit (v_limit - cardinality(v_pass_ids))
        ) exact_fill;

        if cardinality(v_slice_ids) > 0 then
          select coalesce(pg_catalog.array_agg(pid), '{}'::bigint[])
          into v_pass_ids
          from (
            select pid from unnest(v_pass_ids || v_slice_ids) as pid
            order by random()
          ) shuf;
        end if;
      end if;

      v_pass_canonicals := v_pass_ids;
    else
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
        order by
          pp.last_submission_at asc nulls first,
          pr.problem_id asc
        limit v_limit
      )
      select
        coalesce(pg_catalog.array_agg(problem_id), '{}'::bigint[]),
        coalesce(pg_catalog.array_agg(canonical_id), '{}'::bigint[])
      into v_pass_ids, v_pass_canonicals
      from chosen;
    end if;
  else
  -- General Pass 1 (scoped by series or heap-filtered).
  -- Uses stored p.has_solution (zero TOAST detoasting) and sargable tag branch.
  with series_clauses as (
    select
      sid::bigint as series_id,
      (select pg_catalog.array_agg(d)
         from pg_catalog.jsonb_array_elements_text(
           case when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'divisions') = 'array'
             then p_params -> 'seriesScopes' -> sid -> 'divisions' else '[]'::jsonb end) d) as divisions,
      (select pg_catalog.array_agg(f)
         from pg_catalog.jsonb_array_elements_text(
           case when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'formats') = 'array'
             then p_params -> 'seriesScopes' -> sid -> 'formats' else '[]'::jsonb end) f) as formats,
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
    from pg_catalog.jsonb_array_elements_text(
      case when jsonb_typeof(p_params -> 'seriesIds') = 'array' then p_params -> 'seriesIds' else '[]'::jsonb end
    ) as sid
    where sid ~ '^-?[0-9]+$'
  ),
  scoped_ids as (
    -- Branch A0: Unscoped + tags -> drive directly from problems_tags_gin_idx
    select p.id as problem_id, p.id as canonical_id
    from public.problems p
    where not v_has_series
      and v_tags is not null and cardinality(v_tags) > 0
      and p.canonical_id is null
      and (v_include_non_standalone or p.standalone)
      and p.tags && v_tags

    union all

    -- Branch A: Unscoped + no tags + rating band -> drive from problem_ratings_scope_rating_idx
    select p.id as problem_id, p.id as canonical_id
    from public.problem_ratings pr
    join public.problems p on p.id = pr.problem_id and p.canonical_id is null
    where not v_has_series
      and (v_tags is null or cardinality(v_tags) = 0)
      and v_rating_lo is not null and v_rating_hi is not null
      and pr.scope = 'overall'
      and pr.rating >= v_rating_lo and pr.rating <= v_rating_hi
      and (v_include_non_standalone or p.standalone)

    union all

    -- Branch B: Unscoped + no tags + no rating band + answerAvailability = 'with'
    select p.id as problem_id, p.id as canonical_id
    from public.problems p
    where not v_has_series
      and (v_tags is null or cardinality(v_tags) = 0)
      and (v_rating_lo is null or v_rating_hi is null)
      and v_answer_avail = 'with'
      and p.canonical_id is null
      and (v_include_non_standalone or p.standalone)
      and public.is_gradeable(p.statement, p.answer_status, p.answer_index, p.choices)

    union all

    -- Branch C: Unscoped + no tags + no rating band + answerAvailability <> 'with'
    select p.id as problem_id, p.id as canonical_id
    from public.problems p
    where not v_has_series
      and (v_tags is null or cardinality(v_tags) = 0)
      and (v_rating_lo is null or v_rating_hi is null)
      and v_answer_avail <> 'with'
      and p.canonical_id is null
      and (v_include_non_standalone or p.standalone)
      and p.statement is not null

    union all

    -- Branch D: Scoped by series -> Index-Only Scan on tests_series_scope_idx -> problems_test_id_scope_idx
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
     and (v_topics is null or p.topic = any(v_topics))
     and (v_solution_avail = 'any'
          or (v_solution_avail = 'with' and p.has_solution)
          or (v_solution_avail = 'without' and not p.has_solution))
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
                when 'with' then p.has_solution
                when 'without' then not p.has_solution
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
             case when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'divisions') = 'array'
               then p_params -> 'seriesScopes' -> sid -> 'divisions' else '[]'::jsonb end) d) as divisions,
        (select pg_catalog.array_agg(f)
           from pg_catalog.jsonb_array_elements_text(
             case when jsonb_typeof(p_params -> 'seriesScopes' -> sid -> 'formats') = 'array'
               then p_params -> 'seriesScopes' -> sid -> 'formats' else '[]'::jsonb end) f) as formats,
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
      from pg_catalog.jsonb_array_elements_text(
      case when jsonb_typeof(p_params -> 'seriesIds') = 'array' then p_params -> 'seriesIds' else '[]'::jsonb end
    ) as sid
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
            when 'with' then p.has_solution
            when 'without' then not p.has_solution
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
            'solved', pp.solved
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
  where g.user_id = v_uid
    and g.archived_at is null;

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

revoke all on function public.home_dashboard(integer) from public, anon;
grant execute on function public.home_dashboard(integer) to authenticated;

-- Slim 1-RTT summary for /history and ReviewWorkspace without problem statement/solution TOAST blobs.
create or replace function public.review_workspace_summary_page(
  p_limit integer default 300,
  p_before_created_at timestamptz default null,
  p_before_id bigint default null
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid           uuid := auth.uid();
  v_limit         integer := least(1000, greatest(1, coalesce(p_limit, 300)));
  v_is_cursor     boolean := (p_before_created_at is not null);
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
      and (
        not v_is_cursor
        or (sub.created_at, sub.id) < (p_before_created_at, coalesce(p_before_id, 9223372036854775807))
      )
    order by sub.created_at desc, sub.id desc
    limit v_limit
  ),
  user_debriefs as materialized (
    select d.*
    from public.problem_debriefs d
    where d.user_id = v_uid
      and not v_is_cursor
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
          'has_solution', p.has_solution,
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

revoke all on function public.review_workspace_summary_page(integer, timestamptz, bigint) from public, anon;
grant execute on function public.review_workspace_summary_page(integer, timestamptz, bigint) to authenticated;

-- Preserve 1-arg review_workspace_summary(integer) signature for callers & pgTAP tests.
create or replace function public.review_workspace_summary(
  p_limit integer default 300
) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select public.review_workspace_summary_page(p_limit, null, null);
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
            'solved', pp.solved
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
-- Reads from the precomputed `catalog_tag_stats` table refreshed on content sync.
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
    s.tag,
    s.problem_count,
    s.primary_topic
  from public.catalog_tag_stats s
  order by s.problem_count desc, s.tag asc;
$$;

revoke all on function public.catalog_tags() from public;
grant execute on function public.catalog_tags() to anon, authenticated;

create or replace function public.library_discover_problems(p_params jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid              uuid := auth.uid();
  v_seed             bigint := coalesce((p_params ->> 'seed')::bigint, 1);
  v_page             integer := greatest(0, coalesce((p_params ->> 'page')::integer, 0));
  v_page_size        integer := least(50, greatest(1, coalesce((p_params ->> 'pageSize')::integer, 20)));
  v_rating_min       double precision := (p_params ->> 'ratingMin')::double precision;
  v_rating_max       double precision := (p_params ->> 'ratingMax')::double precision;
  v_topics           text[] := (
    select pg_catalog.array_agg(x)
    from pg_catalog.jsonb_array_elements_text(
      case when jsonb_typeof(p_params -> 'topics') = 'array' then p_params -> 'topics' else '[]'::jsonb end
    ) x
  );
  v_tags             text[] := (
    select pg_catalog.array_agg(x)
    from pg_catalog.jsonb_array_elements_text(
      case when jsonb_typeof(p_params -> 'tags') = 'array' then p_params -> 'tags' else '[]'::jsonb end
    ) x
  );
  v_tag_match        text := case when p_params ->> 'tagMatch' = 'all' then 'all' else 'any' end;
  v_tag_groups       jsonb := case
    when jsonb_typeof(p_params -> 'tagGroups') = 'array' and jsonb_array_length(p_params -> 'tagGroups') > 0
    then p_params -> 'tagGroups'
    else null
  end;
  v_has_tags         boolean := (v_tags is not null and cardinality(v_tags) > 0) or v_tag_groups is not null;
  v_verified_only    boolean := coalesce((p_params ->> 'verifiedOnly')::boolean, false);
  v_computational    boolean := case when p_params ? 'computational' and jsonb_typeof(p_params -> 'computational') = 'boolean'
    then (p_params ->> 'computational')::boolean end;
  v_answer_avail     text := coalesce(p_params ->> 'answerAvailability', 'any');
  v_solution_avail   text := coalesce(p_params ->> 'solutionAvailability', 'any');
  v_review_status    text := nullif(btrim(coalesce(p_params ->> 'reviewStatus', '')), '');
  v_bookmarked_only  boolean := coalesce((p_params ->> 'bookmarkedOnly')::boolean, false);
  v_include_non_sa   boolean := coalesce((p_params ->> 'includeNonStandalone')::boolean, false);
  v_player_rating    double precision := (p_params ->> 'playerRating')::double precision;
  v_player_row       jsonb := null;
  v_band_lo          double precision;
  v_band_hi          double precision;
  v_span             double precision;
  v_last_slice       integer;
  v_need_total       integer;
  v_per_slice        integer;
  v_slice_idx        integer;
  v_pivot            double precision;
  v_slice_ids        bigint[];
  v_wrap_ids         bigint[];
  v_interleaved_ids  bigint[] := '{}'::bigint[];
  v_interleaved_rank bigint[] := '{}'::bigint[];
  v_seen_ids         bigint[] := '{}'::bigint[];
  v_page_ids         bigint[];
  v_has_more         boolean := false;
  v_items            jsonb;
  v_prefer_unseen    boolean := (v_review_status is null and not v_bookmarked_only);
  v_offset           integer := least(200, v_page) * v_page_size;
  v_hash_frac        double precision;
  v_slice_lo         double precision;
  v_slice_hi         double precision;
  v_slice_order      integer;
  v_pos              integer;
  v_pid              bigint;
  v_fast_path        boolean;
  v_fallback_ids     bigint[];
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  if v_page > 200 then
    return jsonb_build_object(
      'items', '[]'::jsonb,
      'hasMore', false,
      'playerRating', null
    );
  end if;

  if v_player_rating is null then
    select r.rating, to_jsonb(r) into v_player_rating, v_player_row
    from (
      select rating, rd, matches, last_match_at
      from public.player_ratings
      where user_id = v_uid and scope = 'overall'
      limit 1
    ) r;
  end if;

  if v_rating_min is not null or v_rating_max is not null then
    v_band_lo := coalesce(v_rating_min, 500);
    v_band_hi := coalesce(v_rating_max, 2600);
  elsif v_player_rating is not null and v_prefer_unseen then
    v_band_lo := greatest(600, v_player_rating - 260);
    v_band_hi := least(2500, v_player_rating + 260);
  else
    v_band_lo := 800;
    v_band_hi := 2200;
  end if;

  if v_band_lo > v_band_hi then
    return jsonb_build_object(
      'items', '[]'::jsonb,
      'hasMore', false,
      'playerRating', v_player_row
    );
  end if;

  -- Prefix-stable pagination: each of the disjoint rating slices scans in
  -- deterministic monotonic order from its seeded pivot (wrapping to slice_lo),
  -- and we interleave slices by (within_slice_rank, slice_order). Fetching up to
  -- `v_need_total` per slice ensures Pass 1's top-`v_need_total` prefix is
  -- mathematically invariant across pages even when 1-3 slices are empty/sparse,
  -- so Pass 2 only fires once all Pass 1 slices are genuinely exhausted.
  v_need_total := v_offset + v_page_size + 1;
  v_per_slice := v_need_total;
  v_span := v_band_hi - v_band_lo;
  v_last_slice := case when v_span <= 0 then 0 else 3 end;
  v_fast_path := (
    v_topics is null and not v_has_tags and not v_verified_only and v_computational is null
    and v_answer_avail in ('any', 'with') and v_solution_avail = 'any'
    and v_review_status is null and not v_bookmarked_only and not v_include_non_sa
  );

  for v_slice_idx in 0 .. v_last_slice loop
    if v_span <= 0 then
      v_slice_lo := v_band_lo;
      v_slice_hi := v_band_hi;
      v_pivot := v_band_lo;
    else
      v_slice_lo := v_band_lo + (v_slice_idx::double precision / 4.0) * v_span;
      v_slice_hi := case
        when v_slice_idx = v_last_slice then v_band_hi
        else v_band_lo + ((v_slice_idx + 1)::double precision / 4.0) * v_span
      end;
      v_hash_frac := (abs(pg_catalog.hashtextextended(v_seed::text || ':' || v_slice_idx::text, 0)) % 10000)::double precision / 10000.0;
      v_pivot := v_slice_lo + v_hash_frac * (v_slice_hi - v_slice_lo);
    end if;
    v_slice_order := (v_slice_idx + (abs(v_seed) % 4))::integer % 4;

    -- Upper half of slice: [v_pivot, v_slice_hi) (last slice inclusive of v_slice_hi)
    if v_fast_path and v_answer_avail = 'with' then
      -- Separate PL/pgSQL branch so Postgres uses partial index
      -- `problems_canonical_standalone_gradeable_idx` directly (no OR).
      select coalesce(pg_catalog.array_agg(problem_id order by rating asc, problem_id asc), '{}'::bigint[])
      into v_slice_ids
      from (
        select pr.problem_id, pr.rating
        from public.problem_ratings pr
        where pr.scope = 'overall'
          and pr.rating >= v_pivot
          and (case when v_slice_idx = v_last_slice then pr.rating <= v_slice_hi else pr.rating < v_slice_hi end)
          and exists (
            select 1 from public.problems c
            where c.id = pr.problem_id
              and c.canonical_id is null
              and c.standalone
              and public.is_gradeable(c.statement, c.answer_status, c.answer_index, c.choices)
          )
          and not exists (
            select 1 from public.problem_progress pp
            where pp.user_id = v_uid and pp.problem_id = pr.problem_id and pp.times_seen > 0
          )
        order by pr.rating asc, pr.problem_id asc
        limit v_per_slice
      ) q_fast_g;

      if cardinality(v_slice_ids) < v_per_slice then
        select coalesce(pg_catalog.array_agg(problem_id order by rating asc, problem_id asc), '{}'::bigint[])
        into v_wrap_ids
        from (
          select pr.problem_id, pr.rating
          from public.problem_ratings pr
          where pr.scope = 'overall'
            and pr.rating >= v_slice_lo and pr.rating < v_pivot
            and exists (
              select 1 from public.problems c
              where c.id = pr.problem_id
                and c.canonical_id is null
                and c.standalone
                and public.is_gradeable(c.statement, c.answer_status, c.answer_index, c.choices)
            )
            and not exists (
              select 1 from public.problem_progress pp
              where pp.user_id = v_uid and pp.problem_id = pr.problem_id and pp.times_seen > 0
            )
          order by pr.rating asc, pr.problem_id asc
          limit (v_per_slice - cardinality(v_slice_ids))
        ) q_fast_g_wrap;
        v_slice_ids := v_slice_ids || v_wrap_ids;
      end if;
    elsif v_fast_path then
      select coalesce(pg_catalog.array_agg(problem_id order by rating asc, problem_id asc), '{}'::bigint[])
      into v_slice_ids
      from (
        select pr.problem_id, pr.rating
        from public.problem_ratings pr
        where pr.scope = 'overall'
          and pr.rating >= v_pivot
          and (case when v_slice_idx = v_last_slice then pr.rating <= v_slice_hi else pr.rating < v_slice_hi end)
          and exists (
            select 1 from public.problems c
            where c.id = pr.problem_id
              and c.canonical_id is null
              and c.standalone
              and c.statement is not null
          )
          and not exists (
            select 1 from public.problem_progress pp
            where pp.user_id = v_uid and pp.problem_id = pr.problem_id and pp.times_seen > 0
          )
        order by pr.rating asc, pr.problem_id asc
        limit v_per_slice
      ) q_fast;

      if cardinality(v_slice_ids) < v_per_slice then
        select coalesce(pg_catalog.array_agg(problem_id order by rating asc, problem_id asc), '{}'::bigint[])
        into v_wrap_ids
        from (
          select pr.problem_id, pr.rating
          from public.problem_ratings pr
          where pr.scope = 'overall'
            and pr.rating >= v_slice_lo and pr.rating < v_pivot
            and exists (
              select 1 from public.problems c
              where c.id = pr.problem_id
                and c.canonical_id is null
                and c.standalone
                and c.statement is not null
            )
            and not exists (
              select 1 from public.problem_progress pp
              where pp.user_id = v_uid and pp.problem_id = pr.problem_id and pp.times_seen > 0
            )
          order by pr.rating asc, pr.problem_id asc
          limit (v_per_slice - cardinality(v_slice_ids))
        ) q_fast_wrap;
        v_slice_ids := v_slice_ids || v_wrap_ids;
      end if;
    else
      select coalesce(pg_catalog.array_agg(problem_id order by rating asc, problem_id asc), '{}'::bigint[])
      into v_slice_ids
      from (
        select pr.problem_id, pr.rating
        from public.problem_ratings pr
        where pr.scope = 'overall'
          and pr.rating >= v_pivot
          and (case when v_slice_idx = v_last_slice then pr.rating <= v_slice_hi else pr.rating < v_slice_hi end)
          and exists (
            select 1 from public.problems p
            where p.id = pr.problem_id
              and p.canonical_id is null
              and p.statement is not null
              and (v_include_non_sa or p.standalone)
              and (v_topics is null or p.topic = any(v_topics))
              and (not v_verified_only or p.verified)
              and (v_computational is null or p.is_computational = v_computational)
              and (
                case v_answer_avail
                  when 'with' then public.is_gradeable(p.statement, p.answer_status, p.answer_index, p.choices)
                  when 'without' then p.answer_status in ('source_missing', 'needs_review')
                  else true
                end
              )
              and (
                case v_solution_avail
                  when 'with' then p.has_solution
                  when 'without' then not p.has_solution
                  else true
                end
              )
              and (
                not v_has_tags
                or (
                  case
                    when v_tag_match = 'all' and v_tag_groups is not null then
                      not exists (
                        select 1 from pg_catalog.jsonb_array_elements(v_tag_groups) grp
                        where not (coalesce(p.tags, '{}'::text[]) && (
                          select coalesce(pg_catalog.array_agg(v), '{}'::text[])
                          from pg_catalog.jsonb_array_elements_text(grp) v
                        ))
                      )
                    when v_tag_match = 'all' then coalesce(p.tags, '{}'::text[]) @> v_tags
                    else coalesce(p.tags, '{}'::text[]) && v_tags
                  end
                )
              )
          )
          and (
            not v_prefer_unseen
            or not exists (
              select 1 from public.problem_progress pp
              where pp.user_id = v_uid and pp.problem_id = pr.problem_id and pp.times_seen > 0
            )
          )
          and (
            not v_bookmarked_only
            or exists (
              select 1 from public.problem_debriefs pd
              where pd.user_id = v_uid and pd.problem_id = pr.problem_id and pd.bookmarked
            )
          )
          and (
            v_review_status is null
            or exists (
              select 1
              from (select 1) _dummy
              left join public.problem_progress pp
                on pp.problem_id = pr.problem_id and pp.user_id = v_uid
              left join public.problem_debriefs pd
                on pd.problem_id = pr.problem_id and pd.user_id = v_uid
              where case v_review_status
                when 'unseen' then coalesce(pp.times_seen, 0) = 0
                when 'needs_work' then coalesce(pp.times_seen, 0) > 0 and (not coalesce(pp.solved, false) or pp.last_correct is false)
                when 'in_review' then coalesce(pp.times_seen, 0) > 0 and coalesce(pp.solved, false) and pp.last_correct is not false and pd.requeue_after is not null
                when 'mastered' then coalesce(pp.times_seen, 0) > 0 and coalesce(pp.solved, false) and pp.last_correct is not false and pd.requeue_after is null
                else true
              end
            )
          )
        order by pr.rating asc, pr.problem_id asc
        limit v_per_slice
      ) q;

      if cardinality(v_slice_ids) < v_per_slice then
        select coalesce(pg_catalog.array_agg(problem_id order by rating asc, problem_id asc), '{}'::bigint[])
        into v_wrap_ids
        from (
          select pr.problem_id, pr.rating
          from public.problem_ratings pr
          where pr.scope = 'overall'
            and pr.rating >= v_slice_lo and pr.rating < v_pivot
            and exists (
              select 1 from public.problems p
              where p.id = pr.problem_id
                and p.canonical_id is null
                and p.statement is not null
                and (v_include_non_sa or p.standalone)
                and (v_topics is null or p.topic = any(v_topics))
                and (not v_verified_only or p.verified)
                and (v_computational is null or p.is_computational = v_computational)
                and (
                  case v_answer_avail
                    when 'with' then public.is_gradeable(p.statement, p.answer_status, p.answer_index, p.choices)
                    when 'without' then p.answer_status in ('source_missing', 'needs_review')
                    else true
                  end
                )
                and (
                  case v_solution_avail
                    when 'with' then p.has_solution
                    when 'without' then not p.has_solution
                    else true
                  end
                )
                and (
                  not v_has_tags
                  or (
                    case
                      when v_tag_match = 'all' and v_tag_groups is not null then
                        not exists (
                          select 1 from pg_catalog.jsonb_array_elements(v_tag_groups) grp
                          where not (coalesce(p.tags, '{}'::text[]) && (
                            select coalesce(pg_catalog.array_agg(v), '{}'::text[])
                            from pg_catalog.jsonb_array_elements_text(grp) v
                          ))
                        )
                      when v_tag_match = 'all' then coalesce(p.tags, '{}'::text[]) @> v_tags
                      else coalesce(p.tags, '{}'::text[]) && v_tags
                    end
                  )
                )
            )
            and (
              not v_prefer_unseen
              or not exists (
                select 1 from public.problem_progress pp
                where pp.user_id = v_uid and pp.problem_id = pr.problem_id and pp.times_seen > 0
              )
            )
            and (
              not v_bookmarked_only
              or exists (
                select 1 from public.problem_debriefs pd
                where pd.user_id = v_uid and pd.problem_id = pr.problem_id and pd.bookmarked
              )
            )
            and (
              v_review_status is null
              or exists (
                select 1
                from (select 1) _dummy
                left join public.problem_progress pp
                  on pp.problem_id = pr.problem_id and pp.user_id = v_uid
                left join public.problem_debriefs pd
                  on pd.problem_id = pr.problem_id and pd.user_id = v_uid
                where case v_review_status
                  when 'unseen' then coalesce(pp.times_seen, 0) = 0
                  when 'needs_work' then coalesce(pp.times_seen, 0) > 0 and (not coalesce(pp.solved, false) or pp.last_correct is false)
                  when 'in_review' then coalesce(pp.times_seen, 0) > 0 and coalesce(pp.solved, false) and pp.last_correct is not false and pd.requeue_after is not null
                  when 'mastered' then coalesce(pp.times_seen, 0) > 0 and coalesce(pp.solved, false) and pp.last_correct is not false and pd.requeue_after is null
                  else true
                end
              )
            )
          order by pr.rating asc, pr.problem_id asc
          limit (v_per_slice - cardinality(v_slice_ids))
        ) q_wrap;
        v_slice_ids := v_slice_ids || v_wrap_ids;
      end if;
    end if;

    v_pos := 0;
    foreach v_pid in array v_slice_ids loop
      if not (v_pid = any(v_seen_ids)) then
        v_seen_ids := array_append(v_seen_ids, v_pid);
        v_interleaved_ids := array_append(v_interleaved_ids, v_pid);
        -- Stable monotonic sort key: (within-slice index * 4 + slice_order).
        -- Increasing v_page only appends strictly larger keys, never shifting earlier pages.
        v_interleaved_rank := array_append(v_interleaved_rank, (v_pos::bigint * 4) + v_slice_order);
        v_pos := v_pos + 1;
      end if;
    end loop;
  end loop;

  -- Pass 2: If fewer than v_need_total (e.g. narrow filter or user solved most of band),
  -- append remaining eligible problems in strictly deterministic hash order AFTER all Pass 1 rows.
  if cardinality(v_interleaved_ids) < v_need_total then
    select coalesce(pg_catalog.array_agg(problem_id), '{}'::bigint[])
    into v_fallback_ids
    from (
      select p.id as problem_id
      from public.problems p
      left join public.problem_ratings pr
        on pr.problem_id = p.id and pr.scope = 'overall'
      left join public.problem_progress pp
        on pp.problem_id = p.id and pp.user_id = v_uid
      left join public.problem_debriefs pd
        on pd.problem_id = p.id and pd.user_id = v_uid
      where p.canonical_id is null
        and p.statement is not null
        and (v_include_non_sa or p.standalone)
        and (v_rating_min is null or (pr.rating is not null and pr.rating >= v_rating_min))
        and (v_rating_max is null or (pr.rating is not null and pr.rating <= v_rating_max))
        and (not v_bookmarked_only or coalesce(pd.bookmarked, false))
        and (v_review_status is null or (
          case v_review_status
            when 'unseen' then coalesce(pp.times_seen, 0) = 0
            when 'needs_work' then coalesce(pp.times_seen, 0) > 0 and (not coalesce(pp.solved, false) or pp.last_correct is false)
            when 'in_review' then coalesce(pp.times_seen, 0) > 0 and coalesce(pp.solved, false) and pp.last_correct is not false and pd.requeue_after is not null
            when 'mastered' then coalesce(pp.times_seen, 0) > 0 and coalesce(pp.solved, false) and pp.last_correct is not false and pd.requeue_after is null
            else true
          end
        ))
        and (v_topics is null or p.topic = any(v_topics))
        and (not v_verified_only or p.verified)
        and (v_computational is null or p.is_computational = v_computational)
        and (
          case v_answer_avail
            when 'with' then public.is_gradeable(p.statement, p.answer_status, p.answer_index, p.choices)
            when 'without' then p.answer_status in ('source_missing', 'needs_review')
            else true
          end
        )
        and (
          case v_solution_avail
            when 'with' then p.has_solution
            when 'without' then not p.has_solution
            else true
          end
        )
        and (
          not v_has_tags
          or (
            case
              when v_tag_match = 'all' and v_tag_groups is not null then
                not exists (
                  select 1 from pg_catalog.jsonb_array_elements(v_tag_groups) grp
                  where not (coalesce(p.tags, '{}'::text[]) && (
                    select coalesce(pg_catalog.array_agg(v), '{}'::text[])
                    from pg_catalog.jsonb_array_elements_text(grp) v
                  ))
                )
              when v_tag_match = 'all' then coalesce(p.tags, '{}'::text[]) @> v_tags
              else coalesce(p.tags, '{}'::text[]) && v_tags
            end
          )
        )
        and (cardinality(v_seen_ids) = 0 or not (p.id = any(v_seen_ids)))
      order by pg_catalog.hashtextextended(p.id::text || ':' || v_seed::text, 0), p.id
      limit (v_need_total - cardinality(v_interleaved_ids) + 10)
    ) q2;

    v_pos := 0;
    foreach v_pid in array v_fallback_ids loop
      if not (v_pid = any(v_seen_ids)) then
        v_seen_ids := array_append(v_seen_ids, v_pid);
        v_interleaved_ids := array_append(v_interleaved_ids, v_pid);
        v_interleaved_rank := array_append(v_interleaved_rank, 1000000000::bigint + v_pos);
        v_pos := v_pos + 1;
      end if;
    end loop;
  end if;

  -- Slice requested page in prefix-stable interleaved order.
  with ordered as (
    select
      u.pid,
      row_number() over (order by u.rk asc, u.pid asc) as rn
    from unnest(v_interleaved_ids, v_interleaved_rank) as u(pid, rk)
  )
  select
    coalesce(pg_catalog.array_agg(pid order by rn) filter (where rn > v_offset and rn <= v_offset + v_page_size), '{}'::bigint[]),
    coalesce(bool_or(rn > v_offset + v_page_size), false) and (v_page < 200)
  into v_page_ids, v_has_more
  from ordered;

  if cardinality(v_page_ids) = 0 then
    return jsonb_build_object(
      'items', '[]'::jsonb,
      'hasMore', false,
      'playerRating', v_player_row
    );
  end if;

  select coalesce(pg_catalog.jsonb_agg(row_obj order by ord), '[]'::jsonb)
  into v_items
  from (
    select
      u.ord,
      jsonb_build_object(
        'id', p.id,
        'test_id', p.test_id,
        'n', p.n,
        'canonical_id', p.canonical_id,
        'statement', p.statement,
        'choices', p.choices,
        'answer_index', p.answer_index,
        'official_solutions', p.official_solutions,
        'has_solution', p.has_solution,
        'aops_id', p.aops_id,
        'topic', p.topic,
        'tags', p.tags,
        'is_computational', p.is_computational,
        'response_kind', p.response_kind,
        'answer_status', p.answer_status,
        'standalone', p.standalone,
        'coupling_kind', p.coupling_kind,
        'bundle_key', p.bundle_key,
        'quality', p.quality,
        'verified', p.verified,
        'notes', null,
        'source_links', p.source_links,
        'built_at', p.built_at,
        'sync_key', p.sync_key,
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
        'problem_progress',
        case when pp.user_id is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
          'times_seen', pp.times_seen,
          'times_correct', pp.times_correct,
          'times_reviewed', pp.times_reviewed,
          'times_skipped', pp.times_skipped,
          'last_correct', pp.last_correct,
          'last_reviewed_at', pp.last_reviewed_at,
          'last_submission_at', pp.last_submission_at,
          'solved', pp.solved
        )) end,
        'problem_ratings',
        case when pr.problem_id is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
          'scope', 'overall',
          'rating', pr.rating,
          'rd', pr.rd,
          'attempts', pr.attempts
        )) end
      ) as row_obj
    from unnest(v_page_ids) with ordinality as u(pid, ord)
    join public.problems p on p.id = u.pid
    left join public.tests t on t.id = p.test_id
    left join public.series se on se.id = t.series_id
    left join public.problem_progress pp
      on pp.problem_id = p.id and pp.user_id = v_uid
    left join public.problem_ratings pr
      on pr.problem_id = p.id and pr.scope = 'overall'
  ) hydrated;

  return jsonb_build_object(
    'items', v_items,
    'hasMore', v_has_more,
    'playerRating', v_player_row
  );
end;
$$;

revoke all on function public.library_discover_problems(jsonb) from public, anon;
grant execute on function public.library_discover_problems(jsonb) to authenticated;

create or replace function public.progress_dashboard(
  p_pace_limit integer default 1000,
  p_rating_limit integer default 500
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid         uuid := auth.uid();
  v_pace_lim    integer := least(2000, greatest(1, coalesce(p_pace_limit, 1000)));
  v_rating_lim  integer := least(2000, greatest(1, coalesce(p_rating_limit, 500)));
  v_pace_subs   jsonb;
  v_debriefs    jsonb;
  v_history     jsonb;
  v_goals       jsonb;
  v_onboarding  jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  select coalesce(pg_catalog.jsonb_agg(row_obj order by created_at desc, id desc), '[]'::jsonb) into v_pace_subs
  from (
    select
      s.created_at,
      s.id,
      jsonb_build_object(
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
      limit v_pace_lim
    ) s
    join public.problems p on p.id = s.problem_id
    left join public.tests t on t.id = p.test_id
    left join public.series se on se.id = t.series_id
  ) pace;

  select coalesce(pg_catalog.jsonb_agg(to_jsonb(d) order by d.updated_at desc), '[]'::jsonb)
  into v_debriefs
  from public.problem_debriefs d
  where d.user_id = v_uid;

  -- Select newest p_rating_lim points (fixing silent 1,000-row ASC truncation),
  -- then return in chronological ASC order for sparkline charts.
  select coalesce(pg_catalog.jsonb_agg(
    jsonb_build_object('at', h.at, 'rating', h.rating, 'rd', h.rd)
    order by h.at asc, h.id asc
  ), '[]'::jsonb)
  into v_history
  from (
    select id, at, rating, rd
    from public.player_rating_history
    where user_id = v_uid and scope = 'overall'
    order by at desc, id desc
    limit v_rating_lim
  ) h;

  select coalesce(pg_catalog.jsonb_agg(to_jsonb(g) order by g.created_at desc), '[]'::jsonb)
  into v_goals
  from public.goals g
  where g.user_id = v_uid and g.archived_at is null;

  select to_jsonb(ob) into v_onboarding
  from public.user_onboarding ob
  where ob.user_id = v_uid
  limit 1;

  return jsonb_build_object(
    'paceSubmissions', v_pace_subs,
    'debriefs', v_debriefs,
    'ratingHistory', v_history,
    'goals', v_goals,
    'onboarding', v_onboarding
  );
end;
$$;

revoke all on function public.progress_dashboard(integer, integer) from public, anon;
grant execute on function public.progress_dashboard(integer, integer) to authenticated;

create or replace function public.series_test_coverage(p_series_id bigint)
returns table (
  test_id bigint,
  attempted_count bigint,
  solved_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    t.id as test_id,
    pg_catalog.count(p.id) filter (where coalesce(pp.times_seen, 0) > 0) as attempted_count,
    pg_catalog.count(p.id) filter (where coalesce(pp.solved, false)) as solved_count
  from public.tests t
  join public.problems p on p.test_id = t.id
  left join public.problem_progress pp
    on pp.problem_id = coalesce(p.canonical_id, p.id) and pp.user_id = (select auth.uid())
  where t.series_id = p_series_id
  group by t.id;
$$;

revoke all on function public.series_test_coverage(bigint) from public, anon;
grant execute on function public.series_test_coverage(bigint) to authenticated;

create or replace function public.leaderboard_page(
  p_limit integer default 50,
  p_offset integer default 0
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_uid        uuid := auth.uid();
  v_lim        integer := least(200, greatest(1, coalesce(p_limit, 50)));
  v_off        integer := greatest(0, coalesce(p_offset, 0));
  v_entries    jsonb;
  v_has_more   boolean := false;
  v_my_rating  real;
  v_my_rd      real;
  v_my_matches integer;
  v_my_rank    bigint;
  v_my_summary jsonb := null;
begin
  if v_off > 100000 then
    return jsonb_build_object(
      'entries', '[]'::jsonb,
      'hasMore', false,
      'mySummary', null
    );
  end if;

  with page_rows as (
    select
      pr.user_id,
      pr.rating,
      pr.rd,
      pr.matches,
      p.username,
      row_number() over (order by pr.rating desc, pr.matches desc, pr.user_id asc) as rn
    from public.player_ratings pr
    join public.profiles p on p.id = pr.user_id
    where pr.scope = 'overall'
      and pr.matches > 0
    order by pr.rating desc, pr.matches desc, pr.user_id asc
    offset v_off
    limit v_lim + 1
  )
  select
    coalesce(pg_catalog.jsonb_agg(
      jsonb_build_object(
        'user_id', r.user_id,
        'rating', r.rating,
        'rd', r.rd,
        'matches', r.matches,
        'profiles', jsonb_build_object('username', r.username)
      ) order by r.rn asc
    ) filter (where r.rn <= v_off::bigint + v_lim), '[]'::jsonb),
    coalesce(bool_or(r.rn > v_off::bigint + v_lim), false)
  into v_entries, v_has_more
  from page_rows r;

  if v_uid is not null and v_off = 0 then
    select pr.rating, pr.rd, pr.matches
    into v_my_rating, v_my_rd, v_my_matches
    from public.player_ratings pr
    where pr.user_id = v_uid and pr.scope = 'overall'
    limit 1;

    if found and coalesce(v_my_matches, 0) > 0 then
      select pg_catalog.count(*) + 1
      into v_my_rank
      from public.player_ratings pr
      where pr.scope = 'overall'
        and pr.matches > 0
        and (
          pr.rating > v_my_rating
          or (pr.rating = v_my_rating and pr.matches > v_my_matches)
        );

      v_my_summary := jsonb_build_object(
        'rating', v_my_rating,
        'rd', v_my_rd,
        'matches', v_my_matches,
        'rank', v_my_rank
      );
    end if;
  end if;

  return jsonb_build_object(
    'entries', v_entries,
    'hasMore', v_has_more,
    'mySummary', v_my_summary
  );
end;
$$;

revoke all on function public.leaderboard_page(integer, integer) from public;
grant execute on function public.leaderboard_page(integer, integer) to anon, authenticated;
