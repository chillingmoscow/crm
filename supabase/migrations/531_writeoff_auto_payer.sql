-- «Кто платит» за акт списания ставится сам по тому, к чему акт относится (решение владельца
-- 21.12.2026). Октябрь 2026 разнесли руками, и все 61 акт совпали с типом акта: ручной шаг
-- ничего не добавлял, а без него месяц стоял непосчитанным.
--
--   за счёт заведения, личное потребление → не удерживать
--   вся команда                           → вся команда
--   сотрудник                             → этот сотрудник, если он находится однозначно
--   кальянные мастера                     → их подразделение, если оно одно
--   остальное                             → выбирает человек
--
-- Автоматическая пометка лежит в той же writeoff_pool_assignments (`auto`), поэтому журнал,
-- расчёт месяца и главная читают её как обычную. Решение человека сильнее: его строку
-- автоматика не трогает, а когда человек своё решение снимает — возвращается автоматическое.
-- Функции 308, 368 и 526 не пересоздаются: признак ставит триггер таблицы.
--
-- Раньше октября 2026 ничего не ставим: учёт ведётся с него.
-- Без своих begin/commit: применять одной транзакцией (psql -1).

alter table public.writeoff_pool_assignments add column auto boolean not null default false;
comment on column public.writeoff_pool_assignments.auto is
  'Плательщик поставлен по типу акта (531), а не человеком. Ставит триггер writeoff_pool_assignment_origin';

-- Любая запись мимо private.writeoff_auto_apply — решение человека.
create function private.writeoff_pool_assignment_origin() returns trigger
language plpgsql set search_path = public, pg_catalog as $$
begin
  new.auto := coalesce(current_setting('app.writeoff_auto', true), '') = '1';
  return new;
end;
$$;
revoke all on function private.writeoff_pool_assignment_origin() from public, anon, authenticated, service_role;
create trigger writeoff_pool_assignment_origin
  before insert or update on public.writeoff_pool_assignments
  for each row execute function private.writeoff_pool_assignment_origin();

-- Имя без учёта порядка слов, регистра и «ё»: «Иванов Пётр» = «пётр иванов».
create function private.writeoff_name_key(p text) returns text
language sql immutable set search_path = pg_catalog as $$
  select string_agg(w, ' ' order by w)
    from regexp_split_to_table(replace(lower(normalize(coalesce(p, ''), NFKC)), 'ё', 'е'), '\s+') w
   where w <> ''
$$;
revoke all on function private.writeoff_name_key(text) from public, anon, authenticated, service_role;

-- Кто платит по типу акта. Пусто — однозначного ответа нет, выбирает человек.
create function private.writeoff_auto_payer(p_doc public.stock_writeoff_documents)
returns table (pool text, department_id uuid, employee_id uuid)
language plpgsql stable set search_path = public, pg_catalog as $$
declare
  kind text := p_doc.payload->>'kind';
  ids uuid[];
  listed uuid[];
begin
  if kind in ('business', 'personal') then
    return query select 'excluded'::text, null::uuid, null::uuid;
  elsif kind = 'team' then
    return query select 'shared'::text, null::uuid, null::uuid;
  elsif kind = 'employee' then
    -- Сначала по ID Quick Resto; имя — только если по ID никого нет.
    select array_agg(e.id) into ids from public.payroll_employees e
     where e.account_id = p_doc.account_id and e.venue_id = p_doc.venue_id and e.active
       and e.quickresto_id::text = p_doc.payload->>'operatorId';
    if ids is null then
      select array_agg(e.id) into ids from public.payroll_employees e
       where e.account_id = p_doc.account_id and e.venue_id = p_doc.venue_id and e.active
         and private.writeoff_name_key(e.name) = private.writeoff_name_key(p_doc.payload->>'operatorName');
    end if;
    if cardinality(ids) = 1 then
      return query select 'personal'::text, null::uuid, ids[1];
    end if;
  elsif kind = 'masters' then
    -- Подразделения группы «Кальянные мастера» из правил удержаний на дату акта.
    select array_agg(distinct d.value::uuid) into listed
      from (
        select r.config from public.stock_deduction_rules r
         where r.account_id = p_doc.account_id and r.venue_id = p_doc.venue_id and r.valid_from <= p_doc.business_date
         order by r.valid_from desc, r.version desc limit 1
      ) rule
      cross join lateral jsonb_array_elements(case when jsonb_typeof(rule.config->'groups') = 'array' then rule.config->'groups' else '[]'::jsonb end) g
      cross join lateral jsonb_array_elements_text(case when jsonb_typeof(g->'departmentIds') = 'array' then g->'departmentIds' else '[]'::jsonb end) d
     where g->>'id' = 'masters' or private.writeoff_name_key(g->>'name') = private.writeoff_name_key('Кальянные мастера');
    select array_agg(d.id) into ids from public.departments d
     where d.venue_id = p_doc.venue_id and d.archived_at is null
       and case when listed is null
             then private.writeoff_name_key(d.name) = private.writeoff_name_key('Кальянные мастера')
             else d.id = any(listed) end;
    if cardinality(ids) = 1 then
      return query select 'department'::text, ids[1], null::uuid;
    end if;
  end if;
end;
$$;
revoke all on function private.writeoff_auto_payer(public.stock_writeoff_documents) from public, anon, authenticated, service_role;

-- Поставить, обновить или убрать автоматическую пометку акта. Решение человека не трогает.
create function private.writeoff_auto_apply(p_doc public.stock_writeoff_documents) returns void
language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  current_auto boolean;
  payer record;
begin
  if p_doc.business_date < date '2026-10-01' then return; end if;
  select a.auto into current_auto from public.writeoff_pool_assignments a
   where a.account_id = p_doc.account_id and a.venue_id = p_doc.venue_id and a.external_id = p_doc.external_id;
  if current_auto is false then return; end if;

  select * into payer from private.writeoff_auto_payer(p_doc);
  perform set_config('app.writeoff_auto', '1', true);
  if payer.pool is null then
    delete from public.writeoff_pool_assignments a
     where a.account_id = p_doc.account_id and a.venue_id = p_doc.venue_id and a.external_id = p_doc.external_id and a.auto;
  else
    insert into public.writeoff_pool_assignments (account_id, venue_id, external_id, pool, department_id, employee_id, assigned_by)
    values (p_doc.account_id, p_doc.venue_id, p_doc.external_id, payer.pool, payer.department_id, payer.employee_id, null)
    on conflict (account_id, venue_id, external_id) do update set
      pool = excluded.pool, department_id = excluded.department_id, employee_id = excluded.employee_id, updated_at = now()
      -- Человек успел выбрать сам между чтением и записью — его строка остаётся.
      where writeoff_pool_assignments.auto
        and (writeoff_pool_assignments.pool, writeoff_pool_assignments.department_id, writeoff_pool_assignments.employee_id)
            is distinct from (excluded.pool, excluded.department_id, excluded.employee_id);
  end if;
  perform set_config('app.writeoff_auto', '', true);
end;
$$;
revoke all on function private.writeoff_auto_apply(public.stock_writeoff_documents) from public, anon, authenticated, service_role;

-- Акт появился или изменился в зеркале. Плательщика, выбранного при проведении акта из
-- Sheerly, пишет триггер 526 — в любом порядке: его запись считается решением человека.
create function private.stock_writeoff_doc_auto_payer() returns trigger
language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  -- Запись зеркала проходит всегда (как у триггера 526): сбой оставит акт без плательщика,
  -- и его попробуем ещё раз, когда месяц обновится.
  begin
    perform private.writeoff_auto_apply(new);
  exception when others then
    raise warning 'Плательщик по типу акта % не поставлен: %', new.external_id, sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function private.stock_writeoff_doc_auto_payer() from public, anon, authenticated, service_role;
create trigger stock_writeoff_documents_auto_payer
  after insert or update of payload, business_date, missing_at on public.stock_writeoff_documents
  for each row when (new.missing_at is null)
  execute function private.stock_writeoff_doc_auto_payer();

-- Месяц обновлён: акты без плательщика пробуем ещё раз — мог появиться сотрудник или
-- подразделение, которых не было при первом чтении акта.
create function private.stock_writeoff_job_auto_payer() returns trigger
language plpgsql security definer set search_path = public, pg_catalog as $$
declare d public.stock_writeoff_documents;
begin
  for d in
    select w.* from public.stock_writeoff_documents w
     where w.account_id = new.account_id and w.venue_id = new.venue_id and w.missing_at is null
       and w.business_date >= new.month and w.business_date < (new.month + interval '1 month')::date
       and not exists (select 1 from public.writeoff_pool_assignments a
                        where a.account_id = w.account_id and a.venue_id = w.venue_id and a.external_id = w.external_id)
  loop
    begin
      perform private.writeoff_auto_apply(d);
    exception when others then
      raise warning 'Плательщик по типу акта % не поставлен: %', d.external_id, sqlerrm;
    end;
  end loop;
  return null;
end;
$$;
revoke all on function private.stock_writeoff_job_auto_payer() from public, anon, authenticated, service_role;
create trigger stock_writeoff_jobs_auto_payer
  after update of state on public.stock_writeoff_jobs
  for each row when (new.state = 'ready' and old.state is distinct from 'ready')
  execute function private.stock_writeoff_job_auto_payer();

-- Человек снял своё решение — снова действует тип акта. Удаление самой автоматикой пропускаем.
-- При удалении заведения каскадом самого заведения уже нет, и возвращать нечего.
create function private.writeoff_pool_assignment_released() returns trigger
language plpgsql security definer set search_path = public, pg_catalog as $$
declare d public.stock_writeoff_documents;
begin
  if coalesce(current_setting('app.writeoff_auto', true), '') = '1'
     or not exists (select 1 from public.venues v where v.id = old.venue_id) then return null; end if;
  select * into d from public.stock_writeoff_documents w
   where w.account_id = old.account_id and w.venue_id = old.venue_id and w.external_id = old.external_id and w.missing_at is null;
  if found then perform private.writeoff_auto_apply(d); end if;
  return null;
end;
$$;
revoke all on function private.writeoff_pool_assignment_released() from public, anon, authenticated, service_role;
create trigger writeoff_pool_assignment_released
  after delete on public.writeoff_pool_assignments
  for each row
  execute function private.writeoff_pool_assignment_released();

-- Уже загруженные акты с октября 2026, у которых плательщик не выбран.
do $$
declare d public.stock_writeoff_documents;
begin
  for d in
    select w.* from public.stock_writeoff_documents w
     where w.missing_at is null and w.business_date >= date '2026-10-01'
       and not exists (select 1 from public.writeoff_pool_assignments a
                        where a.account_id = w.account_id and a.venue_id = w.venue_id and a.external_id = w.external_id)
  loop
    perform private.writeoff_auto_apply(d);
  end loop;
end $$;

-- REVOKE от роли-не-владельца молча ничего не меняет: проверяем итог.
do $$
declare f text;
begin
  foreach f in array array[
    'private.writeoff_auto_payer(public.stock_writeoff_documents)',
    'private.writeoff_auto_apply(public.stock_writeoff_documents)',
    'private.stock_writeoff_doc_auto_payer()', 'private.stock_writeoff_job_auto_payer()',
    'private.writeoff_pool_assignment_released()'] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
      raise exception 'Права на % не отозваны — применяйте от supabase_admin', f;
    end if;
  end loop;
end $$;
