-- Акт из Sheerly: одна причина и общие фото на весь акт, дата акта выбирается, а с телефона
-- обязательны фото и комментарий (решения владельца 21.12.2026).
--
-- stock_act_save пересоздана из 529: причина, фото, дата и признак «с телефона» — параметры
-- акта, а не строк. Причину по-прежнему хранит каждая строка (одну и ту же), фото лежат в
-- stock_act_photos без line_id. «С телефона» запоминает сам акт: при правке правила те же,
-- с какого бы устройства его ни правили. Отметки «По моей вине» больше нет: кто платит, решают
-- причина и ответственный. Колонка my_fault осталась, в неё никто не пишет.
--
-- Старая сборка между миграцией и выкаткой работает: новые параметры необязательны, а причина и
-- фото внутри строк читаются. Функция удаляется, а не заменяется: у двух версий с общими
-- именами параметров PostgREST не выберет ни одну.
-- Без своих begin/commit: применять одной транзакцией (psql -1).

alter table public.stock_acts add column from_phone boolean not null default false;
comment on column public.stock_acts.from_phone is
  'Списание оформили с телефона (не со станции): фото и комментарий обязательны, в том числе при правке';

drop function public.stock_act_save(uuid, uuid, integer, uuid, text, text, jsonb);

-- Создание (p_act null) или правка акта. Строки: [{productId, quantity}]. Снимки названия и
-- единицы и склад строки — из базы. Ответ: {id, revision, status, repeated}.
create function public.stock_act_save(p_venue uuid, p_act uuid, p_revision integer, p_request_key uuid,
  p_kind text, p_comment text, p_lines jsonb,
  p_reason bigint default null, p_photos jsonb default null, p_from_phone boolean default false,
  p_occurred_at timestamptz default null)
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
  photos uuid[];
  store bigint;
  reason_src jsonb;
  photo_src jsonb;
  occurred timestamptz;
  day date;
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
  hash := md5(jsonb_build_object('act', p_act, 'revision', p_revision, 'kind', p_kind, 'comment', cmt, 'lines', p_lines,
    'reason', p_reason, 'photos', p_photos, 'occurredAt', p_occurred_at)::text);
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

  -- Дата акта: сейчас, если не выбрали; при правке без выбора остаётся прежней.
  if p_occurred_at > now() + interval '5 minutes' then
    raise exception 'Дата акта не может быть в будущем';
  end if;
  if p_occurred_at < now() - interval '1 year' then
    raise exception 'Дата акта — не раньше чем год назад';
  end if;

  if op = 'create' then
    if coalesce(p_revision, 0) <> 0 then
      raise exception 'Проверьте действие с актом';
    end if;
    if not public.has_permission('stock.create_acts') then
      raise exception 'Нет права оформлять акты';
    end if;
    occurred := coalesce(p_occurred_at, now());
    select private.crm_business_date(occurred, c.tz, c.day_start) into day from private.crm_hall_clock(v) c;
    insert into public.stock_acts (account_id, venue_id, kind, status, business_date, occurred_at, comment, created_by, request_key, from_phone)
    values (a, v, p_kind, 'saved', day, occurred, cmt, u, p_request_key, p_kind = 'writeoff' and coalesce(p_from_phone, false))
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
    occurred := coalesce(p_occurred_at, r.occurred_at);
    select private.crm_business_date(occurred, c.tz, c.day_start) into day from private.crm_hall_clock(v) c;
    update public.stock_acts set comment = cmt, revision = revision + 1, updated_at = now(),
           occurred_at = occurred, business_date = case when occurred = r.occurred_at then business_date else day end
     where id = r.id returning * into r;
  end if;

  -- Причина — одна на акт (решение владельца 21.12.2026). Причины внутри строк присылает только
  -- прежняя сборка, пока её меняют: берём их, если они у всех строк одинаковы.
  if p_kind = 'writeoff' then
    if p_reason is not null then
      reason_src := to_jsonb(p_reason);
    else
      if (select count(distinct coalesce(e->'reasonExternalId', 'null'::jsonb)) from jsonb_array_elements(p_lines) e) > 1 then
        raise exception 'Причина в акте одна — на другую причину оформите отдельный акт';
      end if;
      reason_src := p_lines->0->'reasonExternalId';
    end if;
    if coalesce(jsonb_typeof(reason_src), 'null') = 'null' then
      raise exception 'Укажите причину списания';
    end if;
    if jsonb_typeof(reason_src) <> 'number' or (reason_src #>> '{}') !~ '^[1-9][0-9]{0,17}$' then
      raise exception 'Причина недоступна — выберите другую';
    end if;
    reason := (reason_src #>> '{}')::bigint;
    select * into rsn from public.stock_discard_reasons
     where account_id = a and venue_id = v and external_id = reason
       and not hidden and withdraw and not deleted;
    if not found then
      raise exception 'Причина недоступна — выберите другую';
    end if;
  elsif p_reason is not null
     or exists (select 1 from jsonb_array_elements(p_lines) e where coalesce(jsonb_typeof(e->'reasonExternalId'), 'null') <> 'null') then
    raise exception 'У приготовления нет причины списания';
  end if;

  -- Фото — тоже на весь акт; фото внутри строк присылает только прежняя сборка.
  photo_src := coalesce(p_photos, (
    select jsonb_agg(f.value order by l.ordinality, f.ordinality)
      from jsonb_array_elements(p_lines) with ordinality l
      cross join lateral jsonb_array_elements(case when jsonb_typeof(l.value->'photoFileIds') = 'array' then l.value->'photoFileIds' else '[]'::jsonb end) with ordinality f
  ), '[]'::jsonb);
  if jsonb_typeof(photo_src) <> 'array' or jsonb_array_length(photo_src) > 20
     or exists (select 1 from jsonb_array_elements(photo_src) e
                 where jsonb_typeof(e) <> 'string'
                    or (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
     or (select count(*) <> count(distinct e) from jsonb_array_elements(photo_src) e) then
    raise exception 'Проверьте фото: не больше 20 на акт';
  end if;
  select coalesce(array_agg(x::uuid order by o), '{}') into photos
    from jsonb_array_elements_text(photo_src) with ordinality t(x, o);
  -- Списание с телефона: видно, что списали и почему. С компьютера и станции — по желанию.
  if r.from_phone and coalesce(rsn.photo_required, false) and cardinality(photos) = 0 then
    raise exception 'Приложите фото: для причины «%» оно обязательно', rsn.title;
  end if;
  if r.from_phone and cmt is null then
    raise exception 'Напишите в комментарии, что случилось';
  end if;
  if exists (select 1 from unnest(photos) f
              where not exists (select 1 from public.account_files af
                                 where af.id = f and af.account_id = a
                                   and (af.uploaded_by = u or f = any(old_files)))) then
    raise exception 'Фото не найдено — загрузите его ещё раз';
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

    store := private.stock_act_store(a, v, prod.group_id);
    if store is null then
      raise exception 'Не настроен склад для актов — обратитесь к управляющему';
    end if;

    insert into public.stock_act_lines (account_id, act_id, position, role, product_id, product_name, unit_name,
      measure_unit_id, quantity, reason_external_id, store_external_id)
    values (a, r.id, pos, case when p_kind = 'cooking' then 'in' else 'out' end, prod.id, prod.name,
      prod.measure_unit_name, prod.measure_unit_id, qty, reason, store);
  end loop;

  insert into public.stock_act_photos (account_id, act_id, file_id, position)
  select a, r.id, f, o - 1 from unnest(photos) with ordinality t(f, o);

  insert into private.stock_act_requests (id, account_id, venue_id, actor_id, action, act_id, input_hash)
  values (p_request_key, a, v, u, op, r.id, hash);

  perform private.stock_act_audit(r, case when op = 'create' then 'stock.acts.created' else 'stock.acts.updated' end, u,
    jsonb_build_object('revision', r.revision, 'lines', pos));

  return jsonb_build_object('id', r.id, 'revision', r.revision, 'status', r.status, 'repeated', false);
end;
$$;

revoke all on function public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb,bigint,jsonb,boolean,timestamptz) from public, anon;
grant execute on function public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb,bigint,jsonb,boolean,timestamptz) to authenticated;

-- Журнал списаний сам обновляет только текущий месяц. Акт с датой прошлого месяца провели, сняли
-- или передвинули — его месяц ставим в очередь, иначе удержание посчиталось бы без него.
create function public.stock_writeoff_refresh_at(p_venue uuid, p_at timestamptz)
returns boolean language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  tz text;
  month date;
begin
  select config->>'timezone' into tz from public.stock_writeoff_sources where venue_id = p_venue and enabled;
  if tz is null then return false; end if;
  month := date_trunc('month', p_at at time zone tz)::date;
  if month >= date_trunc('month', now() at time zone tz)::date then return false; end if;
  -- Месяц, которого в журнале не было (до начала учёта), ради одного акта не загружаем.
  if not exists (select 1 from public.stock_writeoff_jobs j where j.venue_id = p_venue and j.month = date_trunc('month', p_at at time zone tz)::date) then
    return false;
  end if;
  return private.stock_enqueue_writeoffs(p_venue, month, true, null);
end;
$$;
revoke all on function public.stock_writeoff_refresh_at(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.stock_writeoff_refresh_at(uuid, timestamptz) to service_role;

do $$
begin
  if has_function_privilege('anon', 'public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb,bigint,jsonb,boolean,timestamptz)', 'execute')
     or not has_function_privilege('authenticated', 'public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb,bigint,jsonb,boolean,timestamptz)', 'execute') then
    raise exception 'Права на stock_act_save не применились';
  end if;
  if has_function_privilege('anon', 'public.stock_writeoff_refresh_at(uuid,timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.stock_writeoff_refresh_at(uuid,timestamptz)', 'execute') then
    raise exception 'Права на stock_writeoff_refresh_at не отозваны — применяйте от supabase_admin';
  end if;
  if (select count(*) from pg_proc where proname = 'stock_act_save' and pronamespace = 'public'::regnamespace) <> 1 then
    raise exception 'Осталась прежняя stock_act_save';
  end if;
end $$;
