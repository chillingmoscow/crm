-- «Пульс» заведения для живого обновления главной рабочей станции
-- (docs/superpowers/specs/2026-12-01-station-comfort-design.md, п. 1).
--
-- Пульс — broadcast базы (Realtime «Broadcast from Database»): триггеры на уровне оператора
-- (for each statement, transition tables) на таблицах раздела шлют realtime.send в приватный
-- канал заведения «station:pulse:<venue_id>», событие «pulse», полезная нагрузка — только
-- раздел {"s": "<раздел>"}. Данных пульс не несёт: блоки станции перечитывают себя своими
-- функциями с проверкой прав. Общей изменяемой строки нет — поэтому нет и блокировок: долгая
-- загрузка табеля не задерживает правку резерва того же заведения.
--
-- Одно сообщение на транзакцию на (раздел, заведение): повтор отсекается локальной для
-- транзакции настройкой app.pulse_<раздел>_v<venue без дефисов>. Сообщение уходит
-- подписчикам после коммита (realtime читает realtime.messages из репликации); откат
-- транзакции — сообщения нет.
--
-- Разделы и таблицы:
--   reservations — reservations, reservation_tables, venue_tables, venue_halls;
--   tasks        — schedule_task_occurrences;
--   marks        — payroll_station_marks (отметка на станции не ждёт загрузку дня и не
--                  сливается с ней);
--   attendance   — payroll_attendance;
--   shifts       — schedule_shifts;
--   payouts      — payroll_payout_rows;
--   sales        — sales_days.
--
-- Получать сообщения канала могут только действующие сотрудники заведения: политика SELECT
-- на realtime.messages для authenticated через realtime.topic() и SECURITY DEFINER-хелпер
-- (подзапрос к user_venue_roles из политики не рекурсирует). В сессии станции — только своё
-- заведение и только действующий вход. Слать в канал из браузера нельзя (политики INSERT нет):
-- пульс шлёт только база.
--
-- realtime.send ошибки не бросает (WARNING): сбой пульса не ломает запись данных.
--
-- Применять под supabase_admin (владелец функций; политика на realtime.messages; проверка в конце).

begin;

-- Кто видит пульс заведения: действующий сотрудник. В сессии станции — только заведение
-- станции и только действующий вход (недействующий вход станции прав не имеет вообще).
create or replace function public.venue_pulse_readable(p_venue uuid) returns boolean
 language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare ws record;begin
 if p_venue is null or auth.uid() is null then return false;end if;
 select * into ws from private.ws_context();
 if ws.station is not null and (ws.venue is distinct from p_venue or ws.business_date is null) then return false;end if;
 return exists(select 1 from public.user_venue_roles uvr
  where uvr.user_id = auth.uid() and uvr.venue_id = p_venue and uvr.status = 'active' and uvr.fired_at is null);
end $$;
revoke all on function public.venue_pulse_readable(uuid) from public, anon;
grant execute on function public.venue_pulse_readable(uuid) to authenticated;

-- Тема канала → можно ли его слушать. Только «station:pulse:<uuid>».
create or replace function public.station_pulse_topic_readable(p_topic text) returns boolean
 language plpgsql stable security definer set search_path = public, pg_catalog as $$
begin
 if p_topic is null or p_topic !~ '^station:pulse:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false;end if;
 return public.venue_pulse_readable(substr(p_topic, 15)::uuid);
end $$;
revoke all on function public.station_pulse_topic_readable(text) from public, anon;
grant execute on function public.station_pulse_topic_readable(text) to authenticated;

-- На self-hosted проде у authenticated нет права читать realtime.messages (локальный стек его
-- выдаёт): без него приватный канал не авторизуется. RLS на realtime.messages включена, строки
-- отдаёт только политика ниже. anon не даём.
grant select on realtime.messages to authenticated;

drop policy if exists station_pulse_receive on realtime.messages;
create policy station_pulse_receive on realtime.messages
  for select to authenticated
  using (realtime.messages.extension = 'broadcast' and public.station_pulse_topic_readable((select realtime.topic())));

-- Послать пульс раздела заведению — один раз за транзакцию.
create or replace function private.station_pulse_send(p_venue uuid, p_section text) returns void
 language plpgsql security definer set search_path = public, pg_catalog as $$
declare k text;begin
 if p_section not in ('reservations','tasks','marks','attendance','shifts','payouts','sales') then
  raise exception 'Неизвестный раздел пульса: %', p_section;
 end if;
 if p_venue is null then return;end if;
 k := 'app.pulse_' || p_section || '_v' || replace(p_venue::text, '-', '');
 if current_setting(k, true) = '1' then return;end if;
 perform set_config(k, '1', true);
 perform realtime.send(jsonb_build_object('s', p_section), 'pulse', 'station:pulse:' || p_venue, true);
end $$;

-- Триггер оператора: заведения из transition tables. TG_ARGV[0] — раздел. PostgreSQL не
-- разрешает transition tables у триггера на несколько событий, поэтому на таблицу три
-- триггера с одной функцией (как в примере документации PostgreSQL).
-- У reservation_tables своего venue_id нет: заведение — через стол или через резерв (при
-- каскадном удалении стола или резерва одной из строк уже нет; удаление стола само шлёт
-- пульс через триггер venue_tables).
create or replace function private.station_pulse_bump() returns trigger
 language plpgsql security definer set search_path = public, pg_catalog as $$
declare vs uuid[];v uuid;tids uuid[];rids uuid[];begin
 if tg_table_name = 'reservation_tables' then
  if tg_op = 'INSERT' then
   select array_agg(table_id), array_agg(reservation_id) into tids, rids from pulse_new;
  elsif tg_op = 'DELETE' then
   select array_agg(table_id), array_agg(reservation_id) into tids, rids from pulse_old;
  else
   select array_agg(table_id), array_agg(reservation_id) into tids, rids
    from (select table_id, reservation_id from pulse_new union all select table_id, reservation_id from pulse_old) x;
  end if;
  select array_agg(distinct x.venue_id order by x.venue_id) into vs from (
   select t.venue_id from public.venue_tables t where t.id = any(tids)
   union
   select z.venue_id from public.reservations z where z.id = any(rids)) x;
 elsif tg_op = 'INSERT' then
  select array_agg(distinct venue_id order by venue_id) into vs from pulse_new where venue_id is not null;
 elsif tg_op = 'DELETE' then
  select array_agg(distinct venue_id order by venue_id) into vs from pulse_old where venue_id is not null;
 else
  select array_agg(distinct venue_id order by venue_id) into vs
   from (select venue_id from pulse_new union select venue_id from pulse_old) x where venue_id is not null;
 end if;
 if vs is not null then
  foreach v in array vs loop
   perform private.station_pulse_send(v, tg_argv[0]);
  end loop;
 end if;
 return null;
end $$;

revoke all on function private.station_pulse_send(uuid, text) from public, anon, authenticated, service_role;
revoke all on function private.station_pulse_bump() from public, anon, authenticated, service_role;

do $$declare r record;begin
 for r in select * from (values
   ('reservations','reservations'),
   ('reservation_tables','reservations'),
   ('venue_tables','reservations'),
   ('venue_halls','reservations'),
   ('schedule_task_occurrences','tasks'),
   ('payroll_station_marks','marks'),
   ('payroll_attendance','attendance'),
   ('schedule_shifts','shifts'),
   ('payroll_payout_rows','payouts'),
   ('sales_days','sales')) as t(tbl, section)
 loop
  execute format('drop trigger if exists station_pulse_ins on public.%I', r.tbl);
  execute format('drop trigger if exists station_pulse_upd on public.%I', r.tbl);
  execute format('drop trigger if exists station_pulse_del on public.%I', r.tbl);
  execute format('create trigger station_pulse_ins after insert on public.%I referencing new table as pulse_new '
   'for each statement execute function private.station_pulse_bump(%L)', r.tbl, r.section);
  execute format('create trigger station_pulse_upd after update on public.%I referencing old table as pulse_old new table as pulse_new '
   'for each statement execute function private.station_pulse_bump(%L)', r.tbl, r.section);
  execute format('create trigger station_pulse_del after delete on public.%I referencing old table as pulse_old '
   'for each statement execute function private.station_pulse_bump(%L)', r.tbl, r.section);
 end loop;
end $$;

-- Проверка: REVOKE/GRANT от не-владельца молча ничего не меняют; realtime.send без права
-- на вставку в realtime.messages только пишет WARNING — пульс молча не работал бы.
do $$declare o name;f text;begin
 select pg_get_userbyid(proowner) into o from pg_proc where oid = 'private.station_pulse_send(uuid,text)'::regprocedure;
 if not has_function_privilege(o, 'realtime.send(jsonb,text,text,boolean)', 'execute')
   or not has_table_privilege(o, 'realtime.messages', 'insert') then
  raise exception 'Владелец station_pulse_send (%) не может слать в realtime: применяйте 477 под supabase_admin', o;end if;
 select pg_get_userbyid(proowner) into o from pg_proc where oid = 'public.venue_pulse_readable(uuid)'::regprocedure;
 if not has_function_privilege(o, 'private.ws_context()', 'execute') then
  raise exception 'Владелец venue_pulse_readable (%) не может вызвать private.ws_context(): применяйте 477 под supabase_admin', o;end if;
 foreach f in array array['public.venue_pulse_readable(uuid)', 'public.station_pulse_topic_readable(text)'] loop
  if has_function_privilege('anon', f, 'execute') or not has_function_privilege('authenticated', f, 'execute') then
   raise exception '%: права не применились', f;end if;
 end loop;
 foreach f in array array['private.station_pulse_send(uuid,text)', 'private.station_pulse_bump()'] loop
  if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
    or has_function_privilege('service_role', f, 'execute') then
   raise exception '%: права не применились', f;end if;
 end loop;
 if not has_function_privilege('authenticated', 'realtime.topic()', 'execute')
   or not has_table_privilege('authenticated', 'realtime.messages', 'select') then
  raise exception 'authenticated не читает realtime.messages / realtime.topic(): приватные каналы не заработают';end if;
 if not (select relrowsecurity from pg_class where oid = 'realtime.messages'::regclass) then
  raise exception 'На realtime.messages выключен RLS: приватный канал пульса был бы открыт всем';end if;
 if not exists(select 1 from pg_policies where schemaname = 'realtime' and tablename = 'messages'
   and policyname = 'station_pulse_receive' and cmd = 'SELECT' and 'authenticated' = any(roles)) then
  raise exception 'Политика station_pulse_receive на realtime.messages не создана';end if;
 if (select count(*) from pg_trigger where tgname in ('station_pulse_ins','station_pulse_upd','station_pulse_del') and not tgisinternal) <> 30 then
  raise exception 'Триггеры пульса созданы не на всех таблицах';end if;
end $$;

commit;
