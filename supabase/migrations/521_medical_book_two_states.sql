-- Медкнижка: «Есть» или «Нет», без «Нужно уточнить».
--
-- «Нужно уточнить» (unknown) осталось от переноса из прежнего учёта и мешало:
-- по такому сотруднику не считались ни напоминания, ни штрафы. Теперь в базе
-- два состояния (present / missing), «Просрочена» экран выводит из срока.
-- Новому сотруднику должности с медкнижкой строка «Нет» заводится сразу.
--
-- Решение владельца 10.12.2026: тем, кто переходит из «Нужно уточнить»,
-- штраф за непредоставленную медкнижку не начисляется.
begin;

-- 1. Переход. По переходящим из «не сверено» штрафы задним числом не начисляем
-- (waived): за непредоставление — всем, кроме уже начисленных; за просрочку —
-- если срок к переходу уже прошёл.
with moved as (
  update public.payroll_automation_people p
     set medical_state = case when p.valid_until is null then 'missing' else 'present' end,
         medical_case_id = case when p.valid_until is null then p.medical_case_id else coalesce(p.medical_case_id, gen_random_uuid()) end,
         missing_fine_state = case when p.missing_fine_state = 'recorded' then 'recorded' else 'waived' end,
         expiry_fine_state = case when p.valid_until < current_date and p.expiry_fine_state <> 'recorded' then 'waived' else p.expiry_fine_state end,
         version = p.version + 1,
         updated_at = now()
   where p.medical_state = 'unknown'
  returning p.account_id, p.venue_id, p.employee_id, p.medical_state
)
insert into public.audit_logs(account_id, venue_id, user_id, action_code, entity_type, entity_id, details)
select m.account_id, m.venue_id, null, 'payroll.automation_person.updated', 'payroll_automation_person', m.employee_id,
       jsonb_build_object(
         'employee_name', e.name,
         'reason', '«Нужно уточнить» убрано; штраф за непредоставленную медкнижку при переходе не начисляется',
         'changes', jsonb_build_array(jsonb_build_object('field', 'medical_state', 'old', 'unknown', 'new', m.medical_state)))
  from moved m
  join public.payroll_employees e on e.id = m.employee_id;

alter table public.payroll_automation_people alter column medical_state set default 'missing';
alter table public.payroll_automation_people drop constraint payroll_automation_people_medical_state_check;
alter table public.payroll_automation_people
  add constraint payroll_automation_people_medical_state_check check (medical_state in ('missing', 'present'));

-- 2. Строка медкнижки для действующего сотрудника должности с медкнижкой:
-- «Нет», а если срок уже записан в личной карточке — «Есть» с этим сроком
-- (прошедший срок задним числом не штрафуем).
create or replace function private.payroll_medical_ensure_row(p_employee uuid)
returns void
language sql
security definer
set search_path = public, pg_catalog
as $$
  insert into public.payroll_automation_people(
    employee_id, account_id, venue_id, hired_on, medical_state, medical_case_id, valid_until,
    reimbursement_state, missing_fine_state, expiry_fine_state, legacy_reconciled)
  select e.id, e.account_id, e.venue_id,
         coalesce(d.employment_date, e.hired_on),
         case when d.medical_book_date is null then 'missing' else 'present' end,
         case when d.medical_book_date is null then null else gen_random_uuid() end,
         d.medical_book_date,
         'not_recorded', 'not_recorded',
         case when d.medical_book_date < current_date then 'waived' else 'not_recorded' end,
         true
    from public.payroll_employees e
    join public.roles r on r.id = e.role_id and r.requires_medical_book
    left join public.staff_account_details d on d.account_id = e.account_id and d.user_id = e.local_user_id
   where e.id = p_employee and e.active
  on conflict (employee_id) do nothing
$$;
revoke all on function private.payroll_medical_ensure_row(uuid) from public, anon, authenticated;

create or replace function private.payroll_medical_ensure_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if tg_table_name = 'roles' then
    perform private.payroll_medical_ensure_row(e.id) from public.payroll_employees e where e.role_id = new.id;
  else
    perform private.payroll_medical_ensure_row(new.id);
  end if;
  return null;
end $$;
revoke all on function private.payroll_medical_ensure_trigger() from public, anon, authenticated;

create trigger payroll_medical_ensure
  after insert on public.payroll_employees
  for each row execute function private.payroll_medical_ensure_trigger();
-- Без списка колонок: role_id часто ставит BEFORE-триггер (246) при назначении
-- модели оплаты, и `update of role_id` такое изменение не видит.
create trigger payroll_medical_ensure_changed
  after update on public.payroll_employees
  for each row
  when (old.role_id is distinct from new.role_id or old.active is distinct from new.active)
  execute function private.payroll_medical_ensure_trigger();
create trigger payroll_medical_ensure
  after update of requires_medical_book on public.roles
  for each row
  when (new.requires_medical_book and not old.requires_medical_book)
  execute function private.payroll_medical_ensure_trigger();

select private.payroll_medical_ensure_row(e.id) from public.payroll_employees e where e.active;

-- 3. Правка в личной карточке больше не сбрасывает состояние в «не проверено»:
-- есть срок — «Есть», срок убрали — «Нет». Номер и дата приёма состояние не меняют.
create or replace function private.payroll_automation_medical_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  e record;
  before_row public.payroll_automation_people;
  date_changed boolean;
  row_date_changed boolean;
  number_changed boolean;
  hired_changed boolean;
  new_book boolean;
begin
  date_changed := case when tg_op = 'INSERT' then new.medical_book_date is not null
                       else old.medical_book_date is distinct from new.medical_book_date end;
  number_changed := tg_op = 'UPDATE' and old.medical_book_number is distinct from new.medical_book_number;
  for e in select id, venue_id, name from public.payroll_employees
            where account_id = new.account_id and local_user_id = new.user_id loop
    perform pg_advisory_xact_lock(hashtextextended('payroll-automation:' || e.venue_id::text, 0));
    select * into before_row from public.payroll_automation_people where employee_id = e.id for update;
    if before_row.employee_id is null then continue; end if;
    hired_changed := before_row.hired_on is distinct from new.employment_date;
    -- Строка уже совпадает со сроком (её только что записал редактор медкнижки) — не трогаем.
    row_date_changed := date_changed and (before_row.valid_until is distinct from new.medical_book_date
      or before_row.medical_state <> case when new.medical_book_date is null then 'missing' else 'present' end);
    if not (row_date_changed or number_changed or hired_changed) then continue; end if;
    -- Продление через личную карточку: прежняя книжка истекла или по ней уже
    -- решён штраф — это новый период, и о его окончании снова напоминаем.
    new_book := coalesce(row_date_changed
      and new.medical_book_date > current_date
      and new.medical_book_date > before_row.valid_until
      and (before_row.valid_until < current_date or before_row.expiry_fine_state <> 'not_recorded'), false);
    update public.payroll_automation_people p
       -- Пустая дата приёма в личной карточке не стирает дату из зарплаты;
       -- стёртую человеком — убираем.
       set hired_on = case when new.employment_date is null and (tg_op = 'INSERT' or old.employment_date is null)
                           then p.hired_on else new.employment_date end,
           medical_state = case when not row_date_changed then p.medical_state
                                when new.medical_book_date is null then 'missing' else 'present' end,
           expiry_fine_state = case when new_book then 'not_recorded' else p.expiry_fine_state end,
           medical_case_id = case when new_book then gen_random_uuid()
                                  when row_date_changed and new.medical_book_date is not null
                                  then coalesce(p.medical_case_id, gen_random_uuid()) else p.medical_case_id end,
           valid_until = case when row_date_changed then new.medical_book_date else p.valid_until end,
           examined_on = case when new_book or row_date_changed and (new.medical_book_date is null or p.examined_on > new.medical_book_date)
                              then null else p.examined_on end,
           version = p.version + 1,
           updated_at = now(),
           updated_by = auth.uid()
     where p.employee_id = e.id;
    insert into public.audit_logs(account_id, venue_id, user_id, action_code, entity_type, entity_id, details)
    values (new.account_id, e.venue_id, auth.uid(), 'payroll.automation_person.updated', 'payroll_automation_person', e.id,
      jsonb_build_object('employee_name', e.name, 'reason', 'Документ изменён в карточке сотрудника',
        'changes', jsonb_build_array(jsonb_build_object('field', 'valid_until', 'old', before_row.valid_until,
          'new', case when row_date_changed then new.medical_book_date else before_row.valid_until end))));
  end loop;
  return new;
end $$;
revoke all on function private.payroll_automation_medical_changed() from public, anon, authenticated;

-- Проверка результата.
do $$
declare fn text;
begin
  if exists (select 1 from public.payroll_automation_people where medical_state = 'unknown') then
    raise exception 'Остались строки «не сверено»';
  end if;
  foreach fn in array array[
    'private.payroll_medical_ensure_row(uuid)',
    'private.payroll_medical_ensure_trigger()',
    'private.payroll_automation_medical_changed()'] loop
    if has_function_privilege('anon', fn, 'execute') or has_function_privilege('authenticated', fn, 'execute') then
      raise exception 'Функция % открыта пользователям', fn;
    end if;
  end loop;
end $$;

commit;
