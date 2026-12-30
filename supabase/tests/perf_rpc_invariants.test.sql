begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

-- ── 1. Privilege lock-down: anon must not execute authenticated-only RPCs ──
select is(
  has_function_privilege('anon', 'public.home_dashboard(integer)', 'EXECUTE'),
  false,
  'anon cannot execute home_dashboard'
);
select is(
  has_function_privilege('anon', 'public.library_discover_problems(jsonb)', 'EXECUTE'),
  false,
  'anon cannot execute library_discover_problems'
);
select is(
  has_function_privilege('anon', 'public.progress_dashboard(integer, integer)', 'EXECUTE'),
  false,
  'anon cannot execute progress_dashboard'
);
select is(
  has_function_privilege('anon', 'public.practice_append_entry(bigint, integer, bigint, bigint, text, text)', 'EXECUTE'),
  false,
  'anon cannot execute practice_append_entry'
);
select is(
  has_function_privilege('anon', 'public.unread_notifications(integer)', 'EXECUTE'),
  false,
  'anon cannot execute unread_notifications'
);
select is(
  has_function_privilege('anon', 'public.series_test_coverage(bigint)', 'EXECUTE'),
  false,
  'anon cannot execute series_test_coverage'
);
select is(
  has_function_privilege('anon', 'public.review_workspace_summary_page(integer, timestamptz, bigint)', 'EXECUTE'),
  false,
  'anon cannot execute review_workspace_summary_page'
);

-- ── 2. leaderboard_page: anon access + extreme offset safety ──
set local role anon;
select is(
  jsonb_array_length(public.leaderboard_page(50, 2147483647) -> 'entries'),
  0,
  'leaderboard_page handles INT_MAX offset without integer overflow'
);
select is(
  (public.leaderboard_page(50, -25) ? 'entries'),
  true,
  'leaderboard_page clamps negative offset safely'
);
reset role;

-- ── 3. Authenticated RPC invariants ──
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}',
  true
);

-- library_discover_problems: narrow rating band must strictly obey ratingMin..ratingMax
select is(
  (
    select count(*)::integer
    from jsonb_array_elements(
      public.library_discover_problems(
        '{"seed":42,"page":0,"pageSize":20,"ratingMin":1500,"ratingMax":1510}'::jsonb
      ) -> 'items'
    ) el
    where (el -> 'problem_ratings' -> 0 ->> 'rating')::double precision < 1500
       or (el -> 'problem_ratings' -> 0 ->> 'rating')::double precision > 1510
  ),
  0,
  'library_discover_problems strictly respects narrow ratingMax bound (1500..1510)'
);

-- library_discover_problems: inverted band returns 0 rows
select is(
  jsonb_array_length(
    public.library_discover_problems(
      '{"seed":42,"page":0,"pageSize":20,"ratingMin":1600,"ratingMax":1500}'::jsonb
    ) -> 'items'
  ),
  0,
  'library_discover_problems returns empty array for inverted rating band'
);

-- library_discover_problems: sparse/empty slice range [2000, 2600] has 0 duplicates across pages 0, 1, 2
select is(
  (
    with p0 as (
      select (el ->> 'id')::bigint as id
      from jsonb_array_elements(
        public.library_discover_problems('{"seed":42,"page":0,"pageSize":20,"ratingMin":2000,"ratingMax":2600}'::jsonb) -> 'items'
      ) el
    ),
    p1 as (
      select (el ->> 'id')::bigint as id
      from jsonb_array_elements(
        public.library_discover_problems('{"seed":42,"page":1,"pageSize":20,"ratingMin":2000,"ratingMax":2600}'::jsonb) -> 'items'
      ) el
    ),
    p2 as (
      select (el ->> 'id')::bigint as id
      from jsonb_array_elements(
        public.library_discover_problems('{"seed":42,"page":2,"pageSize":20,"ratingMin":2000,"ratingMax":2600}'::jsonb) -> 'items'
      ) el
    ),
    all_ids as (
      select id from p0
      union all select id from p1
      union all select id from p2
    )
    select (count(*) - count(distinct id))::integer from all_ids
  ),
  0,
  'library_discover_problems pages 0..2 are disjoint even when rating slices are sparse/empty'
);

-- library_discover_problems: huge page & JSONB null arrays do not overflow or crash
select is(
  jsonb_array_length(
    public.library_discover_problems('{"topics":null,"tags":null,"page":100000000}'::jsonb) -> 'items'
  ),
  0,
  'library_discover_problems returns empty cleanly past max page cap and handles JSONB null arrays'
);

-- draw_practice_problems: JSONB null arrays + nested/malformed slots do not recurse or crash
select is(
  jsonb_typeof(
    public.draw_practice_problems(
      '{"topic":null,"tags":null,"seriesIds":null,"excludeIds":null,"slots":[{"limit":2,"ratingBand":[1200,1500],"slots":[{"limit":2}]},null,123]}'::jsonb
    ) -> 0 -> 0
  ),
  'object',
  'draw_practice_problems strips nested slots, skips non-object slots, and tolerates JSONB null arrays'
);

-- draw_practice_problems: batch slots deduplicate canonicals across slots
select is(
  (
    with res as (
      select public.draw_practice_problems(
        '{"ratingBand":[1200,1800],"slots":[{"limit":4},{"limit":4},{"limit":4}]}'::jsonb
      ) as batch
    ),
    flat as (
      select coalesce((item ->> 'canonical_id')::bigint, (item ->> 'id')::bigint) as cid
      from res,
      lateral jsonb_array_elements(res.batch) slot_arr,
      lateral jsonb_array_elements(slot_arr) item
    )
    select (count(*) - count(distinct cid))::integer from flat
  ),
  0,
  'draw_practice_problems batch slots deduplicate canonicals across all slots'
);

-- progress_dashboard & review_workspace_summary_page return valid JSON objects
select is(
  (public.progress_dashboard(50, 50) ? 'paceSubmissions')
  and (public.progress_dashboard(50, 50) ? 'ratingHistory')
  and (public.progress_dashboard(50, 50) ? 'goals'),
  true,
  'progress_dashboard returns expected top-level keys'
);
select is(
  (public.review_workspace_summary_page(20, null, null) ? 'submissions')
  and (public.review_workspace_summary_page(20, null, null) ? 'debriefs')
  and (public.review_workspace_summary_page(20, null, null) ? 'problems'),
  true,
  'review_workspace_summary_page returns expected top-level keys'
);

select * from finish();
rollback;
