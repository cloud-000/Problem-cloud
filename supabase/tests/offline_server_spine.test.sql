begin;

create extension if not exists pgtap with schema extensions;
select extensions.plan(28);

select extensions.ok(not has_table_privilege('anon', 'public.offline_checkouts', 'TRUNCATE'),
  'anonymous callers cannot mutate checkout provenance');
select extensions.ok(not has_table_privilege('authenticated', 'public.offline_checkouts', 'TRUNCATE'),
  'authenticated callers can only read owner-scoped checkout rows');
select extensions.ok(not has_function_privilege('anon', 'public.offline_cleanup_checkouts()', 'EXECUTE'),
  'retention cleanup is not public');
select extensions.ok(has_function_privilege('authenticated',
  'public.offline_begin_package(uuid,uuid,uuid,jsonb)', 'EXECUTE'),
  'authenticated callers can use the v2 package materializer');
select extensions.ok(has_function_privilege('authenticated',
  'public.offline_sync_v2(uuid,uuid,uuid,text,jsonb)', 'EXECUTE'),
  'authenticated callers can use offline_sync_v2');

insert into public.series(id, name) values
  (-940001, 'test:offline:alpha'),
  (-940002, 'test:offline:beta');
insert into public.tests(id, series_id, name, year, sync_key) values
  (-940011, -940001, 'offline alpha', 2025, 'test:offline:t1'),
  (-940012, -940002, 'offline beta', 2025, 'test:offline:t2');
insert into public.problems
  (id, test_id, n, statement, choices, answer_index, answer_status, topic, sync_key) values
  (-940101, -940011, 0, 'offline canonical', '{a,b}', 0, 'known', 'algebra', 'test:offline:p1'),
  (-940102, -940011, 1, 'offline second', '{a,b}', 1, 'known', 'geometry', 'test:offline:p2');
insert into public.problems
  (id, test_id, n, statement, choices, answer_index, answer_status, topic, canonical_id, sync_key) values
  (-940103, -940012, 0, 'offline alias', '{a,b}', 0, 'known', 'algebra', -940101, 'test:offline:p3');

insert into auth.users (
  id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at
) values
  ('00000000-0000-0000-0000-000000094001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'offline-one@example.test', '{}'::jsonb,
   '{"username":"offline_one"}'::jsonb, now(), now()),
  ('00000000-0000-0000-0000-000000094002', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'offline-two@example.test', '{}'::jsonb,
   '{"username":"offline_two"}'::jsonb, now(), now());

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000094001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

create temporary table package_result(value jsonb) on commit drop;
insert into package_result
select public.offline_begin_package(
  '10000000-0000-0000-0000-000000094001',
  '20000000-0000-0000-0000-000000094001',
  '30000000-0000-0000-0000-000000094001',
  '{"topic":[],"seriesIds":["-940002"],"seriesScopes":{},"problemLimit":20}'::jsonb
);

select extensions.is((select value->>'version' from package_result), '2',
  'package creation returns version 2');
select extensions.is((select value->>'problemCount' from package_result), '1',
  'materialization resolves a duplicated problem through its alias placement');
select extensions.is((select value->>'placementCount' from package_result), '2',
  'the package preserves every placement for its resolved canonical');
select extensions.ok((select jsonb_typeof(value->'baseState'->'workspace') = 'object' from package_result),
  'baseState includes Practice v2 workspace snapshot');
select extensions.is((select count(*) from public.offline_package_pages), 1::bigint,
  'phase one stores immutable logical page records');

create temporary table retry_result(value jsonb) on commit drop;
insert into retry_result
select public.offline_begin_package(
  '10000000-0000-0000-0000-000000094001',
  '20000000-0000-0000-0000-000000094001',
  '30000000-0000-0000-0000-000000094001',
  '{"topic":[],"seriesIds":["-940002"],"seriesScopes":{},"problemLimit":20}'::jsonb
);
select extensions.is((select value->>'checkoutId' from retry_result),
  (select value->>'checkoutId' from package_result),
  'retrying a request id returns the same checkout');

select public.offline_finalize_package(
  (select (value->>'checkoutId')::uuid from package_result),
  (select jsonb_agg(jsonb_build_object(
      'pageIndex', page_index, 'records', records, 'checksum', 'test-checksum',
      'decodedBytes', octet_length(records::text)))
   from public.offline_package_pages)
);
select extensions.is((select status from public.offline_checkouts), 'issued',
  'checksum finalization issues the immutable checkout');

select extensions.throws_ok(
  $$select public.offline_begin_package(
    '10000000-0000-0000-0000-000000094098',
    '20000000-0000-0000-0000-000000094098',
    '30000000-0000-0000-0000-000000094098',
    '{"topic":[],"seriesIds":["-940002"],"seriesScopes":{}}'::jsonb)$$,
  'P0001', 'OFFLINE_OPERATION_INVALID:problem limit',
  'materialization requires an explicit download amount');

-- Online activity after snapshot is advisory overlap, never rejection.
insert into public.submissions(user_id, problem_id, selected_choice, is_correct, skipped, source, created_at)
values ('00000000-0000-0000-0000-000000094001', -940101, 0, true, false, 'library',
  clock_timestamp() + interval '1 millisecond');

create temporary table sync_request(value jsonb) on commit drop;
insert into sync_request select jsonb_build_array(
    jsonb_build_object(
      'version',2,'id','40000000-0000-0000-0000-000000094001',
      'userId','00000000-0000-0000-0000-000000094001',
      'checkoutId',(select value->>'checkoutId' from package_result),
      'packageId','10000000-0000-0000-0000-000000094001',
      'sequence',1,'runtimeId','50000000-0000-0000-0000-000000094001',
      'monotonicOffsetMs',1,'occurredAt','2026-08-14T00:00:00Z',
      'dependsOn','[]'::jsonb,'state','pending','type','session-upsert',
      'payload',jsonb_build_object(
        'sessionRef',jsonb_build_object('clientSessionId','70000000-0000-0000-0000-000000094001'),
        'presetKey','core_mix','goalId',null,'isEphemeral',false,
        'name','For You','settings',jsonb_build_object('format','practice','mode','new'),
        'currentPosition',1,'status','active','createdAt','2026-08-14T00:00:00Z','lastActiveAt','2026-08-14T00:00:00Z')),
    jsonb_build_object(
      'version',2,'id','40000000-0000-0000-0000-000000094002',
      'userId','00000000-0000-0000-0000-000000094001',
      'checkoutId',(select value->>'checkoutId' from package_result),
      'packageId','10000000-0000-0000-0000-000000094001',
      'sequence',2,'runtimeId','50000000-0000-0000-0000-000000094001',
      'monotonicOffsetMs',2,'occurredAt','2000-01-01T00:00:00Z',
      'dependsOn',jsonb_build_array('40000000-0000-0000-0000-000000094001'),
      'state','pending','type','submission',
      'payload',jsonb_build_object(
        'clientKey','60000000-0000-0000-0000-000000094001',
        'canonicalId',-940101,'selectedChoice',1,'answer',null,
        'isCorrect',false,'skipped',false,'flagged',false,'elapsedMs',1000,
        'source','practice','triesUsed',1,'hintsUsed',1,'targetMs',180000,
        'sessionRef',jsonb_build_object('clientSessionId','70000000-0000-0000-0000-000000094001'))),
    jsonb_build_object(
      'version',2,'id','40000000-0000-0000-0000-000000094003',
      'userId','00000000-0000-0000-0000-000000094001',
      'checkoutId',(select value->>'checkoutId' from package_result),
      'packageId','10000000-0000-0000-0000-000000094001',
      'sequence',3,'runtimeId','50000000-0000-0000-0000-000000094001',
      'monotonicOffsetMs',3,'occurredAt','2026-08-14T00:00:01Z',
      'dependsOn',jsonb_build_array('40000000-0000-0000-0000-000000094002'),
      'state','pending','type','session-entry-upsert',
      'payload',jsonb_build_object(
        'sessionRef',jsonb_build_object('clientSessionId','70000000-0000-0000-0000-000000094001'),
        'clientKey','entry-940101','position',1,'problemId',-940101,'canonicalId',-940101,
        'sourceLabel','offline alpha #1','status','incorrect','dismissed',false,
        'draftAnswer','','selectedChoice',1,'eliminatedChoices','[]'::jsonb,
        'wrongAnswers','[]'::jsonb,'wrongLabels','[]'::jsonb,'hintsUsed',1,'assisted',true,
        'elapsedMs',1000,'submissionClientKey','60000000-0000-0000-0000-000000094001',
        'createdAt','2026-08-14T00:00:00Z','completedAt','2026-08-14T00:00:01Z')),
    jsonb_build_object(
      'version',2,'id','40000000-0000-0000-0000-000000094004',
      'userId','00000000-0000-0000-0000-000000094001',
      'checkoutId',(select value->>'checkoutId' from package_result),
      'packageId','10000000-0000-0000-0000-000000094001',
      'sequence',4,'runtimeId','50000000-0000-0000-0000-000000094001',
      'monotonicOffsetMs',4,'occurredAt','2026-08-14T00:00:02Z',
      'dependsOn',jsonb_build_array('40000000-0000-0000-0000-000000094002'),
      'state','pending','type','debrief',
      'payload',jsonb_build_object(
        'canonicalId',-940101,'action','schedule',
        'requeueAfter','2026-08-19T00:00:00Z','requeueReason','missed')),
    jsonb_build_object(
      'version',2,'id','40000000-0000-0000-0000-000000094005',
      'userId','00000000-0000-0000-0000-000000094001',
      'checkoutId',(select value->>'checkoutId' from package_result),
      'packageId','10000000-0000-0000-0000-000000094001',
      'sequence',5,'runtimeId','50000000-0000-0000-0000-000000094001',
      'monotonicOffsetMs',5,'occurredAt','2026-08-14T00:00:03Z',
      'dependsOn',jsonb_build_array('40000000-0000-0000-0000-000000094004'),
      'state','pending','type','debrief',
      'payload',jsonb_build_object('canonicalId',-940101,'action','bookmark','bookmarked',true)),
    jsonb_build_object(
      'version',2,'id','40000000-0000-0000-0000-000000094006',
      'userId','00000000-0000-0000-0000-000000094001',
      'checkoutId',(select value->>'checkoutId' from package_result),
      'packageId','10000000-0000-0000-0000-000000094001',
      'sequence',6,'runtimeId','50000000-0000-0000-0000-000000094001',
      'monotonicOffsetMs',6,'occurredAt','2026-08-14T00:00:04Z',
      'dependsOn',jsonb_build_array('40000000-0000-0000-0000-000000094001'),
      'state','pending','type','active-session',
      'payload',jsonb_build_object(
        'sessionRef',jsonb_build_object('clientSessionId','70000000-0000-0000-0000-000000094001'))));

create temporary table sync_result(value jsonb) on commit drop;
insert into sync_result
select public.offline_sync_v2(
  '30000000-0000-0000-0000-000000094001',
  (select (value->>'checkoutId')::uuid from package_result),
  '10000000-0000-0000-0000-000000094001',
  (select value->>'packageRevision' from package_result),
  (select value from sync_request)
);

select extensions.is((select value->>'version' from sync_result), '2',
  'sync returns version 2 response');
select extensions.is((select jsonb_array_length(value->'acknowledgedOperationIds') from sync_result), 6,
  'one transaction acknowledges every ordered v2 operation');
select extensions.is((select count(*) from public.submissions
  where client_key = '60000000-0000-0000-0000-000000094001' and hints_used = 1 and target_ms = 180000), 1::bigint,
  'sync inserts submission with hints_used and target_ms');
select extensions.ok((select occurred_at >= c.downloaded_at and occurred_at <= c.last_synced_at
  from public.submissions s join public.offline_checkouts c on true
  where s.client_key = '60000000-0000-0000-0000-000000094001'),
  'occurred_at is clamped to the checkout-to-receipt interval');
select extensions.is((select count(*) from public.practice_session_entries where client_key = 'entry-940101'), 1::bigint,
  'sync persists Practice v2 session entry');
select extensions.ok((select submission_id is not null from public.practice_session_entries where client_key = 'entry-940101'),
  'session entry links to inserted submission via submissionClientKey');
select extensions.ok((select bookmarked and requeue_reason = 'missed'
  from public.problem_debriefs
  where user_id = '00000000-0000-0000-0000-000000094001' and problem_id = -940101),
  'debrief bookmark and schedule ops preserve each other');
select extensions.ok((select active_session_id = (select session_id from public.offline_client_sessions
    where client_session_id = '70000000-0000-0000-0000-000000094001')
  from public.practice_user_state where user_id = '00000000-0000-0000-0000-000000094001'),
  'active-session updates practice_user_state');
select extensions.ok((select value->'overlaps' @> '[{"canonicalId":-940101,"kind":"activity_since_download"}]'::jsonb from sync_result),
  'sync reports server activity since download');

create temporary table retry_sync(value jsonb) on commit drop;
insert into retry_sync select public.offline_sync_v2(
  '30000000-0000-0000-0000-000000094001',
  (select (value->>'checkoutId')::uuid from package_result),
  '10000000-0000-0000-0000-000000094001',
  (select value->>'packageRevision' from package_result),
  (select value from sync_request)
);
select extensions.is((select count(*) from public.submissions
  where client_key = '60000000-0000-0000-0000-000000094001'), 1::bigint,
  'retrying the whole batch never duplicates a submission');
select extensions.is((select jsonb_array_length(value->'acknowledgedOperationIds') from retry_sync), 6,
  'retrying all operations is idempotent through the operation ledger');

select extensions.throws_ok(
  $$select public.offline_sync_v2(
    '30000000-0000-0000-0000-000000094001',
    (select (value->>'checkoutId')::uuid from package_result),
    '10000000-0000-0000-0000-000000094001',
    (select value->>'packageRevision' from package_result),
    jsonb_build_array(
      jsonb_build_object(
        'version',2,'id','40000000-0000-0000-0000-000000094010',
        'userId','00000000-0000-0000-0000-000000094001',
        'checkoutId',(select value->>'checkoutId' from package_result),
        'packageId','10000000-0000-0000-0000-000000094001',
        'sequence',10,'runtimeId','50000000-0000-0000-0000-000000094001',
        'monotonicOffsetMs',10,'occurredAt','2026-08-14T00:00:10Z',
        'dependsOn','[]'::jsonb,'state','pending','type','submission',
        'payload',jsonb_build_object(
          'clientKey','60000000-0000-0000-0000-000000094010',
          'canonicalId',-940101,'selectedChoice',0,'answer',null,
          'isCorrect',true,'skipped',false,'flagged',false,'elapsedMs',1000,
          'source','practice','triesUsed',0,'hintsUsed',0,'targetMs',null)),
      jsonb_build_object(
        'version',2,'id','40000000-0000-0000-0000-000000094011',
        'userId','00000000-0000-0000-0000-000000094001',
        'checkoutId',(select value->>'checkoutId' from package_result),
        'packageId','10000000-0000-0000-0000-000000094001',
        'sequence',11,'runtimeId','50000000-0000-0000-0000-000000094001',
        'monotonicOffsetMs',11,'occurredAt','2026-08-14T00:00:11Z',
        'dependsOn','[]'::jsonb,'state','pending','type','debrief',
        'payload',jsonb_build_object('canonicalId',-940101,'action','invalid'))))$$,
  'P0001', null, 'a permanent invalid operation rejects the complete batch');
select extensions.is((select count(*) from public.submissions
  where client_key = '60000000-0000-0000-0000-000000094010'), 0::bigint,
  'a later invalid operation rolls back earlier writes in the transaction');

select public.offline_mark_checkout_ready(
  (select (value->>'checkoutId')::uuid from package_result));
select extensions.ok((select status = 'ready' from public.offline_checkouts)
  and not exists (select 1 from public.offline_package_pages),
  'ready finalization retains provenance and releases transient page rows');

create temporary table live_rating as
select rating, rd, matches from public.player_ratings
where user_id = '00000000-0000-0000-0000-000000094001' and scope = 'overall';
reset role;

select public.recompute_ratings();
select extensions.ok((select l.rating = r.rating and l.rd = r.rd and l.matches = r.matches
  from live_rating l join public.player_ratings r
    on r.user_id = '00000000-0000-0000-0000-000000094001' and r.scope = 'overall'),
  'live receipt-order ratings equal a full deterministic replay');

select * from extensions.finish();
rollback;
