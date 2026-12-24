-- Публикация накладных Quick Resto (293, 544): новые, изменённые, пропавшие, вернувшиеся, отказы, журнал и
-- время на 4 500 накладных. Нужна локальная БД с seed (owner@test.com). Всё откатывается в конце.
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/supply_publish.sql
begin;
create function pg_temp.fact(p_id integer, p_more jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('id', p_id, 'version', 1, 'number', 'Т-' || p_id, 'invoiceAt', '2026-10-02T09:00:00.000Z',
    'providerId', 1 + p_id % 150, 'providerName', 'Тестовый поставщик', 'storeId', 1, 'storeTitle', 'Тестовый склад',
    'processed', true, 'paid', true, 'amountCents', 100000 + p_id, 'authorName', 'Тест', 'businessId', 1,
    'invoiceDate', '2026-10-02', 'paidAt', '2026-10-02T11:00:00.000Z', 'paidDate', '2026-10-02',
    'accountId', 7, 'accountTitle', 'Тестовый счёт', 'issues', '[]'::jsonb) || p_more
$$;
create function pg_temp.facts(variadic p jsonb[]) returns jsonb language sql as $$
  select coalesce(jsonb_agg(x order by n), '[]') from unnest(p) with ordinality t(x, n)
$$;
-- Прочитать всё страницами по 500, как обработчик, и опубликовать; отказ возвращается текстом.
create function pg_temp.read(p_facts jsonb, p_break text default '') returns text language plpgsql as $$
declare
  v uuid := 'dddddddd-0000-0000-0000-000000000001';
  h jsonb := private.supply_header_projection(p_facts);
  total integer := jsonb_array_length(p_facts);
  j jsonb; id uuid; prov text; done integer; ph text; fst jsonb := '[]'; snd jsonb := '[]'; cur integer; r jsonb;
begin
  delete from private.supply_jobs where venue_id = v;
  id := public.supply_request(v);
  foreach ph in array array['grid_first', 'grid_verify'] loop
    done := 0;
    while done < total loop
      j := public.supply_claim(); prov := j->'payload'->>'provider';
      cur := least(total, done + 500);
      r := (select coalesce(jsonb_agg(e.x order by e.n), '[]') from jsonb_array_elements(h) with ordinality e(x, n) where e.n <= cur);
      if p_break = 'page' and ph = 'grid_verify' and done > 0 then r := jsonb_set(r, '{0,amountCents}', '1'); end if;
      if ph = 'grid_first' then fst := r; else snd := r; end if;
      perform public.supply_save_slice(id, (j->>'lease')::uuid, ph, cur,
        jsonb_build_object('provider', prov, 'first', fst, 'second', snd, 'facts', case when ph = 'grid_first' then '[]' else p_facts end));
      done := cur;
    end loop;
    j := public.supply_claim(); prov := j->'payload'->>'provider';
    if ph = 'grid_first' then
      perform public.supply_save_slice(id, (j->>'lease')::uuid, 'financial_first', total,
        jsonb_build_object('provider', prov, 'first', fst, 'second', '[]'::jsonb, 'facts', '[]'::jsonb));
      j := public.supply_claim();
      perform public.supply_save_slice(id, (j->>'lease')::uuid, 'grid_verify', 0,
        jsonb_build_object('provider', prov, 'first', fst, 'second', '[]'::jsonb, 'facts', p_facts));
    else
      if p_break = 'second' then snd := jsonb_set(snd, '{0,amountCents}', '1'); end if;
      perform public.supply_save_slice(id, (j->>'lease')::uuid, 'financial_verify', total,
        jsonb_build_object('provider', prov, 'first', fst, 'second', snd, 'facts', p_facts));
    end if;
  end loop;
  j := public.supply_claim();
  return public.supply_publish(id, (j->>'lease')::uuid,
    case when p_break = 'facts' then jsonb_set(p_facts, '{0,amountCents}', '1') else p_facts end, prov)::text;
exception when others then return 'ОТКАЗ: ' || sqlerrm;
end;
$$;

do $$
declare v uuid := 'dddddddd-0000-0000-0000-000000000001'; a uuid := 'cccccccc-0000-0000-0000-000000000001'; o uuid;
begin
  select owner_id into o from public.accounts where id = a;
  perform set_config('request.jwt.claims', json_build_object('sub', o, 'role', 'authenticated')::text, true),
          set_config('request.jwt.claim.sub', o::text, true);
  delete from private.supply_documents where venue_id = v; delete from private.supply_sources where venue_id = v;
  delete from private.supply_jobs where venue_id = v; delete from private.supply_read_rules where venue_id = v;
  delete from public.integration_connections where account_id = a;
  insert into public.integration_connections(account_id, provider, login, password_encrypted, password_iv, password_tag, created_by)
    values (a, 'quickresto', 'qa-publish', 'x', 'x', 'x', o);
  insert into public.sales_settings(venue_id, account_id, enabled) values (v, a, true) on conflict (venue_id) do update set enabled = true;
  perform public.supply_save_read_rules(v, 0, jsonb_build_object('autoRead', false, 'intervalMinutes', 60, 'businessIds', '[1]'::jsonb,
    'businessNames', '{"1":"Тест"}'::jsonb, 'provider', private.finance_execution_provider(a, v)), 'Проверка');
end;
$$;

create temp table seen(n integer generated always as identity, step text, got text) on commit drop;
insert into seen(step, got) select 'первое чтение', pg_temp.read(pg_temp.facts(pg_temp.fact(1), pg_temp.fact(2), pg_temp.fact(3)));
insert into seen(step, got) select 'без изменений', pg_temp.read(pg_temp.facts(pg_temp.fact(1), pg_temp.fact(2), pg_temp.fact(3)));
insert into seen(step, got) select 'изменена, пропала, новая', pg_temp.read(pg_temp.facts(pg_temp.fact(1), pg_temp.fact(2, '{"amountCents":5}'), pg_temp.fact(4)));
insert into seen(step, got) select 'вернулась', pg_temp.read(pg_temp.facts(pg_temp.fact(1), pg_temp.fact(2, '{"amountCents":5}'), pg_temp.fact(3), pg_temp.fact(4)));
insert into seen(step, got) select 'пусто', pg_temp.read('[]');
insert into seen(step, got) select 'другое заведение', pg_temp.read(pg_temp.facts(pg_temp.fact(1, '{"businessId":2}')));
insert into seen(step, got) select 'чужая дата', pg_temp.read(pg_temp.facts(pg_temp.fact(1, '{"invoiceDate":"2026-10-03"}')));
insert into seen(step, got) select 'лишнее поле', pg_temp.read(pg_temp.facts(pg_temp.fact(1, '{"лишнее":1}')));
insert into seen(step, got) select 'повтор номера', pg_temp.read(pg_temp.facts(pg_temp.fact(1), pg_temp.fact(1)));
insert into seen(step, got) select 'второй проход другой', pg_temp.read(pg_temp.facts(pg_temp.fact(1)), 'second');
insert into seen(step, got) select 'подменены факты', pg_temp.read(pg_temp.facts(pg_temp.fact(1)), 'facts');
insert into seen(step, got) select 'подменена страница',
  pg_temp.read((select jsonb_agg(pg_temp.fact(g)) from generate_series(1, 700) g), 'page');

do $$
declare w record; v uuid := 'dddddddd-0000-0000-0000-000000000001';
begin
  for w in select s.step, s.got, e.want from seen s left join (values
      ('первое чтение', '{"rows": 3, "changed": 0, "created": 3, "version": 1}'),
      ('без изменений', '{"rows": 3, "changed": 0, "created": 0, "version": 1}'),
      ('изменена, пропала, новая', '{"rows": 3, "changed": 2, "created": 1, "version": 2}'),
      ('вернулась', '{"rows": 4, "changed": 1, "created": 0, "version": 3}'),
      ('пусто', 'ОТКАЗ: Пустой источник требует отдельной проверки'),
      ('другое заведение', 'ОТКАЗ: Не подтверждены заведение и даты поставок'),
      ('чужая дата', 'ОТКАЗ: Не подтверждены заведение и даты поставок'),
      ('лишнее поле', 'ОТКАЗ: Некорректные поля накладной'),
      ('повтор номера', 'ОТКАЗ: Повторные ID накладных'),
      ('второй проход другой', 'ОТКАЗ: Два прохода поставок не совпали'),
      ('подменены факты', 'ОТКАЗ: Два полных прохода поставок/оплат не совпали'),
      ('подменена страница', 'ОТКАЗ: Пропущена или изменена страница поставок')) e(step, want) using (step) order by s.n loop
    if w.got is distinct from w.want then raise exception 'FAIL %: ждали «%», получили «%»', w.step, w.want, w.got; end if;
  end loop;
  if (select string_agg(d.qr_id || ' ' || h.revision || ' ' || h.action || ' ' || coalesce(h.before_data->>'amountCents', '-') || '/'
        || coalesce(h.before_data->>'sourceMissing', '-') || ' ' || (h.after_data->>'amountCents') || '/' || coalesce(h.after_data->>'sourceMissing', '-'), '; ' order by d.qr_id, h.revision)
        from private.supply_history h join private.supply_documents d on d.id = h.document_id where d.venue_id = v)
     is distinct from '1 1 created -/- 100001/-; 2 1 created -/- 100002/-; 2 2 updated 100002/false 5/false; 3 1 created -/- 100003/-; '
       || '3 2 missing 100003/- 100003/true; 3 3 returned 100003/true 100003/false; 4 1 created -/- 100004/-' then
    raise exception 'FAIL история накладных';
  end if;
  if (select string_agg(qr_id || ':' || revision || ':' || source_missing, ' ' order by qr_id) from private.supply_documents where venue_id = v)
     is distinct from '1:1:false 2:2:false 3:3:false 4:1:false' then raise exception 'FAIL накладные'; end if;
  if (select count(*) from public.audit_logs where venue_id = v and action_code = 'finance.supply.source_updated' and created_at = now()) <> 3 then
    raise exception 'FAIL журнал: одна запись на каждое изменение источника';
  end if;
end;
$$;

-- Публикация целиком и с одной правкой не должна зависеть от числа накладных: предел запроса — 8 секунд.
do $$
declare t timestamptz; big jsonb; got text; took interval;
begin
  select jsonb_agg(pg_temp.fact(g) order by g) into big from generate_series(1, 4500) g;
  t := clock_timestamp(); got := pg_temp.read(big); took := clock_timestamp() - t;
  if got not like '%"created": 4496%' then raise exception 'FAIL большое чтение: %', got; end if;
  raise notice 'чтение 4 500 накладных со всеми шагами: %', took;
  t := clock_timestamp(); got := pg_temp.read(jsonb_set(big, '{10,amountCents}', '7')); took := clock_timestamp() - t;
  if got is distinct from '{"rows": 4500, "changed": 1, "created": 0, "version": 5}' then raise exception 'FAIL одна правка: %', got; end if;
  raise notice 'то же с одной правкой: %', took;
  raise notice 'supply_publish: OK';
end;
$$;
rollback;
