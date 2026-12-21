-- Месяц зарплаты всегда открыт (решение владельца 21.12.2026): ошибку прошлого
-- месяца можно исправить когда угодно, а разница сама доходит до следующей выплаты.
--
-- 1. «Закрытого» месяца больше нет. Кнопки для него никогда не было, но функции
--    зарплаты, графика и инвентаризации проверяют payroll_periods.status <> 'draft'.
--    Их не пересоздаём: ограничение оставляет единственное состояние 'draft', и ни
--    одна из этих проверок сработать не может. Новых таких проверок не заводить, а
--    старые убирать при следующей правке функции.
-- 2. public.payroll_kpi_save (последнее тело — 491, на проде совпадает) — без отказов
--    «период зафиксирован» и «остаток уже перенесён»: поправку KPI довезёт п. 3.
-- 3. public.payroll_payout_carry_late_system — перенос того, что изменилось в месяце
--    уже после автопереноса остатка (409 переносит один раз на план), и
--    public.payroll_payout_carry_system (последнее тело — 409) — то же для уже
--    перенесённых сотрудников, пока план ждёт кого-то другого.
--
-- Без своих begin/commit: применять одной транзакцией (psql -1).

-- ── 1. Единственное состояние месяца ─────────────────────
update public.payroll_accruals c set status = 'ready'
  from public.payroll_periods p
 where p.id = c.period_id and p.status <> 'draft' and c.status = 'approved';
update public.payroll_periods
   set status = 'draft', checked_by = null, checked_at = null, closed_by = null, closed_at = null, version = version + 1
 where status <> 'draft';
alter table public.payroll_periods drop constraint payroll_periods_status_check;
alter table public.payroll_periods add constraint payroll_periods_status_check check (status = 'draft');
comment on column public.payroll_periods.status is
  'Всегда draft: месяцы не закрываются (530). Новую логику на этой колонке не строить';

-- ── 2. Итоги KPI правятся и после выплат ─────────────────
create or replace function public.payroll_kpi_save(p_input jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  a uuid := public.get_active_account_id();
  v uuid := public.get_active_venue_id();
  u uuid := auth.uid();
  e public.payroll_employees;
  t public.payroll_kpi_terms;
  r public.payroll_kpi_reviews;
  adj public.payroll_adjustments;
  m date;
  last_day date;
  v_key uuid;
  v_total numeric;
  why text := trim(coalesce(p_input->>'reason', ''));
  starts date;
  v_role uuid;
  v_model uuid;
  before_total numeric;
  before_over jsonb;
  v_over jsonb := coalesce(p_input->'overrides', '{}'::jsonb);
  v_pos jsonb := coalesce(p_input->'positions', '{}'::jsonb);
begin
  if u is null or a is null or v is null then raise exception 'Войдите в аккаунт и выберите заведение'; end if;
  if not (public.has_permission('payroll.review') or public.has_permission('payroll.pay')) then
    raise exception 'Нет доступа к итогам KPI';
  end if;
  begin
    v_key := (p_input->>'request_key')::uuid;
    m := (p_input->>'month')::date;
    v_total := round((p_input->>'total')::numeric, 2);
  exception when others then
    raise exception 'Проверьте данные итогов KPI';
  end;
  if v_key is null or m is null or extract(day from m) <> 1 then raise exception 'Проверьте данные итогов KPI'; end if;
  if v_total is null or v_total < 0 or v_total > 1000000 then raise exception 'Итог KPI — от 0 до 1 000 000 ₽'; end if;
  if length(why) < 3 or length(why) > 1000 then raise exception 'Проверьте данные итогов KPI'; end if;
  if jsonb_typeof(p_input->'answers') is distinct from 'object' or jsonb_typeof(p_input->'lines') is distinct from 'array' then
    raise exception 'Проверьте данные итогов KPI';
  end if;
  if jsonb_typeof(v_pos) is distinct from 'object' then raise exception 'Проверьте данные итогов KPI'; end if;
  if jsonb_typeof(v_over) is distinct from 'object' then raise exception 'Проверьте данные итогов KPI'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v::text, 0));

  select * into e from public.payroll_employees where id = (p_input->>'employee_id')::uuid and account_id = a and venue_id = v;
  if e.id is null then raise exception 'Сотрудник не найден'; end if;
  select starts_on into starts from public.payroll_settings where account_id = a and venue_id = v;
  if starts is null or m < greatest('2026-11-01'::date, date_trunc('month', starts)::date) then
    raise exception 'KPI за этот месяц в приложении не подводятся';
  end if;

  -- Условия — действующие для должности сотрудника на последний день месяца.
  -- Должность — как в приложении (employeeAtDate): модель из последнего
  -- назначения или текущая, должность модели или сотрудника.
  last_day := (m + interval '1 month' - interval '1 day')::date;
  select em.model_id into v_model from public.payroll_employee_models em
  where em.employee_id = e.id and em.valid_from <= last_day order by em.valid_from desc, em.created_at desc limit 1;
  v_model := coalesce(v_model, e.model_id);
  select pm.role_id into v_role from public.payroll_models pm where pm.id = v_model;
  v_role := coalesce(v_role, e.role_id);
  select * into t from public.payroll_kpi_terms
  where venue_id = v and role_id = v_role and valid_from <= m order by valid_from desc limit 1;
  if t.id is null or t.id is distinct from (p_input->>'terms_id')::uuid then
    raise exception 'Условия KPI изменились. Обновите страницу';
  end if;

  select * into r from public.payroll_kpi_reviews where venue_id = v and employee_id = e.id and month = m for update;

  -- Ручные значения: только по пунктам условий, ручная сумма — от 0 до трёх сумм по
  -- условиям пункта (3 × сумма, у «за каждую» — 3 × цена), ручное решение «засчитать» — только у плана.
  begin
    if exists (
      select 1 from jsonb_each(v_over) o
      where not exists (select 1 from jsonb_array_elements(t.items) i where i->>'id' = o.key)
         or jsonb_typeof(o.value) is distinct from 'object'
         or (o.value ? 'amount' and (
              jsonb_typeof(o.value->'amount') is distinct from 'number'
              or (o.value->>'amount')::numeric < 0
              or (o.value->>'amount')::numeric <> round((o.value->>'amount')::numeric, 2)))
         or (o.value ? 'counted' and (
              jsonb_typeof(o.value->'counted') is distinct from 'boolean'
              or not exists (select 1 from jsonb_array_elements(t.items) i where i->>'id' = o.key and i->>'type' = 'plan')))
    ) then
      raise exception 'Ручные значения KPI не подходят условиям. Обновите страницу';
    end if;
    if exists (
      select 1 from jsonb_each(v_over) o join jsonb_array_elements(t.items) i on i->>'id' = o.key
      where o.value ? 'amount'
        and (o.value->>'amount')::numeric > 3 * coalesce((i->>'price')::numeric, (i->>'amount')::numeric)
    ) then
      raise exception 'Сумма пункта KPI — не больше трёх сумм по условиям';
    end if;
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception 'Проверьте данные итогов KPI';
  end;

  -- Названия позиций: только у пунктов «за каждую», до 50 строк по 80 символов.
  if exists (
    select 1 from jsonb_each(v_pos) o
    where not exists (select 1 from jsonb_array_elements(t.items) i where i->>'id' = o.key and i->>'type' = 'each')
       or jsonb_typeof(o.value) is distinct from 'array'
       or jsonb_array_length(o.value) > 50
       or exists (select 1 from jsonb_array_elements(o.value) n
                  where jsonb_typeof(n) is distinct from 'string' or length(btrim(n #>> '{}')) not between 1 and 80)
  ) then
    raise exception 'Названия позиций не подходят условиям. Обновите страницу';
  end if;

  -- Ручные значения пересобираем сами: остаются только amount и counted, а кто и
  -- когда их задал, ставит база (прежние — если значение не менялось), а не вызывающий.
  select coalesce(jsonb_object_agg(o.key,
    jsonb_strip_nulls(jsonb_build_object('amount', o.value->'amount', 'counted', o.value->'counted'))
    || case
         when (r.overrides->o.key->'amount') is not distinct from (o.value->'amount')
          and (r.overrides->o.key->'counted') is not distinct from (o.value->'counted')
          and (r.overrides->o.key) ? 'at'
         then jsonb_build_object('by', r.overrides->o.key->'by', 'at', r.overrides->o.key->'at')
         else jsonb_build_object('by', u, 'at', now())
       end), '{}'::jsonb)
  into v_over
  from jsonb_each(v_over) o
  where o.value ? 'amount' or o.value ? 'counted';

  -- Итог считает сервер приложения, но база не верит ему на слово: больше,
  -- чем дают условия с ручными суммами (все пункты + 50 штук «за каждую»),
  -- итог быть не может.
  if v_total > (
    select coalesce(sum(
      case when i->>'type' = 'each'
        then coalesce((v_over->(i->>'id')->>'amount')::numeric, (i->>'price')::numeric) * 50
        else coalesce((v_over->(i->>'id')->>'amount')::numeric, (i->>'amount')::numeric) end), 0)
    from jsonb_array_elements(t.items) i
  ) then
    raise exception 'Итог KPI больше, чем дают условия. Обновите страницу';
  end if;

  -- Повтор того же запроса (двойной клик, повторная отправка) — прежний результат.
  if r.id is not null and r.request_key = v_key then
    if r.total <> v_total or r.answers <> (p_input->'answers') or r.overrides <> v_over or r.positions <> v_pos then raise exception 'Повторный запрос содержит другие данные'; end if;
    return jsonb_build_object('review_id', r.id, 'adjustment_id', r.adjustment_id, 'total', r.total);
  end if;
  -- Итоги открыли в двух окнах: сохранение из устаревшего не перезаписывает новое.
  if r.id is not null and r.saved_at is distinct from nullif(p_input->>'expected_saved_at', '')::timestamptz then
    raise exception 'Итоги KPI только что изменили. Обновите страницу';
  end if;
  -- Итог посчитан по плану, который видел сервер приложения; план могли поменять.
  -- Ручное решение по плану от плана продаж не зависит.
  if not exists (select 1 from jsonb_each(v_over) o where o.value ? 'counted')
     and (select alcohol_share from public.sales_month_plans where account_id = a and venue_id = v and month = m)
     is distinct from round(nullif(p_input->>'plan_target', '')::numeric, 2) then
    raise exception 'План продаж за месяц изменился. Обновите страницу';
  end if;

  before_total := r.total;
  before_over := r.overrides;
  if r.id is null then
    insert into public.payroll_kpi_reviews (account_id, venue_id, employee_id, month, terms_id, items, answers, overrides, positions, lines, total, request_key, saved_by)
    values (a, v, e.id, m, t.id, t.items, p_input->'answers', v_over, v_pos, p_input->'lines', v_total, v_key, u)
    returning * into r;
  else
    update public.payroll_kpi_reviews
    set terms_id = t.id, items = t.items, answers = p_input->'answers', overrides = v_over, positions = v_pos, lines = p_input->'lines', total = v_total,
        request_key = v_key, saved_by = u, saved_at = now()
    where id = r.id returning * into r;
  end if;

  perform set_config('app.kpi_write', '1', true);
  if r.adjustment_id is not null then
    select * into adj from public.payroll_adjustments where id = r.adjustment_id for update;
  end if;
  if v_total > 0 and adj.id is null then
    insert into public.payroll_adjustments (account_id, venue_id, employee_id, business_date, kind, medium, amount, reason,
      approved, created_by, approved_by, managed, origin, rule_snapshot, request_key, external_state)
    values (a, v, e.id, last_day, 'allowance', 'money', v_total, why, true, u, u, true, 'kpi', '{"kpi":true}',
      md5('kpi:' || r.id)::uuid, 'not_required')
    returning * into adj;
  elsif v_total > 0 then
    update public.payroll_adjustments
    set amount = v_total, reason = why, business_date = last_day, deleted_at = null, deleted_by = null, delete_reason = null
    where id = adj.id returning * into adj;
  elsif adj.id is not null and adj.deleted_at is null then
    update public.payroll_adjustments
    set deleted_at = now(), deleted_by = u, delete_reason = 'Итог KPI — 0 ₽'
    where id = adj.id returning * into adj;
  end if;
  perform set_config('app.kpi_write', '', true);
  update public.payroll_kpi_reviews set adjustment_id = adj.id where id = r.id;
  -- День надбавки пересчитывается сразу: без этого она попадала в расчёт
  -- только со следующей обработкой дня.
  update public.payroll_source_days d set state = 'pending', error = null
   where d.account_id = a and d.venue_id = v and d.business_date = last_day and d.state in ('complete', 'error');

  insert into public.audit_logs (account_id, venue_id, user_id, action_code, entity_type, entity_id, details)
  values (a, v, u, 'payroll.kpi.saved', 'payroll_kpi_review', r.id, jsonb_build_object(
    'employee_id', e.id, 'employee_name', e.name, 'month', m, 'total', v_total, 'before_total', before_total,
    'lines', p_input->'lines', 'overrides', v_over, 'before_overrides', before_over, 'positions', v_pos));
  return jsonb_build_object('review_id', r.id, 'adjustment_id', adj.id, 'total', v_total);
end $$;
revoke all on function public.payroll_kpi_save(jsonb) from public, anon;
grant execute on function public.payroll_kpi_save(jsonb) to authenticated;

-- ── 3. Поздние изменения месяца ──────────────────────────
-- Остаток месяца перенесён (carried_at), а потом месяц изменился: разнесли списание,
-- поправили смену, премию или KPI, внесли либо отменили выплату. Остаток снова не ноль —
-- переносим его в p_to, месяц, который ещё не рассчитан. Сумму считает приложение (она
-- знает об ожидаемой официальной части), а payroll_transfer_core не даёт перенести
-- больше остатка: повтор и параллельный запуск получают отказ, а не второй перенос.

-- Человек отменил перенос из месяца и сам больше ничего не переносил: остаток оставлен
-- намеренно, автоматика его не возвращает. Смотрим на время отмены, а не создания:
-- отменить могут и первый перенос, когда после него уже была поправка.
create or replace function private.payroll_transfer_kept(p_employee uuid, p_month date)
returns boolean language sql stable security definer set search_path = public, pg_catalog as $$
  select exists (
    select 1 from public.payroll_transfers c
    where c.employee_id = p_employee and c.from_month = p_month and c.state = 'cancelled'
      and not exists (
        select 1 from public.payroll_transfers t
        where t.employee_id = c.employee_id and t.from_month = c.from_month and t.state = 'posted'
          and t.created_at > coalesce(c.cancelled_at, c.created_at))
  )
$$;
revoke all on function private.payroll_transfer_kept(uuid, date) from public, anon, authenticated;

-- Поздних переносов у сотрудника за месяц бывает несколько: ключ — по их счёту.
create or replace function private.payroll_late_carry_key(p_plan uuid, p_employee uuid, p_month date)
returns uuid language sql stable security definer set search_path = public, pg_catalog as $$
  select md5('payout-carry-late:' || p_plan::text || ':' || p_employee::text || ':' || count(*))::uuid
    from public.payroll_transfers where employee_id = p_employee and from_month = p_month
$$;
revoke all on function private.payroll_late_carry_key(uuid, uuid, date) from public, anon, authenticated;

create or replace function public.payroll_payout_carry_system(p_account uuid, p_venue uuid, p_plan uuid, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  plan public.payroll_payout_plans;
  item jsonb;
  emp uuid;
  amount numeric;
  k uuid;
  x uuid;
  carried jsonb := '[]'::jsonb;
  blocked jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_items) <> 'array' then raise exception 'Нет списка переноса';end if;
  perform pg_advisory_xact_lock(hashtextextended(p_venue::text,0));
  select * into plan from public.payroll_payout_plans
   where id = p_plan and account_id = p_account and venue_id = p_venue for update;
  if plan.id is null then raise exception 'План недоступен';end if;
  if plan.state <> 'approved' or plan.payout_no <> 2 then raise exception 'Переносится только утверждённый план второй выплаты';end if;
  if plan.approved_by is null then raise exception 'У плана нет утвердившего';end if;
  if plan.carried_at is not null then return jsonb_build_object('carried', carried, 'blocked', blocked, 'done', true);end if;
  for item in select * from jsonb_array_elements(p_items) loop
    emp := (item->>'employee_id')::uuid;
    amount := (item->>'amount')::numeric;
    if coalesce(trim(item->>'hold'), '') <> '' then
      blocked := blocked || jsonb_build_object('employee_id', emp, 'reason', trim(item->>'hold'));
      continue;
    end if;
    if not exists (select 1 from public.payroll_payout_rows where plan_id = plan.id and employee_id = emp) then
      blocked := blocked || jsonb_build_object('employee_id', emp, 'reason', 'Сотрудника нет в плане');
      continue;
    end if;
    k := md5('payout-carry:' || plan.id::text || ':' || emp::text)::uuid;
    -- Уже переносили, а план ждёт кого-то другого: переносим появившуюся разницу, как
    -- поздний перенос. Отменили вручную — остаток оставлен намеренно, план он не держит.
    if exists (select 1 from public.payroll_transfers where venue_id = p_venue and request_key = k) then
      if private.payroll_transfer_kept(emp, plan.month) then continue; end if;
      k := private.payroll_late_carry_key(plan.id, emp, plan.month);
    end if;
    begin
      x := private.payroll_transfer_core(jsonb_build_object(
        'request_key', k,
        'employee_id', emp,
        'from_month', plan.month,
        'to_month', (plan.month + interval '1 month')::date,
        'amount', amount,
        'reason', coalesce(nullif(trim(item->>'reason'), ''), 'Остаток после второй выплаты')
      ), p_account, p_venue, plan.approved_by);
      carried := carried || jsonb_build_object('employee_id', emp, 'amount', amount, 'transfer_id', x);
    exception when others then
      blocked := blocked || jsonb_build_object('employee_id', emp, 'reason', sqlerrm);
    end;
  end loop;
  if jsonb_array_length(blocked) = 0 then
    update public.payroll_payout_plans set carried_at = now() where id = plan.id;
  end if;
  return jsonb_build_object('carried', carried, 'blocked', blocked, 'done', jsonb_array_length(blocked) = 0);
end $$;
revoke all on function public.payroll_payout_carry_system(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.payroll_payout_carry_system(uuid, uuid, uuid, jsonb) to service_role;

create or replace function public.payroll_payout_carry_late_system(p_account uuid, p_venue uuid, p_plan uuid, p_to date, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  plan public.payroll_payout_plans;
  item jsonb;
  emp uuid;
  amount numeric;
  x uuid;
  carried jsonb := '[]'::jsonb;
  blocked jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Нет списка переноса'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_venue::text, 0));
  select * into plan from public.payroll_payout_plans
   where id = p_plan and account_id = p_account and venue_id = p_venue for update;
  if plan.id is null then raise exception 'План недоступен'; end if;
  if plan.state <> 'approved' or plan.payout_no <> 2 or plan.carried_at is null then
    raise exception 'Остаток этого месяца ещё не перенесён';
  end if;
  if plan.approved_by is null then raise exception 'У плана нет утвердившего'; end if;
  if p_to is null or p_to <= plan.month or extract(day from p_to) <> 1 then raise exception 'Выберите следующий месяц'; end if;
  for item in select * from jsonb_array_elements(p_items) loop
    emp := (item->>'employee_id')::uuid;
    amount := (item->>'amount')::numeric;
    if not exists (select 1 from public.payroll_payout_rows where plan_id = plan.id and employee_id = emp) then
      blocked := blocked || jsonb_build_object('employee_id', emp, 'reason', 'Сотрудника нет в плане');
      continue;
    end if;
    if private.payroll_transfer_kept(emp, plan.month) then continue; end if;
    if coalesce(trim(item->>'hold'), '') <> '' then
      blocked := blocked || jsonb_build_object('employee_id', emp, 'reason', trim(item->>'hold'));
      continue;
    end if;
    begin
      x := private.payroll_transfer_core(jsonb_build_object(
        'request_key', private.payroll_late_carry_key(plan.id, emp, plan.month),
        'employee_id', emp,
        'from_month', plan.month,
        'to_month', p_to,
        'amount', amount,
        'reason', coalesce(nullif(trim(item->>'reason'), ''), 'Месяц изменился после выплат')
      ), p_account, p_venue, plan.approved_by);
      carried := carried || jsonb_build_object('employee_id', emp, 'amount', amount, 'transfer_id', x);
    exception when others then
      blocked := blocked || jsonb_build_object('employee_id', emp, 'reason', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('carried', carried, 'blocked', blocked);
end $$;
revoke all on function public.payroll_payout_carry_late_system(uuid, uuid, uuid, date, jsonb) from public, anon, authenticated;
grant execute on function public.payroll_payout_carry_late_system(uuid, uuid, uuid, date, jsonb) to service_role;

-- REVOKE/GRANT от роли-не-владельца молча ничего не меняют: проверяем итог.
do $$
begin
  if has_function_privilege('anon', 'public.payroll_payout_carry_late_system(uuid, uuid, uuid, date, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.payroll_payout_carry_late_system(uuid, uuid, uuid, date, jsonb)', 'execute')
     or not has_function_privilege('service_role', 'public.payroll_payout_carry_late_system(uuid, uuid, uuid, date, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.payroll_payout_carry_system(uuid, uuid, uuid, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.payroll_payout_carry_system(uuid, uuid, uuid, jsonb)', 'execute')
     or not has_function_privilege('service_role', 'public.payroll_payout_carry_system(uuid, uuid, uuid, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'private.payroll_transfer_kept(uuid, date)', 'execute')
     or has_function_privilege('authenticated', 'private.payroll_late_carry_key(uuid, uuid, date)', 'execute')
     or has_function_privilege('anon', 'public.payroll_kpi_save(jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.payroll_kpi_save(jsonb)', 'execute') then
    raise exception 'Права на функции выставлены не так — применяйте от supabase_admin';
  end if;
end $$;
