begin;

create extension if not exists pgtap with schema extensions;
select extensions.plan(61);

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

-- ===========================================================================
-- 8. home_dashboard, review_workspace_summary, and practice_bootstrap RPCs
-- ===========================================================================

-- Populate an official solution on -970011 so has_solution true/false is exercised
reset role;
update public.problems
set official_solutions = array['Official solution for Opt problem 11']
where id = -970011;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000097001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

-- Seed User A submissions (-970011, -970012), queued debrief (-970013, no submission),
-- goal, onboarding, active test session, and a second active practice session.
insert into public.submissions (user_id, problem_id, selected_choice, is_correct, skipped, elapsed_ms, source)
values
  ('00000000-0000-0000-0000-000000097001', -970011, 0, true, false, 12000, 'practice'),
  ('00000000-0000-0000-0000-000000097001', -970012, 1, false, false, 24000, 'practice');

insert into public.problem_debriefs (user_id, problem_id, requeue_after, requeue_reason, bookmarked)
values (
  '00000000-0000-0000-0000-000000097001',
  -970013,
  now() - interval '1 hour',
  'manual',
  true
);

insert into public.goals (user_id, title, scope, target, is_primary)
values (
  '00000000-0000-0000-0000-000000097001',
  'Opt Test Goal',
  '{"seriesIds":["-970001"]}'::jsonb,
  '{"type":"volume","count":10}'::jsonb,
  true
);

insert into public.user_onboarding (user_id, welcome_status)
values ('00000000-0000-0000-0000-000000097001', 'completed');

insert into public.practice_sessions (user_id, name, settings)
values
  (
    '00000000-0000-0000-0000-000000097001',
    'Opt Active Test Session',
    '{"format":"test"}'::jsonb
  ),
  (
    '00000000-0000-0000-0000-000000097001',
    'Opt Secondary Practice Session',
    '{"format":"practice","mode":"new"}'::jsonb
  );

insert into public.practice_user_state (user_id, active_session_id)
values (
  '00000000-0000-0000-0000-000000097001',
  (select id from public.practice_sessions where name = 'Opt Counter Session')
)
on conflict (user_id) do update
  set active_session_id = excluded.active_session_id;

-- 8a. home_dashboard assertions (User A)
select extensions.is(
  (public.home_dashboard(400) ->> 'hasCoachConversation')::boolean,
  true,
  'home_dashboard reports hasCoachConversation = true when user has unarchived thread'
);

select extensions.is(
  public.home_dashboard(400) -> 'onboarding' ->> 'welcome_status',
  'completed',
  'home_dashboard returns user onboarding row'
);

select extensions.is(
  public.home_dashboard(400) -> 'activeTestSession' ->> 'name',
  'Opt Active Test Session',
  'home_dashboard returns active test-format session'
);

select extensions.is(
  jsonb_array_length(public.home_dashboard(400) -> 'paceSubmissions'),
  2,
  'home_dashboard returns user paceSubmissions'
);

select extensions.is(
  jsonb_build_array(
    jsonb_array_length(public.home_dashboard(400) -> 'debriefs'),
    jsonb_array_length(public.home_dashboard(400) -> 'goals')
  ),
  jsonb_build_array(1, 1),
  'home_dashboard returns user debriefs and goals'
);

-- 8b. review_workspace_summary assertions (User A)
select extensions.is(
  jsonb_build_array(
    jsonb_array_length(public.review_workspace_summary(300) -> 'submissions'),
    jsonb_array_length(public.review_workspace_summary(300) -> 'debriefs')
  ),
  jsonb_build_array(2, 1),
  'review_workspace_summary returns recent submissions and user debriefs'
);

select extensions.is(
  (
    select array_agg((p ->> 'id')::bigint order by (p ->> 'id')::bigint)
    from jsonb_array_elements(public.review_workspace_summary(300) -> 'problems') p
  ),
  array[-970013::bigint, -970012::bigint, -970011::bigint],
  'review_workspace_summary deduplicates problems across submissions and queued debriefs'
);

select extensions.is(
  (
    select bool_and(
      not (p ? 'statement')
      and not (p ? 'choices')
      and not (p ? 'official_solutions')
      and not (p ? 'notes')
      and not (p ? 'progress')
    )
    from jsonb_array_elements(public.review_workspace_summary(300) -> 'problems') p
  ),
  true,
  'review_workspace_summary omits heavy problem body/solution/progress columns'
);

select extensions.is(
  (
    select jsonb_object_agg(p ->> 'id', p -> 'has_solution')
    from jsonb_array_elements(public.review_workspace_summary(300) -> 'problems') p
    where (p ->> 'id')::bigint in (-970011, -970012)
  ),
  '{"-970011": true, "-970012": false}'::jsonb,
  'review_workspace_summary computes has_solution accurately'
);

select extensions.is(
  (
    select jsonb_build_array(
      (p -> 'rating' ->> 'rating')::double precision,
      p -> 'tests' -> 'series' ->> 'name'
    )
    from jsonb_array_elements(public.review_workspace_summary(300) -> 'problems') p
    where (p ->> 'id')::bigint = -970011
  ),
  jsonb_build_array(
    (select rating from public.problem_ratings where problem_id = -970011 and scope = 'overall'),
    'Opt Test Series A'
  ),
  'review_workspace_summary embeds problem rating and test series name'
);

-- 8c. practice_bootstrap assertions (User A)
select extensions.is(
  (public.practice_bootstrap(null) ->> 'resolvedSessionId')::bigint,
  (select id from public.practice_sessions where name = 'Opt Counter Session'),
  'practice_bootstrap resolves activeSessionId and ignores test-format sessions'
);

select extensions.is(
  (
    select array_agg((e ->> 'position')::integer order by (e ->> 'position')::integer)
    from jsonb_array_elements(public.practice_bootstrap(null) -> 'activeEntries') e
  ),
  array[2, 3],
  'practice_bootstrap returns active session entries ordered by position'
);

select extensions.is(
  (
    select (cp ->> 'statement') is not null
       and (cp -> 'tests' -> 'series' ->> 'name') = 'Opt Test Series A'
       and (cp -> 'rating' ->> 'rating') is not null
    from (select public.practice_bootstrap(null) -> 'currentProblem' as cp) q
  ),
  true,
  'practice_bootstrap hydrates currentProblem with statement, tests, and rating'
);

select extensions.is(
  (
    select (public.practice_bootstrap(null) -> 'debriefs' -> 0 ->> 'bookmarked')::boolean
  ),
  true,
  'practice_bootstrap returns user debriefs including bookmarks'
);

select extensions.is(
  (
    public.practice_bootstrap(
      (select id from public.practice_sessions where name = 'Opt Secondary Practice Session')
    ) ->> 'resolvedSessionId'
  )::bigint,
  (select id from public.practice_sessions where name = 'Opt Secondary Practice Session'),
  'practice_bootstrap honors p_requested_session_id when active'
);

-- 8d. Two-user RLS isolation (User B must see none of User A data)
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000097002', true);

select extensions.is(
  (
    select (d ->> 'hasCoachConversation')::boolean = false
       and (d -> 'onboarding') = 'null'::jsonb
       and (d -> 'activeTestSession') = 'null'::jsonb
       and jsonb_array_length(d -> 'paceSubmissions') = 0
       and jsonb_array_length(d -> 'debriefs') = 0
       and jsonb_array_length(d -> 'goals') = 0
    from (select public.home_dashboard(400) as d) q
  ),
  true,
  'home_dashboard enforces RLS isolation for another user'
);

select extensions.is(
  (
    select jsonb_array_length(r -> 'submissions') = 0
       and jsonb_array_length(r -> 'debriefs') = 0
       and jsonb_array_length(r -> 'problems') = 0
    from (select public.review_workspace_summary(300) as r) q
  ),
  true,
  'review_workspace_summary enforces RLS isolation for another user'
);

select extensions.is(
  (
    select jsonb_array_length(b -> 'sessions') = 0
       and jsonb_array_length(b -> 'activeEntries') = 0
       and jsonb_array_length(b -> 'debriefs') = 0
       and (b -> 'resolvedSessionId') = 'null'::jsonb
       and (b -> 'currentProblem') = 'null'::jsonb
    from (select public.practice_bootstrap(null) as b) q
  ),
  true,
  'practice_bootstrap enforces RLS isolation for another user'
);

reset role;
select * from extensions.finish();
rollback;
