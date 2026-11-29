-- Venue tables and halls are managed per venue (migration 432, has_venue_permission):
-- the right counts in the venue of the row, not in the active venue. Every fixture rolls back.
begin;
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),set_config('app.ctx_ready','0',true);
$f$;

-- Fixtures: venue A (seed, active for everyone), venue B of the same account.
-- mgr_a — org.manage_venues in A only; mgr_b — member of A without the right, org.manage_venues in B;
-- the seed owner has no role in B at all.
do $$
declare u uuid;a uuid;va uuid;vb uuid;ha uuid;hb uuid;ra uuid;rb uuid;rplain uuid;ma uuid;mb uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.venues(account_id,name)values(a,'QA venue B')returning id into vb;
 insert into public.venue_halls(venue_id,name)values(va,'QA A hall')returning id into ha;
 insert into public.venue_halls(venue_id,name)values(vb,'QA B hall')returning id into hb;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values
  (a,va,ha,'A1','QA A table 1',1,4,1),(a,va,ha,'A2','QA A table 2',1,4,2),
  (a,vb,hb,'B1','QA B table 1',1,4,1),(a,vb,hb,'B2','QA B table 2',1,4,2);
 insert into public.roles(venue_id,name,code)values(va,'QA mgr A','qa_mgr_a')returning id into ra;
 insert into public.roles(venue_id,name,code)values(vb,'QA mgr B','qa_mgr_b')returning id into rb;
 insert into public.roles(venue_id,name,code)values(va,'QA plain A','qa_plain_a')returning id into rplain;
 insert into public.role_permissions(role_id,permission_id,granted)select r,p.id,true from public.permissions p,unnest(array[ra,rb])r where p.code in('org.view_venues','org.manage_venues');
 insert into public.role_permissions(role_id,permission_id,granted)select rplain,p.id,true from public.permissions p where p.code='org.view_venues';
 ma:=gen_random_uuid();mb:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select x,'authenticated','authenticated','xvenue-'||x||'@qa.invalid','{}','{}',now(),now() from unnest(array[ma,mb])x;
 insert into public.profiles(id,first_name,active_venue_id)select x,'QA',va from unnest(array[ma,mb])x on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(ma,va,ra,'active'),(mb,va,rplain,'active'),(mb,vb,rb,'active');
 perform set_config('test.u',u::text,true);perform set_config('test.ma',ma::text,true);perform set_config('test.mb',mb::text,true);
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);perform set_config('test.vb',vb::text,true);
 perform set_config('test.ha',ha::text,true);perform set_config('test.hb',hb::text,true);
end $$;

-- A manager of A cannot read or change B's tables and halls (the right of the active venue does not reach B).
do $$
declare vb uuid:=current_setting('test.vb')::uuid;n integer;begin
 perform pg_temp.as_user(current_setting('test.ma'));
 if public.has_venue_permission(vb,'org.manage_venues') or not public.has_venue_permission(current_setting('test.va')::uuid,'org.manage_venues') then raise exception 'has_venue_permission wrong for the manager of A';end if;
 set local role authenticated;
 select count(*) into n from public.venue_tables where venue_id=vb;
 if n<>0 then raise exception 'Manager of A reads B tables (%)',n;end if;
 update public.venue_tables set name='hacked by A manager' where venue_id=vb;
 get diagnostics n=row_count;if n<>0 then raise exception 'Manager of A renamed B tables';end if;
 update public.venue_tables set archived_at=now() where venue_id=vb;
 get diagnostics n=row_count;if n<>0 then raise exception 'Manager of A archived B tables';end if;
 begin
  insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests)values(current_setting('test.a')::uuid,vb,current_setting('test.hb')::uuid,'B9','injected',1,2);
  raise exception 'Manager of A inserted a table into B';
 exception when insufficient_privilege then null;end;
 begin
  insert into public.venue_halls(venue_id,name)values(vb,'injected hall');
  raise exception 'Manager of A created a hall in B';
 exception when insufficient_privilege then null;end;
 update public.venue_halls set name='hacked' where venue_id=vb;
 get diagnostics n=row_count;if n<>0 then raise exception 'Manager of A renamed a B hall';end if;
 begin
  perform public.venue_tables_reorder(vb,array(select id from public.venue_tables where venue_id=vb));
  raise exception 'Manager of A reordered B';
 exception when raise_exception then if sqlerrm not like 'Недостаточно прав%' then raise;end if;end;
 -- In A itself (a custom role, not the system owner): tables and halls are writable.
 insert into public.venue_halls(venue_id,name)values(current_setting('test.va')::uuid,'QA A hall 2');
 update public.venue_tables set name='QA A table 1 renamed' where venue_id=current_setting('test.va')::uuid and code='A1';
 get diagnostics n=row_count;if n<>1 then raise exception 'Manager of A cannot rename an A table';end if;
 reset role;
 if exists(select 1 from public.venue_tables where venue_id=vb and(name like 'hacked%' or archived_at is not null or code='B9')) then raise exception 'B tables changed';end if;
 raise notice 'PASS: manager of A cannot touch B tables and halls';
end $$;

-- A manager of B works in B's card while A is active: read, write, reorder; nothing in A.
do $$
declare vb uuid:=current_setting('test.vb')::uuid;va uuid:=current_setting('test.va')::uuid;ids uuid[];n integer;begin
 perform pg_temp.as_user(current_setting('test.mb'));
 if public.get_active_venue_id() is distinct from va then raise exception 'Fixture: B manager must have A active';end if;
 set local role authenticated;
 select count(*) into n from public.venue_tables where venue_id=vb;
 if n<>2 then raise exception 'Manager of B does not see B tables from A (%)',n;end if;
 select count(*) into n from public.venue_halls where venue_id=vb;
 if n<>1 then raise exception 'Manager of B does not see the B hall';end if;
 update public.venue_tables set name='QA B renamed' where venue_id=vb and code='B1';
 get diagnostics n=row_count;if n<>1 then raise exception 'Manager of B cannot rename a B table';end if;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,sort_order)values(current_setting('test.a')::uuid,vb,current_setting('test.hb')::uuid,'B3','QA B table 3',1,2,3);
 insert into public.venue_halls(venue_id,name)values(vb,'QA B hall 2');
 -- Reorder in a non-active venue: the card works there too.
 select array_agg(id order by code desc) into ids from public.venue_tables where venue_id=vb and archived_at is null;
 perform public.venue_tables_reorder(vb,ids);
 if (select array_agg(id order by sort_order) from public.venue_tables where venue_id=vb and archived_at is null) is distinct from ids then raise exception 'Reorder in a non-active venue did not apply';end if;
 -- Without the right in A (active venue) nothing in A changes.
 update public.venue_tables set name='hacked by B manager' where venue_id=va;
 get diagnostics n=row_count;if n<>0 then raise exception 'Manager of B changed A tables';end if;
 begin
  perform public.venue_tables_reorder(va,array(select id from public.venue_tables where venue_id=va and archived_at is null));
  raise exception 'Manager of B reordered A';
 exception when raise_exception then if sqlerrm not like 'Недостаточно прав%' then raise;end if;end;
 reset role;
 raise notice 'PASS: manager of B manages B from any active venue, not A';
end $$;

-- The account owner manages every venue of the account, even without a role there.
do $$
declare vb uuid:=current_setting('test.vb')::uuid;n integer;begin
 if exists(select 1 from public.user_venue_roles where user_id=current_setting('test.u')::uuid and venue_id=vb) then raise exception 'Fixture: owner must have no role in B';end if;
 perform pg_temp.as_user(current_setting('test.u'));
 set local role authenticated;
 select count(*) into n from public.venue_halls where venue_id=vb;
 if n<1 then raise exception 'Owner does not see B halls';end if;
 update public.venue_tables set closed_on=current_date+60 where venue_id=vb and code='B2';
 get diagnostics n=row_count;if n<>1 then raise exception 'Owner cannot change a B table';end if;
 perform public.venue_tables_reorder(vb,array(select id from public.venue_tables where venue_id=vb and archived_at is null order by code));
 reset role;
 raise notice 'PASS: account owner manages tables of every venue';
end $$;

-- An archived venue is managed by nobody (restore it first): tables and halls stay as they are.
do $$
declare vb uuid:=current_setting('test.vb')::uuid;n integer;who text;begin
 update public.venues set archived_at=now() where id=vb;
 -- The account owner and the manager of B.
 foreach who in array array[current_setting('test.u'),current_setting('test.mb')] loop
  perform pg_temp.as_user(who);
  if public.has_venue_permission(vb,'org.manage_venues') then raise exception 'has_venue_permission true for an archived venue (user %)',who;end if;
  set local role authenticated;
  update public.venue_tables set name='QA archived venue edit' where venue_id=vb;
  get diagnostics n=row_count;if n<>0 then raise exception 'Table of an archived venue changed';end if;
  update public.venue_halls set name='QA archived venue hall' where venue_id=vb;
  get diagnostics n=row_count;if n<>0 then raise exception 'Hall of an archived venue changed';end if;
  begin
   insert into public.venue_halls(venue_id,name)values(vb,'QA hall in archive');
   raise exception 'Hall created in an archived venue';
  exception when insufficient_privilege then null;end;
  begin
   insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests)values(current_setting('test.a')::uuid,vb,current_setting('test.hb')::uuid,'B8','QA in archive',1,2);
   raise exception 'Table created in an archived venue';
  exception when insufficient_privilege then null;end;
  reset role;
 end loop;
 update public.venues set archived_at=null where id=vb;
 raise notice 'PASS: archived venue tables and halls are read-only';
end $$;

-- Policies this PR creates or changes are for signed-in users only (anon never reaches the helper).
do $$begin
 if exists(select 1 from pg_policies where schemaname='public' and tablename in('venue_tables','venue_halls','reservations','reservation_tables') and roles<>'{authenticated}'::name[]) then
  raise exception 'A hall policy is not limited to authenticated';end if;
 raise notice 'PASS: hall policies only for authenticated';
end $$;

-- Catalog: the helper is callable by signed-in users only (policies call it), the server date by service_role only.
do $$begin
 if has_function_privilege('anon','public.has_venue_permission(uuid,text)','execute') or not has_function_privilege('authenticated','public.has_venue_permission(uuid,text)','execute') then raise exception 'has_venue_permission grants wrong';end if;
 if has_function_privilege('authenticated','public.crm_venue_business_date(uuid)','execute') or not has_function_privilege('service_role','public.crm_venue_business_date(uuid)','execute') then raise exception 'crm_venue_business_date grants wrong';end if;
 if public.crm_venue_business_date(current_setting('test.va')::uuid) is distinct from private.crm_venue_today(current_setting('test.va')::uuid) then raise exception 'Server business date differs from the database';end if;
 raise notice 'PASS: helper grants';
end $$;
rollback;
