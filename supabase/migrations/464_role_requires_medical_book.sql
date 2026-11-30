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

-- Требование медкнижки решает, начисляются ли штрафы и компенсация, поэтому
-- менять его может только тот, кто настраивает зарплату. Сервисные запуски
-- (без пользователя) не ограничены.
create or replace function private.roles_guard_medical_book()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if (select auth.uid()) is not null and not public.has_permission('payroll.configure') then
    raise exception 'Требование медкнижки меняет только тот, кто настраивает зарплату';
  end if;
  return new;
end $$;

revoke all on function private.roles_guard_medical_book() from public, anon, authenticated;

drop trigger if exists roles_guard_medical_book on public.roles;
create trigger roles_guard_medical_book
  before update of requires_medical_book on public.roles
  for each row
  when (old.requires_medical_book is distinct from new.requires_medical_book)
  execute function private.roles_guard_medical_book();

-- Новая должность сразу без медкнижки — то же решение.
drop trigger if exists roles_guard_medical_book_insert on public.roles;
create trigger roles_guard_medical_book_insert
  before insert on public.roles
  for each row
  when (not new.requires_medical_book)
  execute function private.roles_guard_medical_book();

-- Сохранение медкнижки из карточки (тело — из 281).
create or replace function public.payroll_save_employee_medical(p_employee uuid,p_version integer,p_medical jsonb,p_number text,p_expected_number text,p_expected_until date) returns void
language plpgsql security definer set search_path = public, pg_catalog as $$
declare role_required boolean;a uuid;v uuid;u uuid;p public.payroll_automation_people;payload jsonb;renewal boolean;expiry_state text;reviewed boolean;today date;compensation text;
begin
 select s.a,s.v,s.u into a,v,u from private.payroll_scope('payroll.configure') s;
 perform pg_advisory_xact_lock(hashtextextended('payroll-automation:'||v,0));
 if not exists(select 1 from public.payroll_employees where id=p_employee and account_id=a and venue_id=v) then raise exception 'Сотрудник недоступен';end if;
 select * into p from public.payroll_automation_people where employee_id=p_employee for update;
 if p_version is distinct from coalesce(p.version,0) then raise exception 'Медкнижка изменена. Обновите карточку';end if;
 if jsonb_typeof(p_medical) is distinct from 'object' or p_medical-array['medical_required','medical_state','examined_on','valid_until']<>'{}'::jsonb or not(p_medical ?& array['medical_required','medical_state','examined_on','valid_until']) then raise exception 'Проверьте данные медкнижки';end if;
 -- 464: требование — от должности карточки. Подставляем до сохранения, чтобы
 -- и строка, и журнал изменений видели одно и то же значение.
 select r.requires_medical_book into role_required from public.payroll_employees e join public.roles r on r.id=e.role_id where e.id=p_employee;
 if found then p_medical:=jsonb_set(p_medical,'{medical_required}',to_jsonb(role_required));end if;
 today:=(now() at time zone coalesce((select timezone from public.venues where id=v),'Europe/Moscow'))::date;
 -- A fresh native card has no legacy compensation to reconcile. Imported
 -- unknown/cancelled cases stay held; a consumed effect always wins.
 compensation:=case
  when p.reimbursement_state='recorded' or exists(select 1 from public.payroll_automation_effects where account_id=a and employee_id=p_employee and decision->>'rule'='medical_reimbursement') then 'recorded'
  when p.reimbursement_state='unknown' and not exists(select 1 from public.payroll_events where account_id=a and venue_id=v and employee_id=p_employee and action='automation_source_imported' and details->>'legacy_employee_id' is not null) then 'not_recorded'
  else coalesce(p.reimbursement_state,'not_recorded') end;
 renewal:=coalesce(p_medical->>'medical_state'='present' and (p_medical->>'valid_until')::date>today and (
  ((p_medical->>'examined_on')::date>p.examined_on and (p_medical->>'valid_until')::date>p.valid_until)
  or (p.medical_case_id is not null and p.medical_state='unknown' and p.examined_on is null and p_medical->>'examined_on' is not null)),false);
 expiry_state:=case when renewal or (p_medical->>'medical_state'='present' and (p_medical->>'valid_until')::date>today and p.expiry_fine_state='unknown') then 'not_recorded' else coalesce(p.expiry_fine_state,'not_recorded') end;
 reviewed:=coalesce(p.legacy_reconciled,false) or (p.employee_id is null and p_medical->>'medical_state' in ('missing','present')) or (p_medical->>'medical_state'='present' and compensation in ('recorded','not_recorded') and expiry_state in ('recorded','not_recorded','waived'));
 payload:=p_medical||jsonb_build_object('reimbursement_state',compensation,'new_medical_case',renewal,'legacy_reconciled',coalesce(reviewed,false),'missing_fine_state',coalesce(p.missing_fine_state,'not_recorded'),'expiry_fine_state',expiry_state);
 perform public.payroll_save_employee_medical_source(p_employee,p_version,payload,p_number,p_expected_number,p_expected_until);
end $$;

-- Счётчик у «Люди» в меню (тело — из 144): медкнижка считается, только если
-- она нужна должности сотрудника в этом заведении.
create or replace function public.count_venue_staff_attention(p_venue_id uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  with msk_today as (
    -- «Сегодня» в Москве (UTC+3). См. timezone-комментарий в 144.
    select (now() at time zone 'Europe/Moscow')::date as d
  )
  select count(*)::integer
  from public.user_venue_roles uvr
  join public.profiles p on p.id = uvr.user_id
  join public.venues   v on v.id = uvr.venue_id
  left join public.roles r on r.id = uvr.role_id
  left join public.staff_account_details sad
    on sad.account_id = v.account_id and sad.user_id = uvr.user_id
  cross join msk_today
  where uvr.venue_id = p_venue_id
    and uvr.status   = 'active'
    -- caller должен сам быть активным членом этого venue
    and exists (
      select 1
      from public.user_venue_roles caller_uvr
      where caller_uvr.user_id = (select auth.uid())
        and caller_uvr.venue_id = p_venue_id
        and caller_uvr.status   = 'active'
    )
    and (
      -- ДР в ближайшие 7 дней (включая сегодня) — сравниваем MM-DD.
      (
        p.birth_date is not null
        and exists (
          select 1
          from generate_series(0, 7) as d
          where to_char(p.birth_date, 'MM-DD')
              = to_char(msk_today.d + (d || ' days')::interval, 'MM-DD')
        )
      )
      or
      -- Медкнижка нужна должности и просрочена или истекает в ближайшие 30 дней.
      (
        coalesce(r.requires_medical_book, false)
        and sad.medical_book_date is not null
        and sad.medical_book_date <= msk_today.d + interval '30 days'
      )
    );
$$;

do $$
declare
  f regprocedure;
begin
  foreach f in array array[
    'private.payroll_medical_required_from_role()'::regprocedure,
    'private.payroll_medical_required_resync()'::regprocedure,
    'private.roles_guard_medical_book()'::regprocedure
  ] loop
    if has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE') then
      raise exception 'Миграция 464: % доступна anon/authenticated — применяйте от supabase_admin', f;
    end if;
  end loop;
  if not has_function_privilege('authenticated', 'public.payroll_save_employee_medical(uuid,integer,jsonb,text,text,date)', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.count_venue_staff_attention(uuid)', 'EXECUTE') then
    raise exception 'Миграция 464: пропало право authenticated на сохранение медкнижки или счётчик';
  end if;
end $$;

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
