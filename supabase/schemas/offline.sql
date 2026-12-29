-- Offline v2 server spine: immutable scope packages, checkout provenance,
-- Practice v2 workspace snapshots, Review v1 debriefs, and closed transactional sync.
-- Browser payloads are parsed in src/lib/offline/contracts.ts.

create table public.offline_checkouts (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null,
  request_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  device_id uuid not null,
  scope jsonb not null,
  content_revision text not null,
  package_revision text not null,
  base_state jsonb not null,
  -- Frozen per-canonical activity/debrief facts used for overlap reporting
  -- after transient package pages have been released.
  personal_baseline jsonb not null default '{}'::jsonb,
  problem_count integer not null check (problem_count >= 0),
  placement_count integer not null check (placement_count >= 0),
  asset_count integer not null default 0 check (asset_count >= 0),
  estimated_json_bytes bigint not null default 0 check (estimated_json_bytes >= 0),
  page_size integer not null default 250 check (page_size between 1 and 250),
  downloaded_at timestamp with time zone not null,
  personal_state_at timestamp with time zone not null,
  issued_at timestamp with time zone,
  ready_at timestamp with time zone,
  last_synced_at timestamp with time zone,
  completed_at timestamp with time zone,
  closed_at timestamp with time zone,
  abandoned_at timestamp with time zone,
  expires_at timestamp with time zone,
  status text not null check (status in
    ('materializing', 'issued', 'ready', 'closed', 'abandoned', 'expired')),
  created_at timestamp with time zone not null default now(),
  unique (user_id, request_id)
);

create index offline_checkouts_user_status_idx
  on public.offline_checkouts(user_id, status, created_at desc);
create index offline_checkouts_package_idx
  on public.offline_checkouts(user_id, package_id, created_at desc);
create index offline_checkouts_expiry_idx
  on public.offline_checkouts(expires_at) where expires_at is not null;

create table public.offline_package_pages (
  checkout_id uuid not null references public.offline_checkouts(id) on delete cascade,
  page_index integer not null check (page_index >= 0),
  records jsonb not null,
  checksum text,
  decoded_bytes integer not null default 0 check (decoded_bytes >= 0),
  created_at timestamp with time zone not null default now(),
  primary key (checkout_id, page_index)
);

create table public.offline_checkout_assets (
  checkout_id uuid not null references public.offline_checkouts(id) on delete cascade,
  asset_key   text not null,
  url         text not null,
  primary key (checkout_id, asset_key)
);

-- Idempotency covers every Offline v2 operation kind.
create table public.offline_applied_operations (
  checkout_id uuid not null references public.offline_checkouts(id) on delete cascade,
  operation_id uuid not null,
  operation_type text not null check (operation_type in
    ('submission', 'debrief', 'session-upsert', 'session-delete', 'session-entry-upsert', 'active-session')),
  result jsonb not null default '{}'::jsonb,
  applied_at timestamp with time zone not null default now(),
  primary key (checkout_id, operation_id)
);

-- Stable, browser-owned identity for Practice v2 sessions created while local.
create table public.offline_client_sessions (
  user_id uuid not null references public.profiles(id) on delete cascade,
  client_session_id uuid not null,
  session_id bigint not null references public.practice_sessions(id) on delete cascade,
  created_at timestamp with time zone not null default now(),
  primary key (user_id, client_session_id),
  unique (user_id, session_id)
);

alter table public.offline_checkouts enable row level security;
alter table public.offline_package_pages enable row level security;
alter table public.offline_checkout_assets enable row level security;
alter table public.offline_applied_operations enable row level security;
alter table public.offline_client_sessions enable row level security;

create policy "Users can view their own offline checkouts."
  on public.offline_checkouts for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "Users can view pages for their own offline checkouts."
  on public.offline_package_pages for select to authenticated
  using (exists (
    select 1 from public.offline_checkouts c
    where c.id = checkout_id and c.user_id = (select auth.uid())
  ));
create policy "Users can view assets for their own offline checkouts."
  on public.offline_checkout_assets for select to authenticated
  using (exists (
    select 1 from public.offline_checkouts c
    where c.id = checkout_id and c.user_id = (select auth.uid())
  ));

create policy "Users can view their own offline client session maps."
  on public.offline_client_sessions for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "Users can delete their own offline client session maps."
  on public.offline_client_sessions for delete to authenticated
  using ((select auth.uid()) = user_id);

grant select on public.offline_checkouts, public.offline_package_pages,
  public.offline_checkout_assets to authenticated;
grant select, delete on public.offline_client_sessions to authenticated;
grant all on public.offline_checkouts, public.offline_package_pages,
  public.offline_checkout_assets, public.offline_applied_operations,
  public.offline_client_sessions to service_role;

-- Detach client session map before a user deletes a practice session.
create or replace function public.detach_offline_session_refs()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.offline_client_sessions
    where session_id = old.id;
  return old;
end;
$$;

create trigger detach_offline_session_refs
  before delete on public.practice_sessions
  for each row
  execute function public.detach_offline_session_refs();

revoke all on function public.detach_offline_session_refs() from public;

-- Snapshot the caller's Practice v2 workspace (active non-test sessions,
-- ordered entries, and active session pointer) for offline hydration/sync.
create or replace function public.offline_workspace_snapshot(p_user_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_active_id bigint;
  v_sessions  jsonb;
  v_entries   jsonb;
begin
  select pus.active_session_id into v_active_id
  from public.practice_user_state pus
  where pus.user_id = p_user_id;

  with active_sessions as materialized (
    select ps.*
    from public.practice_sessions ps
    where ps.user_id = p_user_id
      and ps.status = 'active'
      and ps.is_root = false
      and not (
        jsonb_typeof(ps.settings) = 'object'
        and ps.settings ->> 'format' = 'test'
      )
    order by ps.last_active_at desc
  )
  select
    coalesce((select pg_catalog.jsonb_agg(to_jsonb(s) order by s.last_active_at desc) from active_sessions s), '[]'::jsonb),
    coalesce((
      select pg_catalog.jsonb_agg(to_jsonb(e) order by e.session_id asc, e.position asc)
      from public.practice_session_entries e
      join active_sessions s on s.id = e.session_id
      where e.user_id = p_user_id
    ), '[]'::jsonb)
  into v_sessions, v_entries;

  return jsonb_build_object(
    'activeSessionId', v_active_id,
    'sessions', v_sessions,
    'entries', v_entries
  );
end;
$$;

revoke all on function public.offline_workspace_snapshot(uuid) from public;

-- Stable wire representation of the v2 package creation response.
create or replace function public.offline_checkout_created(p_checkout_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  c public.offline_checkouts;
begin
  select * into c from public.offline_checkouts where id = p_checkout_id;
  if not found or c.user_id <> auth.uid() then
    raise exception 'OFFLINE_CHECKOUT_INVALID';
  end if;
  return jsonb_build_object(
    'version', 2,
    'packageId', c.package_id,
    'requestId', c.request_id,
    'checkoutId', c.id,
    'normalizedScope', c.scope,
    'contentRevision', c.content_revision,
    'packageRevision', c.package_revision,
    'personalStateAt', c.personal_state_at,
    'downloadedAt', c.downloaded_at,
    'problemCount', c.problem_count,
    'placementCount', c.placement_count,
    'assetCount', c.asset_count,
    'estimatedBytes', jsonb_build_object(
      'json', c.estimated_json_bytes, 'media', null, 'total', null),
    'pageSize', c.page_size,
    'firstCursor', case when c.problem_count = 0 then null else '0' end,
    'baseState', c.base_state
  );
end;
$$;

-- Phase one: capture membership, catalog facts, personal progress, Review v1
-- debriefs, and Practice v2 workspace state in one transaction.
create or replace function public.offline_begin_package(
  p_package_id uuid,
  p_request_id uuid,
  p_device_id uuid,
  p_scope jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_existing public.offline_checkouts;
  v_checkout uuid := gen_random_uuid();
  v_package_revision uuid := gen_random_uuid();
  v_content_revision uuid;
  v_now timestamp with time zone := clock_timestamp();
  v_problem_count integer;
  v_placement_count integer;
  v_page_count integer;
  v_page integer;
  v_problem_limit integer;
  v_records jsonb;
  v_baseline jsonb;
  v_player jsonb;
  v_workspace jsonb;
begin
  if v_user is null then raise exception 'OFFLINE_AUTH_REQUIRED'; end if;
  if p_package_id is null or p_request_id is null or p_device_id is null then
    raise exception 'OFFLINE_OPERATION_INVALID:missing identifier';
  end if;
  if jsonb_typeof(p_scope) <> 'object'
     or jsonb_typeof(coalesce(p_scope->'topic', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_scope->'seriesIds', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_scope->'seriesScopes', '{}'::jsonb)) <> 'object'
     or jsonb_array_length(coalesce(p_scope->'topic', '[]'::jsonb)) > 32
     or jsonb_array_length(coalesce(p_scope->'seriesIds', '[]'::jsonb)) > 256 then
    raise exception 'OFFLINE_OPERATION_INVALID:invalid scope';
  end if;
  begin
    v_problem_limit := (p_scope->>'problemLimit')::integer;
  exception when others then
    raise exception 'OFFLINE_OPERATION_INVALID:problem limit';
  end;
  if v_problem_limit is null or v_problem_limit < 1 or v_problem_limit > 10000 then
    raise exception 'OFFLINE_OPERATION_INVALID:problem limit';
  end if;

  select * into v_existing
  from public.offline_checkouts
  where user_id = v_user and request_id = p_request_id
  for update;
  if found then
    if v_existing.package_id <> p_package_id or v_existing.device_id <> p_device_id
       or v_existing.scope <> p_scope then
      raise exception 'OFFLINE_CONFLICT:request id reused with different input';
    end if;
    return public.offline_checkout_created(v_existing.id);
  end if;

  if (select count(*) from public.offline_checkouts
      where user_id = v_user and status = 'materializing'
        and expires_at > v_now) >= 2 then
    raise exception 'OFFLINE_CONFLICT:too many materializations';
  end if;

  select revision into v_content_revision
  from public.catalog_revision where singleton;

  create temporary table if not exists offline_scope_ids (
    canonical_id bigint primary key,
    page_index integer not null
  ) on commit drop;
  truncate offline_scope_ids;

  insert into offline_scope_ids(canonical_id, page_index)
  with selected as (
    select g.canonical_id
    from public.goal_scope_canonicals(p_scope - 'problemLimit') g
    join public.problems c on c.id = g.canonical_id
    where c.standalone
    order by md5(p_package_id::text || ':' || g.canonical_id::text)
    limit v_problem_limit
  )
  select canonical_id,
         ((row_number() over (order by canonical_id) - 1) / 250)::integer
  from selected;

  select count(*) into v_problem_count from offline_scope_ids;
  if v_problem_count > 10000 then
    raise exception 'OFFLINE_BATCH_TOO_LARGE:package has % canonicals', v_problem_count;
  end if;

  select count(*) into v_placement_count
  from public.problems p join offline_scope_ids i
    on i.canonical_id = coalesce(p.canonical_id, p.id)
  where p.standalone;

  select coalesce(jsonb_object_agg(i.canonical_id::text,
    jsonb_build_object(
      'timesSeen', coalesce(pp.times_seen, 0),
      'lastSubmissionAt', pp.last_submission_at,
      'debriefUpdatedAt', pd.updated_at
    )), '{}'::jsonb)
  into v_baseline
  from offline_scope_ids i
  left join public.problem_progress pp
    on pp.user_id = v_user and pp.problem_id = i.canonical_id
  left join public.problem_debriefs pd
    on pd.user_id = v_user and pd.problem_id = i.canonical_id;

  select case when pr.user_id is null then null else jsonb_build_object(
    'rating', pr.rating, 'rd', pr.rd, 'matches', pr.matches,
    'last_match_at', pr.last_match_at) end
  into v_player
  from (select 1) seed
  left join public.player_ratings pr
    on pr.user_id = v_user and pr.scope = 'overall';

  v_workspace := public.offline_workspace_snapshot(v_user);

  insert into public.offline_checkouts (
    id, package_id, request_id, user_id, device_id, scope,
    content_revision, package_revision, base_state, personal_baseline,
    problem_count, placement_count, downloaded_at, personal_state_at,
    expires_at, status
  ) values (
    v_checkout, p_package_id, p_request_id, v_user, p_device_id,
    p_scope, v_content_revision::text, v_package_revision::text,
    jsonb_build_object(
      'playerRating', v_player,
      'workspace', v_workspace
    ),
    v_baseline, v_problem_count, v_placement_count, v_now, v_now,
    v_now + interval '7 days', 'materializing'
  );
  raise log 'offline v2 package materialized checkout=% problems=% placements=%',
    v_checkout, v_problem_count, v_placement_count;

  v_page_count := case when v_problem_count = 0 then 0
                       else ((v_problem_count - 1) / 250) + 1 end;
  for v_page in 0..v_page_count - 1 loop
    select jsonb_build_object(
      'memberships', coalesce((select jsonb_agg(jsonb_build_object(
        'packageId', p_package_id, 'packageRevision', v_package_revision::text,
        'canonicalId', i.canonical_id) order by i.canonical_id)
        from offline_scope_ids i where i.page_index = v_page), '[]'::jsonb),
      'problems', coalesce((select jsonb_agg(jsonb_build_object(
        'canonicalId', p.id, 'contentRevision', v_content_revision::text,
        'statement', p.statement, 'topic', p.topic, 'choices', p.choices,
        'answerIndex', case when p.answer_index < 0 then null else p.answer_index end,
        'answerStatus', p.answer_status, 'officialSolutions', p.official_solutions,
        'verified', p.verified, 'isComputational', p.is_computational,
        'responseKind', p.response_kind, 'aopsId', p.aops_id, 'tags', p.tags,
        'quality', p.quality, 'notes', p.notes,
        'standalone', p.standalone, 'couplingKind', p.coupling_kind,
        'bundleKey', p.bundle_key,
        'builtAt', p.built_at, 'assetKeys', '[]'::jsonb) order by p.id)
        from public.problems p join offline_scope_ids i on i.canonical_id = p.id
        where i.page_index = v_page), '[]'::jsonb),
      'placements', coalesce((select jsonb_agg(jsonb_build_object(
        'packageRevision', v_package_revision::text, 'placementId', p.id,
        'canonicalId', coalesce(p.canonical_id, p.id), 'testId', p.test_id,
        'problemNumber', p.n, 'topic', p.topic,
        'test', case when t.id is null then null else jsonb_build_object(
          'name', t.name, 'seriesId', t.series_id, 'division', t.division,
          'format', t.format, 'year', t.year, 'aopsCategoryId', t.aops_category_id,
          'couplingMode', t.coupling_mode) end,
        'series', case when s.id is null then null else jsonb_build_object(
          'id', s.id, 'name', s.name) end) order by p.id)
        from public.problems p
        join offline_scope_ids i on i.canonical_id = coalesce(p.canonical_id, p.id)
        left join public.tests t on t.id = p.test_id
        left join public.series s on s.id = t.series_id
        where i.page_index = v_page
          and p.standalone), '[]'::jsonb),
      'assets', '[]'::jsonb,
      'personalStates', coalesce((select jsonb_agg(jsonb_build_object(
        'userId', v_user, 'canonicalId', i.canonical_id,
        'progress', case when pp.user_id is null then null else jsonb_build_object(
          'times_seen', pp.times_seen, 'times_correct', pp.times_correct,
          'times_reviewed', pp.times_reviewed, 'times_skipped', pp.times_skipped,
          'last_correct', pp.last_correct, 'last_reviewed_at', pp.last_reviewed_at,
          'last_submission_at', pp.last_submission_at, 'solved', pp.solved) end)
          order by i.canonical_id)
        from offline_scope_ids i left join public.problem_progress pp
          on pp.user_id = v_user and pp.problem_id = i.canonical_id
        where i.page_index = v_page), '[]'::jsonb),
      'debriefs', coalesce((select jsonb_agg(to_jsonb(pd) order by pd.problem_id)
        from offline_scope_ids i join public.problem_debriefs pd
          on pd.user_id = v_user and pd.problem_id = i.canonical_id
        where i.page_index = v_page), '[]'::jsonb),
      'ratings', coalesce((select jsonb_agg(jsonb_build_object(
        'canonicalId', pr.problem_id, 'rating', pr.rating, 'rd', pr.rd,
        'attempts', pr.attempts) order by pr.problem_id)
        from public.problem_ratings pr join offline_scope_ids i
          on i.canonical_id = pr.problem_id
        where i.page_index = v_page and pr.scope = 'overall'), '[]'::jsonb)
    ) into v_records;

    insert into public.offline_package_pages(checkout_id, page_index, records)
    values (v_checkout, v_page, v_records);
  end loop;

  return public.offline_checkout_created(v_checkout);
end;
$$;

-- Phase two: accept deterministic asset-enriched pages and RFC 8785 checksums,
-- then issue the revision.
create or replace function public.offline_finalize_package(
  p_checkout_id uuid,
  p_pages jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c public.offline_checkouts;
  item jsonb;
  expected_pages integer;
  v_json_bytes bigint;
  v_asset_count integer;
begin
  select * into c from public.offline_checkouts where id = p_checkout_id for update;
  if not found or c.user_id <> auth.uid() then raise exception 'OFFLINE_CHECKOUT_INVALID'; end if;
  if c.status in ('issued', 'ready') then return public.offline_checkout_created(c.id); end if;
  if c.status <> 'materializing' then raise exception 'OFFLINE_PACKAGE_REVISION_INVALID'; end if;
  if jsonb_typeof(p_pages) <> 'array' then raise exception 'OFFLINE_OPERATION_INVALID:pages'; end if;
  expected_pages := case when c.problem_count = 0 then 0 else ((c.problem_count - 1) / c.page_size) + 1 end;
  if jsonb_array_length(p_pages) <> expected_pages then
    raise exception 'OFFLINE_OPERATION_INVALID:incomplete pages';
  end if;

  for item in select value from jsonb_array_elements(p_pages) loop
    if nullif(item->>'checksum', '') is null
       or (item->>'decodedBytes')::integer > 2097152 then
      raise exception 'OFFLINE_BATCH_TOO_LARGE:page';
    end if;
    update public.offline_package_pages
       set records = item->'records', checksum = item->>'checksum',
           decoded_bytes = (item->>'decodedBytes')::integer
     where checkout_id = c.id and page_index = (item->>'pageIndex')::integer;
    if not found then raise exception 'OFFLINE_OPERATION_INVALID:unknown page'; end if;
  end loop;

  if exists (select 1 from public.offline_package_pages
             where checkout_id = c.id and checksum is null) then
    raise exception 'OFFLINE_OPERATION_INVALID:missing checksum';
  end if;
  select coalesce(sum(decoded_bytes), 0) into v_json_bytes
  from public.offline_package_pages where checkout_id = c.id;
  if v_json_bytes > 52428800 then raise exception 'OFFLINE_BATCH_TOO_LARGE:json'; end if;

  delete from public.offline_checkout_assets where checkout_id = c.id;
  insert into public.offline_checkout_assets (checkout_id, asset_key, url)
  select distinct on (asset->>'key')
    c.id,
    asset->>'key',
    asset->>'url'
  from jsonb_array_elements(p_pages) page_item,
       lateral jsonb_array_elements(coalesce(page_item->'records'->'assets', '[]'::jsonb)) asset
  where nullif(asset->>'key', '') is not null
    and nullif(asset->>'url', '') is not null
  on conflict (checkout_id, asset_key) do nothing;

  select pg_catalog.count(*)::integer into v_asset_count
  from public.offline_checkout_assets
  where checkout_id = c.id;

  update public.offline_checkouts
     set status = 'issued', issued_at = clock_timestamp(), completed_at = clock_timestamp(),
         expires_at = null, asset_count = v_asset_count,
         estimated_json_bytes = v_json_bytes
   where id = c.id;
  raise log 'offline v2 package issued checkout=% pages=% json_bytes=% assets=%',
    c.id, expected_pages, v_json_bytes, v_asset_count;
  return public.offline_checkout_created(c.id);
end;
$$;

create or replace function public.offline_mark_checkout_ready(p_checkout_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.offline_checkouts set status = 'ready', ready_at = coalesce(ready_at, clock_timestamp())
  where id = p_checkout_id and user_id = auth.uid() and status in ('issued', 'ready');
  if not found then raise exception 'OFFLINE_CHECKOUT_INVALID'; end if;
  delete from public.offline_package_pages where checkout_id = p_checkout_id;
  delete from public.offline_checkout_assets where checkout_id = p_checkout_id;
end; $$;

create or replace function public.offline_close_checkout(p_checkout_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.offline_checkouts
     set status = 'closed', closed_at = clock_timestamp(), expires_at = clock_timestamp() + interval '30 days'
   where id = p_checkout_id and user_id = auth.uid() and status in ('issued', 'ready', 'closed');
  if not found then raise exception 'OFFLINE_CHECKOUT_INVALID'; end if;
  delete from public.offline_package_pages where checkout_id = p_checkout_id;
  delete from public.offline_checkout_assets where checkout_id = p_checkout_id;
end; $$;

create or replace function public.offline_abandon_checkout(p_checkout_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.offline_checkouts
     set status = 'abandoned', abandoned_at = clock_timestamp(), expires_at = clock_timestamp() + interval '90 days'
   where id = p_checkout_id and user_id = auth.uid()
     and status in ('materializing', 'issued', 'ready', 'abandoned');
  if not found then raise exception 'OFFLINE_CHECKOUT_INVALID'; end if;
  delete from public.offline_package_pages where checkout_id = p_checkout_id;
  delete from public.offline_checkout_assets where checkout_id = p_checkout_id;
end; $$;

create or replace function public.offline_cleanup_checkouts()
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.offline_checkouts set status = 'expired', completed_at = clock_timestamp()
  where status = 'materializing' and expires_at <= clock_timestamp();
  delete from public.offline_package_pages p using public.offline_checkouts c
  where p.checkout_id = c.id and c.status = 'expired';
  delete from public.offline_checkout_assets a using public.offline_checkouts c
  where a.checkout_id = c.id and c.status = 'expired';
  delete from public.offline_checkouts
  where status in ('closed', 'abandoned', 'expired') and expires_at <= clock_timestamp();
  get diagnostics n = row_count;
  return n;
end; $$;

create or replace function public.offline_checkout_asset_url(
  p_checkout_id uuid,
  p_asset_key   text
) returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_status text;
  v_url    text;
begin
  if auth.uid() is null then
    raise exception 'OFFLINE_AUTH_REQUIRED';
  end if;

  select status into v_status
  from public.offline_checkouts
  where id = p_checkout_id and user_id = (select auth.uid());

  if not found or v_status <> 'issued' then
    raise exception 'OFFLINE_PACKAGE_REVISION_INVALID';
  end if;

  select a.url into v_url
  from public.offline_checkout_assets a
  where a.checkout_id = p_checkout_id and a.asset_key = p_asset_key;

  return v_url;
end;
$$;

-- Closed v2 transactional sync for Practice v2 sessions/entries, Review v1
-- debriefs, and submissions. Each operation is validated and applied in durable
-- sequence order; any exception rolls the entire batch back.
create or replace function public.offline_sync_v2(
  p_device_id uuid,
  p_checkout_id uuid,
  p_package_id uuid,
  p_package_revision text,
  p_operations jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  c public.offline_checkouts;
  v_now timestamp with time zone := clock_timestamp();
  op jsonb;
  prev_sequence bigint := -1;
  op_id uuid;
  op_type text;
  payload jsonb;
  canonical bigint;
  baseline jsonb;
  occurred timestamp with time zone;
  sub public.submissions;
  prior_result jsonb;
  op_result jsonb;
  op_overlaps jsonb;
  all_overlaps jsonb := '[]'::jsonb;
  submission_results jsonb := '[]'::jsonb;
  session_mappings jsonb := '[]'::jsonb;
  touched bigint[] := '{}'::bigint[];
  acknowledged jsonb := '[]'::jsonb;
  dep text;
  v_session_ref jsonb;
  v_server_sid bigint;
  v_client_sid uuid;
  v_resolved_sid bigint;
  v_preset_key text;
  v_goal_id bigint;
  v_sub_source text;
  v_sub_id bigint;
  v_debrief_action text;
  v_current_debrief public.problem_debriefs;
  v_entry_pos integer;
  v_entry_client_key text;
  player_json jsonb;
  personal_json jsonb;
  debriefs_json jsonb;
  ratings_json jsonb;
  workspace_json jsonb;
begin
  if v_user is null then raise exception 'OFFLINE_AUTH_REQUIRED'; end if;
  select * into c from public.offline_checkouts where id = p_checkout_id for update;
  if not found then raise exception 'OFFLINE_CHECKOUT_INVALID'; end if;
  if c.user_id <> v_user or c.device_id <> p_device_id then raise exception 'OFFLINE_OWNER_MISMATCH'; end if;
  if c.package_id <> p_package_id or c.package_revision <> p_package_revision then
    raise exception 'OFFLINE_PACKAGE_REVISION_INVALID';
  end if;
  if c.status not in ('issued', 'ready') then raise exception 'OFFLINE_CHECKOUT_INVALID'; end if;

  if jsonb_typeof(p_operations) <> 'array' or jsonb_array_length(p_operations) = 0 then
    raise exception 'OFFLINE_OPERATION_INVALID:empty batch';
  end if;
  if jsonb_array_length(p_operations) > 100 then raise exception 'OFFLINE_BATCH_TOO_LARGE'; end if;
  if (select count(distinct value->>'id') from jsonb_array_elements(p_operations))
       <> jsonb_array_length(p_operations) then
    raise exception 'OFFLINE_OPERATION_INVALID:duplicate operation id';
  end if;

  for op in select value from jsonb_array_elements(p_operations) loop
    begin op_id := (op->>'id')::uuid;
    exception when others then raise exception 'OFFLINE_OPERATION_INVALID:operation id'; end;
    op_type := op->>'type';
    payload := op->'payload';
    if (op->>'userId')::uuid <> v_user then
      raise exception 'OFFLINE_OWNER_MISMATCH';
    end if;
    if op_type not in ('submission', 'debrief', 'session-upsert', 'session-delete', 'session-entry-upsert', 'active-session')
       or (op->>'version')::integer <> 2
       or (op->>'checkoutId')::uuid <> c.id
       or (op->>'packageId')::uuid <> c.package_id
       or jsonb_typeof(payload) <> 'object' then
      raise exception 'OFFLINE_OPERATION_INVALID:%:identity', op_id;
    end if;
    if (op->>'sequence')::bigint <= prev_sequence then
      raise exception 'OFFLINE_OPERATION_INVALID:%:sequence', op_id;
    end if;
    prev_sequence := (op->>'sequence')::bigint;
    if jsonb_array_length(coalesce(op->'dependsOn', '[]'::jsonb)) > 16 then
      raise exception 'OFFLINE_OPERATION_INVALID:%:dependencies', op_id;
    end if;
    for dep in select jsonb_array_elements_text(coalesce(op->'dependsOn', '[]'::jsonb)) loop
      if not exists (select 1 from public.offline_applied_operations a
                     where a.checkout_id = c.id and a.operation_id = dep::uuid)
         and not exists (select 1 from jsonb_array_elements(p_operations) prior
                         where prior->>'id' = dep
                           and (prior->>'sequence')::bigint < (op->>'sequence')::bigint) then
        raise exception 'OFFLINE_OPERATION_INVALID:%:dependency', op_id;
      end if;
    end loop;

    select result into prior_result from public.offline_applied_operations
    where checkout_id = c.id and operation_id = op_id;
    if found then
      acknowledged := acknowledged || jsonb_build_array(op_id);
      all_overlaps := all_overlaps || coalesce(prior_result->'overlaps', '[]'::jsonb);
      if prior_result ? 'submission' then
        submission_results := submission_results || jsonb_build_array(prior_result->'submission');
      end if;
      if prior_result ? 'sessionMapping' then
        session_mappings := session_mappings || jsonb_build_array(prior_result->'sessionMapping');
      end if;
      if op_type in ('submission', 'debrief') then
        canonical := (payload->>'canonicalId')::bigint;
        if not canonical = any(touched) then touched := array_append(touched, canonical); end if;
      end if;
      continue;
    end if;

    op_overlaps := '[]'::jsonb;
    op_result := '{}'::jsonb;

    if op_type = 'submission' then
      canonical := (payload->>'canonicalId')::bigint;
      if not exists (select 1 from public.problems p where p.id = canonical) then
        raise exception 'OFFLINE_OPERATION_INVALID:%:unknown problem', op_id;
      end if;
      if not canonical = any(touched) then touched := array_append(touched, canonical); end if;

      if exists (
        select 1 from public.submissions s
        where s.user_id = v_user and s.problem_id = canonical
          and s.created_at > c.downloaded_at
          and s.client_key is distinct from (payload->>'clientKey')::uuid
      ) then
        op_overlaps := op_overlaps || jsonb_build_array(jsonb_build_object(
          'canonicalId', canonical, 'kind', 'activity_since_download'));
      end if;

      if octet_length(coalesce(payload->>'answer', '')) > 65536 then
        raise exception 'OFFLINE_OPERATION_INVALID:%:answer too large', op_id;
      end if;

      v_sub_source := coalesce(nullif(payload->>'source', ''), 'practice');
      if v_sub_source not in ('practice', 'review') then
        raise exception 'OFFLINE_OPERATION_INVALID:%:source', op_id;
      end if;

      v_resolved_sid := null;
      v_session_ref := payload->'sessionRef';
      if jsonb_typeof(v_session_ref) = 'object' then
        v_server_sid := (v_session_ref->>'serverSessionId')::bigint;
        v_client_sid := nullif(v_session_ref->>'clientSessionId', '')::uuid;
        if v_server_sid is not null then
          select id into v_resolved_sid from public.practice_sessions
          where id = v_server_sid and user_id = v_user;
        elsif v_client_sid is not null then
          select session_id into v_resolved_sid from public.offline_client_sessions
          where user_id = v_user and client_session_id = v_client_sid;
        end if;
      end if;

      occurred := greatest(c.downloaded_at,
        least((op->>'occurredAt')::timestamp with time zone, v_now));

      insert into public.submissions (
        user_id, problem_id, selected_choice, answer, is_correct, skipped,
        flagged, elapsed_ms, source, session_id, tries_used, hints_used,
        assisted, target_ms, client_key, occurred_at, created_at
      ) values (
        v_user, canonical, (payload->>'selectedChoice')::integer,
        payload->>'answer', (payload->>'isCorrect')::boolean,
        (payload->>'skipped')::boolean, (payload->>'flagged')::boolean,
        (payload->>'elapsedMs')::integer, v_sub_source, v_resolved_sid,
        coalesce((payload->>'triesUsed')::integer, 0),
        coalesce((payload->>'hintsUsed')::integer, 0),
        coalesce((payload->>'assisted')::boolean, coalesce((payload->>'hintsUsed')::integer, 0) > 0),
        (payload->>'targetMs')::integer,
        (payload->>'clientKey')::uuid, occurred, clock_timestamp()
      ) on conflict (user_id, client_key) where client_key is not null do nothing
      returning * into sub;

      if not found then
        select * into sub from public.submissions
        where user_id = v_user and client_key = (payload->>'clientKey')::uuid;
        if sub.problem_id <> canonical
           or sub.selected_choice is distinct from (payload->>'selectedChoice')::integer
           or sub.answer is distinct from (payload->>'answer')
           or sub.is_correct is distinct from (payload->>'isCorrect')::boolean
           or sub.skipped <> (payload->>'skipped')::boolean then
          raise exception 'OFFLINE_CONFLICT:%:client key payload mismatch', op_id;
        end if;
      end if;

      op_result := jsonb_build_object('submission', jsonb_build_object(
        'clientKey', sub.client_key, 'submissionId', sub.id,
        'createdAt', sub.created_at, 'occurredAt', sub.occurred_at));
      submission_results := submission_results || jsonb_build_array(op_result->'submission');

    elsif op_type = 'debrief' then
      canonical := (payload->>'canonicalId')::bigint;
      if not exists (select 1 from public.problems p where p.id = canonical) then
        raise exception 'OFFLINE_OPERATION_INVALID:%:unknown problem', op_id;
      end if;
      if not canonical = any(touched) then touched := array_append(touched, canonical); end if;

      baseline := c.personal_baseline->canonical::text;
      select * into v_current_debrief from public.problem_debriefs
      where user_id = v_user and problem_id = canonical;
      if found
         and v_current_debrief.updated_at > c.downloaded_at
         and (baseline is null or v_current_debrief.updated_at::text is distinct from (baseline->>'debriefUpdatedAt')) then
        op_overlaps := op_overlaps || jsonb_build_array(jsonb_build_object(
          'canonicalId', canonical, 'kind', 'debrief_updated_since_download'));
      end if;

      v_debrief_action := payload->>'action';
      if v_debrief_action = 'bookmark' then
        insert into public.problem_debriefs (user_id, problem_id, bookmarked, updated_at)
        values (v_user, canonical, coalesce((payload->>'bookmarked')::boolean, false), v_now)
        on conflict (user_id, problem_id) do update
          set bookmarked = excluded.bookmarked,
              updated_at = v_now;
      elsif v_debrief_action = 'schedule' then
        if payload->>'requeueReason' is not null
           and payload->>'requeueReason' not in ('missed', 'skipped', 'slow', 'hinted', 'manual') then
          raise exception 'OFFLINE_OPERATION_INVALID:%:requeueReason', op_id;
        end if;
        insert into public.problem_debriefs (user_id, problem_id, requeue_after, requeue_reason, updated_at)
        values (
          v_user,
          canonical,
          (payload->>'requeueAfter')::timestamp with time zone,
          case when payload->>'requeueAfter' is null then null else coalesce(payload->>'requeueReason', 'manual') end,
          v_now
        )
        on conflict (user_id, problem_id) do update
          set requeue_after = excluded.requeue_after,
              requeue_reason = excluded.requeue_reason,
              updated_at = v_now;
      elsif v_debrief_action = 'notes' then
        if payload->>'bottleneck' is not null
           and payload->>'bottleneck' not in ('clean', 'slow_approach', 'missed_insight', 'missing_technique', 'algebra_slip', 'misread', 'time_out') then
          raise exception 'OFFLINE_OPERATION_INVALID:%:bottleneck', op_id;
        end if;
        insert into public.problem_debriefs (user_id, problem_id, bottleneck, takeaway, last_debriefed_at, updated_at)
        values (
          v_user,
          canonical,
          payload->>'bottleneck',
          nullif(btrim(coalesce(payload->>'takeaway', '')), ''),
          coalesce((payload->>'lastDebriefedAt')::timestamp with time zone, v_now),
          v_now
        )
        on conflict (user_id, problem_id) do update
          set bottleneck = excluded.bottleneck,
              takeaway = excluded.takeaway,
              last_debriefed_at = excluded.last_debriefed_at,
              updated_at = v_now;
      elsif v_debrief_action = 'graduate' then
        update public.problem_debriefs
           set requeue_after = null,
               requeue_reason = null,
               updated_at = v_now
         where user_id = v_user and problem_id = canonical and requeue_after is not null;
      else
        raise exception 'OFFLINE_OPERATION_INVALID:%:debrief action', op_id;
      end if;

    elsif op_type = 'session-upsert' then
      v_session_ref := payload->'sessionRef';
      if jsonb_typeof(v_session_ref) <> 'object' then
        raise exception 'OFFLINE_OPERATION_INVALID:%:sessionRef', op_id;
      end if;
      v_server_sid := (v_session_ref->>'serverSessionId')::bigint;
      v_client_sid := nullif(v_session_ref->>'clientSessionId', '')::uuid;
      v_preset_key := nullif(payload->>'presetKey', '');
      v_goal_id := (payload->>'goalId')::bigint;
      v_resolved_sid := null;

      if v_server_sid is not null then
        select id into v_resolved_sid from public.practice_sessions
        where id = v_server_sid and user_id = v_user and not is_root
        for update;
      end if;

      if v_resolved_sid is null and v_client_sid is not null then
        perform pg_advisory_xact_lock(hashtextextended(v_user::text || ':' || v_client_sid::text, 0));
        select session_id into v_resolved_sid from public.offline_client_sessions
        where user_id = v_user and client_session_id = v_client_sid;
      end if;

      if v_resolved_sid is null and v_preset_key is not null and coalesce(payload->>'status', 'active') = 'active' then
        select id into v_resolved_sid from public.practice_sessions
        where user_id = v_user and status = 'active' and preset_key = v_preset_key
        for update;
      end if;

      if v_resolved_sid is null and v_goal_id is not null and coalesce(payload->>'status', 'active') = 'active' then
        select id into v_resolved_sid from public.practice_sessions
        where user_id = v_user and status = 'active' and goal_id = v_goal_id
        for update;
      end if;

      if v_resolved_sid is null then
        if jsonb_typeof(payload->'settings') <> 'object' then
          raise exception 'OFFLINE_OPERATION_INVALID:%:session settings', op_id;
        end if;
        insert into public.practice_sessions (
          user_id, is_root, preset_key, goal_id, is_ephemeral, name, settings,
          current_position, status, started_at, ended_at, last_active_at, updated_at
        ) values (
          v_user,
          false,
          v_preset_key,
          case when v_goal_id is not null and exists (select 1 from public.goals g where g.id = v_goal_id and g.user_id = v_user)
               then v_goal_id else null end,
          coalesce((payload->>'isEphemeral')::boolean, false),
          nullif(btrim(coalesce(payload->>'name', '')), ''),
          payload->'settings',
          greatest(0, coalesce((payload->>'currentPosition')::integer, 0)),
          case when payload->>'status' = 'ended' then 'ended' else 'active' end,
          least(coalesce((payload->>'createdAt')::timestamp with time zone, v_now), v_now),
          case when payload->>'status' = 'ended' then coalesce((payload->>'endedAt')::timestamp with time zone, v_now) else null end,
          least(coalesce((payload->>'lastActiveAt')::timestamp with time zone, v_now), v_now),
          v_now
        ) returning id into v_resolved_sid;
      else
        update public.practice_sessions set
          name = coalesce(nullif(btrim(coalesce(payload->>'name', '')), ''), name),
          settings = case when jsonb_typeof(payload->'settings') = 'object' then payload->'settings' else settings end,
          is_ephemeral = coalesce((payload->>'isEphemeral')::boolean, is_ephemeral),
          current_position = case when payload ? 'currentPosition' then greatest(0, (payload->>'currentPosition')::integer) else current_position end,
          last_active_at = case when payload ? 'lastActiveAt' then greatest(last_active_at, least((payload->>'lastActiveAt')::timestamp with time zone, v_now)) else last_active_at end,
          status = case when payload->>'status' in ('active', 'ended') then payload->>'status' else status end,
          ended_at = case when payload->>'status' = 'ended' then coalesce((payload->>'endedAt')::timestamp with time zone, ended_at, v_now)
                          when payload->>'status' = 'active' then null else ended_at end,
          updated_at = v_now
        where id = v_resolved_sid and user_id = v_user and not is_root;
      end if;

      if v_client_sid is not null and v_resolved_sid is not null then
        insert into public.offline_client_sessions (user_id, client_session_id, session_id)
        values (v_user, v_client_sid, v_resolved_sid)
        on conflict (user_id, client_session_id) do nothing;
        op_result := jsonb_build_object('sessionMapping', jsonb_build_object(
          'clientSessionId', v_client_sid, 'serverSessionId', v_resolved_sid));
        session_mappings := session_mappings || jsonb_build_array(op_result->'sessionMapping');
      end if;

    elsif op_type = 'session-delete' then
      v_session_ref := payload->'sessionRef';
      if jsonb_typeof(v_session_ref) <> 'object' then
        raise exception 'OFFLINE_OPERATION_INVALID:%:sessionRef', op_id;
      end if;
      v_server_sid := (v_session_ref->>'serverSessionId')::bigint;
      v_client_sid := nullif(v_session_ref->>'clientSessionId', '')::uuid;
      v_resolved_sid := v_server_sid;
      if v_resolved_sid is null and v_client_sid is not null then
        select session_id into v_resolved_sid from public.offline_client_sessions
        where user_id = v_user and client_session_id = v_client_sid;
      end if;
      if v_resolved_sid is not null then
        delete from public.practice_sessions
        where id = v_resolved_sid and user_id = v_user and not is_root;
      end if;

    elsif op_type = 'session-entry-upsert' then
      v_session_ref := payload->'sessionRef';
      if jsonb_typeof(v_session_ref) <> 'object' then
        raise exception 'OFFLINE_OPERATION_INVALID:%:sessionRef', op_id;
      end if;
      v_server_sid := (v_session_ref->>'serverSessionId')::bigint;
      v_client_sid := nullif(v_session_ref->>'clientSessionId', '')::uuid;
      v_resolved_sid := null;
      if v_server_sid is not null then
        select id into v_resolved_sid from public.practice_sessions
        where id = v_server_sid and user_id = v_user;
      elsif v_client_sid is not null then
        select session_id into v_resolved_sid from public.offline_client_sessions
        where user_id = v_user and client_session_id = v_client_sid;
      end if;

      if v_resolved_sid is not null then
        v_entry_client_key := nullif(payload->>'clientKey', '');
        if v_entry_client_key is null then
          raise exception 'OFFLINE_OPERATION_INVALID:%:entry clientKey', op_id;
        end if;
        v_sub_id := (payload->>'submissionId')::bigint;
        if v_sub_id is null and nullif(payload->>'submissionClientKey', '') is not null then
          select id into v_sub_id from public.submissions
          where user_id = v_user and client_key = (payload->>'submissionClientKey')::uuid;
        end if;

        if exists (
          select 1 from public.practice_session_entries
          where session_id = v_resolved_sid and client_key = v_entry_client_key
        ) then
          update public.practice_session_entries set
            status = coalesce(nullif(payload->>'status', ''), status),
            dismissed = coalesce((payload->>'dismissed')::boolean, dismissed),
            draft_answer = coalesce(payload->>'draftAnswer', draft_answer),
            selected_choice = case when payload ? 'selectedChoice' then (payload->>'selectedChoice')::integer else selected_choice end,
            eliminated_choices = case when jsonb_typeof(payload->'eliminatedChoices') = 'array' then
              coalesce((select array_agg(x::integer) from jsonb_array_elements_text(payload->'eliminatedChoices') x), '{}'::integer[])
              else eliminated_choices end,
            wrong_answers = case when jsonb_typeof(payload->'wrongAnswers') = 'array' then
              coalesce((select array_agg(x) from jsonb_array_elements_text(payload->'wrongAnswers') x), '{}'::text[])
              else wrong_answers end,
            wrong_labels = case when jsonb_typeof(payload->'wrongLabels') = 'array' then
              coalesce((select array_agg(x) from jsonb_array_elements_text(payload->'wrongLabels') x), '{}'::text[])
              else wrong_labels end,
            hints_used = greatest(hints_used, coalesce((payload->>'hintsUsed')::integer, 0)),
            assisted = assisted or coalesce((payload->>'assisted')::boolean, false),
            elapsed_ms = greatest(elapsed_ms, coalesce((payload->>'elapsedMs')::integer, 0)),
            submission_id = coalesce(v_sub_id, submission_id),
            completed_at = coalesce((payload->>'completedAt')::timestamp with time zone, completed_at),
            updated_at = v_now
          where session_id = v_resolved_sid and client_key = v_entry_client_key;
        else
          v_entry_pos := greatest(1, coalesce((payload->>'position')::integer, 1));
          if exists (
            select 1 from public.practice_session_entries
            where session_id = v_resolved_sid and position = v_entry_pos
          ) then
            select coalesce(max(position), 0) + 1 into v_entry_pos
            from public.practice_session_entries
            where session_id = v_resolved_sid;
          end if;
          insert into public.practice_session_entries (
            user_id, session_id, position, problem_id, canonical_id, source_label,
            status, dismissed, draft_answer, selected_choice, eliminated_choices,
            wrong_answers, wrong_labels, hints_used, assisted, elapsed_ms,
            submission_id, client_key, created_at, completed_at, updated_at
          ) values (
            v_user,
            v_resolved_sid,
            v_entry_pos,
            (payload->>'problemId')::bigint,
            (payload->>'canonicalId')::bigint,
            coalesce(payload->>'sourceLabel', 'Problem'),
            coalesce(nullif(payload->>'status', ''), 'open'),
            coalesce((payload->>'dismissed')::boolean, false),
            coalesce(payload->>'draftAnswer', ''),
            (payload->>'selectedChoice')::integer,
            coalesce((select array_agg(x::integer) from jsonb_array_elements_text(coalesce(payload->'eliminatedChoices', '[]'::jsonb)) x), '{}'::integer[]),
            coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(payload->'wrongAnswers', '[]'::jsonb)) x), '{}'::text[]),
            coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(payload->'wrongLabels', '[]'::jsonb)) x), '{}'::text[]),
            greatest(0, coalesce((payload->>'hintsUsed')::integer, 0)),
            coalesce((payload->>'assisted')::boolean, false),
            greatest(0, coalesce((payload->>'elapsedMs')::integer, 0)),
            v_sub_id,
            v_entry_client_key,
            least(coalesce((payload->>'createdAt')::timestamp with time zone, v_now), v_now),
            (payload->>'completedAt')::timestamp with time zone,
            v_now
          );
        end if;
      end if;

    elsif op_type = 'active-session' then
      v_session_ref := payload->'sessionRef';
      if jsonb_typeof(v_session_ref) <> 'object' then
        raise exception 'OFFLINE_OPERATION_INVALID:%:sessionRef', op_id;
      end if;
      v_server_sid := (v_session_ref->>'serverSessionId')::bigint;
      v_client_sid := nullif(v_session_ref->>'clientSessionId', '')::uuid;
      v_resolved_sid := null;
      if v_server_sid is not null then
        select id into v_resolved_sid from public.practice_sessions
        where id = v_server_sid and user_id = v_user;
      elsif v_client_sid is not null then
        select session_id into v_resolved_sid from public.offline_client_sessions
        where user_id = v_user and client_session_id = v_client_sid;
      end if;
      if v_resolved_sid is not null then
        insert into public.practice_user_state (user_id, active_session_id, updated_at)
        values (v_user, v_resolved_sid, v_now)
        on conflict (user_id) do update
          set active_session_id = excluded.active_session_id,
              updated_at = v_now;
      end if;
    end if;

    op_result := op_result || jsonb_build_object('overlaps', op_overlaps);
    insert into public.offline_applied_operations (
      checkout_id, operation_id, operation_type, result
    ) values (c.id, op_id, op_type, op_result);
    acknowledged := acknowledged || jsonb_build_array(op_id);
    all_overlaps := all_overlaps || op_overlaps;
  end loop;

  update public.offline_checkouts set last_synced_at = v_now where id = c.id;
  raise log 'offline v2 sync applied checkout=% operations=% touched=%',
    c.id, jsonb_array_length(p_operations), cardinality(touched);

  select case when r.user_id is null then null else jsonb_build_object(
    'rating', r.rating, 'rd', r.rd, 'matches', r.matches,
    'last_match_at', r.last_match_at) end into player_json
  from (select 1) seed left join public.player_ratings r
    on r.user_id = v_user and r.scope = 'overall';

  select coalesce(jsonb_agg(jsonb_build_object(
    'userId', v_user, 'canonicalId', x.canonical_id,
    'progress', case when pp.user_id is null then null else jsonb_build_object(
      'times_seen', pp.times_seen, 'times_correct', pp.times_correct,
      'times_reviewed', pp.times_reviewed, 'times_skipped', pp.times_skipped,
      'last_correct', pp.last_correct, 'last_reviewed_at', pp.last_reviewed_at,
      'last_submission_at', pp.last_submission_at, 'solved', pp.solved) end)
    order by x.canonical_id), '[]'::jsonb) into personal_json
  from unnest(touched) x(canonical_id)
  left join public.problem_progress pp on pp.user_id = v_user and pp.problem_id = x.canonical_id;

  select coalesce(jsonb_agg(to_jsonb(pd) order by pd.problem_id), '[]'::jsonb) into debriefs_json
  from public.problem_debriefs pd
  where pd.user_id = v_user and pd.problem_id = any(touched);

  select coalesce(jsonb_agg(jsonb_build_object(
    'canonicalId', r.problem_id, 'rating', r.rating, 'rd', r.rd,
    'attempts', r.attempts) order by r.problem_id), '[]'::jsonb) into ratings_json
  from public.problem_ratings r where r.scope = 'overall' and r.problem_id = any(touched);

  workspace_json := public.offline_workspace_snapshot(v_user);

  return jsonb_build_object(
    'version', 2,
    'status', 'applied',
    'checkoutId', c.id,
    'acknowledgedOperationIds', acknowledged,
    'submissions', submission_results,
    'sessionMappings', session_mappings,
    'overlaps', (select coalesce(jsonb_agg(value), '[]'::jsonb)
      from (select distinct value from jsonb_array_elements(all_overlaps)) d),
    'authoritative', jsonb_build_object(
      'playerRating', player_json,
      'personalStates', personal_json,
      'debriefs', debriefs_json,
      'problemRatings', ratings_json,
      'workspace', workspace_json
    ),
    'syncedAt', v_now
  );
end;
$$;

revoke all on function public.offline_checkout_created(uuid) from public;
revoke all on function public.offline_begin_package(uuid, uuid, uuid, jsonb) from public;
revoke all on function public.offline_finalize_package(uuid, jsonb) from public;
revoke all on function public.offline_mark_checkout_ready(uuid) from public;
revoke all on function public.offline_close_checkout(uuid) from public;
revoke all on function public.offline_abandon_checkout(uuid) from public;
revoke all on function public.offline_cleanup_checkouts() from public;
revoke all on function public.offline_checkout_asset_url(uuid, text) from public;
revoke all on function public.offline_sync_v2(uuid, uuid, uuid, text, jsonb) from public;

grant execute on function public.offline_begin_package(uuid, uuid, uuid, jsonb) to authenticated;
grant execute on function public.offline_finalize_package(uuid, jsonb) to authenticated;
grant execute on function public.offline_mark_checkout_ready(uuid) to authenticated;
grant execute on function public.offline_close_checkout(uuid) to authenticated;
grant execute on function public.offline_abandon_checkout(uuid) to authenticated;
grant execute on function public.offline_checkout_asset_url(uuid, text) to authenticated;
grant execute on function public.offline_sync_v2(uuid, uuid, uuid, text, jsonb) to authenticated;
grant execute on function public.offline_cleanup_checkouts() to service_role;
