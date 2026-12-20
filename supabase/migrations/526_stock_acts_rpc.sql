-- Акты списания и приготовления из Sheerly: команды базы (заход I, задача 2).
-- Дизайн: docs/superpowers/specs/2026-12-19-stock-acts-design.md. Таблицы и права — 525.
--
--  * stock_act_save — создание и правка акта с ключом запроса (повтор не создаёт второй акт);
--  * stock_act_delete / stock_act_reject — удаление (автор до проведения или ответственный) и
--    отклонение (ответственный, с причиной);
--  * stock_act_set_payer — «кто платит»: хранится в акте и применяется к разнесению
--    writeoff_pool_assignments, как только акт Quick Resto появляется в зеркале «Списаний»
--    (триггер на stock_writeoff_documents) или сразу, если он уже там;
--  * stock_act_mark_posting / stock_act_mark_posted / stock_act_mark_unposted — статусы проведения;
--  * stock_acts_pending — плашка «Не проведено актов»;
--  * stock_act_record_send — итог отправки в Quick Resto, только для сервера.
--
-- Журнал — прямой insert в audit_logs из SECURITY DEFINER-функций (аккаунт и заведение — из
-- акта: у отправки и триггера зеркала нет пользовательской сессии), одна строка на команду.
-- Рабочая дата — private.crm_venue_today (431: пояс и начало рабочего дня заведения).
--
-- public.set_writeoff_pool (368) не пересоздаётся: запись разнесения для актов — отдельный
-- private.writeoff_pool_write с тем же upsert, проверка плательщика — private.writeoff_pool_check
-- с теми же правилами и текстами, что 368.
--
-- Прод: применять от владельца функций (supabase_admin), без `psql -1`: у миграции свои begin/commit.
begin;

-- 1. Плательщик применяется к каждому документу Quick Resto отдельно: акт может уйти
-- несколькими документами (склад × причина), и в зеркало они попадают в разное время.
alter table public.stock_act_qr_docs add column payer_applied_at timestamptz;
comment on column public.stock_act_qr_docs.payer_applied_at is
  'Когда плательщик акта записан в writeoff_pool_assignments для этого документа. Сброс — при смене плательщика.';

-- Ревизия акта, которую последней успешно записали в Quick Resto (null — ещё ни разу).
-- Непроведённый акт нужно досинхронизировать, если
-- status in ('pending','send_failed','send_unknown') and (qr_synced_revision is null or qr_synced_revision < revision):
-- правка меняет revision, а неудачная синхронизация правки не должна теряться при досылке.
alter table public.stock_acts add column qr_synced_revision integer;
comment on column public.stock_acts.qr_synced_revision is
  'Ревизия акта, записанная в Quick Resto последней успешной отправкой (stock_act_record_send со статусом pending).';

-- 2. Ключи запросов: повтор создания или правки после потерянного ответа узнаётся по ключу.
create table private.stock_act_requests (
  id uuid primary key,
  account_id uuid not null,
  venue_id uuid not null,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null check (action in ('create', 'update')),
  act_id uuid not null,
  input_hash text not null,
  created_at timestamptz not null default now(),
  foreign key (account_id, venue_id) references public.venues(account_id, id) on delete cascade,
  foreign key (account_id, act_id) references public.stock_acts(account_id, id) on delete cascade
);
create index stock_act_requests_scope on private.stock_act_requests (account_id, venue_id);
create index stock_act_requests_act on private.stock_act_requests (account_id, act_id);
create index stock_act_requests_actor on private.stock_act_requests (actor_id);
alter table private.stock_act_requests enable row level security;
revoke all on private.stock_act_requests from public, anon, authenticated, service_role;

-- 3. Помощники (только для функций ниже).

-- Журнал актов: одна строка на команду.
create function private.stock_act_audit(p_act public.stock_acts, p_code text, p_actor uuid, p_details jsonb)
returns void language sql set search_path = public, pg_catalog as $$
  insert into public.audit_logs (account_id, legal_entity_id, venue_id, user_id, action_code, entity_type, entity_id, details)
  select p_act.account_id, ven.default_legal_entity_id, p_act.venue_id, p_actor, p_code, 'stock_act', p_act.id,
         jsonb_build_object('kind', p_act.kind) || coalesce(p_details, '{}'::jsonb)
    from public.venues ven where ven.id = p_act.venue_id
$$;

-- Склад строки: правило ближайшей группы позиции (с родительскими), иначе склад по умолчанию.
create function private.stock_act_store(p_account uuid, p_venue uuid, p_group uuid)
returns bigint language sql stable set search_path = public, pg_catalog as $$
  with recursive chain(id, depth) as (
    select p_group, 0 where p_group is not null
    union all
    select g.parent_group_id, c.depth + 1
      from chain c join public.ingredient_groups g on g.account_id = p_account and g.id = c.id
     where g.parent_group_id is not null and c.depth < 20
  )
  select coalesce(
    (select (e->>'storeExternalId')::bigint
       from chain c
       join public.stock_store_rules r on r.account_id = p_account and r.venue_id = p_venue
      cross join lateral jsonb_array_elements(r.category_rules) e
      where e->>'groupId' = c.id::text and jsonb_typeof(e->'storeExternalId') = 'number'
      order by c.depth limit 1),
    (select r.default_store_external_id from public.stock_store_rules r
      where r.account_id = p_account and r.venue_id = p_venue))
$$;

-- Акт активного заведения для команды; строка заблокирована. Без stock.post_acts —
-- только свой акт и только с правом оформлять; чужой выглядит как несуществующий.
create function private.stock_act_for_command(p_act uuid, p_need_post boolean)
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
  if not found or not (can_post or (coalesce(r.created_by = u, false) and public.has_permission('stock.create_acts'))) then
    raise exception 'Акт не найден';
  end if;
  return r;
end;
$$;

-- Акт ещё можно менять (правка, удаление, отклонение).
create function private.stock_act_assert_open(p_status text)
returns void language plpgsql immutable set search_path = public, pg_catalog as $$
begin
  if p_status = 'posted' then raise exception 'Акт уже проведён';
  elsif p_status = 'posting' then raise exception 'Акт проводится — дождитесь окончания и обновите карточку';
  elsif p_status = 'rejected' then raise exception 'Акт отклонён';
  elsif p_status = 'deleted' then raise exception 'Акт удалён';
  end if;
end;
$$;

-- Плательщик: те же правила и тексты, что у set_writeoff_pool (368).
create function private.writeoff_pool_check(p_account uuid, p_venue uuid, p_pool text, p_key uuid,
  out department uuid, out employee uuid)
language plpgsql stable set search_path = public, pg_catalog as $$
begin
  if p_pool is not null and p_pool not in ('shared', 'department', 'personal', 'excluded') then
    raise exception 'Проверьте плательщика';
  end if;
  if p_pool in ('shared', 'excluded') and p_key is not null then
    raise exception 'Для этого варианта сотрудник и подразделение не указываются';
  elsif p_pool = 'department' then
    if p_key is null or not exists (
      select 1 from public.departments d where d.id = p_key and d.venue_id = p_venue and d.archived_at is null
    ) then
      raise exception 'Подразделение не найдено в этом заведении';
    end if;
    department := p_key;
  elsif p_pool = 'personal' then
    if p_key is null or not exists (
      select 1 from public.payroll_employees e where e.id = p_key and e.account_id = p_account and e.venue_id = p_venue
    ) then
      raise exception 'Сотрудник не найден в этом заведении';
    end if;
    employee := p_key;
  elsif p_pool is null and p_key is not null then
    raise exception 'Не указан плательщик';
  end if;
end;
$$;

-- Запись разнесения одного акта Quick Resto — тот же upsert, что в set_writeoff_pool (368).
create function private.writeoff_pool_write(p_account uuid, p_venue uuid, p_ext bigint, p_pool text,
  p_department uuid, p_employee uuid, p_actor uuid)
returns void language plpgsql set search_path = public, pg_catalog as $$
begin
  if p_pool is null then
    delete from public.writeoff_pool_assignments
     where account_id = p_account and venue_id = p_venue and external_id = p_ext;
  else
    insert into public.writeoff_pool_assignments
      (account_id, venue_id, external_id, pool, department_id, employee_id, assigned_by)
    values (p_account, p_venue, p_ext, p_pool, p_department, p_employee, p_actor)
    on conflict (account_id, venue_id, external_id) do update set
      pool = excluded.pool,
      department_id = excluded.department_id,
      employee_id = excluded.employee_id,
      assigned_by = excluded.assigned_by,
      updated_at = now();
  end if;
end;
$$;

-- Применить плательщика акта к его документам, которые уже есть в зеркале и ещё без него
-- (p_only — только этот документ). Акт должен быть заблокирован вызывающим.
create function private.stock_act_payer_apply(p_act uuid, p_actor uuid, p_only bigint)
returns void language plpgsql set search_path = public, pg_catalog as $$
declare
  r public.stock_acts;
  q public.stock_act_qr_docs;
begin
  select * into r from public.stock_acts where id = p_act;
  if not found or r.payer_pool is null or r.kind <> 'writeoff' or r.status in ('rejected', 'deleted') then
    return;
  end if;
  for q in
    select d.* from public.stock_act_qr_docs d
     where d.account_id = r.account_id and d.act_id = r.id and not d.deleted
       and d.qr_external_id is not null and d.payer_applied_at is null
       and (p_only is null or d.qr_external_id = p_only)
       and exists (select 1 from public.stock_writeoff_documents w
                    where w.account_id = r.account_id and w.venue_id = r.venue_id and w.external_id = d.qr_external_id)
     order by d.qr_external_id
  loop
    perform private.writeoff_pool_write(r.account_id, r.venue_id, q.qr_external_id, r.payer_pool,
      case when r.payer_pool = 'department' then r.payer_key end,
      case when r.payer_pool = 'personal' then r.payer_key end,
      p_actor);
    update public.stock_act_qr_docs set payer_applied_at = now() where id = q.id;
  end loop;
  if exists (select 1 from public.stock_act_qr_docs d where d.account_id = r.account_id and d.act_id = r.id and not d.deleted)
     and not exists (select 1 from public.stock_act_qr_docs d
                      where d.account_id = r.account_id and d.act_id = r.id and not d.deleted
                        and (d.qr_external_id is null or d.payer_applied_at is null)) then
    update public.stock_acts set payer_applied_at = coalesce(payer_applied_at, now()) where id = r.id;
  end if;
end;
$$;

-- 4. Сервисные: плательщик по появившемуся в зеркале акту и итог отправки в Quick Resto.

-- Акт Quick Resto появился (или обновился) в зеркале: если у связанного акта Sheerly задан
-- плательщик и он ещё не применён к этому документу — записать разнесение от имени
-- проводившего. Сбой (сотрудник или подразделение пропали) не роняет синхронизацию журнала.
create function private.stock_act_apply_payer(p_account uuid, p_venue uuid, p_qr_external_id bigint)
returns void language plpgsql set search_path = public, pg_catalog as $$
declare r public.stock_acts;
begin
  for r in
    select a.* from public.stock_act_qr_docs q
      join public.stock_acts a on a.account_id = q.account_id and a.id = q.act_id
     where q.account_id = p_account and q.qr_external_id = p_qr_external_id and not q.deleted and q.payer_applied_at is null
       and a.venue_id = p_venue and a.payer_pool is not null and a.payer_applied_at is null
       and a.kind = 'writeoff' and a.status not in ('rejected', 'deleted')
     for update of a
  loop
    begin
      perform private.stock_act_payer_apply(r.id, r.posted_by, p_qr_external_id);
    exception when others then
      raise warning 'Плательщик акта % не применён к документу %: %', r.id, p_qr_external_id, sqlerrm;
    end;
  end loop;
end;
$$;

create function private.stock_writeoff_doc_apply_payer()
returns trigger language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  -- Запись зеркала проходит всегда: любой сбой (ожидание блокировки, взаимная блокировка)
  -- оставляет плательщика неприменённым, а не роняет синхронизацию журнала «Списаний».
  begin
    perform private.stock_act_apply_payer(new.account_id, new.venue_id, new.external_id);
  exception when others then
    raise warning 'Плательщик для документа % не применён: %', new.external_id, sqlerrm;
  end;
  return null;
end;
$$;
create trigger stock_writeoff_documents_apply_payer
  after insert or update of version on public.stock_writeoff_documents
  for each row when (new.missing_at is null)
  execute function private.stock_writeoff_doc_apply_payer();

-- Итог отправки акта в Quick Resto. p_docs: [{storeExternalId, reasonExternalId, qrExternalId,
-- qrNumber, processed, deleted}] — документы по паре «склад, причина»; известное не стирается.
-- Документы пишутся всегда (даже если акт тем временем удалили — их нужно удалить и в Quick
-- Resto), статус — только пока акт не проводится, не проведён, не отклонён и не удалён.
-- p_revision — ревизия акта, которую отправка записала; при успехе (pending) она запоминается
-- в qr_synced_revision (только вперёд), при сбое — нет.
create function private.stock_act_record_send(p_act uuid, p_docs jsonb, p_status text, p_error text, p_revision integer)
returns void language plpgsql set search_path = public, pg_catalog as $$
declare
  r public.stock_acts;
  d jsonb;
  st bigint; rs bigint; ext bigint; num text; prc boolean; del boolean;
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
       or (d - array['storeExternalId', 'reasonExternalId', 'qrExternalId', 'qrNumber', 'processed', 'deleted']) <> '{}'::jsonb
       or jsonb_typeof(d->'storeExternalId') is distinct from 'number' or (d->>'storeExternalId') !~ '^[1-9][0-9]{0,17}$'
       or coalesce(jsonb_typeof(d->'reasonExternalId'), 'null') not in ('number', 'null')
       or (jsonb_typeof(d->'reasonExternalId') = 'number' and (d->>'reasonExternalId') !~ '^[1-9][0-9]{0,17}$')
       or coalesce(jsonb_typeof(d->'qrExternalId'), 'null') not in ('number', 'null')
       or (jsonb_typeof(d->'qrExternalId') = 'number' and (d->>'qrExternalId') !~ '^[1-9][0-9]{0,17}$')
       or coalesce(jsonb_typeof(d->'qrNumber'), 'null') not in ('string', 'null')
       or char_length(coalesce(d->>'qrNumber', '')) > 100
       or coalesce(jsonb_typeof(d->'processed'), 'null') not in ('boolean', 'null')
       or coalesce(jsonb_typeof(d->'deleted'), 'null') not in ('boolean', 'null') then
      raise exception 'Проверьте документы Quick Resto';
    end if;
    st := (d->>'storeExternalId')::bigint;
    rs := (d->>'reasonExternalId')::bigint;
    ext := (d->>'qrExternalId')::bigint;
    num := d->>'qrNumber';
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
         and (ext is null or q.qr_external_id is null)
       order by q.qr_external_id nulls first limit 1;
    end if;
    if qid is null then
      insert into public.stock_act_qr_docs
        (account_id, act_id, store_external_id, reason_external_id, qr_external_id, qr_number, processed, deleted, synced_at)
      values (r.account_id, r.id, st, rs, ext, num, coalesce(prc, false), coalesce(del, false), now());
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

-- Вызов с сервера (admin-клиент): схема private через PostgREST не открыта.
create function public.stock_act_record_send(p_act uuid, p_docs jsonb, p_status text, p_error text, p_revision integer)
returns void language sql security definer set search_path = public, pg_catalog as $$
  select private.stock_act_record_send(p_act, p_docs, p_status, p_error, p_revision)
$$;

-- 5. Команды пользователя.

-- Создание (p_act null) или правка акта. Строки: [{productId, quantity, reasonExternalId,
-- myFault, photoFileIds[]}]. Снимки названия и единицы и склад строки — из базы.
-- Ответ: {id, revision, status, repeated}.
create function public.stock_act_save(p_venue uuid, p_act uuid, p_revision integer, p_request_key uuid,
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
  -- Заход I: приготовление в Quick Resto ещё не отправляется. Проверки приготовления ниже
  -- остаются для захода II (вид в таблице — тоже).
  if p_kind = 'cooking' then
    raise exception 'Приготовление появится позже';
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

-- Удаление до проведения (автор — свой, ответственный — любой). Возвращает номера документов
-- Quick Resto, которые нужно удалить и там. Повтор по удалённому акту — тот же список.
create function public.stock_act_delete(p_act uuid, p_revision integer)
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
  if r.revision is distinct from p_revision then
    raise exception 'Акт изменили — обновите карточку и проверьте';
  end if;
  update public.stock_acts set status = 'deleted', revision = revision + 1, updated_at = now()
   where id = r.id returning * into r;
  perform private.stock_act_audit(r, 'stock.acts.deleted', u, jsonb_build_object('qrExternalIds', to_jsonb(ids)));
  return ids;
end;
$$;

-- Отклонение ответственным, с причиной (её видит автор).
create function public.stock_act_reject(p_act uuid, p_revision integer, p_reason text)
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
  if r.revision is distinct from p_revision then
    raise exception 'Акт изменили — обновите карточку и проверьте';
  end if;
  update public.stock_acts set status = 'rejected', rejected_by = u, rejected_at = now(), reject_reason = why,
         revision = revision + 1, updated_at = now()
   where id = r.id returning * into r;
  perform private.stock_act_audit(r, 'stock.acts.rejected', u, jsonb_build_object('reason', why));
end;
$$;

-- «Кто платит» (только списание): право разносить (право проводить и заблокированный акт —
-- у вызывающего). Если документы акта уже в зеркале «Списаний» — разнесение записывается
-- сразу, иначе — триггером при появлении.
create function private.stock_act_payer_set(r public.stock_acts, p_pool text, p_key uuid, u uuid)
returns void language plpgsql set search_path = public, pg_catalog as $$
declare
  dep uuid;
  emp uuid;
  q public.stock_act_qr_docs;
begin
  if not public.has_permission('inventory.assign_writeoff_pool') then
    raise exception 'Нет доступа к разнесению списаний';
  end if;
  if r.kind <> 'writeoff' then
    raise exception 'Плательщик выбирается только у списания';
  end if;
  if r.status in ('rejected', 'deleted') then
    perform private.stock_act_assert_open(r.status);
  end if;
  select c.department, c.employee into dep, emp from private.writeoff_pool_check(r.account_id, r.venue_id, p_pool, p_key) c;

  if r.payer_pool is not distinct from p_pool and r.payer_key is not distinct from p_key then
    perform private.stock_act_payer_apply(r.id, u, null);
    return;
  end if;

  -- Снятие плательщика снимает и уже записанное разнесение документов акта.
  if p_pool is null then
    for q in select * from public.stock_act_qr_docs
              where account_id = r.account_id and act_id = r.id and payer_applied_at is not null and qr_external_id is not null
    loop
      perform private.writeoff_pool_write(r.account_id, r.venue_id, q.qr_external_id, null, null, null, u);
    end loop;
  end if;
  update public.stock_act_qr_docs set payer_applied_at = null where account_id = r.account_id and act_id = r.id;
  update public.stock_acts set payer_pool = p_pool, payer_key = p_key, payer_applied_at = null, updated_at = now()
   where id = r.id;
  perform private.stock_act_payer_apply(r.id, u, null);

  perform private.stock_act_audit(r, 'stock.acts.payer_set', u, jsonb_build_object(
    'before', private.writeoff_pool_audit_label(r.payer_pool,
      case when r.payer_pool = 'department' then r.payer_key end,
      case when r.payer_pool = 'personal' then r.payer_key end),
    'after', private.writeoff_pool_audit_label(p_pool, dep, emp)));
end;
$$;

-- «Кто платит» без проведения (право проводить и право разносить).
create function public.stock_act_set_payer(p_act uuid, p_pool text, p_key uuid)
returns void language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  r public.stock_acts;
begin
  r := private.stock_act_for_command(p_act, true);
  perform private.stock_act_payer_set(r, p_pool, p_key, u);
end;
$$;

-- Начало проведения: акт отправлен целиком, правка закрыта. Повтор по акту в проведении
-- (частичный сбой Quick Resto) отдаёт те же документы. Ответ — то, что нужно серверу для
-- проведения в Quick Resto.
-- p_pool/p_key — «кто платит», выбранный при проведении (null — не менять). Записывается
-- только после всех проверок проведения и в той же транзакции: отказ в проведении (ревизия,
-- неотправленная правка) плательщика не меняет.
create function public.stock_act_mark_posting(p_act uuid, p_revision integer, p_pool text default null, p_key uuid default null)
returns jsonb language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  r public.stock_acts;
begin
  r := private.stock_act_for_command(p_act, true);
  if r.status <> 'posting' then
    perform private.stock_act_assert_open(r.status);
    if r.status <> 'pending'
       or not exists (select 1 from public.stock_act_qr_docs q
                       where q.account_id = r.account_id and q.act_id = r.id and not q.deleted)
       or exists (select 1 from public.stock_act_qr_docs q
                   where q.account_id = r.account_id and q.act_id = r.id and not q.deleted and q.qr_external_id is null) then
      raise exception 'Акт ещё не отправлен в Quick Resto — дождитесь отправки';
    end if;
    -- Правка, не дошедшая до черновика Quick Resto, провела бы старое содержимое.
    if r.qr_synced_revision is null or r.qr_synced_revision < r.revision then
      raise exception 'Правка ещё не дошла до Quick Resto — подождите минуту и попробуйте снова';
    end if;
  end if;
  if r.revision is distinct from p_revision then
    raise exception 'Акт изменили — обновите карточку и проверьте';
  end if;
  if r.status <> 'posting' then
    -- Смена статуса содержимое не меняет: отметка синхронизации идёт вместе с ревизией.
    update public.stock_acts set status = 'posting', posted_by = u, revision = revision + 1,
           qr_synced_revision = case when qr_synced_revision = revision then revision + 1 else qr_synced_revision end, updated_at = now()
     where id = r.id returning * into r;
  end if;
  if p_pool is not null then
    perform private.stock_act_payer_set(r, p_pool, p_key, u);
    select * into r from public.stock_acts where id = r.id;
  elsif p_key is not null then
    raise exception 'Проверьте плательщика';
  end if;
  return jsonb_build_object(
    'id', r.id, 'revision', r.revision, 'kind', r.kind, 'createdBy', r.created_by,
    'payerPool', r.payer_pool, 'payerKey', r.payer_key,
    'docs', coalesce((select jsonb_agg(jsonb_build_object(
        'id', q.id, 'qrExternalId', q.qr_external_id, 'qrNumber', q.qr_number,
        'storeExternalId', q.store_external_id, 'reasonExternalId', q.reason_external_id,
        'processed', q.processed) order by q.qr_external_id)
      from public.stock_act_qr_docs q where q.account_id = r.account_id and q.act_id = r.id and not q.deleted), '[]'::jsonb));
end;
$$;

-- Все документы акта проведены в Quick Resto. Повтор по проведённому — без изменений.
create function public.stock_act_mark_posted(p_act uuid)
returns void language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  r public.stock_acts;
begin
  r := private.stock_act_for_command(p_act, true);
  if r.status = 'posted' then
    return;
  end if;
  if r.status <> 'posting' then
    raise exception 'Акт не в проведении — обновите карточку';
  end if;
  update public.stock_act_qr_docs set processed = true where account_id = r.account_id and act_id = r.id and not deleted;
  update public.stock_acts set status = 'posted', posted_by = u, posted_at = now(), last_error = null,
         revision = revision + 1, qr_synced_revision = case when qr_synced_revision = revision then revision + 1 else qr_synced_revision end, updated_at = now()
   where id = r.id returning * into r;
  perform private.stock_act_audit(r, 'stock.acts.posted', u, jsonb_build_object(
    'qrExternalIds', coalesce((select jsonb_agg(q.qr_external_id order by q.qr_external_id) from public.stock_act_qr_docs q
                                where q.account_id = r.account_id and q.act_id = r.id and not q.deleted), '[]'::jsonb),
    'payer', private.writeoff_pool_audit_label(r.payer_pool,
      case when r.payer_pool = 'department' then r.payer_key end,
      case when r.payer_pool = 'personal' then r.payer_key end)));
end;
$$;

-- Проведение отменено в Quick Resto (или прервано): акт снова ждёт проведения и правится.
create function public.stock_act_mark_unposted(p_act uuid)
returns void language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  r public.stock_acts;
  was text;
begin
  r := private.stock_act_for_command(p_act, true);
  if r.status = 'pending' then
    return;
  end if;
  if r.status not in ('posted', 'posting') then
    raise exception 'Акт не проведён — обновите карточку';
  end if;
  was := r.status;
  update public.stock_act_qr_docs set processed = false where account_id = r.account_id and act_id = r.id and not deleted;
  update public.stock_acts set status = 'pending', posted_by = null, posted_at = null, last_error = null,
         revision = revision + 1, qr_synced_revision = case when qr_synced_revision = revision then revision + 1 else qr_synced_revision end, updated_at = now()
   where id = r.id returning * into r;
  perform private.stock_act_audit(r, 'stock.acts.unposted', u, jsonb_build_object('from', was));
end;
$$;

-- Плашка «Не проведено актов»: акты Sheerly, которые ждут проведения или не отправлены
-- (в том числе saved — отправку ещё не записали, такой акт не должен прятаться) и
-- застрявшие в проведении (posting: частичный сбой Quick Resto — проведение не закончено).
create function public.stock_acts_pending(p_venue uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  a uuid := public.get_active_account_id();
  v uuid := public.get_active_venue_id();
  n integer;
  oldest timestamptz;
begin
  if (select auth.uid()) is null or a is null or v is null or p_venue is distinct from v then
    raise exception 'Заведение изменилось. Обновите страницу';
  end if;
  if not public.has_permission('stock.post_acts') then
    raise exception 'Нет права проводить акты';
  end if;
  select count(*), min(occurred_at) into n, oldest
    from public.stock_acts
   where account_id = a and venue_id = v
     and status in ('saved', 'pending', 'posting', 'send_failed', 'send_unknown') and kind in ('writeoff', 'cooking');
  return jsonb_build_object('count', n, 'oldestAt', oldest);
end;
$$;

-- Настройки заведения для актов: склад по умолчанию, «категория каталога → склад» и причины
-- Quick Resto (видимость в форме, обязательность фото). Только org.manage_venues этого заведения.
-- p_category_rules: [{"groupId": uuid, "storeExternalId": number}] — тот же вид читает stock_act_store.
-- p_reasons: [{"externalId": number, "hidden": bool, "photoRequired": bool}]; причины вне списка не меняются.
create function public.stock_acts_settings_save(p_venue uuid, p_default_store bigint, p_category_rules jsonb, p_reasons jsonb)
returns void language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  u uuid := (select auth.uid());
  acc uuid;
  ent uuid;
  e jsonb;
  g uuid;
  st bigint;
  seen uuid[] := '{}';
  rules jsonb := '[]'::jsonb;
  ext bigint;
  before_state jsonb;
  after_state jsonb;
  had_visible boolean;
begin
  if u is null or p_venue is null then
    raise exception 'Не авторизован';
  end if;
  select ven.account_id, ven.default_legal_entity_id into acc, ent from public.venues ven where ven.id = p_venue;
  if acc is null or not public.has_venue_permission(p_venue, 'org.manage_venues') then
    raise exception 'Нет права менять настройки заведения';
  end if;
  if p_category_rules is null or jsonb_typeof(p_category_rules) <> 'array' then
    raise exception 'Правила складов заданы неверно';
  end if;
  if p_reasons is null or jsonb_typeof(p_reasons) <> 'array' then
    raise exception 'Причины заданы неверно';
  end if;

  if p_default_store is not null and not exists (
    select 1 from public.stores s
     where s.account_id = acc and s.local_venue_id = p_venue and s.archived_at is null and s.external_id = p_default_store::text
  ) then
    raise exception 'Склад по умолчанию не относится к этому заведению';
  end if;

  for e in select * from jsonb_array_elements(p_category_rules) loop
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'storeExternalId') <> 'number'
       or e->>'groupId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Правило склада задано неверно';
    end if;
    g := (e->>'groupId')::uuid;
    st := (e->>'storeExternalId')::bigint;
    if g = any(seen) then
      raise exception 'Для одной категории задано два склада';
    end if;
    seen := seen || g;
    if not exists (select 1 from public.ingredient_groups x where x.account_id = acc and x.id = g) then
      raise exception 'Категория не найдена в каталоге';
    end if;
    if not exists (
      select 1 from public.stores s
       where s.account_id = acc and s.local_venue_id = p_venue and s.archived_at is null and s.external_id = st::text
    ) then
      raise exception 'Склад категории не относится к этому заведению';
    end if;
    rules := rules || jsonb_build_array(jsonb_build_object('groupId', g, 'storeExternalId', st));
  end loop;

  for e in select * from jsonb_array_elements(p_reasons) loop
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'externalId') <> 'number'
       or jsonb_typeof(e->'hidden') <> 'boolean' or jsonb_typeof(e->'photoRequired') <> 'boolean' then
      raise exception 'Причина задана неверно';
    end if;
    if not exists (
      select 1 from public.stock_discard_reasons r
       where r.venue_id = p_venue and r.account_id = acc and r.external_id = (e->>'externalId')::bigint
    ) then
      raise exception 'Причина не относится к этому заведению';
    end if;
  end loop;

  select jsonb_build_object(
           'defaultStore', (select r.default_store_external_id from public.stock_store_rules r where r.venue_id = p_venue),
           'categoryRules', coalesce((select r.category_rules from public.stock_store_rules r where r.venue_id = p_venue), '[]'::jsonb),
           'reasons', coalesce((select jsonb_agg(jsonb_build_object('externalId', x.external_id, 'hidden', x.hidden, 'photoRequired', x.photo_required) order by x.external_id)
                                  from public.stock_discard_reasons x where x.venue_id = p_venue and x.account_id = acc), '[]'::jsonb))
    into before_state;

  select exists (select 1 from public.stock_discard_reasons x
                  where x.venue_id = p_venue and x.account_id = acc and x.withdraw and not x.deleted and not x.hidden)
    into had_visible;

  insert into public.stock_store_rules (account_id, venue_id, default_store_external_id, category_rules)
    values (acc, p_venue, p_default_store, rules)
  on conflict (venue_id) do update
    set default_store_external_id = excluded.default_store_external_id, category_rules = excluded.category_rules;

  for e in select * from jsonb_array_elements(p_reasons) loop
    ext := (e->>'externalId')::bigint;
    update public.stock_discard_reasons r
       set hidden = (e->>'hidden')::boolean, photo_required = (e->>'photoRequired')::boolean
     where r.venue_id = p_venue and r.account_id = acc and r.external_id = ext;
  end loop;

  -- Форма без причин не даёт оформить акт: нельзя скрыть последнюю видимую причину.
  -- Если видимых причин не было и до сохранения (синхронизация не шла) — не мешаем.
  if had_visible and not exists (
    select 1 from public.stock_discard_reasons x
     where x.venue_id = p_venue and x.account_id = acc and x.withdraw and not x.deleted and not x.hidden
  ) then
    raise exception 'Оставьте в форме хотя бы одну причину списания';
  end if;

  select jsonb_build_object(
           'defaultStore', p_default_store,
           'categoryRules', rules,
           'reasons', coalesce((select jsonb_agg(jsonb_build_object('externalId', x.external_id, 'hidden', x.hidden, 'photoRequired', x.photo_required) order by x.external_id)
                                  from public.stock_discard_reasons x where x.venue_id = p_venue and x.account_id = acc), '[]'::jsonb))
    into after_state;

  if before_state is distinct from after_state then
    insert into public.audit_logs (account_id, legal_entity_id, venue_id, user_id, action_code, entity_type, entity_id, details)
    values (acc, ent, p_venue, u, 'stock.acts.settings_saved', 'venue', p_venue,
            jsonb_build_object('before', before_state, 'after', after_state));
  end if;
end;
$$;

-- 6. Права. Supabase выдаёт anon/authenticated/service_role права на новые функции явно —
-- снимаем поимённо.
revoke all on function private.stock_act_audit(public.stock_acts, text, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function private.stock_act_store(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.stock_act_for_command(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function private.stock_act_assert_open(text) from public, anon, authenticated, service_role;
revoke all on function private.writeoff_pool_check(uuid, uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function private.writeoff_pool_write(uuid, uuid, bigint, text, uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.stock_act_payer_apply(uuid, uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function private.stock_act_payer_set(public.stock_acts, text, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.stock_act_apply_payer(uuid, uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function private.stock_writeoff_doc_apply_payer() from public, anon, authenticated, service_role;
revoke all on function private.stock_act_record_send(uuid, jsonb, text, text, integer) from public, anon, authenticated, service_role;

revoke all on function public.stock_act_record_send(uuid, jsonb, text, text, integer) from public, anon, authenticated;
grant execute on function public.stock_act_record_send(uuid, jsonb, text, text, integer) to service_role;

revoke all on function public.stock_act_save(uuid, uuid, integer, uuid, text, text, jsonb) from public, anon;
revoke all on function public.stock_act_delete(uuid, integer) from public, anon;
revoke all on function public.stock_act_reject(uuid, integer, text) from public, anon;
revoke all on function public.stock_act_set_payer(uuid, text, uuid) from public, anon;
revoke all on function public.stock_act_mark_posting(uuid, integer, text, uuid) from public, anon;
revoke all on function public.stock_act_mark_posted(uuid) from public, anon;
revoke all on function public.stock_act_mark_unposted(uuid) from public, anon;
revoke all on function public.stock_acts_pending(uuid) from public, anon;
revoke all on function public.stock_acts_settings_save(uuid, bigint, jsonb, jsonb) from public, anon;
grant execute on function public.stock_act_save(uuid, uuid, integer, uuid, text, text, jsonb) to authenticated;
grant execute on function public.stock_act_delete(uuid, integer) to authenticated;
grant execute on function public.stock_act_reject(uuid, integer, text) to authenticated;
grant execute on function public.stock_act_set_payer(uuid, text, uuid) to authenticated;
grant execute on function public.stock_act_mark_posting(uuid, integer, text, uuid) to authenticated;
grant execute on function public.stock_act_mark_posted(uuid) to authenticated;
grant execute on function public.stock_act_mark_unposted(uuid) to authenticated;
grant execute on function public.stock_acts_pending(uuid) to authenticated;
grant execute on function public.stock_acts_settings_save(uuid, bigint, jsonb, jsonb) to authenticated;

-- 7. Проверка: REVOKE/GRANT от не-владельца молча ничего не меняют.
do $$
declare f text;
begin
  foreach f in array array[
    'private.stock_act_audit(public.stock_acts,text,uuid,jsonb)',
    'private.stock_act_store(uuid,uuid,uuid)',
    'private.stock_act_for_command(uuid,boolean)',
    'private.stock_act_assert_open(text)',
    'private.writeoff_pool_check(uuid,uuid,text,uuid)',
    'private.writeoff_pool_write(uuid,uuid,bigint,text,uuid,uuid,uuid)',
    'private.stock_act_payer_apply(uuid,uuid,bigint)',
    'private.stock_act_payer_set(public.stock_acts,text,uuid,uuid)',
    'private.stock_act_apply_payer(uuid,uuid,bigint)',
    'private.stock_writeoff_doc_apply_payer()',
    'private.stock_act_record_send(uuid,jsonb,text,text,integer)'
  ] loop
    if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
       or has_function_privilege('service_role', f, 'execute') then
      raise exception 'Служебная функция % доступна снаружи', f;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.stock_act_record_send(uuid,jsonb,text,text,integer)', 'execute')
     or has_function_privilege('authenticated', 'public.stock_act_record_send(uuid,jsonb,text,text,integer)', 'execute')
     or not has_function_privilege('service_role', 'public.stock_act_record_send(uuid,jsonb,text,text,integer)', 'execute') then
    raise exception 'stock_act_record_send должна быть доступна только серверу';
  end if;
  foreach f in array array[
    'public.stock_act_save(uuid,uuid,integer,uuid,text,text,jsonb)',
    'public.stock_act_delete(uuid,integer)',
    'public.stock_act_reject(uuid,integer,text)',
    'public.stock_act_set_payer(uuid,text,uuid)',
    'public.stock_act_mark_posting(uuid,integer,text,uuid)',
    'public.stock_act_mark_posted(uuid)',
    'public.stock_act_mark_unposted(uuid)',
    'public.stock_acts_pending(uuid)',
    'public.stock_acts_settings_save(uuid,bigint,jsonb,jsonb)'
  ] loop
    if has_function_privilege('anon', f, 'execute') or not has_function_privilege('authenticated', f, 'execute') then
      raise exception 'Права на % не применились', f;
    end if;
  end loop;
end $$;

commit;
