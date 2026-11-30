-- Рабочие права только на станции (миграция 447). Всё откатывается.
-- psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/workstation-permissions.sql
begin;
-- Действовать от имени пользователя u в сессии session (session_id из JWT GoTrue).
create function pg_temp.as_(u uuid,session uuid) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u::text,true),
  set_config('request.jwt.claims',jsonb_build_object('sub',u,'session_id',session,'role','authenticated')::text,true),
  set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.fails(q text,pat text) returns void language plpgsql as $f$
declare ok boolean:=false;begin
 begin execute q;ok:=true;
 exception when others then
  if sqlerrm not like '%'||pat||'%' then raise exception 'Wrong error for %: % (expected %)',q,sqlerrm,pat;end if;
 end;
 if ok then raise exception 'Expected error "%" from %',pat,q;end if;
end $f$;
create function pg_temp.ok(ok boolean,what text) returns void language plpgsql as $f$
begin if ok is distinct from true then raise exception 'FAIL: %',what;end if;end $f$;
create function pg_temp.id(k text) returns uuid language sql as $f$ select current_setting('test.'||k)::uuid $f$;
create function pg_temp.grant_perm(r uuid,code text) returns void language sql as $f$
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where permissions.code=$2
 on conflict(role_id,permission_id)do update set granted=true;
$f$;

-- Фикстура: аккаунт seed-владельца, заведения va (seed) и vb (новое); роли; пользователи.
do $$
declare o uuid;a uuid;va uuid;vb uuid;ha uuid;hb uuid;hk uuid;dr uuid;uh uuid:=gen_random_uuid();uk uuid:=gen_random_uuid();
 ud uuid:=gen_random_uuid();uh2 uuid:=gen_random_uuid();uz uuid:=gen_random_uuid();begin
 select id into o from auth.users where email='owner@test.com';
 perform pg_temp.as_(o,gen_random_uuid());
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.venues(account_id,name,type)values(a,'QA station B','restaurant')returning id into vb;
 insert into public.roles(venue_id,name,code)values(va,'QA hostess','qa_hostess')returning id into ha;
 insert into public.roles(venue_id,name,code)values(vb,'QA hostess B','qa_hostess_b')returning id into hb;
 insert into public.roles(venue_id,name,code)values(va,'QA hookah','qa_hookah')returning id into hk;
 insert into public.roles(venue_id,name,code)values(va,'QA director','qa_director')returning id into dr;
 -- Роли свежие: снимаем права, которые раздают триггеры при создании, и выдаём ровно нужные.
 delete from public.role_permissions where role_id in(ha,hb,hk,dr);
 update public.roles set station_only=true where id in(ha,hb);
 perform pg_temp.grant_perm(r,c)from unnest(array[ha,hb])r,unnest(array['crm.view_reservations','crm.view_guests','schedule.view_all'])c;
 perform pg_temp.grant_perm(hk,'schedule.view_all');
 perform pg_temp.grant_perm(dr,c)from unnest(array['crm.view_reservations','crm.manage_reservations','crm.view_guests','crm.view_guest_details',
  'crm.manage_guests','org.manage_venues','people.manage_roles','people.edit_staff','schedule.view_all'])c;
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','ws-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[uh,uk,ud,uh2,uz])u;
 insert into public.profiles(id,first_name,active_venue_id)select u,'QA',va from unnest(array[uh,uk,ud,uh2,uz])u
  on conflict(id)do update set active_venue_id=excluded.active_venue_id;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(uh,va,ha,'active'),(uh,vb,hb,'active'),
  (uk,va,hk,'active'),(ud,va,dr,'active'),(uh2,va,ha,'active'),
  -- uz: директор в va, ограниченная роль в vb.
  (uz,va,dr,'active'),(uz,vb,hb,'active');
 perform set_config('test.'||k,v::text,true)from(values('o',o),('a',a),('va',va),('vb',vb),('ha',ha),('hb',hb),('hk',hk),('dr',dr),
  ('uh',uh),('uk',uk),('ud',ud),('uh2',uh2),('uz',uz))x(k,v);
end $$;

-- Станция заведения va и её сессии: S — хостес uh, S2 — кальянщик uk.
do $$
declare w uuid;s uuid:=gen_random_uuid();s2 uuid:=gen_random_uuid();s3 uuid:=gen_random_uuid();begin
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at)
  values(pg_temp.id('a'),pg_temp.id('va'),'QA стойка',pg_temp.id('o'),now())returning id into w;
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)values
  (s,pg_temp.id('a'),pg_temp.id('va'),w,pg_temp.id('uh'),private.crm_venue_today(pg_temp.id('va'))),
  (s2,pg_temp.id('a'),pg_temp.id('va'),w,pg_temp.id('uk'),private.crm_venue_today(pg_temp.id('va'))),
  (s3,pg_temp.id('a'),pg_temp.id('va'),w,pg_temp.id('ud'),private.crm_venue_today(pg_temp.id('va')));
 perform set_config('test.w',w::text,true);perform set_config('test.s',s::text,true);perform set_config('test.s2',s2::text,true);perform set_config('test.s3',s3::text,true);
 -- Уведомление о госте для хостес и событие crm.* в журнале, не закрытое другими restrictive-политиками.
 insert into public.notifications(user_id,venue_id,type,category,title)values(pg_temp.id('uh'),pg_temp.id('va'),'crm.guest.birthday','crm','QA день рождения');
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,details)
  values(pg_temp.id('a'),pg_temp.id('va'),pg_temp.id('o'),'crm.qa.station_probe','qa','{}');
 perform pg_temp.grant_perm(pg_temp.id('ha'),'org.view_audit');
end $$;

-- restricted_off_station
do $$begin
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'restricted off station: crm.view_reservations');
 perform pg_temp.ok(public.has_permission('schedule.view_all'),'restricted off station keeps schedule.view');
 perform pg_temp.ok(public.has_permission('org.view_audit'),'restricted off station keeps org.view_audit');
 perform pg_temp.ok('crm.view_guests'<>all(public.list_my_permissions()),'restricted off station: list has crm.view_guests');
 perform pg_temp.ok('schedule.view_all'=any(public.list_my_permissions()),'restricted off station: list lost schedule.view');
 perform pg_temp.ok(not public.has_venue_permission(pg_temp.id('va'),'crm.view_guests'),'restricted off station: has_venue_permission');
 perform pg_temp.ok(public.has_venue_permission(pg_temp.id('va'),'schedule.view_all'),'restricted off station: has_venue_permission schedule.view');
 perform pg_temp.ok(not public.crm_guest_notification_visible(pg_temp.id('va')),'restricted off station: guest notification visible');
 perform pg_temp.ok(not private.crm_hall_device_allowed(pg_temp.id('va')),'restricted off station: hall device allowed');
 perform pg_temp.fails(format('select public.crm_hall_day(%L,null)',pg_temp.id('va')),'Только с рабочей станции заведения');
 perform pg_temp.fails(format('select private.crm_guest_access(%L,array[%L])',pg_temp.id('va'),'crm.view_guests'),'Только с рабочей станции заведения');
 raise notice 'PASS: restricted_off_station (functions)';
end $$;
do $$begin perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());end $$;
set local role authenticated;
do $$begin
 if (select count(*) from public.notifications where type like 'crm.guest.%')<>0 then raise exception 'FAIL: restricted off station reads guest notifications';end if;
 if (select count(*) from public.audit_logs where action_code like 'crm.%')<>0 then raise exception 'FAIL: restricted off station reads crm audit';end if;
 if (select count(*) from public.audit_logs)=0 then raise exception 'FAIL: restricted off station lost the rest of the audit log';end if;
 raise notice 'PASS: restricted_off_station (RLS)';
end $$;
reset role;

-- restricted_on_station
do $$begin
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.ok((private.ws_context()).station=pg_temp.id('w'),'on station: ws_context station');
 perform pg_temp.ok(public.has_permission('crm.view_reservations'),'on station: crm.view_reservations');
 perform pg_temp.ok(public.has_permission('schedule.view_all'),'on station: schedule.view');
 perform pg_temp.ok('crm.view_guests'=any(public.list_my_permissions()),'on station: list lacks crm.view_guests');
 perform pg_temp.ok(public.has_venue_permission(pg_temp.id('va'),'crm.view_guests'),'on station: has_venue_permission');
 perform pg_temp.ok(public.crm_guest_notification_visible(pg_temp.id('va')),'on station: guest notification hidden');
 perform pg_temp.ok(private.crm_hall_device_allowed(pg_temp.id('va')),'on station: hall device not allowed');
 perform public.crm_hall_day(pg_temp.id('va'),null);
 raise notice 'PASS: restricted_on_station (functions)';
end $$;
do $$begin perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));end $$;
set local role authenticated;
do $$begin
 if (select count(*) from public.notifications where type like 'crm.guest.%')<>1 then raise exception 'FAIL: on station guest notification hidden';end if;
 if (select count(*) from public.audit_logs where action_code like 'crm.%')=0 then raise exception 'FAIL: on station crm audit hidden';end if;
 raise notice 'PASS: restricted_on_station (RLS)';
end $$;
reset role;

-- ws_venue_override
do $$begin
 update public.profiles set active_venue_id=pg_temp.id('vb') where id=pg_temp.id('uh');
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.ok(public.get_active_venue_id()=pg_temp.id('vb'),'off station: profile venue');
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.ok(public.get_active_venue_id()=pg_temp.id('va'),'station venue overrides profile');
 perform pg_temp.ok(public.get_active_account_id()=pg_temp.id('a'),'station account');
 perform pg_temp.ok(public.has_permission('crm.view_reservations'),'station permission in station venue');
 perform pg_temp.ok(not public.has_venue_permission(pg_temp.id('vb'),'crm.view_reservations'),'station session in other venue: crm');
 perform pg_temp.ok(not public.has_venue_permission(pg_temp.id('vb'),'schedule.view_all'),'station session in other venue: schedule');
 perform public.crm_hall_day(pg_temp.id('va'),null);
 update public.profiles set active_venue_id=pg_temp.id('va') where id=pg_temp.id('uh');
 raise notice 'PASS: ws_venue_override';
end $$;

-- ws_session_expires_next_business_day
do $$begin
 update private.workstation_sessions set business_date=private.crm_venue_today(pg_temp.id('va'))-1 where session_id=pg_temp.id('s');
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.ok((private.ws_context()).station is null,'expired session still a station session');
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'expired session keeps station permission');
 update private.workstation_sessions set business_date=private.crm_venue_today(pg_temp.id('va')) where session_id=pg_temp.id('s');
 raise notice 'PASS: ws_session_expires_next_business_day';
end $$;

-- ws_closed_or_revoked
do $$begin
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 update private.workstation_sessions set closed_at=now(),close_reason='manual' where session_id=pg_temp.id('s');
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'closed session keeps station permission');
 update private.workstation_sessions set closed_at=null,close_reason=null where session_id=pg_temp.id('s');
 perform pg_temp.ok(public.has_permission('crm.view_reservations'),'reopened session (fixture) lost permission');
 update private.workstations set status='revoked' where id=pg_temp.id('w');
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'revoked station keeps permission');
 update private.workstations set status='blocked' where id=pg_temp.id('w');
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'blocked station keeps permission');
 update private.workstations set status='active' where id=pg_temp.id('w');
 update public.venues set archived_at=now() where id=pg_temp.id('va');
 perform pg_temp.ok((private.ws_context()).station is null,'archived venue keeps station session');
 update public.venues set archived_at=null where id=pg_temp.id('va');
 raise notice 'PASS: ws_closed_or_revoked';
end $$;

-- shift_grants_station_perms_only
do $$
declare c record;d date:=private.crm_venue_today(pg_temp.id('va'));st timestamptz;sh uuid;begin
 select * into c from private.crm_hall_clock(pg_temp.id('va'));
 st:=((d::timestamp+make_interval(hours=>c.day_start+2)) at time zone c.tz);
 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)
  values(pg_temp.id('va'),pg_temp.id('uk'),pg_temp.id('ha'),'QA hostess shift',st,st+interval '6 hours',true)returning id into sh;
 perform pg_temp.as_(pg_temp.id('uk'),pg_temp.id('s2'));
 perform pg_temp.ok(public.has_permission('crm.view_reservations'),'shift on station: crm.view_reservations');
 perform pg_temp.ok(not public.has_permission('schedule.view_all'),'shift on station opens own wide permission');
 perform pg_temp.ok(public.list_my_permissions()=array['crm.view_guests','crm.view_reservations'],'shift on station: list '||public.list_my_permissions()::text);
 -- Нерабочее право роли смены не переходит.
 perform pg_temp.ok(not public.has_permission('org.view_audit'),'shift on station: non-station permission of shift role');
 perform pg_temp.as_(pg_temp.id('uk'),gen_random_uuid());
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'shift off station: crm.view_reservations');
 perform pg_temp.ok(public.has_permission('schedule.view_all'),'shift off station: own schedule.view');
 perform pg_temp.fails(format('select public.crm_hall_day(%L,null)',pg_temp.id('va')),'Только с рабочей станции заведения');
 perform pg_temp.as_(pg_temp.id('uk'),pg_temp.id('s2'));
 update public.schedule_shifts set published=false where id=sh;
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'unpublished shift grants permission');
 perform pg_temp.as_(pg_temp.id('uk'),gen_random_uuid());
 perform pg_temp.fails(format('select public.crm_hall_day(%L,null)',pg_temp.id('va')),'Нет доступа к залу');
 perform pg_temp.as_(pg_temp.id('uk'),pg_temp.id('s2'));
 update public.schedule_shifts set published=true,starts_at=st-interval '1 day',ends_at=st-interval '1 day'+interval '6 hours' where id=sh;
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'yesterday shift grants permission');
 -- Смена, начатая в конце рабочего дня (после полуночи), — того же дня.
 update public.schedule_shifts set starts_at=st+interval '20 hours',ends_at=st+interval '21 hours' where id=sh;
 perform pg_temp.ok(public.has_permission('crm.view_reservations'),'late shift of the same business day');
 update public.schedule_shifts set starts_at=st+interval '22 hours',ends_at=st+interval '23 hours' where id=sh;
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'shift of the next business day');
 delete from public.schedule_shifts where id=sh;
 raise notice 'PASS: shift_grants_station_perms_only';
end $$;

-- director_unaffected
do $$begin
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 perform pg_temp.ok(public.has_permission('crm.view_guests'),'director: crm.view_guests');
 perform pg_temp.ok('crm.view_guests'=any(public.list_my_permissions()),'director: list');
 perform pg_temp.ok(public.has_venue_permission(pg_temp.id('va'),'crm.view_guests'),'director: has_venue_permission');
 perform pg_temp.ok(public.crm_guest_notification_visible(pg_temp.id('va')),'director: guest notification');
 perform pg_temp.ok(private.crm_hall_device_allowed(pg_temp.id('va')),'director: hall device not allowed');
 perform public.crm_hall_day(pg_temp.id('va'),null);
 -- Владелец аккаунта вне станции — как раньше.
 perform pg_temp.as_(pg_temp.id('o'),gen_random_uuid());
 perform pg_temp.ok(public.has_venue_permission(pg_temp.id('vb'),'crm.view_guests'),'owner: has_venue_permission');
 -- Директор вошёл на станции без смены: рабочих прав нет, и отказ — обычное «нет права»,
 -- а не «только с рабочей станции» (он и так на станции).
 perform pg_temp.as_(pg_temp.id('ud'),pg_temp.id('s3'));
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'director PIN session without shift: crm.view_reservations');
 perform pg_temp.fails(format('select public.crm_hall_day(%L,null)',pg_temp.id('va')),'Нет доступа к залу');
 perform pg_temp.fails(format('select private.crm_guest_access(%L,array[%L])',pg_temp.id('va'),'crm.view_guests'),'Нет доступа к гостям');
 perform pg_temp.fails(format('select public.crm_reservation_command(%L,%L,null,null,gen_random_uuid(),%L)',pg_temp.id('va'),'create','{}'),'Нет права менять брони');
 raise notice 'PASS: director_unaffected';
end $$;

-- restricted_cannot_unrestrict
do $$
declare owner_role uuid;n integer;begin
 select id into owner_role from public.roles where code='owner' and venue_id is null;
 perform pg_temp.grant_perm(pg_temp.id('ha'),'people.manage_roles');
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.ok(public.has_permission('people.manage_roles'),'restricted has manage_roles');
 perform pg_temp.fails(format('select public.role_set_station_only(%L,false)',pg_temp.id('ha')),'Ограниченная роль не может менять это ограничение');
 perform pg_temp.fails(format('select public.role_set_station_only(%L,true)',pg_temp.id('hk')),'Ограниченная роль не может менять это ограничение');
 -- И со станции тоже.
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.fails(format('select public.role_set_station_only(%L,false)',pg_temp.id('ha')),'Ограниченная роль не может менять это ограничение');
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 perform pg_temp.fails(format('select public.role_set_station_only(%L,true)',owner_role),'Владельцу нельзя ограничить вход');
 perform pg_temp.fails(format('select public.role_set_station_only(%L,true)',gen_random_uuid()),'Роль не найдена');
 -- Право — по заведению роли: у директора va нет права на роли vb.
 perform pg_temp.fails(format('select public.role_set_station_only(%L,false)',pg_temp.id('hb')),'Нет права менять роли');
 -- Директор va с ограниченной ролью в vb не снимает ограничение роли vb (активное заведение — va).
 perform pg_temp.as_(pg_temp.id('uz'),gen_random_uuid());
 perform pg_temp.ok(public.get_active_venue_id()=pg_temp.id('va') and public.has_permission('people.manage_roles'),'uz fixture: director in va');
 perform pg_temp.fails(format('select public.role_set_station_only(%L,false)',pg_temp.id('hb')),'Ограниченная роль не может менять это ограничение');
 -- И не меняет роль ограниченного коллеги в vb (заведение строки, не активное).
 perform pg_temp.fails(format('update public.user_venue_roles set role_id=%L where user_id=%L and venue_id=%L',pg_temp.id('hk'),pg_temp.id('uh'),pg_temp.id('vb')),
  'Ограниченная роль не может менять роли с ограничением по станции');
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 perform pg_temp.fails(format('update public.roles set station_only=true where id=%L',owner_role),'Владельцу нельзя ограничить вход');
 -- Без права — отказ.
 perform pg_temp.as_(pg_temp.id('uk'),gen_random_uuid());
 perform pg_temp.fails(format('select public.role_set_station_only(%L,true)',pg_temp.id('hk')),'Нет права менять роли');
 -- Директор меняет; в журнал — одна строка role.station_only_changed.
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 perform public.role_set_station_only(pg_temp.id('hk'),true);
 perform pg_temp.ok((select station_only from public.roles where id=pg_temp.id('hk')),'director could not restrict');
 select count(*) into n from public.audit_logs where action_code='role.station_only_changed' and entity_id=pg_temp.id('hk') and user_id=pg_temp.id('ud')
  and details->>'station_only'='true';
 perform pg_temp.ok(n=1,'audit row for station_only change: '||n);
 perform public.role_set_station_only(pg_temp.id('hk'),true);
 select count(*) into n from public.audit_logs where action_code='role.station_only_changed' and entity_id=pg_temp.id('hk');
 perform pg_temp.ok(n=1,'no-op change wrote audit: '||n);
 perform public.role_set_station_only(pg_temp.id('hk'),false);
 perform pg_temp.ok(not(select station_only from public.roles where id=pg_temp.id('hk')),'director could not unrestrict');
 perform pg_temp.ok(not has_column_privilege('authenticated','public.roles','station_only','UPDATE'),'authenticated can update roles.station_only');
 perform pg_temp.ok(not has_column_privilege('anon','public.roles','station_only','UPDATE'),'anon can update roles.station_only');
 perform pg_temp.ok(has_column_privilege('authenticated','public.roles','name','UPDATE'),'authenticated lost update on roles.name');
 raise notice 'PASS: restricted_cannot_unrestrict';
end $$;

-- restricted_cannot_change_restricted_roles
do $$begin
 perform pg_temp.grant_perm(pg_temp.id('ha'),c)from unnest(array['people.edit_staff','people.invite_staff'])c;
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.fails(format('update public.user_venue_roles set role_id=%L where user_id=%L and venue_id=%L',pg_temp.id('hk'),pg_temp.id('uh'),pg_temp.id('va')),
  'Ограниченная роль не может менять роли с ограничением по станции');
 perform pg_temp.fails(format('update public.user_venue_roles set role_id=%L where user_id=%L',pg_temp.id('hk'),pg_temp.id('uh2')),
  'Ограниченная роль не может менять роли с ограничением по станции');
 perform pg_temp.fails(format('update public.user_venue_roles set role_id=%L where user_id=%L',pg_temp.id('ha'),pg_temp.id('uk')),
  'Ограниченная роль не может менять роли с ограничением по станции');
 perform pg_temp.fails(format('insert into public.user_venue_roles(user_id,venue_id,role_id)values(%L,%L,%L)',pg_temp.id('ud'),pg_temp.id('vb'),pg_temp.id('hb')),
  'Ограниченная роль не может менять роли с ограничением по станции');
 -- Со станции — так же.
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.fails(format('update public.user_venue_roles set role_id=%L where user_id=%L',pg_temp.id('ha'),pg_temp.id('uk')),
  'Ограниченная роль не может менять роли с ограничением по станции');
 -- Директор и сервер (без пользователя) — могут.
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 update public.user_venue_roles set role_id=pg_temp.id('ha') where user_id=pg_temp.id('uk');
 perform set_config('request.jwt.claim.sub','',true);perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 perform set_config('app.ctx_ready','0',true);
 update public.user_venue_roles set role_id=pg_temp.id('hk') where user_id=pg_temp.id('uk');
 raise notice 'PASS: restricted_cannot_change_restricted_roles';
end $$;

-- Правило одно: ws_perm по каждому коду совпадает со списком list_my_permissions (без кэша).
do $$
declare x record;l text[];bad text;begin
 for x in select * from(values('uh','s'),('uh',null),('uk','s2'),('uk',null),('ud',null),('ud','s3'),('o',null),('uz',null))t(u,s) loop
  perform pg_temp.as_(pg_temp.id(x.u),coalesce(pg_temp.id(x.s),gen_random_uuid()));
  l:=public.list_my_permissions();
  select string_agg(p.code,',') into bad from public.permissions p
   where private.ws_perm(auth.uid(),public.get_active_venue_id(),p.code)<>(p.code=any(l))
      or public.has_permission(p.code)<>(p.code=any(l));
  if bad is not null then raise exception 'FAIL: ws_perm/list mismatch for % %: %',x.u,x.s,bad;end if;
 end loop;
 raise notice 'PASS: ws_perm matches list_my_permissions';
end $$;

-- pre_request_cache_matches
do $$
declare x record;p1 text[];p2 text[];v1 uuid;v2 uuid;a1 uuid;a2 uuid;h1 boolean[];h2 boolean[];c1 text;c2 text;
 codes text[]:=array['crm.view_reservations','crm.view_guests','schedule.view_all','org.view_audit','people.manage_roles'];begin
 update public.profiles set active_venue_id=pg_temp.id('vb') where id=pg_temp.id('uh');
 for x in select * from(values('uh','s'),('uh',null),('uk','s2'),('uk',null),('ud',null))t(u,s) loop
  perform pg_temp.as_(pg_temp.id(x.u),coalesce(pg_temp.id(x.s),gen_random_uuid()));
  p1:=public.list_my_permissions();v1:=public.get_active_venue_id();a1:=public.get_active_account_id();
  select array_agg(public.has_permission(c) order by c) into h1 from unnest(codes)c;c1:=(private.ws_context())::text;
  perform private.pgrst_pre_request();
  perform pg_temp.ok(current_setting('app.ctx_ready',true)='1','pre-request did not arm the cache');
  p2:=public.list_my_permissions();v2:=public.get_active_venue_id();a2:=public.get_active_account_id();
  select array_agg(public.has_permission(c) order by c) into h2 from unnest(codes)c;c2:=(private.ws_context())::text;
  if p1 is distinct from p2 or v1 is distinct from v2 or a1 is distinct from a2 or h1 is distinct from h2 or c1 is distinct from c2 then
   raise exception 'FAIL: cache differs for % %: % % % % / % % % % / % %',x.u,x.s,v1,a1,h1,p1,v2,a2,h2,p2,c1,c2;end if;
 end loop;
 raise notice 'PASS: pre_request_cache_matches';
end $$;
-- audit_restricted_other_venue: ограничение журнала — по заведению строки. uz ограничен в vb и
-- неограничен в va с org.view_audit; активное заведение va — события crm.* заведения vb не видны,
-- события crm.* заведения va видны.
do $$begin
 perform pg_temp.grant_perm(pg_temp.id('dr'),'org.view_audit');
 update public.profiles set active_venue_id=pg_temp.id('va') where id=pg_temp.id('uz');
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,details)
  values(pg_temp.id('a'),pg_temp.id('vb'),pg_temp.id('o'),'crm.qa.other_venue_probe','qa','{}');
 perform pg_temp.as_(pg_temp.id('uz'),gen_random_uuid());
 perform pg_temp.ok(public.get_active_venue_id()=pg_temp.id('va') and public.has_permission('org.view_audit'),'uz: active va with org.view_audit');
end $$;
set local role authenticated;
do $$begin
 if exists(select 1 from public.audit_logs where action_code='crm.qa.other_venue_probe') then
  raise exception 'FAIL: crm audit of restricted venue visible from another venue';end if;
 if not exists(select 1 from public.audit_logs where action_code='crm.qa.station_probe') then
  raise exception 'FAIL: crm audit of unrestricted venue hidden';end if;
 raise notice 'PASS: audit_restricted_other_venue';
end $$;
reset role;
rollback;
