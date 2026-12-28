begin;

select plan(6);

-- 1. Privilege checks
select ok(
  not has_function_privilege('anon', 'public.refresh_catalog_tag_stats()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.refresh_catalog_tag_stats()', 'EXECUTE'),
  'refresh_catalog_tag_stats is revoked from anon and authenticated'
);

select ok(
  has_function_privilege('anon', 'public.catalog_tags()', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.catalog_tags()', 'EXECUTE'),
  'catalog_tags is executable by anon and authenticated'
);

-- 2. Precomputed catalog_tags() matches live aggregation exactly
select results_eq(
  $$
    select tag, problem_count, primary_topic
    from public.catalog_tags()
  $$,
  $$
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
    order by problem_count desc, t asc
  $$,
  'precomputed catalog_tags() matches live canonical tag aggregation'
);

-- 3. sync_scraped_content(true) dry-run does not mutate catalog_tag_stats
truncate public._import_series, public._import_tests, public._import_problems;

insert into public._import_series (name, aops_id, is_official)
values ('__tag_test_series__', -999999, false);

insert into public._import_tests (sync_key, series_name, name, year, section)
values ('manual' || chr(31) || '__tag_test_series__' || chr(31) || '2026' || chr(31) || 'T1' || chr(31) || '-1',
        '__tag_test_series__', 'T1', 2026, -1);

insert into public._import_problems (sync_key, test_sync_key, n, statement, topic, tags)
values
  ('manual' || chr(31) || '__tag_test_series__' || chr(31) || '2026' || chr(31) || 'T1' || chr(31) || '-1' || chr(31) || 'n' || chr(31) || '0',
   'manual' || chr(31) || '__tag_test_series__' || chr(31) || '2026' || chr(31) || 'T1' || chr(31) || '-1',
   0, 'P1', 'G', array['__synthetic_unique_tag__']),
  ('manual' || chr(31) || '__tag_test_series__' || chr(31) || '2026' || chr(31) || 'T1' || chr(31) || '-1' || chr(31) || 'n' || chr(31) || '1',
   'manual' || chr(31) || '__tag_test_series__' || chr(31) || '2026' || chr(31) || 'T1' || chr(31) || '-1',
   1, 'P2', 'G', array['__synthetic_unique_tag__']),
  ('manual' || chr(31) || '__tag_test_series__' || chr(31) || '2026' || chr(31) || 'T1' || chr(31) || '-1' || chr(31) || 'n' || chr(31) || '2',
   'manual' || chr(31) || '__tag_test_series__' || chr(31) || '2026' || chr(31) || 'T1' || chr(31) || '-1',
   2, 'P3', 'A', array['__synthetic_unique_tag__']);

select is(
  (select applied from public.sync_scraped_content(true)),
  false,
  'sync_scraped_content(true) performs a dry run'
);

select is(
  (select count(*)::int from public.catalog_tags() where tag = '__synthetic_unique_tag__'),
  0,
  'dry run does not add synthetic tag to catalog_tag_stats'
);

-- 4. sync_scraped_content(false) refreshes catalog_tag_stats with accurate count and primary_topic
select public.sync_scraped_content(false);

select is(
  (select array[problem_count::text, primary_topic]
   from public.catalog_tags()
   where tag = '__synthetic_unique_tag__'),
  array['3', 'G'],
  'sync_scraped_content(false) refreshes catalog_tag_stats with new tag count and primary_topic'
);

select * from finish();

rollback;
