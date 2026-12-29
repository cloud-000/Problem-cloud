begin;

create extension if not exists pgtap with schema extensions;

select extensions.plan(26);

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

-- Idle wall-clock time: players' skill drifts while idle (RD inflates), while
-- problems do not forget math (problem RD stays un-inflated).
insert into public.problems (id, n, sync_key)
values (-910104, 3, 'rating-test:idle');

select public.apply_problem_rating_seeds(
  '[{"sync_key":"rating-test:idle","rating":1500,"rd":120}]', 'contest-v2'
);

insert into public.submissions (user_id, problem_id, is_correct, elapsed_ms, created_at)
values ('00000000-0000-0000-0000-000000091101', -910104, true, 12000, '2026-08-05 12:00:00+00');

create temp table idle_rd_before as
select p.rd as player_rd, r.rd as problem_rd
from public.player_ratings p
cross join public.problem_ratings r
where p.user_id = '00000000-0000-0000-0000-000000091101'
  and p.scope = 'overall'
  and r.problem_id = -910104
  and r.scope = 'overall';

-- One full year later: user 1 repeats the same problem (problem_match_weight = 0).
-- Player RD must inflate significantly; problem RD must remain unchanged.
insert into public.submissions (user_id, problem_id, is_correct, elapsed_ms, created_at)
values ('00000000-0000-0000-0000-000000091101', -910104, true, 12000, '2027-08-05 12:00:00+00');

select extensions.ok(
  (select p.rd > b.player_rd
     from public.player_ratings p cross join idle_rd_before b
    where p.user_id = '00000000-0000-0000-0000-000000091101' and p.scope = 'overall'),
  'idle wall-clock time inflates player RD'
);

select extensions.is(
  (select rd from public.problem_ratings where problem_id = -910104 and scope = 'overall'),
  (select problem_rd from idle_rd_before),
  'idle wall-clock time does not inflate problem RD on a repeat match'
);

-- Another year later: a fresh solver submits on the idle problem.
-- Without idle inflation, problem RD tightens strictly below its pre-idle value.
insert into public.submissions (user_id, problem_id, is_correct, elapsed_ms, created_at)
values ('00000000-0000-0000-0000-000000091102', -910104, true, 15000, '2028-08-05 12:00:00+00');

select extensions.ok(
  (select r.rd < b.problem_rd
     from public.problem_ratings r cross join idle_rd_before b
    where r.problem_id = -910104 and r.scope = 'overall'),
  'a fresh solver after idle time tightens problem RD without idle drift'
);

create temp view rating_idle_state as
select jsonb_build_object(
  'problems', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by problem_id)
    from public.problem_ratings r where problem_id between -910104 and -910101),
  'players', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by user_id)
    from public.player_ratings r where user_id in (
      '00000000-0000-0000-0000-000000091101', '00000000-0000-0000-0000-000000091102')),
  'history', (select jsonb_agg(to_jsonb(h) - 'id' - 'created_at' order by problem_id, submission_id)
    from public.problem_rating_history h where problem_id in (-910101, -910104)),
  'player_history', (select jsonb_agg(to_jsonb(h) - 'id' - 'created_at' order by user_id, submission_id)
    from public.player_rating_history h where user_id in (
      '00000000-0000-0000-0000-000000091101', '00000000-0000-0000-0000-000000091102')),
  'timing', (select jsonb_agg(to_jsonb(s) - 'updated_at' order by problem_id)
    from public.problem_rating_stats s where problem_id in (-910101, -910104))
) as snapshot;
create temp table rating_idle_live_state as select snapshot from rating_idle_state;

select public.recompute_ratings();
select extensions.is(
  (select snapshot from rating_idle_state),
  (select snapshot from rating_idle_live_state),
  'recompute_ratings matches live state identically across idle gaps'
);

-- ---------------------------------------------------------------------------
-- Rating purity: assisted solves, multi-try solves, and non-negative clean wins
-- ---------------------------------------------------------------------------
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000091103', 'authenticated', 'authenticated',
   'purity-assisted@example.test', '{"username":"purity_assisted"}'),
  ('00000000-0000-0000-0000-000000091104', 'authenticated', 'authenticated',
   'purity-multitry@example.test', '{"username":"purity_multitry"}');

insert into public.problems (id, n, sync_key, choices, answer_index)
values
  (-910105, 4, 'rating-test:mcq', array['1','2','3','4','5'], 0),
  (-910106, 5, 'rating-test:short', null, -1),
  (-910107, 6, 'rating-test:slow-easy', null, -1);

select public.apply_problem_rating_seeds('[
  {"sync_key":"rating-test:mcq","rating":1500,"rd":100},
  {"sync_key":"rating-test:short","rating":1500,"rd":100},
  {"sync_key":"rating-test:slow-easy","rating":1000,"rd":60}
]', 'contest-v2');

-- 1. Assisted (Coach or hints_used > 0) stays completely unrated.
insert into public.submissions (user_id, problem_id, is_correct, elapsed_ms, assisted, hints_used, created_at)
values
  ('00000000-0000-0000-0000-000000091103', -910105, true, 15000, true, 0, '2028-09-01 12:00:00+00'),
  ('00000000-0000-0000-0000-000000091103', -910106, true, 15000, false, 2, '2028-09-01 12:05:00+00');

select extensions.ok(
  not exists (
    select 1 from public.player_ratings
    where user_id = '00000000-0000-0000-0000-000000091103' and scope = 'overall'
  ),
  'assisted and hinted submissions do not create or update player ratings'
);

select extensions.is(
  (select rating from public.problem_ratings where problem_id = -910105 and scope = 'overall'),
  1500::real,
  'assisted submissions do not move problem ratings'
);

-- 2. Multi-try MCQ counts as a miss for the player and zero weight for the problem.
insert into public.submissions (user_id, problem_id, is_correct, elapsed_ms, tries_used, created_at)
values ('00000000-0000-0000-0000-000000091104', -910105, true, 15000, 1, '2028-09-02 12:00:00+00');

select extensions.ok(
  (select rating < 1500 from public.player_ratings
   where user_id = '00000000-0000-0000-0000-000000091104' and scope = 'overall'),
  'multi-try MCQ solve is graded as a miss for the player'
);

select extensions.is(
  (select rating from public.problem_ratings where problem_id = -910105 and scope = 'overall'),
  1500::real,
  'multi-try MCQ solve does not move the problem rating'
);

-- 3. Multi-try short-answer (tries_used = 1) never moves the problem rating.
insert into public.submissions (user_id, problem_id, is_correct, elapsed_ms, tries_used, created_at)
values ('00000000-0000-0000-0000-000000091104', -910106, true, 15000, 1, '2028-09-02 12:10:00+00');

select extensions.is(
  (select rating from public.problem_ratings where problem_id = -910106 and scope = 'overall'),
  1500::real,
  'multi-try short-answer solve does not move the problem rating'
);

-- 4. Softened time never makes a clean first-try win lose rating, even when
--    far slower than the problem's geometric-mean solve time against an easy problem.
insert into public.problem_rating_stats (problem_id, solve_count, ln_time_ewma)
values (-910107, 10, ln(5000.0))
on conflict (problem_id) do update
  set solve_count = excluded.solve_count,
      ln_time_ewma = excluded.ln_time_ewma;

create temp table slow_win_before as
select rating from public.player_ratings
where user_id = '00000000-0000-0000-0000-000000091101' and scope = 'overall';

insert into public.submissions (user_id, problem_id, is_correct, elapsed_ms, tries_used, created_at)
values ('00000000-0000-0000-0000-000000091101', -910107, true, 600000, 0, '2028-09-03 12:00:00+00');

select extensions.ok(
  (select p.rating >= b.rating
     from public.player_ratings p cross join slow_win_before b
    where p.user_id = '00000000-0000-0000-0000-000000091101' and p.scope = 'overall'),
  'a slow clean first-try win against an easy problem never loses player rating'
);

create temp view purity_state as
select jsonb_build_object(
  'problems', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by problem_id)
    from public.problem_ratings r where problem_id in (-910105, -910106)),
  'players', (select jsonb_agg(to_jsonb(r) - 'updated_at' order by user_id)
    from public.player_ratings r where user_id in (
      '00000000-0000-0000-0000-000000091103', '00000000-0000-0000-0000-000000091104'))
) as snapshot;
create temp table purity_live_state as select snapshot from purity_state;

select public.recompute_ratings();
select extensions.is(
  (select snapshot from purity_state),
  (select snapshot from purity_live_state),
  'recompute_ratings reproduces assisted and multi-try purity rules identically'
);

select * from extensions.finish();
rollback;
