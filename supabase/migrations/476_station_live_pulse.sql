-- «Пульс» заведения для живого обновления главной рабочей станции
-- (docs/superpowers/specs/2026-12-01-station-comfort-design.md, п. 1).
--
-- public.venue_pulse — одна строка на заведение со счётчиками разделов. Триггеры на уровне
-- оператора (for each statement, transition tables) на таблицах раздела прибавляют 1 к счётчику
-- раздела у каждого затронутого заведения — один раз на оператор, сколько бы строк он ни
-- переписал (загрузка дня переписывает сотни строк табеля — событие одно). Таблица в публикации
-- supabase_realtime: станция подписана на строку своего заведения и перечитывает блок, которого
-- раздел касается. Данных пульс не несёт — только номера версий; блоки читают данные своими
-- функциями с проверкой прав.
--
-- Разделы: reservations (reservations, reservation_tables), tasks (schedule_task_occurrences),
-- attendance (payroll_station_marks, payroll_attendance), payouts (payroll_payout_rows),
-- sales (sales_days).
--
-- Читают строку только действующие сотрудники заведения (RLS через SECURITY DEFINER-хелпер:
-- подзапрос к user_venue_roles из политики не рекурсирует). В сессии станции — только своё
-- заведение и только действующий вход. Писать пользователям нельзя; пишут только триггеры.
--
-- Блокировки: оператор обновляет строку пульса своего заведения и держит её до конца
-- транзакции, поэтому параллельные транзакции одного заведения, меняющие данные разделов,
-- встают в очередь на этой строке. Строки заведений берутся по порядку venue_id — без
-- взаимоблокировок между многозаведенческими операторами.
--
-- Применять под supabase_admin (владелец публикации и функций; проверка в конце).

begin;

create table if not exists public.venue_pulse (
  venue_id uuid primary key references public.venues(id) on delete cascade,
  account_id uuid not null,
  reservations bigint not null default 0,
  tasks bigint not null default 0,
  attendance bigint not null default 0,
  payouts bigint not null default 0,
  sales bigint not null default 0,
  updated_at timestamptz not null default now(),
  constraint venue_pulse_venue_account_fk foreign key (account_id, venue_id)
    references public.venues(account_id, id) on delete cascade
);
create index if not exists venue_pulse_account_venue_idx on public.venue_pulse(account_id, venue_id);

comment on table public.venue_pulse is
  'Пульс заведения: номера версий разделов для живого обновления станции (476). Пишут только триггеры.';

alter table public.venue_pulse enable row level security;
revoke all on table public.venue_pulse from public, anon, authenticated;
grant select on table public.venue_pulse to authenticated;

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

drop policy if exists venue_pulse_select on public.venue_pulse;
create policy venue_pulse_select on public.venue_pulse
  for select to authenticated
  using (public.venue_pulse_readable(venue_id));

-- Прибавить 1 к счётчику раздела у заведений списка. Строки — по порядку venue_id.
create or replace function private.venue_pulse_touch(p_venues uuid[], p_section text) returns void
 language plpgsql security definer set search_path = public, pg_catalog as $$
begin
 if p_section not in ('reservations','tasks','attendance','payouts','sales') then
  raise exception 'Неизвестный раздел пульса: %', p_section;
 end if;
 if p_venues is null or cardinality(p_venues) = 0 then return;end if;
 insert into public.venue_pulse as p (venue_id, account_id, reservations, tasks, attendance, payouts, sales)
 select v.id, v.account_id,
   (p_section = 'reservations')::int, (p_section = 'tasks')::int, (p_section = 'attendance')::int,
   (p_section = 'payouts')::int, (p_section = 'sales')::int
  from public.venues v
 where v.id = any(p_venues)
 order by v.id
 on conflict (venue_id) do update set
  reservations = p.reservations + (p_section = 'reservations')::int,
  tasks = p.tasks + (p_section = 'tasks')::int,
  attendance = p.attendance + (p_section = 'attendance')::int,
  payouts = p.payouts + (p_section = 'payouts')::int,
  sales = p.sales + (p_section = 'sales')::int,
  updated_at = now();
end $$;

-- Триггер оператора: заведения из transition tables (у reservation_tables — через стол).
-- TG_ARGV[0] — раздел. PostgreSQL не разрешает transition tables у триггера на несколько
-- событий, поэтому на таблицу три триггера с одной функцией (как в примере документации).
create or replace function private.venue_pulse_bump() returns trigger
 language plpgsql security definer set search_path = public, pg_catalog as $$
declare vs uuid[];begin
 if tg_table_name = 'reservation_tables' then
  if tg_op = 'INSERT' then
   select array_agg(distinct t.venue_id) into vs from pulse_new n join public.venue_tables t on t.id = n.table_id;
  elsif tg_op = 'DELETE' then
   select array_agg(distinct t.venue_id) into vs from pulse_old o join public.venue_tables t on t.id = o.table_id;
  else
   select array_agg(distinct t.venue_id) into vs
    from (select table_id from pulse_new union select table_id from pulse_old) x
    join public.venue_tables t on t.id = x.table_id;
  end if;
 else
  if tg_op = 'INSERT' then
   select array_agg(distinct venue_id) into vs from pulse_new where venue_id is not null;
  elsif tg_op = 'DELETE' then
   select array_agg(distinct venue_id) into vs from pulse_old where venue_id is not null;
  else
   select array_agg(distinct venue_id) into vs
    from (select venue_id from pulse_new union select venue_id from pulse_old) x where venue_id is not null;
  end if;
 end if;
 perform private.venue_pulse_touch(vs, tg_argv[0]);
 return null;
end $$;

revoke all on function private.venue_pulse_touch(uuid[], text) from public, anon, authenticated, service_role;
revoke all on function private.venue_pulse_bump() from public, anon, authenticated, service_role;

do $$declare r record;begin
 for r in select * from (values
   ('reservations','reservations'),
   ('reservation_tables','reservations'),
   ('schedule_task_occurrences','tasks'),
   ('payroll_station_marks','attendance'),
   ('payroll_attendance','attendance'),
   ('payroll_payout_rows','payouts'),
   ('sales_days','sales')) as t(tbl, section)
 loop
  execute format('drop trigger if exists venue_pulse_ins on public.%I', r.tbl);
  execute format('drop trigger if exists venue_pulse_upd on public.%I', r.tbl);
  execute format('drop trigger if exists venue_pulse_del on public.%I', r.tbl);
  execute format('create trigger venue_pulse_ins after insert on public.%I referencing new table as pulse_new '
   'for each statement execute function private.venue_pulse_bump(%L)', r.tbl, r.section);
  execute format('create trigger venue_pulse_upd after update on public.%I referencing old table as pulse_old new table as pulse_new '
   'for each statement execute function private.venue_pulse_bump(%L)', r.tbl, r.section);
  execute format('create trigger venue_pulse_del after delete on public.%I referencing old table as pulse_old '
   'for each statement execute function private.venue_pulse_bump(%L)', r.tbl, r.section);
 end loop;
end $$;

-- Публикация живых изменений. Повторный прогон не падает.
do $$begin
 if not exists(select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'venue_pulse') then
  alter publication supabase_realtime add table public.venue_pulse;
 end if;
end $$;

-- Проверка: REVOKE/GRANT от не-владельца молча ничего не меняют.
do $$declare o name;f text;begin
 if (select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'venue_pulse') <> 1 then
  raise exception 'Пульс заведения не попал в публикацию живых изменений';end if;
 if has_table_privilege('anon', 'public.venue_pulse', 'select')
   or not has_table_privilege('authenticated', 'public.venue_pulse', 'select')
   or has_table_privilege('authenticated', 'public.venue_pulse', 'insert')
   or has_table_privilege('authenticated', 'public.venue_pulse', 'update')
   or has_table_privilege('authenticated', 'public.venue_pulse', 'delete') then
  raise exception 'venue_pulse: права на таблицу не применились';end if;
 if has_function_privilege('anon', 'public.venue_pulse_readable(uuid)', 'execute')
   or not has_function_privilege('authenticated', 'public.venue_pulse_readable(uuid)', 'execute') then
  raise exception 'venue_pulse_readable: права не применились';end if;
 foreach f in array array['private.venue_pulse_touch(uuid[],text)', 'private.venue_pulse_bump()'] loop
  if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
    or has_function_privilege('service_role', f, 'execute') then
   raise exception '%: права не применились', f;end if;
 end loop;
 select pg_get_userbyid(proowner) into o from pg_proc where oid = 'public.venue_pulse_readable(uuid)'::regprocedure;
 if not has_function_privilege(o, 'private.ws_context()', 'execute') then
  raise exception 'Владелец venue_pulse_readable (%) не может вызвать private.ws_context(): применяйте 476 под supabase_admin', o;end if;
 if (select count(*) from pg_trigger where tgname in ('venue_pulse_ins','venue_pulse_upd','venue_pulse_del') and not tgisinternal) <> 21 then
  raise exception 'Триггеры пульса созданы не на всех таблицах';end if;
end $$;

commit;
