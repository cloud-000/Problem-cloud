begin;

create extension if not exists pgtap with schema extensions;
select extensions.plan(43);

-- ===========================================================================
-- Fixtures (negative IDs and isolated test users)
-- ===========================================================================

insert into auth.users (id, aud, role, email, raw_user_meta_data)
values
  (
    '00000000-0000-0000-0000-000000097001',
    'authenticated',
    'authenticated',
    'opt-test-a@example.test',
    '{"username":"opt_test_a"}'::jsonb
  ),
  (
    '00000000-0000-0000-0000-000000097002',
    'authenticated',
    'authenticated',
    'opt-test-b@example.test',
    '{"username":"opt_test_b"}'::jsonb
  );

insert into public.series (id, name, is_official)
values
  (-970001, 'Opt Test Series A', true),
  (-970002, 'Opt Test Series B', true);

insert into public.tests (id, series_id, name, year, sync_key)
values
  (-970001, -970001, 'Opt Test A1 2024', 2024, 'test:opt-test-a1'),
  (-970002, -970001, 'Opt Test A2 2024', 2024, 'test:opt-test-a2'),
  (-970003, -970002, 'Opt Test B1 2024', 2024, 'test:opt-test-b1');

-- ===========================================================================
-- 1. tests.problem_count maintained on insert/delete of problems
-- ===========================================================================

select extensions.is(
  (select problem_count from public.tests where id = -970001),
  0,
  'new test starts with problem_count = 0'
);

insert into public.problems (
  id, test_id, n, canonical_id, statement, choices, answer_index, answer_status, topic, sync_key
) values
  (-970011, -970001, 0, null, 'Opt problem 11', array['1', '2'], 0, 'known', 'Algebra', 'test:opt-p11'),
  (-970012, -970001, 1, null, 'Opt problem 12', array['1', '2'], 0, 'known', 'Geometry', 'test:opt-p12'),
  (-970013, -970001, 2, null, 'Opt problem 13', array['1', '2'], 0, 'known', 'Number Theory', 'test:opt-p13'),
  (-970015, -970001, 3, null, 'Opt temp delete me', array['1', '2'], 0, 'known', 'Algebra', 'test:opt-p15');

select extensions.is(
  (select problem_count from public.tests where id = -970001),
  4,
  'inserting problems increments tests.problem_count'
);

delete from public.problems where id = -970015;

select extensions.is(
  (select problem_count from public.tests where id = -970001),
  3,
  'deleting a problem decrements tests.problem_count'
);

-- Add alias placement in Series A (for draw dedup) and Series B (for scope alias test)
insert into public.problems (
  id, test_id, n, canonical_id, statement, choices, answer_index, answer_status, topic, sync_key
) values
  (-970014, -970002, 0, -970011, 'Opt problem 11 alias in A2', array['1', '2'], 0, 'known', 'Algebra', 'test:opt-p14'),
  (-970021, -970003, 0, null,    'Opt problem 21 in B1',       array['1', '2'], 0, 'known', 'Combinatorics', 'test:opt-p21'),
  (-970022, -970003, 1, -970011, 'Opt problem 11 alias in B1', array['1', '2'], 0, 'known', 'Algebra', 'test:opt-p22');

insert into public.problem_ratings (problem_id, scope, rating, rd)
values
  (-970011, 'overall', 1500, 100),
  (-970012, 'overall', 1600, 100),
  (-970013, 'overall', 2000, 100),
  (-970021, 'overall', 1500, 100)
on conflict (problem_id, scope) do update
  set rating = excluded.rating, rd = excluded.rd;

-- ===========================================================================
-- 2. ai_conversations.message_count & last_preview triggers
-- ===========================================================================

insert into public.ai_conversations (id, user_id, title, kind)
values (
  '00000000-0000-0000-0000-000000970101',
  '00000000-0000-0000-0000-000000097001',
  'Opt Coach Thread',
  'assist'
);

select extensions.is(
  (select message_count from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  0,
  'new ai_conversation starts with message_count = 0'
);

select extensions.is(
  (select last_preview from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  '',
  'new ai_conversation starts with empty last_preview'
);

insert into public.ai_messages (id, conversation_id, role, content_parts, status, created_at)
values (
  '00000000-0000-0000-0000-000000970201',
  '00000000-0000-0000-0000-000000970101',
  'user',
  '[{"type":"text","text":"First coach question"}]'::jsonb,
  'complete',
  now() - interval '3 minutes'
);

select extensions.is(
  (select message_count from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  1,
  'inserting first ai_message increments message_count to 1'
);

select extensions.is(
  (select last_preview from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  'First coach question',
  'inserting text ai_message sets last_preview'
);

insert into public.ai_messages (id, conversation_id, role, content_parts, status, created_at)
values (
  '00000000-0000-0000-0000-000000970202',
  '00000000-0000-0000-0000-000000970101',
  'assistant',
  '[{"type":"image","url":"https://example.test/blank.png"}]'::jsonb,
  'complete',
  now() - interval '2 minutes'
);

select extensions.is(
  (select message_count from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  2,
  'inserting non-text ai_message still increments message_count'
);

select extensions.is(
  (select last_preview from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  'First coach question',
  'inserting non-text ai_message preserves previous non-empty last_preview'
);

insert into public.ai_messages (id, conversation_id, role, content_parts, status, created_at)
values (
  '00000000-0000-0000-0000-000000970203',
  '00000000-0000-0000-0000-000000970101',
  'assistant',
  '[{"type":"text","text":"Second reply line"}]'::jsonb,
  'complete',
  now() - interval '1 minute'
);

select extensions.is(
  (select message_count from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  3,
  'inserting third ai_message increments message_count to 3'
);

select extensions.is(
  (select last_preview from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  'Second reply line',
  'inserting newer text ai_message updates last_preview'
);

update public.ai_messages
set content_parts = '[{"type":"text","text":"Edited second reply"}]'::jsonb
where id = '00000000-0000-0000-0000-000000970203';

select extensions.is(
  (select last_preview from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  'Edited second reply',
  'updating ai_messages.content_parts recomputes last_preview'
);

delete from public.ai_messages
where id = '00000000-0000-0000-0000-000000970203';

select extensions.is(
  (select message_count from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  2,
  'deleting latest ai_message decrements message_count'
);

select extensions.is(
  (select last_preview from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  'First coach question',
  'deleting latest ai_message falls back last_preview to prior text message'
);

delete from public.ai_messages
where conversation_id = '00000000-0000-0000-0000-000000970101';

select extensions.is(
  (select message_count from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  0,
  'deleting all ai_messages resets message_count to 0'
);

select extensions.is(
  (select last_preview from public.ai_conversations where id = '00000000-0000-0000-0000-000000970101'),
  '',
  'deleting all ai_messages resets last_preview to empty string'
);

-- ===========================================================================
-- 3. practice_sessions.entry_count & unfinished_count + client grant protection
-- ===========================================================================

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000097001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

insert into public.practice_sessions (user_id, name, settings)
values (
  '00000000-0000-0000-0000-000000097001',
  'Opt Counter Session',
  '{"format":"practice","mode":"new"}'::jsonb
);

insert into public.practice_session_entries (
  user_id, session_id, position, problem_id, canonical_id, source_label, status, dismissed
) values (
  '00000000-0000-0000-0000-000000097001',
  (select id from public.practice_sessions where name = 'Opt Counter Session'),
  1, -970011, -970011, 'Opt A1 #1', 'open', false
);

select extensions.is(
  (select entry_count from public.practice_sessions where name = 'Opt Counter Session'),
  1,
  'inserting open entry increments practice_sessions.entry_count to 1'
);

select extensions.is(
  (select unfinished_count from public.practice_sessions where name = 'Opt Counter Session'),
  1,
  'inserting open entry increments practice_sessions.unfinished_count to 1'
);

insert into public.practice_session_entries (
  user_id, session_id, position, problem_id, canonical_id, source_label, status, dismissed
) values
  (
    '00000000-0000-0000-0000-000000097001',
    (select id from public.practice_sessions where name = 'Opt Counter Session'),
    2, -970012, -970012, 'Opt A1 #2', 'solved', false
  ),
  (
    '00000000-0000-0000-0000-000000097001',
    (select id from public.practice_sessions where name = 'Opt Counter Session'),
    3, -970013, -970013, 'Opt A1 #3', 'open', true
  );

select extensions.is(
  (select entry_count from public.practice_sessions where name = 'Opt Counter Session'),
  3,
  'inserting solved and dismissed entries increments entry_count to 3'
);

select extensions.is(
  (select unfinished_count from public.practice_sessions where name = 'Opt Counter Session'),
  1,
  'solved and dismissed entries do not increment unfinished_count'
);

update public.practice_session_entries
set status = 'solved'
where session_id = (select id from public.practice_sessions where name = 'Opt Counter Session')
  and position = 1;

select extensions.is(
  (select unfinished_count from public.practice_sessions where name = 'Opt Counter Session'),
  0,
  'marking open entry solved decrements unfinished_count to 0'
);

update public.practice_session_entries
set status = 'open'
where session_id = (select id from public.practice_sessions where name = 'Opt Counter Session')
  and position = 1;

select extensions.is(
  (select unfinished_count from public.practice_sessions where name = 'Opt Counter Session'),
  1,
  'reopening solved entry increments unfinished_count back to 1'
);

update public.practice_session_entries
set dismissed = true
where session_id = (select id from public.practice_sessions where name = 'Opt Counter Session')
  and position = 1;

select extensions.is(
  (select unfinished_count from public.practice_sessions where name = 'Opt Counter Session'),
  0,
  'dismissing open entry decrements unfinished_count to 0'
);

update public.practice_session_entries
set dismissed = false
where session_id = (select id from public.practice_sessions where name = 'Opt Counter Session')
  and position = 1;

delete from public.practice_session_entries
where session_id = (select id from public.practice_sessions where name = 'Opt Counter Session')
  and position = 1;

select extensions.is(
  (select entry_count from public.practice_sessions where name = 'Opt Counter Session'),
  2,
  'deleting entry decrements entry_count to 2'
);

select extensions.is(
  (select unfinished_count from public.practice_sessions where name = 'Opt Counter Session'),
  0,
  'deleting open entry decrements unfinished_count to 0'
);

select extensions.throws_ok(
  $$update public.practice_sessions set entry_count = 99 where name = 'Opt Counter Session'$$,
  '42501',
  null,
  'authenticated client cannot directly update practice_sessions.entry_count'
);

select extensions.throws_ok(
  $$update public.practice_sessions set unfinished_count = 99 where name = 'Opt Counter Session'$$,
  '42501',
  null,
  'authenticated client cannot directly update practice_sessions.unfinished_count'
);

-- ===========================================================================
-- 4. offline_checkout_assets & offline_checkout_asset_url
-- ===========================================================================

create temporary table _opt_offline_ctx (checkout_id uuid) on commit drop;

insert into _opt_offline_ctx (checkout_id)
select (
  public.offline_begin_package(
    '00000000-0000-0000-0000-000000970301'::uuid,
    '00000000-0000-0000-0000-000000970302'::uuid,
    '00000000-0000-0000-0000-000000970303'::uuid,
    jsonb_build_object(
      'topic', '[]'::jsonb,
      'seriesIds', jsonb_build_array('-970001'),
      'seriesScopes', '{}'::jsonb,
      'problemLimit', 10
    ),
    null,
    'Opt Offline Pack',
    '{"format":"practice","mode":"new"}'::jsonb
  ) ->> 'checkoutId'
)::uuid;

select public.offline_finalize_package(
  (select checkout_id from _opt_offline_ctx),
  jsonb_build_array(
    jsonb_build_object(
      'pageIndex', 0,
      'checksum', 'sha256-opt-test-page-0',
      'decodedBytes', 512,
      'records', jsonb_build_object(
        'assets', jsonb_build_array(
          jsonb_build_object('key', 'asset-1', 'url', 'https://example.test/img1.png'),
          jsonb_build_object('key', 'asset-2', 'url', 'https://example.test/img2.png')
        )
      )
    )
  )
);

select extensions.is(
  (
    select count(*)::integer
    from public.offline_checkout_assets
    where checkout_id = (select checkout_id from _opt_offline_ctx)
  ),
  2,
  'offline_finalize_package populates offline_checkout_assets'
);

select extensions.is(
  public.offline_checkout_asset_url(
    (select checkout_id from _opt_offline_ctx),
    'asset-1'
  ),
  'https://example.test/img1.png',
  'offline_checkout_asset_url returns asset URL for checkout owner'
);

-- Switch to User B: must reject access to User A checkout asset
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000097002', true);

select extensions.throws_ok(
  $$select public.offline_checkout_asset_url(
      (select checkout_id from _opt_offline_ctx),
      'asset-1'
    )$$,
  'P0001',
  'OFFLINE_PACKAGE_REVISION_INVALID',
  'offline_checkout_asset_url rejects non-owner user'
);

-- Switch back to User A and mark checkout ready
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000097001', true);

select public.offline_mark_checkout_ready((select checkout_id from _opt_offline_ctx));

select extensions.is(
  (
    select count(*)::integer
    from public.offline_checkout_assets
    where checkout_id = (select checkout_id from _opt_offline_ctx)
  ),
  0,
  'offline_mark_checkout_ready deletes rows from offline_checkout_assets'
);

select extensions.throws_ok(
  $$select public.offline_checkout_asset_url(
      (select checkout_id from _opt_offline_ctx),
      'asset-1'
    )$$,
  'P0001',
  'OFFLINE_PACKAGE_REVISION_INVALID',
  'offline_checkout_asset_url rejects after checkout is marked ready'
);

-- ===========================================================================
-- 5. draw_practice_problems
-- ===========================================================================

-- Basic draw (limit 1, hydrated with tests)
select extensions.is(
  (
    select jsonb_array_length(res) = 1
       and (res -> 0 ->> 'id') is not null
       and (res -> 0 ->> 'statement') is not null
    from (select public.draw_practice_problems('{"limit":1}'::jsonb) as res) q
  ),
  true,
  'draw_practice_problems basic draw returns 1 hydrated problem'
);

-- Series-scoped draw (Series B has -970021 and -970022)
select extensions.is(
  (
    select array_agg((elem ->> 'id')::bigint order by (elem ->> 'id')::bigint)
    from jsonb_array_elements(
      public.draw_practice_problems(
        jsonb_build_object(
          'limit', 5,
          'seriesIds', jsonb_build_array('-970002')
        )
      )
    ) elem
  ),
  array[-970022::bigint, -970021::bigint],
  'draw_practice_problems series-scoped draw returns only problems in the requested series'
);

-- excludeIds excludes canonical and its alias in the series
select extensions.is(
  (
    select array_agg((elem ->> 'id')::bigint order by (elem ->> 'id')::bigint)
    from jsonb_array_elements(
      public.draw_practice_problems(
        jsonb_build_object(
          'limit', 5,
          'seriesIds', jsonb_build_array('-970001'),
          'excludeIds', jsonb_build_array(-970011)
        )
      )
    ) elem
  ),
  array[-970013::bigint, -970012::bigint],
  'draw_practice_problems excludeIds excludes canonical and alias placements'
);

-- Adaptive nearest-rated fallback: band [1480, 1520] has only canonical -970011 (1500);
-- nearest out-of-band in Series A is -970012 (1600), closer than -970013 (2000).
select extensions.is(
  (
    select array_agg(
      coalesce((elem ->> 'canonical_id')::bigint, (elem ->> 'id')::bigint)
      order by coalesce((elem ->> 'canonical_id')::bigint, (elem ->> 'id')::bigint)
    )
    from jsonb_array_elements(
      public.draw_practice_problems(
        jsonb_build_object(
          'limit', 2,
          'seriesIds', jsonb_build_array('-970001'),
          'adaptive', true,
          'ratingBand', jsonb_build_array(1480, 1520),
          'ratingCenter', 1500
        )
      )
    ) elem
  ),
  array[-970012::bigint, -970011::bigint],
  'draw_practice_problems adaptive fallback picks nearest out-of-band rated problem'
);

-- Canonical deduplication on batch draw: Series A has 4 rows (-970011, -970012, -970013, -970014)
-- but only 3 distinct canonicals because -970014 is an alias of -970011.
select extensions.is(
  (
    select array_agg(
      coalesce((elem ->> 'canonical_id')::bigint, (elem ->> 'id')::bigint)
      order by coalesce((elem ->> 'canonical_id')::bigint, (elem ->> 'id')::bigint)
    )
    from jsonb_array_elements(
      public.draw_practice_problems(
        jsonb_build_object(
          'limit', 5,
          'seriesIds', jsonb_build_array('-970001')
        )
      )
    ) elem
  ),
  array[-970013::bigint, -970012::bigint, -970011::bigint],
  'draw_practice_problems deduplicates canonical and alias placements on batch draw'
);

-- ===========================================================================
-- 6. safe_timezone
-- ===========================================================================

select extensions.is(
  public.safe_timezone('America/New_York'),
  'America/New_York',
  'safe_timezone preserves valid IANA timezone'
);

select extensions.is(
  public.safe_timezone('Mars/Olympus_Mons'),
  'UTC',
  'safe_timezone falls back to UTC on invalid timezone'
);

select extensions.is(
  public.safe_timezone('   '),
  'UTC',
  'safe_timezone falls back to UTC on blank timezone'
);

-- ===========================================================================
-- 7. goal_scope_filter_canonicals
-- ===========================================================================

select extensions.is(
  (
    select array_agg(canonical_id order by canonical_id)
    from public.goal_scope_filter_canonicals(
      '{}'::jsonb,
      array[-970011::bigint, -970012::bigint, -970021::bigint]
    )
  ),
  array[-970021::bigint, -970012::bigint, -970011::bigint],
  'goal_scope_filter_canonicals returns all provided canonicals for empty scope'
);

select extensions.is(
  (
    select array_agg(canonical_id order by canonical_id)
    from public.goal_scope_filter_canonicals(
      '{"topic":["Algebra"]}'::jsonb,
      array[-970011::bigint, -970012::bigint, -970021::bigint]
    )
  ),
  array[-970011::bigint],
  'goal_scope_filter_canonicals filters topic-only scope accurately'
);

-- Series B contains canonical -970021 and alias -970022 (whose canonical is -970011).
select extensions.is(
  (
    select array_agg(canonical_id order by canonical_id)
    from public.goal_scope_filter_canonicals(
      '{"seriesIds":["-970002"]}'::jsonb,
      array[-970011::bigint, -970012::bigint, -970021::bigint]
    )
  ),
  array[-970021::bigint, -970011::bigint],
  'goal_scope_filter_canonicals matches series-scoped canonicals including via alias placements'
);

reset role;
select * from extensions.finish();
rollback;
