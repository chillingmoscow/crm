-- Приходные накладные: чтение из Quick Resto укладывается в предел запроса.
--
-- Запрос приложения к базе живёт 8 секунд (statement_timeout у authenticator). Первая публикация нескольких
-- тысяч накладных не успевала (замер 24.12.2026 с откатом): накладные обходились по одной, три-четыре
-- команды на каждую. Чтение падало бы при каждом запуске. Теперь новые, изменённые и пропавшие пишутся
-- одной командой каждые, а нетронутые не читаются и не блокируются.
--
-- supply_save_slice — на каждую страницу: прежние страницы сравнивались поэлементно (p_payload->key->n
-- каждый раз разворачивает весь список), и заново проверялись списки, которые не менялись. Теперь сохранённый payload распаковывается один раз.
--
-- Правила, тексты ошибок и записи журнала прежние. Тела — из 293, подписи и права не меняются.

create or replace function public.supply_save_slice(p_job uuid, p_lease uuid, p_phase text, p_cursor integer, p_payload jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  j private.supply_jobs;
  -- Списки достаём по одному разу: payload лежит в базе сжатым, и каждое обращение распаковывает его целиком.
  first_was jsonb; second_was jsonb; facts_was jsonb; provider_was text;
  first_now jsonb := p_payload->'first'; second_now jsonb := p_payload->'second'; facts_now jsonb := p_payload->'facts';
  grid_was jsonb; grid_now jsonb;
  kept integer;
  sorted jsonb;
begin
  select * into j from private.supply_jobs
   where id = p_job and state = 'running' and lease = p_lease and claimed_at > now() - interval '2 minutes'
   for update;
  if not found then raise exception 'Чтение поставок передано другому обработчику'; end if;
  select x."first", x."second", x.facts, x.provider into first_was, second_was, facts_was, provider_was
    from jsonb_to_record(j.payload) x("first" jsonb, "second" jsonb, facts jsonb, provider text);
  if p_phase not in ('grid_first', 'financial_first', 'grid_verify', 'financial_verify')
     or p_cursor not between 0 and 30000
     or p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or not (p_payload ?& array['first', 'second', 'facts', 'provider'])
     or p_payload - array['first', 'second', 'facts', 'provider'] <> '{}'
     or p_payload->>'provider' is distinct from provider_was
     or octet_length(p_payload::text) > 30000000 then
    raise exception 'Некорректное состояние чтения поставок';
  end if;

  -- Сохранённые списки уже проверены: payload пишет только эта функция (начальные — пустые).
  if first_now is distinct from first_was then perform private.supply_validate_facts(first_now, false); end if;
  if second_now is distinct from second_was then perform private.supply_validate_facts(second_now, false); end if;
  if facts_now is distinct from facts_was then perform private.supply_validate_facts(facts_now, true); end if;

  if p_phase = j.phase and p_phase in ('grid_first', 'grid_verify') then
    if p_phase = 'grid_first' then grid_was := first_was; grid_now := first_now;
    else grid_was := second_was; grid_now := second_now; end if;
    kept := jsonb_array_length(grid_was);
    if p_cursor <= j.cursor or p_cursor - j.cursor > 500 or jsonb_array_length(grid_now) <> p_cursor
       or (select coalesce(jsonb_agg(e.value order by e.n), '[]')
             from jsonb_array_elements(grid_now) with ordinality e(value, n)
            where e.n <= kept) is distinct from grid_was then
      raise exception 'Пропущена или изменена страница поставок';
    end if;
    if p_phase = 'grid_first' and (second_now <> '[]' or facts_now <> '[]') then
      raise exception 'Изменился первый проход';
    end if;
    if p_phase = 'grid_verify' and (first_now is distinct from first_was
                                 or facts_now is distinct from facts_was) then
      raise exception 'Изменились исходные поставки';
    end if;
  elsif j.phase = 'grid_first' and p_phase = 'financial_first' and p_cursor = j.cursor
        and second_now = '[]' and facts_now = '[]' then
    select coalesce(jsonb_agg(e order by (e->>'id')::bigint), '[]') into sorted
      from jsonb_array_elements(first_was) e;
    if first_now is distinct from sorted then raise exception 'Неполный первый проход поставок'; end if;
  elsif j.phase = 'financial_first' and p_phase = 'grid_verify' and p_cursor = 0
        and first_now = first_was and second_now = '[]' then
    if private.supply_header_projection(facts_now) is distinct from first_was then
      raise exception 'Оплаты и накладные не совпали';
    end if;
  elsif j.phase = 'grid_verify' and p_phase = 'financial_verify' and p_cursor = j.cursor
        and first_now = first_was and facts_now = facts_was then
    select coalesce(jsonb_agg(e order by (e->>'id')::bigint), '[]') into sorted
      from jsonb_array_elements(second_was) e;
    if second_now is distinct from sorted or sorted is distinct from first_was then
      raise exception 'Два прохода поставок не совпали';
    end if;
  else
    raise exception 'Некорректный переход чтения поставок';
  end if;

  update private.supply_jobs
     set phase = p_phase, cursor = p_cursor, payload = p_payload, source_failures = 0, state = 'pending',
         lease = null, claimed_at = null, next_retry_at = now(), updated_at = now()
   where id = j.id;
end;
$$;

create or replace function public.supply_publish(p_job uuid, p_lease uuid, p_facts jsonb, p_provider text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  j private.supply_jobs;
  s private.supply_sources;
  rule private.supply_read_rules;
  hash text;
  version integer;
  total integer;
  created_n integer := 0;
  changed_n integer := 0;
  missing_n integer := 0;
begin
  select * into j from private.supply_jobs
   where id = p_job and state = 'running' and phase = 'financial_verify' and lease = p_lease
     and claimed_at > now() - interval '2 minutes'
   for update;
  if not found then raise exception 'Чтение поставок передано другому обработчику'; end if;
  perform pg_advisory_xact_lock(hashtextextended('supply-publish:' || j.venue_id, 0));
  perform 1 from public.venues where id = j.venue_id and account_id = j.account_id and archived_at is null for share;
  if not found then raise exception 'Заведение недоступно'; end if;
  if p_provider is distinct from j.payload->>'provider'
     or p_provider is distinct from private.finance_execution_provider(j.account_id, j.venue_id) then
    raise exception 'Подключение изменилось до сохранения поставок';
  end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('supply-rules:' || j.venue_id, 0));
  select r.* into rule from private.supply_read_rules r
   where r.account_id = j.account_id and r.venue_id = j.venue_id order by r.version desc limit 1;
  if rule.id is distinct from (j.request->>'ruleId')::uuid
     or rule.config->'businessIds' is distinct from j.request->'businessIds'
     or not exists (select 1 from public.sales_settings
                     where account_id = j.account_id and venue_id = j.venue_id
                       and timezone = j.request->>'timezone'
                       and day_start_hour = (j.request->>'dayStartHour')::integer) then
    raise exception 'Настройки источника изменились. Обновите поставки заново';
  end if;
  perform private.supply_validate_facts(p_facts, true);
  total := jsonb_array_length(p_facts);
  if p_facts is distinct from j.payload->'facts' or j.payload->'first' is distinct from j.payload->'second'
     or private.supply_header_projection(p_facts) is distinct from j.payload->'first' or j.cursor <> total then
    raise exception 'Два полных прохода поставок/оплат не совпали';
  end if;
  if exists (select 1 from jsonb_array_elements(p_facts) fact
              where not (j.request->'businessIds' @> jsonb_build_array((fact->>'businessId')::bigint))
                 or (fact->>'invoiceDate')::date <> ((fact->>'invoiceAt')::timestamptz at time zone (j.request->>'timezone'))::date
                 or (fact->>'paidDate')::date is distinct from ((fact->>'paidAt')::timestamptz at time zone (j.request->>'timezone'))::date) then
    raise exception 'Не подтверждены заведение и даты поставок';
  end if;
  select * into s from private.supply_sources where venue_id = j.venue_id for update;
  if s.provider is not null and s.provider <> p_provider then
    raise exception 'Источник поставок изменился. Нужна сверка связей';
  end if;
  if s.rows > 0 and total = 0 then raise exception 'Пустой источник требует отдельной проверки'; end if;

  hash := md5(p_facts::text);
  version := coalesce(s.version, 0) + case when s.source_hash is distinct from hash then 1 else 0 end;
  if s.source_hash is distinct from hash then
    -- Изменённые и вернувшиеся.
    with src as materialized (
      select value as data, (value->>'id')::bigint as qr_id from jsonb_array_elements(p_facts)
    ), changed as materialized (
      select d.id, d.revision, d.data as was, d.source_missing, src.data
        from private.supply_documents d join src on src.qr_id = d.qr_id
       where d.account_id = j.account_id and d.venue_id = j.venue_id
         and (d.data is distinct from src.data or d.source_missing)
         for update of d
    ), noted as (
      insert into private.supply_history(document_id, account_id, venue_id, revision, action, before_data, after_data, reason)
      select c.id, j.account_id, j.venue_id, c.revision + 1, case when c.source_missing then 'returned' else 'updated' end,
             c.was || jsonb_build_object('sourceMissing', c.source_missing), c.data || '{"sourceMissing":false}',
             'Обновление подтверждённого источника'
        from changed c order by (c.data->>'id')::bigint
    ), written as (
      update private.supply_documents d
         set data = c.data, source_missing = false, revision = d.revision + 1, updated_at = now()
        from changed c where d.id = c.id
      returning 1
    )
    select count(*) into changed_n from written;

    -- Которых больше нет в источнике.
    with src as materialized (
      select (value->>'id')::bigint as qr_id from jsonb_array_elements(p_facts)
    ), gone as materialized (
      select d.id, d.revision, d.data, d.qr_id
        from private.supply_documents d
       where d.account_id = j.account_id and d.venue_id = j.venue_id and not d.source_missing
         and not exists (select 1 from src where src.qr_id = d.qr_id)
         for update of d
    ), noted as (
      insert into private.supply_history(document_id, account_id, venue_id, revision, action, before_data, after_data, reason)
      select g.id, j.account_id, j.venue_id, g.revision + 1, 'missing', g.data, g.data || '{"sourceMissing":true}',
             'Накладной нет в полном подтверждённом источнике. История сохранена.'
        from gone g order by g.qr_id
    ), written as (
      update private.supply_documents d
         set source_missing = true, revision = d.revision + 1, updated_at = now()
        from gone g where d.id = g.id
      returning 1
    )
    select count(*) into missing_n from written;

    -- Новые.
    with src as materialized (
      select value as data, (value->>'id')::bigint as qr_id from jsonb_array_elements(p_facts)
    ), created as (
      insert into private.supply_documents(account_id, venue_id, qr_id, data)
      select j.account_id, j.venue_id, src.qr_id, src.data
        from src
       where not exists (select 1 from private.supply_documents d
                          where d.account_id = j.account_id and d.venue_id = j.venue_id and d.qr_id = src.qr_id)
       order by src.qr_id
      returning id, revision, data, qr_id
    ), noted as (
      insert into private.supply_history(document_id, account_id, venue_id, revision, action, after_data, reason)
      select c.id, j.account_id, j.venue_id, c.revision, 'created', c.data, 'Первое подтверждённое чтение Quick Resto'
        from created c order by c.qr_id
    )
    select count(*) into created_n from created;
    changed_n := changed_n + missing_n;

    insert into private.supply_sources(account_id, venue_id, provider, version, source_hash, rows)
    values (j.account_id, j.venue_id, p_provider, version, hash, total)
    on conflict (venue_id) do update
      set version = excluded.version, source_hash = excluded.source_hash, rows = excluded.rows, checked_at = now();
    insert into public.audit_logs(account_id, venue_id, action_code, entity_type, entity_id, details)
    values (j.account_id, j.venue_id, 'finance.supply.source_updated', 'venue', j.venue_id,
            jsonb_build_object('version', version, 'created', created_n, 'changed', changed_n, 'rows', total));
  else
    update private.supply_sources set checked_at = now() where venue_id = j.venue_id;
  end if;
  update private.supply_jobs
     set state = 'done', lease = null, claimed_at = null, last_error = null, payload = '{}', updated_at = now()
   where id = j.id;
  return jsonb_build_object('created', created_n, 'changed', changed_n, 'version', version, 'rows', total);
end;
$$;

-- Права не меняются, но проверяем: функции — только для сервера.
do $$
declare f text;
begin
  foreach f in array array['public.supply_save_slice(uuid,uuid,text,integer,jsonb)', 'public.supply_publish(uuid,uuid,jsonb,text)'] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or not has_function_privilege('service_role', f, 'execute') then
      raise exception 'Права % не те, что ожидались', f;
    end if;
  end loop;
end;
$$;
