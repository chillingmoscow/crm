-- Правка опубликованной смены сразу ставит её рабочий день в пересчёт зарплаты.
--
-- Статус отметки Quick Resto («Без графика», «Подтверждена», «Нет отметки»)
-- записывается при обработке рабочего дня (src/lib/payroll/sync.ts). Раньше
-- смену, поставленную после отметки, видела только плановая обработка: текущий
-- день — раз в 15 минут, прошедшие — никогда. Управляющий ставил сотрудника в
-- смену, а «Без графика» висело в расписании и на «Сверке отметок»
-- (Эрик Усманов, 29.11.2026).
--
-- Теперь любое изменение опубликованной смены, от которого зависит сверка
-- (кто, когда, должность, публикация), переводит уже обработанный день в
-- `pending`; обработчик зарплаты (раз в минуту) пересчитывает его. Дни без
-- строки в payroll_source_days (будущие, до начала учёта) и закрытые месяцы не
-- трогаем. День, который прямо сейчас считается (`loading`), уже прочитал
-- прежние смены, а сменить его состояние нельзя — сорвётся аренда обработчика.
-- Поэтому ему ставится флаг resync_requested: когда обработка закончится,
-- день сам вернётся в `pending` и посчитается ещё раз.

begin;

alter table public.payroll_source_days
  add column if not exists resync_requested boolean not null default false;

-- Обработка закончилась, а во время неё смены дня поменялись — ещё раз.
create or replace function private.payroll_source_day_resync()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
begin
  if old.state = 'loading' and new.state in ('complete', 'error') and old.resync_requested then
    new.state := 'pending';
    new.error := null;
    new.resync_requested := false;
  end if;
  return new;
end $$;
revoke all on function private.payroll_source_day_resync() from public, anon, authenticated;

drop trigger if exists payroll_source_day_resync on public.payroll_source_days;
create trigger payroll_source_day_resync
  before update of state on public.payroll_source_days
  for each row execute function private.payroll_source_day_resync();

create or replace function private.payroll_requeue_shift_day()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  rec record;
begin
  if tg_op = 'UPDATE'
     and old.published is not distinct from new.published
     and old.user_id is not distinct from new.user_id
     and old.payroll_employee_id is not distinct from new.payroll_employee_id
     and old.starts_at is not distinct from new.starts_at
     and old.ends_at is not distinct from new.ends_at
     and old.role_id is not distinct from new.role_id
     and old.department_id is not distinct from new.department_id
     and old.venue_id is not distinct from new.venue_id then
    return null;
  end if;

  for rec in
    select x.venue_id, x.starts_at
      from (
        select new.venue_id, new.starts_at, new.published where tg_op <> 'DELETE'
        union all
        select old.venue_id, old.starts_at, old.published where tg_op <> 'INSERT'
      ) x
     where x.published
  loop
    update public.payroll_source_days d
       set state = case when d.state = 'loading' then d.state else 'pending' end,
           error = case when d.state = 'loading' then d.error else null end,
           resync_requested = (d.state = 'loading')
      from public.sales_settings s
     where s.venue_id = rec.venue_id
       and d.venue_id = rec.venue_id
       and d.account_id = s.account_id
       and d.business_date = ((rec.starts_at at time zone s.timezone) - make_interval(hours => s.day_start_hour))::date
       and d.state in ('complete', 'error', 'loading')
       and not exists (
         select 1 from public.payroll_periods p
          where p.venue_id = d.venue_id
            and p.month = date_trunc('month', d.business_date)::date
            and p.status <> 'draft'
       );
  end loop;
  return null;
end $$;

revoke all on function private.payroll_requeue_shift_day() from public, anon, authenticated;

drop trigger if exists payroll_requeue_shift_day on public.schedule_shifts;
create trigger payroll_requeue_shift_day
  after insert or update or delete on public.schedule_shifts
  for each row execute function private.payroll_requeue_shift_day();

-- REVOKE от роли-не-владельца молча ничего не меняет: проверяем итог.
do $$
begin
  if has_function_privilege('authenticated', 'private.payroll_requeue_shift_day()', 'execute')
     or has_function_privilege('anon', 'private.payroll_requeue_shift_day()', 'execute')
     or has_function_privilege('authenticated', 'private.payroll_source_day_resync()', 'execute')
     or has_function_privilege('anon', 'private.payroll_source_day_resync()', 'execute') then
    raise exception 'Пересчёт дня по смене: служебные функции доступны пользователю';
  end if;
end $$;

commit;
