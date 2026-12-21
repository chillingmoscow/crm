-- Акты переработки (заход III, дизайн docs/superpowers/specs/2026-12-19-stock-acts-design.md):
-- перенос табака «Сейф → Зал» с пересчётом в позицию категории.
--  * шаблоны переработки — настройка заведения рядом с правилами складов;
--  * одна категория — один документ Quick Resto: group_key у строк и документов;
--  * акт проводится сам, без ответственного: метка auto_post_by и серверные команды
--    stock_act_autopost_begin / _finish. Отмена проведения метку снимает (триггер).
-- stock_act_save пересоздана из 532, private.stock_act_record_send и private.stock_act_for_command —
-- из 526, политика stock_store_rules_read — из 525.
-- Прежняя сборка между миграцией и выкаткой работает: новые параметры и поля необязательны.
-- Без своих begin/commit: применять одной транзакцией (psql -1).

-- 1. Колонки.
alter table public.stock_acts
  add column template_id uuid,
  add column template_name text,
  add column auto_post_by uuid references public.profiles(id) on delete set null;
create index stock_acts_auto_post_by on public.stock_acts (auto_post_by) where auto_post_by is not null;
alter table public.stock_act_lines add column group_key text;
alter table public.stock_act_qr_docs add column group_key text;
alter table public.stock_store_rules
  add column processing_templates jsonb not null default '[]'::jsonb check (jsonb_typeof(processing_templates) = 'array');
comment on column public.stock_acts.auto_post_by is
  'Переработка: провести, как только акт дойдёт до Quick Resto, от имени этого человека; null — ждёт ответственного';
comment on column public.stock_act_lines.group_key is
  'Переработка: категория шаблона. Строки out одной категории дают одну строку in и один документ Quick Resto';
comment on column public.stock_store_rules.processing_templates is
  '[{"id": uuid, "name": text, "fromStore": number, "toStore": number, "rules": [{"category": text, "productId": uuid}]}] — читает stock_act_save, пишет stock_processing_settings_save';

-- Акт проведён, снят с проведения, отклонён или удалён — сам он больше не проводится.
create function private.stock_act_autopost_reset() returns trigger
language plpgsql set search_path = public, pg_catalog as $$
begin
  if new.status in ('posted', 'rejected', 'deleted')
     or (old.status in ('posted', 'posting') and new.status not in ('posted', 'posting')) then
    new.auto_post_by := null;
  end if;
  return new;
end;
$$;
revoke all on function private.stock_act_autopost_reset() from public, anon, authenticated, service_role;
create trigger stock_acts_autopost_reset before update of status on public.stock_acts
  for each row when (new.auto_post_by is not null) execute function private.stock_act_autopost_reset();

-- Склады и шаблоны читает и тот, кто оформляет только переработку.
drop policy stock_store_rules_read on public.stock_store_rules;
create policy stock_store_rules_read on public.stock_store_rules for select to authenticated
  using (
    account_id = (select public.get_active_account_id())
    and venue_id = (select public.get_active_venue_id())
    and ((select public.has_permission('stock.create_acts')) or (select public.has_permission('stock.create_processing'))
      or (select public.has_permission('stock.post_acts')))
  );

-- 2. Команды. Автор переработки — с правом stock.create_processing, остальное как в 526.
create or replace function private.stock_act_for_command(p_act uuid, p_need_post boolean)
returns public.stock_acts language plpgsql set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  a uuid := public.get_active_account_id();
  v uuid := public.get_active_venue_id();
  can_post boolean;
  r public.stock_acts;
begin
  if u is null or a is null or v is null then
    raise exception 'Нет доступа к актам';
  end if;
  can_post := public.has_permission('stock.post_acts');
  if p_need_post and not can_post then
    raise exception 'Нет права проводить акты';
  end if;
  select * into r from public.stock_acts where id = p_act and account_id = a and venue_id = v for update;
  -- Автор мог быть удалён (created_by null): такой акт — только для того, кто проводит.
  if not found or not (can_post or (coalesce(r.created_by = u, false) and public.has_permission(case when r.kind = 'processing' then 'stock.create_processing' else 'stock.create_acts' end))) then
    raise exception 'Акт не найден';
  end if;
  return r;
end;
$$;

create or replace function private.stock_act_record_send(p_act uuid, p_docs jsonb, p_status text, p_error text, p_revision integer)
returns void language plpgsql set search_path = public, pg_catalog as $$
declare
  r public.stock_acts;
  d jsonb;
  st bigint; rs bigint; ext bigint; num text; gk text; prc boolean; del boolean;
  qid uuid; other_act uuid;
begin
  if p_status is null or p_status not in ('pending', 'send_failed', 'send_unknown') then
    raise exception 'Проверьте статус отправки акта';
  end if;
  if p_docs is null or jsonb_typeof(p_docs) <> 'array' or jsonb_array_length(p_docs) > 100 then
    raise exception 'Проверьте документы Quick Resto';
  end if;
  select * into r from public.stock_acts where id = p_act for update;
  if not found then
    raise exception 'Акт не найден';
  end if;
  if p_revision is null or p_revision < 1 or p_revision > r.revision then
    raise exception 'Проверьте ревизию отправленного акта';
  end if;

  for d in select value from jsonb_array_elements(p_docs) loop
    if jsonb_typeof(d) <> 'object'
       or (d - array['storeExternalId', 'reasonExternalId', 'qrExternalId', 'qrNumber', 'processed', 'deleted', 'groupKey']) <> '{}'::jsonb
       or jsonb_typeof(d->'storeExternalId') is distinct from 'number' or (d->>'storeExternalId') !~ '^[1-9][0-9]{0,17}$'
       or coalesce(jsonb_typeof(d->'reasonExternalId'), 'null') not in ('number', 'null')
       or (jsonb_typeof(d->'reasonExternalId') = 'number' and (d->>'reasonExternalId') !~ '^[1-9][0-9]{0,17}$')
       or coalesce(jsonb_typeof(d->'qrExternalId'), 'null') not in ('number', 'null')
       or (jsonb_typeof(d->'qrExternalId') = 'number' and (d->>'qrExternalId') !~ '^[1-9][0-9]{0,17}$')
       or coalesce(jsonb_typeof(d->'qrNumber'), 'null') not in ('string', 'null')
       or char_length(coalesce(d->>'qrNumber', '')) > 100
       or coalesce(jsonb_typeof(d->'groupKey'), 'null') not in ('string', 'null')
       or char_length(coalesce(d->>'groupKey', '')) > 80
       or coalesce(jsonb_typeof(d->'processed'), 'null') not in ('boolean', 'null')
       or coalesce(jsonb_typeof(d->'deleted'), 'null') not in ('boolean', 'null') then
      raise exception 'Проверьте документы Quick Resto';
    end if;
    st := (d->>'storeExternalId')::bigint;
    rs := (d->>'reasonExternalId')::bigint;
    ext := (d->>'qrExternalId')::bigint;
    num := d->>'qrNumber';
    gk := d->>'groupKey';
    prc := (d->>'processed')::boolean;
    del := (d->>'deleted')::boolean;
    qid := null;
    if ext is not null then
      select q.id, q.act_id into qid, other_act from public.stock_act_qr_docs q
       where q.account_id = r.account_id and q.qr_external_id = ext;
      if qid is not null and other_act <> r.id then
        raise exception 'Документ Quick Resto уже привязан к другому акту';
      end if;
    end if;
    if qid is null then
      select q.id into qid from public.stock_act_qr_docs q
       where q.account_id = r.account_id and q.act_id = r.id and not q.deleted
         and q.store_external_id = st and q.reason_external_id is not distinct from rs
         and q.group_key is not distinct from gk
         and (ext is null or q.qr_external_id is null)
       order by q.qr_external_id nulls first limit 1;
    end if;
    if qid is null then
      insert into public.stock_act_qr_docs
        (account_id, act_id, store_external_id, reason_external_id, qr_external_id, qr_number, group_key, processed, deleted, synced_at)
      values (r.account_id, r.id, st, rs, ext, num, gk, coalesce(prc, false), coalesce(del, false), now());
    else
      update public.stock_act_qr_docs set
        qr_external_id = coalesce(ext, qr_external_id),
        qr_number = coalesce(num, qr_number),
        processed = coalesce(prc, processed),
        deleted = coalesce(del, deleted),
        synced_at = now()
       where id = qid;
    end if;
  end loop;

  -- Запоздавший сбой старой отправки (ревизия уже записана более новой успешной) статус не
  -- трогает: иначе акт застрянет в «не отправлен», хотя Quick Resto в порядке.
  if r.status in ('saved', 'send_failed', 'send_unknown', 'pending')
     and not (p_status <> 'pending' and p_revision <= coalesce(r.qr_synced_revision, 0)) then
    update public.stock_acts set
      status = p_status,
      last_error = case when p_status = 'pending' then null else left(nullif(btrim(coalesce(p_error, '')), ''), 500) end,
      updated_at = now()
     where id = r.id;
    -- Журнал — только переход в «не отправлен», не каждая неудачная досылка.
    if p_status <> 'pending' and r.status not in ('send_failed', 'send_unknown') then
      perform private.stock_act_audit(r, 'stock.acts.send_failed', null,
        jsonb_build_object('status', p_status, 'error', left(nullif(btrim(coalesce(p_error, '')), ''), 500)));
    end if;
  else
    update public.stock_acts set updated_at = now() where id = r.id;
  end if;
  if p_status = 'pending' then
    update public.stock_acts set qr_synced_revision = greatest(coalesce(qr_synced_revision, 0), p_revision)
     where id = r.id;
  end if;

  -- Документ мог попасть в зеркало раньше, чем стал известен его номер.
  begin
    perform private.stock_act_payer_apply(r.id, r.posted_by, null);
  exception when others then
    raise warning 'Плательщик акта % не применён: %', r.id, sqlerrm;
  end;
end;
$$;

drop function public.stock_act_save(uuid, uuid, integer, uuid, text, text, jsonb, bigint, jsonb, boolean, timestamptz);

-- Создание (p_act null) или правка акта. Строки: [{productId, quantity}]. Снимки названия и
-- единицы и склад строки — из базы, у переработки ещё и строки результата. Ответ: {id, revision, status, repeated}.
create function public.stock_act_save(p_venue uuid, p_act uuid, p_revision integer, p_request_key uuid,
  p_kind text, p_comment text, p_lines jsonb,
  p_reason bigint default null, p_photos jsonb default null, p_from_phone boolean default false,
  p_occurred_at timestamptz default null, p_template uuid default null)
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
  tpl jsonb;
  rule jsonb;
  cat text;
  max_lines integer := case when p_kind = 'processing' then 100 else 50 end;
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
  if p_kind is null or p_kind not in ('writeoff', 'cooking', 'processing') then
    raise exception 'Проверьте вид акта';
  end if;
  if cmt is not null and char_length(cmt) > 1000 then
    raise exception 'Комментарий — не длиннее 1000 символов';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Добавьте позицию';
  end if;
  if jsonb_array_length(p_lines) > max_lines then
    raise exception 'В одном акте — не больше % позиций', max_lines;
  end if;

  -- Повтор ключа запроса (ответ потерялся при обрыве сети или выкатке).
  hash := md5(jsonb_build_object('act', p_act, 'revision', p_revision, 'kind', p_kind, 'comment', cmt, 'lines', p_lines,
    'reason', p_reason, 'photos', p_photos, 'occurredAt', p_occurred_at)::text || coalesce(p_template::text, ''));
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
    if not public.has_permission(case when p_kind = 'processing' then 'stock.create_processing' else 'stock.create_acts' end) then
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

  -- Переработка: склады и «категория → позиция результата» — из шаблона заведения. Акт проведётся
  -- сам, как только дойдёт до Quick Resto (auto_post_by); отмена проведения эту метку снимает.
  if p_kind = 'processing' then
    select e into tpl from public.stock_store_rules s cross join lateral jsonb_array_elements(s.processing_templates) e
     where s.account_id = a and s.venue_id = v and e->>'id' = p_template::text;
    if tpl is null then
      raise exception 'Шаблон переработки изменился — откройте форму заново';
    end if;
    if (select count(*) from public.stores s where s.account_id = a and s.local_venue_id = v and s.archived_at is null
          and s.external_id in (tpl->>'fromStore', tpl->>'toStore')) <> 2 then
      raise exception 'Склад из шаблона переработки недоступен — обратитесь к управляющему';
    end if;
    -- Правка неотправленного акта начинает отправку заново: прежняя ошибка к ней не относится.
    update public.stock_acts set template_id = p_template, template_name = tpl->>'name', auto_post_by = u, last_error = null,
           status = case when status in ('send_failed', 'send_unknown') then 'saved' else status end
     where id = r.id returning * into r;
  elsif p_template is not null then
    raise exception 'Проверьте вид акта';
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
    raise exception '%', case when p_kind = 'processing' then 'У переработки нет причины списания' else 'У приготовления нет причины списания' end;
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
  if p_kind = 'processing' and cardinality(photos) > 0 then
    raise exception 'К переработке фото не прикладывают';
  end if;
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

    rule := null;
    if p_kind = 'processing' then
      -- Категория — начало названия до « / », как в categoryOf (src/lib/stock/acts/processing.ts).
      cat := lower(btrim(split_part(prod.name, ' / ', 1)));
      select e into rule from jsonb_array_elements(tpl->'rules') e where lower(e->>'category') = cat;
      if rule is null or prod.kind <> 'ingredient' then
        raise exception 'Позиция «%» не подходит к шаблону «%»', prod.name, tpl->>'name';
      end if;
    end if;

    if jsonb_typeof(ln->'quantity') is distinct from 'number' then
      raise exception 'Проверьте количество: «%»', prod.name;
    end if;
    qty := (ln->>'quantity')::numeric;
    if qty <= 0 or qty > 10000 then
      raise exception 'Проверьте количество: больше нуля и не больше 10 000 — «%»', prod.name;
    end if;

    store := case when p_kind = 'processing' then (tpl->>'fromStore')::bigint else private.stock_act_store(a, v, prod.group_id) end;
    if store is null then
      raise exception 'Не настроен склад для актов — обратитесь к управляющему';
    end if;

    insert into public.stock_act_lines (account_id, act_id, position, role, product_id, product_name, unit_name,
      measure_unit_id, quantity, reason_external_id, store_external_id, group_key)
    values (a, r.id, pos, case when p_kind = 'cooking' then 'in' else 'out' end, prod.id, prod.name,
      prod.measure_unit_name, prod.measure_unit_id, qty, reason, store, rule->>'category');
  end loop;

  -- Результат переработки: на категорию — одна строка, количество — сумма ушедшего.
  if p_kind = 'processing' then
    for rule in
      select e from jsonb_array_elements(tpl->'rules') with ordinality t(e, o)
       where exists (select 1 from public.stock_act_lines l where l.account_id = a and l.act_id = r.id and l.group_key = e->>'category')
       order by o
    loop
      pos := pos + 1;
      select * into prod from public.ingredients
       where account_id = a and id = (rule->>'productId')::uuid and archived_at is null and kind = 'ingredient';
      if not found then
        raise exception 'Позиция результата для «%» недоступна — обратитесь к управляющему', rule->>'category';
      end if;
      if exists (select 1 from public.stock_act_lines l where l.account_id = a and l.act_id = r.id
                    and l.group_key = rule->>'category' and l.measure_unit_id is distinct from prod.measure_unit_id) then
        raise exception 'У позиций «%» и результата «%» разные единицы — обратитесь к управляющему', rule->>'category', prod.name;
      end if;
      select sum(l.quantity) into qty from public.stock_act_lines l
       where l.account_id = a and l.act_id = r.id and l.group_key = rule->>'category';
      if qty > 10000 then
        raise exception 'Проверьте количество: больше нуля и не больше 10 000 — «%»', prod.name;
      end if;
      insert into public.stock_act_lines (account_id, act_id, position, role, product_id, product_name, unit_name,
        measure_unit_id, quantity, store_external_id, group_key)
      values (a, r.id, pos, 'in', prod.id, prod.name, prod.measure_unit_name, prod.measure_unit_id, qty,
        (tpl->>'toStore')::bigint, rule->>'category');
    end loop;
    pos := jsonb_array_length(p_lines);
  end if;

  insert into public.stock_act_photos (account_id, act_id, file_id, position)
  select a, r.id, f, o - 1 from unnest(photos) with ordinality t(f, o);

  insert into private.stock_act_requests (id, account_id, venue_id, actor_id, action, act_id, input_hash)
  values (p_request_key, a, v, u, op, r.id, hash);

  perform private.stock_act_audit(r, case when op = 'create' then 'stock.acts.created' else 'stock.acts.updated' end, u,
    jsonb_build_object('revision', r.revision, 'lines', pos));

  return jsonb_build_object('id', r.id, 'revision', r.revision, 'status', r.status, 'repeated', false);
end;
$$;
revoke all on function public.stock_act_save(uuid, uuid, integer, uuid, text, text, jsonb, bigint, jsonb, boolean, timestamptz, uuid) from public, anon;
grant execute on function public.stock_act_save(uuid, uuid, integer, uuid, text, text, jsonb, bigint, jsonb, boolean, timestamptz, uuid) to authenticated;

-- Начать проведение переработки, помеченной auto_post_by. Только сервер: право проверено при
-- сохранении (метку ставит stock_act_save). Ответ — как у stock_act_mark_posting.
create function public.stock_act_autopost_begin(p_act uuid, p_revision integer)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  r public.stock_acts;
begin
  select * into r from public.stock_acts where id = p_act for update;
  if not found or r.kind <> 'processing' or r.auto_post_by is null then
    raise exception 'Акт проводит ответственный';
  end if;
  if r.status not in ('pending', 'posting')
     or not exists (select 1 from public.stock_act_qr_docs q
                     where q.account_id = r.account_id and q.act_id = r.id and not q.deleted)
     or exists (select 1 from public.stock_act_qr_docs q
                 where q.account_id = r.account_id and q.act_id = r.id and not q.deleted and q.qr_external_id is null)
     or (r.status = 'pending' and (r.qr_synced_revision is null or r.qr_synced_revision < r.revision)) then
    raise exception 'Акт ещё не отправлен в Quick Resto — дождитесь отправки';
  end if;
  if r.revision is distinct from p_revision then
    raise exception 'Акт изменили — обновите карточку и проверьте';
  end if;
  if r.status = 'pending' then
    update public.stock_acts set status = 'posting', posted_by = r.auto_post_by, revision = revision + 1,
           qr_synced_revision = case when qr_synced_revision = revision then revision + 1 else qr_synced_revision end, updated_at = now()
     where id = r.id returning * into r;
  end if;
  return jsonb_build_object(
    'id', r.id, 'revision', r.revision, 'kind', r.kind, 'createdBy', r.created_by, 'payerPool', null, 'payerKey', null,
    'docs', coalesce((select jsonb_agg(jsonb_build_object(
        'id', q.id, 'qrExternalId', q.qr_external_id, 'qrNumber', q.qr_number,
        'storeExternalId', q.store_external_id, 'reasonExternalId', q.reason_external_id,
        'processed', q.processed) order by q.qr_external_id)
      from public.stock_act_qr_docs q where q.account_id = r.account_id and q.act_id = r.id and not q.deleted), '[]'::jsonb));
end;
$$;

-- Все документы переработки проведены в Quick Resto. Повтор по проведённой — без изменений.
create function public.stock_act_autopost_finish(p_act uuid)
returns void language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  r public.stock_acts;
  who uuid;
begin
  select * into r from public.stock_acts where id = p_act for update;
  if not found or r.kind <> 'processing' then
    raise exception 'Акт не найден';
  end if;
  if r.status = 'posted' then
    return;
  end if;
  if r.status <> 'posting' then
    raise exception 'Акт не в проведении — обновите карточку';
  end if;
  who := coalesce(r.auto_post_by, r.posted_by);
  update public.stock_act_qr_docs set processed = true where account_id = r.account_id and act_id = r.id and not deleted;
  update public.stock_acts set status = 'posted', posted_by = who, posted_at = now(), last_error = null,
         revision = revision + 1, qr_synced_revision = case when qr_synced_revision = revision then revision + 1 else qr_synced_revision end, updated_at = now()
   where id = r.id returning * into r;
  perform private.stock_act_audit(r, 'stock.acts.posted', who, jsonb_build_object(
    'qrExternalIds', coalesce((select jsonb_agg(q.qr_external_id order by q.qr_external_id) from public.stock_act_qr_docs q
                                where q.account_id = r.account_id and q.act_id = r.id and not q.deleted), '[]'::jsonb)));
end;
$$;

-- Шаблоны переработки заведения целиком. Только org.manage_venues этого заведения.
create function public.stock_processing_settings_save(p_venue uuid, p_templates jsonb)
returns void language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  acc uuid;
  ent uuid;
  t jsonb;
  e jsonb;
  nm text;
  cat text;
  rules jsonb;
  names text[] := '{}';
  ids text[] := '{}';
  cats text[];
  saved jsonb := '[]'::jsonb;
  before_state jsonb;
begin
  if u is null or p_venue is null then
    raise exception 'Не авторизован';
  end if;
  select ven.account_id, ven.default_legal_entity_id into acc, ent from public.venues ven where ven.id = p_venue;
  if acc is null or not public.has_venue_permission(p_venue, 'org.manage_venues') then
    raise exception 'Нет права менять настройки заведения';
  end if;
  if p_templates is null or jsonb_typeof(p_templates) <> 'array' or jsonb_array_length(p_templates) > 20 then
    raise exception 'Шаблоны переработки заданы неверно';
  end if;

  for t in select * from jsonb_array_elements(p_templates) loop
    if jsonb_typeof(t) <> 'object' or coalesce(t->>'id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(t->'fromStore') is distinct from 'number' or jsonb_typeof(t->'toStore') is distinct from 'number'
       or jsonb_typeof(t->'rules') is distinct from 'array' then
      raise exception 'Шаблон переработки задан неверно';
    end if;
    nm := btrim(coalesce(t->>'name', ''));
    if nm = '' or char_length(nm) > 80 then
      raise exception 'Укажите название шаблона — до 80 символов';
    end if;
    if lower(nm) = any(names) or lower(t->>'id') = any(ids) then
      raise exception 'Шаблон «%» указан дважды', nm;
    end if;
    names := names || lower(nm);
    ids := ids || lower(t->>'id');
    if t->>'fromStore' = t->>'toStore' then
      raise exception 'Шаблон «%»: выберите разные склады', nm;
    end if;
    if (select count(*) from public.stores s where s.account_id = acc and s.local_venue_id = p_venue and s.archived_at is null
          and s.external_id in (t->>'fromStore', t->>'toStore')) <> 2 then
      raise exception 'Шаблон «%»: склад не относится к этому заведению', nm;
    end if;
    if jsonb_array_length(t->'rules') not between 1 and 50 then
      raise exception 'Шаблон «%»: добавьте хотя бы одну категорию', nm;
    end if;
    cats := '{}';
    rules := '[]'::jsonb;
    for e in select * from jsonb_array_elements(t->'rules') loop
      cat := btrim(coalesce(e->>'category', ''));
      if cat = '' or char_length(cat) > 80 or cat ~ '[][/]' then
        raise exception 'Шаблон «%»: проверьте категорию', nm;
      end if;
      if lower(cat) = any(cats) then
        raise exception 'Шаблон «%»: категория «%» указана дважды', nm, cat;
      end if;
      cats := cats || lower(cat);
      if coalesce(e->>'productId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         or not exists (select 1 from public.ingredients i where i.account_id = acc and i.id = (e->>'productId')::uuid
                          and i.archived_at is null and i.kind = 'ingredient') then
        raise exception 'Шаблон «%»: выберите ингредиент результата для категории «%»', nm, cat;
      end if;
      rules := rules || jsonb_build_array(jsonb_build_object('category', cat, 'productId', lower(e->>'productId')));
    end loop;
    saved := saved || jsonb_build_array(jsonb_build_object('id', lower(t->>'id'), 'name', nm,
      'fromStore', (t->>'fromStore')::bigint, 'toStore', (t->>'toStore')::bigint, 'rules', rules));
  end loop;

  before_state := coalesce((select r.processing_templates from public.stock_store_rules r where r.venue_id = p_venue), '[]'::jsonb);
  insert into public.stock_store_rules (account_id, venue_id, processing_templates) values (acc, p_venue, saved)
  on conflict (venue_id) do update set processing_templates = excluded.processing_templates;
  if before_state is distinct from saved then
    insert into public.audit_logs (account_id, legal_entity_id, venue_id, user_id, action_code, entity_type, entity_id, details)
    values (acc, ent, p_venue, u, 'stock.acts.settings_saved', 'venue', p_venue,
            jsonb_build_object('before', jsonb_build_object('processingTemplates', before_state),
                               'after', jsonb_build_object('processingTemplates', saved)));
  end if;
end;
$$;

revoke all on function public.stock_act_autopost_begin(uuid, integer) from public, anon, authenticated;
revoke all on function public.stock_act_autopost_finish(uuid) from public, anon, authenticated;
grant execute on function public.stock_act_autopost_begin(uuid, integer) to service_role;
grant execute on function public.stock_act_autopost_finish(uuid) to service_role;
revoke all on function public.stock_processing_settings_save(uuid, jsonb) from public, anon;
grant execute on function public.stock_processing_settings_save(uuid, jsonb) to authenticated;

-- 3. Первый шаблон — там, где есть склады и позиции результата нынешнего ночного сценария n8n, и
-- право оформлять переработку — кальянным должностям того же заведения.
with place as (
  select distinct on (f.local_venue_id) f.account_id, f.local_venue_id as venue_id, f.external_id::bigint as from_store, t.external_id::bigint as to_store
    from public.stores f join public.stores t on t.account_id = f.account_id and t.local_venue_id = f.local_venue_id
   where f.title = 'Кальяны / Сейф' and t.title = 'Кальяны / Зал' and f.local_venue_id is not null
     and f.archived_at is null and t.archived_at is null
   order by f.local_venue_id, f.external_id, t.external_id
), result as (
  select p.account_id, p.venue_id, p.from_store, p.to_store,
         jsonb_agg(jsonb_build_object('category', c.category, 'productId', i.id) order by c.o) as rules, count(*) as n
    from place p
   cross join (values ('Стандарт', 'Табак / Стандарт', 1), ('Премиум', 'Табак / Премиум', 2), ('Парфюм', 'Табак / Парфюм', 3),
                      ('Dogma', 'Табак / Баккара', 4)) c(category, product, o)
    join lateral (select x.id from public.ingredients x
                   where x.account_id = p.account_id and x.name = c.product and x.kind = 'ingredient' and x.archived_at is null
                   order by x.external_id limit 1) i on true
   group by 1, 2, 3, 4
)
insert into public.stock_store_rules (account_id, venue_id, processing_templates)
select account_id, venue_id, jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'name', 'Табак: Сейф → Зал',
         'fromStore', from_store, 'toStore', to_store, 'rules', rules))
  from result where n = 4
on conflict (venue_id) do update set processing_templates = excluded.processing_templates;

insert into public.role_permissions (role_id, permission_id, granted)
select r.id, p.id, true from public.roles r cross join public.permissions p
 where p.code = 'stock.create_processing' and r.name in ('Мастер', 'Старший кальянный мастер')
   and exists (select 1 from public.stock_store_rules s where s.venue_id = r.venue_id and jsonb_array_length(s.processing_templates) > 0)
on conflict (role_id, permission_id) do update set granted = true where not public.role_permissions.granted;

update public.permissions set description = 'Оформлять переработку: свои акты проводятся сразу' where code = 'stock.create_processing';

-- 4. Проверка: REVOKE/GRANT от не-владельца молча ничего не меняют.
do $$
declare f text;
begin
  if (select count(*) from pg_proc where proname = 'stock_act_save' and pronamespace = 'public'::regnamespace) <> 1 then
    raise exception 'Осталась прежняя stock_act_save';
  end if;
  foreach f in array array['public.stock_act_save(uuid, uuid, integer, uuid, text, text, jsonb, bigint, jsonb, boolean, timestamptz, uuid)', 'public.stock_processing_settings_save(uuid, jsonb)'] loop
    if has_function_privilege('anon', f, 'execute') or not has_function_privilege('authenticated', f, 'execute') then
      raise exception 'Права на % не применились', f;
    end if;
  end loop;
  foreach f in array array['public.stock_act_autopost_begin(uuid, integer)', 'public.stock_act_autopost_finish(uuid)'] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or not has_function_privilege('service_role', f, 'execute') then
      raise exception '% должна быть доступна только серверу', f;
    end if;
  end loop;
  foreach f in array array['private.stock_act_autopost_reset()', 'private.stock_act_for_command(uuid, boolean)',
                           'private.stock_act_record_send(uuid, jsonb, text, text, integer)'] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or has_function_privilege('service_role', f, 'execute') then
      raise exception 'Служебная функция % доступна снаружи', f;
    end if;
  end loop;
end $$;
