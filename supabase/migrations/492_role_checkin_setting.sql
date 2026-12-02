-- Должность «Не отмечает приход» (например, клинер: приходит раньше всех, станции выключены).
--
-- Настройка должности по заведению с версиями по дате (`valid_from`, как правила источника
-- прихода): смена настройки действует с рабочей даты изменения и прошлые дни не переписывает.
-- Для сотрудника с выключенной «Отмечает приход» источник прихода по умолчанию — «по графику»
-- (`schedule`): часы по опубликованной смене, без штрафов за опоздание и отсутствие отметки.
-- Своё правило сотрудника (`payroll_attendance_rules`) по-прежнему главнее.
-- Должность берётся по сотруднику в заведении (`user_venue_roles.role_id`), а не по смене
-- (`schedule_shifts.role_id`): отметка и ПИН — свойство человека, а не смены. Подменные без
-- учётной записи должности не имеют — настройка их не касается.
--
-- Источник прихода задаёт только должность. Личные правила сотрудников
-- (`payroll_attendance_rules`) перестают действовать с рабочей даты `payroll_settings.role_marks_from`
-- (как `station_marks_from`): прошлые дни считаются по-старому и не пересчитываются, правила не
-- удаляются (история), новые не принимаются (`payroll_set_attendance_source` отказывает). Если у всех
-- сотрудников должности действующий источник «по графику», миграция переносит его в настройку
-- должности; остальные расхождения (в том числе «не учитывать») выводит NOTICE — их решает владелец.
-- То же считает TS (`attendanceSourceAtDate`, `roleNoMarkAtDate` в src/lib/payroll/attendance.ts).
begin;

create table public.role_attendance_rules (
  id uuid primary key default gen_random_uuid(),
  venue_id uuid not null references public.venues(id) on delete cascade,
  role_id uuid not null references public.roles(id) on delete cascade,
  marks boolean not null,
  valid_from date not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index role_attendance_rules_lookup
  on public.role_attendance_rules(venue_id, role_id, valid_from desc, created_at desc, id desc);
comment on table public.role_attendance_rules is
  'Версии настройки должности «Отмечает приход» (миграция 492). Нет строк — отмечает. Пишет только role_set_marks_attendance.';
alter table public.role_attendance_rules enable row level security;
revoke all on public.role_attendance_rules from anon, authenticated;
grant select on public.role_attendance_rules to authenticated;
create policy role_attendance_rules_read on public.role_attendance_rules
  for select to authenticated
  using (venue_id = (select public.get_active_venue_id()));

-- Дата, с которой источник прихода задаёт только должность (личные правила не действуют).
-- Существующим заведениям — сегодняшняя рабочая дата, новым — дата создания настроек.
alter table public.payroll_settings add column role_marks_from date not null default current_date;
update public.payroll_settings ps set role_marks_from = private.crm_venue_today(ps.venue_id);
comment on column public.payroll_settings.role_marks_from is
 'С какого рабочего дня источник прихода задаёт только должность (role_attendance_rules); личные правила не действуют (миграция 492).';

-- Источник прихода сотрудника на день — тело из 470. До role_marks_from — как раньше (своё правило,
-- станция с station_marks_from, Quick Resto). С role_marks_from — должность не отмечает приход
-- («по графику»), иначе станция с station_marks_from, иначе Quick Resto; личные правила не учитываются.
create or replace function private.payroll_attendance_source(p_employee uuid,p_date date) returns text
 language sql stable security definer set search_path='' as $$
 select case when p_date >= (select ps.role_marks_from from public.payroll_employees e
     join public.payroll_settings ps on ps.account_id=e.account_id and ps.venue_id=e.venue_id where e.id=p_employee)
  then coalesce(
   (select 'schedule' from public.payroll_employees e
     join public.user_venue_roles m on m.user_id=e.local_user_id and m.venue_id=e.venue_id and m.status='active' and m.fired_at is null
     where e.id=p_employee and not e.casual
       and (select r.marks from public.role_attendance_rules r where r.venue_id=e.venue_id and r.role_id=m.role_id and r.valid_from<=p_date
            order by r.valid_from desc,r.created_at desc,r.id desc limit 1) is false),
   (select 'workstation' from public.payroll_employees e join public.payroll_settings ps on ps.account_id=e.account_id and ps.venue_id=e.venue_id
     where e.id=p_employee and ps.station_marks_from<=p_date),
   'quickresto')
  else coalesce(
   (select source from public.payroll_attendance_rules where employee_id=p_employee and valid_from<=p_date order by valid_from desc,created_at desc,id desc limit 1),
   (select 'workstation' from public.payroll_employees e join public.payroll_settings ps on ps.account_id=e.account_id and ps.venue_id=e.venue_id
     where e.id=p_employee and ps.station_marks_from<=p_date),
   'quickresto')
  end;
$$;
revoke all on function private.payroll_attendance_source(uuid,date) from public,anon,authenticated;

-- Личные правила больше не принимаются: источник задаёт должность.
create or replace function public.payroll_set_attendance_source(p_employee_id uuid,p_source text,p_valid_from date,p_reason text,p_expected_rule_id uuid default null)
returns uuid language plpgsql security definer set search_path='' as $$
begin
 raise exception 'Источник прихода задаётся должностью: откройте карточку должности → «Отмечает приход»';
end $$;
revoke all on function public.payroll_set_attendance_source(uuid,text,date,text,uuid) from public,anon;
grant execute on function public.payroll_set_attendance_source(uuid,text,date,text,uuid) to authenticated;

-- Перенос личных правил в должности. Должность отключается, если у ВСЕХ её штатных сотрудников
-- действующий источник — «по графику». Остальные расхождения — в NOTICE (владельцу решать).
do $$
declare r record; n int:=0; d text:='';
begin
 for r in
  with cur as (
   select e.id emp, e.name, e.venue_id, m.role_id, ro.name role_name,
    (select a.source from public.payroll_attendance_rules a where a.employee_id=e.id
      order by a.valid_from desc,a.created_at desc,a.id desc limit 1) src
   from public.payroll_employees e
   join public.user_venue_roles m on m.user_id=e.local_user_id and m.venue_id=e.venue_id and m.status='active' and m.fired_at is null
   join public.roles ro on ro.id=m.role_id
   where e.active and not e.casual)
  select venue_id, role_id, role_name,
   bool_and(coalesce(src,'')='schedule') all_schedule,
   string_agg(name||' ('||coalesce(src,'по умолчанию')||')',', ' order by name) filter (where src in ('schedule','excluded')) special
  from cur group by venue_id, role_id, role_name
 loop
  if r.all_schedule then
   insert into public.role_attendance_rules(venue_id,role_id,marks,valid_from)
   select r.venue_id,r.role_id,false,ps.role_marks_from from public.payroll_settings ps where ps.venue_id=r.venue_id;
   n:=n+1;
  elsif r.special is not null then
   d:=d||E'\n  '||r.role_name||': '||r.special;
  end if;
 end loop;
 raise notice 'Должностей переведено на «не отмечает приход»: %', n;
 if d<>'' then raise notice 'Личные правила «по графику»/«не учитывать» перестали действовать (в должности не все такие) — проверьте и настройте должности:%', d; end if;
end $$;

-- Включить/выключить «Отмечает приход» у должности активного заведения. Действует с
-- сегодняшней рабочей даты. Возвращает true, если настройка действительно изменилась.
create or replace function public.role_set_marks_attendance(p_role_id uuid, p_marks boolean)
returns boolean language plpgsql security definer set search_path = public, pg_catalog as $$
declare v uuid := public.get_active_venue_id(); cur boolean; today date;
begin
  if v is null or not public.has_permission('people.manage_roles') then
    raise exception 'Нет доступа к настройке должности';
  end if;
  if p_marks is null then raise exception 'Не указано, отмечает ли должность приход'; end if;
  if not exists (select 1 from public.roles r where r.id = p_role_id
    and (r.venue_id = v or (r.venue_id is null and r.code = 'owner'))) then
    raise exception 'Должность не найдена';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('role_marks:' || v::text || p_role_id::text, 0));
  today := private.crm_venue_today(v);
  select r.marks into cur from public.role_attendance_rules r
   where r.venue_id = v and r.role_id = p_role_id and r.valid_from <= today
   order by r.valid_from desc, r.created_at desc, r.id desc limit 1;
  if coalesce(cur, true) = p_marks then return false; end if;
  -- clock_timestamp: два переключения в один день (даже в одной транзакции) упорядочены по времени.
  insert into public.role_attendance_rules(venue_id, role_id, marks, valid_from, created_by, created_at)
  values (v, p_role_id, p_marks, today, auth.uid(), clock_timestamp());
  return true;
end $$;
revoke all on function public.role_set_marks_attendance(uuid, boolean) from public, anon;
grant execute on function public.role_set_marks_attendance(uuid, boolean) to authenticated;

-- Версии настройки по сотрудникам заведения — для расчёта источника в приложении. Строки есть
-- только у штатных сотрудников с учётной записью и должностью. Читает зарплата (payroll.view,
-- у своих — payroll.view_own) и сервер (service_role).
create or replace function public.payroll_role_mark_rules(p_venue uuid, p_employee uuid default null)
returns table(id uuid, employee_id uuid, valid_from date, marks boolean, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_catalog as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' and not coalesce(private.payroll_read(
      (select v.account_id from public.venues v where v.id = p_venue), p_venue, p_employee), false) then
    raise exception 'Нет доступа к зарплате';
  end if;
  return query
  select r.id, e.id, r.valid_from, r.marks, r.created_at
    from public.payroll_employees e
    join public.user_venue_roles m on m.user_id = e.local_user_id and m.venue_id = e.venue_id
      and m.status = 'active' and m.fired_at is null
    join public.role_attendance_rules r on r.venue_id = e.venue_id and r.role_id = m.role_id
   where e.venue_id = p_venue and not e.casual and (p_employee is null or e.id = p_employee);
end $$;
revoke all on function public.payroll_role_mark_rules(uuid, uuid) from public, anon;
grant execute on function public.payroll_role_mark_rules(uuid, uuid) to authenticated, service_role;

do $$
declare f text; o regrole;
begin
  if has_function_privilege('anon', 'public.role_set_marks_attendance(uuid,boolean)', 'execute')
     or not has_function_privilege('authenticated', 'public.role_set_marks_attendance(uuid,boolean)', 'execute')
     or has_function_privilege('anon', 'public.payroll_role_mark_rules(uuid,uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.payroll_role_mark_rules(uuid,uuid)', 'execute') then
    raise exception 'Права на функции «Отмечает приход» не применились';
  end if;
  if has_function_privilege('anon', 'private.payroll_attendance_source(uuid,date)', 'execute')
     or has_function_privilege('authenticated', 'private.payroll_attendance_source(uuid,date)', 'execute') then
    raise exception 'payroll_attendance_source открыта пользователям';
  end if;
  foreach f in array array['public.role_set_marks_attendance(uuid,boolean)', 'public.payroll_role_mark_rules(uuid,uuid)'] loop
    if not coalesce((select proconfig @> array['search_path=public, pg_catalog'] from pg_proc where oid = f::regprocedure), false) then
      raise exception '% без search_path', f;
    end if;
  end loop;
  select proowner::regrole into o from pg_proc where oid = 'public.role_set_marks_attendance(uuid,boolean)'::regprocedure;
  if not has_function_privilege(o, 'private.crm_venue_today(uuid)', 'execute') then
    raise exception 'Владелец % не может вызвать crm_venue_today — применяйте 492 под supabase_admin', o;
  end if;
  select proowner::regrole into o from pg_proc where oid = 'public.payroll_role_mark_rules(uuid,uuid)'::regprocedure;
  if not has_function_privilege(o, 'private.payroll_read(uuid,uuid,uuid)', 'execute') then
    raise exception 'Владелец % не может вызвать payroll_read', o;
  end if;
  -- Функции-вызыватели источника зовут его от имени своего владельца (как в 470).
  foreach f in array array['private.payroll_schedule_fact_guard()', 'private.payroll_generate_discipline()'] loop
    select proowner::regrole into o from pg_proc where oid = f::regprocedure;
    if not has_function_privilege(o, 'private.payroll_attendance_source(uuid,date)', 'execute') then
      raise exception 'Владелец % (%) не может вызвать payroll_attendance_source', f, o;
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
