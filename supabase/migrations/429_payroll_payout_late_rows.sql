-- Сотрудник, ставший подходящим после формирования плана выплат, дописывается
-- в действующий план сам (Павел, 29.11.2026).
--
-- План — снимок на момент формирования: строки пишутся один раз, и тот, кто
-- попал в график выплат позже (переведён из подменных в штат, вернулся после
-- увольнения, сменил график), в план не попадал и не получал выплату.
-- Кристине Мелконян перевели в штат 27.11, а план ноября утвердили 26.11.
--
-- payroll_payout_row_add_system — одна строка для сотрудника, которого в плане
-- нет. Вызывает только сервер (сверка плана с графиком, `followPlanDays`) с
-- суммой и днём по текущему расчёту; проверки — те же, что при сохранении
-- плана. Журнал пишет сервер одной строкой на план.
--
-- Применять от supabase_admin, без `psql -1` (свои begin/commit).

begin;

create or replace function public.payroll_payout_row_add_system(
  p_account uuid, p_venue uuid, p_plan uuid, p_employee uuid, p_amount numeric, p_pay_date date, p_breakdown jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_catalog
as $function$
declare
  plan public.payroll_payout_plans;
  emp public.payroll_employees;
  row_id uuid;
begin
  if p_account is null or p_venue is null then raise exception 'Не указано заведение'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_venue::text, 0));
  select * into plan from public.payroll_payout_plans
   where id = p_plan and account_id = p_account and venue_id = p_venue for update;
  if plan.id is null or plan.state = 'cancelled' then raise exception 'План недоступен'; end if;
  if exists (select 1 from public.payroll_payout_rows where plan_id = plan.id and employee_id = p_employee) then
    return null;
  end if;
  select * into emp from public.payroll_employees
   where id = p_employee and account_id = p_account and venue_id = p_venue;
  if emp.id is null or not emp.active or emp.casual then raise exception 'Сотрудник недоступен'; end if;
  if not private.payroll_payout_in_plan(emp.payout_schedule, plan.schedule) then
    raise exception 'Сотрудник % в другом графике выплат', emp.name;
  end if;
  if p_amount is null or p_amount < 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Укажите сумму: %', emp.name;
  end if;
  if p_pay_date is not null and (p_pay_date < plan.window_from or p_pay_date > plan.window_to) then
    raise exception 'День выплаты вне окна: %', emp.name;
  end if;
  perform private.payroll_payout_guard(emp.id, plan.month, p_amount);

  insert into public.payroll_payout_rows(account_id, venue_id, plan_id, employee_id, pay_date, amount, breakdown, updated_by)
  values (p_account, p_venue, plan.id, emp.id, p_pay_date, p_amount,
    case when jsonb_typeof(p_breakdown) = 'object' then p_breakdown else '{}'::jsonb end, null)
  returning id into row_id;

  insert into public.payroll_events(account_id, venue_id, employee_id, entity_id, actor_id, action, details)
  values (p_account, p_venue, emp.id, plan.id, null, 'payout_plan_row_added',
    jsonb_build_object('row_id', row_id, 'amount', p_amount, 'pay_date', p_pay_date));
  return row_id;
end $function$;

revoke all on function public.payroll_payout_row_add_system(uuid, uuid, uuid, uuid, numeric, date, jsonb) from public, anon, authenticated;
grant execute on function public.payroll_payout_row_add_system(uuid, uuid, uuid, uuid, numeric, date, jsonb) to service_role;

do $$
begin
  if has_function_privilege('anon', 'public.payroll_payout_row_add_system(uuid, uuid, uuid, uuid, numeric, date, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.payroll_payout_row_add_system(uuid, uuid, uuid, uuid, numeric, date, jsonb)', 'execute')
     or not has_function_privilege('service_role', 'public.payroll_payout_row_add_system(uuid, uuid, uuid, uuid, numeric, date, jsonb)', 'execute') then
    raise exception 'Права на добавление строки плана выставлены неверно';
  end if;
end $$;

commit;
