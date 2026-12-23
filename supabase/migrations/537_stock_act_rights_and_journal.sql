-- Акты: права по видам и подробный журнал.
--  * списание, приготовление и переработка — отдельные права: оформлять и проводить. Прежние
--    stock.create_acts и stock.post_acts остаются за списанием, новые — stock.create_cooking,
--    stock.post_cooking, stock.post_processing. Каждая должность получает их по прежним правам,
--    доступ ни у кого не меняется;
--  * журнал stock.acts.*: номер, позиции, причина и комментарий акта, у правки — что было.
-- private.stock_act_for_command и public.stock_act_save пересозданы из 533, private.stock_act_audit и
-- public.stock_acts_pending — из 526, private.roles_default_stock_create_acts — из 525; политики — из 525 и 533.
-- Прежняя сборка после миграции работает: старые коды прав на месте.
-- Без своих begin/commit: применять одной транзакцией (psql -1).

-- 1. Права.
insert into public.permissions (code, module, description) values
  ('stock.create_cooking', 'inventory_documents', 'Оформлять приготовления (свои акты до проведения)'),
  ('stock.post_cooking', 'inventory_documents', 'Проводить акты приготовления всей команды'),
  ('stock.post_processing', 'inventory_documents', 'Проводить и отменять акты переработки всей команды')
on conflict (code) do update set module = excluded.module, description = excluded.description;
update public.permissions set description = 'Оформлять списания (свои акты до проведения)' where code = 'stock.create_acts';
update public.permissions set description = 'Проводить акты списания всей команды' where code = 'stock.post_acts';
update public.permissions set station_only = true where code = 'stock.create_cooking';

insert into public.role_permissions (role_id, permission_id, granted)
select rp.role_id, n.id, true
  from (values ('stock.create_acts', 'stock.create_cooking'),
               ('stock.post_acts', 'stock.post_cooking'),
               ('stock.post_acts', 'stock.post_processing')) m(was, now)
  join public.permissions o on o.code = m.was
  join public.permissions n on n.code = m.now
  join public.role_permissions rp on rp.permission_id = o.id and rp.granted
on conflict (role_id, permission_id) do update set granted = true where not public.role_permissions.granted;

-- Новые должности оформляют и списания, и приготовления.
create or replace function private.roles_default_stock_create_acts() returns trigger
language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  insert into public.role_permissions (role_id, permission_id, granted)
  select new.id, p.id, true from public.permissions p where p.code in ('stock.create_acts', 'stock.create_cooking')
  on conflict (role_id, permission_id) do nothing;
  return new;
end;
$$;

-- Право на вид акта: оформлять или проводить. Незнакомый вид — null, то есть отказ.
create function private.stock_act_permission(p_kind text, p_post boolean) returns text
language sql immutable set search_path = public, pg_catalog as $$
  select case p_kind
    when 'writeoff' then case when p_post then 'stock.post_acts' else 'stock.create_acts' end
    when 'cooking' then case when p_post then 'stock.post_cooking' else 'stock.create_cooking' end
    when 'processing' then case when p_post then 'stock.post_processing' else 'stock.create_processing' end
  end
$$;

-- 2. Чтение: чужие акты видит тот, кто проводит этот вид.
drop policy stock_acts_read on public.stock_acts;
create policy stock_acts_read on public.stock_acts for select to authenticated
  using (
    account_id = (select public.get_active_account_id())
    and venue_id = (select public.get_active_venue_id())
    and (created_by = (select auth.uid())
      or (kind = 'writeoff' and (select public.has_permission('stock.post_acts')))
      or (kind = 'cooking' and (select public.has_permission('stock.post_cooking')))
      or (kind = 'processing' and (select public.has_permission('stock.post_processing'))))
  );

-- Склады и шаблоны нужны форме любого вида; причины — только списанию, их политика прежняя.
drop policy stock_store_rules_read on public.stock_store_rules;
create policy stock_store_rules_read on public.stock_store_rules for select to authenticated
  using (
    account_id = (select public.get_active_account_id())
    and venue_id = (select public.get_active_venue_id())
    and ((select public.has_permission('stock.create_acts')) or (select public.has_permission('stock.create_cooking'))
      or (select public.has_permission('stock.create_processing')) or (select public.has_permission('stock.post_acts'))
      or (select public.has_permission('stock.post_cooking')) or (select public.has_permission('stock.post_processing')))
  );

-- 3. Акт для команды: права — по виду акта.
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
  if p_need_post and not (public.has_permission('stock.post_acts') or public.has_permission('stock.post_cooking')
                          or public.has_permission('stock.post_processing')) then
    raise exception 'Нет права проводить акты';
  end if;
  select * into r from public.stock_acts where id = p_act and account_id = a and venue_id = v for update;
  if not found then
    raise exception 'Акт не найден';
  end if;
  can_post := public.has_permission(private.stock_act_permission(r.kind, true));
  -- Автор мог быть удалён (created_by null): такой акт — только для того, кто проводит.
  if not (can_post or (coalesce(r.created_by = u, false) and public.has_permission(private.stock_act_permission(r.kind, false)))) then
    raise exception 'Акт не найден';
  end if;
  if p_need_post and not can_post then
    raise exception 'Нет права проводить акты';
  end if;
  return r;
end;
$$;

create or replace function public.stock_acts_pending(p_venue uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  a uuid := public.get_active_account_id();
  v uuid := public.get_active_venue_id();
  kinds text[];
  n integer;
  oldest timestamptz;
begin
  if (select auth.uid()) is null or a is null or v is null or p_venue is distinct from v then
    raise exception 'Заведение изменилось. Обновите страницу';
  end if;
  select array_agg(k) into kinds from unnest(array['writeoff', 'cooking']) k
   where public.has_permission(private.stock_act_permission(k, true));
  if kinds is null then
    raise exception 'Нет права проводить акты';
  end if;
  select count(*), min(occurred_at) into n, oldest
    from public.stock_acts
   where account_id = a and venue_id = v
     and status in ('saved', 'pending', 'posting', 'send_failed', 'send_unknown') and kind = any(kinds);
  return jsonb_build_object('count', n, 'oldestAt', oldest);
end;
$$;

-- 4. Журнал: что было в акте на момент события. Строки результата переработки не повторяем:
-- их считает база. Те же поля собирает actAuditDetails (src/lib/stock/acts/audit-details.ts).
create function private.stock_act_snapshot(r public.stock_acts) returns jsonb
language sql stable set search_path = public, pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'number', (select string_agg(q.qr_number, ', ' order by q.qr_external_id) from public.stock_act_qr_docs q
                where q.account_id = r.account_id and q.act_id = r.id and not q.deleted and q.qr_number is not null),
    'occurredAt', (select to_char(r.occurred_at at time zone coalesce(v.timezone, 'Europe/Moscow'), 'YYYY-MM-DD HH24:MI')
                     from public.venues v where v.id = r.venue_id),
    'comment', r.comment,
    'template', r.template_name,
    'reasonTitle', (select d.title from public.stock_act_lines l
                 join public.stock_discard_reasons d on d.account_id = l.account_id and d.venue_id = r.venue_id and d.external_id = l.reason_external_id
                where l.account_id = r.account_id and l.act_id = r.id order by l.position limit 1),
    'photos', (select nullif(count(*), 0) from public.stock_act_photos p where p.account_id = r.account_id and p.act_id = r.id),
    'items', (select jsonb_agg(jsonb_build_object('name', l.product_name, 'quantity', l.quantity, 'unit', l.unit_name) order by l.position)
                from public.stock_act_lines l
               where l.account_id = r.account_id and l.act_id = r.id and (r.kind <> 'processing' or l.role = 'out'))))
$$;

create or replace function private.stock_act_audit(p_act public.stock_acts, p_code text, p_actor uuid, p_details jsonb)
returns void language sql set search_path = public, pg_catalog as $$
  insert into public.audit_logs (account_id, legal_entity_id, venue_id, user_id, action_code, entity_type, entity_id, details)
  select p_act.account_id, ven.default_legal_entity_id, p_act.venue_id, p_actor, p_code, 'stock_act', p_act.id,
         jsonb_build_object('kind', p_act.kind) || private.stock_act_snapshot(p_act) || coalesce(p_details, '{}'::jsonb)
    from public.venues ven where ven.id = p_act.venue_id
$$;

-- Создание и правка: право — по виду акта, в журнал правки уходит прежнее содержимое.
create or replace function public.stock_act_save(p_venue uuid, p_act uuid, p_revision integer, p_request_key uuid,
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
  before_edit jsonb;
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
    if not public.has_permission(private.stock_act_permission(p_kind, false)) then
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
    -- Прежнее содержимое — для журнала: строки ниже удаляются.
    before_edit := private.stock_act_snapshot(r);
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
    jsonb_build_object('revision', r.revision, 'lines', pos)
      || case when before_edit is null then '{}'::jsonb else jsonb_build_object('before', before_edit) end);

  return jsonb_build_object('id', r.id, 'revision', r.revision, 'status', r.status, 'repeated', false);
end;
$$;


revoke all on function private.stock_act_permission(text, boolean) from public, anon, authenticated, service_role;
revoke all on function private.stock_act_snapshot(public.stock_acts) from public, anon, authenticated, service_role;

-- 5. Проверка: REVOKE/GRANT от не-владельца молча ничего не меняют.
do $$
declare f text;
begin
  if (select array_agg(code order by code) from public.permissions where station_only) is distinct from
     array['crm.cancel_reservation','crm.delete_reservations','crm.manage_guests','crm.manage_reservations',
           'crm.view_guest_details','crm.view_guests','crm.view_loyalty','crm.view_reservations',
           'kb.comment_pages','kb.view_pages','payroll.hand_out','schedule.review',
           'stock.create_acts','stock.create_cooking','stock.create_processing'] then
    raise exception 'Набор станции не совпадает с дизайном';
  end if;
  if exists (select 1 from (values ('stock.create_acts', 'stock.create_cooking'), ('stock.post_acts', 'stock.post_cooking'),
                                   ('stock.post_acts', 'stock.post_processing')) m(was, now)
              join public.permissions o on o.code = m.was join public.permissions n on n.code = m.now
              join public.role_permissions rp on rp.permission_id = o.id and rp.granted
             where not exists (select 1 from public.role_permissions x where x.role_id = rp.role_id and x.permission_id = n.id and x.granted)) then
    raise exception 'Не все должности получили права по видам актов';
  end if;
  foreach f in array array['public.stock_act_save(uuid, uuid, integer, uuid, text, text, jsonb, bigint, jsonb, boolean, timestamptz, uuid)',
                           'public.stock_acts_pending(uuid)'] loop
    if has_function_privilege('anon', f, 'execute') or not has_function_privilege('authenticated', f, 'execute') then
      raise exception 'Права на % не применились', f;
    end if;
  end loop;
  foreach f in array array['private.stock_act_permission(text, boolean)', 'private.stock_act_snapshot(public.stock_acts)',
                           'private.stock_act_for_command(uuid, boolean)', 'private.stock_act_audit(public.stock_acts, text, uuid, jsonb)',
                           'private.roles_default_stock_create_acts()'] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or has_function_privilege('service_role', f, 'execute') then
      raise exception 'Служебная функция % доступна снаружи', f;
    end if;
  end loop;
end $$;
