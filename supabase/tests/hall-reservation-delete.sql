-- Удаление резерва владельцем (миграция 483): строк резерва и столов не остаётся, в
-- статистике гостя визита нет, в журнале — одна строка crm.reservation.deleted.
-- Всё откатывается. psql "$DB" -v ON_ERROR_STOP=1 -f supabase/tests/hall-reservation-delete.sql
begin;
create function pg_temp.as_user(u text) returns void language sql as $f$
 select set_config('request.jwt.claim.sub',u,true),set_config('app.ctx_ready','0',true);
$f$;
create function pg_temp.fails(q text,pat text) returns void language plpgsql as $f$
declare ok boolean:=false;begin
 begin execute q;ok:=true;
 exception when others then
  if sqlerrm not like '%'||pat||'%' then raise exception 'Wrong error for %: % (expected %)',q,sqlerrm,pat;end if;
 end;
 if ok then raise exception 'Expected error "%" from %',pat,q;end if;
end $f$;
create function pg_temp.del(rid uuid,rev integer default null) returns jsonb language sql as $f$
 select public.crm_reservation_delete(current_setting('test.va')::uuid,rid,coalesce(rev,(select revision from public.reservations where id=rid)));
$f$;

-- Заведение владельца из seed; свой зал и стол; сотрудник с правом менять резервы.
do $$
declare u uuid;a uuid;va uuid;h uuid;rm uuid;m uuid;begin
 select id into u from auth.users where email='owner@test.com';
 perform pg_temp.as_user(u::text);
 a:=public.get_active_account_id();va:=public.get_active_venue_id();
 insert into public.sales_settings(account_id,venue_id,timezone,day_start_hour)values(a,va,'Europe/Moscow',9)
  on conflict(venue_id)do update set timezone='Europe/Moscow',day_start_hour=9;
 insert into public.venue_halls(venue_id,name)values(va,'QA delete hall')returning id into h;
 insert into public.venue_tables(account_id,venue_id,hall_id,code,name,min_guests,max_guests,console,is_vip,vip_hour_price,sort_order)
  values(a,va,h,'DEL1','QA delete table',1,6,null,false,null,1);
 insert into public.roles(venue_id,name,code)values(va,'QA hall manager','qa_hall_delete_mgr')returning id into rm;
 insert into public.role_permissions(role_id,permission_id,granted)select rm,id,true from public.permissions
  where code in('crm.view_reservations','crm.manage_reservations','crm.cancel_reservation');
 m:=gen_random_uuid();
 insert into auth.users(id,aud,role,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)values(m,'authenticated','authenticated','hall-del-'||m||'@qa.invalid','{}','{}',now(),now());
 insert into public.profiles(id,first_name,active_venue_id)values(m,'QA',va)on conflict(id)do update set active_venue_id=va;
 insert into public.user_venue_roles(user_id,venue_id,role_id,status)values(m,va,rm,'active');
 perform set_config('test.u',u::text,true);perform set_config('test.m',m::text,true);
 perform set_config('test.a',a::text,true);perform set_config('test.va',va::text,true);
end $$;

-- Право: есть в справочнике, не входит в набор станции, выдано системной роли владельца.
do $$begin
 if not exists(select 1 from public.permissions where code='crm.delete_reservations' and module='crm' and not station_only) then
  raise exception 'crm.delete_reservations missing or in the station set';end if;
 if not exists(select 1 from public.role_permissions rp join public.roles r on r.id=rp.role_id join public.permissions p on p.id=rp.permission_id
   where r.code='owner' and r.venue_id is null and p.code='crm.delete_reservations' and rp.granted) then
  raise exception 'owner role lacks crm.delete_reservations';end if;
 if exists(select 1 from public.role_permissions rp join public.roles r on r.id=rp.role_id join public.permissions p on p.id=rp.permission_id
   where r.code<>'owner' and p.code='crm.delete_reservations' and rp.granted) then
  raise exception 'crm.delete_reservations granted to a non-owner role';end if;
 if has_function_privilege('anon','public.crm_reservation_delete(uuid,uuid,integer)','execute')
  or not has_function_privilege('authenticated','public.crm_reservation_delete(uuid,uuid,integer)','execute') then
  raise exception 'crm_reservation_delete grants wrong';end if;
 raise notice 'PASS: permission is owner-only, not station-only; anon cannot call';
end $$;

-- Сидящий резерв гостя: визит в статистике есть; сотрудник без права удалить не может;
-- устаревшая ревизия — отказ; владелец удаляет — следов нет, одна строка журнала.
do $$
declare v jsonb;rid uuid;g uuid;rev integer;n integer;l jsonb;begin
 perform pg_temp.as_user(current_setting('test.u'));
 v:=public.crm_reservation_command(current_setting('test.va')::uuid,'walk_in',null,0,gen_random_uuid(),
  jsonb_build_object('guest',jsonb_build_object('name','QA Delete'),'partySize',3,'tableIds',jsonb_build_array(
   (select id from public.venue_tables where venue_id=current_setting('test.va')::uuid and code='DEL1'))));
 rid:=(v->>'id')::uuid;
 select guest_id,revision into g,rev from public.reservations where id=rid;
 if g is null or (private.crm_guest_stats(current_setting('test.a')::uuid,g)->>'visits')::integer<>1 then
  raise exception 'Fixture: visit not counted: %',private.crm_guest_stats(current_setting('test.a')::uuid,g);end if;

 perform pg_temp.as_user(current_setting('test.m'));
 perform pg_temp.fails(format('select pg_temp.del(%L)',rid),'Нет права удалять резервы');

 perform pg_temp.as_user(current_setting('test.u'));
 perform pg_temp.fails(format('select pg_temp.del(%L,%s)',rid,rev-1),'Резерв уже изменился. Обновите зал');
 perform pg_temp.fails(format('select pg_temp.del(%L)',gen_random_uuid()),'Резерв недоступен. Обновите зал');

 v:=pg_temp.del(rid);
 if v->>'id' is distinct from rid::text then raise exception 'Wrong result: %',v;end if;
 if exists(select 1 from public.reservations where id=rid) or exists(select 1 from public.reservation_tables where reservation_id=rid)
  or exists(select 1 from private.crm_reservation_requests where reservation_id=rid) then raise exception 'Reservation traces left';end if;
 if (private.crm_guest_stats(current_setting('test.a')::uuid,g)->>'visits')::integer<>0 or private.crm_guest_stats(current_setting('test.a')::uuid,g)->>'lastVisit' is not null then
  raise exception 'Guest stats still count the deleted visit: %',private.crm_guest_stats(current_setting('test.a')::uuid,g);end if;
 select count(*),max(details::text)::jsonb into n,l from public.audit_logs where entity_id=rid and action_code='crm.reservation.deleted';
 if n<>1 then raise exception 'Expected one deleted audit row, got %',n;end if;
 if l->>'guest'<>'QA Delete' or l->>'partySize'<>'3' or l->>'state'<>'seated' or l->'tables'<>'["DEL1"]'::jsonb
  or l->>'date' is null or l->>'start' is null or l->>'end' is null then raise exception 'Audit details wrong: %',l;end if;
 raise notice 'PASS: owner deletes a seated reservation without traces; staff and stale revision refused';
end $$;

rollback;
