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
-- трогаем; день в работе (`loading`) — тоже: его повторит плановая обработка.

begin;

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
       set state = 'pending', error = null
      from public.sales_settings s
     where s.venue_id = rec.venue_id
       and d.venue_id = rec.venue_id
       and d.account_id = s.account_id
       and d.business_date = ((rec.starts_at at time zone s.timezone) - make_interval(hours => s.day_start_hour))::date
       and d.state in ('complete', 'error')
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

commit;
