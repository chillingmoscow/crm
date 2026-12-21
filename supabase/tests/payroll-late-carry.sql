-- ============================================================
-- payroll-late-carry.sql — месяц зарплаты всегда открыт (530): закрыть его нельзя, а
-- изменение после переноса остатка доходит до следующего месяца одним переносом.
--
-- Прогон внутри одной откатываемой транзакции (reset базы не нужен):
--   cat <(echo 'begin;') supabase/migrations/530_payroll_months_always_open.sql \
--       <(sed -E '/^[[:space:]]*begin;[[:space:]]*$/d' supabase/tests/payroll-late-carry.sql) \
--     | docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -
--
-- Нужен owner@test.com из supabase/seed.sql.
-- ============================================================

\set ON_ERROR_STOP on

begin;

create temp table fx(key text primary key, id uuid);
create or replace function pg_temp.fx(p_key text) returns uuid language sql as $$ select id from fx where key = p_key $$;
create or replace function pg_temp.check(p_ok boolean, p_label text)
returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'TEST FAILED: %', p_label; end if;
  raise notice 'ok: %', p_label;
end $$;
create or replace function pg_temp.expect_error(p_sql text, p_pattern text, p_label text)
returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm not ilike p_pattern then
      raise exception 'TEST FAILED: %: ожидалась ошибка «%», получено «%»', p_label, p_pattern, sqlerrm;
    end if;
    raise notice 'ok: %', p_label;
    return;
  end;
  raise exception 'TEST FAILED: %: ошибки не было', p_label;
end $$;
create or replace function pg_temp.late(p_to date, p_amount numeric, p_emp text default 'anna')
returns jsonb language sql as $$
  select public.payroll_payout_carry_late_system(pg_temp.fx('a'), pg_temp.fx('v'), pg_temp.fx('plan'), p_to,
    jsonb_build_array(jsonb_build_object('employee_id', pg_temp.fx(p_emp), 'amount', p_amount, 'reason', 'Поправка')))
$$;
create or replace function pg_temp.balance(p_month date) returns numeric language sql as $$
  select private.payroll_month_balance(pg_temp.fx('anna'), p_month)
$$;

do $$
declare
  owner uuid := (select id from auth.users where email = 'owner@test.com');
  a uuid; v uuid; r uuid; e uuid; p uuid; plan uuid;
begin
  if owner is null then raise exception 'Нет пользователя owner@test.com из seed.sql'; end if;
  perform set_config('request.jwt.claim.sub', owner::text, true), set_config('app.ctx_ready', '0', true);
  a := public.get_active_account_id();
  v := public.get_active_venue_id();
  insert into public.payroll_settings(account_id, venue_id, starts_on, quickresto_venue_id, enabled)
  values (a, v, '2026-09-01', 1, true) on conflict (venue_id) do nothing;
  insert into public.roles(venue_id, name, code) values (v, 'Поздний перенос тест', 'late_carry_test') returning id into r;
  insert into public.payroll_periods(account_id, venue_id, month) values (a, v, '2026-11-01') on conflict (venue_id, month) do nothing;
  select id into p from public.payroll_periods where venue_id = v and month = '2026-11-01';
  insert into public.payroll_employees(account_id, venue_id, name, role_name, role_id, opening_confirmed)
  values (a, v, 'Анна Тестовая', 'Бармен', r, true) returning id into e;
  insert into fx values ('a', a), ('v', v), ('p', p), ('anna', e);
  insert into public.payroll_accruals(account_id, venue_id, employee_id, business_date, period_id, salary, status)
  values (a, v, e, '2026-11-10', p, 1000, 'ready');
  insert into public.payroll_employees(account_id, venue_id, name, role_name, role_id, opening_confirmed)
  values (a, v, 'Олег Вне Плана', 'Бармен', r, true) returning id into e;
  insert into fx values ('oleg', e);
  delete from public.payroll_payout_plans where venue_id = v and month = '2026-11-01' and payout_no = 2 and schedule = 'main';
  insert into public.payroll_payout_plans(account_id, venue_id, schedule, month, payout_no, window_from, window_to, state, approved_by, approved_at)
  values (a, v, 'main', '2026-11-01', 2, '2026-12-10', '2026-12-16', 'approved', owner, now()) returning id into plan;
  insert into public.payroll_payout_rows(account_id, venue_id, plan_id, employee_id, amount) values (a, v, plan, pg_temp.fx('anna'), 0);
  insert into fx values ('plan', plan);
end $$;

do $$
declare r jsonb;
begin
  -- 1. Месяц не закрывается.
  perform pg_temp.expect_error(format('update public.payroll_periods set status = ''closed'' where id = %L', pg_temp.fx('p')), '%payroll_periods_status_check%', 'закрыть месяц нельзя');

  -- 2. До основного переноса поздний отказывает.
  perform pg_temp.expect_error('select pg_temp.late(''2026-12-01'', 1000)', '%ещё не перенесён%', 'поздний перенос — только после основного');
  r := public.payroll_payout_carry_system(pg_temp.fx('a'), pg_temp.fx('v'), pg_temp.fx('plan'),
    jsonb_build_array(jsonb_build_object('employee_id', pg_temp.fx('anna'), 'amount', 1000, 'reason', 'Остаток')));
  perform pg_temp.check((r->>'done')::boolean and pg_temp.balance('2026-11-01') = 0 and pg_temp.balance('2026-12-01') = 1000, 'основной перенос прошёл');

  -- 3. Удержание поставили после выплат: переплата уходит в декабрь.
  update public.payroll_accruals set salary = 700 where employee_id = pg_temp.fx('anna') and business_date = '2026-11-10';
  r := pg_temp.late('2026-12-01', -300);
  perform pg_temp.check(jsonb_array_length(r->'carried') = 1 and jsonb_array_length(r->'blocked') = 0
    and pg_temp.balance('2026-11-01') = 0 and pg_temp.balance('2026-12-01') = 700, 'позднее удержание уменьшило декабрь');

  -- 4. Повтор той же команды второй раз не переносит.
  r := pg_temp.late('2026-12-01', -300);
  perform pg_temp.check(jsonb_array_length(r->'carried') = 0 and r->'blocked'->0->>'reason' like '%превышает остаток%'
    and pg_temp.balance('2026-12-01') = 700, 'повтор не задваивает');

  -- 5. Вторая поправка того же месяца — ещё один перенос, сразу в незакрытый месяц выплат.
  update public.payroll_accruals set salary = 1200 where employee_id = pg_temp.fx('anna') and business_date = '2026-11-10';
  r := pg_temp.late('2027-01-01', 500);
  perform pg_temp.check(jsonb_array_length(r->'carried') = 1 and pg_temp.balance('2026-11-01') = 0
    and pg_temp.balance('2026-12-01') = 700 and pg_temp.balance('2027-01-01') = 500, 'вторая поправка минует рассчитанный декабрь');

  -- 6. Чужие и неверные входы.
  r := pg_temp.late('2026-12-01', 100, 'oleg');
  perform pg_temp.check(r->'blocked'->0->>'reason' = 'Сотрудника нет в плане', 'вне плана — не переносится');
  perform pg_temp.expect_error('select pg_temp.late(''2026-11-01'', 1)', '%следующий месяц%', 'перенос в тот же месяц отклонён');
  perform pg_temp.check(not has_function_privilege('authenticated', 'public.payroll_payout_carry_late_system(uuid, uuid, uuid, date, jsonb)', 'execute'), 'команда только для сервера');
end $$;

-- ── 7. Отменённый вручную перенос не возвращается ──────────
do $$
declare r jsonb; anna uuid := pg_temp.fx('anna');
begin
  -- now() внутри транзакции один на всех: расставляем время переносов сами.
  update public.payroll_transfers t set created_at = now() - interval '1 hour' * (10 - x.n)
    from (select id, row_number() over (order by amount desc) n from public.payroll_transfers where employee_id = anna) x
   where x.id = t.id;
  -- Отменили первый перенос (+1000), поправки после него остались.
  update public.payroll_transfers set state = 'cancelled', cancelled_at = now() where employee_id = anna and amount = 1000;
  r := pg_temp.late('2027-01-01', 1000);
  perform pg_temp.check(r->'carried' = '[]'::jsonb and r->'blocked' = '[]'::jsonb and pg_temp.balance('2026-11-01') = 1000,
    'отменили первый перенос из трёх — остаток остаётся в месяце, карточки нет');
  -- Человек сам перенёс часть после отмены — автоматика снова работает.
  insert into public.payroll_transfers(account_id, venue_id, employee_id, from_month, to_month, amount, reason, request_key, input_snapshot, created_by, created_at)
  select account_id, venue_id, employee_id, from_month, to_month, 400, 'Вручную', gen_random_uuid(), '{}', created_by, now() + interval '1 minute'
    from public.payroll_transfers where employee_id = anna and amount = 1000;
  r := pg_temp.late('2027-01-01', 600);
  perform pg_temp.check(jsonb_array_length(r->'carried') = 1 and pg_temp.balance('2026-11-01') = 0, 'после ручного переноса поправки снова идут сами');
end $$;

-- ── 8. План ждёт одного — поправки остальных не стоят ──────
do $$
declare r jsonb; anna uuid := pg_temp.fx('anna'); oleg uuid := pg_temp.fx('oleg'); items jsonb;
begin
  delete from public.payroll_transfers where employee_id = anna;
  update public.payroll_payout_plans set carried_at = null where id = pg_temp.fx('plan');
  insert into public.payroll_payout_rows(account_id, venue_id, plan_id, employee_id, amount) values (pg_temp.fx('a'), pg_temp.fx('v'), pg_temp.fx('plan'), oleg, 0);
  update public.payroll_accruals set salary = 1000 where employee_id = anna and business_date = '2026-11-10';
  items := jsonb_build_array(jsonb_build_object('employee_id', oleg, 'hold', 'выход на проверке'));
  r := public.payroll_payout_carry_system(pg_temp.fx('a'), pg_temp.fx('v'), pg_temp.fx('plan'), items || jsonb_build_object('employee_id', anna, 'amount', 1000));
  perform pg_temp.check(jsonb_array_length(r->'carried') = 1 and not (r->>'done')::boolean, 'Анну перенесли, план ждёт Олега');
  update public.payroll_accruals set salary = 700 where employee_id = anna and business_date = '2026-11-10';
  r := public.payroll_payout_carry_system(pg_temp.fx('a'), pg_temp.fx('v'), pg_temp.fx('plan'), items || jsonb_build_object('employee_id', anna, 'amount', -300));
  perform pg_temp.check(jsonb_array_length(r->'carried') = 1 and jsonb_array_length(r->'blocked') = 1
    and pg_temp.balance('2026-11-01') = 0 and pg_temp.balance('2026-12-01') = 700, 'позднее удержание Анны перенеслось, хотя Олег ещё ждёт');
  r := public.payroll_payout_carry_system(pg_temp.fx('a'), pg_temp.fx('v'), pg_temp.fx('plan'), items || jsonb_build_object('employee_id', anna, 'amount', -300));
  perform pg_temp.check(jsonb_array_length(r->'carried') = 0 and pg_temp.balance('2026-12-01') = 700, 'повтор не задваивает');
  -- Перенос Анны отменили вручную: план завершается, остаток не возвращается.
  update public.payroll_transfers set state = 'cancelled', cancelled_at = now() + interval '1 minute' where employee_id = anna and amount = 1000;
  r := public.payroll_payout_carry_system(pg_temp.fx('a'), pg_temp.fx('v'), pg_temp.fx('plan'), jsonb_build_array(jsonb_build_object('employee_id', anna, 'amount', 1000)));
  perform pg_temp.check((r->>'done')::boolean and r->'carried' = '[]'::jsonb and pg_temp.balance('2026-11-01') = 1000, 'отменённый вручную перенос план не держит и не возвращается');
end $$;

rollback;
