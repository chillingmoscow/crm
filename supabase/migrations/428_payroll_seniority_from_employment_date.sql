-- Стаж — от «Даты трудоустройства» в карточке сотрудника (Павел, 29.11.2026).
--
-- Надбавку за стаж расчёт считает от payroll_employees.hired_on. Эта дата жила
-- отдельно от даты в карточке: у Кристине Мелконян в зарплате осталась дата
-- первого приёма из старой таблицы (25.07.2025), хотя в карточке стоит дата
-- возвращения 01.11.2026 — и ей шла надбавка за год с лишним стажа.
--
-- Теперь:
-- 1. Изменение даты трудоустройства в карточке переносится в зарплату всех
--    заведений аккаунта, где человек есть в учёте, — с записью в журнале и
--    пересчётом незакрытых дней с новой даты (как правка даты приёма в 244).
-- 2. Возврат уволенного («Восстановить») ставит дату трудоустройства на день
--    возврата: стаж после увольнения начинается заново — это мотивация
--    оставаться в команде. Увольнение, отменённое в тот же день, стаж не
--    сбрасывает.
-- 3. Разовая сверка: у кого дата в карточке есть и расходится с зарплатой,
--    берём дату карточки (на проде — только Кристине Мелконян).
--
-- Применять от supabase_admin, без `psql -1` (свои begin/commit).

begin;

create or replace function private.payroll_sync_hired_on(p_account uuid, p_user uuid, p_date date, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare e record;
begin
  if p_date is null then return; end if;
  for e in
    update public.payroll_employees x
       set hired_on = p_date
      from public.payroll_employees prev
     where prev.id = x.id
       and x.account_id = p_account and x.local_user_id = p_user
       and x.hired_on is distinct from p_date
    returning x.id, x.venue_id, x.name, prev.hired_on as old_date
  loop
    insert into public.audit_logs (account_id, venue_id, user_id, action_code, entity_type, entity_id, details)
    values (p_account, e.venue_id, (select auth.uid()), 'payroll.employee.hired_on_synced', 'payroll_employee', e.id,
      jsonb_build_object('employee_id', e.id, 'employee_name', e.name, 'reason', p_reason,
        'changes', jsonb_build_array(jsonb_build_object('field', 'hired_on', 'old', e.old_date, 'new', p_date))));
    -- Незакрытые дни с новой даты считаются заново: стаж и оклад от неё.
    update public.payroll_source_days d
       set state = 'pending', error = null
     where d.account_id = p_account and d.venue_id = e.venue_id
       and d.business_date >= p_date
       and d.state in ('complete', 'error')
       and not exists (
         select 1 from public.payroll_periods p
          where p.venue_id = d.venue_id
            and p.month = date_trunc('month', d.business_date)::date
            and p.status <> 'draft'
       );
  end loop;
end $$;
revoke all on function private.payroll_sync_hired_on(uuid, uuid, date, text) from public, anon, authenticated;

-- ── 1. Дата в карточке → дата приёма в зарплате ───────────
create or replace function private.payroll_employment_date_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if new.employment_date is null
     or (tg_op = 'UPDATE' and old.employment_date is not distinct from new.employment_date) then
    return null;
  end if;
  perform private.payroll_sync_hired_on(new.account_id, new.user_id, new.employment_date,
    'Дата трудоустройства изменена в карточке сотрудника');
  return null;
end $$;
revoke all on function private.payroll_employment_date_changed() from public, anon, authenticated;

drop trigger if exists payroll_employment_date_changed on public.staff_account_details;
create trigger payroll_employment_date_changed
  after insert or update of employment_date on public.staff_account_details
  for each row execute function private.payroll_employment_date_changed();

-- ── 2. Возврат уволенного — стаж с нуля ───────────────────
create or replace function private.staff_rehire_resets_employment_date()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  a uuid := public.venue_account_id(new.venue_id);
  tz text;
  today date;
begin
  if not (old.status = 'fired' and new.status = 'active') or a is null then return null; end if;
  select coalesce(v.timezone, 'Europe/Moscow') into tz from public.venues v where v.id = new.venue_id;
  today := (now() at time zone coalesce(tz, 'Europe/Moscow'))::date;
  -- Увольнение, отменённое в тот же день, — ошибка, а не перерыв в работе.
  if old.fired_at is not null and (old.fired_at at time zone coalesce(tz, 'Europe/Moscow'))::date >= today then
    return null;
  end if;
  insert into public.staff_account_details (account_id, user_id, employment_date)
  values (a, new.user_id, today)
  on conflict (account_id, user_id) do update set employment_date = excluded.employment_date
   where public.staff_account_details.employment_date is distinct from excluded.employment_date;
  return null;
end $$;
revoke all on function private.staff_rehire_resets_employment_date() from public, anon, authenticated;

drop trigger if exists staff_rehire_resets_employment_date on public.user_venue_roles;
create trigger staff_rehire_resets_employment_date
  after update of status on public.user_venue_roles
  for each row execute function private.staff_rehire_resets_employment_date();

-- ── 3. Разовая сверка расхождений ─────────────────────────
do $$
declare r record;
begin
  for r in
    select distinct d.account_id, d.user_id, d.employment_date
      from public.staff_account_details d
      join public.payroll_employees e on e.account_id = d.account_id and e.local_user_id = d.user_id
     where d.employment_date is not null and e.hired_on is distinct from d.employment_date
  loop
    perform private.payroll_sync_hired_on(r.account_id, r.user_id, r.employment_date,
      'Стаж считается от даты трудоустройства в карточке сотрудника');
  end loop;
end $$;

do $$
begin
  if has_function_privilege('authenticated', 'private.payroll_sync_hired_on(uuid, uuid, date, text)', 'execute')
     or has_function_privilege('authenticated', 'private.payroll_employment_date_changed()', 'execute')
     or has_function_privilege('authenticated', 'private.staff_rehire_resets_employment_date()', 'execute') then
    raise exception 'Стаж: служебные функции доступны пользователю';
  end if;
end $$;

commit;
