-- Отметка оплаты накладных (миграция 541): права, отказы, отметка без копии Quick Resto и с ней, повтор,
-- журнал. Нужна локальная БД с seed (owner@test.com). Всё откатывается в конце.
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/supply_payment_marks.sql
begin;
create function pg_temp.act_as(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true),
         set_config('request.jwt.claim.sub', p::text, true)
$$;
create function pg_temp.refuses(p_sql text, p_text text, p_label text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if position(p_text in sqlerrm) = 0 then
      raise exception 'FAIL %: ждали «%», получили «%»', p_label, p_text, sqlerrm;
    end if;
    return;
  end;
  raise exception 'FAIL %: прошло, а ждали «%»', p_label, p_text;
end;
$$;
create function pg_temp.sees(p uuid, p_sql text) returns integer language plpgsql as $$
declare n integer;
begin
  perform pg_temp.act_as(p);
  set local role authenticated;
  execute p_sql into n;
  reset role;
  return n;
end;
$$;

do $test$
declare
  a uuid := 'cccccccc-0000-0000-0000-000000000001';
  v uuid := 'dddddddd-0000-0000-0000-000000000001';
  r_poster uuid; r_audit uuid; r_fin uuid;
  poster uuid := gen_random_uuid(); auditor uuid := gen_random_uuid(); fin uuid := gen_random_uuid(); x uuid;
  act uuid; draft uuid; doc uuid; job uuid; intent uuid; stale uuid; seen text; j jsonb; row jsonb; c text; n integer;
  today date := (now() at time zone private.supply_timezone(v))::date;
  noon timestamptz := date_trunc('second', now());
  yesterday timestamptz := date_trunc('second', now()) - interval '1 day';
  begin_sql text := 'select public.stock_supply_payment_begin(%L, %L, %L, %L, %L)';
begin
  insert into public.stores(account_id, external_id, title, local_venue_id) values (a, '9041', 'Кухня PM QA', v);
  insert into public.stock_payment_accounts(account_id, external_id, title, deleted) values (a, 7001, 'Касса QA', false), (a, 7002, 'Банк QA', false), (a, 7003, 'Старый QA', true);
  insert into public.roles(venue_id, name, code) values (v, 'PM poster', 'pm_poster_qa') returning id into r_poster;
  insert into public.roles(venue_id, name, code) values (v, 'PM audit', 'pm_audit_qa') returning id into r_audit;
  insert into public.roles(venue_id, name, code) values (v, 'PM fin', 'pm_fin_qa') returning id into r_fin;
  delete from public.role_permissions where role_id in (r_poster, r_audit, r_fin);
  insert into public.role_permissions(role_id, permission_id, granted)
    select r_poster, id, true from public.permissions where code in ('stock.post_supplies', 'org.view_audit')
    union all select r_audit, id, true from public.permissions where code = 'org.view_audit'
    union all select r_fin, id, true from public.permissions where code = 'finance.view_transactions';
  foreach x in array array[poster, auditor, fin] loop
    insert into auth.users(id, instance_id, aud, role, email) values (x, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x || '@pm-qa.test');
    insert into public.profiles(id, first_name, active_venue_id) values (x, 'QA', v) on conflict (id) do update set active_venue_id = v, first_name = 'QA';
  end loop;
  insert into public.user_venue_roles(user_id, venue_id, role_id) values (poster, v, r_poster), (auditor, v, r_audit), (fin, v, r_fin);

  -- Проведённая накладная, которой нет в копии Quick Resto, и черновик.
  insert into public.stock_acts(account_id, venue_id, kind, business_date, occurred_at, status, supplier_external_id, supplier_name, supplier_number)
    values (a, v, 'supply', today, now(), 'posted', '99601', 'Поставщик PM QA', 'PM-1') returning id into act;
  insert into public.stock_act_qr_docs(account_id, act_id, store_external_id, qr_external_id, qr_number, processed) values (a, act, 9041, 9966001, 'PM-1', true);
  insert into public.stock_acts(account_id, venue_id, kind, business_date, occurred_at, status, supplier_external_id, supplier_name, supplier_number)
    values (a, v, 'supply', today, now(), 'pending', '99601', 'Поставщик PM QA', 'PM-2') returning id into draft;
  insert into public.stock_act_qr_docs(account_id, act_id, store_external_id, qr_external_id, qr_number) values (a, draft, 9041, 9966002, 'PM-2');

  -- (а) Права и отказы.
  perform pg_temp.act_as(fin);
  perform pg_temp.refuses(format('select public.stock_supply_payment_target(%L, %L)', v, act), 'Нет права отмечать', '1');
  perform pg_temp.refuses(format(begin_sql, v, act, true, noon, 7001), 'Нет права отмечать', '2');
  if pg_temp.sees(fin, 'select count(*) from public.stock_payment_accounts') <> 0
     or pg_temp.sees(poster, 'select count(*) from public.stock_payment_accounts where external_id > 7000') <> 3 then raise exception 'FAIL 3: счета'; end if;
  perform pg_temp.act_as(poster);
  perform pg_temp.refuses(format(begin_sql, v, draft, true, noon, 7001), 'только у проведённой', '4');
  perform pg_temp.refuses(format(begin_sql, v, act, true, now() + interval '1 day', 7001), 'ещё не наступила', '5');
  perform pg_temp.refuses(format(begin_sql, v, act, true, now() - interval '400 days', 7001), 'год назад', '6');
  perform pg_temp.refuses(format(begin_sql, v, act, true, noon, 7003), 'счёта больше нет', '7');
  perform pg_temp.refuses(format(begin_sql, v, act, true, null, 7001), 'Укажите счёт и дату', '8');
  perform pg_temp.refuses(format(begin_sql, v, gen_random_uuid(), true, noon, 7001), 'недоступна', '9');
  if has_function_privilege('authenticated', 'public.stock_supply_payment_finish(uuid, bigint, jsonb, uuid, boolean, text, uuid)', 'execute') then raise exception 'FAIL 10'; end if;

  -- (б) Намерение: «Проверяем», второе не ставится, проведение не отменить; отказ Quick Resto его снимает.
  intent := public.stock_supply_payment_begin(v, act, true, yesterday, 7001);
  perform pg_temp.refuses(format(begin_sql, v, act, true, noon, 7002), 'ещё проверяется', '20');
  perform pg_temp.refuses(format('select public.stock_supply_unpost_check(%L)', act), 'Проверяем отметку', '21');
  select e into row from jsonb_array_elements(public.supply_list(v, today - 1, today + 1, 'PM-1')->'rows') e;
  if row->'payment'->>'state' <> 'checking' or not (row->'payment'->>'checking')::boolean then raise exception 'FAIL 22: %', row; end if;
  if exists (select 1 from public.stock_supply_payment_pending()  p where p.qr_id = 9966001) then raise exception 'FAIL 23: свежее намерение в тике'; end if;
  update private.supply_payment_marks set updated_at = now() - interval '3 minutes' where qr_id = 9966001;
  select pending into j from public.stock_supply_payment_pending() p where p.qr_id = 9966001;
  if j is null or j ? 'by' or j->>'accountTitle' <> 'Касса QA' then raise exception 'FAIL 24: %', j; end if;
  if public.stock_supply_payment_finish(v, 9966001, '{"paid": false}', intent, false, null, poster) then raise exception 'FAIL 25: ничего не менялось'; end if;
  if exists (select 1 from public.audit_logs where entity_id = act and action_code like 'stock.supplies.%') then raise exception 'FAIL 26: лишняя запись журнала'; end if;
  perform public.stock_supply_unpost_check(act);

  -- (в) Отметка без копии Quick Resto: видна в списке, держит проведение, в журнале — автор.
  intent := public.stock_supply_payment_begin(v, act, true, yesterday, 7001);
  if not public.stock_supply_payment_finish(v, 9966001, jsonb_build_object('paid', true, 'paidAt', private.supply_stamp(yesterday), 'accountId', 7001, 'accountTitle', 'Касса QA', 'version', 5), intent, true) then
    raise exception 'FAIL 30'; end if;
  j := public.supply_list(v, today - 1, today + 1, 'PM-', 'marked');
  row := j->'rows'->0;
  if (j->>'total')::int <> 1 or row->'payment'->>'state' <> 'marked' or row->'data'->>'accountTitle' <> 'Касса QA' or row->'data'->>'paidDate' <> (today - 1)::text then raise exception 'FAIL 31: %', j; end if;
  if (public.supply_list(v, today - 1, today + 1, 'PM-', 'unpaid')->>'total')::int <> 1 then raise exception 'FAIL 32: отмеченная среди неоплаченных'; end if;
  perform pg_temp.refuses(format('select public.stock_supply_unpost_check(%L)', act), 'отмечена оплаченной', '33');
  select details into j from public.audit_logs where entity_id = act and action_code = 'stock.supplies.paid' and user_id = poster;
  if j->>'number' <> 'PM-1' or j->>'account' <> 'Касса QA' or j ? 'source' then raise exception 'FAIL 34: %', j; end if;
  c := format('select count(*) from public.audit_logs where entity_id = %L', act);
  if pg_temp.sees(auditor, c) <> 0 or pg_temp.sees(poster, c) <> 1 or pg_temp.sees(fin, c) <> 0 then raise exception 'FAIL 35: журнал'; end if;
  perform pg_temp.act_as(poster);
  -- Второй обработчик того же намерения журнал не повторяет.
  if public.stock_supply_payment_finish(v, 9966001, jsonb_build_object('paid', true, 'paidAt', private.supply_stamp(yesterday), 'accountId', 7001, 'accountTitle', 'Касса QA'), intent, true) then raise exception 'FAIL 36'; end if;
  if (public.stock_supply_payment_target(v, draft)->>'defaultAccountId')::int is distinct from 7001 then raise exception 'FAIL 37: счёт поставщика'; end if;

  -- (г) Снятие: прошлая дата остаётся для предупреждения.
  intent := public.stock_supply_payment_begin(v, act, false);
  perform public.stock_supply_payment_finish(v, 9966001, '{"paid": false}', intent, true);
  j := public.stock_supply_payment_target(v, act);
  if (j->>'paid')::boolean or j->>'lastPaidDate' <> (today - 1)::text or j->'pending' <> 'null' then raise exception 'FAIL 40: %', j; end if;
  if (select details->>'account' from public.audit_logs where entity_id = act and action_code = 'stock.supplies.unpaid') <> 'Касса QA' then raise exception 'FAIL 41'; end if;

  -- (д) Накладная из Quick Resto: копия меняется сразу, хэш сброшен, начатое чтение — заново.
  insert into private.supply_documents(account_id, venue_id, qr_id, data) values (a, v, 9966003, jsonb_build_object('id', 9966003, 'version', 1,
    'number', 'PM-3', 'invoiceAt', private.supply_stamp(now()), 'invoiceDate', today, 'providerId', 99601, 'providerName', 'Поставщик PM QA',
    'storeId', 9041, 'storeTitle', 'Кухня PM QA', 'processed', true, 'paid', false, 'amountCents', 5000, 'authorName', null, 'businessId', 1,
    'paidAt', null, 'paidDate', null, 'accountId', null, 'accountTitle', null, 'issues', '["Не указан поставщик"]'::jsonb)) returning id into doc;
  delete from private.supply_jobs where venue_id = v and state in ('pending', 'running');
  insert into private.supply_sources(venue_id, account_id, provider, version, source_hash, rows) values (v, a, 'qa', 1, 'qa', 1)
    on conflict (venue_id) do update set source_hash = 'qa';
  insert into private.supply_jobs(account_id, venue_id, state, phase, cursor, lease, claimed_at, request, payload)
    values (a, v, 'running', 'financial_verify', 1, gen_random_uuid(), now(), '{}', '{"provider": "qa", "first": [1], "second": [1], "facts": [1]}') returning id into job;
  intent := public.stock_supply_payment_begin(v, doc, true, noon, 7002);
  perform public.stock_supply_payment_finish(v, 9966003, jsonb_build_object('paid', true, 'paidAt', private.supply_stamp(noon), 'accountId', 7002, 'accountTitle', 'Банк QA', 'version', 9), intent, true);
  select data into j from private.supply_documents where id = doc;
  if j->>'paid' <> 'true' or j->>'paidAt' <> private.supply_stamp(noon) or j->>'accountId' <> '7002' or j->>'version' <> '9'
     or j->'issues' <> '["Не указан поставщик"]' then raise exception 'FAIL 50: %', j; end if;
  perform private.supply_validate_facts(jsonb_build_array(j), true);
  if (select source_hash from private.supply_sources where venue_id = v) <> '' then raise exception 'FAIL 51: хэш'; end if;
  if (select (state, phase, cursor, lease, payload->'facts') from private.supply_jobs where id = job) is distinct from ('pending'::text, 'grid_first'::text, 0, null::uuid, '[]'::jsonb) then
    raise exception 'FAIL 52: чтение продолжилось'; end if;
  if (select (action, actor_name) from private.supply_history where document_id = doc order by id desc limit 1) is distinct from ('marked_paid'::text, 'QA'::text) then raise exception 'FAIL 53'; end if;
  if private.supply_read_at(doc) is not null then raise exception 'FAIL 54: своя отметка принята за чтение'; end if;
  if public.supply_detail(v, doc)->'payment'->>'state' <> 'marked' then raise exception 'FAIL 55'; end if;
  if (select entity_id from public.audit_logs where action_code = 'stock.supplies.paid' and details->>'number' = 'PM-3') <> doc then raise exception 'FAIL 56'; end if;

  -- (е) Отметку сняли прямо в Quick Resto: пишем как замеченное, а не как действие человека.
  seen := public.stock_supply_payment_target(v, doc)->>'seen';
  if public.stock_supply_payment_finish(v, 9966003, '{"paid": false}', null, false, 'старое', poster) then raise exception 'FAIL 59: запоздалое чтение затёрло отметку'; end if;
  perform public.stock_supply_payment_finish(v, 9966003, '{"paid": false}', null, true, seen, poster);
  if (select (details->>'source', user_id) from public.audit_logs where action_code = 'stock.supplies.unpaid' and details->>'number' = 'PM-3') is distinct from ('quickresto'::text, poster) then raise exception 'FAIL 60'; end if;
  if public.stock_supply_payment_target(v, doc)->>'lastPaidDate' <> today::text then raise exception 'FAIL 61'; end if;

  -- (ж) Чтение накладных увидело нашу отметку раньше нас: запись в журнале всё равно есть.
  intent := public.stock_supply_payment_begin(v, doc, true, noon, 7001);
  update private.supply_documents set data = data || jsonb_build_object('paid', true, 'paidAt', private.supply_stamp(noon), 'paidDate', today, 'accountId', 7001, 'accountTitle', 'Касса QA') where id = doc;
  perform public.stock_supply_payment_finish(v, 9966003, jsonb_build_object('paid', true, 'paidAt', private.supply_stamp(noon), 'accountId', 7001, 'accountTitle', 'Касса QA'), intent, true);
  select count(*) into n from public.audit_logs where action_code = 'stock.supplies.paid' and details->>'number' = 'PM-3';
  if n <> 2 then raise exception 'FAIL 70: записей %', n; end if;

  -- (з) Опоздавший обработчик прошлого намерения не закрывает новое и не пишет чужого автора.
  stale := intent;
  intent := public.stock_supply_payment_begin(v, doc, false);
  if public.stock_supply_payment_finish(v, 9966003, '{"paid": false}', stale, true) or public.stock_supply_payment_finish(v, 9966003, '{"paid": false}', null, false, public.stock_supply_payment_target(v, doc)->>'seen') then
    raise exception 'FAIL 80: закрыто чужое намерение'; end if;
  if (select pending->>'id' from private.supply_payment_marks where qr_id = 9966003) <> intent::text or not (public.stock_supply_payment_target(v, doc)->>'paid')::boolean then raise exception 'FAIL 81'; end if;
  if not public.stock_supply_payment_finish(v, 9966003, '{"paid": false}', intent, true) then raise exception 'FAIL 82'; end if;
  raise notice 'supply_payment_marks: OK';
end;
$test$;
rollback;
