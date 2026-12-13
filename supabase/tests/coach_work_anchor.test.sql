begin;

create extension if not exists pgtap with schema extensions;
select extensions.plan(4);

insert into auth.users (id, aud, role, email, raw_user_meta_data)
values (
  '00000000-0000-0000-0000-000000095016',
  'authenticated',
  'authenticated',
  'coach-anchor@example.test',
  '{"username":"coach_anchor_regression"}'::jsonb
);

insert into public.problems (id, n, sync_key)
values (-950016, 1, 'test:coach-work-anchor');

insert into public.ai_conversations (user_id, problem_id, kind)
values ('00000000-0000-0000-0000-000000095016', -950016, 'work');

select extensions.throws_ok(
  $$insert into public.ai_conversations (user_id, problem_id, kind)
    values ('00000000-0000-0000-0000-000000095016', -950016, 'work')$$,
  '23505',
  null,
  'a sessionless problem allows just one live work thread'
);

update public.ai_conversations
set retired_at = now()
where user_id = '00000000-0000-0000-0000-000000095016'
  and problem_id = -950016;

select extensions.lives_ok(
  $$insert into public.ai_conversations (user_id, problem_id, kind)
    values ('00000000-0000-0000-0000-000000095016', -950016, 'work')$$,
  'retirement lets a fresh thread claim the slot'
);

select extensions.is(
  (select count(*) from public.ai_conversations
    where user_id = '00000000-0000-0000-0000-000000095016'
      and problem_id = -950016 and archived_at is null),
  2::bigint,
  'retirement preserves the earlier thread in history'
);

select extensions.ok(
  has_table_privilege('authenticated', 'public.user_problem_index', 'SELECT'),
  'authenticated catalog reads survive view recreation'
);

select * from extensions.finish();
rollback;
