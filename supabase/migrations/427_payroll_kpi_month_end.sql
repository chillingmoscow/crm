-- KPI старших: надбавка — последним днём месяца и без сообщения в чат.
--
-- 1. Итог KPI за месяц M записывался надбавкой с датой 1-го числа M. В листке
--    и журнале она стояла в первой половине месяца, хотя известна только к
--    концу месяца и платится второй выплатой (Павел, 29.11.2026). Теперь дата —
--    последний день M; уже записанные надбавки переносим туда же. Проверку
--    «надбавка — 1-м числом» (255) для origin = 'kpi' расширяем на последний
--    день месяца.
-- 2. Надбавка KPI уходила в чат «Штрафы и премии» с заголовком «ПРЕМИЯ».
--    Итоги KPI отмечает управляющий сам — в чат их не шлём: исключаем
--    origin = 'kpi' из очереди уведомлений и снимаем неотправленные.
-- 3. Защита записи говорит «надбавка», а не «премия».
--
-- Тело payroll_kpi_save — из 418 с правками: дата last_day, без постановки
-- уведомления, пересчёт дня надбавки. Применять от supabase_admin,
-- без `psql -1` (свои begin/commit).

begin;

-- ── 0. Дата надбавки KPI — последний день месяца ──────────
-- «Надбавка за месяц» (kind = 'allowance') по правилу 255 стоит 1-м числом.
-- Итог KPI — исключение: он известен к концу месяца и стоит последним днём.
alter table public.payroll_adjustments drop constraint payroll_allowance_monthly_money;
alter table public.payroll_adjustments add constraint payroll_allowance_monthly_money check (
  kind <> 'allowance' or (
    medium = 'money' and amount > 0 and (
      business_date = date_trunc('month', business_date)::date
      or (origin = 'kpi'
          and business_date = (date_trunc('month', business_date) + interval '1 month' - interval '1 day')::date)
    )
  )
);

-- ── 1. Очередь уведомлений: KPI не шлём ───────────────────
create or replace function private.payroll_queue_adjustment_notification() returns trigger
language plpgsql security definer set search_path = '' as $$
declare since timestamptz;
begin
 if new.deleted_at is not null then
  update public.payroll_adjustment_notifications
     set state = 'skipped', updated_at = now()
   where account_id = new.account_id and adjustment_id = new.id and state in ('pending','error');
  return null;
 end if;
 if not new.approved
    or new.origin in ('warning_threshold','glide','inventory_deduction','kpi')
    or (new.medium = 'bonus' and new.external_state <> 'done') then
  return null;
 end if;
 select s.fines_notify_from into since from public.organization_telegram_settings s where s.account_id = new.account_id;
 if since is null or new.created_at < since then return null; end if;
 -- The photo is attached in a separate step right after the entry is created.
 insert into public.payroll_adjustment_notifications(adjustment_id, account_id, venue_id, available_at)
 values (new.id, new.account_id, new.venue_id, now() + interval '2 minutes')
 on conflict (account_id, adjustment_id) do nothing;
 return null;
end $$;
revoke all on function private.payroll_queue_adjustment_notification() from public, anon, authenticated;

update public.payroll_adjustment_notifications n
   set state = 'skipped', updated_at = now()
  from public.payroll_adjustments a
 where a.id = n.adjustment_id and a.account_id = n.account_id
   and a.origin = 'kpi' and n.state in ('pending', 'error');

-- ── 3. Защита надбавки KPI ────────────────────────────────
create or replace function private.payroll_kpi_guard()
returns trigger language plpgsql set search_path = public, pg_catalog as $$
begin
  if old.origin = 'kpi' and coalesce(current_setting('app.kpi_write', true), '') <> '1' and (
    tg_op = 'DELETE'
    or new.amount is distinct from old.amount
    or new.reason is distinct from old.reason
    or new.kind is distinct from old.kind
    or new.business_date is distinct from old.business_date
    or new.employee_id is distinct from old.employee_id
    or new.medium is distinct from old.medium
    or new.deleted_at is distinct from old.deleted_at
    or new.origin is distinct from old.origin
  ) then
    raise exception 'Эта надбавка — итог KPI. Измените её в итогах KPI';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke all on function private.payroll_kpi_guard() from public, anon, authenticated;

-- ── Сохранение итогов KPI ─────────────────────────────────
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

  -- Итог считает сервер приложения, но база не верит ему на слово: больше,
  -- чем дают условия (все пункты + 50 штук «за каждую»), итог быть не может.
  if v_total > (
    select coalesce(sum(case when i->>'type' = 'each' then (i->>'price')::numeric * 50 else (i->>'amount')::numeric end), 0)
    from jsonb_array_elements(t.items) i
  ) then
    raise exception 'Итог KPI больше, чем дают условия. Обновите страницу';
  end if;

  select * into r from public.payroll_kpi_reviews where venue_id = v and employee_id = e.id and month = m for update;
  -- Повтор того же запроса (двойной клик, повторная отправка) — прежний результат.
  if r.id is not null and r.request_key = v_key then
    if r.total <> v_total or r.answers <> (p_input->'answers') then raise exception 'Повторный запрос содержит другие данные'; end if;
    return jsonb_build_object('review_id', r.id, 'adjustment_id', r.adjustment_id, 'total', r.total);
  end if;
  -- Итоги открыли в двух окнах: сохранение из устаревшего не перезаписывает новое.
  if r.id is not null and r.saved_at is distinct from nullif(p_input->>'expected_saved_at', '')::timestamptz then
    raise exception 'Итоги KPI только что изменили. Обновите страницу';
  end if;
  -- Итог посчитан по плану, который видел сервер приложения; план могли поменять.
  if (select alcohol_share from public.sales_month_plans where account_id = a and venue_id = v and month = m)
     is distinct from round(nullif(p_input->>'plan_target', '')::numeric, 2) then
    raise exception 'План продаж за месяц изменился. Обновите страницу';
  end if;

  if exists (select 1 from public.payroll_periods where venue_id = v and month = m and status <> 'draft') then
    raise exception 'Период зафиксирован. Итоги KPI за этот месяц менять нельзя';
  end if;
  if exists (
    select 1 from public.payroll_payout_plans p join public.payroll_payout_rows w on w.plan_id = p.id
    where p.account_id = a and p.venue_id = v and p.month = m and p.payout_no = 2 and p.carried_at is not null and w.employee_id = e.id
  ) then
    raise exception 'Остаток за % уже перенесён — поправку внесите премией за %',
      private.payroll_month_label(m), private.payroll_month_label((m + interval '1 month')::date);
  end if;

  before_total := r.total;
  if r.id is null then
    insert into public.payroll_kpi_reviews (account_id, venue_id, employee_id, month, terms_id, items, answers, lines, total, request_key, saved_by)
    values (a, v, e.id, m, t.id, t.items, p_input->'answers', p_input->'lines', v_total, v_key, u)
    returning * into r;
  else
    update public.payroll_kpi_reviews
    set terms_id = t.id, items = t.items, answers = p_input->'answers', lines = p_input->'lines', total = v_total,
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
    'lines', p_input->'lines'));
  return jsonb_build_object('review_id', r.id, 'adjustment_id', adj.id, 'total', v_total);
end $$;
revoke all on function public.payroll_kpi_save(jsonb) from public, anon;
grant execute on function public.payroll_kpi_save(jsonb) to authenticated;

-- ── Уже записанные надбавки — на последний день месяца ────
do $$
declare r record; last_day date;
begin
  perform set_config('app.kpi_write', '1', true);
  for r in
    select a.id, a.account_id, a.venue_id, a.business_date
      from public.payroll_adjustments a
     where a.origin = 'kpi'
       and a.business_date = date_trunc('month', a.business_date)::date
       and not exists (
         select 1 from public.payroll_periods p
          where p.venue_id = a.venue_id and p.month = date_trunc('month', a.business_date)::date and p.status <> 'draft'
       )
  loop
    last_day := (r.business_date + interval '1 month' - interval '1 day')::date;
    update public.payroll_adjustments set business_date = last_day where id = r.id;
    -- Оба дня пересчитываются: из 1-го числа надбавка уходит, в последний — приходит.
    update public.payroll_source_days d set state = 'pending', error = null
     where d.account_id = r.account_id and d.venue_id = r.venue_id
       and d.business_date in (r.business_date, last_day) and d.state in ('complete', 'error');
  end loop;
  perform set_config('app.kpi_write', '', true);
end $$;

-- REVOKE/GRANT от роли-не-владельца молча ничего не меняют: проверяем итог.
do $$
begin
  if has_function_privilege('anon', 'public.payroll_kpi_save(jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.payroll_kpi_save(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'private.payroll_kpi_guard()', 'execute')
     or has_function_privilege('authenticated', 'private.payroll_queue_adjustment_notification()', 'execute') then
    raise exception 'KPI: права на функции выставлены неверно';
  end if;
end $$;

commit;
