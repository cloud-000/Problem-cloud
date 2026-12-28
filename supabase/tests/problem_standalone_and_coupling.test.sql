-- Standalone & coupling metadata: constraints, privileges, content sync
-- normalization, user_problem_index alias propagation, draw_practice_problems
-- (fast path, Pass 1 branches, alias checks, Pass 2 adaptive fallback, malformed
-- JSONB guard, opt-in includeNonStandalone), review_workspace_summary,
-- goal_set_progress denominators, and offline_begin_package v1 wire stability.

begin;

create extension if not exists pgtap with schema extensions;
select extensions.plan(50);

-- ===========================================================================
-- 1. Privilege hygiene (C4)
-- ===========================================================================

select extensions.ok(
  not has_function_privilege('anon', 'public.backfill_content_sync_keys()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.backfill_content_sync_keys()', 'EXECUTE'),
  'backfill_content_sync_keys is revoked from anon and authenticated'
);

select extensions.ok(
  not has_function_privilege('anon', 'public.sync_scraped_content(boolean)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.sync_scraped_content(boolean)', 'EXECUTE'),
  'sync_scraped_content is revoked from anon and authenticated'
);

select extensions.ok(
  not has_function_privilege('anon', 'public.sync_unmatched_problems()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.sync_unmatched_problems()', 'EXECUTE'),
  'sync_unmatched_problems is revoked from anon and authenticated'
);

select extensions.ok(
  not has_table_privilege('anon', 'public.user_problem_index', 'SELECT')
  and has_table_privilege('authenticated', 'public.user_problem_index', 'SELECT'),
  'user_problem_index is revoked from anon and selectable by authenticated'
);

select extensions.ok(
  not has_function_privilege('anon', 'public.draw_practice_problems(jsonb)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.practice_bootstrap(bigint)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.review_workspace_summary(integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.goal_set_progress(jsonb)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.offline_begin_package(uuid,uuid,uuid,jsonb,bigint,text,jsonb)', 'EXECUTE'),
  'authenticated RPCs are revoked from anon'
);

-- ===========================================================================
-- 2. Fixtures & CHECK constraints
-- ===========================================================================

insert into auth.users (id, aud, role, email, raw_user_meta_data)
values (
  '00000000-0000-0000-0000-000000098001',
  'authenticated',
  'authenticated',
  'coupling-test@example.test',
  '{"username":"coupling_test"}'::jsonb
);

insert into public.series (id, name, is_official)
values
  (-980001, 'Coupling Test Series A', true),
  (-980002, 'Coupling Test Series B', true);

insert into public.tests (id, series_id, name, year, sync_key)
values
  (-980011, -980001, 'Coupling Independent 2025', 2025, 'test:coupling:t1');

select extensions.is(
  (select coupling_mode from public.tests where id = -980011),
  'independent',
  'tests.coupling_mode defaults to independent'
);

select extensions.throws_ok(
  $$insert into public.tests (id, series_id, name, year, coupling_mode, sync_key)
    values (-980099, -980001, 'Bad Mode', 2025, 'entangled', 'test:coupling:bad')$$,
  '23514',
  null,
  'tests.coupling_mode rejects values outside the contract check constraint'
);

select extensions.is(
  (select context_blocks is null from public.tests where id = -980011),
  true,
  'tests.context_blocks defaults to null'
);

select extensions.throws_ok(
  $$insert into public.tests (id, series_id, name, year, context_blocks, sync_key)
    values (-980098, -980001, 'Bad Context Object', 2025, '{"key":"intro"}'::jsonb, 'test:coupling:bad-ctx')$$,
  '23514',
  null,
  'tests.context_blocks rejects non-array JSONB values'
);

insert into public.tests (id, series_id, name, year, coupling_mode, sync_key)
values
  (-980012, -980001, 'Coupling Relay 2025', 2025, 'bundled', 'test:coupling:t2'),
  (-980013, -980002, 'Coupling Alias Host 2025', 2025, 'partial_bundles', 'test:coupling:t3');

-- Default standalone problem, bundled relay problem, and alias edge cases:
--   -980101: canonical, standalone = true, rating 1500
--   -980102: canonical, standalone = false (relay, bundle R1), rating 1510
--   -980103: canonical, standalone = true, rating 1900 (far from 1510, for Pass 2 test)
--   -980104: canonical, standalone = false (cycle, bundle C1), rating 1515 (closer to 1510 than -980103!)
--   -980105: alias of -980102 (non-standalone canonical) with placement standalone = true in Series B
--   -980106: alias of -980101 (standalone canonical) with placement standalone = false in Series B
--   -980107: canonical in Series B, standalone = true, rating 1505
insert into public.problems (
  id, test_id, n, canonical_id, statement, choices, answer_index, answer_status, topic, sync_key
) values
  (-980101, -980011, 0, null, 'Standalone problem 1', array['10'], 0, 'known', 'A', 'test:coupling:p1'),
  (-980103, -980011, 1, null, 'Standalone problem 3', array['30'], 0, 'known', 'G', 'test:coupling:p3'),
  (-980107, -980013, 2, null, 'Standalone in Series B', array['70'], 0, 'known', 'C', 'test:coupling:p7');

select extensions.is(
  (select standalone from public.problems where id = -980101),
  true,
  'problems.standalone defaults to true'
);

select extensions.throws_ok(
  $$insert into public.problems (
      id, test_id, n, statement, choices, answer_index, answer_status, standalone, coupling_kind, sync_key
    ) values (-980199, -980012, 99, 'Bad kind', array['1'], 0, 'known', false, 'chained', 'test:coupling:pbad')$$,
  '23514',
  null,
  'problems.coupling_kind rejects values outside the contract check constraint'
);

select extensions.throws_ok(
  $$insert into public.problems (
      id, test_id, n, statement, choices, answer_index, answer_status, standalone, coupling_kind, bundle_key, sync_key
    ) values (-980198, -980012, 98, 'Stale metadata', array['1'], 0, 'known', true, 'relay', 'R9', 'test:coupling:pbad2')$$,
  '23514',
  null,
  'problems_standalone_coupling_check forbids coupling_kind/bundle_key when standalone is true'
);

insert into public.problems (
  id, test_id, n, canonical_id, statement, choices, answer_index, answer_status, topic,
  standalone, coupling_kind, bundle_key, sync_key
) values
  (-980102, -980012, 0, null,    'Relay TNYWR problem',   array['20'], 0, 'known', 'A', false, 'relay', 'R1', 'test:coupling:p2'),
  (-980104, -980012, 1, null,    'Cycle linked problem',  array['40'], 0, 'known', 'A', false, 'cycle', 'C1', 'test:coupling:p4'),
  (-980105, -980013, 0, -980102, 'Alias of non-standalone', array['20'], 0, 'known', 'A', true,  null,   null, 'test:coupling:p5'),
  (-980106, -980013, 1, -980101, 'Non-standalone alias',  array['10'], 0, 'known', 'A', false, 'shared_context', 'S1', 'test:coupling:p6');

-- Full-test grading invariants remain intact for bundled tests
select extensions.is(
  public.is_gradeable('Relay TNYWR problem', 'known', 0, array['20']),
  true,
  'is_gradeable remains unchanged for non-standalone problems'
);

select extensions.is(
  (select has_all_answers from public.tests where id = -980012),
  true,
  'tests.has_all_answers remains true for bundled tests with known answers'
);

insert into public.problem_ratings (problem_id, scope, rating, rd)
values
  (-980101, 'overall', 1500, 80),
  (-980102, 'overall', 1510, 80),
  (-980103, 'overall', 1900, 80),
  (-980104, 'overall', 1515, 80),
  (-980107, 'overall', 1505, 80)
on conflict (problem_id, scope) do update
  set rating = excluded.rating, rd = excluded.rd;

-- ===========================================================================
-- 3. sync_scraped_content inserts, updates, and normalizes coupling columns
-- ===========================================================================

truncate public._import_series, public._import_tests, public._import_problems;

insert into public._import_series (name, is_official)
values ('Coupling Sync Series', true);

select extensions.throws_ok(
  $$insert into public._import_tests (sync_key, series_name, name, year, section, context_blocks)
    values ('test:coupling:bad-import-ctx', 'Coupling Sync Series', 'Bad Import Context', 2026, -1, '"not-array"'::jsonb)$$,
  '23514',
  null,
  '_import_tests.context_blocks rejects non-array JSONB values'
);

insert into public._import_tests (
  sync_key, series_name, name, year, section, is_computational, coupling_mode, context_blocks
) values (
  'test:coupling:sync-t1', 'Coupling Sync Series', 'Sync Relay 2026', 2026, -1, true, 'bundled', '[]'::jsonb
);

insert into public._import_problems (
  sync_key, test_sync_key, n, statement, choices, answer_index, answer_status,
  topic, standalone, coupling_kind, bundle_key
) values
  ('test:coupling:sync-p1', 'test:coupling:sync-t1', 0, 'Sync relay prob', array['99'], 0, 'known',
   'A', false, 'relay', '  R2  '),
  ('test:coupling:sync-p2', 'test:coupling:sync-t1', 1, 'Sync blank bundle', array['88'], 0, 'known',
   'A', false, 'whole_test_only', '   ');

select extensions.is(
  (select array[tests_inserted, problems_inserted] from public.sync_scraped_content(false)),
  array[1, 2],
  'sync_scraped_content inserts test and problems with coupling metadata'
);

select extensions.is(
  (select coupling_mode from public.tests where sync_key = 'test:coupling:sync-t1'),
  'bundled',
  'sync_scraped_content persists tests.coupling_mode on insert'
);

select extensions.is(
  (select context_blocks is null from public.tests where sync_key = 'test:coupling:sync-t1'),
  true,
  'sync_scraped_content normalizes empty context_blocks array to null on insert'
);

select extensions.is(
  (select array[standalone::text, coupling_kind, bundle_key]
   from public.problems where sync_key = 'test:coupling:sync-p1'),
  array['false', 'relay', 'R2'],
  'sync_scraped_content trims bundle_key and persists problem coupling metadata'
);

select extensions.is(
  (select bundle_key is null from public.problems where sync_key = 'test:coupling:sync-p2'),
  true,
  'sync_scraped_content normalizes blank bundle_key to null'
);

-- Re-running unchanged sync is a no-op
select extensions.is(
  (select array[tests_updated, problems_updated] from public.sync_scraped_content(false)),
  array[0, 0],
  'sync_scraped_content does not rewrite unchanged coupling columns'
);

-- Flipping standalone -> true while staging still carries old coupling_kind/bundle_key
-- must normalize them to null rather than violating problems_standalone_coupling_check
update public._import_tests
set coupling_mode = 'progressive'
where sync_key = 'test:coupling:sync-t1';

update public._import_problems
set standalone = true
where sync_key = 'test:coupling:sync-p1';

select extensions.is(
  (select array[tests_updated, problems_updated] from public.sync_scraped_content(false)),
  array[1, 1],
  'sync_scraped_content updates scraper-owned coupling columns when changed'
);

select extensions.is(
  (select array[t.coupling_mode, p.standalone::text, coalesce(p.coupling_kind, 'null'), coalesce(p.bundle_key, 'null')]
   from public.problems p join public.tests t on t.id = p.test_id
   where p.sync_key = 'test:coupling:sync-p1'),
  array['progressive', 'true', 'null', 'null'],
  'sync_scraped_content clears stale coupling_kind and bundle_key when standalone flips to true'
);

-- Populating context_blocks updates the test row; repeating is a no-op; empty array clears back to null
update public._import_tests
set context_blocks = '[{"key":"sec-1","title":"Definitions","body":"Let $G$ be a graph.","applies_from_n":0,"applies_to_n":null,"bundle_key":null}]'::jsonb
where sync_key = 'test:coupling:sync-t1';

select extensions.is(
  (select array[tests_updated, problems_updated] from public.sync_scraped_content(false)),
  array[1, 0],
  'sync_scraped_content updates tests.context_blocks when changed'
);

select extensions.is(
  (select context_blocks -> 0 ->> 'key' from public.tests where sync_key = 'test:coupling:sync-t1'),
  'sec-1',
  'sync_scraped_content persists non-empty tests.context_blocks JSONB array'
);

select extensions.is(
  (select tests_updated from public.sync_scraped_content(false)),
  0,
  'sync_scraped_content does not rewrite unchanged tests.context_blocks'
);

update public._import_tests
set context_blocks = '[]'::jsonb
where sync_key = 'test:coupling:sync-t1';

select extensions.is(
  (select tests_updated from public.sync_scraped_content(false)),
  1,
  'sync_scraped_content updates row when staging clears context_blocks with empty array'
);

select extensions.is(
  (select context_blocks is null from public.tests where sync_key = 'test:coupling:sync-t1'),
  true,
  'sync_scraped_content clears tests.context_blocks back to null when staging supplies an empty array'
);

truncate public._import_series, public._import_tests, public._import_problems;

-- ===========================================================================
-- 4. user_problem_index & draw_practice_problems (authenticated caller)
-- ===========================================================================

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000098001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select extensions.is(
  (select array[standalone::text, coupling_kind, bundle_key, coupling_mode]
   from public.user_problem_index where problem_id = -980102),
  array['false', 'relay', 'R1', 'bundled'],
  'user_problem_index exposes standalone, coupling_kind, bundle_key, and coupling_mode'
);

-- Alias -980105 has placement standalone=true but canonical -980102 is standalone=false (relay)
select extensions.is(
  (select array[standalone::text, coupling_kind]
   from public.user_problem_index where problem_id = -980105),
  array['false', 'relay'],
  'user_problem_index propagates canonical non-standalone and coupling_kind onto alias rows'
);

-- Pass 1 Branch D (series-scoped, default standalone-only) on Series A:
select extensions.is(
  (
    select array_agg((e ->> 'id')::bigint order by (e ->> 'id')::bigint)
    from jsonb_array_elements(
      public.draw_practice_problems(jsonb_build_object(
        'limit', 10,
        'seriesIds', jsonb_build_array('-980001')
      ))
    ) e
  ),
  array[-980103::bigint, -980101::bigint],
  'draw_practice_problems excludes non-standalone canonicals in series-scoped draw'
);

-- Malformed includeNonStandalone JSONB value does not throw 22P02 and defaults to false
select extensions.is(
  (
    select array_agg((e ->> 'id')::bigint order by (e ->> 'id')::bigint)
    from jsonb_array_elements(
      public.draw_practice_problems(jsonb_build_object(
        'limit', 10,
        'seriesIds', jsonb_build_array('-980001'),
        'includeNonStandalone', 'not-a-bool'
      ))
    ) e
  ),
  array[-980103::bigint, -980101::bigint],
  'draw_practice_problems safely defaults malformed includeNonStandalone JSONB to false'
);

-- Pass 1 Branch D on Series B:
select extensions.is(
  (
    select array_agg((e ->> 'id')::bigint order by (e ->> 'id')::bigint)
    from jsonb_array_elements(
      public.draw_practice_problems(jsonb_build_object(
        'limit', 10,
        'seriesIds', jsonb_build_array('-980002')
      ))
    ) e
  ),
  array[-980107::bigint],
  'draw_practice_problems excludes non-standalone aliases and aliases of non-standalone canonicals'
);

-- Pass 1 with includeNonStandalone = true returns all 4 canonicals in Series A
select extensions.is(
  (
    select array_agg((e ->> 'id')::bigint order by (e ->> 'id')::bigint)
    from jsonb_array_elements(
      public.draw_practice_problems(jsonb_build_object(
        'limit', 10,
        'seriesIds', jsonb_build_array('-980001'),
        'includeNonStandalone', true
      ))
    ) e
  ),
  array[-980104::bigint, -980103::bigint, -980102::bigint, -980101::bigint],
  'draw_practice_problems includes non-standalone problems when includeNonStandalone is true'
);

-- Fast path excludes non-standalone canonicals
select extensions.is(
  (
    select count(*)::integer
    from jsonb_array_elements(
      public.draw_practice_problems(jsonb_build_object(
        'limit', 50,
        'ratingBand', jsonb_build_array(1508, 1518)
      ))
    ) e
    where (e ->> 'id')::bigint in (-980102, -980104)
  ),
  0,
  'draw_practice_problems fast path excludes non-standalone canonicals'
);

reset role;
update public.problem_ratings set rating = 421.5 where problem_id = -980102 and scope = 'overall';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000098001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select extensions.is(
  (
    select jsonb_array_length(
      public.draw_practice_problems(jsonb_build_object(
        'limit', 5,
        'ratingBand', jsonb_build_array(421.0, 422.0)
      ))
    )
  ),
  0,
  'draw_practice_problems fast path returns empty when only non-standalone exists in band'
);

select extensions.is(
  (
    select (e ->> 'id')::bigint
    from jsonb_array_elements(
      public.draw_practice_problems(jsonb_build_object(
        'limit', 5,
        'ratingBand', jsonb_build_array(421.0, 422.0),
        'includeNonStandalone', true
      ))
    ) e
    limit 1
  ),
  -980102::bigint,
  'draw_practice_problems returns non-standalone problem in rating band when includeNonStandalone is true'
);

-- Hydrated JSONB carries tests.coupling_mode, standalone, coupling_kind, bundle_key
select extensions.is(
  (
    select array[
      e ->> 'standalone',
      e ->> 'coupling_kind',
      e ->> 'bundle_key',
      e -> 'tests' ->> 'coupling_mode'
    ]
    from jsonb_array_elements(
      public.draw_practice_problems(jsonb_build_object(
        'limit', 1,
        'ratingBand', jsonb_build_array(421.0, 422.0),
        'includeNonStandalone', true
      ))
    ) e
    limit 1
  ),
  array['false', 'relay', 'R1', 'bundled'],
  'draw_practice_problems hydration includes standalone, coupling_kind, bundle_key, and tests.coupling_mode'
);

-- Pass 2 adaptive nearest-rated fallback skips closer non-standalone problems
select extensions.is(
  (
    select array_agg((e ->> 'id')::bigint order by (e ->> 'id')::bigint)
    from jsonb_array_elements(
      public.draw_practice_problems(jsonb_build_object(
        'limit', 2,
        'seriesIds', jsonb_build_array('-980001'),
        'adaptive', true,
        'ratingBand', jsonb_build_array(1495, 1505),
        'ratingCenter', 1500
      ))
    ) e
  ),
  array[-980103::bigint, -980101::bigint],
  'draw_practice_problems Pass 2 adaptive fallback skips closer non-standalone problems'
);

select extensions.is(
  (
    select array_agg((e ->> 'id')::bigint order by (e ->> 'id')::bigint)
    from jsonb_array_elements(
      public.draw_practice_problems(jsonb_build_object(
        'limit', 2,
        'seriesIds', jsonb_build_array('-980001'),
        'adaptive', true,
        'ratingBand', jsonb_build_array(1495, 1505),
        'ratingCenter', 1500,
        'includeNonStandalone', true
      ))
    ) e
  ),
  array[-980104::bigint, -980101::bigint],
  'draw_practice_problems Pass 2 adaptive fallback includes non-standalone when opted in'
);

-- ===========================================================================
-- 5. review_workspace_summary (I6) & goal_set_progress denominators (I7)
-- ===========================================================================

-- Submit one standalone solve (-980101) and one coupled relay solve (-980102)
insert into public.submissions (user_id, problem_id, selected_choice, is_correct, skipped, elapsed_ms, source)
values
  ('00000000-0000-0000-0000-000000098001', -980101, 0, true, false, 10000, 'test'),
  ('00000000-0000-0000-0000-000000098001', -980102, 0, true, false, 15000, 'test');

select extensions.is(
  (
    select array[
      p ->> 'standalone',
      p ->> 'coupling_kind',
      p ->> 'bundle_key',
      p -> 'tests' ->> 'coupling_mode'
    ]
    from jsonb_array_elements(public.review_workspace_summary(50) -> 'problems') p
    where (p ->> 'id')::bigint = -980102
  ),
  array['false', 'relay', 'R1', 'bundled'],
  'review_workspace_summary projects standalone, coupling_kind, bundle_key, and tests.coupling_mode'
);

-- Scoped goal_set_progress on Series A:
--   4 gradeable canonicals exist (-980101, -980102, -980103, -980104),
--   but ONLY 2 are standalone (-980101, -980103).
--   User solved -980101 (standalone) and -980102 (non-standalone).
--   Must report attempted = 1, solved = 1, eligible_total = 2!
select extensions.is(
  (
    select array[attempted, solved, eligible_total]
    from public.goal_set_progress(jsonb_build_array(
      jsonb_build_object('scope', jsonb_build_object('seriesIds', jsonb_build_array('-980001')))
    ))
  ),
  array[1::bigint, 1::bigint, 2::bigint],
  'goal_set_progress scoped excludes non-standalone problems from eligible_total, attempted, and solved'
);

-- Empty-scope goal_set_progress must count ONLY standalone solved/attempted (1, not 2!)
select extensions.is(
  (
    select array[attempted, solved]
    from public.goal_set_progress('[{"scope":{}}]'::jsonb)
  ),
  array[1::bigint, 1::bigint],
  'goal_set_progress empty-scope excludes non-standalone progress from attempted and solved'
);

-- Empty-scope eligible_total matches exact standalone gradeable canonical count
select extensions.is(
  (select eligible_total from public.goal_set_progress('[{"scope":{}}]'::jsonb)),
  (
    select count(*)
    from public.problems c
    where c.canonical_id is null
      and c.standalone
      and public.is_gradeable(c.statement, c.answer_status, c.answer_index, c.choices)
  ),
  'goal_set_progress empty-scope eligible_total equals standalone gradeable canonical count'
);

-- ===========================================================================
-- 6. offline_begin_package standalone filtering & v1 wire stability (C1 + I5)
-- ===========================================================================

create temporary table _coupling_offline_pkg(value jsonb) on commit drop;
insert into _coupling_offline_pkg
select public.offline_begin_package(
  '10000000-0000-0000-0000-000000098001'::uuid,
  '20000000-0000-0000-0000-000000098001'::uuid,
  '30000000-0000-0000-0000-000000098001'::uuid,
  jsonb_build_object(
    'topic', '[]'::jsonb,
    'seriesIds', jsonb_build_array('-980001'),
    'seriesScopes', '{}'::jsonb,
    'problemLimit', 20
  ),
  null,
  'Coupling offline pack',
  '{"format":"practice","mode":"new"}'::jsonb
);

select extensions.is(
  (select (value ->> 'problemCount')::integer from _coupling_offline_pkg),
  2,
  'offline_begin_package excludes non-standalone canonicals from package problemCount'
);

-- Canonical -980101 has standalone placement -980101 and non-standalone alias placement -980106.
-- Canonical -980103 has standalone placement -980103.
-- Total standalone placements MUST be 2 (excluding -980106)!
select extensions.is(
  (select (value ->> 'placementCount')::integer from _coupling_offline_pkg),
  2,
  'offline_begin_package excludes non-standalone alias placements from placementCount'
);

select extensions.is(
  (
    select array_agg((p ->> 'canonicalId')::bigint order by (p ->> 'canonicalId')::bigint)
    from public.offline_package_pages pg,
         lateral jsonb_array_elements(pg.records -> 'problems') p
    where pg.checkout_id = (select (value ->> 'checkoutId')::uuid from _coupling_offline_pkg)
  ),
  array[-980103::bigint, -980101::bigint],
  'offline_begin_package page records contain only standalone canonicals'
);

select extensions.is(
  (
    select array_agg((pl ->> 'placementId')::bigint order by (pl ->> 'placementId')::bigint)
    from public.offline_package_pages pg,
         lateral jsonb_array_elements(pg.records -> 'placements') pl
    where pg.checkout_id = (select (value ->> 'checkoutId')::uuid from _coupling_offline_pkg)
  ),
  array[-980103::bigint, -980101::bigint],
  'offline_begin_package page placements exclude non-standalone alias placements'
);

select extensions.is(
  (
    select bool_and(
      not (p ? 'standalone')
      and not (p ? 'couplingKind')
      and not (p ? 'bundleKey')
    )
    from public.offline_package_pages pg,
         lateral jsonb_array_elements(pg.records -> 'problems') p
    where pg.checkout_id = (select (value ->> 'checkoutId')::uuid from _coupling_offline_pkg)
  ),
  true,
  'offline_begin_package preserves v1 problem JSONB wire keys for checksum compatibility'
);

select extensions.is(
  (
    select bool_and(
      not ((pl -> 'test') ? 'couplingMode')
      and not ((pl -> 'test') ? 'contextBlocks')
      and not ((pl -> 'test') ? 'context_blocks')
    )
    from public.offline_package_pages pg,
         lateral jsonb_array_elements(pg.records -> 'placements') pl
    where pg.checkout_id = (select (value ->> 'checkoutId')::uuid from _coupling_offline_pkg)
      and pl -> 'test' is not null
  ),
  true,
  'offline_begin_package preserves v1 placement test JSONB wire keys for checksum compatibility'
);

select * from extensions.finish();
rollback;
