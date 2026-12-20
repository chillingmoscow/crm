-- Акты, заход II: приготовление принимается базой.
-- stock_act_save пересоздана из 526 без отказа «Приготовление появится позже»; остальные
-- проверки приготовления (только полуфабрикат или блюдо, без причины, без «по моей вине»)
-- были в функции уже в 526.


-- Создание (p_act null) или правка акта. Строки: [{productId, quantity, reasonExternalId,
-- myFault, photoFileIds[]}]. Снимки названия и единицы и склад строки — из базы.
-- Ответ: {id, revision, status, repeated}.
create or replace function public.stock_act_save(p_venue uuid, p_act uuid, p_revision integer, p_request_key uuid,
  p_kind text, p_comment text, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  a uuid := public.get_active_account_id();
  v uuid := public.get_active_venue_id();
  cmt text := nullif(btrim(coalesce(p_comment, '')), '');
  op text := case when p_act is null then 'create' else 'update' end;
  hash text;
  prior private.stock_act_requests;
  r public.stock_acts;
  old_files uuid[] := '{}';
  ln jsonb;
  pos integer := 0;
  prod public.ingredients;
  rsn public.stock_discard_reasons;
  qty numeric;
  reason bigint;
  fault boolean;
  photos uuid[];
  store bigint;
  line uuid;
  k integer;
begin
  if u is null or a is null or v is null then
    raise exception 'Нет доступа к актам';
  end if;
  if p_venue is distinct from v then
    raise exception 'Заведение изменилось. Обновите страницу';
  end if;
  if p_request_key is null then
    raise exception 'Обновите страницу и отправьте акт ещё раз';
  end if;
  if p_kind is null or p_kind not in ('writeoff', 'cooking') then
    raise exception 'Проверьте вид акта';
  end if;
  if cmt is not null and char_length(cmt) > 1000 then
    raise exception 'Комментарий — не длиннее 1000 символов';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Добавьте позицию';
  end if;
  if jsonb_array_length(p_lines) > 50 then
    raise exception 'В одном акте — не больше 50 позиций';
  end if;

  -- Повтор ключа запроса (ответ потерялся при обрыве сети или выкатке).
  hash := md5(jsonb_build_object('act', p_act, 'revision', p_revision, 'kind', p_kind, 'comment', cmt, 'lines', p_lines)::text);
  perform pg_advisory_xact_lock(hashtextextended('stock-act-request:' || p_request_key, 0));
  select * into prior from private.stock_act_requests where id = p_request_key;
  if found then
    if prior.account_id <> a or prior.venue_id <> v or prior.actor_id is distinct from u then
      raise exception 'Запрос уже использован для другого изменения';
    end if;
    -- Тот же ввод — тот же акт; создание с поправленным вводом (форма восстановлена после
    -- обновления приложения) — второго акта не создаём, отдаём созданный.
    if prior.input_hash = hash or (op = 'create' and prior.action = 'create') then
      select * into r from public.stock_acts where id = prior.act_id;
      return jsonb_build_object('id', r.id, 'revision', r.revision, 'status', r.status, 'repeated', true);
    end if;
    if prior.action = op and prior.act_id = p_act then
      raise exception 'Изменение уже сохранено — обновите карточку и проверьте';
    end if;
    raise exception 'Запрос уже использован для другого изменения';
  end if;

  if op = 'create' then
    if coalesce(p_revision, 0) <> 0 then
      raise exception 'Проверьте действие с актом';
    end if;
    if not public.has_permission('stock.create_acts') then
      raise exception 'Нет права оформлять акты';
    end if;
    insert into public.stock_acts (account_id, venue_id, kind, status, business_date, comment, created_by, request_key)
    values (a, v, p_kind, 'saved', private.crm_venue_today(v), cmt, u, p_request_key)
    returning * into r;
  else
    r := private.stock_act_for_command(p_act, false);
    perform private.stock_act_assert_open(r.status);
    if r.revision is distinct from p_revision then
      raise exception 'Акт изменили — обновите карточку и проверьте';
    end if;
    if r.kind <> p_kind then
      raise exception 'Вид акта менять нельзя';
    end if;
    -- Уже приложенные к акту фото остаются допустимыми и для правки ответственным.
    select coalesce(array_agg(file_id), '{}') into old_files
      from public.stock_act_photos where account_id = a and act_id = r.id;
    delete from public.stock_act_photos where account_id = a and act_id = r.id;
    delete from public.stock_act_lines where account_id = a and act_id = r.id;
    update public.stock_acts set comment = cmt, revision = revision + 1, updated_at = now()
     where id = r.id returning * into r;
  end if;

  for ln in select value from jsonb_array_elements(p_lines) loop
    pos := pos + 1;
    if jsonb_typeof(ln) <> 'object'
       or (ln - array['productId', 'quantity', 'reasonExternalId', 'myFault', 'photoFileIds']) <> '{}'::jsonb then
      raise exception 'Проверьте позиции акта';
    end if;

    if jsonb_typeof(ln->'productId') is distinct from 'string'
       or (ln->>'productId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Позиция не найдена или в архиве';
    end if;
    select * into prod from public.ingredients
     where account_id = a and id = (ln->>'productId')::uuid and archived_at is null;
    if not found then
      raise exception 'Позиция не найдена или в архиве';
    end if;
    if p_kind = 'cooking' and prod.kind not in ('semi_finished', 'dish') then
      raise exception 'Приготовить можно только полуфабрикат или блюдо: «%»', prod.name;
    end if;

    if jsonb_typeof(ln->'quantity') is distinct from 'number' then
      raise exception 'Проверьте количество: «%»', prod.name;
    end if;
    qty := (ln->>'quantity')::numeric;
    if qty <= 0 or qty > 10000 then
      raise exception 'Проверьте количество: больше нуля и не больше 10 000 — «%»', prod.name;
    end if;

    if coalesce(jsonb_typeof(ln->'myFault'), 'null') not in ('boolean', 'null') then
      raise exception 'Проверьте позиции акта';
    end if;
    fault := coalesce((ln->>'myFault')::boolean, false);

    rsn := null;
    reason := null;
    if p_kind = 'writeoff' then
      if jsonb_typeof(ln->'reasonExternalId') is distinct from 'number' then
        raise exception 'Укажите причину списания: «%»', prod.name;
      end if;
      if (ln->>'reasonExternalId') !~ '^[1-9][0-9]{0,17}$' then
        raise exception 'Причина недоступна — выберите другую';
      end if;
      reason := (ln->>'reasonExternalId')::bigint;
      select * into rsn from public.stock_discard_reasons
       where account_id = a and venue_id = v and external_id = reason
         and not hidden and withdraw and not deleted;
      if not found then
        raise exception 'Причина недоступна — выберите другую';
      end if;
    else
      if coalesce(jsonb_typeof(ln->'reasonExternalId'), 'null') <> 'null' then
        raise exception 'У приготовления нет причины списания';
      end if;
      if fault then
        raise exception 'У приготовления нет отметки «По моей вине»';
      end if;
    end if;

    if coalesce(jsonb_typeof(ln->'photoFileIds'), 'null') = 'null' then
      photos := '{}';
    elsif jsonb_typeof(ln->'photoFileIds') <> 'array' or jsonb_array_length(ln->'photoFileIds') > 10
       or exists (select 1 from jsonb_array_elements(ln->'photoFileIds') e
                   where jsonb_typeof(e) <> 'string'
                      or (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
       or (select count(*) <> count(distinct e) from jsonb_array_elements(ln->'photoFileIds') e) then
      raise exception 'Проверьте фото: не больше 10 на позицию';
    else
      select coalesce(array_agg(x::uuid order by o), '{}') into photos
        from jsonb_array_elements_text(ln->'photoFileIds') with ordinality t(x, o);
    end if;
    if rsn.photo_required and cardinality(photos) = 0 then
      raise exception 'Приложите фото: для причины «%» оно обязательно', rsn.title;
    end if;
    if exists (select 1 from unnest(photos) f
                where not exists (select 1 from public.account_files af
                                   where af.id = f and af.account_id = a
                                     and (af.uploaded_by = u or f = any(old_files)))) then
      raise exception 'Фото не найдено — загрузите его ещё раз';
    end if;

    store := private.stock_act_store(a, v, prod.group_id);
    if store is null then
      raise exception 'Не настроен склад для актов — обратитесь к управляющему';
    end if;

    insert into public.stock_act_lines (account_id, act_id, position, role, product_id, product_name, unit_name,
      measure_unit_id, quantity, reason_external_id, my_fault, store_external_id)
    values (a, r.id, pos, case when p_kind = 'cooking' then 'in' else 'out' end, prod.id, prod.name,
      prod.measure_unit_name, prod.measure_unit_id, qty, reason, fault, store)
    returning id into line;

    for k in 1 .. cardinality(photos) loop
      insert into public.stock_act_photos (account_id, act_id, line_id, file_id, position)
      values (a, r.id, line, photos[k], k - 1);
    end loop;
  end loop;

  insert into private.stock_act_requests (id, account_id, venue_id, actor_id, action, act_id, input_hash)
  values (p_request_key, a, v, u, op, r.id, hash);

  perform private.stock_act_audit(r, case when op = 'create' then 'stock.acts.created' else 'stock.acts.updated' end, u,
    jsonb_build_object('revision', r.revision, 'lines', pos));

  return jsonb_build_object('id', r.id, 'revision', r.revision, 'status', r.status, 'repeated', false);
end;
$$;

revoke all on function public.stock_act_save(uuid, uuid, integer, uuid, text, text, jsonb) from public, anon;
grant execute on function public.stock_act_save(uuid, uuid, integer, uuid, text, text, jsonb) to authenticated;

do $$
begin
  if has_function_privilege('anon', 'public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb)', 'execute') then
    raise exception 'Права на stock_act_save не применились';
  end if;
  if not exists (
    select 1 from pg_proc
    where oid = 'public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb)'::regprocedure
      and prosecdef
      and coalesce(proconfig, '{}') @> array['search_path=public, pg_catalog']
  ) then
    raise exception 'stock_act_save пересоздана без search_path или security definer';
  end if;
  if pg_get_functiondef('public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb)'::regprocedure)
     like '%Приготовление появится позже%' then
    raise exception 'В stock_act_save остался отказ для приготовления';
  end if;
end $$;
