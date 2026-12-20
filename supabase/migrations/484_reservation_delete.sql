-- 484. «Резервы»: удаление резерва. Новые функции (пересозданных нет).
--
-- Право crm.delete_reservations («Удалять резервы», модуль crm) — по умолчанию только у
-- системной роли владельца; в набор станции (permissions.station_only, 455/463) не входит,
-- поэтому в сессии станции не действует.
--
-- public.crm_reservation_delete(p_venue, p_id, p_revision, p_with_guest) удаляет резерв
-- совсем — «для тестов», без следа у гостя:
--   * строки reservation_tables и ключи запросов (private.crm_reservation_requests) уходят
--     каскадом, у чеков (480) ссылка на резерв обнуляется (on delete set null);
--   * заметки сотрудников к этому резерву удаляются так же, как обычное удаление заметки
--     (deleted_at/deleted_by), — до удаления резерва, пока ссылка на него есть;
--   * статистика и визиты гостя считаются по reservations — удалённого резерва в них нет;
--   * гость, которого создал сам этот резерв (запрос гостя md5(<ключ команды резерва>||
--     ':guest') в crm_guest_requests ответил created=true), удаляется вместе с ним, если p_with_guest и у гостя нет
--     ничего другого: других резервов, живых заметок, связей с Quick Resto и Notion, друзей,
--     пометок «не дубль», склеенных в него гостей, событий, чеков этого резерва и правок
--     карточки не «из резерва» (private.crm_reservation_guest_disposable). Окно спрашивает
--     заранее: public.crm_reservation_delete_preview;
--   * правки данных гостя, сделанные из резерва (телефон, машины, правила), у оставленного
--     гостя остаются — окно подтверждения говорит об этом.
-- Остаётся одна строка журнала crm.reservation.deleted (гость, день, часы, столы, число
-- гостей, состояние, сколько заметок удалено, удалён ли гость): видна в общем журнале с
-- org.view_audit (ветка журнала резерва в audit_logs_select из 440 требует живой резерв).
-- Проверки устройства нет: удаляет владелец со своего браузера.
--
-- Для следующих миграций: каждая новая таблица со ссылкой на public.reservations — с
-- on delete cascade или on delete set null, иначе удаление резерва упадёт на FK.
-- Другие экраны узнают об удалении из пульса заведения (триггер 477 station_pulse_del,
-- раздел reservations; use-hall-day.ts слушает его): DELETE в Realtime по venue_id не фильтруется.
--
-- Прод: под supabase_admin (функции «Резервов» принадлежат ему):
--   psql -U supabase_admin -1 -v ON_ERROR_STOP=1 -f 484_reservation_delete.sql

insert into public.permissions(code,module,description)
values('crm.delete_reservations','crm','Удалять резервы')
on conflict(code) do update set module=excluded.module,description=excluded.description;

-- Гость резерва, которого можно удалить вместе с ним (см. шапку). Зовётся до удаления резерва.
create or replace function private.crm_reservation_guest_disposable(a uuid,rid uuid,g uuid) returns boolean
language plpgsql stable set search_path=public,pg_catalog as $$
declare checks boolean:=false;begin
 if g is null then return false;end if;
 -- Гость создан командой этого резерва: запрос гостя с ключом md5(<ключ команды>||':guest')
 -- (crm_hall_guest → crm_guest_find_or_create) ответил created=true с этим гостем.
 if not exists(select 1 from private.crm_reservation_requests q join private.crm_guest_requests gr on gr.id=md5(q.id::text||':guest')::uuid
   where q.reservation_id=rid and gr.account_id=a and gr.result->>'id'=g::text and gr.result->>'created'='true') then return false;end if;
 -- Чеки Quick Resto, привязанные к этому резерву (480): гость правда был — не удаляем.
 if to_regclass('private.crm_guest_checks') is not null then
  execute 'select exists(select 1 from private.crm_guest_checks c where c.account_id=$1 and c.reservation_id=$2)' into checks using a,rid;
  if checks then return false;end if;
 end if;
 return exists(select 1 from private.crm_guests x where x.id=g and x.account_id=a and x.merged_into is null and x.legacy_id is null)
  and not exists(select 1 from public.reservations r where r.account_id=a and r.guest_id=g and r.id<>rid)
  and not exists(select 1 from private.crm_guest_notes n where n.account_id=a and n.guest_id=g and n.deleted_at is null and n.reservation_id is distinct from rid)
  and not exists(select 1 from private.crm_guest_links l where l.account_id=a and l.guest_id=g)
  and not exists(select 1 from private.crm_guest_origins o where o.account_id=a and o.guest_id=g)
  and not exists(select 1 from private.crm_guest_events e where e.account_id=a and e.guest_id=g)
  and not exists(select 1 from private.crm_guest_friends f where f.account_id=a and(f.guest_a=g or f.guest_b=g))
  and not exists(select 1 from private.crm_guest_not_duplicates d where d.account_id=a and(d.guest_a=g or d.guest_b=g))
  and not exists(select 1 from private.crm_guests m where m.account_id=a and m.merged_into=g)
  -- Правки карточки гостя вне резерва — работа с гостем, гость остаётся.
  and not exists(select 1 from private.crm_guest_history h where h.guest_id=g and h.action<>'create' and h.reason not in('Из резерва','Из брони'));
end $$;
revoke all on function private.crm_reservation_guest_disposable(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Что удалится вместе с резервом — для окна подтверждения.
create or replace function public.crm_reservation_delete_preview(p_venue uuid,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare a uuid;r public.reservations;begin
 a:=private.crm_hall_access(p_venue,'crm.view_reservations');
 if not public.has_permission('crm.delete_reservations') then raise exception 'Нет права удалять резервы';end if;
 select * into r from public.reservations where id=p_id and account_id=a and venue_id=p_venue;
 if not found then raise exception 'Резерв недоступен. Обновите зал';end if;
 return jsonb_build_object('notes',(select count(*) from private.crm_guest_notes n where n.account_id=a and n.reservation_id=r.id and n.deleted_at is null),
  'guestDeletable',private.crm_reservation_guest_disposable(a,r.id,r.guest_id));
end $$;
revoke all on function public.crm_reservation_delete_preview(uuid,uuid) from public,anon,service_role;
grant execute on function public.crm_reservation_delete_preview(uuid,uuid) to authenticated;

create or replace function public.crm_reservation_delete(p_venue uuid,p_id uuid,p_revision integer,p_with_guest boolean) returns jsonb
language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid;uid uuid:=auth.uid();r public.reservations;tz text;dsh integer;tables jsonb;guest text;notes integer;drop_guest boolean:=false;
 freed text;x uuid;begin
 a:=private.crm_hall_access(p_venue,'crm.view_reservations');
 if not public.has_permission('crm.delete_reservations') then raise exception 'Нет права удалять резервы';end if;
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
   'tables',tables,'guest',guest,'partySize',r.party_size,'state',r.state,'notes',notes,'guestDeleted',drop_guest));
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
revoke all on function public.crm_reservation_delete(uuid,uuid,integer,boolean) from public,anon,service_role;
grant execute on function public.crm_reservation_delete(uuid,uuid,integer,boolean) to authenticated;

-- Право — системной роли владельца (после функций: триггер журнала role_permissions
-- читает get_active_account_id).
insert into public.role_permissions(role_id,permission_id,granted)
select r.id,p.id,true from public.roles r cross join public.permissions p
 where r.code='owner' and r.venue_id is null and p.code='crm.delete_reservations'
on conflict(role_id,permission_id) do update set granted=excluded.granted;

do $$begin
 if has_function_privilege('anon','public.crm_reservation_delete(uuid,uuid,integer,boolean)','execute')
  or not has_function_privilege('authenticated','public.crm_reservation_delete(uuid,uuid,integer,boolean)','execute') then
  raise exception 'Права на crm_reservation_delete не применились';end if;
 -- Функция зовёт private-функции «Резервов» от имени своего владельца.
 if (select proowner from pg_proc where oid='public.crm_reservation_delete(uuid,uuid,integer,boolean)'::regprocedure)
  <>(select proowner from pg_proc where oid='public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)'::regprocedure) then
  raise exception 'Владелец crm_reservation_delete не совпадает с владельцем crm_reservation_command: применяйте 484 под тем же пользователем (на проде — supabase_admin)';end if;
 if exists(select 1 from public.permissions where code='crm.delete_reservations' and station_only) then
  raise exception 'crm.delete_reservations не должно входить в набор станции';end if;
 if has_function_privilege('anon','public.crm_reservation_delete_preview(uuid,uuid)','execute')
  or not has_function_privilege('authenticated','public.crm_reservation_delete_preview(uuid,uuid)','execute') then
  raise exception 'Права на crm_reservation_delete_preview не применились';end if;
 if has_function_privilege('anon','private.crm_reservation_guest_disposable(uuid,uuid,uuid)','execute')
  or has_function_privilege('authenticated','private.crm_reservation_guest_disposable(uuid,uuid,uuid)','execute') then
  raise exception 'crm_reservation_guest_disposable доступна пользователям';end if;
 if exists(select 1 from pg_proc where oid in('public.crm_reservation_delete(uuid,uuid,integer,boolean)'::regprocedure,
   'public.crm_reservation_delete_preview(uuid,uuid)'::regprocedure,'private.crm_reservation_guest_disposable(uuid,uuid,uuid)'::regprocedure)
   and(proowner<>(select proowner from pg_proc where oid='public.crm_reservation_command(uuid,text,uuid,integer,uuid,jsonb)'::regprocedure)
    or not coalesce(proconfig @> array['search_path=public, pg_catalog'],false))) then
  raise exception 'Функции удаления резерва: не тот владелец или нет search_path (применяйте под supabase_admin)';end if;
end $$;
