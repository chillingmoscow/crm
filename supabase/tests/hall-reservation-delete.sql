-- Удаление резерва (миграции 484, 497) с обязательной причиной: строк резерва и столов не остаётся, в
-- статистике гостя визита нет, заметки к резерву удалены, гость, созданный резервом и
-- без других данных, удаляется по выбору; в журнале — одна строка crm.reservation.deleted.
-- Всё откатывается. psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/hall-reservation-delete.sql
begin;
create function pg_temp.as_user(u text,session uuid default null) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),
  set_config('request.jwt.claims',case when session is null then '' else jsonb_build_object('sub',u,'session_id',session,'role','authenticated')::text end,true),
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
create function pg_temp.at(d date,hm text) returns timestamptz language sql as $f$
 select ((d::text||' '||hm)::timestamp at time zone 'Europe/Moscow');
$f$;
create function pg_temp.tbl(code text) returns uuid language sql as $f$
 select id from public.venue_tables where venue_id=current_setting('test.va')::uuid and code=$1 and archived_at is null;
$f$;
create function pg_temp.cmd(act text,rid uuid,input jsonb) returns jsonb language plpgsql as $f$
declare rev integer:=0;begin
 if rid is not null then select revision into rev from public.reservations where id=rid;end if;
 return public.crm_reservation_command(current_setting('test.va')::uuid,act,rid,rev,gen_random_uuid(),input);
end $f$;
create function pg_temp.book(name text,hm text,tables jsonb) returns uuid language sql as $f$
 select (pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('name',name),
  'startsAt',pg_temp.at(current_setting('test.d')::date,hm),'durationMin',120,'partySize',4,'tableIds',tables,'channel','call'))->>'id')::uuid;
$f$;
create function pg_temp.del(rid uuid,with_guest boolean default false,rev integer default null,reason text default 'QA причина') returns jsonb language sql as $f$
 select public.crm_reservation_delete(current_setting('test.va')::uuid,rid,coalesce(rev,(select revision from public.reservations where id=rid)),with_guest,reason);
$f$;
create function pg_temp.preview(rid uuid) returns jsonb language sql as $f$
 select public.crm_reservation_delete_preview(current_setting('test.va')::uuid,rid);
$f$;
create function pg_temp.guest_of(rid uuid) returns uuid language sql as $f$ select guest_id from public.reservations where id=rid $f$;
create function pg_temp.log(rid uuid) returns jsonb language plpgsql as $f$
declare n integer;l jsonb;begin
 select count(*),max(details::text)::jsonb into n,l from public.audit_logs where entity_id=rid and action_code='crm.reservation.deleted';
 if n<>1 then raise exception 'Expected one deleted audit row for %, got %',rid,n;end if;
 return l;
end $f$;
create function pg_temp.gone(rid uuid) returns void language plpgsql as $f$begin
 if exists(select 1 from public.reservations where id=rid) or exists(select 1 from public.reservation_tables where reservation_id=rid)
  or exists(select 1 from private.crm_reservation_requests where reservation_id=rid) then raise exception 'Reservation % traces left',rid;end if;
end $f$;

-- Заведение владельца из seed; свой зал и столы; сотрудник с правом менять резервы; станция.
do $$
declare u uuid;a uuid;va uuid;h uuid;rm uuid;m uuid;w uuid;s uuid:=gen_random_uuid();begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)values(a,va,'Europe/Moscow',9)
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=9;
 insert into public.venue_halls(venue_id,name)values(va,'QA delete hall')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,console,is_vip,vip_hour_price,sort_order)
  select a,va,h,'DEL'||n,'QA delete table '||n,1,6,null,false,null,n from generate_series(1,4)n;
 insert into public.roles(venue_id,name,code)values(va,'QA hall manager','qa_hall_delete_mgr')returning id into rm;
 insert into public.role_permissions(role_id,permission_id,granted)select rm,id,true from public.permissions
  where code in('crm.view_reservations','crm.manage_reservations','crm.cancel_reservation');
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','hall-del-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,va,rm,'active');
 insert into private.workstations(account_id,venue_id,name,approved_by,approved_at)values(a,va,'QA delete station',u,now())returning id into w;
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)values(s,a,va,w,u,private.crm_venue_today(va));
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);perform set_config('test.s',s::text,true);
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
 perform set_config('test.d',(((now() at time zone 'Europe/Moscow')-interval '9 hours')::date+7)::text,true);
end $$;

-- Право: входит в набор станции, после миграции есть у всех должностей, которые отменяют резервы.
do $$begin
 if not exists(select 1 from public.permissions where code='crm.delete_reservations' and module='crm' and station_only) then
  raise exception 'crm.delete_reservations missing or not in the station set';end if;
 -- Должности, созданные самим тестом, не в счёт: права им выдаёт фикстура.
 if exists(select 1 from public.role_permissions c join public.permissions pc on pc.id=c.permission_id and pc.code='crm.cancel_reservation'
   join public.roles r on r.id=c.role_id
   where c.granted and r.code<>'qa_hall_delete_mgr' and not exists(select 1 from public.role_permissions d join public.permissions pd on pd.id=d.permission_id
    where d.role_id=c.role_id and pd.code='crm.delete_reservations' and d.granted)) then
  raise exception 'a role with crm.cancel_reservation lacks crm.delete_reservations';end if;
 if has_function_privilege('anon','public.crm_reservation_delete(uuid,uuid,integer,boolean,text)','execute')
  or not has_function_privilege('authenticated','public.crm_reservation_delete(uuid,uuid,integer,boolean,text)','execute')
  or has_function_privilege('anon','public.crm_reservation_delete(uuid,uuid,integer,boolean)','execute')
  or not has_function_privilege('authenticated','public.crm_reservation_delete(uuid,uuid,integer,boolean)','execute')
  or has_function_privilege('anon','public.crm_reservation_delete_preview(uuid,uuid)','execute')
  or has_function_privilege('authenticated','private.crm_reservation_guest_disposable(uuid,uuid,uuid)','execute') then
  raise exception 'grants wrong';end if;
 raise notice 'PASS: permission is in the station set and follows cancel; anon cannot call';
end $$;

-- Сидящий резерв: визит в статистике есть; без права сотрудник удалить не может; без причины и
-- со старой ревизией — отказ; владелец удаляет без гостя — следов нет, гость остаётся.
do $$
declare v jsonb;rid uuid;g uuid;rev integer;l jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));
 rid:=(pg_temp.cmd('walk_in',null,jsonb_build_object('guest',jsonb_build_object('name','QA Delete'),'partySize',3,
  'tableIds',jsonb_build_array(pg_temp.tbl('DEL1'))))->>'id')::uuid;
 select guest_id,revision into g,rev from public.reservations where id=rid;
 if g is null or (private.crm_guest_stats(current_setting('test.a')::uuid,g)->>'visits')::integer<>1 then
  raise exception 'Fixture: visit not counted: %',private.crm_guest_stats(current_setting('test.a')::uuid,g);end if;

 perform pg_temp.as_user(current_setting('test.m'));
 perform pg_temp.fails(format('select pg_temp.del(%L)',rid),'Нет права удалять резервы');
 perform pg_temp.fails(format('select pg_temp.preview(%L)',rid),'Нет права удалять резервы');

 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.fails(format('select pg_temp.del(%L,false,null,null)',rid),'Укажите причину удаления');
 perform pg_temp.fails(format('select pg_temp.del(%L,false,null,%L)',rid,''),'Укажите причину удаления');
 perform pg_temp.fails(format('select pg_temp.del(%L,false,null,%L)',rid,E'  \n\t '),'Укажите причину удаления');
 perform pg_temp.fails(format('select pg_temp.del(%L,false,null,%L)',rid,repeat('п',501)),'Причина слишком длинная');
 -- Старая вкладка, которая не спрашивает причину.
 perform pg_temp.fails(format('select public.crm_reservation_delete(%L,%L,%s,false)',current_setting('test.va'),rid,rev),'Удаление обновилось — обновите страницу');
 perform pg_temp.fails(format('select pg_temp.del(%L,false,%s)',rid,rev-1),'Резерв уже изменился. Обновите зал');
 perform pg_temp.fails(format('select pg_temp.del(%L)',gen_random_uuid()),'Резерв недоступен. Обновите зал');
 if not exists(select 1 from public.reservations where id=rid) then raise exception 'Refused delete removed the reservation';end if;
 if (pg_temp.preview(rid)->>'guestDeletable')::boolean is not true then raise exception 'Guest created by the walk-in must be deletable: %',pg_temp.preview(rid);end if;

 v:=pg_temp.del(rid,false,null,'  Записали дважды  ');
 if v->>'id' is distinct from rid::text or (v->>'guestDeleted')::boolean then raise exception 'Wrong result: %',v;end if;
 perform pg_temp.gone(rid);
 if not exists(select 1 from private.crm_guests where id=g) then raise exception 'Guest deleted without consent';end if;
 if (private.crm_guest_stats(current_setting('test.a')::uuid,g)->>'visits')::integer<>0 or private.crm_guest_stats(current_setting('test.a')::uuid,g)->>'lastVisit' is not null then
  raise exception 'Guest stats still count the deleted visit: %',private.crm_guest_stats(current_setting('test.a')::uuid,g);end if;
 l:=pg_temp.log(rid);
 if l->>'guest'<>'QA Delete' or l->>'partySize'<>'3' or l->>'state'<>'seated' or l->'tables'<>'["DEL1"]'::jsonb
  or l->>'date' is null or l->>'start' is null or l->>'end' is null or l->>'notes'<>'0' or (l->>'guestDeleted')::boolean
  or l->>'reason' is distinct from 'Записали дважды' then raise exception 'Audit details wrong: %',l;end if;
 raise notice 'PASS: reason required; seated deleted, guest kept; no right and stale revision refused';
end $$;

-- Станция отдаёт весь набор каждому с доступом к ней, но удаление смотрит ещё и на должность:
-- без права у должности — отказ, и пункт меню не показывается.
do $$
declare rid uuid;s2 uuid:=gen_random_uuid();va uuid:=current_setting('test.va')::uuid;begin
 insert into public.role_permissions(role_id,permission_id,granted)
  select r.id,p.id,true from public.roles r,public.permissions p
  where r.code='qa_hall_delete_mgr' and r.venue_id=va and p.code='workstation.access'
  on conflict(role_id,permission_id)do update set granted=true;
 insert into private.workstation_sessions(session_id,account_id,venue_id,workstation_id,user_id,business_date)
  select s2,w.account_id,w.venue_id,w.id,current_setting('test.m')::uuid,private.crm_venue_today(va)
  from private.workstations w where w.venue_id=va and w.name='QA delete station';
 perform set_config('test.s2',s2::text,true);
 perform pg_temp.as_user(current_setting('test.u'));
 if not public.crm_can_delete_reservations(va) then raise exception 'Owner cannot delete';end if;
 rid:=pg_temp.book('QA Delete NoRole','11:00',jsonb_build_array(pg_temp.tbl('DEL2')));
 perform pg_temp.as_user(current_setting('test.m'),s2);
 if not public.has_permission('crm.view_reservations') then raise exception 'Fixture: member has no station session';end if;
 if public.crm_can_delete_reservations(va) then raise exception 'Menu offers deletion without the role grant';end if;
 perform pg_temp.fails(format('select pg_temp.del(%L,true)',rid),'Нет права удалять резервы');
 perform pg_temp.fails(format('select pg_temp.preview(%L)',rid),'Нет права удалять резервы');
 perform pg_temp.as_user(current_setting('test.m'));
 if public.crm_can_delete_reservations(va) then raise exception 'Menu offers deletion off station without the right';end if;
 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.del(rid);
 if has_function_privilege('anon','public.crm_can_delete_reservations(uuid)','execute')
  or has_function_privilege('authenticated','private.crm_delete_allowed(uuid)','execute') then raise exception 'grants wrong';end if;
 raise notice 'PASS: station requires the role grant';
end $$;

-- Должности нового заведения: кто отменяет, тот и удаляет.
do $$
declare v uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));
 insert into public.venues(account_id,name,type)values(current_setting('test.a')::uuid,'QA delete presets','restaurant')returning id into v;
 delete from public.roles where venue_id=v;
 perform public.seed_default_venue_roles_presets(v);
 if not exists(select 1 from public.role_permissions c join public.permissions p on p.id=c.permission_id and p.code='crm.delete_reservations'
   join public.roles r on r.id=c.role_id where r.venue_id=v and c.granted) then raise exception 'Presets give no delete right';end if;
 if exists(select 1 from public.role_permissions c join public.permissions pc on pc.id=c.permission_id and pc.code='crm.cancel_reservation'
   join public.roles r on r.id=c.role_id where r.venue_id=v and c.granted and not exists(select 1 from public.role_permissions d
    join public.permissions pd on pd.id=d.permission_id where d.role_id=c.role_id and pd.code='crm.delete_reservations' and d.granted)) then
  raise exception 'A preset role cancels but cannot delete';end if;
 raise notice 'PASS: new venue presets';
end $$;

-- Сотрудник с правом удаляет в обычной сессии и на станции, сессия станции владельца — тоже.
do $$
declare rid uuid;begin
 insert into public.role_permissions(role_id,permission_id,granted)
  select r.id,p.id,true from public.roles r,public.permissions p
  where r.code='qa_hall_delete_mgr' and r.venue_id=current_setting('test.va')::uuid and p.code='crm.delete_reservations'
  on conflict(role_id,permission_id)do update set granted=true;
 perform pg_temp.as_user(current_setting('test.m'));
 rid:=pg_temp.book('QA Delete Staff','11:00',jsonb_build_array(pg_temp.tbl('DEL2')));
 perform pg_temp.del(rid,false,null,repeat('п',500));
 perform pg_temp.gone(rid);
 if length(pg_temp.log(rid)->>'reason')<>500 then raise exception 'Long reason lost';end if;

 perform pg_temp.as_user(current_setting('test.m'),current_setting('test.s2')::uuid);
 if not public.crm_can_delete_reservations(current_setting('test.va')::uuid) then raise exception 'Station: member with the right sees no menu item';end if;
 rid:=pg_temp.book('QA Delete Member Station','11:00',jsonb_build_array(pg_temp.tbl('DEL4')));
 perform pg_temp.del(rid);
 perform pg_temp.gone(rid);

 perform pg_temp.as_user(current_setting('test.u'),current_setting('test.s')::uuid);
 rid:=pg_temp.book('QA Delete Station','11:00',jsonb_build_array(pg_temp.tbl('DEL3')));
 perform pg_temp.del(rid,false,null,'Гость позвонил и отменил, записали по ошибке');
 perform pg_temp.gone(rid);
 raise notice 'PASS: staff with the right and a station session delete';
end $$;

-- Закрытый резерв (ушли): удаляется, столы свободны.
do $$
declare rid uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));
 rid:=(pg_temp.cmd('walk_in',null,jsonb_build_object('partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('DEL2'))))->>'id')::uuid;
 perform pg_temp.cmd('finish',rid,'{}');
 perform pg_temp.del(rid);
 perform pg_temp.gone(rid);
 if pg_temp.log(rid)->>'state'<>'finished' then raise exception 'Finished state not logged';end if;
 raise notice 'PASS: finished reservation deleted';
end $$;

-- Мероприятие на 3 стола: все столы освобождаются, в журнале — все номера.
do $$
declare rid uuid;begin
 perform pg_temp.as_user(current_setting('test.u'));
 rid:=pg_temp.book('QA Delete Event','19:00',jsonb_build_array(pg_temp.tbl('DEL2'),pg_temp.tbl('DEL3'),pg_temp.tbl('DEL4')));
 if (select count(*) from public.reservation_tables where reservation_id=rid)<>3 then raise exception 'Fixture: event tables';end if;
 perform pg_temp.del(rid,true);
 perform pg_temp.gone(rid);
 if pg_temp.log(rid)->'tables'<>'["DEL2","DEL3","DEL4"]'::jsonb or not (pg_temp.log(rid)->>'guestDeleted')::boolean then raise exception 'Event audit wrong: %',pg_temp.log(rid);end if;
 -- Столы снова свободны в это время.
 perform pg_temp.book('QA Delete Again','19:00',jsonb_build_array(pg_temp.tbl('DEL3')));
 raise notice 'PASS: multi-table event deleted, tables freed';
end $$;

-- Ждём гостей, у резерва заметка: заметка удаляется, гость (создан резервом) — тоже.
do $$
declare rid uuid;g uuid;nid uuid:=gen_random_uuid();l jsonb;p jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));
 rid:=pg_temp.book('QA Delete Note','13:00',jsonb_build_array(pg_temp.tbl('DEL1')));g:=pg_temp.guest_of(rid);
 perform public.crm_guest_note_command(current_setting('test.va')::uuid,'add',nid,g,rid,'QA заметка к резерву');
 p:=pg_temp.preview(rid);
 if p<>'{"notes":1,"guestDeletable":true}'::jsonb then raise exception 'Preview wrong: %',p;end if;
 perform pg_temp.del(rid,true);
 perform pg_temp.gone(rid);
 if exists(select 1 from private.crm_guests where id=g) or exists(select 1 from private.crm_guest_notes where id=nid) then raise exception 'Guest or note left';end if;
 l:=pg_temp.log(rid);
 if l->>'notes'<>'1' or not (l->>'guestDeleted')::boolean or l->>'state'<>'booked' then raise exception 'Audit wrong: %',l;end if;
 raise notice 'PASS: booked reservation with a note deleted with its guest';
end $$;

-- Гость остаётся: заметка к гостю не по резерву, другой резерв или гость не из этого резерва.
do $$
declare r1 uuid;r2 uuid;r3 uuid;g uuid;nid uuid:=gen_random_uuid();begin
 perform pg_temp.as_user(current_setting('test.u'));
 r1:=pg_temp.book('QA Delete Keep','09:30',jsonb_build_array(pg_temp.tbl('DEL4')));g:=pg_temp.guest_of(r1);
 -- Заметка о госте без резерва: гость не одноразовый, только резерв, заметка остаётся.
 perform public.crm_guest_note_command(current_setting('test.va')::uuid,'add',nid,g,null,'QA заметка о госте');
 if (pg_temp.preview(r1)->>'guestDeletable')::boolean then raise exception 'Guest with own note is deletable';end if;
 perform pg_temp.fails(format('select pg_temp.del(%L,true)',r1),'удалите только резерв');
 if not exists(select 1 from public.reservations where id=r1) then raise exception 'Refused delete removed the reservation';end if;
 perform pg_temp.del(r1);
 if not exists(select 1 from private.crm_guests where id=g) or exists(select 1 from private.crm_guest_notes where id=nid and deleted_at is not null) then raise exception 'Guest note touched';end if;
 -- Второй резерв того же гостя (выбран из базы): гость создан не им и не одноразовый.
 r2:=pg_temp.book('QA Delete Two','10:00',jsonb_build_array(pg_temp.tbl('DEL1')));g:=pg_temp.guest_of(r2);
 r3:=(pg_temp.cmd('create',null,jsonb_build_object('guest',jsonb_build_object('id',g),'startsAt',pg_temp.at(current_setting('test.d')::date,'16:00'),
  'durationMin',60,'partySize',2,'tableIds',jsonb_build_array(pg_temp.tbl('DEL1')),'channel','call'))->>'id')::uuid;
 if (pg_temp.preview(r2)->>'guestDeletable')::boolean or (pg_temp.preview(r3)->>'guestDeletable')::boolean then raise exception 'Guest with two reservations is deletable';end if;
 perform pg_temp.del(r3);
 perform pg_temp.del(r2,true);
 if exists(select 1 from private.crm_guests where id=g) then raise exception 'Guest of r2 must go once r3 is deleted';end if;
 raise notice 'PASS: guest kept when it has other data; deleted once alone';
end $$;

rollback;
