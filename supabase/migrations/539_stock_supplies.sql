-- Приходные накладные: внести в Sheerly, отправить черновиком в Quick Resto и провести.
--  * stock_acts.kind = 'supply': поставщик, номер, у строк — сумма с НДС и ставка;
--  * справочники поставщиков и ставок НДС из Quick Resto;
--  * права stock.create_supplies и stock.post_supplies; список накладных — вместе с актами Sheerly;
--  * закупочные цены в журнале и связанные расходы — не всем.
-- Тела: private.stock_act_permission, stock_act_for_command, stock_act_snapshot — из 537; public.stock_act_delete,
-- stock_act_reject, stock_act_record_send — из 526; public.supply_list, supply_detail — из 294.
-- Прежняя сборка после миграции работает: новые аргументы — со значением по умолчанию.
-- Без своих begin/commit: применять одной транзакцией (psql -1), после 537.

-- 1. Права.
insert into public.permissions (code, module, description) values
  ('stock.create_supplies', 'inventory_documents', 'Вносить приходные накладные (свои до проведения)'),
  ('stock.post_supplies', 'inventory_documents', 'Проводить приходные накладные всей команды, видеть закупочные цены')
on conflict (code) do update set module = excluded.module, description = excluded.description;
update public.permissions set station_only = true where code = 'stock.create_supplies';

-- Накладная показывает закупочные цены: сразу — только тем, кто уже проводит списания.
insert into public.role_permissions (role_id, permission_id, granted)
select rp.role_id, n.id, true
  from public.role_permissions rp
  join public.permissions o on o.id = rp.permission_id and o.code = 'stock.post_acts'
  cross join public.permissions n
 where rp.granted and n.code in ('stock.create_supplies', 'stock.post_supplies')
on conflict (role_id, permission_id) do update set granted = true where not public.role_permissions.granted;

create or replace function private.stock_act_permission(p_kind text, p_post boolean) returns text
language sql immutable set search_path = public, pg_catalog as $$
  select case p_kind
    when 'writeoff' then case when p_post then 'stock.post_acts' else 'stock.create_acts' end
    when 'cooking' then case when p_post then 'stock.post_cooking' else 'stock.create_cooking' end
    when 'processing' then case when p_post then 'stock.post_processing' else 'stock.create_processing' end
    when 'supply' then case when p_post then 'stock.post_supplies' else 'stock.create_supplies' end
  end
$$;

-- 2. Накладная — акт с поставщиком и деньгами.
alter table public.stock_acts drop constraint stock_acts_kind_check;
alter table public.stock_acts
  add constraint stock_acts_kind_check check (kind in ('writeoff', 'cooking', 'processing', 'supply')),
  add column supplier_external_id text,
  add column supplier_name text,
  -- Номер из бумаги; пустая строка — «Без номера», номер даст Quick Resto.
  add column supplier_number text,
  -- Quick Resto записал другую сумму: ждём человека, фоновая сверка такую накладную не повторяет.
  add column send_hold boolean not null default false,
  add constraint stock_acts_supplier_check
    check (num_nonnulls(supplier_external_id, supplier_name, supplier_number) = case when kind = 'supply' then 3 else 0 end);
alter table public.stock_act_lines
  -- Сумма строки с НДС: она напечатана в бумаге, цена за единицу — производная.
  add column amount_cents bigint check (amount_cents between 0 and 1000000000000),
  add column vat_rate numeric check (vat_rate >= 0 and vat_rate < 100),
  add constraint stock_act_lines_money_check check ((amount_cents is null) = (vat_rate is null));

-- 3. Справочники Quick Resto. Реквизиты поставщика не храним.
create table public.stock_suppliers (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  external_id text not null,
  class_name text not null,
  title text not null,
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  unique (account_id, id),
  unique (account_id, external_id)
);
create table public.stock_vat_rates (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  external_id bigint not null,
  value numeric not null check (value >= 0 and value < 100),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  unique (account_id, id),
  unique (account_id, external_id)
);
alter table public.stock_suppliers enable row level security;
alter table public.stock_vat_rates enable row level security;
revoke all on public.stock_suppliers, public.stock_vat_rates from public, anon, authenticated;
grant select on public.stock_suppliers, public.stock_vat_rates to authenticated;
grant all on public.stock_suppliers, public.stock_vat_rates to service_role;
create policy stock_suppliers_read on public.stock_suppliers for select to authenticated
  using (account_id = (select public.get_active_account_id())
    and ((select public.has_permission('stock.create_supplies')) or (select public.has_permission('stock.post_supplies'))));
create policy stock_vat_rates_read on public.stock_vat_rates for select to authenticated
  using (account_id = (select public.get_active_account_id())
    and ((select public.has_permission('stock.create_supplies')) or (select public.has_permission('stock.post_supplies'))));

-- 4. Чтение актов и складов: прежние условия из 537 и накладные.
drop policy stock_acts_read on public.stock_acts;
create policy stock_acts_read on public.stock_acts for select to authenticated
  using (
    account_id = (select public.get_active_account_id())
    and venue_id = (select public.get_active_venue_id())
    and (created_by = (select auth.uid())
      or (kind = 'writeoff' and (select public.has_permission('stock.post_acts')))
      or (kind = 'cooking' and (select public.has_permission('stock.post_cooking')))
      or (kind = 'processing' and (select public.has_permission('stock.post_processing')))
      or (kind = 'supply' and ((select public.has_permission('stock.post_supplies')) or (select public.has_permission('finance.view_transactions')))))
  );
drop policy stock_store_rules_read on public.stock_store_rules;
create policy stock_store_rules_read on public.stock_store_rules for select to authenticated
  using (
    account_id = (select public.get_active_account_id())
    and venue_id = (select public.get_active_venue_id())
    and ((select public.has_permission('stock.create_acts')) or (select public.has_permission('stock.create_cooking'))
      or (select public.has_permission('stock.create_processing')) or (select public.has_permission('stock.create_supplies'))
      or (select public.has_permission('stock.post_acts')) or (select public.has_permission('stock.post_cooking'))
      or (select public.has_permission('stock.post_processing')) or (select public.has_permission('stock.post_supplies')))
  );

-- Журнал накладных содержит закупочные цены: одного org.view_audit мало.
create policy stock_supply_audit_read on public.audit_logs as restrictive for select to authenticated
  using (
    entity_type is distinct from 'stock_act' or details->>'kind' is distinct from 'supply'
    or (account_id = (select public.get_active_account_id()) and venue_id = (select public.get_active_venue_id())
        and ((select public.has_permission('finance.view_transactions')) or (select public.has_permission('stock.post_supplies'))))
  );

-- 5. Общие команды актов.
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
                          or public.has_permission('stock.post_processing') or public.has_permission('stock.post_supplies')) then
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

create or replace function private.stock_act_snapshot(r public.stock_acts) returns jsonb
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
    'supplier', r.supplier_name,
    'supplierNumber', nullif(r.supplier_number, ''),
    'store', case when r.kind = 'supply' then (select st.title from public.stock_act_lines l
                 join public.stores st on st.account_id = l.account_id and st.external_id = l.store_external_id::text
                where l.account_id = r.account_id and l.act_id = r.id limit 1) end,
    'amountCents', case when r.kind = 'supply' then (select sum(l.amount_cents) from public.stock_act_lines l where l.account_id = r.account_id and l.act_id = r.id) end,
    'items', (select jsonb_agg(jsonb_build_object('name', l.product_name, 'quantity', l.quantity, 'unit', l.unit_name)
                  || case when l.amount_cents is null then '{}'::jsonb else jsonb_build_object('amountCents', l.amount_cents, 'vatRate', l.vat_rate) end order by l.position)
                from public.stock_act_lines l
               where l.account_id = r.account_id and l.act_id = r.id and (r.kind <> 'processing' or l.role = 'out'))))
$$;

-- Отметка оплаты и связанный расход живут на документе Quick Resto. Правка, удаление и отмена проведения
-- меняют документ, и они остались бы на исчезнувшем.
create function private.stock_supply_assert_unpaid(r public.stock_acts) returns void
language plpgsql stable set search_path = public, pg_catalog as $$
declare d private.supply_documents;
begin
  if r.kind <> 'supply' then
    return;
  end if;
  for d in
    select x.* from private.supply_documents x
      join public.stock_act_qr_docs q on q.account_id = x.account_id and q.qr_external_id = x.qr_id
     where q.account_id = r.account_id and q.act_id = r.id and not q.deleted and x.venue_id = r.venue_id
  loop
    if exists (select 1 from private.supply_payment_links l where l.document_id = d.id and l.deleted_at is null) then
      raise exception 'С накладной связан расход — сначала уберите связь';
    end if;
    if not d.source_missing and (d.data->>'paid')::boolean then
      raise exception 'Накладная отмечена оплаченной — сначала снимите отметку оплаты';
    end if;
  end loop;
end;
$$;

create or replace function public.stock_act_delete(p_act uuid, p_revision integer)
returns bigint[] language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  r public.stock_acts;
  ids bigint[];
begin
  r := private.stock_act_for_command(p_act, false);
  select coalesce(array_agg(q.qr_external_id order by q.qr_external_id), '{}') into ids
    from public.stock_act_qr_docs q
   where q.account_id = r.account_id and q.act_id = r.id and q.qr_external_id is not null and not q.deleted;
  if r.status = 'deleted' then
    return ids;
  end if;
  perform private.stock_act_assert_open(r.status);
  perform private.stock_supply_assert_unpaid(r);
  if r.revision is distinct from p_revision then
    raise exception 'Акт изменили — обновите карточку и проверьте';
  end if;
  update public.stock_acts set status = 'deleted', revision = revision + 1, updated_at = now()
   where id = r.id returning * into r;
  perform private.stock_act_audit(r, 'stock.acts.deleted', u, jsonb_build_object('qrExternalIds', to_jsonb(ids)));
  return ids;
end;
$$;

create or replace function public.stock_act_reject(p_act uuid, p_revision integer, p_reason text)
returns void language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  why text := nullif(btrim(coalesce(p_reason, '')), '');
  r public.stock_acts;
begin
  r := private.stock_act_for_command(p_act, true);
  if why is null then
    raise exception 'Укажите причину отклонения';
  end if;
  if char_length(why) > 500 then
    raise exception 'Причина отклонения — не длиннее 500 символов';
  end if;
  perform private.stock_act_assert_open(r.status);
  perform private.stock_supply_assert_unpaid(r);
  if r.revision is distinct from p_revision then
    raise exception 'Акт изменили — обновите карточку и проверьте';
  end if;
  update public.stock_acts set status = 'rejected', rejected_by = u, rejected_at = now(), reject_reason = why,
         revision = revision + 1, updated_at = now()
   where id = r.id returning * into r;
  perform private.stock_act_audit(r, 'stock.acts.rejected', u, jsonb_build_object('reason', why));
end;
$$;

-- Проверка до отмены проведения: Quick Resto меняется раньше базы, поэтому спрашиваем заранее.
-- В самой stock_act_mark_unposted (526) этой проверки нет намеренно: она записывает уже случившееся в
-- Quick Resto, и отказ развёл бы базу с ним. Правку, удаление и отклонение такой накладной запрет
-- всё равно не пропустит.
create function public.stock_supply_unpost_check(p_act uuid) returns void
language plpgsql security definer set search_path = public, pg_catalog as $$
declare r public.stock_acts;
begin
  r := private.stock_act_for_command(p_act, true);
  perform private.stock_supply_assert_unpaid(r);
end;
$$;

drop function public.stock_act_record_send(uuid, jsonb, text, text, integer);
create function public.stock_act_record_send(p_act uuid, p_docs jsonb, p_status text, p_error text, p_revision integer, p_hold boolean default false)
returns void language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  perform private.stock_act_record_send(p_act, p_docs, p_status, p_error, p_revision);
  update public.stock_acts set send_hold = coalesce(p_hold, false) and status in ('send_failed', 'send_unknown')
   where id = p_act and kind = 'supply' and revision = p_revision;
end;
$$;

-- 6. Создание (p_act null) или правка накладной. Строки: [{productId, quantity, amountCents, vatRate}].
-- Ответ — как у stock_act_save: {id, revision, status, repeated}.
create function public.stock_supply_save(p_venue uuid, p_act uuid, p_revision integer, p_request_key uuid,
  p_supplier text, p_number text, p_store bigint, p_comment text, p_lines jsonb,
  p_photos jsonb default null, p_occurred_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  a uuid := public.get_active_account_id();
  v uuid := public.get_active_venue_id();
  cmt text := nullif(btrim(coalesce(p_comment, '')), '');
  num text := btrim(coalesce(p_number, ''));
  op text := case when p_act is null then 'create' else 'update' end;
  hash text;
  prior private.stock_act_requests;
  r public.stock_acts;
  sup public.stock_suppliers;
  old_files uuid[] := '{}';
  photo_src jsonb := coalesce(p_photos, '[]'::jsonb);
  photos uuid[];
  ln jsonb;
  pos integer := 0;
  prod public.ingredients;
  qty numeric;
  cents numeric;
  rate numeric;
  occurred timestamptz;
  day date;
  before_edit jsonb;
begin
  if u is null or a is null or v is null then
    raise exception 'Нет доступа к накладным';
  end if;
  if p_venue is distinct from v then
    raise exception 'Заведение изменилось. Обновите страницу';
  end if;
  if p_request_key is null then
    raise exception 'Обновите страницу и отправьте накладную ещё раз';
  end if;
  if cmt is not null and char_length(cmt) > 1000 then
    raise exception 'Комментарий — не длиннее 1000 символов';
  end if;
  if char_length(num) > 50 then
    raise exception 'Номер накладной — не длиннее 50 символов';
  end if;
  if lower(num) ~ '^(б[/\\. ]*н\.?|без номера)$' then
    raise exception 'Нет номера — отметьте «Без номера», номер даст Quick Resto';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Добавьте позицию';
  end if;
  if jsonb_array_length(p_lines) > 100 then
    raise exception 'В одной накладной — не больше 100 позиций';
  end if;

  -- Повтор ключа запроса — как в stock_act_save.
  hash := md5(jsonb_build_object('act', p_act, 'revision', p_revision, 'supplier', p_supplier, 'number', num, 'store', p_store,
    'comment', cmt, 'lines', p_lines, 'photos', p_photos, 'occurredAt', p_occurred_at)::text);
  perform pg_advisory_xact_lock(hashtextextended('stock-act-request:' || p_request_key, 0));
  select * into prior from private.stock_act_requests where id = p_request_key;
  if found then
    if prior.account_id <> a or prior.venue_id <> v or prior.actor_id is distinct from u then
      raise exception 'Запрос уже использован для другого изменения';
    end if;
    if prior.input_hash = hash or (op = 'create' and prior.action = 'create') then
      select * into r from public.stock_acts where id = prior.act_id;
      -- Ввод поправили после потерянного ответа: записан прежний. Форма продолжит как правку первой
      -- ревизии — если накладную успел изменить кто-то ещё, его правка не затрётся.
      return jsonb_build_object('id', r.id, 'status', r.status, 'repeated', true, 'changed', prior.input_hash <> hash,
        'revision', case when prior.input_hash <> hash then 1 else r.revision end);
    end if;
    if prior.action = op and prior.act_id = p_act then
      raise exception 'Изменение уже сохранено — обновите карточку и проверьте';
    end if;
    raise exception 'Запрос уже использован для другого изменения';
  end if;

  if p_occurred_at > now() + interval '5 minutes' then
    raise exception 'Дата накладной не может быть в будущем';
  end if;
  if p_occurred_at < now() - interval '1 year' then
    raise exception 'Дата накладной — не раньше чем год назад';
  end if;
  select * into sup from public.stock_suppliers where account_id = a and external_id = p_supplier and not deleted;
  if not found then
    raise exception 'Поставщика больше нет в Quick Resto — обновите список и выберите другого';
  end if;
  if not exists (select 1 from public.stores s where s.account_id = a and s.local_venue_id = v and s.archived_at is null
                    and s.external_id = p_store::text) then
    raise exception 'Склад недоступен — выберите другой';
  end if;

  if op = 'create' then
    if coalesce(p_revision, 0) <> 0 then
      raise exception 'Проверьте действие с накладной';
    end if;
    if not public.has_permission('stock.create_supplies') then
      raise exception 'Нет права вносить накладные';
    end if;
    occurred := coalesce(p_occurred_at, now());
    select private.crm_business_date(occurred, c.tz, c.day_start) into day from private.crm_hall_clock(v) c;
    insert into public.stock_acts (account_id, venue_id, kind, status, business_date, occurred_at, comment, created_by, request_key,
      supplier_external_id, supplier_name, supplier_number)
    values (a, v, 'supply', 'saved', day, occurred, cmt, u, p_request_key, sup.external_id, sup.title, num)
    returning * into r;
  else
    r := private.stock_act_for_command(p_act, false);
    perform private.stock_act_assert_open(r.status);
    if r.revision is distinct from p_revision then
      raise exception 'Накладную изменили — обновите карточку и проверьте';
    end if;
    if r.kind <> 'supply' then
      raise exception 'Вид акта менять нельзя';
    end if;
    perform private.stock_supply_assert_unpaid(r);
    before_edit := private.stock_act_snapshot(r);
    select coalesce(array_agg(file_id), '{}') into old_files
      from public.stock_act_photos where account_id = a and act_id = r.id;
    delete from public.stock_act_photos where account_id = a and act_id = r.id;
    delete from public.stock_act_lines where account_id = a and act_id = r.id;
    occurred := coalesce(p_occurred_at, r.occurred_at);
    select private.crm_business_date(occurred, c.tz, c.day_start) into day from private.crm_hall_clock(v) c;
    -- Правка неотправленной накладной начинает отправку заново: прежняя ошибка к ней не относится.
    update public.stock_acts set comment = cmt, revision = revision + 1, updated_at = now(), occurred_at = occurred,
           business_date = case when occurred = r.occurred_at then business_date else day end,
           supplier_external_id = sup.external_id, supplier_name = sup.title, supplier_number = num,
           send_hold = false, last_error = null,
           status = case when status in ('send_failed', 'send_unknown') then 'saved' else status end
     where id = r.id returning * into r;
  end if;

  if jsonb_typeof(photo_src) <> 'array' or jsonb_array_length(photo_src) > 20
     or exists (select 1 from jsonb_array_elements(photo_src) e
                 where jsonb_typeof(e) <> 'string'
                    or (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
     or (select count(*) <> count(distinct e) from jsonb_array_elements(photo_src) e) then
    raise exception 'Проверьте фото: не больше 20 на накладную';
  end if;
  select coalesce(array_agg(x::uuid order by o), '{}') into photos
    from jsonb_array_elements_text(photo_src) with ordinality t(x, o);
  if exists (select 1 from unnest(photos) f
              where not exists (select 1 from public.account_files af
                                 where af.id = f and af.account_id = a
                                   and (af.uploaded_by = u or f = any(old_files)))) then
    raise exception 'Фото не найдено — загрузите его ещё раз';
  end if;

  for ln in select value from jsonb_array_elements(p_lines) loop
    pos := pos + 1;
    if jsonb_typeof(ln) <> 'object' or (ln - array['productId', 'quantity', 'amountCents', 'vatRate']) <> '{}'::jsonb then
      raise exception 'Проверьте позиции накладной';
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
    if prod.kind <> 'ingredient' then
      raise exception 'В накладную вносят только ингредиенты: «%»', prod.name;
    end if;
    if jsonb_typeof(ln->'quantity') is distinct from 'number' then
      raise exception 'Проверьте количество: «%»', prod.name;
    end if;
    qty := (ln->>'quantity')::numeric;
    if qty <= 0 or qty > 10000 then
      raise exception 'Проверьте количество: больше нуля и не больше 10 000 — «%»', prod.name;
    end if;
    if jsonb_typeof(ln->'amountCents') is distinct from 'number' then
      raise exception 'Проверьте сумму: «%»', prod.name;
    end if;
    cents := (ln->>'amountCents')::numeric;
    if cents < 0 or cents <> trunc(cents) or cents > 10000000000 then
      raise exception 'Проверьте сумму: «%»', prod.name;
    end if;
    if jsonb_typeof(ln->'vatRate') is distinct from 'number' then
      raise exception 'Проверьте НДС: «%»', prod.name;
    end if;
    rate := (ln->>'vatRate')::numeric;
    if not exists (select 1 from public.stock_vat_rates t where t.account_id = a and t.value = rate and not t.deleted) then
      raise exception 'Ставки НДС % %% нет в Quick Resto: «%»', trim_scale(rate), prod.name;
    end if;
    insert into public.stock_act_lines (account_id, act_id, position, role, product_id, product_name, unit_name,
      measure_unit_id, quantity, store_external_id, amount_cents, vat_rate)
    values (a, r.id, pos, 'in', prod.id, prod.name, prod.measure_unit_name, prod.measure_unit_id, qty, p_store, cents::bigint, rate);
  end loop;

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

-- Подсказки формы: кого выбирали недавно и что было в прошлой накладной поставщика. Только справочное,
-- без сумм: автор видит свои накладные, а подсказка нужна по всем.
create function public.stock_supply_hints(p_venue uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare a uuid := public.get_active_account_id();
begin
  if (select auth.uid()) is null or a is null or p_venue is distinct from public.get_active_venue_id()
     or not (public.has_permission('stock.create_supplies') or public.has_permission('stock.post_supplies')) then
    raise exception 'Нет доступа к накладным';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('supplierExternalId', h.supplier, 'lastAt', h.at,
                     'storeExternalId', h.store, 'vatRate', h.rate) order by h.at desc)
    from (
      select distinct on (supplier) supplier, at, store,
             first_value(rate) over (partition by supplier order by rate is null, at desc) rate
        from (
          select s.supplier_external_id supplier, s.occurred_at at,
                 (select l.store_external_id from public.stock_act_lines l where l.account_id = s.account_id and l.act_id = s.id order by l.position limit 1) store,
                 (select mode() within group (order by l.vat_rate) from public.stock_act_lines l where l.account_id = s.account_id and l.act_id = s.id) rate
            from public.stock_acts s
           where s.account_id = a and s.venue_id = p_venue and s.kind = 'supply' and s.status not in ('deleted', 'rejected')
             and s.occurred_at > now() - interval '180 days'
          union all
          select d.data->>'providerId', (d.data->>'invoiceAt')::timestamptz, (d.data->>'storeId')::bigint, null
            from private.supply_documents d
           where d.account_id = a and d.venue_id = p_venue and not d.source_missing and d.data->>'providerId' is not null
             and (d.data->>'invoiceDate')::date > current_date - 180
        ) x
       order by supplier, at desc
    ) h), '[]'::jsonb);
end;
$$;

-- Номер уже встречался за 30 дней: по нему n8n узнаёт накладную, и у второй расход в Adesk не появится.
create function public.stock_supply_number_seen(p_venue uuid, p_number text, p_except uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  a uuid := public.get_active_account_id();
  n text := lower(btrim(coalesce(p_number, '')));
begin
  if (select auth.uid()) is null or a is null or p_venue is distinct from public.get_active_venue_id()
     or not (public.has_permission('stock.create_supplies') or public.has_permission('stock.post_supplies')) then
    raise exception 'Нет доступа к накладным';
  end if;
  if n = '' then
    return null;
  end if;
  return (select jsonb_build_object('supplierName', x.supplier, 'at', x.at) from (
    select s.supplier_name supplier, s.occurred_at at from public.stock_acts s
     where s.account_id = a and s.venue_id = p_venue and s.kind = 'supply' and s.status not in ('deleted', 'rejected')
       and s.id is distinct from p_except and lower(s.supplier_number) = n and s.occurred_at > now() - interval '30 days'
    union all
    select d.data->>'providerName', (d.data->>'invoiceAt')::timestamptz from private.supply_documents d
     where d.account_id = a and d.venue_id = p_venue and not d.source_missing and lower(btrim(d.data->>'number')) = n
       and (d.data->>'invoiceDate')::date > current_date - 30
       and not exists (select 1 from public.stock_act_qr_docs q
                        where q.account_id = a and q.qr_external_id = d.qr_id and (q.deleted or q.act_id = p_except))
  ) x order by x.at desc limit 1);
end;
$$;

-- 7. Список: накладные Quick Resto и акты Sheerly одной строкой по id документа.
create function private.supply_view_scope(v uuid) returns uuid language plpgsql stable set search_path = '' as $$
declare a uuid := public.get_active_account_id();
begin
  if auth.uid() is null or a is null
     or not (public.has_permission('finance.view_transactions') or public.has_permission('stock.post_supplies')) then
    raise exception 'Нет доступа к поставкам';
  end if;
  if v is distinct from public.get_active_venue_id()
     or not exists (select 1 from public.venues where id = v and account_id = a and archived_at is null) then
    raise exception 'Заведение изменилось или недоступно';
  end if;
  return a;
end;
$$;

-- Когда документ последний раз изменило чтение Quick Resto: updated_at сдвигает и связь с расходом.
create function private.supply_read_at(p_document uuid) returns timestamptz
language sql stable set search_path = '' as $$
  select max(h.created_at) from private.supply_history h
   where h.document_id = p_document and h.action in ('created', 'updated', 'returned', 'missing')
$$;

-- Сведения берём из того, что новее: акт после нашей записи, зеркало — после чтения Quick Resto.
-- Проведённый документ менять нельзя, поэтому проведённой накладной верим по Quick Resto всегда.
create function private.supply_rows(a uuid, v uuid)
returns table(id uuid, revision integer, data jsonb, source_missing boolean, document_id uuid, act jsonb, counted boolean)
language sql stable set search_path = '' as $$
  with clock as (
    select coalesce((select s.timezone from public.sales_settings s where s.venue_id = v),
                    (select x.timezone from public.venues x where x.id = v), 'Europe/Moscow') tz
  ), acts as (
    select s.*, q.qr_external_id, q.qr_number, sums.amount, sums.store,
           (select nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '') from public.profiles p where p.id = s.created_by) author
      from public.stock_acts s
      left join lateral (select d.qr_external_id, d.qr_number from public.stock_act_qr_docs d
                          where d.account_id = s.account_id and d.act_id = s.id and not d.deleted
                          order by d.qr_external_id desc nulls last limit 1) q on true
      left join lateral (select sum(l.amount_cents) amount, min(l.store_external_id) store from public.stock_act_lines l
                          where l.account_id = s.account_id and l.act_id = s.id) sums on true
     where s.account_id = a and s.venue_id = v and s.kind = 'supply' and s.status <> 'deleted'
  ), docs as (
    -- Черновик, который правка заменила новым, остаётся в зеркале до следующего чтения. Удалённую со
    -- связанным расходом не прячем: иначе связь негде снять.
    select d.* from private.supply_documents d
     where d.account_id = a and d.venue_id = v
       and (not exists (select 1 from public.stock_act_qr_docs q where q.account_id = a and q.qr_external_id = d.qr_id and q.deleted)
         or exists (select 1 from private.supply_payment_links l where l.document_id = d.id and l.deleted_at is null))
  )
  select coalesce(d.id, s.id), coalesce(d.revision, s.revision),
         case when s.id is null or r.read_at > s.updated_at or (s.status = 'posted' and (d.data->>'processed')::boolean) then d.data
           else coalesce(d.data, '{"version":0,"businessId":null,"paid":false,"paidAt":null,"paidDate":null,"accountId":null,"accountTitle":null,"issues":[]}'::jsonb)
             || jsonb_build_object(
               'id', coalesce(s.qr_external_id, 0), 'number', coalesce(nullif(s.supplier_number, ''), s.qr_number, 'Без номера'),
               'invoiceAt', to_char(s.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'invoiceDate', to_char(s.occurred_at at time zone (select tz from clock), 'YYYY-MM-DD'),
               'providerId', s.supplier_external_id::bigint, 'providerName', s.supplier_name,
               'storeId', s.store, 'storeTitle', coalesce((select st.title from public.stores st where st.account_id = a and st.external_id = s.store::text limit 1), 'Склад'),
               'processed', s.status = 'posted', 'amountCents', coalesce(s.amount, 0)) end
           || case when s.author is null then '{}'::jsonb else jsonb_build_object('authorName', s.author) end
           || case when s.id is null or d.id is not null or s.author is not null then '{}'::jsonb else '{"authorName":null}'::jsonb end,
         coalesce(d.source_missing and (s.id is null or r.read_at > s.updated_at), false),
         d.id,
         case when s.id is null then null else jsonb_build_object('id', s.id, 'status', s.status, 'hold', s.send_hold,
           'mine', coalesce(s.created_by = (select auth.uid()), false)) end,
         s.id is null or s.status in ('pending', 'posting', 'posted')
    from acts s full join docs d on d.qr_id = s.qr_external_id
    left join lateral (select private.supply_read_at(d.id) read_at where s.id is not null and d.id is not null) r on true
$$;

create or replace function public.supply_detail(p_venue uuid,p_document uuid,p_before bigint default null)returns jsonb language plpgsql security definer set search_path=''as $$
declare a uuid:=private.supply_view_scope(p_venue);fin boolean:=public.has_permission('finance.view_transactions');d private.supply_documents;history jsonb;payments jsonb;begin
 perform pg_advisory_xact_lock_shared(hashtextextended('supply-publish:'||p_venue,0));
 select *into d from private.supply_documents where account_id=a and venue_id=p_venue and id=p_document;if not found then raise exception 'Накладная недоступна';end if;
 select coalesce(jsonb_agg(to_jsonb(h)order by id desc),'[]')into history from(select id,revision,action,before_data,after_data,actor_name,reason,created_at from private.supply_history where document_id=d.id and account_id=a and venue_id=p_venue and(p_before is null or id<p_before)and(fin or action not like 'payment%')order by id desc limit 21)h;
 select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'transactionId',t.id,'publicId',t.public_id,'amountCents',l.amount_cents,'transactionCents',round(t.amount*100),'date',t.date,'bank',b.name,'description',t.description,'cancelled',t.deleted_at is not null,'unavailable',t.id is null,'canManage',public.has_permission('finance.update_any_transaction')or(t.created_by=auth.uid()and public.has_permission('finance.update_transaction')),'reference',l.transaction_id)order by l.created_at,l.id),'[]')into payments
 from private.supply_payment_links l left join public.transactions t on t.id=l.transaction_id and t.account_id=a and t.venue_id=p_venue
 left join public.bank_accounts b on b.id=t.bank_account_id and b.account_id=a where fin and l.document_id=d.id and l.deleted_at is null;
 return jsonb_build_object('id',d.id,'revision',d.revision,'data',d.data,'missing',d.source_missing,'history',history,'payment',private.supply_payment_summary(d.id),'payments',payments,'canLink',fin and(public.has_permission('finance.update_any_transaction')or public.has_permission('finance.update_transaction')));
end $$;

drop function public.supply_list(uuid, date, date, text, text, bigint, bigint, boolean, integer, integer, text, boolean);
create function public.supply_list(p_venue uuid, p_from date, p_to date, p_search text default '', p_paid text default '',
  p_provider bigint default null, p_store bigint default null, p_missing boolean default false, p_page integer default 0,
  p_size integer default 25, p_sort text default 'date', p_desc boolean default true, p_view text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a uuid := private.supply_view_scope(p_venue);
  result jsonb;
  source private.supply_sources;
  j private.supply_jobs;
begin
  perform pg_advisory_xact_lock_shared(hashtextextended('supply-publish:' || p_venue, 0));
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 366 or length(p_search) > 120
     or p_paid not in ('', 'paid', 'unpaid', 'draft', 'review') or p_page not between 0 and 100000 or p_size not in (25, 50, 100)
     or p_sort not in ('date', 'number', 'provider', 'amount', 'paid') or p_view not in ('', 'pending', 'mine') then
    raise exception 'Проверьте фильтры поставок';
  end if;
  -- Все накладные заведения читаем один раз, а оплату считаем только для выбранных.
  with everything as materialized (
    select * from private.supply_rows(a, p_venue)
  ), found as (
    select e.*,
           case when e.document_id is not null then private.supply_payment_summary(e.document_id)
             else jsonb_build_object('state', 'unlinked', 'allocatedCents', 0, 'paidCents', 0,
               'remainingCents', (e.data->>'amountCents')::bigint, 'sourceMismatch', false) end payment
      from everything e
     where (p_missing or not e.source_missing)
       and (e.data->>'invoiceDate')::date between p_from and p_to
       and (p_search = '' or position(lower(trim(p_search)) in lower(coalesce(e.data->>'number', '') || ' ' || coalesce(e.data->>'providerName', ''))) > 0)
       and (p_provider is null or (e.data->>'providerId')::bigint = p_provider)
       and (p_store is null or (e.data->>'storeId')::bigint = p_store)
       -- Отклонённая — не документ: её видит только автор, в «Моих».
       and (p_view = 'mine' or e.act->>'status' is distinct from 'rejected')
       and (p_view = ''
         or (p_view = 'pending' and e.act->>'status' in ('saved', 'send_failed', 'send_unknown', 'pending', 'posting'))
         or (p_view = 'mine' and (e.act->>'mine')::boolean))
  ), selected as materialized (
    select * from found
     where p_paid = ''
        or (p_paid = 'paid' and payment->>'state' = 'paid')
        or (p_paid = 'unpaid' and payment->>'state' in ('unlinked', 'partial'))
        or (p_paid = 'draft' and not (data->>'processed')::boolean)
        or (p_paid = 'review' and (jsonb_array_length(data->'issues') > 0 or payment->>'state' = 'review' or (payment->>'sourceMismatch')::boolean))
  ), ordered as (
    select *, row_number() over (order by
      case when not p_desc and p_sort = 'date' then data->>'invoiceAt' end asc nulls last,
      case when p_desc and p_sort = 'date' then data->>'invoiceAt' end desc nulls last,
      case when not p_desc and p_sort = 'number' then lower(data->>'number') end asc nulls last,
      case when p_desc and p_sort = 'number' then lower(data->>'number') end desc nulls last,
      case when not p_desc and p_sort = 'provider' then lower(data->>'providerName') end asc nulls last,
      case when p_desc and p_sort = 'provider' then lower(data->>'providerName') end desc nulls last,
      case when not p_desc and p_sort = 'amount' then (data->>'amountCents')::bigint end asc nulls last,
      case when p_desc and p_sort = 'amount' then (data->>'amountCents')::bigint end desc nulls last,
      case when not p_desc and p_sort = 'paid' then payment->>'state' end asc nulls last,
      case when p_desc and p_sort = 'paid' then payment->>'state' end desc nulls last, id) rn
      from selected
  )
  select jsonb_build_object(
    'rows', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'revision', revision, 'data', data, 'missing', source_missing,
        'payment', payment, 'documentId', document_id, 'act', act) order by rn)
      from ordered where rn > p_page * p_size and rn <= (p_page + 1) * p_size), '[]'::jsonb),
    'total', (select count(*) from selected),
    'amountCents', (select coalesce(sum((data->>'amountCents')::bigint), 0) from selected where counted),
    'paidCents', (select coalesce(sum((payment->>'paidCents')::bigint), 0) from selected where counted),
    'unpaidCents', (select coalesce(sum((payment->>'remainingCents')::bigint), 0) from selected where counted),
    'reviewCount', (select count(*) from selected where payment->>'state' = 'review'),
    -- Название — из последней накладной: поставщика и склад переименовывают.
    'providers', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name), '[]')
      from (select distinct on ((data->>'providerId')::bigint) (data->>'providerId')::bigint id,
                   coalesce(data->>'providerName', 'Поставщик №' || (data->>'providerId')) name
              from everything where data->>'providerId' is not null
             order by (data->>'providerId')::bigint, data->>'invoiceAt' desc) x),
    'stores', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name), '[]')
      from (select distinct on ((data->>'storeId')::bigint) (data->>'storeId')::bigint id, data->>'storeTitle' name
              from everything where data->>'storeId' is not null
             order by (data->>'storeId')::bigint, data->>'invoiceAt' desc) x),
    'months', (select coalesce(jsonb_agg(m.month order by m.month), '[]')
      from (select distinct left(data->>'invoiceDate', 7) as month from everything where not source_missing) m))
  into result;
  select * into source from private.supply_sources where account_id = a and venue_id = p_venue;
  select * into j from private.supply_jobs where account_id = a and venue_id = p_venue order by created_at desc, id desc limit 1;
  return result || jsonb_build_object('venueId', p_venue, 'canConfigure', public.is_account_owner(a),
    'configured', exists (select 1 from private.supply_read_rules where venue_id = p_venue),
    'timezone', coalesce((select timezone from public.sales_settings where venue_id = p_venue), 'Europe/Moscow'),
    'checkedAt', source.checked_at, 'sourceVersion', source.version,
    'job', case when j.id is null then null
      else jsonb_build_object('state', j.state, 'phase', j.phase, 'cursor', j.cursor, 'error', j.last_error) end);
end $$;

-- Накладную поменяли, пока её читали: два прохода не сошлись. С накладными из Sheerly это обычное дело,
-- поэтому чтение начинается заново, а не заканчивается ошибкой. Полчаса — предел: дальше виноват источник.
create function public.supply_restart(p_job uuid, p_lease uuid) returns boolean
language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  update private.supply_jobs
  set phase = 'grid_first', cursor = 0, state = 'pending', lease = null, claimed_at = null, next_retry_at = now(),
      payload = jsonb_build_object('provider', payload->'provider', 'first', '[]'::jsonb, 'second', '[]'::jsonb, 'facts', '[]'::jsonb),
      updated_at = now()
  where id = p_job and state = 'running' and lease = p_lease and created_at > now() - interval '30 minutes';
  return found;
end;
$$;
revoke all on function public.supply_restart(uuid, uuid) from public, anon, authenticated;
grant execute on function public.supply_restart(uuid, uuid) to service_role;

-- 8. Сервер: после своей записи — чтение накладных; проведённая, которую Quick Resto отменил или
-- потерял, — на перепроверку (проведённые акты общая сверка не перечитывает).
create function public.stock_supply_refresh(p_venue uuid) returns uuid
language plpgsql security definer set search_path = public, pg_catalog as $$
declare a uuid;
begin
  select account_id into a from public.venues where id = p_venue and archived_at is null;
  if a is null or not exists (select 1 from private.supply_read_rules where account_id = a and venue_id = p_venue) then
    return null;
  end if;
  return private.supply_enqueue(a, p_venue, null);
exception when raise_exception then
  -- Источник не готов к чтению: накладная при этом записана, список покажет её и без зеркала.
  return null;
end;
$$;
create function public.stock_supply_recheck(p_limit integer default 20) returns uuid[]
language sql volatile security definer set search_path = public, pg_catalog as $$
  -- Порядок случайный: накладные, которые прочитать не удаётся, не закрывают очередь остальным.
  select coalesce(array_agg(x.id), '{}') from (
    select s.id from public.stock_acts s
     where s.kind = 'supply' and s.status = 'posted'
       and exists (select 1 from public.stock_act_qr_docs q
             join private.supply_documents d on d.account_id = q.account_id and d.venue_id = s.venue_id and d.qr_id = q.qr_external_id
            where q.account_id = s.account_id and q.act_id = s.id and not q.deleted
              and (d.source_missing or not (d.data->>'processed')::boolean)
              and private.supply_read_at(d.id) > s.updated_at)
     order by random()
     limit greatest(1, least(100, coalesce(p_limit, 20)))) x
$$;

-- 9. Доступ и проверка: REVOKE/GRANT от не-владельца молча ничего не меняют.
do $$
declare f text;
begin
  foreach f in array array[
    'private.stock_act_permission(text, boolean)', 'private.stock_act_snapshot(public.stock_acts)',
    'private.stock_act_for_command(uuid, boolean)', 'private.stock_supply_assert_unpaid(public.stock_acts)',
    'private.supply_view_scope(uuid)', 'private.supply_read_at(uuid)', 'private.supply_rows(uuid, uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or has_function_privilege('service_role', f, 'execute') then
      raise exception 'Служебная функция % доступна снаружи', f;
    end if;
  end loop;
  foreach f in array array[
    'public.stock_supply_save(uuid, uuid, integer, uuid, text, text, bigint, text, jsonb, jsonb, timestamptz)',
    'public.stock_supply_unpost_check(uuid)', 'public.stock_supply_hints(uuid)', 'public.stock_supply_number_seen(uuid, text, uuid)',
    'public.stock_act_delete(uuid, integer)', 'public.stock_act_reject(uuid, integer, text)',
    'public.supply_detail(uuid, uuid, bigint)',
    'public.supply_list(uuid, date, date, text, text, bigint, bigint, boolean, integer, integer, text, boolean, text)'] loop
    execute format('revoke all on function %s from public, anon, service_role', f);
    execute format('grant execute on function %s to authenticated', f);
    if has_function_privilege('anon', f, 'execute') or not has_function_privilege('authenticated', f, 'execute') then
      raise exception 'Права на % не применились', f;
    end if;
  end loop;
  foreach f in array array['public.stock_act_record_send(uuid, jsonb, text, text, integer, boolean)',
                           'public.stock_supply_refresh(uuid)', 'public.supply_restart(uuid,uuid)', 'public.stock_supply_recheck(integer)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or not has_function_privilege('service_role', f, 'execute') then
      raise exception 'Права на % не применились', f;
    end if;
  end loop;
  foreach f in array array['public.stock_suppliers', 'public.stock_vat_rates'] loop
    if has_table_privilege('anon', f, 'select') or has_table_privilege('authenticated', f, 'insert, update, delete')
       or not has_table_privilege('authenticated', f, 'select') then
      raise exception 'Права на % не применились', f;
    end if;
  end loop;
  if (select array_agg(code order by code) from public.permissions where station_only) is distinct from
     array['crm.cancel_reservation','crm.delete_reservations','crm.manage_guests','crm.manage_reservations',
           'crm.view_guest_details','crm.view_guests','crm.view_loyalty','crm.view_reservations',
           'kb.comment_pages','kb.view_pages','payroll.hand_out','schedule.review',
           'stock.create_acts','stock.create_cooking','stock.create_processing','stock.create_supplies'] then
    raise exception 'Набор станции не совпадает с дизайном';
  end if;
end $$;
