-- Оплата приходных накладных: отметка «оплачено» из Sheerly.
--  * stock_payment_accounts — счета оплаты Quick Resto;
--  * private.supply_payment_marks — подтверждённая отметка и намерение, исход которого ещё неизвестен;
--  * список и карточка: «Отмечена» и «Проверяем»; отметка видна и без подключённого чтения накладных.
-- Тела: private.supply_rows, private.stock_supply_assert_unpaid, public.supply_list, public.supply_detail — из 539.
-- Подписи функций прежние, но прежняя сборка не знает состояний «marked» и «checking»: список с накладной,
-- отмеченной в Quick Resto без связанного расхода, у неё не откроется. Пока чтение накладных не подключено
-- (private.supply_sources и private.supply_documents пусты), таких строк нет; если подключено — выкатывать
-- код сразу за миграцией.
-- Без своих begin/commit: применять одной транзакцией (psql -1), после 539.

-- 1. Счета оплаты.
create table public.stock_payment_accounts (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  external_id bigint not null,
  title text not null,
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  unique (account_id, id),
  unique (account_id, external_id)
);
alter table public.stock_payment_accounts enable row level security;
revoke all on public.stock_payment_accounts from public, anon, authenticated;
grant select on public.stock_payment_accounts to authenticated;
grant all on public.stock_payment_accounts to service_role;
create policy stock_payment_accounts_read on public.stock_payment_accounts for select to authenticated
  using (account_id = (select public.get_active_account_id()) and (select public.has_permission('stock.post_supplies')));

-- 2. Отметки оплаты — по номеру документа Quick Resto: накладную могли внести и там.
create table private.supply_payment_marks (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null,
  venue_id uuid not null,
  qr_id bigint not null check (qr_id > 0),
  -- Подтверждено повторным чтением. Если накладная есть в копии Quick Resto, верим копии.
  paid boolean not null default false,
  paid_at timestamptz,
  paid_date date,
  payment_account_id bigint,
  payment_account_title text,
  -- Дата последней оплаты; остаётся после снятия: по ней предупреждаем о повторной отметке.
  last_paid_date date,
  -- Записываем перед запросом в Quick Resto, убираем после подтверждения:
  -- {id, paid, paidAt, accountId, accountTitle, by, at}.
  pending jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (venue_id, qr_id),
  foreign key (account_id, venue_id) references public.venues(account_id, id) on delete cascade,
  check (paid or num_nonnulls(paid_at, paid_date, payment_account_id, payment_account_title) = 0)
);
create index supply_payment_marks_scope on private.supply_payment_marks(account_id, venue_id, qr_id);
create index supply_payment_marks_pending on private.supply_payment_marks(updated_at) where pending is not null;
alter table private.supply_payment_marks enable row level security;
revoke all on private.supply_payment_marks from public, anon, authenticated, service_role;

-- 3. Чтение.
-- Тот же вид времени, что пишет чтение накладных: иначе оно увидело бы изменение, которого нет.
create function private.supply_stamp(p timestamptz) returns text
language sql immutable set search_path = '' as $$
  select to_char(p at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;
create function private.supply_timezone(v uuid) returns text
language sql stable set search_path = '' as $$
  select coalesce((select s.timezone from public.sales_settings s where s.venue_id = v),
                  (select x.timezone from public.venues x where x.id = v), 'Europe/Moscow')
$$;

-- Оплата для списка и карточки. Отметка без расхода — «marked»: связь с расходом — отдельное дело.
create function private.supply_payment_view(p_document uuid, p_data jsonb, p_checking boolean) returns jsonb
language sql stable set search_path = '' as $$
  select s.v || jsonb_build_object('checking', p_checking) || case
      when s.v->>'state' <> 'unlinked' then '{}'::jsonb
      when p_checking then '{"state":"checking"}'::jsonb
      when (p_data->>'paid')::boolean then '{"state":"marked"}'::jsonb
      else '{}'::jsonb end
    from (select case when p_document is not null then private.supply_payment_summary(p_document)
             else jsonb_build_object('state', 'unlinked', 'allocatedCents', 0, 'paidCents', 0,
               'remainingCents', (p_data->>'amountCents')::bigint, 'sourceMismatch', false) end v) s
$$;

drop function private.supply_rows(uuid, uuid);
-- Сведения берём из того, что новее: акт после нашей записи, зеркало — после чтения Quick Resto.
-- Проведённый документ менять нельзя, поэтому проведённой накладной верим по Quick Resto всегда.
create function private.supply_rows(a uuid, v uuid)
returns table(id uuid, revision integer, data jsonb, source_missing boolean, document_id uuid, act jsonb, counted boolean, checking boolean)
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
           else coalesce(d.data, '{"version":0,"businessId":null,"paid":false,"paidAt":null,"paidDate":null,"accountId":null,"accountTitle":null,"issues":[]}'::jsonb
               -- Копии Quick Resto нет: отметку оплаты знаем только из своей записи.
               || case when m.paid then jsonb_build_object('paid', true, 'paidAt', private.supply_stamp(m.paid_at), 'paidDate', m.paid_date,
                    'accountId', m.payment_account_id, 'accountTitle', m.payment_account_title) else '{}'::jsonb end)
             || jsonb_build_object(
               'id', coalesce(s.qr_external_id, 0), 'number', coalesce(nullif(s.supplier_number, ''), s.qr_number, 'Без номера'),
               'invoiceAt', private.supply_stamp(s.occurred_at),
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
         s.id is null or s.status in ('pending', 'posting', 'posted'),
         m.pending is not null
    from acts s full join docs d on d.qr_id = s.qr_external_id
    left join lateral (select private.supply_read_at(d.id) read_at where s.id is not null and d.id is not null) r on true
    left join private.supply_payment_marks m on m.account_id = a and m.venue_id = v and m.qr_id = coalesce(d.qr_id, s.qr_external_id)
$$;

create or replace function public.supply_detail(p_venue uuid,p_document uuid,p_before bigint default null)returns jsonb language plpgsql security definer set search_path=''as $$
declare a uuid:=private.supply_view_scope(p_venue);fin boolean:=public.has_permission('finance.view_transactions');d private.supply_documents;history jsonb;payments jsonb;begin
 perform pg_advisory_xact_lock_shared(hashtextextended('supply-publish:'||p_venue,0));
 select *into d from private.supply_documents where account_id=a and venue_id=p_venue and id=p_document;if not found then raise exception 'Накладная недоступна';end if;
 select coalesce(jsonb_agg(to_jsonb(h)order by id desc),'[]')into history from(select id,revision,action,before_data,after_data,actor_name,reason,created_at from private.supply_history where document_id=d.id and account_id=a and venue_id=p_venue and(p_before is null or id<p_before)and(fin or action not like 'payment%')order by id desc limit 21)h;
 select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'transactionId',t.id,'publicId',t.public_id,'amountCents',l.amount_cents,'transactionCents',round(t.amount*100),'date',t.date,'bank',b.name,'description',t.description,'cancelled',t.deleted_at is not null,'unavailable',t.id is null,'canManage',public.has_permission('finance.update_any_transaction')or(t.created_by=auth.uid()and public.has_permission('finance.update_transaction')),'reference',l.transaction_id)order by l.created_at,l.id),'[]')into payments
 from private.supply_payment_links l left join public.transactions t on t.id=l.transaction_id and t.account_id=a and t.venue_id=p_venue
 left join public.bank_accounts b on b.id=t.bank_account_id and b.account_id=a where fin and l.document_id=d.id and l.deleted_at is null;
 return jsonb_build_object('id',d.id,'revision',d.revision,'data',d.data,'missing',d.source_missing,'history',history,'payment',private.supply_payment_view(d.id,d.data,exists(select 1 from private.supply_payment_marks m where m.venue_id=p_venue and m.qr_id=d.qr_id and m.pending is not null)),'payments',payments,'canLink',fin and(public.has_permission('finance.update_any_transaction')or public.has_permission('finance.update_transaction')));
end $$;

create or replace function public.supply_list(p_venue uuid, p_from date, p_to date, p_search text default '', p_paid text default '',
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
     or p_paid not in ('', 'paid', 'unpaid', 'draft', 'review', 'marked') or p_page not between 0 and 100000 or p_size not in (25, 50, 100)
     or p_sort not in ('date', 'number', 'provider', 'amount', 'paid') or p_view not in ('', 'pending', 'mine') then
    raise exception 'Проверьте фильтры поставок';
  end if;
  -- Все накладные заведения читаем один раз, а оплату считаем только для выбранных.
  with everything as materialized (
    select * from private.supply_rows(a, p_venue)
  ), found as (
    select e.*,
           private.supply_payment_view(e.document_id, e.data, e.checking) payment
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
        or (p_paid = 'marked' and payment->>'state' in ('marked', 'checking'))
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

create or replace function private.stock_supply_assert_unpaid(r public.stock_acts) returns void
language plpgsql stable set search_path = public, pg_catalog as $$
declare
  d private.supply_documents;
  m private.supply_payment_marks;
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
  -- Наша запись: накладной может ещё не быть в копии Quick Resto, а исход прошлой отметки — быть неизвестным.
  for m in
    select x.* from private.supply_payment_marks x
      join public.stock_act_qr_docs q on q.account_id = x.account_id and q.qr_external_id = x.qr_id
     where q.account_id = r.account_id and q.act_id = r.id and not q.deleted and x.venue_id = r.venue_id
  loop
    if m.pending is not null then
      raise exception 'Проверяем отметку оплаты в Quick Resto — подождите минуту';
    end if;
    if m.paid and not exists (select 1 from private.supply_documents x where x.venue_id = r.venue_id and x.qr_id = m.qr_id) then
      raise exception 'Накладная отмечена оплаченной — сначала снимите отметку оплаты';
    end if;
  end loop;
end;
$$;

-- 4. Команды.
-- Накладная строки списка: `p_row` — id копии Quick Resto или акта (после первого чтения id строки меняется).
create function private.supply_payment_scope(p_venue uuid) returns uuid
language plpgsql stable set search_path = '' as $$
declare a uuid := public.get_active_account_id();
begin
  if (select auth.uid()) is null or a is null or not public.has_permission('stock.post_supplies') then
    raise exception 'Нет права отмечать оплату накладных';
  end if;
  if p_venue is distinct from public.get_active_venue_id()
     or not exists (select 1 from public.venues where id = p_venue and account_id = a and archived_at is null) then
    raise exception 'Заведение изменилось. Обновите страницу';
  end if;
  return a;
end;
$$;

-- Что было известно, когда Quick Resto перечитывали: запоздалое чтение не затирает более новую отметку.
create function private.supply_payment_seen(p_venue uuid, p_qr bigint) returns text
language sql stable set search_path = '' as $$
  select concat((select m.updated_at from private.supply_payment_marks m where m.venue_id = p_venue and m.qr_id = p_qr), '/',
                (select d.revision from private.supply_documents d where d.venue_id = p_venue and d.qr_id = p_qr))
$$;

create function public.stock_supply_payment_target(p_venue uuid, p_row uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  a uuid := private.supply_payment_scope(p_venue);
  result jsonb;
begin
  with everything as materialized (
    select * from private.supply_rows(a, p_venue)
  ), row as (
    select * from everything where p_row in (id, document_id, (act->>'id')::uuid) limit 1
  )
  select jsonb_build_object(
    'qrId', nullif((r.data->>'id')::bigint, 0), 'actId', r.act->>'id', 'number', r.data->>'number', 'supplier', r.data->>'providerName',
    'amountCents', (r.data->>'amountCents')::bigint, 'processed', (r.data->>'processed')::boolean and not r.source_missing,
    'paid', (r.data->>'paid')::boolean, 'paidAt', r.data->>'paidAt', 'paidDate', r.data->>'paidDate',
    'accountId', (r.data->>'accountId')::bigint, 'accountTitle', r.data->>'accountTitle',
    'timezone', private.supply_timezone(p_venue), 'seen', private.supply_payment_seen(p_venue, (r.data->>'id')::bigint),
    'pending', m.pending - 'by',
    -- Снять отметку могли и в Quick Resto: тогда прошлая дата есть только в истории копии.
    'lastPaidDate', case when not (r.data->>'paid')::boolean then greatest(m.last_paid_date,
      (select (h.before_data->>'paidDate')::date from private.supply_history h
        where h.document_id = r.document_id and h.before_data->>'paid' = 'true' and h.before_data->>'paidDate' is not null
        order by h.id desc limit 1)) end,
    -- Чем платили этому поставщику в прошлый раз.
    'defaultAccountId', (select (e.data->>'accountId')::bigint from everything e
        join public.stock_payment_accounts p on p.account_id = a and p.external_id = (e.data->>'accountId')::bigint and not p.deleted
       where (e.data->>'paid')::boolean and e.data->>'providerId' = r.data->>'providerId'
       order by e.data->>'paidAt' desc nulls last limit 1))
    into result
    from row r left join private.supply_payment_marks m on m.venue_id = p_venue and m.qr_id = (r.data->>'id')::bigint;
  if result is null then
    raise exception 'Накладная недоступна. Обновите список';
  end if;
  return result;
end;
$$;

-- Намерение: пишем до запроса в Quick Resto. Оно же не даёт двоим менять отметку одновременно.
create function public.stock_supply_payment_begin(p_venue uuid, p_row uuid, p_paid boolean, p_paid_at timestamptz default null, p_account bigint default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  a uuid := private.supply_payment_scope(p_venue);
  intent uuid := gen_random_uuid();
  target jsonb := public.stock_supply_payment_target(p_venue, p_row);
  title text;
  day date := (p_paid_at at time zone private.supply_timezone(p_venue))::date;
  today date := (now() at time zone private.supply_timezone(p_venue))::date;
begin
  if p_paid is null or (p_paid and (p_paid_at is null or p_account is null)) then
    raise exception 'Укажите счёт и дату оплаты';
  end if;
  if target->>'qrId' is null or not (target->>'processed')::boolean then
    raise exception 'Отметить оплату можно только у проведённой накладной';
  end if;
  if p_paid then
    if day > today then
      raise exception 'Дата оплаты ещё не наступила';
    elsif day < today - 365 then
      raise exception 'Дата оплаты — не раньше чем год назад';
    end if;
    select x.title into title from public.stock_payment_accounts x where x.account_id = a and x.external_id = p_account and not x.deleted;
    if title is null then
      raise exception 'Этого счёта больше нет в Quick Resto. Выберите другой';
    end if;
  end if;
  insert into private.supply_payment_marks as m (account_id, venue_id, qr_id, pending)
  values (a, p_venue, (target->>'qrId')::bigint, jsonb_build_object('id', intent, 'paid', p_paid, 'paidAt', case when p_paid then private.supply_stamp(p_paid_at) end,
    'accountId', case when p_paid then p_account end, 'accountTitle', title, 'by', (select auth.uid()), 'at', private.supply_stamp(now())))
  on conflict (venue_id, qr_id) do update set pending = excluded.pending, updated_at = now() where m.pending is null;
  if not found then
    raise exception 'Прошлая отметка оплаты ещё проверяется. Подождите минуту';
  end if;
  return intent;
end;
$$;

-- Что показало чтение Quick Resto. `p_intent` — намерение, которое им разбирают; `p_own` — оно подтвердилось.
-- Без намерения оплату изменили прямо в Quick Resto: `p_seen` — что было известно до чтения. Чужое или уже
-- разобранное намерение не трогаем. Возвращает, записано ли что-нибудь.
create function public.stock_supply_payment_finish(p_venue uuid, p_qr bigint, p_state jsonb, p_intent uuid, p_own boolean,
  p_seen text default null, p_user uuid default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  a uuid;
  old private.supply_payment_marks;
  r record;
  d private.supply_documents;
  now_paid boolean := (p_state->>'paid')::boolean;
  at timestamptz := case when (p_state->>'paid')::boolean then (p_state->>'paidAt')::timestamptz end;
  day date := (at at time zone private.supply_timezone(p_venue))::date;
  pay jsonb;
  was jsonb;
  after jsonb;
  actor uuid;
  actor_name text;
  changed boolean;
begin
  if now_paid is null then
    raise exception 'Не подтверждено состояние оплаты';
  end if;
  select account_id into a from public.venues where id = p_venue;
  -- Сначала строка чтения накладных, потом блокировка публикации — в том же порядке, что supply_publish.
  perform 1 from private.supply_jobs where venue_id = p_venue and state in ('pending', 'running') for update;
  perform pg_advisory_xact_lock(hashtextextended('supply-publish:' || p_venue, 0));
  select * into old from private.supply_payment_marks where venue_id = p_venue and qr_id = p_qr for update;
  if (old.pending->>'id')::uuid is distinct from p_intent
     or (p_intent is null and p_seen is distinct from private.supply_payment_seen(p_venue, p_qr)) then
    return false;
  end if;
  p_own := p_own and p_intent is not null;
  select * into r from private.supply_rows(a, p_venue) x where (x.data->>'id')::bigint = p_qr limit 1;
  pay := jsonb_build_object('paid', now_paid, 'paidAt', private.supply_stamp(at), 'paidDate', day,
    'accountId', case when now_paid then (p_state->>'accountId')::bigint end, 'accountTitle', case when now_paid then nullif(btrim(p_state->>'accountTitle'), '') end);
  was := jsonb_build_object('paid', coalesce((r.data->>'paid')::boolean, false), 'paidAt', r.data->'paidAt', 'paidDate', r.data->'paidDate',
    'accountId', r.data->'accountId', 'accountTitle', r.data->'accountTitle');
  -- Чтение накладных, начатое до отметки, принесло бы прежнее состояние: начинаем его заново.
  changed := was - 'accountTitle' is distinct from pay - 'accountTitle';
  if changed then
    update private.supply_jobs
       set phase = 'grid_first', cursor = 0, state = 'pending', lease = null, claimed_at = null, updated_at = now(),
           payload = jsonb_build_object('provider', payload->'provider', 'first', '[]'::jsonb, 'second', '[]'::jsonb, 'facts', '[]'::jsonb)
     where venue_id = p_venue and state in ('pending', 'running');
  end if;
  insert into private.supply_payment_marks as m (account_id, venue_id, qr_id, paid, paid_at, paid_date, payment_account_id, payment_account_title, last_paid_date)
  values (a, p_venue, p_qr, now_paid, at, day, (pay->>'accountId')::bigint, pay->>'accountTitle', coalesce(day, (was->>'paidDate')::date))
  on conflict (venue_id, qr_id) do update set paid = excluded.paid, paid_at = excluded.paid_at, paid_date = excluded.paid_date,
    payment_account_id = excluded.payment_account_id, payment_account_title = excluded.payment_account_title,
    last_paid_date = coalesce(excluded.last_paid_date, m.last_paid_date), pending = null, updated_at = now();
  -- Свою отметку пишем в журнал, даже если чтение накладных увидело её раньше нас.
  if not changed and not p_own then
    return false;
  end if;
  select p.id, nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '') into actor, actor_name
    from public.profiles p where p.id = case when p_own then (old.pending->>'by')::uuid else p_user end;

  select * into d from private.supply_documents where account_id = a and venue_id = p_venue and qr_id = p_qr for update;
  if found and changed then
    after := d.data || pay || jsonb_build_object('version', coalesce((p_state->>'version')::integer, (d.data->>'version')::integer),
      'issues', (select coalesce(jsonb_agg(i), '[]'::jsonb) from (
          select 'Не указана дата оплаты' i where now_paid and (d.data->>'amountCents')::bigint > 0 and at is null
          union all select 'Не указан счёт оплаты' where now_paid and (d.data->>'amountCents')::bigint > 0 and pay->>'accountId' is null
          union all select e from jsonb_array_elements_text(d.data->'issues') e where e not in ('Не указана дата оплаты', 'Не указан счёт оплаты')) x));
    insert into private.supply_history(document_id, account_id, venue_id, revision, action, before_data, after_data, actor_name, reason)
    values (d.id, a, p_venue, d.revision + 1, case when now_paid then 'marked_paid' else 'marked_unpaid' end, d.data, after,
            case when p_own then coalesce(actor_name, 'Сотрудник') else 'Quick Resto' end, '');
    update private.supply_documents set data = after, revision = revision + 1, updated_at = now() where id = d.id;
    -- С прежним хэшем следующее чтение сочло бы, что ничего не менялось, и ошибку не исправило бы.
    update private.supply_sources set source_hash = '' where venue_id = p_venue;
  end if;
  insert into public.audit_logs(account_id, venue_id, user_id, action_code, entity_type, entity_id, details)
  values (a, p_venue, actor, case when now_paid then 'stock.supplies.paid' else 'stock.supplies.unpaid' end, 'supply',
    coalesce(r.document_id, (r.act->>'id')::uuid),
    jsonb_strip_nulls(jsonb_build_object('number', r.data->>'number', 'supplier', r.data->>'providerName', 'amountCents', (r.data->>'amountCents')::bigint,
      'paidDate', case when now_paid then pay->>'paidDate' else coalesce(was->>'paidDate', old.paid_date::text) end,
      'account', case when now_paid then pay->>'accountTitle' else coalesce(was->>'accountTitle', old.payment_account_title) end,
      'actId', r.act->>'id', 'source', case when not p_own then 'quickresto' end)));
  return true;
end;
$$;

-- Намерения, исход которых не выяснился сразу: их доводит общий тик.
create function public.stock_supply_payment_pending(p_limit integer default 20)
returns table(account_id uuid, venue_id uuid, qr_id bigint, pending jsonb)
language sql volatile security definer set search_path = '' as $$
  -- Порядок случайный: накладные, которые прочитать не удаётся, не закрывают очередь остальным.
  select m.account_id, m.venue_id, m.qr_id, m.pending - 'by' from private.supply_payment_marks m
   where m.pending is not null and m.updated_at < now() - interval '2 minutes'
   order by random() limit greatest(1, least(100, coalesce(p_limit, 20)))
$$;

-- 5. Журнал оплаты несёт суммы: одного org.view_audit мало (539).
drop policy stock_supply_audit_read on public.audit_logs;
create policy stock_supply_audit_read on public.audit_logs as restrictive for select to authenticated
  using (
    (entity_type is distinct from 'supply' and (entity_type is distinct from 'stock_act' or details->>'kind' is distinct from 'supply'))
    or (account_id = (select public.get_active_account_id()) and venue_id = (select public.get_active_venue_id())
        and ((select public.has_permission('finance.view_transactions')) or (select public.has_permission('stock.post_supplies'))))
  );

-- 6. Доступ и проверка.
do $$
declare f text;
begin
  foreach f in array array[
    'private.supply_stamp(timestamptz)', 'private.supply_timezone(uuid)', 'private.supply_payment_view(uuid, jsonb, boolean)',
    'private.supply_rows(uuid, uuid)', 'private.stock_supply_assert_unpaid(public.stock_acts)', 'private.supply_payment_scope(uuid)',
    'private.supply_payment_seen(uuid, bigint)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or has_function_privilege('service_role', f, 'execute') then
      raise exception 'Служебная функция % доступна снаружи', f;
    end if;
  end loop;
  foreach f in array array[
    'public.stock_supply_payment_target(uuid, uuid)', 'public.stock_supply_payment_begin(uuid, uuid, boolean, timestamptz, bigint)',
    'public.supply_detail(uuid, uuid, bigint)',
    'public.supply_list(uuid, date, date, text, text, bigint, bigint, boolean, integer, integer, text, boolean, text)'] loop
    execute format('revoke all on function %s from public, anon, service_role', f);
    execute format('grant execute on function %s to authenticated', f);
    if has_function_privilege('anon', f, 'execute') or not has_function_privilege('authenticated', f, 'execute') then
      raise exception 'Права на % не применились', f;
    end if;
  end loop;
  foreach f in array array['public.stock_supply_payment_finish(uuid, bigint, jsonb, uuid, boolean, text, uuid)', 'public.stock_supply_payment_pending(integer)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or not has_function_privilege('service_role', f, 'execute') then
      raise exception 'Права на % не применились', f;
    end if;
  end loop;
  if has_table_privilege('anon', 'public.stock_payment_accounts', 'select')
     or has_table_privilege('authenticated', 'public.stock_payment_accounts', 'insert, update, delete')
     or not has_table_privilege('authenticated', 'public.stock_payment_accounts', 'select')
     or has_table_privilege('authenticated', 'private.supply_payment_marks', 'select') then
    raise exception 'Права на таблицы оплаты не применились';
  end if;
end $$;
