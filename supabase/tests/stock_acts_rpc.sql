-- Акты списания и приготовления из Sheerly: команды базы (миграция 526).
-- Повтор ключа запроса, права автора и ответственного, чтение чужих актов, проверки
-- причины и фото, склад по правилам, плательщик и его применение к зеркалу актов
-- Quick Resto, сервисные функции. Нужна локальная БД с seed (owner@test.com).
-- Всё откатывается в конце.
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/stock_acts_rpc.sql
begin;
do $test$
declare
  a uuid := 'cccccccc-0000-0000-0000-000000000001';
  v uuid := 'dddddddd-0000-0000-0000-000000000001';
  g_tobacco uuid; g_sub uuid;
  p1 uuid; p2 uuid; p_dish uuid; p_semi uuid; p_arch uuid; p_foreign uuid; foreign_acc uuid;
  r_staff uuid; r_mgr uuid;
  author uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  mgr uuid := gen_random_uuid();
  f1 uuid; f_other uuid; e1 uuid;
  x uuid;
begin
  insert into public.accounts(name, owner_id) values ('Чужой SA QA', 'bbbbbbbb-0000-0000-0000-000000000002') returning id into foreign_acc;

  -- Каталог: табак во вложенной группе (правило склада — на родительской группе).
  insert into public.ingredient_groups(account_id, external_id, name) values (a, 'sa-qa-g1', 'Табак SA QA') returning id into g_tobacco;
  insert into public.ingredient_groups(account_id, external_id, name, parent_group_id) values (a, 'sa-qa-g2', 'Табак / Премиум SA QA', g_tobacco) returning id into g_sub;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name)
    values (a, 'sa-qa-1', 'Бокал SA QA', 1, 'шт') returning id into p1;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name, group_id)
    values (a, 'sa-qa-2', 'Табак Мята SA QA', 7, 'г', g_sub) returning id into p2;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name, kind)
    values (a, 'sa-qa-5', 'Лимонад SA QA', 4, 'порция', 'dish') returning id into p_dish;
  insert into public.ingredients(account_id, external_id, name, measure_unit_id, measure_unit_name, kind)
    values (a, 'sa-qa-6', 'Заготовка SA QA', 2, 'кг', 'semi_finished') returning id into p_semi;
  insert into public.ingredients(account_id, external_id, name, archived_at)
    values (a, 'sa-qa-3', 'Архивная SA QA', now()) returning id into p_arch;
  insert into public.ingredients(account_id, external_id, name)
    values (foreign_acc, 'sa-qa-4', 'Чужая SA QA') returning id into p_foreign;

  -- Причины: видимая с фото, скрытая, видимая без фото, удалённая.
  insert into public.stock_discard_reasons(account_id, venue_id, external_id, title, hidden, photo_required, deleted) values
    (a, v, 101, 'Бой посуды SA QA', false, true, false),
    (a, v, 102, 'Перемещение табака SA QA', true, true, false),
    (a, v, 103, 'Расходные материалы SA QA', false, false, false),
    (a, v, 104, 'Удалённая SA QA', false, false, true);
  insert into public.stock_store_rules(account_id, venue_id, default_store_external_id, category_rules)
    values (a, v, 1, jsonb_build_array(jsonb_build_object('groupId', g_tobacco, 'storeExternalId', 2)));

  -- Должности: сотрудник (оформляет) и ответственный (проводит и разносит).
  insert into public.roles(venue_id, name, code) values (v, 'SA staff QA', 'sa_staff_qa') returning id into r_staff;
  insert into public.role_permissions(role_id, permission_id, granted)
    select r_staff, id, true from public.permissions where code = 'stock.create_acts'
  on conflict (role_id, permission_id) do update set granted = true;
  insert into public.roles(venue_id, name, code) values (v, 'SA manager QA', 'sa_manager_qa') returning id into r_mgr;
  insert into public.role_permissions(role_id, permission_id, granted)
    select r_mgr, id, true from public.permissions
     where code in ('stock.create_acts', 'stock.post_acts', 'stock.post_cooking', 'inventory.assign_writeoff_pool', 'inventory.view_results')
  on conflict (role_id, permission_id) do update set granted = true;

  foreach x in array array[author, other, mgr] loop
    insert into auth.users(id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
      values (x, 'authenticated', 'authenticated', 'sa-' || x || '@qa.invalid', '{}', '{}', now(), now());
    insert into public.profiles(id, first_name, active_venue_id) values (x, 'QA', v) on conflict (id) do update set active_venue_id = v;
    insert into public.user_venue_roles(user_id, venue_id, role_id, status) values (x, v, case when x = mgr then r_mgr else r_staff end, 'active');
  end loop;

  insert into public.account_files(account_id, storage_path, name, mime_type, size_bytes, uploaded_by)
    values (a, 'qa/sa-1.jpg', 'sa-1.jpg', 'image/jpeg', 100, author) returning id into f1;
  insert into public.account_files(account_id, storage_path, name, mime_type, size_bytes, uploaded_by)
    values (a, 'qa/sa-2.jpg', 'sa-2.jpg', 'image/jpeg', 100, other) returning id into f_other;
  insert into public.payroll_employees(account_id, venue_id, name, role_name) values (a, v, 'Иван SA QA', 'Бармен') returning id into e1;

  perform set_config('test.sa_v', v::text, true);
  perform set_config('test.sa_p1', p1::text, true);
  perform set_config('test.sa_p2', p2::text, true);
  perform set_config('test.sa_parch', p_arch::text, true);
  perform set_config('test.sa_pdish', p_dish::text, true);
  perform set_config('test.sa_psemi', p_semi::text, true);
  perform set_config('test.sa_pforeign', p_foreign::text, true);
  perform set_config('test.sa_author', author::text, true);
  perform set_config('test.sa_other', other::text, true);
  perform set_config('test.sa_mgr', mgr::text, true);
  perform set_config('test.sa_f1', f1::text, true);
  perform set_config('test.sa_fother', f_other::text, true);
  perform set_config('test.sa_e1', e1::text, true);
  perform set_config('test.sa_key1', gen_random_uuid()::text, true);
end $test$;

-- (ж) Сервисные функции закрыты для пользователей.
do $test$
begin
  if has_function_privilege('authenticated', 'private.stock_act_record_send(uuid,jsonb,text,text,integer)', 'execute')
     or has_function_privilege('anon', 'private.stock_act_record_send(uuid,jsonb,text,text,integer)', 'execute') then
    raise exception 'FAIL 1: private record_send is callable by users';
  end if;
  if has_function_privilege('authenticated', 'public.stock_act_record_send(uuid,jsonb,text,text,integer,boolean)', 'execute')
     or has_function_privilege('anon', 'public.stock_act_record_send(uuid,jsonb,text,text,integer,boolean)', 'execute')
     or not has_function_privilege('service_role', 'public.stock_act_record_send(uuid,jsonb,text,text,integer,boolean)', 'execute') then
    raise exception 'FAIL 2: public record_send must be service_role only';
  end if;
  if has_function_privilege('authenticated', 'private.stock_act_apply_payer(uuid,uuid,bigint)', 'execute')
     or has_function_privilege('anon', 'private.stock_act_apply_payer(uuid,uuid,bigint)', 'execute') then
    raise exception 'FAIL 3: apply_payer is callable by users';
  end if;
  -- Ревью 3: функция ищет документ в пределах аккаунта и заведения из строки зеркала.
  if to_regprocedure('private.stock_act_apply_payer(bigint)') is not null then
    raise exception 'FAIL 3a: apply_payer still matches by QR number alone';
  end if;
  if has_function_privilege('anon', 'public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb,bigint,jsonb,boolean,timestamptz,uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb,bigint,jsonb,boolean,timestamptz,uuid)', 'execute') then
    raise exception 'FAIL 4: stock_act_save grants';
  end if;
end $test$;

-- Автор: создание, повтор ключа, проверки строк, правка.
select set_config('request.jwt.claim.sub', current_setting('test.sa_author'), true),
       set_config('app.ctx_ready', '0', true);
set local role authenticated;
do $test$
declare
  v uuid := current_setting('test.sa_v')::uuid;
  p1 uuid := current_setting('test.sa_p1')::uuid;
  p2 uuid := current_setting('test.sa_p2')::uuid;
  f1 uuid := current_setting('test.sa_f1')::uuid;
  key1 uuid := current_setting('test.sa_key1')::uuid;
  lines jsonb;
  r jsonb; r2 jsonb; id1 uuid; id2 uuid;
  ln public.stock_act_lines%rowtype;
begin
  lines := jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 2, 'reasonExternalId', 101, 'myFault', true, 'photoFileIds', jsonb_build_array(f1)));
  r := public.stock_act_save(v, null, null, key1, 'writeoff', '  Разбил  ', lines);
  id1 := (r->>'id')::uuid;
  if id1 is null or (r->>'revision')::int <> 1 or (r->>'repeated')::boolean then raise exception 'FAIL 10: create %', r; end if;

  -- (а) Повтор с тем же ключом и вводом: тот же акт, repeated.
  r2 := public.stock_act_save(v, null, null, key1, 'writeoff', '  Разбил  ', lines);
  if (r2->>'id')::uuid <> id1 or not (r2->>'repeated')::boolean then raise exception 'FAIL 11: repeat %', r2; end if;
  -- Повтор создания с поправленным вводом: второго акта нет.
  r2 := public.stock_act_save(v, null, null, key1, 'writeoff', 'другое', lines);
  if (r2->>'id')::uuid <> id1 or not (r2->>'repeated')::boolean then raise exception 'FAIL 12: repeat changed %', r2; end if;
  if (select count(*) from public.stock_acts where request_key = key1) <> 1 then raise exception 'FAIL 13: duplicate act'; end if;

  -- Снимки и склад по умолчанию, дата — рабочая дата заведения.
  select * into ln from public.stock_act_lines where act_id = id1;
  if ln.product_name <> 'Бокал SA QA' or ln.unit_name <> 'шт' or ln.measure_unit_id <> 1 or ln.store_external_id <> 1
     or ln.reason_external_id <> 101 or ln.my_fault or ln.quantity <> 2 then
    raise exception 'FAIL 14: line snapshot %', row_to_json(ln);
  end if;
  if (select count(*) from public.stock_act_photos where act_id = id1 and line_id is null and file_id = f1) <> 1 then raise exception 'FAIL 15: photo'; end if;
  if (select comment from public.stock_acts where id = id1) <> 'Разбил' then raise exception 'FAIL 16: comment trim'; end if;
  if (select status from public.stock_acts where id = id1) <> 'saved' then raise exception 'FAIL 17: status'; end if;

  -- Табак во вложенной группе — на склад табака (правило родительской группы); причина без фото.
  r := public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
    jsonb_build_array(jsonb_build_object('productId', p2, 'quantity', 0.35, 'reasonExternalId', 103, 'myFault', false, 'photoFileIds', '[]'::jsonb)));
  id2 := (r->>'id')::uuid;
  if (select store_external_id from public.stock_act_lines where act_id = id2) <> 2 then raise exception 'FAIL 18: category store rule'; end if;
  perform set_config('test.sa_act2', id2::text, true);

  -- (г) Скрытая причина.
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1, 'reasonExternalId', 102, 'photoFileIds', jsonb_build_array(f1))));
    raise exception 'FAIL 19: hidden reason accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Причина недоступна%' then raise; end if; end;
  -- Удалённая причина.
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1, 'reasonExternalId', 104)));
    raise exception 'FAIL 20: deleted reason accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Причина недоступна%' then raise; end if; end;
  -- (д) Без фото при обязательном фото — отказ только с телефона.
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1, 'reasonExternalId', 101, 'photoFileIds', '[]'::jsonb)), p_from_phone => true);
    raise exception 'FAIL 21: missing photo accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Приложите фото%' then raise; end if; end;
  -- Чужое фото (загружено другим сотрудником).
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1, 'reasonExternalId', 101, 'photoFileIds', jsonb_build_array(current_setting('test.sa_fother')))));
    raise exception 'FAIL 22: foreign photo accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Фото не найдено%' then raise; end if; end;
  -- Позиция в архиве и позиция чужого аккаунта.
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_parch'), 'quantity', 1, 'reasonExternalId', 103)));
    raise exception 'FAIL 23: archived product accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Позиция не найдена%' then raise; end if; end;
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_pforeign'), 'quantity', 1, 'reasonExternalId', 103)));
    raise exception 'FAIL 24: foreign product accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Позиция не найдена%' then raise; end if; end;
  -- Количество и пустой акт.
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 0, 'reasonExternalId', 103)));
    raise exception 'FAIL 25: zero quantity accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Проверьте количество%' then raise; end if; end;
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null, '[]'::jsonb);
    raise exception 'FAIL 26: empty act accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Добавьте позицию%' then raise; end if; end;
  -- Списание без причины.
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1)));
    raise exception 'FAIL 27: writeoff without reason accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Укажите причину%' then raise; end if; end;
  -- Заход II: приготовление принимается; строка — приход, причины нет, склад по группе позиции.
  r := public.stock_act_save(v, null, null, gen_random_uuid(), 'cooking', null,
    jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_psemi'), 'quantity', 0.35)));
  if r->>'status' <> 'saved' then raise exception 'FAIL 28: cooking not created %', r; end if;
  if not exists (select 1 from public.stock_acts where id = (r->>'id')::uuid and kind = 'cooking') then
    raise exception 'FAIL 28a: act kind';
  end if;
  if not exists (select 1 from public.stock_act_lines where act_id = (r->>'id')::uuid
                  and role = 'in' and reason_external_id is null and quantity = 0.35 and store_external_id = 1) then
    raise exception 'FAIL 28b: cooking line';
  end if;
  perform set_config('test.sa_cook1', r->>'id', true);
  -- Ингредиент готовить нельзя.
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'cooking', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1)));
    raise exception 'FAIL 28c: ingredient cooked';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Приготовить можно только полуфабрикат или блюдо: «Бокал SA QA»%' then raise; end if; end;
  -- У приготовления нет причины списания.
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'cooking', null,
      jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_psemi'), 'quantity', 1, 'reasonExternalId', 103)));
    raise exception 'FAIL 28d: cooking with reason accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'У приготовления нет причины списания%' then raise; end if; end;
  -- Вид существующего акта менять нельзя.
  begin
    perform public.stock_act_save(v, id1, 1, gen_random_uuid(), 'cooking', null,
      jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_psemi'), 'quantity', 1)));
    raise exception 'FAIL 28e: kind changed';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Вид акта менять нельзя%' then raise; end if; end;
  -- 532: причина и фото — на весь акт, у каждой строки одна причина, фото без строки.
  r := public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', 'Уронил поднос',
    jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1), jsonb_build_object('productId', p2, 'quantity', 2)),
    101, jsonb_build_array(f1), true);
  if (select count(*) from public.stock_act_lines where act_id = (r->>'id')::uuid and reason_external_id = 101 and not my_fault) <> 2 then
    raise exception 'FAIL 28f: act reason on every line';
  end if;
  if (select count(*) from public.stock_act_photos where act_id = (r->>'id')::uuid and line_id is null and position = 0) <> 1 then
    raise exception 'FAIL 28m: act photo';
  end if;
  -- Акт с телефона остаётся с фото и комментарием и при правке с компьютера.
  begin
    perform public.stock_act_save(v, (r->>'id')::uuid, 1, gen_random_uuid(), 'writeoff', 'Уронил поднос',
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1)), 101, '[]'::jsonb, false);
    raise exception 'FAIL 28o: last photo removed';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Приложите фото%' then raise; end if; end;
  begin
    perform public.stock_act_save(v, (r->>'id')::uuid, 1, gen_random_uuid(), 'writeoff', ' ',
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1)), 101, jsonb_build_array(f1), false);
    raise exception 'FAIL 28p: phone act without comment';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Напишите в комментарии%' then raise; end if; end;
  perform public.stock_act_delete((r->>'id')::uuid, 1);
  -- С компьютера или станции та же причина проходит без фото и комментария, и правка с телефона их не требует.
  r := public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
    jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1)), 101, '[]'::jsonb, false, now() - interval '40 days');
  if (select business_date from public.stock_acts where id = (r->>'id')::uuid) not between current_date - 42 and current_date - 39 then
    raise exception 'FAIL 28q: business date of a backdated act';
  end if;
  -- Дату не выбрали — при правке прежняя; выбрали — новая вместе с рабочим днём.
  perform public.stock_act_save(v, (r->>'id')::uuid, 1, gen_random_uuid(), 'writeoff', null,
    jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 2)), 101, '[]'::jsonb, true);
  if (select occurred_at from public.stock_acts where id = (r->>'id')::uuid) > now() - interval '39 days' then
    raise exception 'FAIL 28r: edit moved the date';
  end if;
  perform public.stock_act_save(v, (r->>'id')::uuid, 2, gen_random_uuid(), 'writeoff', null,
    jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 2)), 101, '[]'::jsonb, false, now() - interval '3 days');
  if (select business_date from public.stock_acts where id = (r->>'id')::uuid) not between current_date - 5 and current_date - 2 then
    raise exception 'FAIL 28s: edited date';
  end if;
  perform public.stock_act_delete((r->>'id')::uuid, 3);
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1)), 103, '[]'::jsonb, false, now() + interval '1 hour');
    raise exception 'FAIL 28t: future date accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Дата акта не может%' then raise; end if; end;
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1)), 103, '[]'::jsonb, false, now() - interval '2 years');
    raise exception 'FAIL 28u: too old date accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Дата акта — не раньше%' then raise; end if; end;
  -- Разные причины в строках (прежняя сборка) — отказ.
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 1, 'reasonExternalId', 103),
        jsonb_build_object('productId', p2, 'quantity', 1, 'reasonExternalId', 101)));
    raise exception 'FAIL 28n: two reasons accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Причина в акте одна%' then raise; end if; end;
  -- Правка приготовления с фото: ревизия растёт, строка — приход, фото привязано (у приготовления оно по желанию).
  r := public.stock_act_save(v, current_setting('test.sa_cook1')::uuid, 1, gen_random_uuid(), 'cooking', null,
    jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_psemi'), 'quantity', 0.5, 'photoFileIds', jsonb_build_array(f1))));
  if (r->>'id')::uuid <> current_setting('test.sa_cook1')::uuid or (r->>'revision')::int <> 2 or (r->>'repeated')::boolean then
    raise exception 'FAIL 28g: cooking edit %', r;
  end if;
  select * into ln from public.stock_act_lines where act_id = current_setting('test.sa_cook1')::uuid;
  if ln.role <> 'in' or ln.quantity <> 0.5 or ln.reason_external_id is not null or ln.my_fault then
    raise exception 'FAIL 28h: cooking edit line %', row_to_json(ln);
  end if;
  if (select count(*) from public.stock_act_lines where act_id = current_setting('test.sa_cook1')::uuid) <> 1 then
    raise exception 'FAIL 28i: cooking edit left old lines';
  end if;
  if (select count(*) from public.stock_act_photos where act_id = current_setting('test.sa_cook1')::uuid and line_id is null and file_id = f1) <> 1 then
    raise exception 'FAIL 28j: cooking photo';
  end if;
  if (select kind from public.stock_acts where id = current_setting('test.sa_cook1')::uuid) <> 'cooking' then
    raise exception 'FAIL 28k: cooking edit kind';
  end if;

  -- Правка своего акта: ревизия растёт; устаревшая ревизия — отказ.
  r := public.stock_act_save(v, id1, 1, gen_random_uuid(), 'writeoff', null,
    jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 3, 'reasonExternalId', 101, 'myFault', false, 'photoFileIds', jsonb_build_array(f1))));
  if (r->>'id')::uuid <> id1 or (r->>'revision')::int <> 2 then raise exception 'FAIL 29: edit %', r; end if;
  if (select quantity from public.stock_act_lines where act_id = id1) <> 3 then raise exception 'FAIL 30: edit lines'; end if;
  begin
    perform public.stock_act_save(v, id1, 1, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', p1, 'quantity', 4, 'reasonExternalId', 103)));
    raise exception 'FAIL 31: stale revision accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Акт изменили%' then raise; end if; end;

  -- (б) Свой акт виден.
  if (select count(*) from public.stock_acts where id = id1) <> 1 then raise exception 'FAIL 32: author cannot read own act'; end if;
  if (select count(*) from public.stock_act_lines where act_id = id1) <> 1 then raise exception 'FAIL 33: author cannot read own lines'; end if;
  perform set_config('test.sa_act1', id1::text, true);
end $test$;
reset role;
-- Неотправленный акт (saved) для плашки — приготовление автора, созданное командой выше.

-- (б) Другой сотрудник без права проводить: чужой акт не видит и не трогает.
select set_config('request.jwt.claim.sub', current_setting('test.sa_other'), true);
set local role authenticated;
do $test$
declare
  v uuid := current_setting('test.sa_v')::uuid;
  id1 uuid := current_setting('test.sa_act1')::uuid;
begin
  if (select count(*) from public.stock_acts where id = id1) <> 0 then raise exception 'FAIL 40: other user reads foreign act'; end if;
  if (select count(*) from public.stock_act_lines where act_id = id1) <> 0 then raise exception 'FAIL 41: other user reads foreign lines'; end if;
  begin
    perform public.stock_act_save(v, id1, 2, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_p1'), 'quantity', 1, 'reasonExternalId', 103)));
    raise exception 'FAIL 42: other user edited foreign act';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Акт не найден%' then raise; end if; end;
  begin
    perform public.stock_act_delete(id1, 2);
    raise exception 'FAIL 43: other user deleted foreign act';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Акт не найден%' then raise; end if; end;
  begin
    perform public.stock_act_reject(id1, 2, 'нет');
    raise exception 'FAIL 44: staff rejected an act';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Нет права%' then raise; end if; end;
  begin
    perform public.stock_acts_pending(v);
    raise exception 'FAIL 45: staff read pending counter';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Нет права%' then raise; end if; end;
end $test$;
reset role;

-- Акт 1 провели (как будто через Quick Resto): (в) автор его больше не правит и не удаляет.
update public.stock_acts set status = 'posted', posted_at = now() where id = current_setting('test.sa_act1')::uuid;
select set_config('request.jwt.claim.sub', current_setting('test.sa_author'), true);
set local role authenticated;
do $test$
declare
  v uuid := current_setting('test.sa_v')::uuid;
  id1 uuid := current_setting('test.sa_act1')::uuid;
begin
  begin
    perform public.stock_act_save(v, id1, 2, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_p1'), 'quantity', 1, 'reasonExternalId', 103)));
    raise exception 'FAIL 50: posted act edited';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Акт уже проведён%' then raise; end if; end;
  begin
    perform public.stock_act_delete(id1, 2);
    raise exception 'FAIL 51: posted act deleted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Акт уже проведён%' then raise; end if; end;
end $test$;
reset role;

-- Акт 2 ушёл в Quick Resto одним документом (сервер).
select public.stock_act_record_send(current_setting('test.sa_act2')::uuid,
  '[{"storeExternalId": 2, "reasonExternalId": 103, "qrExternalId": 900000777, "qrNumber": "АС-777"}]'::jsonb, 'pending', null, 1);
do $test$
declare id2 uuid := current_setting('test.sa_act2')::uuid;
begin
  if (select status from public.stock_acts where id = id2) <> 'pending' then raise exception 'FAIL 60: record_send status'; end if;
  if (select count(*) from public.stock_act_qr_docs where act_id = id2 and qr_external_id = 900000777 and qr_number = 'АС-777') <> 1 then
    raise exception 'FAIL 61: record_send docs';
  end if;
  -- Повтор той же записи не плодит документы.
  perform public.stock_act_record_send(id2, '[{"storeExternalId": 2, "reasonExternalId": 103, "qrExternalId": 900000777, "qrNumber": "АС-777"}]'::jsonb, 'pending', null, 1);
  if (select count(*) from public.stock_act_qr_docs where act_id = id2) <> 1 then raise exception 'FAIL 62: record_send duplicated docs'; end if;
  if (select qr_synced_revision from public.stock_acts where id = id2) is distinct from 1 then raise exception 'FAIL 63: qr_synced_revision'; end if;
end $test$;

-- Отметка синхронизации правки: правка отправленного акта требует досинхронизации, пока
-- успешная отправка не запишет новую ревизию; сбой отправки её не записывает.
select set_config('request.jwt.claim.sub', current_setting('test.sa_author'), true);
set local role authenticated;
do $test$
declare r jsonb;
begin
  r := public.stock_act_save(current_setting('test.sa_v')::uuid, null, null, gen_random_uuid(), 'writeoff', null,
    jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_p1'), 'quantity', 1, 'reasonExternalId', 103)));
  perform set_config('test.sa_act5', r->>'id', true);
end $test$;
reset role;
do $test$
declare
  id5 uuid := current_setting('test.sa_act5')::uuid;
  doc jsonb := '[{"storeExternalId": 1, "reasonExternalId": 103, "qrExternalId": 900000555, "qrNumber": "АС-555"}]';
  needs boolean;
begin
  if (select qr_synced_revision from public.stock_acts where id = id5) is not null then raise exception 'FAIL 64: synced before send'; end if;
  perform public.stock_act_record_send(id5, doc, 'pending', null, 1);
  select status in ('pending','send_failed','send_unknown') and (qr_synced_revision is null or qr_synced_revision < revision) into needs
    from public.stock_acts where id = id5;
  if needs then raise exception 'FAIL 65: synced act needs resync'; end if;
  perform set_config('test.sa_doc5', doc::text, true);
end $test$;
select set_config('request.jwt.claim.sub', current_setting('test.sa_author'), true);
set local role authenticated;
do $test$
declare r jsonb;
begin
  r := public.stock_act_save(current_setting('test.sa_v')::uuid, current_setting('test.sa_act5')::uuid, 1, gen_random_uuid(), 'writeoff', null,
    jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_p1'), 'quantity', 5, 'reasonExternalId', 103)));
  if (r->>'revision')::int <> 2 or r->>'status' <> 'pending' then raise exception 'FAIL 66: edit of sent act %', r; end if;
end $test$;
reset role;
-- Ревью 1: правка ещё не записана в Quick Resto — провести нельзя (провели бы старый черновик).
select set_config('request.jwt.claim.sub', current_setting('test.sa_mgr'), true);
set local role authenticated;
do $test$
begin
  begin
    perform public.stock_act_mark_posting(current_setting('test.sa_act5')::uuid, 2, 'excluded', null);
    raise exception 'FAIL 66a: unsynced edit posted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Правка ещё не дошла до Quick Resto%' then raise; end if; end;
  -- Финальное ревью, п. 11: отказ в проведении не меняет плательщика.
  if (select payer_pool from public.stock_acts where id = current_setting('test.sa_act5')::uuid) is not null then
    raise exception 'FAIL 66b: payer stored although posting was refused';
  end if;
end $test$;
reset role;
do $test$
declare
  id5 uuid := current_setting('test.sa_act5')::uuid;
  doc jsonb := current_setting('test.sa_doc5')::jsonb;
  needs_sql text := 'select status in (''pending'',''send_failed'',''send_unknown'') and (qr_synced_revision is null or qr_synced_revision < revision) from public.stock_acts where id = $1';
  needs boolean;
begin
  execute needs_sql into needs using id5;
  if not needs then raise exception 'FAIL 67: edited act not marked for resync'; end if;
  perform public.stock_act_record_send(id5, doc, 'send_failed', 'Таймаут', 2);
  if (select qr_synced_revision from public.stock_acts where id = id5) <> 1 then raise exception 'FAIL 68: failed sync stored revision'; end if;
  execute needs_sql into needs using id5;
  if not needs then raise exception 'FAIL 69: failed sync lost the resync mark'; end if;
  perform public.stock_act_record_send(id5, doc, 'pending', null, 2);
  execute needs_sql into needs using id5;
  if needs or (select qr_synced_revision from public.stock_acts where id = id5) <> 2 then raise exception 'FAIL 69a: resync not recorded'; end if;
  -- Запоздалый ответ старой отправки ревизию назад не двигает.
  perform public.stock_act_record_send(id5, doc, 'pending', null, 1);
  if (select qr_synced_revision from public.stock_acts where id = id5) <> 2 then raise exception 'FAIL 69b: synced revision moved back'; end if;
  -- Ревью 2: запоздавший сбой старой отправки не возвращает акт в «не отправлен».
  perform public.stock_act_record_send(id5, doc, 'send_failed', 'Таймаут старой отправки', 1);
  if (select status || '|' || qr_synced_revision || '|' || coalesce(last_error, '-') from public.stock_acts where id = id5) <> 'pending|2|-' then
    raise exception 'FAIL 69e: late failure overwrote newer success';
  end if;
  perform public.stock_act_record_send(id5, doc, 'send_unknown', 'Нет ответа', 2);
  if (select status from public.stock_acts where id = id5) <> 'pending' then raise exception 'FAIL 69f: failure of an already synced revision changed status'; end if;
  begin
    perform public.stock_act_record_send(id5, doc, 'pending', null, 3);
    raise exception 'FAIL 69c: future revision accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Проверьте ревизию%' then raise; end if; end;
  begin
    perform public.stock_act_record_send(id5, doc, 'pending', null, null);
    raise exception 'FAIL 69d: null revision accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Проверьте ревизию%' then raise; end if; end;
  -- Акт 5 больше не нужен в плашке: удаляем как сервер.
  update public.stock_acts set status = 'deleted' where id = id5;
end $test$;

-- Ответственный: видит все акты, плашка, плательщик, отклонение, проведение.
select set_config('request.jwt.claim.sub', current_setting('test.sa_mgr'), true);
set local role authenticated;
do $test$
declare
  v uuid := current_setting('test.sa_v')::uuid;
  id2 uuid := current_setting('test.sa_act2')::uuid;
  r jsonb; id3 uuid; rev int;
begin
  if (select count(*) from public.stock_acts where id in (current_setting('test.sa_act1')::uuid, id2)) <> 2 then raise exception 'FAIL 70: manager cannot read acts'; end if;
  r := public.stock_acts_pending(v);
  -- Ждёт проведения акт 2 (pending) и приготовление автора, ещё не отправленное (saved).
  if (r->>'count')::int <> 2 or r->>'oldestAt' is null then raise exception 'FAIL 71: pending %', r; end if;
  if (select count(*) from public.stock_acts where venue_id = v and status = 'saved' and kind = 'cooking') <> 1 then
    raise exception 'FAIL 71a: precondition, saved act';
  end if;

  -- Плательщик до появления акта в зеркале: сохранён, ещё не применён.
  perform public.stock_act_set_payer(id2, 'shared', null);
  if (select payer_pool from public.stock_acts where id = id2) <> 'shared' or (select payer_applied_at from public.stock_acts where id = id2) is not null then
    raise exception 'FAIL 72: payer stored';
  end if;
  begin
    perform public.stock_act_set_payer(id2, 'shared', current_setting('test.sa_e1')::uuid);
    raise exception 'FAIL 73: shared with key accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Для этого варианта%' then raise; end if; end;
  begin
    perform public.stock_act_set_payer(id2, 'personal', gen_random_uuid());
    raise exception 'FAIL 74: unknown employee accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Сотрудник не найден%' then raise; end if; end;

  -- Отклонение: причина обязательна.
  r := public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
    jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_p1'), 'quantity', 1, 'reasonExternalId', 103)));
  id3 := (r->>'id')::uuid;
  begin
    perform public.stock_act_reject(id3, 1, '   ');
    raise exception 'FAIL 75: empty reject reason accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Укажите причину отклонения%' then raise; end if; end;
  perform public.stock_act_reject(id3, 1, 'Не та позиция');
  if (select status || '|' || reject_reason from public.stock_acts where id = id3) <> 'rejected|Не та позиция' then raise exception 'FAIL 76: reject'; end if;

  -- Проведение: posting блокирует правку, posted — финал.
  rev := (select revision from public.stock_acts where id = id2);
  begin
    perform public.stock_act_mark_posting(id2, rev - 1, 'excluded', null);
    raise exception 'FAIL 76a: stale revision posted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Акт изменили%' then raise; end if; end;
  if (select payer_pool || '|' || status from public.stock_acts where id = id2) <> 'shared|pending' then
    raise exception 'FAIL 76b: refused posting changed the payer or status';
  end if;
  begin
    perform public.stock_act_mark_posting(id2, rev, null, current_setting('test.sa_e1')::uuid);
    raise exception 'FAIL 76c: payer key without pool accepted';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Проверьте плательщика%' then raise; end if; end;
  r := public.stock_act_mark_posting(id2, rev, 'shared', null);
  if (select status from public.stock_acts where id = id2) <> 'posting' or jsonb_array_length(r->'docs') <> 1
     or (r->'docs'->0->>'qrExternalId')::bigint <> 900000777 or r->>'payerPool' <> 'shared' then
    raise exception 'FAIL 77: mark_posting %', r;
  end if;
  -- Финальное ревью, п. 3: застрявший в проведении акт остаётся в плашке.
  if (public.stock_acts_pending(v)->>'count')::int <> 2 then
    raise exception 'FAIL 77a: posting act left the pending counter %', public.stock_acts_pending(v);
  end if;
  perform set_config('test.sa_rev2', (r->>'revision'), true);
end $test$;
reset role;

select set_config('request.jwt.claim.sub', current_setting('test.sa_author'), true);
set local role authenticated;
do $test$
begin
  begin
    perform public.stock_act_save(current_setting('test.sa_v')::uuid, current_setting('test.sa_act2')::uuid, current_setting('test.sa_rev2')::int, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_p2'), 'quantity', 1, 'reasonExternalId', 103)));
    raise exception 'FAIL 80: act edited while posting';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Акт проводится%' then raise; end if; end;
end $test$;
reset role;

select set_config('request.jwt.claim.sub', current_setting('test.sa_mgr'), true);
set local role authenticated;
do $test$
declare id2 uuid := current_setting('test.sa_act2')::uuid; r jsonb;
begin
  perform public.stock_act_mark_posted(id2);
  if (select status from public.stock_acts where id = id2) <> 'posted'
     or (select posted_by from public.stock_acts where id = id2) <> current_setting('test.sa_mgr')::uuid then
    raise exception 'FAIL 81: mark_posted';
  end if;
end $test$;
reset role;
-- Прошлая отмена проведения прошла не по всем документам (сервер записал ошибку).
update public.stock_acts set last_error = 'Quick Resto не ответил вовремя' where id = current_setting('test.sa_act2')::uuid;
select set_config('request.jwt.claim.sub', current_setting('test.sa_mgr'), true);
set local role authenticated;
do $test$
declare id2 uuid := current_setting('test.sa_act2')::uuid; r jsonb;
begin
  -- Ревью 1: проведение → отмена → снова проведение без новой отправки.
  perform public.stock_act_mark_unposted(id2);
  if (select status from public.stock_acts where id = id2) <> 'pending'
     or (select qr_synced_revision = revision from public.stock_acts where id = id2) is not true then
    raise exception 'FAIL 81a: unpost lost the sync mark';
  end if;
  -- Финальное ревью, п. 12: отмена проведения снимает ошибку прошлой попытки.
  if (select last_error from public.stock_acts where id = id2) is not null then
    raise exception 'FAIL 81c: unpost kept last_error';
  end if;
  r := public.stock_act_mark_posting(id2, (select revision from public.stock_acts where id = id2));
  perform public.stock_act_mark_posted(id2);
  if (select status from public.stock_acts where id = id2) <> 'posted' then raise exception 'FAIL 81b: repost'; end if;
  if (select pending from (select (public.stock_acts_pending(current_setting('test.sa_v')::uuid)->>'count')::int as pending) s) <> 1 then
    raise exception 'FAIL 82: posted act still pending (only the saved cooking act must stay)';
  end if;
end $test$;
reset role;

-- Приготовление: плательщик не выбирается (проведение не доходит до разнесения).
do $test$
declare x uuid; rev int;
begin
  insert into public.stock_acts(account_id, venue_id, kind, status, business_date, created_by, qr_synced_revision)
    values ('cccccccc-0000-0000-0000-000000000001', current_setting('test.sa_v')::uuid, 'cooking', 'pending', current_date,
            current_setting('test.sa_author')::uuid, 1)
    returning id into x;
  insert into public.stock_act_qr_docs(account_id, act_id, store_external_id, qr_external_id)
    values ('cccccccc-0000-0000-0000-000000000001', x, 1, 900000888);
  select revision into rev from public.stock_acts where id = x;
  update public.stock_acts set qr_synced_revision = rev where id = x;
  perform set_config('test.sa_cook_pending', x::text, true);
end $test$;
select set_config('request.jwt.claim.sub', current_setting('test.sa_mgr'), true);
set local role authenticated;
do $test$
declare x uuid := current_setting('test.sa_cook_pending')::uuid;
begin
  begin
    perform public.stock_act_mark_posting(x, (select revision from public.stock_acts where id = x), 'shared', null);
    raise exception 'FAIL 82a: payer accepted for cooking';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Плательщик выбирается только у списания%' then raise; end if; end;
end $test$;
reset role;
delete from public.stock_acts where id = current_setting('test.sa_cook_pending')::uuid;

-- Финальное ревью, п. 10: автор удалён (created_by null) — акт не «свой» ни для кого.
do $test$
declare x uuid;
begin
  insert into public.stock_acts(account_id, venue_id, kind, status, business_date, created_by)
    values ('cccccccc-0000-0000-0000-000000000001', current_setting('test.sa_v')::uuid, 'writeoff', 'deleted', current_date, null)
    returning id into x;
  perform set_config('test.sa_orphan', x::text, true);
end $test$;
select set_config('request.jwt.claim.sub', current_setting('test.sa_other'), true);
set local role authenticated;
do $test$
begin
  if (select count(*) from public.stock_acts where id = current_setting('test.sa_orphan')::uuid) <> 0 then
    raise exception 'FAIL 83: staff reads an act without author';
  end if;
  begin
    perform public.stock_act_delete(current_setting('test.sa_orphan')::uuid, 1);
    raise exception 'FAIL 84: staff touched an act without author';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Акт не найден%' then raise; end if; end;
end $test$;
reset role;

-- Ревью 3: акт другого аккаунта с тем же номером документа Quick Resto.
do $test$
declare fa uuid; fv uuid; fact uuid;
begin
  insert into public.accounts(name, owner_id) values ('Чужой SA2 QA', 'bbbbbbbb-0000-0000-0000-000000000002') returning id into fa;
  insert into public.venues(account_id, name) values (fa, 'Чужое SA2 QA') returning id into fv;
  insert into public.stock_acts(account_id, venue_id, kind, status, business_date, created_by, payer_pool)
    values (fa, fv, 'writeoff', 'pending', current_date, current_setting('test.sa_author')::uuid, 'shared') returning id into fact;
  insert into public.stock_act_qr_docs(account_id, act_id, store_external_id, qr_external_id)
    values (fa, fact, 1, 900000777);
  perform set_config('test.sa_foreign_act', fact::text, true);
end $test$;

-- (е) Акт появился в зеркале «Списаний»: плательщик применяется сам.
insert into public.stock_writeoff_documents(account_id, venue_id, external_id, business_date, payload, source_hash)
  values ('cccccccc-0000-0000-0000-000000000001', current_setting('test.sa_v')::uuid, 900000777, current_date, '{"number":"АС-777"}', 'h1');
do $test$
declare id2 uuid := current_setting('test.sa_act2')::uuid; w public.writeoff_pool_assignments%rowtype;
begin
  select * into w from public.writeoff_pool_assignments where external_id = 900000777 and venue_id = current_setting('test.sa_v')::uuid;
  if w.id is null or w.pool <> 'shared' or w.assigned_by is distinct from current_setting('test.sa_mgr')::uuid then
    raise exception 'FAIL 90: payer not applied on mirror insert %', row_to_json(w);
  end if;
  if (select payer_applied_at from public.stock_acts where id = id2) is null then raise exception 'FAIL 91: payer_applied_at'; end if;
  if exists (select 1 from public.stock_act_qr_docs where act_id = current_setting('test.sa_foreign_act')::uuid and payer_applied_at is not null)
     or (select payer_applied_at from public.stock_acts where id = current_setting('test.sa_foreign_act')::uuid) is not null then
    raise exception 'FAIL 91a: mirror of one account touched an act of another';
  end if;
  -- Ручное разнесение в журнале после применения ресинком не перетирается.
  update public.writeoff_pool_assignments set pool = 'excluded' where id = w.id;
  update public.stock_writeoff_documents set version = version + 1, source_hash = 'h2' where external_id = 900000777;
  if (select pool from public.writeoff_pool_assignments where id = w.id) <> 'excluded' then raise exception 'FAIL 92: resync overwrote manual assignment'; end if;
end $test$;

-- Смена плательщика у уже зеркалированного акта — применяется сразу.
select set_config('request.jwt.claim.sub', current_setting('test.sa_mgr'), true);
set local role authenticated;
do $test$
begin
  perform public.stock_act_set_payer(current_setting('test.sa_act2')::uuid, 'personal', current_setting('test.sa_e1')::uuid);
end $test$;
reset role;
do $test$
declare w public.writeoff_pool_assignments%rowtype;
begin
  select * into w from public.writeoff_pool_assignments where external_id = 900000777 and venue_id = current_setting('test.sa_v')::uuid;
  if w.pool <> 'personal' or w.employee_id <> current_setting('test.sa_e1')::uuid then raise exception 'FAIL 93: payer change not applied %', row_to_json(w); end if;
  if (select count(*) from public.audit_logs where action_code = 'stock.acts.payer_set' and entity_id = current_setting('test.sa_act2')::uuid) <> 2 then
    raise exception 'FAIL 94: payer_set audit';
  end if;
end $test$;

-- Удаление своего непроведённого акта: возвращает документы Quick Resto для удаления.
select public.stock_act_record_send(current_setting('test.sa_act2')::uuid, '[]'::jsonb, 'pending', null, 1); -- проведённый не меняется
do $test$
begin
  if (select status from public.stock_acts where id = current_setting('test.sa_act2')::uuid) <> 'posted' then raise exception 'FAIL 100: record_send changed posted act'; end if;
end $test$;
select set_config('request.jwt.claim.sub', current_setting('test.sa_author'), true);
set local role authenticated;
do $test$
declare
  v uuid := current_setting('test.sa_v')::uuid;
  r jsonb; id4 uuid; ids bigint[];
begin
  r := public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
    jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_p1'), 'quantity', 1, 'reasonExternalId', 103)));
  id4 := (r->>'id')::uuid;
  perform set_config('test.sa_act4', id4::text, true);
end $test$;
reset role;
select public.stock_act_record_send(current_setting('test.sa_act4')::uuid,
  '[{"storeExternalId": 1, "reasonExternalId": 103, "qrExternalId": 900000888, "qrNumber": "АС-888"}]'::jsonb, 'send_unknown', 'Нет ответа', 1);
do $test$
begin
  if (select status || '|' || last_error from public.stock_acts where id = current_setting('test.sa_act4')::uuid) <> 'send_unknown|Нет ответа' then raise exception 'FAIL 101: send_unknown'; end if;
  if (select qr_synced_revision from public.stock_acts where id = current_setting('test.sa_act4')::uuid) is not null then raise exception 'FAIL 101a: unknown send stored revision'; end if;
  if (select count(*) from public.audit_logs where action_code = 'stock.acts.send_failed' and entity_id = current_setting('test.sa_act4')::uuid) <> 1 then raise exception 'FAIL 102: send_failed audit'; end if;
end $test$;
select set_config('request.jwt.claim.sub', current_setting('test.sa_author'), true);
set local role authenticated;
do $test$
declare ids bigint[];
begin
  ids := public.stock_act_delete(current_setting('test.sa_act4')::uuid, 1);
  if ids is distinct from array[900000888::bigint] then raise exception 'FAIL 103: delete ids %', ids; end if;
  if (select status from public.stock_acts where id = current_setting('test.sa_act4')::uuid) <> 'deleted' then raise exception 'FAIL 104: delete status'; end if;
  -- Повтор удаления (ответ потерялся) — тот же список, без ошибки.
  ids := public.stock_act_delete(current_setting('test.sa_act4')::uuid, 1);
  if ids is distinct from array[900000888::bigint] then raise exception 'FAIL 105: repeat delete %', ids; end if;
end $test$;
reset role;

-- Журнал: одна запись на команду.
do $test$
declare id1 uuid := current_setting('test.sa_act1')::uuid;
begin
  if (select count(*) from public.audit_logs where action_code = 'stock.acts.created' and entity_id = id1) <> 1 then raise exception 'FAIL 110: created audit'; end if;
  if (select count(*) from public.audit_logs where action_code = 'stock.acts.updated' and entity_id = id1) <> 1 then raise exception 'FAIL 111: updated audit'; end if;
  if (select count(*) from public.audit_logs where action_code = 'stock.acts.posted' and entity_id = current_setting('test.sa_act2')::uuid) <> 2 then raise exception 'FAIL 112: posted audit'; end if;
  if (select count(*) from public.audit_logs where action_code = 'stock.acts.unposted' and entity_id = current_setting('test.sa_act2')::uuid) <> 1 then raise exception 'FAIL 112a: unposted audit'; end if;
  if (select count(*) from public.audit_logs where action_code = 'stock.acts.deleted' and entity_id = current_setting('test.sa_act4')::uuid) <> 1 then raise exception 'FAIL 113: deleted audit'; end if;
  if not exists (select 1 from public.audit_logs where action_code = 'stock.acts.rejected') then raise exception 'FAIL 114: rejected audit'; end if;
  -- Дата акта — рабочая дата заведения.
  if (select business_date from public.stock_acts where id = id1) is distinct from private.crm_venue_today(current_setting('test.sa_v')::uuid) then
    raise exception 'FAIL 115: business_date';
  end if;
end $test$;

-- Ревью 4: любой сбой применения плательщика (здесь — подменённая функция, как ожидание
-- блокировки) не роняет запись зеркала. Подмена откатывается вместе с тестом.
create or replace function private.stock_act_apply_payer(p_account uuid, p_venue uuid, p_qr_external_id bigint)
returns void language plpgsql set search_path = public, pg_catalog as $$
begin
  raise exception 'canceling statement due to lock timeout' using errcode = '55P03';
end;
$$;
insert into public.stock_writeoff_documents(account_id, venue_id, external_id, business_date, payload, source_hash)
  values ('cccccccc-0000-0000-0000-000000000001', current_setting('test.sa_v')::uuid, 900000999, current_date, '{"number":"АС-999"}', 'h1');
update public.stock_writeoff_documents set version = version + 1, source_hash = 'h2' where external_id = 900000999;
do $test$
begin
  if (select version from public.stock_writeoff_documents where external_id = 900000999) <> 2 then raise exception 'FAIL 120: mirror write failed'; end if;
end $test$;

-- Настройки заведения (stock_acts_settings_save): отказ без права, чужой склад, успех, журнал.
reset role;
do $test$
declare
  a uuid := 'cccccccc-0000-0000-0000-000000000001';
  v uuid := current_setting('test.sa_v')::uuid;
  r_set uuid; setter uuid := gen_random_uuid(); g uuid; v2 uuid;
begin
  -- Склад другого заведения аккаунта (пустой local_venue_id триггер заполняет сам).
  insert into public.venues(account_id, name) values (a, 'Другое SA QA') returning id into v2;
  insert into public.stores(account_id, external_id, title, local_venue_id) values
    (a, '9001', 'Основной SA QA', v), (a, '9002', 'Кальяны SA QA', v), (a, '9003', 'Чужой SA QA', v2);
  insert into public.ingredient_groups(account_id, external_id, name) values (a, 'sa-qa-g9', 'Табак настройки SA QA') returning id into g;
  insert into public.roles(venue_id, name, code) values (v, 'SA setter QA', 'sa_setter_qa') returning id into r_set;
  insert into public.role_permissions(role_id, permission_id, granted)
    select r_set, id, true from public.permissions where code = 'org.manage_venues'
  on conflict (role_id, permission_id) do update set granted = true;
  insert into auth.users(id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
    values (setter, 'authenticated', 'authenticated', 'sa-' || setter || '@qa.invalid', '{}', '{}', now(), now());
  insert into public.profiles(id, first_name, active_venue_id) values (setter, 'QA', v) on conflict (id) do update set active_venue_id = v;
  insert into public.user_venue_roles(user_id, venue_id, role_id, status) values (setter, v, r_set, 'active');
  perform set_config('test.sa_setter', setter::text, true);
  perform set_config('test.sa_g9', g::text, true);
end $test$;

-- Без права: отказ.
select set_config('request.jwt.claim.sub', current_setting('test.sa_mgr'), true), set_config('app.ctx_ready', '0', true);
set local role authenticated;
do $test$
begin
  begin
    perform public.stock_acts_settings_save(current_setting('test.sa_v')::uuid, 9001, '[]', '[]');
    raise exception 'FAIL 130: без права';
  exception when others then
    if sqlerrm not like 'Нет права менять настройки заведения%' then raise; end if;
  end;
end $test$;

reset role;
select set_config('request.jwt.claim.sub', current_setting('test.sa_setter'), true), set_config('app.ctx_ready', '0', true);
set local role authenticated;
do $test$
declare
  v uuid := current_setting('test.sa_v')::uuid;
  g text := current_setting('test.sa_g9');
  rules jsonb;
begin
  -- Чужой склад (без привязки к заведению): отказ.
  begin
    perform public.stock_acts_settings_save(v, 9003, '[]', '[]');
    raise exception 'FAIL 131: чужой склад по умолчанию';
  exception when others then
    if sqlerrm not like 'Склад по умолчанию не относится%' then raise; end if;
  end;
  begin
    perform public.stock_acts_settings_save(v, 9001, jsonb_build_array(jsonb_build_object('groupId', g, 'storeExternalId', 9003)), '[]');
    raise exception 'FAIL 132: чужой склад категории';
  exception when others then
    if sqlerrm not like 'Склад категории не относится%' then raise; end if;
  end;
  -- Чужая причина и дубль категории: отказ.
  begin
    perform public.stock_acts_settings_save(v, 9001, '[]', '[{"externalId": 999999, "hidden": true, "photoRequired": false}]');
    raise exception 'FAIL 133: чужая причина';
  exception when others then
    if sqlerrm not like 'Причина не относится%' then raise; end if;
  end;
  begin
    perform public.stock_acts_settings_save(v, 9001, jsonb_build_array(
      jsonb_build_object('groupId', g, 'storeExternalId', 9002), jsonb_build_object('groupId', g, 'storeExternalId', 9001)), '[]');
    raise exception 'FAIL 134: дубль категории';
  exception when others then
    if sqlerrm not like 'Для одной категории%' then raise; end if;
  end;
  reset role;
  if exists (select 1 from public.audit_logs where action_code = 'stock.acts.settings_saved' and entity_id = v) then raise exception 'FAIL 135: журнал после отказов'; end if;
  set local role authenticated;

  -- Успех: правила и флаги причин.
  perform public.stock_acts_settings_save(v, 9001,
    jsonb_build_array(jsonb_build_object('groupId', g, 'storeExternalId', 9002)),
    '[{"externalId": 101, "hidden": true, "photoRequired": false}, {"externalId": 102, "hidden": false, "photoRequired": true}]');
  select category_rules into rules from public.stock_store_rules where venue_id = v;
  if (select default_store_external_id from public.stock_store_rules where venue_id = v) <> 9001 then raise exception 'FAIL 136: склад по умолчанию'; end if;
  if rules -> 0 ->> 'groupId' <> g or (rules -> 0 ->> 'storeExternalId')::bigint <> 9002 then raise exception 'FAIL 137: правило %', rules; end if;
  if not (select hidden and not photo_required from public.stock_discard_reasons where venue_id = v and external_id = 101) then raise exception 'FAIL 138: причина 101'; end if;
  if (select hidden from public.stock_discard_reasons where venue_id = v and external_id = 102) then raise exception 'FAIL 139: причина 102'; end if;
  -- Журнал: одна строка с до/после; повтор без изменений строк не добавляет.
  reset role;
  if (select count(*) from public.audit_logs where action_code = 'stock.acts.settings_saved' and entity_id = v) <> 1 then raise exception 'FAIL 140: журнал'; end if;
  if (select details->'before'->>'defaultStore' from public.audit_logs where action_code = 'stock.acts.settings_saved' and entity_id = v) <> '1' then raise exception 'FAIL 141: before'; end if;
  set local role authenticated;
  perform public.stock_acts_settings_save(v, 9001,
    jsonb_build_array(jsonb_build_object('groupId', g, 'storeExternalId', 9002)),
    '[{"externalId": 101, "hidden": true, "photoRequired": false}]');
  reset role;
  if (select count(*) from public.audit_logs where action_code = 'stock.acts.settings_saved' and entity_id = v) <> 1 then raise exception 'FAIL 142: повтор'; end if;

  -- I2: нельзя скрыть последнюю видимую причину; настройки склада при этом сохраняются.
  declare all_hidden jsonb; begin
    select jsonb_agg(jsonb_build_object('externalId', external_id, 'hidden', true, 'photoRequired', photo_required))
      into all_hidden from public.stock_discard_reasons where venue_id = v and withdraw and not deleted;
    begin
      perform public.stock_acts_settings_save(v, 9001, '[]', all_hidden);
      raise exception 'FAIL 150: скрыли все причины';
    exception when others then
      if sqlerrm not like 'Оставьте в форме хотя бы одну причину%' then raise; end if;
    end;
    if not exists (select 1 from public.stock_discard_reasons where venue_id = v and withdraw and not deleted and not hidden) then
      raise exception 'FAIL 151: откат не сработал';
    end if;
    -- Видимых причин не было и до сохранения (синхронизация не шла): настройки склада не блокируются.
    reset role;
    update public.stock_discard_reasons set hidden = true where venue_id = v;
    set local role authenticated;
    perform public.stock_acts_settings_save(v, 9002, '[]', all_hidden);
    if (select default_store_external_id from public.stock_store_rules where venue_id = v) <> 9002 then raise exception 'FAIL 152: склад без причин'; end if;
  end;

  -- I1: правило с архивным складом отказывается, очищенные правила сохраняются.
  reset role;
  update public.stores set archived_at = now() where account_id = 'cccccccc-0000-0000-0000-000000000001' and external_id = '9002';
  update public.stock_discard_reasons set hidden = false where venue_id = v and external_id = 103;
  set local role authenticated;
  begin
    perform public.stock_acts_settings_save(v, 9001, jsonb_build_array(jsonb_build_object('groupId', g, 'storeExternalId', 9002)), '[]');
    raise exception 'FAIL 153: архивный склад принят';
  exception when others then
    if sqlerrm not like 'Склад категории не относится%' then raise; end if;
  end;
  perform public.stock_acts_settings_save(v, 9001, '[]', '[]');
  if (select jsonb_array_length(category_rules) from public.stock_store_rules where venue_id = v) <> 0 then raise exception 'FAIL 154: очищенные правила'; end if;
end $test$;
reset role;

-- Права по видам (537): кто проводит только списания, приготовлений чужих не видит и не проводит;
-- кто оформляет только приготовления, списание не создаст.
do $test$
begin
  delete from public.role_permissions rp using public.permissions p, public.roles r
   where p.id = rp.permission_id and r.id = rp.role_id
     and ((r.code = 'sa_manager_qa' and p.code in ('stock.post_cooking', 'stock.post_processing'))
       or (r.code = 'sa_staff_qa' and p.code = 'stock.create_acts'));
end $test$;
select set_config('request.jwt.claim.sub', current_setting('test.sa_author'), true), set_config('app.ctx_ready', '0', true);
set local role authenticated;
do $test$
declare
  v uuid := current_setting('test.sa_v')::uuid;
  r jsonb;
begin
  begin
    perform public.stock_act_save(v, null, null, gen_random_uuid(), 'writeoff', null,
      jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_p1'), 'quantity', 1, 'reasonExternalId', 103)));
    raise exception 'FAIL 200: writeoff without its permission';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Нет права оформлять акты%' then raise; end if; end;
  r := public.stock_act_save(v, null, null, gen_random_uuid(), 'cooking', null,
    jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_psemi'), 'quantity', 1.5)));
  perform set_config('test.sa_cook', r->>'id', true);
  perform public.stock_act_save(v, (r->>'id')::uuid, (r->>'revision')::int, gen_random_uuid(), 'cooking', 'Вторая партия',
    jsonb_build_array(jsonb_build_object('productId', current_setting('test.sa_psemi'), 'quantity', 2)));
end $test$;
reset role;
select set_config('request.jwt.claim.sub', current_setting('test.sa_mgr'), true), set_config('app.ctx_ready', '0', true);
set local role authenticated;
do $test$
declare
  act uuid := current_setting('test.sa_cook')::uuid;
begin
  if exists (select 1 from public.stock_acts where id = act) then raise exception 'FAIL 201: чужое приготовление видно без права его проводить'; end if;
  if not exists (select 1 from public.stock_acts where kind = 'writeoff' and created_by = current_setting('test.sa_author')::uuid) then
    raise exception 'FAIL 202: чужие списания пропали';
  end if;
  begin
    perform public.stock_act_reject(act, 2, 'нет');
    raise exception 'FAIL 203: cooking rejected without its permission';
  exception when raise_exception then if sqlerrm like 'FAIL%' or sqlerrm not like 'Акт не найден%' then raise; end if; end;
end $test$;
reset role;

-- Журнал (537): позиции акта, у правки — прежнее содержимое.
do $test$
declare
  act uuid := current_setting('test.sa_cook')::uuid;
  d jsonb;
begin
  select details into d from public.audit_logs where action_code = 'stock.acts.created' and entity_id = act;
  if d->'items'->0->>'name' <> 'Заготовка SA QA' or (d->'items'->0->>'quantity')::numeric <> 1.5 or d ? 'before' then
    raise exception 'FAIL 204: created details %', d;
  end if;
  select details into d from public.audit_logs where action_code = 'stock.acts.updated' and entity_id = act;
  if (d->'items'->0->>'quantity')::numeric <> 2 or (d->'before'->'items'->0->>'quantity')::numeric <> 1.5
     or d->>'comment' <> 'Вторая партия' or d->'before' ? 'comment' then
    raise exception 'FAIL 205: updated details %', d;
  end if;
  select details into d from public.audit_logs where action_code = 'stock.acts.created' and entity_id = current_setting('test.sa_act1')::uuid;
  if d->>'reasonTitle' is distinct from 'Бой посуды SA QA' then raise exception 'FAIL 206: reason %', d; end if;
end $test$;

select 'stock_acts_rpc: ok' as result;
rollback;
