-- ============================================================
-- role-permissions-own.sql — «своё» как права (454): своя зарплата по праву
-- payroll.view_own, свои допродажи (sales_my_upsells), выдача прав должностям.
--
-- Прогон внутри одной откатываемой транзакции (reset базы не нужен):
--   cat <(echo 'begin;') \
--       <(sed -E '/^[[:space:]]*(begin|commit);[[:space:]]*$/d' supabase/migrations/454_role_permissions_own_and_templates.sql) \
--       <(sed -E '/^[[:space:]]*begin;[[:space:]]*$/d' supabase/tests/role-permissions-own.sql) \
--     | docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -
--
-- Нужны owner@test.com и waiter@test.com из supabase/seed.sql.
-- ============================================================

\set ON_ERROR_STOP on

begin;

create temp table fx(key text primary key, id uuid);
grant select on fx to authenticated;

create or replace function pg_temp.check(p_ok boolean, p_label text)
returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'TEST FAILED: %', p_label; end if;
  raise notice 'ok: %', p_label;
end $$;

create or replace function pg_temp.act_as(p_user uuid)
returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
         set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true),
         set_config('app.ctx_ready', '0', true);
$$;

create or replace function pg_temp.fx(p_key text)
returns uuid language sql as $$ select id from fx where key = p_key $$;

-- ── Фикстуры: карточка зарплаты официанта и начисления января 2031 ──
do $$
declare
  owner uuid := (select id from auth.users where email = 'owner@test.com');
  waiter uuid := (select id from auth.users where email = 'waiter@test.com');
  a uuid; v uuid; r uuid; p uuid; e uuid;
begin
  if owner is null or waiter is null then raise exception 'Нет пользователей из seed.sql'; end if;
  perform pg_temp.act_as(owner);
  a := public.get_active_account_id();
  v := public.get_active_venue_id();
  select uvr.role_id into r from public.user_venue_roles uvr where uvr.user_id = waiter and uvr.venue_id = v;
  insert into public.payroll_settings(account_id, venue_id, starts_on, quickresto_venue_id, enabled)
  values (a, v, '2026-09-01', 1, true) on conflict (venue_id) do nothing;
  insert into public.payroll_periods(account_id, venue_id, month) values (a, v, '2031-01-01')
  on conflict (venue_id, month) do update set month = excluded.month returning id into p;
  insert into public.payroll_employees(account_id, venue_id, name, role_name, local_user_id, opening_confirmed)
  values (a, v, 'Официант Тестовый', 'Официант', waiter, true) returning id into e;
  insert into public.payroll_accruals(account_id, venue_id, employee_id, business_date, period_id, components, calculation_snapshot) values
    (a, v, e, '2031-01-03', p, '[{"kind":"base","label":"Смена","amount":2000,"basis":"","source":""},{"kind":"extra","label":"Допродажи","amount":150.1,"basis":"","source":""},{"kind":"extra","label":"Допродажи","amount":49.9,"basis":"","source":""}]', '{"kind":"shift"}'),
    (a, v, e, '2031-01-05', p, '[{"kind":"extra","label":"Допродажи","amount":null,"basis":"","source":""}]', '{"kind":"shift"}'),
    (a, v, e, '2031-01-07', p, '[{"kind":"base","label":"Смена","amount":2000,"basis":"","source":""}]', '{"kind":"shift"}'),
    (a, v, e, '2031-01-31', p, '[{"kind":"extra","label":"Допродажи","amount":999,"basis":"","source":""}]', '{"kind":"monthly"}'),
    (a, v, e, '2031-02-01', p, '[{"kind":"extra","label":"Допродажи","amount":500,"basis":"","source":""}]', '{"kind":"shift"}');
  insert into fx values ('owner', owner), ('waiter', waiter), ('a', a), ('v', v), ('role', r), ('emp', e);
end $$;

-- ── a. Права выданы всем должностям ─────────────────────────
select pg_temp.check((select count(*) from public.permissions where code in ('payroll.view_own', 'sales.view_own_upsells')) = 2,
  'оба новых права есть в справочнике');
select pg_temp.check(not exists (
  select 1 from public.roles r cross join public.permissions p
   where p.code in ('payroll.view_own', 'sales.view_own_upsells')
     and not exists (select 1 from public.role_permissions rp where rp.role_id = r.id and rp.permission_id = p.id and rp.granted)),
  'у каждой должности есть payroll.view_own и sales.view_own_upsells');

-- ── b. Своя зарплата — только с правом ──────────────────────
do $$
declare n bigint;
begin
  perform pg_temp.act_as(pg_temp.fx('waiter'));
  execute 'set local role authenticated';
  select count(*) into n from public.payroll_accruals where employee_id = pg_temp.fx('emp');
  execute 'reset role';
  perform pg_temp.check(n = 5, 'официант с правом видит свои начисления');

  delete from public.role_permissions rp using public.permissions p
   where rp.role_id = pg_temp.fx('role') and rp.permission_id = p.id and p.code = 'payroll.view_own';
  perform pg_temp.act_as(pg_temp.fx('waiter'));
  execute 'set local role authenticated';
  select count(*) into n from public.payroll_accruals where employee_id = pg_temp.fx('emp');
  execute 'reset role';
  perform pg_temp.check(n = 0, 'без payroll.view_own свои начисления не видны');
  perform pg_temp.check(not private.payroll_read(pg_temp.fx('a'), pg_temp.fx('v'), pg_temp.fx('emp')),
    'payroll_read без права не пускает к своим строкам');
end $$;

-- ── c. Свои допродажи ───────────────────────────────────────
do $$
declare rows jsonb;
begin
  perform pg_temp.act_as(pg_temp.fx('waiter'));
  execute 'set local role authenticated';
  select jsonb_agg(to_jsonb(t) order by t.business_date) into rows from public.sales_my_upsells('2031-01-15') t;
  execute 'reset role';
  perform pg_temp.check(jsonb_array_length(rows) = 2, 'два дня с прибавкой: без смены без допродаж, оклада месяца и февраля');
  perform pg_temp.check((rows->0->>'business_date') = '2031-01-03' and (rows->0->>'amount')::numeric = 200 and (rows->0->>'known')::boolean,
    '3 января — 200 ₽ (две доли)');
  perform pg_temp.check((rows->1->>'business_date') = '2031-01-05' and rows->1->'amount' = 'null'::jsonb and not (rows->1->>'known')::boolean,
    '5 января — не посчитано, сумма null, а не ноль');
end $$;

do $$
declare failed boolean := false;
begin
  delete from public.role_permissions rp using public.permissions p
   where rp.role_id = pg_temp.fx('role') and rp.permission_id = p.id and p.code = 'sales.view_own_upsells';
  perform pg_temp.act_as(pg_temp.fx('waiter'));
  begin
    perform * from public.sales_my_upsells('2031-01-01');
  exception when others then
    failed := sqlerrm = 'Нет доступа к своим допродажам';
  end;
  perform pg_temp.check(failed, 'без sales.view_own_upsells — «Нет доступа к своим допродажам»');
end $$;

do $$
declare n bigint;
begin
  insert into public.role_permissions(role_id, permission_id, granted)
  select pg_temp.fx('role'), id, true from public.permissions where code = 'sales.view_own_upsells'
  on conflict (role_id, permission_id) do update set granted = true;
  update public.user_venue_roles set fired_at = now() where user_id = pg_temp.fx('waiter') and venue_id = pg_temp.fx('v');
  perform pg_temp.act_as(pg_temp.fx('waiter'));
  select count(*) into n from public.sales_my_upsells('2031-01-01');
  perform pg_temp.check(n = 0, 'уволенный — своих допродаж нет');
end $$;

-- ── c2. Комментарий к своей записи зарплаты — только тому, кто видит свою зарплату ──
do $$
declare n_with bigint; n_without bigint;
begin
  update public.user_venue_roles set fired_at = null where user_id = pg_temp.fx('waiter') and venue_id = pg_temp.fx('v');
  insert into public.role_permissions(role_id, permission_id, granted)
  select pg_temp.fx('role'), id, true from public.permissions where code = 'payroll.view_own'
  on conflict (role_id, permission_id) do update set granted = true;
  insert into public.notifications(user_id, venue_id, type, category, title, body)
  values (pg_temp.fx('waiter'), pg_temp.fx('v'), 'staff.payroll_comment', 'staff', 'тест 454 с правом', 'x');
  select count(*) into n_with from public.notifications where title = 'тест 454 с правом';
  delete from public.role_permissions rp using public.permissions p
   where rp.role_id = pg_temp.fx('role') and rp.permission_id = p.id and p.code = 'payroll.view_own';
  insert into public.notifications(user_id, venue_id, type, category, title, body)
  values (pg_temp.fx('waiter'), pg_temp.fx('v'), 'staff.payroll_comment', 'staff', 'тест 454 без права', 'x');
  select count(*) into n_without from public.notifications where title = 'тест 454 без права';
  perform pg_temp.check(n_with = 1, 'комментарий к зарплате доходит до сотрудника со своей зарплатой');
  perform pg_temp.check(n_without = 0, 'без payroll.view_own комментарий к зарплате не приходит');
end $$;

-- ── c3. Должности вне экрана «Должности» тоже получают «своё» ──
do $$
declare r_new uuid; r_imp uuid; n_own int;
begin
  -- Найм кандидата на новую должность без образца.
  perform pg_temp.act_as(pg_temp.fx('owner'));
  r_new := public.candidate_create_role(pg_temp.fx('v'), jsonb_build_object(
    'name', 'Тест 454 найм', 'valid_from', '2031-01-01', 'monthly_amount', 0, 'rates', '{}'::jsonb));
  select count(*) into n_own from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
   where rp.role_id = r_new and rp.granted and p.code in ('payroll.view_own', 'sales.view_own_upsells');
  perform pg_temp.check(n_own = 2, 'новая должность из найма без образца — со «своим»');

  -- Импорт из Quick Resto: должность без прав, затем выдача «своего».
  insert into public.roles(venue_id, name, code) values (pg_temp.fx('v'), 'Тест 454 импорт', 'custom_test454_import') returning id into r_imp;
  perform public.grant_own_role_permissions(r_imp);
  select count(*) into n_own from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
   where rp.role_id = r_imp and rp.granted and p.code in ('payroll.view_own', 'sales.view_own_upsells');
  perform pg_temp.check(n_own = 2, 'grant_own_role_permissions выдаёт оба права');

  -- Снятое вручную не возвращается повторным импортом.
  update public.role_permissions rp set granted = false from public.permissions p
   where rp.role_id = r_imp and rp.permission_id = p.id and p.code = 'payroll.view_own';
  perform public.grant_own_role_permissions(r_imp);
  perform pg_temp.check(not exists (select 1 from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
   where rp.role_id = r_imp and rp.granted and p.code = 'payroll.view_own'), 'повторная выдача не возвращает снятое');
  perform pg_temp.check(not has_function_privilege('authenticated', 'public.grant_own_role_permissions(uuid)', 'execute'),
    'grant_own_role_permissions — только для сервера');
end $$;

-- ── d. Права на функции ─────────────────────────────────────
select pg_temp.check(not has_function_privilege('anon', 'public.sales_my_upsells(date)', 'execute'), 'anon не вызывает sales_my_upsells');
select pg_temp.check(not has_function_privilege('authenticated', 'private.payroll_my_employee_ids()', 'execute'), 'payroll_my_employee_ids не открыта пользователям');

-- ── e. Должности нового заведения получают «своё» ───────────
do $$
declare v2 uuid; n_roles int; n_missing int;
begin
  insert into public.venues(account_id, name, type) values (pg_temp.fx('a'), 'Тест 454', 'restaurant') returning id into v2;
  perform public.seed_default_venue_roles_impl(v2);
  select count(*) into n_roles from public.roles where venue_id = v2;
  select count(*) into n_missing from public.roles r cross join public.permissions p
   where r.venue_id = v2 and p.code in ('payroll.view_own', 'sales.view_own_upsells')
     and not exists (select 1 from public.role_permissions rp where rp.role_id = r.id and rp.permission_id = p.id and rp.granted);
  perform pg_temp.check(n_roles > 0 and n_missing = 0, 'роли нового заведения с обоими правами');

  -- Повторный вызов для заведения с должностями ничего не раздаёт: снятое право не возвращается.
  update public.role_permissions rp set granted = false
    from public.roles r, public.permissions p
   where rp.role_id = r.id and rp.permission_id = p.id and r.venue_id = v2 and p.code = 'payroll.view_own';
  perform public.seed_default_venue_roles_impl(v2);
  perform pg_temp.check(not exists (
    select 1 from public.role_permissions rp join public.roles r on r.id = rp.role_id join public.permissions p on p.id = rp.permission_id
     where r.venue_id = v2 and p.code = 'payroll.view_own' and rp.granted),
    'повторный вызов не возвращает снятое «Видит свою зарплату»');
end $$;

rollback;
