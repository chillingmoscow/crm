-- Права должности: «своё» — настоящие права, шаблон у должности.
-- Дизайн — docs/superpowers/specs/2026-11-30-role-permissions-redesign-design.md.
--
-- Что меняется:
--   * payroll.view_own «Видит свою зарплату»: без него сотрудник не видит своих строк
--     зарплаты. Раньше свои строки отдавались всем без права;
--   * sales.view_own_upsells «Видит свои допродажи»: своя прибавка за допродажи по дням,
--     через узкую функцию sales_my_upsells — без выручки смен и чужих сумм;
--   * оба права выдаются всем существующим должностям (никто не теряет того, что видел)
--     и должностям, которые заводятся новому заведению по умолчанию;
--   * roles.permission_template — какой шаблон прав выбран у должности.
--
-- Функции зарплаты держат search_path = '' (как в 244/355): все имена в них полные.

begin;

-- 1. Права.
insert into public.permissions(code, module, description) values
  ('payroll.view_own', 'payroll', 'Видит свою зарплату'),
  ('sales.view_own_upsells', 'sales', 'Видит свои допродажи')
on conflict (code) do update set module = excluded.module, description = excluded.description;

insert into public.role_permissions(role_id, permission_id, granted)
select r.id, p.id, true
  from public.roles r
  cross join public.permissions p
 where p.code in ('payroll.view_own', 'sales.view_own_upsells')
on conflict (role_id, permission_id) do update set granted = true;

-- 2. Свои строки зарплаты — только с правом.
-- payroll_my_employee_ids — карточки зарплаты самого пользователя в активном заведении,
-- без проверки права: на них опираются и зарплата, и свои допродажи.
create function private.payroll_my_employee_ids()
returns uuid[]
language sql
stable
security definer
set search_path = ''
set row_security = off
as $$
  select coalesce(array_agg(employee.id), '{}'::uuid[])
  from public.payroll_employees employee
  join public.user_venue_roles membership
    on membership.user_id = employee.local_user_id
   and membership.venue_id = employee.venue_id
  where employee.local_user_id = (select auth.uid())
    and employee.account_id = public.get_active_account_id()
    and employee.venue_id = public.get_active_venue_id()
    and membership.status = 'active'
    and membership.fired_at is null
$$;
revoke all on function private.payroll_my_employee_ids() from public, anon, authenticated;
grant execute on function private.payroll_my_employee_ids() to service_role;

-- Политики payroll_*_read (355, 383, 398) сравнивают employee_id с этой функцией.
create or replace function private.payroll_own_employee_ids()
returns uuid[]
language sql
stable
security definer
set search_path = ''
set row_security = off
as $$
  select case when public.has_permission('payroll.view_own')
    then private.payroll_my_employee_ids()
    else '{}'::uuid[] end
$$;
revoke all on function private.payroll_own_employee_ids() from public, anon;
grant execute on function private.payroll_own_employee_ids() to authenticated, service_role;

-- Storage и RPC зарплаты (248, 252, 255, 382) идут через payroll_read.
create or replace function private.payroll_read(a uuid, v uuid, e uuid default null)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
set row_security = off
as $$
begin
 if a is distinct from public.get_active_account_id() or v is distinct from public.get_active_venue_id() then return false;end if;
 if public.has_permission('payroll.view') then return true;end if;
 if e is null or not public.has_permission('payroll.view_own') then return false;end if;
 return exists(select 1 from public.payroll_employees employee join public.user_venue_roles membership on membership.user_id=employee.local_user_id and membership.venue_id=employee.venue_id where employee.id=e and employee.account_id=a and employee.venue_id=v and employee.local_user_id=auth.uid() and membership.status='active' and membership.fired_at is null);
end $$;
revoke all on function private.payroll_read(uuid, uuid, uuid) from public, anon;
grant execute on function private.payroll_read(uuid, uuid, uuid) to authenticated, service_role;

-- 3. Свои допродажи: прибавка за допродажи (компоненты «extra») из своих начислений
-- за месяц, по дням. Оклад месяца и корректировки — не смены, их нет. known = false —
-- сумма какой-то доли не посчитана: amount тогда null, а не ноль.
create function public.sales_my_upsells(p_month date)
returns table(business_date date, amount numeric, known boolean)
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  v_from date := date_trunc('month', p_month)::date;
begin
  if p_month is null then raise exception 'Не указан месяц'; end if;
  if not public.has_permission('sales.view_own_upsells') then
    raise exception 'Нет доступа к своим допродажам';
  end if;
  return query
  select a.business_date,
         case when bool_and(c->>'amount' is not null) then sum((c->>'amount')::numeric) end,
         bool_and(c->>'amount' is not null)
    from public.payroll_accruals a
    cross join lateral jsonb_array_elements(a.components) c
   where a.employee_id = any (private.payroll_my_employee_ids())
     and a.business_date >= v_from
     and a.business_date < (v_from + interval '1 month')::date
     and coalesce(a.calculation_snapshot->>'kind', '') not in ('monthly', 'adjustment')
     and c->>'kind' = 'extra'
   group by a.business_date
   order by a.business_date;
end $$;
revoke all on function public.sales_my_upsells(date) from public, anon;
grant execute on function public.sales_my_upsells(date) to authenticated, service_role;

-- 4. Шаблон прав у должности.
alter table public.roles add column permission_template text
  check (permission_template in ('employee', 'hostess', 'senior', 'manager', 'accountant'));
comment on column public.roles.permission_template is
  'Шаблон прав, выбранный у должности (null — не выбран). Расхождение с шаблоном считает приложение';

-- 5. Должности нового заведения тоже получают «своё». Прежнее тело (375) остаётся под
-- именем seed_default_venue_roles_presets; seed_default_venue_roles_impl зовёт его и
-- дописывает оба права. Кто дальше меняет набор должностей — правит presets.
alter function public.seed_default_venue_roles_impl(uuid) rename to seed_default_venue_roles_presets;
revoke all on function public.seed_default_venue_roles_presets(uuid) from public, anon, authenticated;

create function public.seed_default_venue_roles_impl(p_venue_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  -- Как и presets: у заведения с должностями ничего не делаем. Иначе любой сотрудник
  -- через публичную seed_default_venue_roles вернул бы снятые с должностей права.
  if exists (select 1 from public.roles where venue_id = p_venue_id) then
    return;
  end if;
  perform public.seed_default_venue_roles_presets(p_venue_id);
  insert into public.role_permissions(role_id, permission_id, granted)
  select r.id, p.id, true
    from public.roles r
    cross join public.permissions p
   where r.venue_id = p_venue_id
     and p.code in ('payroll.view_own', 'sales.view_own_upsells')
  on conflict (role_id, permission_id) do update set granted = true;
end $$;
revoke all on function public.seed_default_venue_roles_impl(uuid) from public, anon, authenticated;
grant execute on function public.seed_default_venue_roles_impl(uuid) to service_role;

-- 5б. Должности, которые заводятся мимо экрана «Должности» (импорт из Quick Resto при
-- подключении, найм кандидата на новую должность без образца), тоже получают «своё»:
-- раньше своя зарплата была видна без права. Уже существующую строку (в том числе снятое
-- вручную право, granted = false) не трогаем.
create function public.grant_own_role_permissions(p_role_id uuid)
returns void
language sql
security definer
set search_path = public, pg_catalog
as $$
  insert into public.role_permissions(role_id, permission_id, granted)
  select p_role_id, p.id, true
    from public.permissions p
   where p.code in ('payroll.view_own', 'sales.view_own_upsells')
  on conflict (role_id, permission_id) do nothing
$$;
revoke all on function public.grant_own_role_permissions(uuid) from public, anon, authenticated;
grant execute on function public.grant_own_role_permissions(uuid) to service_role;

-- Найм кандидата на новую должность (261): без образца — «своё». Тело — из 261.
create or replace function public.candidate_create_role(p_venue uuid,p_input jsonb) returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare a uuid:=public.get_active_account_id();u uuid:=auth.uid();r uuid;m uuid;valid date:=(p_input->>'valid_from')::date;label text:=trim(p_input->>'name');template uuid:=nullif(p_input->>'copy_role_id','')::uuid;
begin
 if not private.candidate_access(a,true) or not exists(select 1 from public.venues where id=p_venue and account_id=a and archived_at is null) or not private.candidate_venue_permission(u,p_venue,'people.manage_roles') or not private.candidate_venue_permission(u,p_venue,'payroll.configure') then raise exception 'Нет прав создавать должности и условия оплаты в этом заведении';end if;
 if coalesce((p_input->>'monthly_amount')::numeric,-1)<0 or (p_input->>'monthly_amount')::numeric>1000000000 then raise exception 'Некорректный оклад';end if;
 if jsonb_typeof(p_input->'rates') is distinct from 'object' then raise exception 'Некорректные ставки';end if;
 if exists(select 1 from jsonb_each(p_input->'rates') counts cross join lateral jsonb_each(counts.value) days where coalesce((days.value->>'base')::numeric,-1)<0 or coalesce((days.value->>'percent')::numeric,-1)<0 or (days.value->>'percent')::numeric>100) then raise exception 'Проверьте ставки и проценты';end if;
 if length(label) not between 2 and 100 or valid is null or extract(day from valid)<>1 then raise exception 'Укажите название и первое число месяца начала условий';end if;
 if template is not null and not exists(select 1 from public.roles where id=template and venue_id=p_venue and archived_at is null) then raise exception 'Образец должности недоступен';end if;
 insert into public.roles(venue_id,name,code,icon,icon_color) values(p_venue,label,'custom_'||replace(gen_random_uuid()::text,'-',''),'user','blue') returning id into r;
 if template is not null then insert into public.role_permissions(role_id,permission_id,granted) select r,permission_id,granted from public.role_permissions where role_id=template on conflict do nothing;
 else perform public.grant_own_role_permissions(r);end if;
 insert into public.payroll_models(account_id,venue_id,name,role_name,role_id,is_role_default,basis,monthly_amount,tips,experience,quickresto_role_id) values(a,p_venue,label,label,r,true,coalesce(p_input->>'basis','none'),0,coalesce((p_input->>'tips')::boolean,false),false,nullif(p_input->>'quickresto_role_id','')::bigint) returning id into m;
 insert into public.payroll_rule_versions(account_id,venue_id,model_id,valid_from,rates,experience_steps,monthly_amount,tenure_requires_exam,config,created_by,change_reason)
 values(a,p_venue,m,valid,coalesce(p_input->'rates','{}'),'{}',coalesce((p_input->>'monthly_amount')::numeric,0),true,
 jsonb_build_object('basis',coalesce(p_input->>'basis','none'),'tips',coalesce((p_input->>'tips')::boolean,false),'shift_pay',coalesce((p_input->>'shift_pay')::boolean,false),'experience',false,'extras_enabled',false,'knowledge_amount',coalesce((p_input->>'knowledge_amount')::numeric,0),'food_amount',coalesce((p_input->>'food_amount')::numeric,0),'cleaner_bonus',0),u,'Новая должность при найме кандидата');
 return r;
end $$;
revoke all on function public.candidate_create_role(uuid,jsonb) from public,anon;
grant execute on function public.candidate_create_role(uuid,jsonb) to authenticated;

-- 6. Комментарий к записи зарплаты (staff.payroll_comment, команда записи зарплаты 382)
-- не уходит тому, кто не видит ни своей зарплаты, ни зарплаты команды: иначе уведомление
-- показало бы текст комментария и вело бы на «Нет доступа». Проверка на вставке, чтобы
-- не переписывать большую команду зарплаты ради одного условия.
create function private.notifications_payroll_access_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if new.type = 'staff.payroll_comment' and not exists (
    select 1
      from public.user_venue_roles membership
      join public.role_permissions rp on rp.role_id = membership.role_id and rp.granted
      join public.permissions p on p.id = rp.permission_id
     where membership.user_id = new.user_id
       and membership.venue_id = new.venue_id
       and membership.status = 'active'
       and p.code in ('payroll.view_own', 'payroll.view')
  ) then
    return null;
  end if;
  return new;
end $$;
revoke all on function private.notifications_payroll_access_guard() from public, anon, authenticated;

create trigger notifications_payroll_access_guard
  before insert on public.notifications
  for each row when (new.type = 'staff.payroll_comment')
  execute function private.notifications_payroll_access_guard();

-- 7. Проверка прав на функции: REVOKE от не-владельца молча ничего не делает.
do $$
begin
  if has_function_privilege('anon', 'public.sales_my_upsells(date)', 'execute')
     or not has_function_privilege('authenticated', 'public.sales_my_upsells(date)', 'execute')
     or has_function_privilege('authenticated', 'private.payroll_my_employee_ids()', 'execute')
     or has_function_privilege('anon', 'private.payroll_own_employee_ids()', 'execute')
     or has_function_privilege('authenticated', 'public.seed_default_venue_roles_impl(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.seed_default_venue_roles_presets(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.grant_own_role_permissions(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.candidate_create_role(uuid,jsonb)', 'execute')
  then
    raise exception '454: права на функции выставлены не так, как задумано';
  end if;
end $$;

commit;
