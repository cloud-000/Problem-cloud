-- Content sync: idempotent, non-destructive merge of scraped contest content
-- (series / tests / problems) from the AoPS-Scrape pipeline into the live tables.
--
-- WHY THIS EXISTS
-- The scraper is the source of truth for problem *content*, but the cloud is the
-- source of truth for *curation* (difficulty, quality, verified, notes) and for
-- all user data (submissions, feedback, practice sessions) that FK into
-- problems.id ON DELETE CASCADE. A naive "reload the tables" would cascade-delete
-- every user's history and renumber the ids everything points at. So instead we:
--
--   1. Never delete. Ids are assigned once on INSERT and are immutable forever;
--      ON CONFLICT DO UPDATE keeps the existing row (and its id) and only
--      rewrites scraper-owned columns. Every FK stays valid across every sync.
--   2. Match on a stable, source-agnostic `sync_key` (below), NOT on the
--      scraper's volatile row ids and NOT on aops ids (7 tests / 178 problems are
--      PDF-only and have none — and NULLs never dedup, so they'd duplicate).
--   3. Seed-then-lock curator columns: set them on first INSERT, and for
--      problems.difficulty / problems.quality allow populating a positive value
--      when the existing value is still unenriched (0/null), while never
--      overwriting non-zero curated values (or verified/notes) on UPDATE.
--   4. Resolve per-problem response metadata at the content boundary: explicit
--      problem declaration, test default, then only source-structural fallbacks.
--      Ambiguous rows stay `unknown` / `needs_review`; runtime code never writes
--      inferred classifications back here.
--   5. Flag, never remove, live rows a scrape no longer covers (see
--      public.sync_unmatched_problems()).
--
-- SYNC_KEY FORMULA  (delimiter = chr(31), the U+001F unit separator — chosen so
-- it never occurs in a title, letting us use raw values with no slug/case
-- folding, which keeps the scraper's JS and this SQL byte-for-byte identical):
--
--   series   : matched on name (already unique) — no sync_key column needed.
--   test     : aops-sourced  -> 'aops'   ∙ aops_category_id ∙ section
--              PDF/manual     -> 'manual' ∙ series_name ∙ year ∙ name ∙ section
--   problem  : <test.sync_key> ∙ 'n' ∙ n
--
-- (∙ = chr(31)). The scraper MUST emit these exact strings into the staging
-- tables; public.backfill_content_sync_keys() reproduces them for legacy rows.
--
-- RUNBOOK (service_role, against the linked project):
--   psql "$DATABASE_URL" -f staging_load.sql                     -- fill _import_*
--   psql "$DATABASE_URL" -c "select * from sync_scraped_content(true);"   -- dry run
--   psql "$DATABASE_URL" -c "select * from sync_scraped_content(false);"  -- apply
--   psql "$DATABASE_URL" -c "select * from sync_unmatched_problems();"    -- review


-- ---------------------------------------------------------------------------
-- Staging tables. Transient; TRUNCATE + reload each sync. UNLOGGED (no WAL /
-- backup — they hold nothing durable). service_role-only: RLS on with no policy
-- denies anon/authenticated, and service_role bypasses RLS.
-- ---------------------------------------------------------------------------
create unlogged table public._import_series (
  name        text primary key,
  aops_id     integer,
  is_official boolean not null default false
);

create unlogged table public._import_tests (
  sync_key         text primary key,
  series_name      text not null,   -- resolved to series_id at merge time
  name             text not null,
  year             integer,
  aops_category_id text,
  section          integer not null default -1,
  type             text,
  division         text,
  division_order   smallint,
  format           text,
  format_order     smallint,
  is_computational boolean not null default false,
  response_kind    text check (response_kind in
                       ('mcq', 'short_answer', 'proof', 'construction',
                        'estimation', 'interactive', 'unknown')),
  answer_status    text check (answer_status in
                       ('source_missing', 'not_applicable', 'needs_review')),
  coupling_mode    text not null default 'independent' check (coupling_mode in
                       ('independent', 'partial_bundles', 'bundled', 'progressive')),
  context_blocks   jsonb check (context_blocks is null or pg_catalog.jsonb_typeof(context_blocks) = 'array'),
  source_links     jsonb check (source_links is null or pg_catalog.jsonb_typeof(source_links) = 'array'),
  difficulty       integer default 0,   -- seed-only
  quality          integer default 0    -- seed-only
);

create unlogged table public._import_problems (
  sync_key           text primary key,
  test_sync_key      text not null,   -- resolved to test_id at merge time
  -- Duplicate pointer: the sync_key of the CANONICAL problem this row is an alias
  -- of (same real-world problem under another test). NULL / equal to sync_key
  -- means "not an alias". Resolved to problems.canonical_id after the problem
  -- upsert (a second pass, since the canonical may be inserted in the same batch).
  canonical_sync_key text,
  n                  integer not null,
  aops_id            integer,
  statement          text,
  choices            text[],
  answer_index       integer default -1,
  official_solutions text[],
  topic              text,
  tags               text[],
  is_computational   boolean not null default false,
  response_kind      text check (response_kind in
                         ('mcq', 'short_answer', 'proof', 'construction',
                          'estimation', 'interactive', 'unknown')),
  answer_status      text check (answer_status in
                         ('known', 'source_missing', 'not_applicable', 'needs_review')),
  standalone         boolean not null default true,
  coupling_kind      text check (coupling_kind in
                         ('relay', 'cycle', 'shared_context', 'whole_test_only')),
  bundle_key         text,
  difficulty         integer default 0,   -- seed-only
  quality            integer default 0,   -- seed-only
  verified           boolean not null default false,  -- seed-only
  notes              text,                             -- seed-only
  source_links       jsonb check (source_links is null or pg_catalog.jsonb_typeof(source_links) = 'array')
);

alter table public._import_series   enable row level security;
alter table public._import_tests    enable row level security;
alter table public._import_problems enable row level security;

grant all on public._import_series   to service_role;
grant all on public._import_tests    to service_role;
grant all on public._import_problems to service_role;

-- Supabase's project default privileges auto-grant anon/authenticated on every
-- new public table (including TRUNCATE). Strip those back: staging is
-- service_role-only, no exceptions.
revoke all on public._import_series   from anon, authenticated;
revoke all on public._import_tests    from anon, authenticated;
revoke all on public._import_problems from anon, authenticated;


-- ---------------------------------------------------------------------------
-- Response-metadata resolution. These are content-import/backfill helpers, not
-- application RPCs. A problem declaration wins over its test default. Choice
-- shape is source structure, so it can safely classify legacy MCQ/short-answer
-- rows. Nothing infers proof from `not_applicable`: no choices means `unknown`
-- unless the scraper or test explicitly declares another response kind.
-- ---------------------------------------------------------------------------
create or replace function public.resolve_content_response_kind(
  problem_kind text,
  test_kind text,
  choices text[]
) returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    problem_kind,
    test_kind,
    case
      when coalesce(cardinality(choices), 0) > 1 then 'mcq'
      when cardinality(choices) = 1 then 'short_answer'
      else 'unknown'
    end
  );
$$;

create or replace function public.resolve_content_answer_status(
  problem_status text,
  test_status text,
  response_kind text,
  choices text[],
  answer_index integer
) returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    problem_status,
    case
      when answer_index >= 0
       and answer_index < coalesce(cardinality(choices), 0) then 'known'
      else null
    end,
    test_status,
    case response_kind
      when 'proof' then 'not_applicable'
      when 'mcq' then 'source_missing'
      when 'short_answer' then 'source_missing'
      else 'needs_review'
    end
  );
$$;

revoke execute on function public.resolve_content_response_kind(text, text, text[])
  from public, anon, authenticated;
revoke execute on function public.resolve_content_answer_status(text, text, text, text[], integer)
  from public, anon, authenticated;
grant execute on function public.resolve_content_response_kind(text, text, text[])
  to service_role;
grant execute on function public.resolve_content_answer_status(text, text, text, text[], integer)
  to service_role;


-- ---------------------------------------------------------------------------
-- Prepare a legacy DB for syncing. Idempotent; called at the top of
-- sync_scraped_content. Three jobs:
--   1. Backfill sync_key on rows loaded before this mechanism existed (using the
--      exact formula above), so the first sync MATCHES existing rows — preserving
--      their ids — instead of inserting duplicates.
--   2. Realign the identity sequences. The prior destructive export inserted
--      explicit ids, which does not advance a `generated by default as identity`
--      sequence, so the next auto id would collide. Fast-forward each sequence
--      past max(id) so the first freshly-inserted problem/test/series is safe.
--   3. Backfill response metadata from explicit declarations and unambiguous
--      source structure. Rows without that evidence become unknown/needs_review.
-- ---------------------------------------------------------------------------
create or replace function public.backfill_content_sync_keys()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.tests t
  set sync_key = case
    when t.aops_category_id is not null
      then 'aops'   || chr(31) || t.aops_category_id || chr(31) || t.section::text
      else 'manual' || chr(31) || coalesce(s.name, '')
                    || chr(31) || coalesce(t.year::text, '')
                    || chr(31) || t.name
                    || chr(31) || t.section::text
  end
  from public.series s
  where t.series_id = s.id
    and t.sync_key is null;

  -- Tests with no series_id (should not happen) get the manual form with an
  -- empty series component rather than being skipped.
  update public.tests t
  set sync_key = 'manual' || chr(31) || '' || chr(31) || coalesce(t.year::text, '')
                          || chr(31) || t.name || chr(31) || t.section::text
  where t.sync_key is null
    and t.aops_category_id is null;

  update public.problems p
  set sync_key = t.sync_key || chr(31) || 'n' || chr(31) || p.n::text
  from public.tests t
  where p.test_id = t.id
    and t.sync_key is not null
    and p.sync_key is null;

  with resolved as (
    select
      p.id,
      t.answer_status as test_answer_status,
      public.resolve_content_response_kind(
        p.response_kind,
        t.response_kind,
        p.choices
      ) as response_kind
    from public.problems p
    left join public.tests t on t.id = p.test_id
    where p.response_kind is null or p.answer_status is null
  )
  update public.problems p
  set
    response_kind = r.response_kind,
    answer_status = public.resolve_content_answer_status(
      p.answer_status,
      r.test_answer_status,
      r.response_kind,
      p.choices,
      p.answer_index
    )
  from resolved r
  where p.id = r.id;

  -- Realign identity sequences past the max explicit id in each table. is_called
  -- = (a row exists), so an empty table resets to hand out 1 next.
  perform pg_catalog.setval(pg_catalog.pg_get_serial_sequence('public.series', 'id'),
                            coalesce((select pg_catalog.max(id) from public.series), 1),
                            (select pg_catalog.count(*) > 0 from public.series));
  perform pg_catalog.setval(pg_catalog.pg_get_serial_sequence('public.tests', 'id'),
                            coalesce((select pg_catalog.max(id) from public.tests), 1),
                            (select pg_catalog.count(*) > 0 from public.tests));
  perform pg_catalog.setval(pg_catalog.pg_get_serial_sequence('public.problems', 'id'),
                            coalesce((select pg_catalog.max(id) from public.problems), 1),
                            (select pg_catalog.count(*) > 0 from public.problems));
end;
$$;


-- Opaque catalog generation captured by offline packages. A real singleton is
-- used instead of max(problems.built_at): deletions and metadata-only imports
-- are catalog changes too, and a timestamp aggregate cannot represent them.
create table public.catalog_revision (
  singleton boolean primary key default true check (singleton),
  revision uuid not null default gen_random_uuid(),
  updated_at timestamp with time zone not null default now()
);

insert into public.catalog_revision (singleton) values (true)
on conflict (singleton) do nothing;

alter table public.catalog_revision enable row level security;
create policy "Catalog revision is viewable by everyone."
  on public.catalog_revision for select to anon, authenticated using (true);
grant select on public.catalog_revision to anon, authenticated;
grant all on public.catalog_revision to service_role;

-- Precomputed tag counts and primary topic over canonical problems.
-- Refreshed at the end of `sync_scraped_content(false)` (and via
-- `refresh_catalog_tag_stats()`) so `public.catalog_tags()` reads ~100 rows
-- instead of sequentially scanning and sorting the entire `problems` heap.
create table public.catalog_tag_stats (
  tag           text primary key,
  problem_count bigint not null,
  primary_topic text
);

alter table public.catalog_tag_stats enable row level security;
create policy "Catalog tag stats are viewable by everyone."
  on public.catalog_tag_stats for select to anon, authenticated using (true);
grant select on public.catalog_tag_stats to anon, authenticated;
grant all on public.catalog_tag_stats to service_role;

create or replace function public.refresh_catalog_tag_stats()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.catalog_tag_stats;

  insert into public.catalog_tag_stats (tag, problem_count, primary_topic)
  with per_topic as (
    select
      t as tag,
      p.topic,
      pg_catalog.count(*)::bigint as topic_count
    from public.problems p
    cross join lateral pg_catalog.unnest(p.tags) as t
    where p.canonical_id is null
      and p.tags is not null
      and pg_catalog.cardinality(p.tags) > 0
    group by t, p.topic
  ),
  totals as (
    select
      tag,
      pg_catalog.sum(topic_count)::bigint as problem_count
    from per_topic
    group by tag
  ),
  primary_topics as (
    select distinct on (tag)
      tag,
      topic as primary_topic
    from per_topic
    where topic is not null
    order by tag, topic_count desc, topic asc
  )
  select
    tot.tag,
    tot.problem_count,
    pt.primary_topic
  from totals tot
  left join primary_topics pt on pt.tag = tot.tag;
end;
$$;

-- ---------------------------------------------------------------------------
-- The merge. Runs series -> tests -> problems in one transaction. Returns a
-- one-row summary (inserted/updated per table + unmatched count). With
-- dry_run => true it performs the full merge, captures real counts, then unwinds
-- all writes via the block's implicit savepoint (a sentinel RAISE) and returns
-- the counts anyway — so the numbers are exact with zero duplicated "what-if"
-- logic. Referential gaps (a test naming an unknown series, a problem naming an
-- unknown test) abort the whole sync loudly.
-- ---------------------------------------------------------------------------
create or replace function public.sync_scraped_content(dry_run boolean default true)
returns table (
  applied            boolean,
  series_inserted    integer,
  series_updated     integer,
  tests_inserted     integer,
  tests_updated      integer,
  problems_inserted  integer,
  problems_updated   integer,
  problems_unmatched integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_series_ins    integer := 0;
  v_series_upd    integer := 0;
  v_tests_ins     integer := 0;
  v_tests_upd     integer := 0;
  v_problems_ins  integer := 0;
  v_problems_upd  integer := 0;
  v_unmatched     integer := 0;
  v_bad           integer;
begin
  -- Bypass row-level problem triggers for the duration of this sync transaction.
  perform set_config('mathapp.skip_problem_triggers', 'true', true);

  perform public.backfill_content_sync_keys();

  -- series: match on name; aops_id / is_official are scraper-owned.
  with ins as (
    insert into public.series (name, aops_id, is_official)
    select name, aops_id, is_official
    from public._import_series
    on conflict (name) do update
      set aops_id     = excluded.aops_id,
          is_official = excluded.is_official
      where series.aops_id is distinct from excluded.aops_id
         or series.is_official is distinct from excluded.is_official
    returning (xmax = 0) as inserted
  )
  select
    pg_catalog.count(*) filter (where inserted),
    pg_catalog.count(*) filter (where not inserted)
  into v_series_ins, v_series_upd
  from ins;

  -- Fail loudly on tests referencing a series we don't have (atomic: rolls back).
  select pg_catalog.count(*) into v_bad
  from public._import_tests it
  left join public.series s on s.name = it.series_name
  where s.id is null;
  if v_bad > 0 then
    raise exception 'sync: % staging test(s) reference an unknown series', v_bad;
  end if;

  -- tests: match on sync_key. name/year/type/division/format/is_computational,
  -- coverage declarations, coupling_mode, context_blocks, source_links, and
  -- display orders are scraper-owned; difficulty/quality (and time_limit_seconds)
  -- are seed-then-lock. section and aops_category_id are identity components
  -- (baked into sync_key) so they only ever change by minting a new key -> a new
  -- row; not updated here.
  with src as (
    select it.sync_key, s.id as series_id, it.name, it.year, it.aops_category_id,
           it.section, it.type, it.division, it.division_order,
           it.format, it.format_order, it.is_computational,
           it.response_kind, it.answer_status, it.coupling_mode,
           case
             when it.context_blocks is null or pg_catalog.jsonb_array_length(it.context_blocks) = 0
               then null
             else it.context_blocks
           end as context_blocks,
           case
             when it.source_links is null or pg_catalog.jsonb_array_length(it.source_links) = 0
               then null
             else it.source_links
           end as source_links,
           it.difficulty, it.quality
    from public._import_tests it
    join public.series s on s.name = it.series_name
  ),
  ins as (
    insert into public.tests
      (sync_key, series_id, name, year, aops_category_id, section,
       type, division, division_order, format, format_order,
       is_computational, response_kind, answer_status, coupling_mode,
       context_blocks, source_links, difficulty, quality)
    select sync_key, series_id, name, year, aops_category_id, section,
           type, division, division_order, format, format_order,
           is_computational, response_kind, answer_status, coupling_mode,
           context_blocks, source_links, difficulty, quality
    from src
    on conflict (sync_key) do update
      set series_id        = excluded.series_id,
          name             = excluded.name,
          year             = excluded.year,
          type             = excluded.type,
          division         = excluded.division,
          division_order   = excluded.division_order,
          format           = excluded.format,
          format_order     = excluded.format_order,
          is_computational = excluded.is_computational,
          response_kind    = excluded.response_kind,
          answer_status    = excluded.answer_status,
          coupling_mode    = excluded.coupling_mode,
          context_blocks   = excluded.context_blocks,
          source_links     = excluded.source_links
      where tests.series_id        is distinct from excluded.series_id
         or tests.name             is distinct from excluded.name
         or tests.year             is distinct from excluded.year
         or tests.type             is distinct from excluded.type
         or tests.division         is distinct from excluded.division
         or tests.division_order   is distinct from excluded.division_order
         or tests.format           is distinct from excluded.format
         or tests.format_order     is distinct from excluded.format_order
         or tests.is_computational is distinct from excluded.is_computational
         or tests.response_kind    is distinct from excluded.response_kind
         or tests.answer_status    is distinct from excluded.answer_status
         or tests.coupling_mode    is distinct from excluded.coupling_mode
         or tests.context_blocks   is distinct from excluded.context_blocks
         or tests.source_links     is distinct from excluded.source_links
    returning (xmax = 0) as inserted
  )
  select
    pg_catalog.count(*) filter (where inserted),
    pg_catalog.count(*) filter (where not inserted)
  into v_tests_ins, v_tests_upd
  from ins;

  -- Fail loudly on problems referencing a test we don't have.
  select pg_catalog.count(*) into v_bad
  from public._import_problems ip
  left join public.tests t on t.sync_key = ip.test_sync_key
  where t.id is null;
  if v_bad > 0 then
    raise exception 'sync: % staging problem(s) reference an unknown test', v_bad;
  end if;

  -- problems: match on sync_key. Content columns are scraper-owned. Response
  -- metadata is resolved from a problem declaration, then its test default, then
  -- unambiguous source structure; verified/notes are seed-then-lock, while
  -- difficulty/quality lock once non-zero (allowing zero/null rows to be seeded
  -- with enriched positive values without clobbering curated values). test_id
  -- and n are identity components (in sync_key) and so are set on insert only.
  with classified as (
    select ip.sync_key, t.id as test_id, ip.n, ip.aops_id, ip.statement,
           ip.choices, ip.answer_index, ip.official_solutions, ip.topic, ip.tags,
           ip.is_computational,
           public.resolve_content_response_kind(
             ip.response_kind,
             t.response_kind,
             ip.choices
           ) as response_kind,
           ip.answer_status as problem_answer_status,
           t.answer_status as test_answer_status,
           ip.standalone,
           case when ip.standalone then null else ip.coupling_kind end as coupling_kind,
           case when ip.standalone then null else nullif(pg_catalog.btrim(ip.bundle_key), '') end as bundle_key,
           ip.difficulty, ip.quality, ip.verified, ip.notes,
           case
             when ip.source_links is null or pg_catalog.jsonb_array_length(ip.source_links) = 0
               then null
             else ip.source_links
           end as source_links
    from public._import_problems ip
    join public.tests t on t.sync_key = ip.test_sync_key
  ),
  src as (
    select c.*,
           public.resolve_content_answer_status(
             c.problem_answer_status,
             c.test_answer_status,
             c.response_kind,
             c.choices,
             c.answer_index
           ) as answer_status
    from classified c
  ),
  ins as (
    insert into public.problems
      (sync_key, test_id, n, aops_id, statement, choices, answer_index,
       official_solutions, topic, tags, is_computational, response_kind, answer_status,
       standalone, coupling_kind, bundle_key,
       difficulty, quality, verified, notes, source_links)
    select sync_key, test_id, n, aops_id, statement, choices, answer_index,
           official_solutions, topic, tags, is_computational, response_kind, answer_status,
           standalone, coupling_kind, bundle_key,
           difficulty, quality, verified, notes, source_links
    from src
    on conflict (sync_key) do update
      set aops_id            = excluded.aops_id,
          statement          = excluded.statement,
          choices            = excluded.choices,
          answer_index       = excluded.answer_index,
          official_solutions = excluded.official_solutions,
          topic              = excluded.topic,
          tags               = excluded.tags,
          is_computational   = excluded.is_computational,
          response_kind      = excluded.response_kind,
          answer_status      = excluded.answer_status,
          standalone         = excluded.standalone,
          coupling_kind      = excluded.coupling_kind,
          bundle_key         = excluded.bundle_key,
          source_links       = excluded.source_links,
          difficulty         = case
                                 when coalesce(problems.difficulty, 0) = 0
                                  and coalesce(excluded.difficulty, 0) > 0
                                   then excluded.difficulty
                                 else problems.difficulty
                               end,
          quality            = case
                                 when coalesce(problems.quality, 0) = 0
                                  and coalesce(excluded.quality, 0) > 0
                                   then excluded.quality
                                 else problems.quality
                               end
      where problems.aops_id            is distinct from excluded.aops_id
         or problems.statement          is distinct from excluded.statement
         or problems.choices            is distinct from excluded.choices
         or problems.answer_index       is distinct from excluded.answer_index
         or problems.official_solutions is distinct from excluded.official_solutions
         or problems.topic              is distinct from excluded.topic
         or problems.tags               is distinct from excluded.tags
         or problems.is_computational   is distinct from excluded.is_computational
         or problems.response_kind      is distinct from excluded.response_kind
         or problems.answer_status      is distinct from excluded.answer_status
         or problems.standalone         is distinct from excluded.standalone
         or problems.coupling_kind      is distinct from excluded.coupling_kind
         or problems.bundle_key         is distinct from excluded.bundle_key
         or problems.source_links       is distinct from excluded.source_links
         or (coalesce(problems.difficulty, 0) = 0 and coalesce(excluded.difficulty, 0) > 0)
         or (coalesce(problems.quality, 0) = 0 and coalesce(excluded.quality, 0) > 0)
    returning (xmax = 0) as inserted
  )
  select
    pg_catalog.count(*) filter (where inserted),
    pg_catalog.count(*) filter (where not inserted)
  into v_problems_ins, v_problems_upd
  from ins;

  -- Resolve duplicate pointers (canonical_sync_key -> canonical_id).
  -- Scraper-owned structural state. Updates in a single pass and only touches
  -- rows whose canonical_id actually changed.
  update public.problems p
  set canonical_id = c.id
  from public._import_problems ip
  left join public.problems c on c.sync_key = ip.canonical_sync_key
                             and ip.canonical_sync_key <> ip.sync_key
  where p.sync_key = ip.sync_key
    and p.canonical_id is distinct from c.id;

  -- Set-based recalculation of test answer and problem count metrics for all tests touched by this import.
  with touched_tests as (
    select distinct t.id
    from public.tests t
    join public._import_tests it on it.sync_key = t.sync_key
  ),
  counts as (
    select tt.id as test_id,
           pg_catalog.count(p.id) as total_problems,
           pg_catalog.count(p.id) filter (
             where coalesce(p.answer_status, '') <> 'not_applicable'
           ) as graded_total,
           pg_catalog.count(p.id) filter (
             where coalesce(p.answer_status, '') <> 'not_applicable'
               and (p.answer_index = -1 or p.answer_index is null)
           ) as missing_answers
    from touched_tests tt
    left join public.problems p on p.test_id = tt.id
    group by tt.id
  )
  update public.tests t
  set
    problem_count = c.total_problems::integer,
    has_all_answers = (c.graded_total > 0 and c.missing_answers = 0),
    missing_answers_count = c.missing_answers::integer
  from counts c
  where t.id = c.test_id
    and (
      t.problem_count is distinct from c.total_problems::integer
      or t.has_all_answers is distinct from (c.graded_total > 0 and c.missing_answers = 0)
      or t.missing_answers_count is distinct from c.missing_answers::integer
    );

  -- Unmatched: live problems whose test is part of THIS import (so a partial
  -- scrape never flags untouched series) but whose sync_key is absent from the
  -- staged problems — i.e. removed or renumbered upstream. Count only; detail
  -- via public.sync_unmatched_problems().
  select pg_catalog.count(*) into v_unmatched
  from public.problems p
  where p.sync_key is not null
    and p.test_id in (
      select t.id from public.tests t
      join public._import_tests it on it.sync_key = t.sync_key
    )
    and not exists (
      select 1 from public._import_problems ip where ip.sync_key = p.sync_key
    );

  if dry_run then
    -- Unwind every write above; the summary vars survive the savepoint rollback.
    raise exception using errcode = 'P0001', message = 'SYNC_DRY_RUN';
  end if;

  perform public.refresh_catalog_tag_stats();

  update public.catalog_revision
     set revision = gen_random_uuid(), updated_at = now()
   where singleton;

  return query select true, v_series_ins, v_series_upd, v_tests_ins, v_tests_upd,
                      v_problems_ins, v_problems_upd, v_unmatched;

exception
  when raise_exception then
    if sqlerrm = 'SYNC_DRY_RUN' then
      return query select false, v_series_ins, v_series_upd, v_tests_ins,
                          v_tests_upd, v_problems_ins, v_problems_upd, v_unmatched;
    else
      raise;   -- a real referential-gap abort (or anything else): propagate
    end if;
end;
$$;


-- ---------------------------------------------------------------------------
-- Detail for the unmatched (removed/renumbered) rows the summary counts. Pure
-- read of live tables vs staging, so it is meaningful in both dry-run and
-- applied states. Review these by hand; the never-delete policy means their ids
-- (and any user submissions attached to them) are preserved until you act.
-- ---------------------------------------------------------------------------
create or replace function public.sync_unmatched_problems()
returns table (
  problem_id bigint,
  test_id    bigint,
  test_name  text,
  n          integer,
  sync_key   text
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.test_id, t.name, p.n, p.sync_key
  from public.problems p
  join public.tests t on t.id = p.test_id
  where p.sync_key is not null
    and p.test_id in (
      select t2.id from public.tests t2
      join public._import_tests it on it.sync_key = t2.sync_key
    )
    and not exists (
      select 1 from public._import_problems ip where ip.sync_key = p.sync_key
    )
  order by t.name, p.n;
$$;


-- Admin surface only — never exposed to anon/authenticated.
revoke all on function public.backfill_content_sync_keys() from public, anon, authenticated;
revoke all on function public.refresh_catalog_tag_stats() from public, anon, authenticated;
revoke all on function public.sync_scraped_content(boolean) from public, anon, authenticated;
revoke all on function public.sync_unmatched_problems() from public, anon, authenticated;
grant execute on function public.backfill_content_sync_keys  to service_role;
grant execute on function public.refresh_catalog_tag_stats   to service_role;
grant execute on function public.sync_scraped_content        to service_role;
grant execute on function public.sync_unmatched_problems     to service_role;
