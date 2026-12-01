-- 483. «Резервы»: удаление резерва. Новая функция (пересозданных нет).
--
-- Право crm.delete_reservations («Удалять резервы», модуль crm) — по умолчанию только у
-- системной роли владельца; в набор станции (permissions.station_only, 455/463) не входит,
-- поэтому в сессии станции не действует.
--
-- public.crm_reservation_delete(p_venue, p_id, p_revision) удаляет резерв совсем: строки
-- reservation_tables и ключи запросов (private.crm_reservation_requests) уходят каскадом,
-- у заметок и чеков гостя ссылка на резерв обнуляется (on delete set null). Статистика и
-- визиты гостя считаются по reservations — удалённого резерва в них нет. Остаётся одна
-- строка журнала crm.reservation.deleted (гость, день, часы, столы, число гостей, состояние):
-- видна в общем журнале с org.view_audit (ветка журнала резерва в audit_logs_select из 440
-- требует живой резерв). Проверки устройства нет: удаляет владелец со своего браузера.
--
-- Прод: под supabase_admin (функции «Резервов» принадлежат ему):
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 483_reservation_delete.sql

insert into public.permissions(code,module,description)
values('crm.delete_reservations','crm','Удалять резервы')
on conflict(code) do update set module=excluded.module,description=excluded.description;

create or replace function public.crm_reservation_delete(p_venue uuid,p_id uuid,p_revision integer) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;uid uuid:=auth.uid();r public.reservations;tz text;dsh integer;tables jsonb;guest text;begin
 a:=private.crm_hall_access(p_venue,'crm.view_reservations');
 if not public.has_permission('crm.delete_reservations') then raise exception 'Нет права удалять резервы';end if;
 select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue for update;
 if not found then raise exception 'Резерв недоступен. Обновите зал';end if;
 if p_revision is distinct from r.revision then raise exception 'Резерв уже изменился. Обновите зал';end if;
 select c.tz,c.day_start into tz,dsh from private.crm_hall_clock(p_venue)c;
 select coalesce(jsonb_agg(t.code order by t.sort_order,t.code),'[]') into tables from public.venue_tables t
  where t.id in(select x.table_id from public.reservation_tables x where x.reservation_id=r.id and x.released_at is null);
 select private.crm_guest_name(g,p_venue) into guest from private.crm_guests g where g.id=r.guest_id;
 insert into public.audit_logs(account_id,venue_id,user_id,action_code,entity_type,entity_id,details)
  values(a,p_venue,uid,'crm.reservation.deleted','reservation',r.id,jsonb_build_object(
   'date',r.business_date,'start',to_char(r.starts_at at time zone tz,'HH24:MI'),
   'end',to_char((r.starts_at+make_interval(mins=>r.duration_min)) at time zone tz,'HH24:MI'),
   'tables',tables,'guest',guest,'partySize',r.party_size,'state',r.state));
 delete from public.reservations where id=r.id;
 return jsonb_build_object('id',r.id);
end $$;
revoke all on function public.crm_reservation_delete(uuid,uuid,integer) from public,anon,service_role;
grant execute on function public.crm_reservation_delete(uuid,uuid,integer) to authenticated;

-- Право — системной роли владельца (после функций: триггер журнала role_permissions
-- читает get_active_account_id).
insert into public.role_permissions(role_id,permission_id,granted)
select r.id,p.id,true from public.roles r cross join public.permissions p
 where r.code='owner' and r.venue_id is null and p.code='crm.delete_reservations'
on conflict(role_id,permission_id) do update set granted=excluded.granted;

do $$begin
 if has_function_privilege('anon','public.crm_reservation_delete(uuid,uuid,integer)','execute')
  or not has_function_privilege('authenticated','public.crm_reservation_delete(uuid,uuid,integer)','execute') then
  raise exception 'Права на crm_reservation_delete не применились';end if;
 -- Функция зовёт private-функции «Резервов» от имени своего владельца.
 if (select proowner from pg_proc where oid='public.crm_reservation_delete(uuid,uuid,integer)'::regprocedure)
  <>(select proowner from pg_proc where oid='public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)'::regprocedure) then
  raise exception 'Владелец crm_reservation_delete не совпадает с владельцем crm_reservation_command: применяйте 483 под тем же пользователем (на проде — supabase_admin)';end if;
 if exists(select 1 from public.permissions where code='crm.delete_reservations' and station_only) then
  raise exception 'crm.delete_reservations не должно входить в набор станции';end if;
 if not coalesce((select proconfig @> array['search_path=public, pg_catalog'] from pg_proc
   where oid='public.crm_reservation_delete(uuid,uuid,integer)'::regprocedure),false) then
  raise exception 'crm_reservation_delete без search_path';end if;
end $$;
