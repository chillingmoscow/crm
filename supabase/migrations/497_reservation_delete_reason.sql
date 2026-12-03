-- 497. «Резервы»: удаляют сотрудники, и причина обязательна.
--
--  * право crm.delete_reservations входит в набор станции (permissions.station_only) и
--    выдаётся всем должностям, у которых уже есть crm.cancel_reservation; новым должностям —
--    их дают пресеты нового заведения и шаблоны «Хостес» и «Управляющий», остальным —
--    вручную на вкладке «Права доступа»; снять можно у любой должности, и на станции тоже:
--    там удаление дополнительно требует права у должности самого человека;
--  * public.crm_reservation_delete получает p_reason (обязательна, до 500 знаков) — тело из
--    484, причина попадает в details записи журнала crm.reservation.deleted;
--  * прежняя четырёхаргументная функция остаётся только ради понятного отказа вкладкам
--    старой сборки.
--
-- Порядок выкатки: миграция, сразу за ней деплой. Между ними удаление из старой сборки
-- отвечает «Удаление обновилось — обновите страницу».
--
-- Прод: под supabase_admin (функции «Резервов» принадлежат ему):
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 497_reservation_delete_reason.sql

update public.permissions set station_only=true where code='crm.delete_reservations';

-- Станция отдаёт весь набор каждому, у кого есть доступ к ней, не глядя на должность (455).
-- Для удаления этого мало: на станции право должно быть и у должности самого человека, иначе
-- снять его с должности было бы нельзя. Вне станции has_permission и так смотрит должность.
create or replace function private.crm_delete_allowed(p_venue uuid) returns boolean
language sql stable security definer set search_path=public,pg_catalog as $$
 select public.has_permission('crm.delete_reservations')
  and((private.ws_context()).station is null or private.ws_own(auth.uid(),p_venue,'crm.delete_reservations'));
$$;
revoke all on function private.crm_delete_allowed(uuid) from public,anon,authenticated,service_role;

-- Показывать ли пункт «Удалить резерв».
create or replace function public.crm_can_delete_reservations(p_venue uuid) returns boolean
language sql stable security definer set search_path=public,pg_catalog as $$
 select p_venue=public.get_active_venue_id() and coalesce(private.crm_delete_allowed(p_venue),false);
$$;
revoke all on function public.crm_can_delete_reservations(uuid) from public,anon,service_role;
grant execute on function public.crm_can_delete_reservations(uuid) to authenticated;

-- Предпросмотр — тело из 484, проверка права та же, что у удаления.
create or replace function public.crm_reservation_delete_preview(p_venue uuid,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid;r public.reservations;begin
 a:=private.crm_hall_access(p_venue,'crm.view_reservations');
 if not private.crm_delete_allowed(p_venue) then raise exception 'Нет права удалять резервы';end if;
 select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue;
 if not found then raise exception 'Резерв недоступен. Обновите зал';end if;
 return jsonb_build_object('notes',(select count(*) from private.crm_guest_notes n where n.account_id=a and n.reservation_id=r.id and n.deleted_at is null),
  'guestDeletable',private.crm_reservation_guest_disposable(a,r.id,r.guest_id));
end $$;

create or replace function public.crm_reservation_delete(p_venue uuid,p_id uuid,p_revision integer,p_with_guest boolean,p_reason text) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;uid uuid:=auth.uid();r public.reservations;tz text;dsh integer;tables jsonb;guest text;notes integer;drop_guest boolean:=false;
 freed text;x uuid;why text:=regexp_replace(coalesce(p_reason,''),'^\s+|\s+$','','g');begin
 a:=private.crm_hall_access(p_venue,'crm.view_reservations');
 if not private.crm_delete_allowed(p_venue) then raise exception 'Нет права удалять резервы';end if;
 if why='' then raise exception 'Укажите причину удаления';end if;
 if char_length(why)>500 then raise exception 'Причина слишком длинная';end if;
 select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue for update;
 if not found then raise exception 'Резерв недоступен. Обновите зал';end if;
 if p_revision is distinct from r.revision then raise exception 'Резерв уже изменился. Обновите зал';end if;
 if coalesce(p_with_guest,false) and r.guest_id is not null then
  -- Порядок блокировок — как у удаления гостей без чеков (467): телефоны аккаунта, затем гость.
  perform pg_advisory_xact_lock(hashtextextended('crm-guest-phones:'||a,0));
  perform 1 from private.crm_guests where id=r.guest_id for update;
  drop_guest:=private.crm_reservation_guest_disposable(a,r.id,r.guest_id);
  if not drop_guest then raise exception 'У гостя уже есть другие визиты или данные — удалите только резерв';end if;
 end if;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') into tables from public.venue_tables t
  where t.id in(select x.table_id from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null);
 select private.crm_guest_name(g,p_venue) into guest from private.crm_guests g where g.id=r.guest_id;
 -- Заметки к резерву — как обычное удаление заметки (444), пока ссылка на резерв есть.
 update private.crm_guest_notes set deleted_at=now(),deleted_by=uid where account_id=a and reservation_id=r.id and deleted_at is null;
 get diagnostics notes=row_count;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(a,p_venue,uid,'crm.reservation.deleted','reservation',r.id,jsonb_build_object(
   'date',r.business_date,'start',to_char(r.starts_at at time zone tz,'HH24:MI'),
   'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'),
   'tables',tables,'guest',guest,'partySize',r.party_size,'state',r.state,'notes',notes,'guestDeleted',drop_guest,'reason',why));
 delete from public.reservations where id=r.id;
 if drop_guest then
  freed:=(select phone_key from private.crm_guests where id=r.guest_id);
  delete from private.crm_guests where id=r.guest_id;
  -- Номер удалённого гостя переходит к живому гостю без ключа с тем же номером (как в 467).
  if freed is not null then
   for x in select g.id from private.crm_guests g where g.account_id=a and g.archived_at is null and g.phone_key is null and private.crm_guest_phone_of(g.id)=freed order by g.created_at,g.id loop
    perform private.crm_guest_set_key(x,p_venue,false,true);
   end loop;
  end if;
 end if;
 return jsonb_build_object('id',r.id,'notes',notes,'guestDeleted',drop_guest);
end $$;
revoke all on function public.crm_reservation_delete(uuid,uuid,integer,boolean,text) from public,anon,service_role;
grant execute on function public.crm_reservation_delete(uuid,uuid,integer,boolean,text) to authenticated;

create or replace function public.crm_reservation_delete(p_venue uuid,p_id uuid,p_revision integer,p_with_guest boolean) returns jsonb
language plpgsql set search_path=public,pg_catalog as $$
begin
 raise exception 'Удаление обновилось — обновите страницу';
end $$;
revoke all on function public.crm_reservation_delete(uuid,uuid,integer,boolean) from public,anon,service_role;
grant execute on function public.crm_reservation_delete(uuid,uuid,integer,boolean) to authenticated;

-- Кто отменяет резервы, тот может и удалить (после функций, как в 484: триггер журнала
-- role_permissions). Отнятое ранее вручную («выдано: нет») тоже включается: до этой миграции
-- право было только у владельца.
insert into public.role_permissions(role_id,permission_id,granted)
select c.role_id,d.id,true from public.role_permissions c
  join public.permissions pc on pc.id=c.permission_id and pc.code='crm.cancel_reservation'
  cross join public.permissions d
 where c.granted and d.code='crm.delete_reservations'
on conflict(role_id,permission_id) do update set granted=true where not public.role_permissions.granted;

-- Должности нового заведения: рядом с отменой резервов — удаление. Тело функции переименовано
-- из ранней миграции (454), поэтому правим то, что стоит в базе, а не переписываем его.
do $do$declare d text;n integer;begin
 d:=pg_get_functiondef('public.seed_default_venue_roles_presets(uuid)'::regprocedure);
 if position('crm.delete_reservations' in d)=0 then
  n:=(length(d)-length(replace(d,$q$'crm.cancel_reservation'$q$,'')))/length($q$'crm.cancel_reservation'$q$);
  if n<>3 then raise exception 'Пресеты должностей: ожидалось 3 должности с отменой резервов, найдено %',n;end if;
  execute replace(d,$q$'crm.cancel_reservation'$q$,$q$'crm.cancel_reservation', 'crm.delete_reservations'$q$);
 end if;
end $do$;

do $$declare f regprocedure;begin
 foreach f in array array['public.crm_reservation_delete(uuid,uuid,integer,boolean,text)'::regprocedure,
   'public.crm_reservation_delete(uuid,uuid,integer,boolean)'::regprocedure,
   'public.crm_reservation_delete_preview(uuid,uuid)'::regprocedure,
   'public.crm_can_delete_reservations(uuid)'::regprocedure] loop
  if has_function_privilege('anon',f,'execute') or not has_function_privilege('authenticated',f,'execute') then
   raise exception 'Права на % не применились',f;end if;
  if exists(select 1 from pg_proc where oid=f
    and(proowner<>(select proowner from pg_proc where oid='public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)'::regprocedure)
     or not coalesce(proconfig @> array['search_path=public, pg_catalog'],false))) then
   raise exception '%: не тот владелец или нет search_path (применяйте под supabase_admin)',f;end if;
 end loop;
 if has_function_privilege('authenticated','private.crm_delete_allowed(uuid)','execute')
  or has_function_privilege('anon','private.crm_delete_allowed(uuid)','execute') then
  raise exception 'crm_delete_allowed доступна пользователям';end if;
 if has_function_privilege('authenticated','public.seed_default_venue_roles_presets(uuid)','execute')
  or has_function_privilege('anon','public.seed_default_venue_roles_presets(uuid)','execute') then
  raise exception 'seed_default_venue_roles_presets доступна пользователям';end if;
 if not exists(select 1 from public.permissions where code='crm.delete_reservations' and station_only) then
  raise exception 'crm.delete_reservations не вошло в набор станции';end if;
 if exists(select 1 from public.role_permissions c join public.permissions pc on pc.id=c.permission_id and pc.code='crm.cancel_reservation'
   where c.granted and not exists(select 1 from public.role_permissions x join public.permissions px on px.id=x.permission_id
    where x.role_id=c.role_id and px.code='crm.delete_reservations' and x.granted)) then
  raise exception 'Не все должности с отменой резервов получили удаление';end if;
end $$;
