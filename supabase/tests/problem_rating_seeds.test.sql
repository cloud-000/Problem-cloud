begin;

create extension if not exists pgtap with schema extensions;

select extensions.plan(15);

insert into public.problems (id, n, sync_key)
values (-910101, 0, 'rating-test:played'), (-910102, 1, 'rating-test:cold');

insert into public.problems (id, n, sync_key, canonical_id)
values (-910103, 2, 'rating-test:alias', -910101);

insert into auth.users (id, aud, role, email, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000091101', 'authenticated', 'authenticated',
   'seed-test-one@example.test', '{"username":"seed_test_one"}'),
  ('00000000-0000-0000-0000-000000091102', 'authenticated', 'authenticated',
   'seed-test-two@example.test', '{"username":"seed_test_two"}');

select extensions.ok(
  has_function_privilege('service_role', 'public.apply_problem_rating_seeds(jsonb,text,boolean)', 'execute')
  and not has_function_privilege('anon', 'public.apply_problem_rating_seeds(jsonb,text,boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.apply_problem_rating_seeds(jsonb,text,boolean)', 'execute'),
  'only the service role can import seeds through the API'
);

select extensions.is(
  public.apply_problem_rating_seeds('[
    {"sync_key":"rating-test:played","rating":900,"rd":350},
    {"sync_key":"rating-test:cold","rating":1750,"rd":240},
    {"sync_key":"rating-test:alias","rating":2400,"rd":350}
  ]', 'contest-v1'),
  '{"seeds":2,"replay":null}'::jsonb,
  'an import seeds both canonical rows and ignores the alias'
);

select extensions.is(
  (select rating from public.problem_ratings where problem_id = -910102),
  1750::real, 'a cold problem immediately exposes its seed rating'
);

select extensions.is(
  public.apply_problem_rating_seeds('[{"sync_key":"rating-test:played","rating":1100,"rd":350}]', 'contest-v2'),
  '{"seeds":0,"replay":null}'::jsonb,
  'a default import preserves existing versioned seeds'
);

insert into public.submissions (user_id, problem_id, is_correct, elapsed_ms, created_at)
values ('00000000-0000-0000-0000-000000091101', -910101, false, 10000, '2026-08-01 12:00:00+00');

create temp table first_rated_result as
select r.rating as problem_rating, p.rating as player_rating
from public.problem_ratings r cross join public.player_ratings p
where r.problem_id = -910101 and p.user_id = '00000000-0000-0000-0000-000000091101';

select extensions.ok(
  (select problem_rating > 900 and problem_rating < 971 from first_rated_result),
  'one unexpected miss moves the problem fewer than 71 points'
);
select extensions.ok(
  (select player_rating < 1400 from first_rated_result),
  'the same miss still has normal weight on the player side'
);

-- Simulate a request that acquired its ID first but reached rating second.
insert into public.submissions (id, user_id, problem_id, is_correct, elapsed_ms, created_at)
overriding system value
values (-910101, '00000000-0000-0000-0000-000000091101', -910103, false, 14000,
        '2026-08-02 12:00:00+00');

insert into public.submissions (user_id, problem_id, is_correct, elapsed_ms, created_at)
values ('00000000-0000-0000-0000-000000091101', -910103, true, 16000, '2026-08-03 12:00:00+00');

select extensions.is(
  (select rating from public.problem_ratings where problem_id = -910101),
  (select problem_rating from first_rated_result),
  'later attempts through an alias cannot move the canonical problem'
);
select extensions.is(
  (select matches from public.player_ratings where user_id = '00000000-0000-0000-0000-000000091101'),
  3, 'later encounters still rate the player'
);
select extensions.is(
  (select solve_count from public.problem_rating_stats where problem_id = -910101),
  0, 'a later solve by the same account does not warm up timing calibration'
);

insert into public.submissions (user_id, problem_id, is_correct, elapsed_ms, created_at)
values ('00000000-0000-0000-0000-000000091102', -910101, true, 23000, '2026-08-04 12:00:00+00');

select extensions.ok(
  (select r.rating < f.problem_rating
     from public.problem_ratings r cross join first_rated_result f
    where r.problem_id = -910101),
  'a different solver can move the problem'
);

create temp view rating_test_state as
select jsonb_build_object(
  'problems', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by problem_id)
    from public.problem_ratings r where problem_id between -910103 and -910101),
  'players', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by user_id)
    from public.player_ratings r where user_id in (
      '00000000-0000-0000-0000-000000091101', '00000000-0000-0000-0000-000000091102')),
  'history', (select jsonb_agg(to_jsonb(h) - 'id' - 'created_at' order by submission_id)
    from public.problem_rating_history h where problem_id = -910101),
  'player_history', (select jsonb_agg(to_jsonb(h) - 'id' - 'created_at' order by submission_id)
    from public.player_rating_history h where user_id in (
      '00000000-0000-0000-0000-000000091101', '00000000-0000-0000-0000-000000091102')),
  'timing', (select to_jsonb(s) - 'updated_at'
    from public.problem_rating_stats s where problem_id = -910101)
) as snapshot;
create temp table rating_test_live_state as select snapshot from rating_test_state;

select public.recompute_ratings();
select extensions.is(
  (select snapshot from rating_test_state),
  (select snapshot from rating_test_live_state),
  'replay exactly reproduces live seeded ratings, timing stats, and both histories'
);

select extensions.ok(
  (public.apply_problem_rating_seeds(
    '[{"sync_key":"rating-test:played","rating":1100,"rd":300}]', 'contest-v2', true
  )->'replay'->>'matches')::bigint >= 4,
  'an explicit change to a played seed replays the log during import'
);
select extensions.is(
  (select seed_version from public.problem_ratings where problem_id = -910101),
  'contest-v2', 'the played problem carries the replacement version'
);
select extensions.ok(
  (select rating between 1029 and 1171 and attempts = 4 from public.problem_ratings where problem_id = -910101),
  'the replay starts from the replacement seed and preserves the attempt count'
);

select extensions.is(
  (select rd from public.problem_ratings where problem_id = -910102),
  240::real, 'an untouched seed deviation survives both rebuilds'
);

select * from extensions.finish();
rollback;
