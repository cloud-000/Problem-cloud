begin;

create extension if not exists pgtap with schema extensions;
select extensions.plan(15);

insert into auth.users (id, aud, role, email, raw_user_meta_data)
values
  (
    '00000000-0000-0000-0000-000000096001',
    'authenticated',
    'authenticated',
    'practice-v2-a@example.test',
    '{"username":"practice_v2_a"}'::jsonb
  ),
  (
    '00000000-0000-0000-0000-000000096002',
    'authenticated',
    'authenticated',
    'practice-v2-b@example.test',
    '{"username":"practice_v2_b"}'::jsonb
  );

insert into public.problems (id, n, statement, topic, sync_key)
values
  (-960001, 0, 'V2 problem 1', 'Algebra', 'test:practice-v2-1'),
  (-960002, 1, 'V2 problem 2', 'Geometry', 'test:practice-v2-2');

insert into public.goals (id, user_id, title, scope, target)
values (
  -960001,
  '00000000-0000-0000-0000-000000096001',
  'AIME Goal',
  '{}'::jsonb,
  '{"type":"volume","count":10,"period":"week"}'::jsonb
);

-- Act as User A via authenticated role.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000096001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

insert into public.practice_sessions (user_id, preset_key, name, settings)
values (
  '00000000-0000-0000-0000-000000096001',
  'aime_10_plus',
  'AIME 10+',
  '{"format":"practice"}'::jsonb
);

insert into public.practice_sessions (user_id, goal_id, name, settings)
values (
  '00000000-0000-0000-0000-000000096001',
  -960001,
  'Goal: AIME Goal',
  '{"format":"practice"}'::jsonb
);

select extensions.throws_ok(
  $$insert into public.practice_sessions (user_id, preset_key, name, settings)
    values ('00000000-0000-0000-0000-000000096001', 'aime_10_plus', 'Dup', '{}'::jsonb)$$,
  '23505',
  null,
  'only one active session per preset_key is allowed per user'
);

select extensions.throws_ok(
  $$insert into public.practice_sessions (user_id, goal_id, name, settings)
    values ('00000000-0000-0000-0000-000000096001', -960001, 'Dup Goal', '{}'::jsonb)$$,
  '23505',
  null,
  'only one active session per goal_id is allowed per user'
);

update public.practice_sessions
set status = 'ended', ended_at = now()
where user_id = '00000000-0000-0000-0000-000000096001'
  and preset_key = 'aime_10_plus';

select extensions.lives_ok(
  $$insert into public.practice_sessions (user_id, preset_key, name, settings)
    values ('00000000-0000-0000-0000-000000096001', 'aime_10_plus', 'AIME 10+ Fresh', '{}'::jsonb)$$,
  'archiving an active preset session allows creating a new active session for that preset'
);

-- Client metadata column updates succeed; counter column updates remain blocked.
select extensions.lives_ok(
  $$update public.practice_sessions
    set current_position = 2, is_ephemeral = false, last_active_at = now()
    where user_id = '00000000-0000-0000-0000-000000096001'
      and preset_key = 'aime_10_plus'
      and status = 'active'$$,
  'authenticated client can update Practice v2 session metadata columns'
);

select extensions.throws_ok(
  $$update public.practice_sessions
    set times_seen = 99
    where user_id = '00000000-0000-0000-0000-000000096001'
      and preset_key = 'aime_10_plus'
      and status = 'active'$$,
  '42501',
  null,
  'authenticated client cannot directly update counter columns'
);

-- Entries insertion and unique (session_id, position).
insert into public.practice_session_entries (
  user_id, session_id, position, problem_id, canonical_id, source_label, draft_answer, selected_choice
) values (
  '00000000-0000-0000-0000-000000096001',
  (select id from public.practice_sessions
    where user_id = '00000000-0000-0000-0000-000000096001'
      and preset_key = 'aime_10_plus' and status = 'active'),
  1,
  -960001,
  -960001,
  '2020 AIME I #1',
  '42',
  null
);

select extensions.throws_ok(
  $$insert into public.practice_session_entries (
      user_id, session_id, position, problem_id, canonical_id, source_label
    ) values (
      '00000000-0000-0000-0000-000000096001',
      (select id from public.practice_sessions
        where user_id = '00000000-0000-0000-0000-000000096001'
          and preset_key = 'aime_10_plus' and status = 'active'),
      1,
      -960002,
      -960002,
      '2020 AIME I #2'
    )$$,
  '23505',
  null,
  'duplicate position in same session is rejected'
);

update public.practice_session_entries
set dismissed = true, status = 'solved', completed_at = now()
where user_id = '00000000-0000-0000-0000-000000096001' and position = 1;

select extensions.is(
  (select status from public.practice_session_entries
    where user_id = '00000000-0000-0000-0000-000000096001' and position = 1),
  'solved',
  'owner can update entry status and flags'
);

-- practice_user_state tracking and FK on delete set null.
insert into public.practice_user_state (user_id, active_session_id)
values (
  '00000000-0000-0000-0000-000000096001',
  (select id from public.practice_sessions
    where user_id = '00000000-0000-0000-0000-000000096001'
      and goal_id = -960001 and status = 'active')
);

-- Switch to User B and verify RLS blocks cross-user reads/attaches.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000096002', true);

select extensions.is(
  (select count(*) from public.practice_session_entries),
  0::bigint,
  'RLS hides User A entries from User B'
);

select extensions.throws_ok(
  $$insert into public.practice_session_entries (
      user_id, session_id, position, problem_id, canonical_id, source_label
    ) values (
      '00000000-0000-0000-0000-000000096002',
      (select max(id) from public.practice_sessions
        where preset_key = 'aime_10_plus'),
      2,
      -960002,
      -960002,
      'Unauthorized'
    )$$,
  '42501',
  null,
  'RLS prevents User B from inserting entries into User A session'
);

insert into public.practice_sessions (user_id, name, settings)
values (auth.uid(), 'B practice', '{}');
update public.practice_sessions set status = 'ended', ended_at = now() where name = 'B practice';

select extensions.throws_ok(
  $$update public.practice_sessions set goal_id = -960001 where name = 'B practice'$$,
  '42501',
  null,
  'User B cannot attach User A goal to an existing session'
);

select extensions.throws_ok(
  $$insert into public.practice_sessions (user_id, goal_id, name, settings)
    values (auth.uid(), -960001, 'Foreign goal', '{}')$$,
  '42501',
  null,
  'User B cannot create a session linked to User A goal'
);

-- Switch back to User A and verify deleting the active session clears active_session_id.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000096001', true);

select extensions.throws_ok(
  $$insert into public.practice_user_state (user_id, active_session_id)
    values ('00000000-0000-0000-0000-000000096001', -999999)$$,
  '42501',
  null,
  'RLS prevents pointing active_session_id at an unowned or missing session'
);

update public.practice_sessions set current_position = 1 where goal_id = -960001;
select extensions.is(
  (select current_position from public.practice_sessions where goal_id = -960001),
  1,
  'User A can update a session linked to their own goal'
);

delete from public.practice_sessions
where user_id = '00000000-0000-0000-0000-000000096001'
  and goal_id = -960001;

select extensions.is(
  (select active_session_id from public.practice_user_state
    where user_id = '00000000-0000-0000-0000-000000096001'),
  null::bigint,
  'deleting active session sets practice_user_state.active_session_id to null'
);

-- Verify User B cannot read User A practice_user_state.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000096002', true);
select extensions.is(
  (select count(*) from public.practice_user_state),
  0::bigint,
  'RLS hides User A practice_user_state from User B'
);

reset role;
select * from extensions.finish();
rollback;
