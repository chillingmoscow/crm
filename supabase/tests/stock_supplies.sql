-- Приходные накладные (миграция 539): права, отказы, повтор ключа, список вместе с зеркалом Quick Resto,
-- закрытые цены. Нужна локальная БД с seed (owner@test.com). Всё откатывается в конце.
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/stock_supplies.sql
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
-- Сколько строк видит человек под RLS.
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
  flour uuid; milk uuid; semi uuid;
  r_author uuid; r_poster uuid; r_audit uuid; r_fin uuid; r_plain uuid;
  author uuid := gen_random_uuid(); author2 uuid := gen_random_uuid(); poster uuid := gen_random_uuid();
  auditor uuid := gen_random_uuid(); fin uuid := gen_random_uuid(); plain uuid := gen_random_uuid(); x uuid;
  key uuid := gen_random_uuid(); act uuid; act2 uuid; j jsonb; l jsonb; doc uuid; doc_old uuid; n integer; c text;
  many jsonb; row jsonb; today date;
  save text := 'select public.stock_supply_save(%L, null, 0, %L, %L, %L, %L, null, %L, null, %L)';
begin
  insert into public.stores(account_id, external_id, title, local_venue_id) values (a, '9031', 'Кухня SU QA', v), (a, '9032', 'Закрытый SU QA', v);
  update public.stores set archived_at = now() where account_id = a and external_id = '9032';
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name) values (a, 'su-1', 'Мука SU QA', 2, 'кг') returning id into flour;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name) values (a, 'su-2', 'Молоко SU QA', 3, 'л') returning id into milk;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name, kind) values (a, 'su-3', 'Тесто SU QA', 2, 'кг', 'semi_finished') returning id into semi;
  insert into public.stock_suppliers(account_id, external_id, class_name, title, deleted) values
    (a, '99501', 'Organization', 'Поставщик А QA', false), (a, '99502', 'Businessman', 'Поставщик Б QA', true);
  insert into public.stock_vat_rates(account_id, external_id, value) values (a, 1, 0), (a, 2, 10), (a, 4, 22) on conflict do nothing;

  insert into public.roles(venue_id, name, code) values (v, 'SU author', 'su_author_qa') returning id into r_author;
  insert into public.roles(venue_id, name, code) values (v, 'SU poster', 'su_poster_qa') returning id into r_poster;
  insert into public.roles(venue_id, name, code) values (v, 'SU audit', 'su_audit_qa') returning id into r_audit;
  insert into public.roles(venue_id, name, code) values (v, 'SU fin', 'su_fin_qa') returning id into r_fin;
  insert into public.roles(venue_id, name, code) values (v, 'SU plain', 'su_plain_qa') returning id into r_plain;
  if exists (select 1 from public.role_permissions rp join public.permissions p on p.id = rp.permission_id
              where rp.role_id = r_plain and rp.granted and p.code in ('stock.create_supplies', 'stock.post_supplies')) then
    raise exception 'FAIL 1: новая должность сама получила накладные';
  end if;
  delete from public.role_permissions where role_id in (r_author, r_poster, r_audit, r_fin, r_plain);
  insert into public.role_permissions(role_id, permission_id, granted)
    select r_author, id, true from public.permissions where code = 'stock.create_supplies'
    union all select r_poster, id, true from public.permissions where code in ('stock.post_supplies', 'org.view_audit')
    union all select r_audit, id, true from public.permissions where code = 'org.view_audit'
    union all select r_fin, id, true from public.permissions where code = 'finance.view_transactions'
    union all select r_plain, id, true from public.permissions where code in ('stock.create_acts', 'stock.post_acts');
  foreach x in array array[author, author2, poster, auditor, fin, plain] loop
    insert into auth.users(id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
      values (x, 'authenticated', 'authenticated', 'su-' || x || '@qa.invalid', '{}', '{}', now(), now());
    insert into public.profiles(id, first_name, active_venue_id) values (x, 'QA', v) on conflict (id) do update set first_name = 'QA', active_venue_id = v;
    insert into public.user_venue_roles(user_id, venue_id, role_id, status) values (x, v,
      case x when poster then r_poster when auditor then r_audit when fin then r_fin when plain then r_plain else r_author end, 'active');
  end loop;
  l := jsonb_build_array(jsonb_build_object('productId', flour, 'quantity', 2, 'amountCents', 12640, 'vatRate', 10),
                         jsonb_build_object('productId', milk, 'quantity', 1.5, 'amountCents', 10000, 'vatRate', 0));

  -- (а) Отказы.
  perform pg_temp.act_as(plain);
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, l, now()), 'Нет права вносить накладные', '10');
  perform pg_temp.act_as(poster);
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, l, now()), 'Нет права вносить накладные', '11');
  perform pg_temp.act_as(author);
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99502', 'QA-1', 9031, l, now()), 'Поставщика больше нет', '12');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '77777', 'QA-1', 9031, l, now()), 'Поставщика больше нет', '13');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9032, l, now()), 'Склад недоступен', '14');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'б/н', 9031, l, now()), 'Без номера', '15');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, l, now() + interval '1 day'), 'в будущем', '16');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, l, now() - interval '2 years'), 'год назад', '17');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, '[]'::jsonb, now()), 'Добавьте позицию', '18');
  select jsonb_agg(l->0) into many from generate_series(1, 101);
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, many, now()), 'не больше 100', '19');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, jsonb_set(l, '{0,productId}', to_jsonb(semi)), now()), 'только ингредиенты', '20');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, jsonb_set(l, '{0,vatRate}', '7'), now()), 'Ставки НДС 7 % нет', '21');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, jsonb_set(l, '{0,amountCents}', '-1'), now()), 'Проверьте сумму', '22');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, jsonb_set(l, '{0,amountCents}', '10.5'), now()), 'Проверьте сумму', '23');
  perform pg_temp.refuses(format(save, v, gen_random_uuid(), '99501', 'QA-1', 9031, jsonb_set(l, '{0,quantity}', '0'), now()), 'Проверьте количество', '24');
  perform pg_temp.refuses(format('select public.stock_act_save(%L, null, 0, %L, ''supply'', null, %L)', v, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('productId', flour, 'quantity', 1))), 'Проверьте вид акта', '25');
  perform pg_temp.refuses(format('insert into public.stock_acts(account_id, venue_id, kind, business_date, supplier_name) values (%L, %L, ''writeoff'', current_date, ''x'')', a, v), 'stock_acts_supplier_check', '26');
  perform pg_temp.refuses(format('insert into public.stock_acts(account_id, venue_id, kind, business_date) values (%L, %L, ''supply'', current_date)', a, v), 'stock_acts_supplier_check', '27');

  -- (б) Создание, повтор ключа, чужие глаза.
  j := public.stock_supply_save(v, null, 0, key, '99501', ' QA-77 ', 9031, 'приём', l);
  act := (j->>'id')::uuid;
  if (select (status, supplier_name, supplier_number) from public.stock_acts where id = act) is distinct from ('saved'::text, 'Поставщик А QA'::text, 'QA-77'::text) then
    raise exception 'FAIL 30: шапка накладной'; end if;
  if (select string_agg(amount_cents || '/' || vat_rate || '/' || store_external_id || '/' || role, ',' order by position) from public.stock_act_lines where act_id = act)
     is distinct from '12640/10/9031/in,10000/0/9031/in' then raise exception 'FAIL 31: строки'; end if;
  j := public.stock_supply_save(v, null, 0, key, '99501', 'QA-78', 9031, 'приём', l);
  if (j->>'id')::uuid <> act or not (j->>'repeated')::boolean then raise exception 'FAIL 32: повтор создал вторую'; end if;
  -- Ввод поправили — форма узнаёт, что записан прежний; тот же ввод — обычный повтор.
  if not (j->>'changed')::boolean or (j->>'revision')::int <> 1 then raise exception 'FAIL 32а: поправленный ввод %', j; end if;
  if (public.stock_supply_save(v, null, 0, key, '99501', ' QA-77 ', 9031, 'приём', l)->>'changed')::boolean then raise exception 'FAIL 32б: тот же ввод'; end if;
  c := format('select count(*) from public.stock_acts where id = %L', act);
  if pg_temp.sees(author, c) <> 1 or pg_temp.sees(poster, c) <> 1 or pg_temp.sees(fin, c) <> 1 then raise exception 'FAIL 33: не видна своим'; end if;
  if pg_temp.sees(author2, c) <> 0 or pg_temp.sees(plain, c) <> 0 or pg_temp.sees(auditor, c) <> 0 then raise exception 'FAIL 34: видна чужим'; end if;
  if pg_temp.sees(author2, format('select count(*) from public.stock_act_lines where act_id = %L', act)) <> 0 then raise exception 'FAIL 35: видны чужие цены'; end if;
  if pg_temp.sees(author, 'select count(*) from public.stock_suppliers where external_id = ''99501''') <> 1
     or pg_temp.sees(plain, 'select count(*) from public.stock_suppliers') <> 0 then raise exception 'FAIL 36: справочник поставщиков'; end if;

  -- (в) Журнал: с суммами, но не для каждого, кто читает журнал.
  select details into j from public.audit_logs where entity_id = act and action_code = 'stock.acts.created';
  if j->>'supplier' <> 'Поставщик А QA' or j->>'supplierNumber' <> 'QA-77' or (j->>'amountCents')::int <> 22640
     or (j->'items'->0->>'amountCents')::int <> 12640 then raise exception 'FAIL 40: содержимое журнала %', j; end if;
  c := format('select count(*) from public.audit_logs where entity_id = %L', act);
  if pg_temp.sees(auditor, c) <> 0 then raise exception 'FAIL 41: цены в журнале видны без права'; end if;
  if pg_temp.sees(poster, c) <> 1 then raise exception 'FAIL 42: журнал не виден проводящему'; end if;

  -- (г) Подсказки и повтор номера: видны автору без чужих сумм.
  perform pg_temp.act_as(author2);
  select e into row from jsonb_array_elements(public.stock_supply_hints(v)) e where e->>'supplierExternalId' = '99501';
  if row->>'storeExternalId' <> '9031' or row->>'vatRate' is null or row ? 'amountCents' then raise exception 'FAIL 50: подсказка %', row; end if;
  if public.stock_supply_number_seen(v, 'qa-77')->>'supplierName' is distinct from 'Поставщик А QA' then raise exception 'FAIL 51: номер не узнан'; end if;
  if public.stock_supply_number_seen(v, 'QA-77', act) is not null or public.stock_supply_number_seen(v, ' ') is not null then raise exception 'FAIL 52: номер самой накладной'; end if;
  perform pg_temp.act_as(plain);
  perform pg_temp.refuses(format('select public.stock_supply_hints(%L)', v), 'Нет доступа', '53');

  -- (д) Отправка: несошедшаяся сумма ждёт человека, правка снимает ожидание.
  perform public.stock_act_record_send(act, '[]'::jsonb, 'send_failed', 'Сумма в Quick Resto не сошлась', 1, true);
  if (select (status, send_hold) from public.stock_acts where id = act) is distinct from ('send_failed'::text, true) then raise exception 'FAIL 60: ожидание'; end if;
  perform pg_temp.act_as(author);
  j := public.stock_supply_save(v, act, 1, gen_random_uuid(), '99501', 'QA-77', 9031, 'приём', jsonb_set(l, '{0,amountCents}', '12650'));
  if (select (status, send_hold, last_error) from public.stock_acts where id = act) is distinct from ('saved'::text, false, null::text) then raise exception 'FAIL 61: правка не сняла ожидание'; end if;
  if (select (details->'before'->'items'->0->>'amountCents')::int from public.audit_logs where entity_id = act and action_code = 'stock.acts.updated') <> 12640 then raise exception 'FAIL 62: в журнале нет прежней суммы'; end if;
  perform public.stock_act_record_send(act, jsonb_build_array(jsonb_build_object('storeExternalId', 9031, 'qrExternalId', 9955001, 'qrNumber', 'QA-77')), 'pending', null, 2);

  -- (е) Список: одна строка, сумма без задвоения, отклонённая не в сумме.
  today := (now() at time zone 'Europe/Moscow')::date;
  j := public.stock_supply_save(v, null, 0, gen_random_uuid(), '99501', '', 9031, null, jsonb_build_array(l->1));
  act2 := (j->>'id')::uuid;
  perform pg_temp.act_as(author);
  perform pg_temp.refuses(format('select public.supply_list(%L, %L, %L)', v, today - 1, today + 1), 'Нет доступа', '70');
  perform pg_temp.act_as(poster);
  j := public.supply_list(v, today - 1, today + 1, 'Поставщик А QA');
  if (j->>'total')::int <> 2 or (j->>'amountCents')::int <> 22650 then raise exception 'FAIL 71: неотправленная в сумме %', j - 'providers'; end if;
  if not exists (select 1 from jsonb_array_elements(j->'rows') e where e->'data'->>'number' = 'Без номера' and e->'act'->>'status' = 'saved') then raise exception 'FAIL 72'; end if;
  -- Зеркало прочитало документ: строка та же, сведения — свежее.
  insert into private.supply_documents(account_id, venue_id, qr_id, data) values (a, v, 9955001, jsonb_build_object('id', 9955001, 'version', 1,
    'number', 'QA-77', 'invoiceAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'invoiceDate', today, 'providerId', 99501, 'providerName', 'Поставщик А QA',
    'storeId', 9031, 'storeTitle', 'Кухня SU QA', 'processed', false, 'paid', false, 'amountCents', 22650, 'authorName', 'api', 'businessId', 1,
    'paidAt', null, 'paidDate', null, 'accountId', null, 'accountTitle', null, 'issues', '[]'::jsonb)) returning id into doc;
  insert into private.supply_history(document_id, account_id, venue_id, revision, action, reason) values (doc, a, v, 1, 'created', 'QA');
  -- Старый черновик той же накладной правка заменила: в списке его быть не должно.
  insert into private.supply_documents(account_id, venue_id, qr_id, data) select a, v, 9955000, data || '{"id": 9955000}' from private.supply_documents where id = doc returning id into doc_old;
  insert into public.stock_act_qr_docs(account_id, act_id, store_external_id, qr_external_id, qr_number, deleted) values (a, act, 9031, 9955000, 'QA-77', true);
  j := public.supply_list(v, today - 1, today + 1, 'Поставщик А QA');
  if (j->>'total')::int <> 2 or (j->>'amountCents')::int <> 22650 then raise exception 'FAIL 73: задвоение % %', j->'total', j->'amountCents'; end if;
  select e into row from jsonb_array_elements(j->'rows') e where e->'data'->>'number' = 'QA-77';
  if row->>'id' <> doc::text or row->>'documentId' <> doc::text or row->'act'->>'id' <> act::text or row->'data'->>'authorName' <> 'QA' then raise exception 'FAIL 74: строка %', row; end if;
  if (public.supply_list(v, today - 1, today + 1, 'Поставщик А QA', p_view => 'pending')->>'total')::int <> 2
     or (public.supply_list(v, today - 1, today + 1, 'Поставщик А QA', p_view => 'mine')->>'total')::int <> 0 then raise exception 'FAIL 75: выборки'; end if;
  perform public.stock_act_reject(act2, 1, 'не та');
  j := public.supply_list(v, today - 1, today + 1, 'Поставщик А QA');
  if (j->>'amountCents')::int <> 22650 or (j->>'total')::int <> 1 then raise exception 'FAIL 76: отклонённая'; end if;

  -- (ж) Проведение; перепроверка — только если отмену показало чтение, а не связь с расходом.
  update public.stock_acts set updated_at = now() + interval '1 minute' where id = act;
  perform public.stock_act_mark_posting(act, 2);
  perform public.stock_act_mark_posted(act);
  update public.stock_acts set updated_at = now() + interval '1 minute' where id = act;
  update private.supply_documents set updated_at = now() + interval '5 minutes' where id = doc;
  if act = any(public.stock_supply_recheck(100)) then raise exception 'FAIL 80: лишняя перепроверка'; end if;
  select e into row from jsonb_array_elements(public.supply_list(v, today - 1, today + 1, 'QA-77')->'rows') e;
  if not (row->'data'->>'processed')::boolean then raise exception 'FAIL 81: проведённая показана черновиком'; end if;
  -- Перед проведением в Quick Resto исправили сумму, а чтение было раньше нашей отметки: верим Quick Resto.
  update private.supply_documents set data = data || '{"processed": true, "amountCents": 22700}' where id = doc;
  if (public.supply_list(v, today - 1, today + 1, 'QA-77')->>'amountCents')::int <> 22700 then raise exception 'FAIL 81а: сумма проведённой'; end if;
  update private.supply_documents set data = data || '{"processed": false, "amountCents": 22650}' where id = doc;
  insert into private.supply_history(document_id, account_id, venue_id, revision, action, reason, created_at) values (doc, a, v, 2, 'updated', 'QA', now() + interval '6 minutes');
  if not act = any(public.stock_supply_recheck(100)) then raise exception 'FAIL 82: отмена в Quick Resto не замечена'; end if;

  -- (з) Оплаченную нельзя отменить; связанный расход без финансовых прав не виден.
  update private.supply_documents set data = data || '{"paid": true}' where id = doc;
  perform pg_temp.refuses(format('select public.stock_supply_unpost_check(%L)', act), 'отмечена оплаченной', '90');
  update private.supply_documents set data = data || '{"paid": false}' where id = doc;
  perform public.stock_supply_unpost_check(act);
  insert into private.supply_history(document_id, account_id, venue_id, revision, action, actor_name, reason, after_data) values (doc, a, v, 3, 'payment_linked', 'QA', 'QA', '{"publicId": 1}');
  j := public.supply_detail(v, doc);
  if exists (select 1 from jsonb_array_elements(j->'history') e where e->>'action' like 'payment%') or (j->>'canLink')::boolean or j->'payments' <> '[]'::jsonb then
    raise exception 'FAIL 91: видны связанные расходы'; end if;
  perform pg_temp.refuses(format('select public.supply_payment_candidates(%L, %L)', v, doc), 'Нет доступа', '92');
  perform pg_temp.act_as(fin);
  if not exists (select 1 from jsonb_array_elements(public.supply_detail(v, doc)->'history') e where e->>'action' = 'payment_linked') then raise exception 'FAIL 93: финансам не видно'; end if;
  perform pg_temp.refuses(format('select public.stock_supply_unpost_check(%L)', act), 'Нет права проводить', '94');
  if has_function_privilege('authenticated', 'public.stock_supply_recheck(integer)', 'execute') then raise exception 'FAIL 95'; end if;

  -- (и) Удалили в Quick Resto: накладной в списке нет, но со связанным расходом она остаётся — связь надо снять.
  update public.stock_acts set status = 'deleted' where id = act;
  update public.stock_act_qr_docs set deleted = true where act_id = act;
  update private.supply_documents set source_missing = true where id = doc;
  if (public.supply_list(v, today - 1, today + 1, 'QA-77', p_missing => true)->>'total')::int <> 0 then raise exception 'FAIL 96: удалённая в списке'; end if;
  set local session_replication_role = replica;
  insert into private.supply_payment_links(account_id, venue_id, document_id, transaction_id, amount_cents) values (a, v, doc, gen_random_uuid(), 22650);
  set local session_replication_role = origin;
  if (public.supply_list(v, today - 1, today + 1, 'QA-77', p_missing => true)->>'total')::int <> 1 then raise exception 'FAIL 97: связанный расход спрятан'; end if;
  raise notice 'stock_supplies: OK';
end;
$test$;
rollback;
