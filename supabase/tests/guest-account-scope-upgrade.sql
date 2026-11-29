-- Upgrade rehearsal for migration 431 (guest per account): its data step on realistic
-- pre-431 data. NOT a rollback test — it commits fixtures and applies 431 itself:
--   pnpm exec supabase db reset --version 430
--   psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/tests/guest-account-scope-upgrade.sql
--   pnpm db:reset            -- back to the full schema afterwards
-- On an already upgraded database it skips. The pre-flight query below is the same one
-- the rollout runs on prod before 431 (PR «Выкатка»).
select not exists(select 1 from information_schema.columns where table_schema='private' and table_name='crm_guests' and column_name='qr_id') as upgraded \gset
\if :upgraded
\echo 'SKIP: private.crm_guests already has the 431 shape; reset to 430 first'
\quit
\endif

-- Pre-431 data: venue A (seed) and B of one account.
--  g1 — A, Quick Resto client 1001, phone, group, «нет в источнике»; has history.
--  g2 — B, Quick Resto client 1001 of B (ids are per venue), the same phone in other spelling, created later.
--  g3 — A, source data without a Quick Resto id (must not be lost).
--  g4/g5 — the same legacy id in A and B (the pre-flight must catch it); g6 — B, another legacy id.
begin;
do $$
declare u uuid;a uuid;va uuid;vb uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform set_config('request.jwt.claim.sub',u::text,true);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.venues(account_id,name)values(a,'QA upgrade venue B')returning id into vb;
 insert into private.crm_guests(id,account_id,venue_id,qr_id,legacy_id,source_data,local_data,created_at)values
  ('11111111-0000-4000-8000-000000000001',a,va,1001,null,'{"name":"QA Upg Ivan","contacts":"+7 916 000-00-01","groupId":4,"groupTitle":"Silver","discountPercent":5,"sourceMissing":true}','{}',now()-interval '3 days'),
  ('11111111-0000-4000-8000-000000000002',a,vb,1001,null,'{"name":"QA Upg Ivan B","contacts":"8 916 000 00 01","groupId":7,"groupTitle":"Gold","discountPercent":10}','{}',now()-interval '2 days'),
  ('11111111-0000-4000-8000-000000000003',a,va,null,null,'{"name":"QA Upg no id","contacts":"8 903 000-00-03","groupTitle":"Gold","discountPercent":10}','{"note":"QA keep"}',now()-interval '1 day'),
  ('11111111-0000-4000-8000-000000000004',a,va,null,'QA-L-1','{}','{"name":"QA Upg legacy A"}',now()-interval '5 days'),
  ('11111111-0000-4000-8000-000000000005',a,vb,null,'QA-L-1','{}','{"name":"QA Upg legacy B"}',now()-interval '4 days'),
  ('11111111-0000-4000-8000-000000000006',a,vb,null,'QA-L-2','{}','{"name":"QA Upg legacy B2"}',now()-interval '4 days');
 insert into private.crm_guest_history(guest_id,account_id,venue_id,action,revision,after_data,actor_name,reason)
  values('11111111-0000-4000-8000-000000000001',a,va,'create',1,'{"name":"QA Upg Ivan"}','QA','fixture');
 perform set_config('test.va',va::text,false);perform set_config('test.vb',vb::text,false);
end $$;
commit;

-- Pre-flight (the prod query): one legacy id in two venues of an account breaks
-- unique(account_id, legacy_id) in 431. On prod: zero rows, or stop and decide.
do $$
declare n integer;begin
 select count(*) into n from(select account_id,legacy_id from private.crm_guests where legacy_id is not null group by 1,2 having count(*)>1)x;
 if n<>1 then raise exception 'Pre-flight: expected the planted legacy duplicate, found %',n;end if;
 raise notice 'PASS: pre-flight finds legacy ids repeated across venues';
end $$;
-- The rehearsal resolves the planted duplicate the simplest way; prod needs an owner decision.
update private.crm_guests set legacy_id=null where id='11111111-0000-4000-8000-000000000005';

\ir ../migrations/431_guest_account_scope.sql

do $$
declare va uuid:=current_setting('test.va')::uuid;vb uuid:=current_setting('test.vb')::uuid;g private.crm_guests;l private.crm_guest_links;d jsonb;begin
 -- Quick Resto ids moved to per-venue links; «нет в источнике» is a flag of the link.
 select * into l from private.crm_guest_links where venue_id=va and qr_id=1001;
 if l.guest_id is distinct from '11111111-0000-4000-8000-000000000001' or not l.missing or l.source_data?'sourceMissing' or l.source_data->>'groupTitle' is distinct from 'Silver' then raise exception 'g1 link wrong: %',to_jsonb(l);end if;
 select * into l from private.crm_guest_links where venue_id=vb and qr_id=1001;
 if l.guest_id is distinct from '11111111-0000-4000-8000-000000000002' or l.missing then raise exception 'g2 link wrong: %',to_jsonb(l);end if;
 if exists(select 1 from information_schema.columns where table_schema='private' and table_name='crm_guests' and column_name in('qr_id','source_data')) then raise exception 'Old columns survived';end if;
 -- The same phone in two venues: the earlier card keeps the key, the later one gets a conflict note (no silent merge).
 if (select phone_key from private.crm_guests where id='11111111-0000-4000-8000-000000000001') is distinct from '9160000001' then raise exception 'g1 lost its phone key';end if;
 if (select phone_key from private.crm_guests where id='11111111-0000-4000-8000-000000000002') is not null then raise exception 'g2 kept a duplicate phone key';end if;
 if not exists(select 1 from private.crm_guest_history where guest_id='11111111-0000-4000-8000-000000000002' and action='phone_conflict' and reason like '%QA Upg Ivan%') then raise exception 'g2 has no phone_conflict note';end if;
 -- Source data without a Quick Resto id stays in the card, without the venue group and discount.
 select * into g from private.crm_guests where id='11111111-0000-4000-8000-000000000003';
 if g.local_data->>'name' is distinct from 'QA Upg no id' or g.local_data->>'note' is distinct from 'QA keep' or g.local_data?'groupTitle' or g.phone_key is distinct from '9030000003' then raise exception 'g3 source data lost: %',g.local_data;end if;
 -- Group and discount per venue: A sees its Silver, B sees no group of A.
 select * into g from private.crm_guests where id='11111111-0000-4000-8000-000000000001';
 d:=private.crm_guest_data(g,va);
 if d->>'groupTitle' is distinct from 'Silver' or (d->>'sourceMissing')::boolean is not true or d->>'name' is distinct from 'QA Upg Ivan' then raise exception 'g1 in A: %',d;end if;
 d:=private.crm_guest_data(g,vb);
 if d?'groupTitle' or d->>'name' is distinct from 'QA Upg Ivan' then raise exception 'g1 in B leaks A group: %',d;end if;
 -- Legacy ids are unique per account now; history keeps its venue.
 if (select count(*) from private.crm_guests where legacy_id in('QA-L-1','QA-L-2'))<>2 then raise exception 'Legacy ids changed';end if;
 if (select venue_id from private.crm_guest_history where guest_id='11111111-0000-4000-8000-000000000001' and action='create') is distinct from va then raise exception 'History lost its venue';end if;
 raise notice 'PASS: 431 data step on pre-431 data (links, phone keys, source without id, legacy ids)';
end $$;
