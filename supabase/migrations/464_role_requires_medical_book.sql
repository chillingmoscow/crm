-- Медкнижка — требование должности, а не сотрудника.
--
-- Раньше «нужна ли медкнижка» отмечали у каждого сотрудника
-- (payroll_automation_people.medical_required, состояние «Не требуется»).
-- Теперь это свойство должности: roles.requires_medical_book. Сотрудник его
-- наследует — база сама держит medical_required равным флагу должности его
-- зарплатной карточки, поэтому правила (напоминания, штрафы, компенсация)
-- и снимок для них не меняются.
--
-- Начальные значения — по нынешним отметкам сотрудников: должность, где у
-- всех сотрудников с отметкой стоит «Не требуется», получает false; остальные
-- (и должности без сотрудников) — true. Системная должность владельца — false.
begin;

alter table public.roles
  add column if not exists requires_medical_book boolean not null default true;

comment on column public.roles.requires_medical_book is
  'Нужна ли медкнижка сотрудникам должности. Сотрудник наследует: payroll_automation_people.medical_required держится равным этому флагу.';

update public.roles r
   set requires_medical_book = false
 where r.venue_id is null
    or (exists (
          select 1 from public.payroll_employees e
            join public.payroll_automation_people p on p.employee_id = e.id
           where e.role_id = r.id and p.medical_required is not null)
        and not exists (
          select 1 from public.payroll_employees e
            join public.payroll_automation_people p on p.employee_id = e.id
           where e.role_id = r.id and p.medical_required));

-- Требование сотрудника = флаг должности его зарплатной карточки. Без
-- должности в карточке остаётся то, что записали (правила тогда ждут
-- подтверждения, как и раньше).
create or replace function private.payroll_medical_required_from_role()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  required boolean;
begin
  select r.requires_medical_book into required
    from public.payroll_employees e
    join public.roles r on r.id = e.role_id
   where e.id = new.employee_id;
  if found then
    new.medical_required := required;
  end if;
  return new;
end $$;

revoke all on function private.payroll_medical_required_from_role() from public, anon, authenticated;

drop trigger if exists payroll_medical_required_from_role on public.payroll_automation_people;
create trigger payroll_medical_required_from_role
  before insert or update on public.payroll_automation_people
  for each row execute function private.payroll_medical_required_from_role();

-- Флаг должности или должность в карточке поменялись — пересчитать
-- сотрудников (триггер выше выставит значение).
create or replace function private.payroll_medical_required_resync()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if tg_table_name = 'roles' then
    update public.payroll_automation_people p
       set medical_required = new.requires_medical_book
      from public.payroll_employees e
     where e.id = p.employee_id
       and e.role_id = new.id
       and p.medical_required is distinct from new.requires_medical_book;
  else
    update public.payroll_automation_people p
       set medical_required = p.medical_required
     where p.employee_id = new.id;
  end if;
  return null;
end $$;

revoke all on function private.payroll_medical_required_resync() from public, anon, authenticated;

drop trigger if exists payroll_medical_required_resync on public.roles;
create trigger payroll_medical_required_resync
  after update of requires_medical_book on public.roles
  for each row
  when (old.requires_medical_book is distinct from new.requires_medical_book)
  execute function private.payroll_medical_required_resync();

drop trigger if exists payroll_medical_required_resync on public.payroll_employees;
create trigger payroll_medical_required_resync
  after update of role_id on public.payroll_employees
  for each row
  when (old.role_id is distinct from new.role_id)
  execute function private.payroll_medical_required_resync();

-- Привести сотрудников к должностям сейчас.
update public.payroll_automation_people p
   set medical_required = r.requires_medical_book
  from public.payroll_employees e
  join public.roles r on r.id = e.role_id
 where e.id = p.employee_id
   and p.medical_required is distinct from r.requires_medical_book;

do $$
begin
  if exists (
    select 1 from public.payroll_automation_people p
      join public.payroll_employees e on e.id = p.employee_id
      join public.roles r on r.id = e.role_id
     where p.medical_required is distinct from r.requires_medical_book) then
    raise exception 'Требование медкнижки не совпало с должностью';
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
