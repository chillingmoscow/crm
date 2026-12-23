-- «Кто платит» по типу акта (531): автоматическая пометка, решение человека сильнее,
-- снятое решение возвращает автоматическое. Нужна локальная БД с seed (owner@test.com).
-- Всё откатывается в конце:
--   cat <(echo 'begin;') supabase/migrations/531_writeoff_auto_payer.sql \
--       <(sed -E '/^begin;$/d' supabase/tests/writeoff-auto-payer.sql) \
--     | docker exec -i supabase_db_crm psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -
\set ON_ERROR_STOP on
begin;

create function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'TEST FAILED: %', label; end if;
  raise notice 'ok: %', label;
end $$;
create function pg_temp.doc(n bigint, kind text, op bigint default null, op_name text default null, day date default '2026-11-05')
returns void language sql as $$
  insert into public.stock_writeoff_documents(account_id, venue_id, external_id, business_date, payload, source_hash)
  values ('cccccccc-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-000000000001', n, day,
    jsonb_build_object('id', n, 'number', 'АС' || n, 'kind', kind, 'processed', true, 'operatorId', op, 'operatorName', op_name), 'h')
$$;
-- «пул|ключ|auto» или «—».
create function pg_temp.mark(n bigint) returns text language sql as $$
  select coalesce((select a.pool || '|' || coalesce(a.department_id, a.employee_id)::text || '|' || a.auto
                     from public.writeoff_pool_assignments a where a.external_id = n and coalesce(a.department_id, a.employee_id) is not null),
                  (select a.pool || '|' || a.auto from public.writeoff_pool_assignments a where a.external_id = n), '—')
$$;

do $$
declare
  a uuid := 'cccccccc-0000-0000-0000-000000000001'; v uuid := 'dddddddd-0000-0000-0000-000000000001';
  owner uuid := (select id from auth.users where email = 'owner@test.com');
  masters uuid; second uuid; anna uuid; petr uuid;
begin
  perform set_config('request.jwt.claim.sub', owner::text, true), set_config('app.ctx_ready', '0', true);
  insert into public.payroll_settings(account_id, venue_id, starts_on, quickresto_venue_id) values (a, v, '2026-10-01', 1) on conflict do nothing;
  insert into public.payroll_employees(account_id, venue_id, name, role_name, quickresto_id) values (a, v, 'Анна Семёнова', 'Бармен', 990701) returning id into anna;
  insert into public.payroll_employees(account_id, venue_id, name, role_name) values (a, v, 'Пётр Иванов', 'Бармен') returning id into petr;
  insert into public.payroll_employees(account_id, venue_id, name, role_name) values (a, v, 'Двойник Двойной', 'Бармен'), (a, v, 'Двойной Двойник', 'Бармен');
  insert into public.departments(venue_id, name) values (v, 'Кальянные мастера') returning id into masters;

  perform pg_temp.doc(990001, 'business'), pg_temp.doc(990002, 'personal'), pg_temp.doc(990003, 'team'), pg_temp.doc(990004, 'unknown');
  perform pg_temp.check(pg_temp.mark(990001) = 'excluded|true' and pg_temp.mark(990002) = 'excluded|true', 'за счёт заведения и личное потребление — не удерживать');
  perform pg_temp.check(pg_temp.mark(990003) = 'shared|true', 'вся команда — вся команда');
  perform pg_temp.check(pg_temp.mark(990004) = '—', 'непонятный акт ждёт человека');

  perform pg_temp.doc(990005, 'employee', 990701, 'Кто-то Другой'), pg_temp.doc(990006, 'employee', 1, 'иванов  петр'),
          pg_temp.doc(990007, 'employee', 1, 'Двойник Двойной'), pg_temp.doc(990008, 'employee', 1, null);
  perform pg_temp.check(pg_temp.mark(990005) = 'personal|' || anna || '|true', 'сотрудник — по ID Quick Resto');
  perform pg_temp.check(pg_temp.mark(990006) = 'personal|' || petr || '|true', 'сотрудник — по имени без порядка слов и «ё»');
  perform pg_temp.check(pg_temp.mark(990007) = '—' and pg_temp.mark(990008) = '—', 'двое с одним именем или без имени — выбирает человек');

  perform pg_temp.doc(990009, 'masters');
  perform pg_temp.check(pg_temp.mark(990009) = 'department|' || masters || '|true', 'мастера — их подразделение');
  insert into public.departments(venue_id, name) values (v, 'кальянные  мастера') returning id into second;
  perform pg_temp.doc(990010, 'masters');
  perform pg_temp.check(pg_temp.mark(990010) = '—', 'два похожих подразделения — выбирает человек');

  perform pg_temp.doc(990011, 'team', null, null, '2026-09-30');
  perform pg_temp.check(pg_temp.mark(990011) = '—', 'до октября 2026 ничего не ставим');

  -- Тип акта изменился в Quick Resto: автоматическая пометка идёт за ним.
  update public.stock_writeoff_documents set payload = payload || '{"kind":"team"}', version = version + 1 where external_id = 990001;
  perform pg_temp.check(pg_temp.mark(990001) = 'shared|true', 'сменился тип — сменился плательщик');
  update public.stock_writeoff_documents set payload = payload || '{"kind":"unknown"}', version = version + 1 where external_id = 990001;
  perform pg_temp.check(pg_temp.mark(990001) = '—', 'тип стал непонятным — пометка снята');

  -- Решение человека сильнее и не меняется вместе с актом.
  perform public.set_writeoff_pool('990003', 'excluded', null);
  perform pg_temp.check(pg_temp.mark(990003) = 'excluded|false', 'человек выбрал сам');
  update public.stock_writeoff_documents set payload = payload || '{"total":5}', version = version + 1 where external_id = 990003;
  perform pg_temp.check(pg_temp.mark(990003) = 'excluded|false', 'обновление акта решение человека не трогает');
  perform public.set_writeoff_pool('990003', null, null);
  perform pg_temp.check(pg_temp.mark(990003) = 'shared|true', 'снял своё решение — вернулось автоматическое');
  perform public.set_writeoff_pool_bulk(array['990002', '990004'], 'shared', null);
  perform pg_temp.check(pg_temp.mark(990002) = 'shared|false' and pg_temp.mark(990004) = 'shared|false', 'массовый выбор — решение человека');
  perform public.set_writeoff_pool('990004', null, null);
  perform pg_temp.check(pg_temp.mark(990004) = '—', 'у непонятного акта возвращать нечего');

  -- Месяц обновился после того, как появился сотрудник.
  insert into public.payroll_employees(account_id, venue_id, name, role_name, quickresto_id) values (a, v, 'Новый Человек', 'Бармен', 990702) returning id into second;
  update public.stock_writeoff_documents set payload = payload || '{"operatorId":990702}' where external_id = 990008;
  delete from public.writeoff_pool_assignments where external_id = 990008;
  perform pg_temp.check(pg_temp.mark(990008) = 'personal|' || second || '|true', 'удалённая пометка пересчитывается по акту');

  perform pg_temp.check(not has_function_privilege('authenticated', 'private.writeoff_auto_apply(public.stock_writeoff_documents)', 'execute'), 'функция только для базы');
  raise notice 'PASS: writeoff-auto-payer';
end $$;

rollback;
