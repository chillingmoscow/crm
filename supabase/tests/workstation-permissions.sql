-- Права на рабочей станции (миграция 455): доступ к станции и набор станции. Всё откатывается.
-- docker exec -i supabase_db_crm psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/workstation-permissions.sql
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
-- Вызов не падает отказом pat (другие ошибки допустимы: проверяем только допуск); всё,
-- что он сделал, откатывается.
create function pg_temp.not_refused(q text,pat text) returns void language plpgsql as $f$
begin execute q;raise exception 'qa_rollback';
exception when others then
 if sqlerrm like '%'||pat||'%' then raise exception 'Refused "%" from %',sqlerrm,q;end if;
end $f$;
create function pg_temp.ok(ok boolean,what text) returns void language plpgsql as $f$
begin if ok is distinct from true then raise exception 'FAIL: %',what;end if;end $f$;
create function pg_temp.id(k text) returns uuid language sql as $f$ select current_setting('test.'||k)::uuid $f$;
create function pg_temp.grant_perm(r uuid,code text) returns void language sql as $f$
 insert into public.role_permissions(role_id,permission_id,granted)select r,id,true from public.permissions where permissions.code=$2
 on conflict(role_id,permission_id)do update set granted=true;
$f$;
-- Набор станции (455 + 463 + 497) и коды, которые проверяем.
create function pg_temp.set_codes() returns text[] language sql as $f$
 select array['crm.cancel_reservation','crm.delete_reservations','crm.manage_guests','crm.manage_reservations','crm.view_guest_details',
  'crm.view_guests','crm.view_loyalty','crm.view_reservations','kb.comment_pages','kb.view_pages','payroll.hand_out','schedule.review',
  'stock.create_acts','stock.create_cooking','stock.create_processing','stock.create_supplies']
$f$;
-- Коды crm.* из набора станции (455).
create function pg_temp.crm_codes() returns text[] language sql as $f$
 select array(select c from unnest(pg_temp.set_codes())c where c like 'crm.%' order by c)
$f$;
-- Коды, для которых has_permission = true в текущей сессии.
create function pg_temp.granted() returns text[] language sql as $f$
 select coalesce(array_agg(code order by code),'{}') from public.permissions where public.has_permission(code)
$f$;

-- Реестр: набор станции ровно из 15 кодов, право доступа выдано системной роли владельца.
do $$begin
 perform pg_temp.ok((select array_agg(code order by code) from public.permissions where station_only)=pg_temp.set_codes(),
  'station set: '||(select array_agg(code order by code) from public.permissions where station_only)::text);
 perform pg_temp.ok(exists(select 1 from public.permissions where code='workstation.access' and module='workstation'
  and description='Доступ к рабочей станции заведения' and not station_only),'workstation.access in registry');
 perform pg_temp.ok(not exists(select 1 from public.roles r where r.code='owner' and not exists(select 1 from public.role_permissions rp
  join public.permissions p on p.id=rp.permission_id and p.code='workstation.access' where rp.role_id=r.id and rp.granted)),'owner roles lack workstation.access');
 perform pg_temp.ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='roles' and column_name='station_only'),'roles.station_only still exists');
 perform pg_temp.ok(to_regprocedure('public.role_set_station_only(uuid,boolean)') is null,'role_set_station_only still exists');
 perform pg_temp.ok(to_regprocedure('private.ws_role_restricted(uuid,uuid)') is null and to_regprocedure('private.ws_restricted_venues()') is null,'restricted-role helpers still exist');
 perform pg_temp.ok(not exists(select 1 from pg_policies where policyname='audit_logs_crm_station'),'audit_logs_crm_station still exists');
 perform pg_temp.ok(not exists(select 1 from pg_trigger where tgname in('uvr_station_role_guard','roles_station_only_guard')),'station role triggers still exist');
 perform pg_temp.ok(has_table_privilege('authenticated','public.roles','update'),'authenticated lost update on roles');
 -- Владелец проверяется только через is_account_owner, кроме оставленных политик accounts.
 perform pg_temp.ok(not exists(select 1 from pg_policies where schemaname='public' and (qual like '%owner_id%' or with_check like '%owner_id%')
  and policyname not in('accounts_select','accounts_update_owner','accounts_insert_owner')),'policy with direct owner_id: '||
  coalesce((select string_agg(policyname,', ') from pg_policies where schemaname='public' and (qual like '%owner_id%' or with_check like '%owner_id%')
   and policyname not in('accounts_select','accounts_update_owner','accounts_insert_owner')),''));
 perform pg_temp.ok(exists(select 1 from pg_policies where policyname='accounts_insert_not_station' and permissive='RESTRICTIVE'),'accounts_insert_not_station missing');
 perform pg_temp.ok(not has_function_privilege('authenticated','private.ws_has_access(uuid,uuid,date)','execute')
  and not has_function_privilege('anon','private.ws_has_access(uuid,uuid,date)','execute'),'ws_has_access callable from outside');
 raise notice 'PASS: registry';
end $$;

-- Фикстура: аккаунт seed-владельца, заведения va (seed) и vb (новое); роли; пользователи.
--   hostess  — доступ к станции, без crm.*, с schedule.view_all;
--   director — все crm.*, org.manage_venues, без доступа к станции;
--   hookah   — без crm.* и без доступа (доступ — только сменой в роли hostess).
do $$
declare o uuid;a uuid;va uuid;vb uuid;ha uuid;hb uuid;hk uuid;dr uuid;uh uuid:=gen_random_uuid();uk uuid:=gen_random_uuid();
 ud uuid:=gen_random_uuid();begin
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
 perform pg_temp.grant_perm(r,c)from unnest(array[ha,hb])r,unnest(array['workstation.access','schedule.view_all'])c;
 perform pg_temp.grant_perm(hk,'schedule.view_all');
 perform pg_temp.grant_perm(dr,c)from unnest(array['crm.view_reservations','crm.manage_reservations','crm.cancel_reservation',
  'crm.delete_reservations','crm.view_guests','crm.view_guest_details','crm.manage_guests','crm.view_loyalty','crm.manage_loyalty','crm.adjust_loyalty_balance',
  'org.manage_venues','schedule.view_all'])c;
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  select u,'authenticated','authenticated','ws-'||u||'@qa.invalid','{}','{}',now(),now()from unnest(array[uh,uk,ud])u;
 insert into public.profiles(id,first_name,active_venue_id)select u,'QA',va from unnest(array[uh,uk,ud])u
  on conflict(id)do update set active_venue_id=excluded.active_venue_id;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(uh,va,ha,'active'),(uh,vb,hb,'active'),
  (uk,va,hk,'active'),(ud,va,dr,'active');
 update public.profiles set active_venue_id=va where id=o;
 perform set_config('test.'||k,v::text,true)from(values('o',o),('a',a),('va',va),('vb',vb),('ha',ha),('hb',hb),('hk',hk),('dr',dr),
  ('uh',uh),('uk',uk),('ud',ud))x(k,v);
end $$;

-- Станция заведения va и её сессии: s — хостес, s2 — кальянщик, s3 — директор, s4 — владелец.
do $$
declare w uuid;s uuid:=gen_random_uuid();s2 uuid:=gen_random_uuid();s3 uuid:=gen_random_uuid();s4 uuid:=gen_random_uuid();d date;begin
 d:=private.crm_venue_today(pg_temp.id('va'));
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at)
  values(pg_temp.id('a'),pg_temp.id('va'),'QA стойка',pg_temp.id('o'),now())returning id into w;
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)values
  (s,pg_temp.id('a'),pg_temp.id('va'),w,pg_temp.id('uh'),d),
  (s2,pg_temp.id('a'),pg_temp.id('va'),w,pg_temp.id('uk'),d),
  (s3,pg_temp.id('a'),pg_temp.id('va'),w,pg_temp.id('ud'),d),
  (s4,pg_temp.id('a'),pg_temp.id('va'),w,pg_temp.id('o'),d);
 perform set_config('test.'||k,v::text,true)from(values('w',w),('s',s),('s2',s2),('s3',s3),('s4',s4))x(k,v);
 -- Подключение интеграции аккаунта (только владельцу, политики *_owner_*).
 insert into public.integration_connections(account_id,provider,login,password_encrypted,password_iv,password_tag,created_by)
  values(pg_temp.id('a'),'qa_ws_probe','qa','x','x','x',pg_temp.id('o'));
 -- Уведомление о госте для хостес.
 insert into public.notifications(user_id,venue_id,type,category,title)values(pg_temp.id('uh'),pg_temp.id('va'),'crm.guest.birthday','crm','QA день рождения');
 -- Уведомление о расхождении кассы для владельца.
 insert into public.notifications(user_id,venue_id,type,category,title)values(pg_temp.id('o'),pg_temp.id('va'),'finance.cash_discrepancy','finance','QA касса');
end $$;

-- access_without_crm: хостес без crm.* с доступом к станции.
do $$
declare c text;begin
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.ok((private.ws_context()).station is null,'off station: ws_context station');
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'hostess off station: crm.view_reservations');
 perform pg_temp.ok(not exists(select 1 from unnest(public.list_my_permissions())x where x like 'crm.%'),'hostess off station: list has crm.*');
 perform pg_temp.ok(public.has_permission('schedule.view_all'),'hostess off station lost schedule.view_all');
 perform pg_temp.ok(public.has_permission('workstation.access'),'hostess off station lost workstation.access');
 perform pg_temp.ok(not public.has_venue_permission(pg_temp.id('va'),'crm.view_guests'),'hostess off station: has_venue_permission crm');
 perform pg_temp.ok(not public.crm_guest_notification_visible(pg_temp.id('va')),'hostess off station: guest notification visible');
 perform pg_temp.ok(private.crm_guest_recipient(pg_temp.id('va'),pg_temp.id('uh')),'hostess with station access is not a guest-notification recipient');
 perform pg_temp.ok(private.crm_hall_device_allowed(pg_temp.id('va')),'crm_hall_device_allowed must be true');
 perform pg_temp.fails(format('select public.crm_hall_day(%L,null)',pg_temp.id('va')),'Только с рабочей станции заведения');
 perform pg_temp.fails(format('select private.crm_guest_access(%L,array[%L])',pg_temp.id('va'),'crm.view_guests'),'Только с рабочей станции заведения');
 -- Право вне набора станции — обычное «нет права», не «только со станции».
 perform pg_temp.fails(format('select private.crm_guest_access(%L,array[%L])',pg_temp.id('va'),'crm.manage_loyalty'),'Нет доступа к гостям');
 perform pg_temp.fails(format('select private.crm_guest_people_access(%L,true)',pg_temp.id('va')),'Только с рабочей станции заведения');
 perform pg_temp.fails(format('select public.crm_guest_friends(%L,gen_random_uuid())',pg_temp.id('va')),'Только с рабочей станции заведения');
 raise notice 'PASS: access_without_crm (off station, functions)';

 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.ok((private.ws_context()).station=pg_temp.id('w'),'on station: ws_context station');
 foreach c in array pg_temp.set_codes() loop
  perform pg_temp.ok(public.has_permission(c),'hostess on station: '||c);
 end loop;
 perform pg_temp.ok(pg_temp.granted()=pg_temp.set_codes(),'hostess on station has exactly the set: '||pg_temp.granted()::text);
 perform pg_temp.ok(public.list_my_permissions()=pg_temp.set_codes(),'hostess on station list: '||public.list_my_permissions()::text);
 perform pg_temp.ok(not public.has_permission('crm.manage_loyalty'),'hostess on station: crm.manage_loyalty');
 perform pg_temp.ok(not public.has_permission('schedule.view_all'),'hostess on station: schedule.view_all');
 perform pg_temp.ok(not public.has_permission('workstation.access'),'hostess on station: workstation.access');
 perform pg_temp.ok(public.has_venue_permission(pg_temp.id('va'),'crm.view_guests'),'hostess on station: has_venue_permission');
 perform pg_temp.ok(public.crm_guest_notification_visible(pg_temp.id('va')),'hostess on station: guest notification hidden');
 perform pg_temp.ok(not public.crm_guest_notification_visible(pg_temp.id('vb')),'hostess on station va: guest notification of vb visible');
 perform public.crm_hall_day(pg_temp.id('va'),null);
 perform private.crm_guest_access(pg_temp.id('va'),array['crm.view_guests']);
 perform private.crm_guest_people_access(pg_temp.id('va'),true);
 raise notice 'PASS: access_without_crm (on station, functions)';
end $$;
do $$begin perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());end $$;
set local role authenticated;
do $$begin
 if (select count(*) from public.notifications where type like 'crm.guest.%')<>0 then raise exception 'FAIL: hostess off station reads guest notifications';end if;
 raise notice 'PASS: access_without_crm (off station, RLS)';
end $$;
reset role;
do $$begin perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));end $$;
set local role authenticated;
do $$begin
 if (select count(*) from public.notifications where type like 'crm.guest.%')<>1 then raise exception 'FAIL: hostess on station: guest notification hidden';end if;
 raise notice 'PASS: access_without_crm (on station, RLS)';
end $$;
reset role;

-- director_everywhere: директор с crm.* без доступа к станции.
do $$
declare c text;begin
 perform pg_temp.as_(pg_temp.id('ud'),gen_random_uuid());
 foreach c in array pg_temp.crm_codes()||array['crm.manage_loyalty','crm.adjust_loyalty_balance','org.manage_venues'] loop
  perform pg_temp.ok(public.has_permission(c),'director off station: '||c);
 end loop;
 perform pg_temp.ok(public.crm_guest_notification_visible(pg_temp.id('va')),'director off station: guest notification');
 perform public.crm_hall_day(pg_temp.id('va'),null);
 -- Сессия станции у директора (вход ему закрыт; эмулируем строку сессии): прав нет никаких.
 perform pg_temp.as_(pg_temp.id('ud'),pg_temp.id('s3'));
 perform pg_temp.ok(pg_temp.granted()='{}','director on station has permissions: '||pg_temp.granted()::text);
 perform pg_temp.ok(public.list_my_permissions()='{}','director on station list: '||public.list_my_permissions()::text);
 perform pg_temp.ok(not public.has_venue_permission(pg_temp.id('va'),'org.manage_venues'),'director on station: has_venue_permission');
 perform pg_temp.ok(not public.crm_guest_notification_visible(pg_temp.id('va')),'director on station: guest notification');
 -- На станции «только со станции» не подсказка: отказ — обычное «нет права».
 perform pg_temp.fails(format('select public.crm_hall_day(%L,null)',pg_temp.id('va')),'Нет доступа к залу');
 perform pg_temp.fails(format('select private.crm_guest_access(%L,array[%L])',pg_temp.id('va'),'crm.view_guests'),'Нет доступа к гостям');
 perform pg_temp.fails(format('select private.crm_guest_people_access(%L,false)',pg_temp.id('va')),'Нет доступа к гостям');
 perform pg_temp.fails(format('select public.crm_reservation_command(%L,%L,null,null,gen_random_uuid(),%L)',pg_temp.id('va'),'create','{}'),'Нет права менять резервы');
 raise notice 'PASS: director_everywhere';
end $$;

-- owner_on_station: владелец аккаунта (системная роль, все права) в сессии станции.
do $$
declare c text;bad text;begin
 perform pg_temp.as_(pg_temp.id('o'),gen_random_uuid());
 select string_agg(code,',') into bad from public.permissions where not public.has_permission(code);
 perform pg_temp.ok(bad is null,'owner off station lacks: '||coalesce(bad,''));
 perform pg_temp.ok(public.is_account_owner(pg_temp.id('a')),'owner off station: is_account_owner');
 perform pg_temp.ok(public.has_venue_permission(pg_temp.id('vb'),'org.manage_venues'),'owner off station: has_venue_permission in vb');
 perform pg_temp.ok(public.crm_guest_notification_visible(pg_temp.id('vb')),'owner off station: guest notification of vb');
 update public.venues set archived_at=now() where id=pg_temp.id('vb');
 perform pg_temp.ok(not public.crm_guest_notification_visible(pg_temp.id('vb')),'owner off station: guest notification of archived vb');
 update public.venues set archived_at=null where id=pg_temp.id('vb');
 -- Допуски мимо has_permission вне станции работают.
 perform pg_temp.ok(private.candidate_venue_permission(pg_temp.id('o'),pg_temp.id('va'),'people.edit_staff'),'owner off station: candidate_venue_permission');
 perform pg_temp.ok(public.can_post_inventory_deduction(pg_temp.id('va')),'owner off station: can_post_inventory_deduction');
 perform pg_temp.ok(public.cash_control_notification_visible(pg_temp.id('va')),'owner off station: cash notification');
 perform pg_temp.not_refused(format('select public.staff_begin_termination(%L,%L,null)',
  (select id from public.user_venue_roles where user_id=pg_temp.id('uk') and venue_id=pg_temp.id('va')),'QA'),'Нет права увольнять сотрудника');

 perform pg_temp.as_(pg_temp.id('o'),pg_temp.id('s4'));
 perform pg_temp.ok(pg_temp.granted()=pg_temp.set_codes(),'owner on station: exactly the set: '||pg_temp.granted()::text);
 perform pg_temp.ok(public.list_my_permissions()=pg_temp.set_codes(),'owner on station list: '||public.list_my_permissions()::text);
 perform pg_temp.ok(not public.has_permission('org.manage_venues'),'owner on station: org.manage_venues');
 perform pg_temp.ok(not exists(select 1 from public.permissions where (code like 'finance.%' or code like 'people.%') and public.has_permission(code)),'owner on station: finance/people');
 perform pg_temp.ok(not public.is_account_owner(pg_temp.id('a')),'owner on station: is_account_owner');
 perform pg_temp.ok(not public.has_venue_permission(pg_temp.id('va'),'org.manage_venues'),'owner on station: has_venue_permission va');
 perform pg_temp.ok(not public.has_venue_permission(pg_temp.id('vb'),'crm.view_guests'),'owner on station: has_venue_permission vb');
 perform pg_temp.ok(public.crm_guest_notification_visible(pg_temp.id('va')),'owner on station: guest notification va');
 perform pg_temp.ok(not public.crm_guest_notification_visible(pg_temp.id('vb')),'owner on station: guest notification vb');
 -- Обходы через is_account_owner закрыты: исключения из правил гостя (441).
 perform pg_temp.fails(format('select private.crm_validate_guest_patch(%L::jsonb,%L,%L)','{"benefits":["x"]}',pg_temp.id('a'),pg_temp.id('va')),
  'Исключения из правил меняет только владелец');
 perform pg_temp.ok(public.is_station_session(),'owner on station: is_station_session');
 -- Допуски мимо has_permission (владелец по owner_id, права роли напрямую) на станции закрыты.
 perform pg_temp.ok(not private.candidate_venue_permission(pg_temp.id('o'),pg_temp.id('va'),'people.edit_staff'),'owner on station: candidate_venue_permission');
 perform pg_temp.fails(format('select public.staff_begin_termination(%L,%L,null)',
  (select id from public.user_venue_roles where user_id=pg_temp.id('uk') and venue_id=pg_temp.id('va')),'QA'),'Нет права увольнять сотрудника');
 perform pg_temp.ok(not public.can_post_inventory_deduction(pg_temp.id('va')),'owner on station: can_post_inventory_deduction');
 perform pg_temp.ok(not public.cash_control_notification_visible(pg_temp.id('va')),'owner on station: cash notification');
 -- Аккаунт и заведение со станции не заводятся и мимо политик.
 perform pg_temp.fails('select public.complete_owner_onboarding(''QA'',null,''QA'',''restaurant'',null,null,''RUB'',''Europe/Moscow'',''{}''::jsonb)','Со станции это недоступно');
 perform pg_temp.fails(format('insert into public.venues(account_id,name,type) values(%L,''QA ws venue'',''restaurant'')',pg_temp.id('a')),'Со станции это недоступно');
 raise notice 'PASS: owner_on_station (functions)';
end $$;
-- Прямые запросы владельца: политики с проверкой владельца закрыты на станции.
do $$begin perform pg_temp.as_(pg_temp.id('o'),gen_random_uuid());end $$;
set local role authenticated;
do $$declare n integer;begin
 if (select count(*) from public.integration_connections where provider='qa_ws_probe')<>1 then raise exception 'FAIL: owner off station: integration hidden';end if;
 if public.is_station_session() then raise exception 'FAIL: off station: is_station_session';end if;
 if (select count(*) from public.notifications where type='finance.cash_discrepancy' and title='QA касса')<>1 then raise exception 'FAIL: owner off station: cash notification hidden';end if;
 raise notice 'PASS: owner_on_station (off station, RLS)';
end $$;
reset role;
do $$begin perform pg_temp.as_(pg_temp.id('o'),pg_temp.id('s4'));end $$;
set local role authenticated;
do $$declare n integer;begin
 if (select count(*) from public.integration_connections)<>0 then raise exception 'FAIL: owner on station reads integration_connections';end if;
 update public.integration_connections set login='hacked' where provider='qa_ws_probe';
 get diagnostics n=row_count;
 if n<>0 then raise exception 'FAIL: owner on station updated integration_connections: %',n;end if;
 perform pg_temp.fails('insert into public.accounts(name,owner_id) values(''QA ws'',auth.uid())','Со станции это недоступно');
 if (select count(*) from public.notifications where type='finance.cash_discrepancy')<>0 then raise exception 'FAIL: owner on station reads cash notifications';end if;
 raise notice 'PASS: owner_on_station (on station, RLS)';
end $$;
reset role;
do $$begin
 perform pg_temp.ok((select login from public.integration_connections where provider='qa_ws_probe')='qa','integration changed from station');
end $$;

-- own_permissions (454): «Видит свою зарплату» и «Видит свои допродажи» не в наборе станции —
-- на станции не действуют ни у хостес, ни у владельца; допуски 454 мимо has_permission закрыты.
do $$
declare vc uuid;begin
 perform pg_temp.grant_perm(pg_temp.id('ha'),c)from unnest(array['payroll.view_own','sales.view_own_upsells'])c;
 perform pg_temp.as_(pg_temp.id('o'),gen_random_uuid());
 insert into public.venues(account_id,name,type)values(pg_temp.id('a'),'QA station C (no roles)','restaurant')returning id into vc;
 perform set_config('test.vc',vc::text,true);
 insert into public.notifications(user_id,venue_id,type,category,title)
  values(pg_temp.id('o'),pg_temp.id('va'),'staff.payroll_comment','staff','QA комментарий к зарплате');

 -- Вне станции «своё» действует.
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.ok(public.has_permission('payroll.view_own') and public.has_permission('sales.view_own_upsells'),'hostess off station: own permissions');
 perform pg_temp.not_refused('select * from public.sales_my_upsells(current_date)','Нет доступа к своим допродажам');
 perform pg_temp.as_(pg_temp.id('o'),gen_random_uuid());
 perform pg_temp.ok(public.has_permission('payroll.view_own') and public.has_permission('sales.view_own_upsells'),'owner off station: own permissions');
 perform pg_temp.ok(private.payroll_read(pg_temp.id('a'),pg_temp.id('va'),null),'owner off station: payroll_read');
 perform pg_temp.not_refused(format('select public.seed_default_venue_roles(%L)',vc),'Со станции это недоступно');

 -- На станции — нет.
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.ok(not public.has_permission('payroll.view_own') and not public.has_permission('sales.view_own_upsells'),'hostess on station: own permissions');
 perform pg_temp.ok(pg_temp.granted()=pg_temp.set_codes(),'hostess on station: exactly the set: '||pg_temp.granted()::text);
 perform pg_temp.fails('select * from public.sales_my_upsells(current_date)','Нет доступа к своим допродажам');
 perform pg_temp.ok(private.payroll_own_employee_ids()='{}'::uuid[],'hostess on station: payroll_own_employee_ids');
 perform pg_temp.ok(not private.payroll_read(pg_temp.id('a'),pg_temp.id('va'),gen_random_uuid()),'hostess on station: payroll_read');
 perform pg_temp.as_(pg_temp.id('o'),pg_temp.id('s4'));
 perform pg_temp.ok(not public.has_permission('payroll.view_own') and not public.has_permission('sales.view_own_upsells'),'owner on station: own permissions');
 perform pg_temp.fails('select * from public.sales_my_upsells(current_date)','Нет доступа к своим допродажам');
 perform pg_temp.ok(private.payroll_own_employee_ids()='{}'::uuid[],'owner on station: payroll_own_employee_ids');
 perform pg_temp.ok(not private.payroll_read(pg_temp.id('a'),pg_temp.id('va'),null),'owner on station: payroll_read');
 perform pg_temp.fails(format('select public.seed_default_venue_roles(%L)',vc),'Со станции это недоступно');
 perform pg_temp.ok(not exists(select 1 from public.roles where venue_id=vc),'roles seeded from station');
 raise notice 'PASS: own_permissions (functions)';
end $$;
do $$begin perform pg_temp.as_(pg_temp.id('o'),gen_random_uuid());end $$;
set local role authenticated;
do $$begin
 if (select count(*) from public.notifications where type='staff.payroll_comment' and title='QA комментарий к зарплате')<>1 then
  raise exception 'FAIL: owner off station: payroll comment hidden';end if;
end $$;
reset role;
do $$begin perform pg_temp.as_(pg_temp.id('o'),pg_temp.id('s4'));end $$;
set local role authenticated;
do $$begin
 if (select count(*) from public.notifications where type='staff.payroll_comment')<>0 then
  raise exception 'FAIL: owner on station reads payroll comments';end if;
 raise notice 'PASS: own_permissions (RLS)';
end $$;
reset role;

-- shift_access: кальянщик без доступа, смена сегодня в роли хостес.
do $$
declare c record;d date:=private.crm_venue_today(pg_temp.id('va'));st timestamptz;sh uuid;k text;begin
 select * into c from private.crm_hall_clock(pg_temp.id('va'));
 st:=((d::timestamp+make_interval(hours=>c.day_start+2)) at time zone c.tz);
 -- Без смены: на станции ничего, вне станции — обычное «нет доступа».
 perform pg_temp.as_(pg_temp.id('uk'),pg_temp.id('s2'));
 perform pg_temp.ok(pg_temp.granted()='{}','hookah on station without shift: '||pg_temp.granted()::text);
 perform pg_temp.as_(pg_temp.id('uk'),gen_random_uuid());
 perform pg_temp.fails(format('select public.crm_hall_day(%L,null)',pg_temp.id('va')),'Нет доступа к залу');
 perform pg_temp.ok(not private.ws_has_access(pg_temp.id('uk'),pg_temp.id('va'),d),'hookah without shift has access');

 insert into public.schedule_shifts(venue_id,user_id,role_id,title,starts_at,ends_at,published)
  values(pg_temp.id('va'),pg_temp.id('uk'),pg_temp.id('ha'),'QA hostess shift',st,st+interval '6 hours',true)returning id into sh;
 perform pg_temp.ok(private.ws_has_access(pg_temp.id('uk'),pg_temp.id('va'),d),'hookah with shift lacks access');
 perform pg_temp.ok(not private.ws_has_access(pg_temp.id('uk'),pg_temp.id('va'),null),'shift counts without a business date');
 perform pg_temp.ok(not private.crm_guest_recipient(pg_temp.id('va'),pg_temp.id('uk')),'shift makes a guest-notification recipient');
 perform pg_temp.as_(pg_temp.id('uk'),pg_temp.id('s2'));
 foreach k in array pg_temp.set_codes() loop
  perform pg_temp.ok(public.has_permission(k),'hookah shift on station: '||k);
 end loop;
 perform pg_temp.ok(public.list_my_permissions()=pg_temp.set_codes(),'hookah shift on station list: '||public.list_my_permissions()::text);
 perform pg_temp.ok(not public.has_permission('schedule.view_all'),'hookah shift on station: own schedule.view_all');
 perform public.crm_hall_day(pg_temp.id('va'),null);
 perform pg_temp.as_(pg_temp.id('uk'),gen_random_uuid());
 perform pg_temp.ok(not exists(select 1 from public.permissions where code like 'crm.%' and public.has_permission(code)),'hookah shift off station: crm.*');
 perform pg_temp.ok(public.has_permission('schedule.view_all'),'hookah shift off station: own schedule.view_all');
 perform pg_temp.fails(format('select public.crm_hall_day(%L,null)',pg_temp.id('va')),'Только с рабочей станции заведения');
 -- Уволенный сотрудник со сменой сегодня — набора нет.
 update public.user_venue_roles set fired_at=now() where user_id=pg_temp.id('uk') and venue_id=pg_temp.id('va');
 perform pg_temp.as_(pg_temp.id('uk'),pg_temp.id('s2'));
 perform pg_temp.ok(pg_temp.granted()='{}','fired user with shift: '||pg_temp.granted()::text);
 update public.user_venue_roles set fired_at=null where user_id=pg_temp.id('uk') and venue_id=pg_temp.id('va');
 perform pg_temp.ok(public.has_permission('crm.view_reservations'),'unfired user with shift lost the set');
 -- Неопубликованная смена.
 update public.schedule_shifts set published=false where id=sh;
 perform pg_temp.as_(pg_temp.id('uk'),pg_temp.id('s2'));
 perform pg_temp.ok(pg_temp.granted()='{}','unpublished shift grants: '||pg_temp.granted()::text);
 -- Вчерашняя смена.
 update public.schedule_shifts set published=true,starts_at=st-interval '1 day',ends_at=st-interval '1 day'+interval '6 hours' where id=sh;
 perform pg_temp.ok(pg_temp.granted()='{}','yesterday shift grants: '||pg_temp.granted()::text);
 -- Смена, начатая в конце рабочего дня (после полуночи), — того же дня.
 update public.schedule_shifts set starts_at=st+interval '20 hours',ends_at=st+interval '21 hours' where id=sh;
 perform pg_temp.ok(public.has_permission('crm.view_reservations'),'late shift of the same business day');
 update public.schedule_shifts set starts_at=st+interval '22 hours',ends_at=st+interval '23 hours' where id=sh;
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'shift of the next business day');
 -- Смена в роли без доступа — не открывает.
 update public.schedule_shifts set starts_at=st,ends_at=st+interval '6 hours',role_id=pg_temp.id('hk') where id=sh;
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'shift in a role without access');
 delete from public.schedule_shifts where id=sh;
 raise notice 'PASS: shift_access';
end $$;

-- ws_venue_override
do $$begin
 update public.profiles set active_venue_id=pg_temp.id('vb') where id=pg_temp.id('uh');
 perform pg_temp.as_(pg_temp.id('uh'),gen_random_uuid());
 perform pg_temp.ok(public.get_active_venue_id()=pg_temp.id('vb'),'off station: profile venue');
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 perform pg_temp.ok(public.get_active_venue_id()=pg_temp.id('va'),'station venue overrides profile');
 perform pg_temp.ok(public.get_active_account_id()=pg_temp.id('a'),'station account');
 perform pg_temp.ok(public.has_permission('crm.view_reservations'),'station permission in station venue');
 -- В vb у хостес тоже есть доступ к станции, но сессия — станции va.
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
 -- Вход станции обычным не становится: никаких прав, заведение — станции.
 perform pg_temp.ok((private.ws_context()).station=pg_temp.id('w') and (private.ws_context()).business_date is null,'expired session: ws_context');
 perform pg_temp.ok(not public.has_permission('crm.view_reservations'),'expired session keeps station permission');
 perform pg_temp.ok(not public.has_permission('schedule.view_all'),'expired session works as an ordinary session');
 perform pg_temp.ok(public.list_my_permissions()='{}','expired session list: '||public.list_my_permissions()::text);
 perform pg_temp.ok(not public.has_venue_permission(pg_temp.id('va'),'schedule.view_all'),'expired session: has_venue_permission');
 perform pg_temp.ok(not public.crm_guest_notification_visible(pg_temp.id('va')),'expired session: guest notification');
 perform pg_temp.ok(public.get_active_venue_id()=pg_temp.id('va') and public.get_active_account_id()=pg_temp.id('a'),'expired session: active venue/account');
 perform pg_temp.ok(public.workstation_context() is null,'expired session: workstation_context');
 perform pg_temp.fails(format('select public.crm_hall_day(%L,null)',pg_temp.id('va')),'Нет доступа к залу');
 perform private.pgrst_pre_request();
 perform pg_temp.ok(current_setting('app.perms',true)=',,' and not public.has_permission('schedule.view_all'),'expired session (cache): '||current_setting('app.perms',true));
 perform pg_temp.as_(pg_temp.id('uh'),pg_temp.id('s'));
 -- Владелец с закрытым входом станции — не владелец и без прав.
 update private.workstation_sessions set closed_at=now(),close_reason='manual' where session_id=pg_temp.id('s4');
 perform pg_temp.as_(pg_temp.id('o'),pg_temp.id('s4'));
 perform pg_temp.ok(not public.is_account_owner(pg_temp.id('a')),'closed owner session: is_account_owner');
 perform pg_temp.ok(pg_temp.granted()='{}','closed owner session: '||pg_temp.granted()::text);
 perform pg_temp.ok(not public.has_venue_permission(pg_temp.id('vb'),'org.manage_venues'),'closed owner session: has_venue_permission');
 perform pg_temp.ok(not private.candidate_venue_permission(pg_temp.id('o'),pg_temp.id('va'),'people.edit_staff'),'closed owner session: candidate_venue_permission');
 update private.workstation_sessions set closed_at=null,close_reason=null where session_id=pg_temp.id('s4');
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
 perform pg_temp.ok((private.ws_context()).business_date is null,'archived venue keeps station session');
 perform pg_temp.ok(not public.has_permission('schedule.view_all'),'archived venue: ordinary rights in station session');
 update public.venues set archived_at=null where id=pg_temp.id('va');
 -- Доступ сняли с роли — набор пропадает сразу.
 delete from public.role_permissions where role_id=pg_temp.id('ha') and permission_id=(select id from public.permissions where code='workstation.access');
 perform pg_temp.ok(pg_temp.granted()='{}','access removed from role, set remains: '||pg_temp.granted()::text);
 perform pg_temp.grant_perm(pg_temp.id('ha'),'workstation.access');
 perform pg_temp.ok(public.has_permission('crm.view_reservations'),'access restored, set missing');
 -- Уволенному доступ по своей должности не действует.
 update public.user_venue_roles set fired_at=now() where user_id=pg_temp.id('uh') and venue_id=pg_temp.id('va');
 perform pg_temp.ok(not private.ws_has_access(pg_temp.id('uh'),pg_temp.id('va'),private.crm_venue_today(pg_temp.id('va'))),'fired hostess keeps access by role');
 perform pg_temp.ok(pg_temp.granted()='{}','fired hostess on station: '||pg_temp.granted()::text);
 perform pg_temp.ok(not private.crm_guest_recipient(pg_temp.id('va'),pg_temp.id('uh')),'fired hostess is a guest-notification recipient');
 update public.user_venue_roles set fired_at=null where user_id=pg_temp.id('uh') and venue_id=pg_temp.id('va');
 perform pg_temp.ok(public.has_permission('crm.view_reservations'),'unfired hostess lost the set');
 raise notice 'PASS: ws_closed_or_revoked';
end $$;

-- Правило одно: ws_perm по каждому коду совпадает со списком list_my_permissions (без кэша).
do $$
declare x record;l text[];bad text;begin
 for x in select * from(values('uh','s'),('uh',null),('uk','s2'),('uk',null),('ud',null),('ud','s3'),('o','s4'),('o',null))t(u,s) loop
  perform pg_temp.as_(pg_temp.id(x.u),coalesce(pg_temp.id(x.s),gen_random_uuid()));
  l:=public.list_my_permissions();
  select string_agg(p.code,',') into bad from public.permissions p
   where private.ws_perm(auth.uid(),public.get_active_venue_id(),p.code)<>(p.code=any(l))
      or public.has_permission(p.code)<>(p.code=any(l))
      or public.has_venue_permission(public.get_active_venue_id(),p.code)<>(p.code=any(l) or (x.s is null and x.u='o'));
  if bad is not null then raise exception 'FAIL: ws_perm/list mismatch for % %: %',x.u,x.s,bad;end if;
 end loop;
 raise notice 'PASS: ws_perm matches list_my_permissions';
end $$;

-- pre_request_cache_matches
do $$
declare x record;p1 text[];p2 text[];v1 uuid;v2 uuid;a1 uuid;a2 uuid;h1 boolean[];h2 boolean[];c1 text;c2 text;
 codes text[]:=array['crm.view_reservations','crm.view_guests','crm.manage_loyalty','schedule.view_all','org.manage_venues','workstation.access'];begin
 update public.profiles set active_venue_id=pg_temp.id('vb') where id=pg_temp.id('uh');
 for x in select * from(values('uh','s'),('uh',null),('uk','s2'),('uk',null),('ud',null),('ud','s3'),('o','s4'),('o',null))t(u,s) loop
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
 -- is_account_owner в сессии станции с кэшем — тоже нет.
 perform pg_temp.as_(pg_temp.id('o'),pg_temp.id('s4'));
 perform private.pgrst_pre_request();
 perform pg_temp.ok(not public.is_account_owner(pg_temp.id('a')),'owner on station (cache): is_account_owner');
 raise notice 'PASS: pre_request_cache_matches';
end $$;
rollback;
