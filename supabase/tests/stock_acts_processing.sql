-- Акты переработки (миграция 533): шаблоны, строки результата, права, проведение без
-- ответственного и снятие метки auto_post_by. Нужна локальная БД с seed (owner@test.com).
-- Всё откатывается в конце.
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/stock_acts_processing.sql
begin;
create function pg_temp.act_as(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true),
         set_config('request.jwt.claim.sub', p::text, true)
$$;
-- Команда должна отказать с этим текстом.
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

do $test$
declare
  a uuid := 'cccccccc-0000-0000-0000-000000000001';
  v uuid := 'dddddddd-0000-0000-0000-000000000001';
  s1 uuid; s2 uuid; p1 uuid; p2 uuid; bonche uuid; other uuid; semi uuid; std uuid; prem uuid;
  r_master uuid; r_plain uuid; r_mgr uuid;
  master uuid := gen_random_uuid(); plain uuid := gen_random_uuid(); mgr uuid := gen_random_uuid(); x uuid;
  tpl uuid := gen_random_uuid(); key uuid := gen_random_uuid(); act uuid; j jsonb; rev integer; n integer; q numeric;
  stamp timestamptz; k text; templates jsonb;
begin
  insert into public.stores(account_id, external_id, title, local_venue_id) values
    (a, '9016', 'Сейф PR QA', v), (a, '9002', 'Зал PR QA', v);
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name) values
    (a, 'pr-1', 'Стандарт QA / Себеро / Ваниль', 2, 'кг') returning id into s1;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name) values
    (a, 'pr-2', 'стандарт qa / Деус / Личи', 2, 'кг') returning id into s2;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name) values
    (a, 'pr-3', 'Премиум QA / Бонч / Барбарис', 2, 'кг') returning id into bonche;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name) values
    (a, 'pr-4', 'Чаша QA / Бонч', 1, 'шт') returning id into other;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name, kind) values
    (a, 'pr-5', 'Стандарт QA / Микс', 2, 'кг', 'semi_finished') returning id into semi;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name) values
    (a, 'pr-6', 'Табак QA / Стандарт', 2, 'кг') returning id into std;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name) values
    (a, 'pr-7', 'Табак QA / Премиум', 2, 'кг') returning id into prem;

  insert into public.roles(venue_id, name, code) values (v, 'PR master', 'pr_master_qa') returning id into r_master;
  insert into public.roles(venue_id, name, code) values (v, 'PR plain', 'pr_plain_qa') returning id into r_plain;
  insert into public.roles(venue_id, name, code) values (v, 'PR manager', 'pr_mgr_qa') returning id into r_mgr;
  delete from public.role_permissions where role_id in (r_master, r_plain, r_mgr);
  -- У мастера только переработка: форме хватает её одной.
  insert into public.role_permissions(role_id, permission_id, granted)
    select r_master, id, true from public.permissions where code = 'stock.create_processing'
    union all select r_plain, id, true from public.permissions where code = 'stock.create_acts'
    union all select r_mgr, id, true from public.permissions where code in ('stock.post_processing', 'org.manage_venues');
  foreach x in array array[master, plain, mgr] loop
    insert into auth.users(id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
      values (x, 'authenticated', 'authenticated', 'pr-' || x || '@qa.invalid', '{}', '{}', now(), now());
    insert into public.profiles(id, first_name, active_venue_id) values (x, 'QA', v) on conflict (id) do update set active_venue_id = v;
    insert into public.user_venue_roles(user_id, venue_id, role_id, status)
      values (x, v, case x when master then r_master when mgr then r_mgr else r_plain end, 'active');
  end loop;
  delete from public.stock_store_rules where venue_id = v;

  -- (а) Настройки: только с org.manage_venues, с проверкой складов, категорий и результата.
  templates := jsonb_build_array(jsonb_build_object('id', tpl, 'name', ' Табак QA ', 'fromStore', 9016, 'toStore', 9002, 'rules',
    jsonb_build_array(jsonb_build_object('category', 'Стандарт QA', 'productId', std), jsonb_build_object('category', 'Премиум QA', 'productId', prem))));
  perform pg_temp.act_as(master);
  perform pg_temp.refuses(format('select public.stock_processing_settings_save(%L, %L)', v, templates), 'Нет права менять настройки', '1');
  perform pg_temp.act_as(mgr);
  perform pg_temp.refuses(format('select public.stock_processing_settings_save(%L, %L)', v, jsonb_set(templates, '{0,toStore}', '9016')), 'разные склады', '2');
  perform pg_temp.refuses(format('select public.stock_processing_settings_save(%L, %L)', v, jsonb_set(templates, '{0,toStore}', '777')), 'не относится к этому заведению', '3');
  perform pg_temp.refuses(format('select public.stock_processing_settings_save(%L, %L)', v, jsonb_set(templates, '{0,rules,1,category}', '"стандарт qa"')), 'указана дважды', '4');
  perform pg_temp.refuses(format('select public.stock_processing_settings_save(%L, %L)', v, jsonb_set(templates, '{0,rules,1,productId}', to_jsonb(semi::text))), 'выберите ингредиент результата', '5');
  perform pg_temp.refuses(format('select public.stock_processing_settings_save(%L, %L)', v, jsonb_set(templates, '{0,rules,0,category}', '"Стан]дарт"')), 'проверьте категорию', '6');
  perform public.stock_processing_settings_save(v, templates);
  if (select processing_templates->0->>'name' from public.stock_store_rules where venue_id = v) <> 'Табак QA' then raise exception 'FAIL 7: имя не обрезано'; end if;
  select count(*) into n from public.audit_logs where venue_id = v and action_code = 'stock.acts.settings_saved' and created_at >= now() and details->'after' ? 'processingTemplates';
  perform public.stock_processing_settings_save(v, templates);
  if n <> 1 or (select count(*) from public.audit_logs where venue_id = v and action_code = 'stock.acts.settings_saved' and created_at >= now() and details->'after' ? 'processingTemplates') <> 1 then
    raise exception 'FAIL 8: журнал настроек — одна запись на изменение';
  end if;

  -- (б) Сохранение: право, шаблон, категория, вид; результат собирает база.
  perform pg_temp.act_as(plain);
  perform pg_temp.refuses(format('select public.stock_act_save(%L, null, 0, %L, ''processing'', null, %L, p_template => %L)', v, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('productId', s1, 'quantity', 0.2)), tpl), 'Нет права оформлять акты', '10');
  perform pg_temp.act_as(master);
  perform pg_temp.refuses(format('select public.stock_act_save(%L, null, 0, %L, ''writeoff'', null, %L, 1)', v, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('productId', s1, 'quantity', 0.2))), 'Нет права оформлять акты', '11');
  perform pg_temp.refuses(format('select public.stock_act_save(%L, null, 0, %L, ''processing'', null, %L)', v, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('productId', s1, 'quantity', 0.2))), 'Шаблон переработки изменился', '12');
  perform pg_temp.refuses(format('select public.stock_act_save(%L, null, 0, %L, ''processing'', null, %L, p_template => %L)', v, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('productId', other, 'quantity', 1)), tpl), 'не подходит к шаблону', '13');
  perform pg_temp.refuses(format('select public.stock_act_save(%L, null, 0, %L, ''processing'', null, %L, p_template => %L)', v, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('productId', semi, 'quantity', 1)), tpl), 'не подходит к шаблону', '14');
  perform pg_temp.refuses(format('select public.stock_act_save(%L, null, 0, %L, ''processing'', null, %L, 7, p_template => %L)', v, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('productId', s1, 'quantity', 0.2)), tpl), 'У переработки нет причины', '15');
  j := public.stock_act_save(v, null, 0, key, 'processing', 'перенос', jsonb_build_array(
    jsonb_build_object('productId', s1, 'quantity', 0.2), jsonb_build_object('productId', bonche, 'quantity', 0.08),
    jsonb_build_object('productId', s2, 'quantity', 0.125)), p_template => tpl);
  act := (j->>'id')::uuid;
  if (select count(*) from public.stock_act_lines where act_id = act and role = 'out' and store_external_id = 9016 and group_key in ('Стандарт QA', 'Премиум QA')) <> 3 then
    raise exception 'FAIL 16: строки «ушло»'; end if;
  select quantity into q from public.stock_act_lines where act_id = act and role = 'in' and product_id = std and store_external_id = 9002;
  if q is distinct from 0.325 then raise exception 'FAIL 17: итог «Стандарта» %', q; end if;
  if (select count(*) from public.stock_act_lines where act_id = act and role = 'in') <> 2 then raise exception 'FAIL 18: строк результата'; end if;
  if (select (auto_post_by, template_name, from_phone) from public.stock_acts where id = act) is distinct from (master, 'Табак QA'::text, false) then
    raise exception 'FAIL 19: снимок шаблона и метка проведения'; end if;
  if (select (details->>'lines')::int from public.audit_logs where entity_id = act and action_code = 'stock.acts.created') <> 3 then
    raise exception 'FAIL 20: в журнале — только выбранные позиции'; end if;
  j := public.stock_act_save(v, null, 0, key, 'processing', 'перенос', jsonb_build_array(jsonb_build_object('productId', s1, 'quantity', 9)), p_template => tpl);
  if (j->>'id')::uuid <> act or not (j->>'repeated')::boolean then raise exception 'FAIL 21: повтор создал второй акт'; end if;

  -- (в) Документ на категорию: ключ группы различает документы одного склада.
  perform private.stock_act_record_send(act, jsonb_build_array(
    jsonb_build_object('storeExternalId', 9016, 'groupKey', 'Стандарт QA', 'qrExternalId', 990001, 'qrNumber', 'АП1'),
    jsonb_build_object('storeExternalId', 9016, 'groupKey', 'Премиум QA', 'qrExternalId', null)), 'send_failed', 'обрыв', 1);
  perform pg_temp.refuses(format('select public.stock_act_autopost_begin(%L, 1)', act), 'ещё не отправлен', '30');
  perform private.stock_act_record_send(act, jsonb_build_array(
    jsonb_build_object('storeExternalId', 9016, 'groupKey', 'Премиум QA', 'qrExternalId', 990002, 'qrNumber', 'АП2')), 'pending', null, 1);
  if (select string_agg(group_key || ':' || qr_external_id, ',' order by qr_external_id) from public.stock_act_qr_docs where act_id = act)
     is distinct from 'Стандарт QA:990001,Премиум QA:990002' then raise exception 'FAIL 31: документы по категориям'; end if;

  -- Правка неотправленного акта: прежняя ошибка снимается, отправка начинается заново.
  update public.stock_acts set status = 'send_failed', last_error = 'обрыв' where id = act;
  perform pg_temp.act_as(master);
  j := public.stock_act_save(v, act, 1, gen_random_uuid(), 'processing', 'перенос', jsonb_build_array(
    jsonb_build_object('productId', s1, 'quantity', 0.2), jsonb_build_object('productId', bonche, 'quantity', 0.08)), p_template => tpl);
  if (select (status, last_error) from public.stock_acts where id = act) is distinct from ('saved'::text, null::text) then
    raise exception 'FAIL 32: правка неотправленного акта'; end if;
  perform private.stock_act_record_send(act, '[]', 'pending', null, 2);

  -- (г) Проведение: автору ручная команда закрыта, серверная проводит от его имени.
  perform pg_temp.refuses(format('select public.stock_act_mark_posting(%L, 2)', act), 'Нет права проводить акты', '40');
  j := public.stock_act_autopost_begin(act, 2);
  rev := (j->>'revision')::int;
  if jsonb_array_length(j->'docs') <> 2 or rev <> 3 then raise exception 'FAIL 41: начало проведения %', j; end if;
  if (public.stock_act_autopost_begin(act, 3)->>'revision')::int <> 3 then raise exception 'FAIL 42: повтор начала'; end if;
  perform public.stock_act_autopost_finish(act);
  perform public.stock_act_autopost_finish(act);
  if (select (status, posted_by, auto_post_by) from public.stock_acts where id = act) is distinct from ('posted'::text, master, null::uuid) then
    raise exception 'FAIL 43: проведённый акт'; end if;
  if (select count(*) from public.audit_logs where entity_id = act and action_code = 'stock.acts.posted' and user_id = master) <> 1 then
    raise exception 'FAIL 44: журнал проведения'; end if;

  -- (д) Отмену делает ответственный, и сам акт больше не проводится, пока его не поправят.
  perform pg_temp.refuses(format('select public.stock_act_mark_unposted(%L)', act), 'Нет права проводить акты', '50');
  perform pg_temp.act_as(mgr);
  perform public.stock_act_mark_unposted(act);
  select status, revision into k, rev from public.stock_acts where id = act;
  if k <> 'pending' then raise exception 'FAIL 51: статус после отмены %', k; end if;
  perform pg_temp.refuses(format('select public.stock_act_autopost_begin(%L, %s)', act, rev), 'проводит ответственный', '52');
  -- Ответственный без права оформлять правит чужой акт: метка — его.
  j := public.stock_act_save(v, act, rev, gen_random_uuid(), 'processing', null, jsonb_build_array(jsonb_build_object('productId', s1, 'quantity', 0.3)), p_template => tpl);
  if (select auto_post_by from public.stock_acts where id = act) is distinct from mgr then raise exception 'FAIL 53: метка после правки'; end if;
  if (select string_agg(role || quantity, ',' order by position) from public.stock_act_lines where act_id = act) <> 'out0.3,in0.3' then
    raise exception 'FAIL 54: строки после правки'; end if;
  perform pg_temp.refuses(format('select public.stock_act_autopost_begin(%L, %s)', act, j->>'revision'), 'ещё не отправлен', '55');
  -- Отмена застрявшего проведения тоже снимает метку.
  perform private.stock_act_record_send(act, '[]', 'pending', null, (j->>'revision')::int);
  perform public.stock_act_autopost_begin(act, (j->>'revision')::int);
  perform public.stock_act_mark_unposted(act);
  if (select auto_post_by from public.stock_acts where id = act) is not null then raise exception 'FAIL 56: метка после отмены «Проводится»'; end if;
  select revision into rev from public.stock_acts where id = act;

  -- (е) Свой акт автор удаляет с правом на переработку, чужой не видит.
  perform pg_temp.act_as(plain);
  perform pg_temp.refuses(format('select public.stock_act_delete(%L, %s)', act, rev), 'Акт не найден', '60');
  perform pg_temp.act_as(master);
  perform public.stock_act_delete(act, rev);

  -- (ж) Разные единицы и архивный результат — отказ, а не неверный остаток.
  update public.ingredients set measure_unit_id = 1 where id = prem;
  perform pg_temp.refuses(format('select public.stock_act_save(%L, null, 0, %L, ''processing'', null, %L, p_template => %L)', v, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('productId', bonche, 'quantity', 0.1)), tpl), 'разные единицы', '70');
  update public.ingredients set archived_at = now() where id = std;
  perform pg_temp.refuses(format('select public.stock_act_save(%L, null, 0, %L, ''processing'', null, %L, p_template => %L)', v, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('productId', s1, 'quantity', 0.1)), tpl), 'Позиция результата', '71');

  -- (з) Серверные команды закрыты для пользователей.
  foreach k in array array['public.stock_act_autopost_begin(uuid,integer)', 'public.stock_act_autopost_finish(uuid)'] loop
    if has_function_privilege('authenticated', k, 'execute') or has_function_privilege('anon', k, 'execute') then
      raise exception 'FAIL 80: % доступна пользователям', k; end if;
  end loop;
end $test$;

-- (и) Настройки читает и тот, у кого только переработка (RLS).
do $test$
declare n integer;
begin
  perform pg_temp.act_as((select user_id from public.user_venue_roles u join public.roles r on r.id = u.role_id where r.code = 'pr_master_qa'));
  set local role authenticated;
  select count(*) into n from public.stock_store_rules;
  reset role;
  if n <> 1 then raise exception 'FAIL 90: шаблоны не видны автору переработки'; end if;
end $test$;
rollback;
\echo 'stock_acts_processing: OK'
