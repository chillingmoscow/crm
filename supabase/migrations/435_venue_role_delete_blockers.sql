-- ============================================================
-- 435_venue_role_delete_blockers.sql
-- Навсегда удаляются только заведение и должность без истории. Всё, что
-- уже случилось (смены, чек-листы, продажи, касса, поставки, гости,
-- брони, зарплата), — история: такое заведение остаётся в архиве. Окно
-- удаления заранее показывает, что мешает.
--
-- 1. Статья ФОТ больше не держит должность. Раньше
--    finance_categories.payroll_role_id → roles стоял ON DELETE RESTRICT
--    (миграция 246), а каждая должность сразу получает статью ФОТ, поэтому
--    не удалялись ни одна должность и ни одно заведение, даже новое.
--    Теперь перед удалением должности её статья без ссылок удаляется,
--    а статья, на которую что-то ссылается (операции, правила разнесения,
--    регулярные платежи), уходит в архив отвязанной. Статью, выбранную
--    в настройках зарплаты, должность не отпускает: сначала в настройках
--    выбирают другую статью.
--
-- 2. История заведения, которая раньше молча уходила каскадом,
--    теперь останавливает удаление (триггер venues_purge_settings):
--    опубликованные смены, которые уже начались; сданные чек-листы;
--    замены смен; дни продаж, прошлые планы, вступившие изменения цен;
--    дни кассы, движения денег и сверки; запуски исполнения; документы
--    и история поставок; события гостей; брони, кроме будущих «ждём»
--    (то же условие, что у venues_purge_reservations из 432).
--    Журнал смен (schedule_events) отдельно не считается: он описывает
--    смены, а начавшиеся опубликованные смены и так останавливают удаление.
--
-- 3. Настройки — не история. Пробное заведение, где только сохранили
--    настройки зарплаты, продаж, списаний или задач графика, удаляется:
--    триггер сам стирает строки настроек перед удалением. Модели оплаты
--    сюда не входят — к ним привязаны сотрудники и смены.
--
-- 4. private.delete_blockers(таблица, id, стираемые таблицы) по каталогу
--    находит строки, которые не дадут удалить запись (внешние ключи
--    NO ACTION / RESTRICT), на любой глубине каскада (до шести шагов).
--    Каталог читается при каждом вызове: новая таблица с историей попадает
--    в проверку без правки функции. Ответ на 23503 в действиях остаётся
--    запасным.
--
-- 5. public.venue_delete_blockers / public.role_delete_blockers — то же
--    для окна удаления, только владельцу аккаунта (как и сами действия).
--
-- 6. Журнал: одно событие на команду. Должности удаляемого заведения
--    и статьи ФОТ удаляемой должности строк в журнал не пишут.
--
-- На проде катить от владельца таблиц (supabase_admin): миграция меняет
-- внешний ключ finance_categories и пересоздаёт функции журнала.
-- ============================================================

-- ── 1. Статья ФОТ не держит должность ────────────────────────

alter table public.finance_categories
  drop constraint finance_categories_payroll_role_id_fkey;
alter table public.finance_categories
  add constraint finance_categories_payroll_role_id_fkey
  foreign key (payroll_role_id) references public.roles(id) on delete set null;

-- Условие соединения по внешнему ключу: «c.a = p.b and c.x = p.y».
create or replace function private.fk_join_condition(
  p_constraint oid,
  p_child_alias text,
  p_parent_alias text
) returns text
language sql
stable
set search_path = ''
as $$
  select string_agg(
           format('%s.%I = %s.%I', p_child_alias, ca.attname, p_parent_alias, pa.attname),
           ' and ' order by k.ord)
    from pg_catalog.pg_constraint con
   cross join lateral unnest(con.conkey, con.confkey) with ordinality as k(child_att, parent_att, ord)
    join pg_catalog.pg_attribute ca on ca.attrelid = con.conrelid and ca.attnum = k.child_att
    join pg_catalog.pg_attribute pa on pa.attrelid = con.confrelid and pa.attnum = k.parent_att
   where con.oid = p_constraint;
$$;

-- Ссылается ли на строку хоть один внешний ключ (любого вида).
-- SECURITY DEFINER: проверка должна видеть все ссылки, а не только те,
-- что пользователю открывает RLS; иначе статья с чужими операциями
-- удалилась бы, а не ушла в архив.
create or replace function private.row_is_referenced(p_table regclass, p_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  con record;
  found boolean;
begin
  for con in
    select c.oid, c.conrelid::regclass as child
      from pg_catalog.pg_constraint c
     where c.contype = 'f' and c.confrelid = p_table
  loop
    execute format(
      'select exists (select 1 from %s c join %s p on %s where p.id = $1)',
      con.child, p_table, private.fk_join_condition(con.oid, 'c', 'p'))
      into found using p_id;
    if found then
      return true;
    end if;
  end loop;
  return false;
end $$;

-- SECURITY DEFINER: удаление должности проверено политикой roles_delete,
-- а статьи ФОТ пользователь сам не правит (finance.manage_categories может
-- не быть). Триггер трогает только статьи удаляемой должности.
create or replace function private.payroll_role_category_release()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  cat uuid;
  prev text := coalesce(current_setting('app.payroll_category_release', true), '');
begin
  -- for update: пока решаем «удалить или в архив», новая операция не
  -- сошлётся на статью (её внешний ключ ждёт этой блокировки), и удаление
  -- не обнулит статью у только что записанной операции.
  for cat in
    select id from public.finance_categories
     where payroll_role_id = old.id
     order by id
       for update
  loop
    if exists (
      select 1 from public.payroll_settings s
       where s.salary_category_id = cat or s.tip_category_id = cat
    ) then
      raise exception 'Статья ФОТ должности выбрана в настройках зарплаты. Выберите там другую статью, потом удалите должность';
    end if;
    perform set_config('app.payroll_category_release', '1', true);
    if private.row_is_referenced('public.finance_categories'::regclass, cat) then
      update public.finance_categories
         set payroll_role_id = null,
             archived_at = coalesce(archived_at, now()),
             archived_by = coalesce(archived_by, (select auth.uid()))
       where id = cat;
    else
      delete from public.finance_categories where id = cat;
    end if;
    perform set_config('app.payroll_category_release', prev, true);
  end loop;
  return old;
end $$;

drop trigger if exists payroll_role_category_release on public.roles;
create trigger payroll_role_category_release
  before delete on public.roles
  for each row execute function private.payroll_role_category_release();

-- ── 2–3. История и настройки заведения ───────────────────────

-- Настройки заведения, которые стираются вместе с ним. Порядок — порядок
-- удаления: сначала те, что ссылаются на другие строки списка.
create or replace function private.venue_settings_tables()
returns regclass[]
language sql
stable
set search_path = ''
as $$
  select array[
    'public.payroll_kpi_terms',
    'public.payroll_payout_settings',
    'public.payroll_automation_settings_history',
    'public.payroll_automation_settings',
    'public.payroll_discipline_settings',
    'public.payroll_execution_policy',
    'public.payroll_settings',
    'public.sales_upsell_rules',
    'public.sales_upsell_departments',
    'public.sales_additional_rules',
    'public.sales_additional_sources',
    'public.sales_statistics_sources',
    'public.stock_writeoff_sources',
    'public.schedule_task_definitions',
    'public.schedule_task_settings'
  ]::regclass[];
$$;

-- История заведения в таблицах, которые удаляются с ним каскадом.
-- SECURITY DEFINER: считать надо всё, а не то, что видно под RLS.
create or replace function private.venue_history(p_venue uuid)
returns table(table_name text, row_count bigint)
language sql
stable
security definer
set search_path = ''
as $$
  with v as (
    select x.id, x.account_id,
           coalesce(private.crm_venue_today(x.id), current_date) as today
      from public.venues x
     where x.id = p_venue
  ),
  h(t, n) as (
    select 'public.schedule_shifts', (select count(*) from public.schedule_shifts s, v
       where s.venue_id = v.id and s.published and s.starts_at < now())
    union all
    select 'public.schedule_runs', (select count(*) from public.schedule_runs r, v
       where r.venue_id = v.id and r.submitted_at is not null)
    union all
    select 'public.schedule_shift_swaps', (select count(*) from public.schedule_shift_swaps w, v
       where w.account_id = v.account_id and w.venue_id = v.id)
    union all
    select 'public.sales_days', (select count(*) from public.sales_days d, v
       where d.account_id = v.account_id and d.venue_id = v.id)
    union all
    select 'public.sales_month_plans', (select count(*) from public.sales_month_plans p, v
       where p.account_id = v.account_id and p.venue_id = v.id
         and p.month < date_trunc('month', v.today)::date)
    union all
    select 'public.sales_price_changes', (select count(*) from public.sales_price_changes p, v
       where p.account_id = v.account_id and p.venue_id = v.id and p.effective_on <= v.today)
    union all
    select 'public.cash_control_days', (select count(*) from public.cash_control_days d, v
       where d.account_id = v.account_id and d.venue_id = v.id)
    union all
    select 'public.cash_movement_days', (select count(*) from public.cash_movement_days d, v
       where d.account_id = v.account_id and d.venue_id = v.id)
    union all
    select 'public.finance_settlement_days', (select count(*) from public.finance_settlement_days d, v
       where d.account_id = v.account_id and d.venue_id = v.id)
    union all
    select 'public.finance_execution_runs', (select count(*) from public.finance_execution_runs r, v
       where r.account_id = v.account_id and r.venue_id = v.id)
    union all
    select 'private.supply_documents', (select count(*) from private.supply_documents d, v
       where d.account_id = v.account_id and d.venue_id = v.id)
    union all
    select 'private.supply_history', (select count(*) from private.supply_history d, v
       where d.account_id = v.account_id and d.venue_id = v.id)
    union all
    select 'private.crm_guest_events', (select count(*) from private.crm_guest_events e, v
       where e.account_id = v.account_id and e.venue_id = v.id)
    union all
    select 'public.reservations', (select count(*) from public.reservations r, v
       where r.account_id = v.account_id and r.venue_id = v.id and not r.voided
         and (r.state <> 'booked' or r.business_date < v.today))
  )
  select h.t, h.n from h where h.n > 0 order by h.t;
$$;

-- ── 4. Что мешает удалить запись ─────────────────────────────

-- Обход идёт от записи по каскадным ключам (и по ключам стираемых таблиц
-- из p_purged) и для каждой достигнутой таблицы считает строки чужих
-- таблиц, которые ссылаются на её строки ключом NO ACTION / RESTRICT.
-- Таблицы, до которых дошёл каскад, блокером не считаются: они удалятся
-- в той же команде.
create or replace function private.delete_blockers(
  p_table regclass,
  p_id uuid,
  p_purged regclass[] default '{}'
)
returns table(table_name text, row_count bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  q record;
  n bigint;
  names text[] := '{}';
  counts bigint[] := '{}';
begin
  for q in
    with recursive walk(rel, al, from_sql, depth, seen) as (
      select p_table, 'p0'::text, format('%s p0', p_table), 0, array[p_table::oid]
      union all
      select k.conrelid::regclass,
             'p' || (w.depth + 1),
             w.from_sql || format(' join %s %s on %s', k.conrelid::regclass, 'p' || (w.depth + 1),
                                  private.fk_join_condition(k.oid, 'p' || (w.depth + 1), w.al)),
             w.depth + 1,
             w.seen || k.conrelid::oid
        from walk w
        join pg_catalog.pg_constraint k
          on k.contype = 'f' and k.confrelid = w.rel
       where (k.confdeltype = 'c' or k.conrelid = any(p_purged))
         and k.conrelid <> all(w.seen)
         and w.depth < 6
    )
    select b.conrelid::regclass::text as child,
           format('select count(*) from %s c where exists (select 1 from %s where %s and p0.id = $1)',
                  b.conrelid::regclass, w.from_sql,
                  private.fk_join_condition(b.oid, 'c', w.al)) as sql
      from walk w
      join pg_catalog.pg_constraint b
        on b.contype = 'f' and b.confrelid = w.rel and b.confdeltype in ('a', 'r')
     where b.conrelid not in (select rel from walk)
  loop
    execute q.sql into n using p_id;
    if n > 0 then
      names := names || q.child;
      counts := counts || n;
    end if;
  end loop;

  -- Одна таблица может ссылаться несколькими ключами или путями (на
  -- заведение и на его должность) — обычно это те же строки, берём
  -- наибольший счёт.
  return query
    select d.t, max(d.n)
      from unnest(names, counts) as d(t, n)
     group by d.t
     order by d.t;
end $$;

-- ── Удаление заведения: история останавливает, настройки стираются ──

-- SECURITY DEFINER: удаление заведения уже пропустила политика
-- venues_delete (только владелец, только из архива); настройки
-- заведения стираются целиком, даже если часть из них пользователю
-- под RLS не видна.
create or replace function private.venues_delete_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  t regclass;
begin
  -- Аккаунт удаляется целиком (каскад от accounts): его строки уже нет,
  -- данные заведения уходят каскадом вместе с аккаунтом.
  if not exists (select 1 from public.accounts a where a.id = old.account_id) then
    return old;
  end if;
  if exists (select 1 from private.venue_history(old.id)) then
    raise exception 'Удалить заведение навсегда нельзя: в нём есть история. Оно останется в архиве';
  end if;
  perform set_config('app.venue_deleting', old.id::text, true);
  foreach t in array private.venue_settings_tables() loop
    execute format('delete from %s where venue_id = $1', t) using old.id;
  end loop;
  return old;
end $$;

-- Триггеры BEFORE идут по алфавиту: venues_purge_reservations (432)
-- раньше — он отказывает на истории броней своим текстом и стирает
-- будущие брони «ждём», потом эта проверка остальной истории.
drop trigger if exists venues_purge_settings on public.venues;
create trigger venues_purge_settings
  before delete on public.venues
  for each row execute function private.venues_delete_guard();

-- ── 5. Проверки для окна удаления ────────────────────────────

create or replace function public.venue_delete_blockers(p_venue_id uuid)
returns table(table_name text, row_count bigint)
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
begin
  if not exists (
    select 1 from public.venues v
     where v.id = p_venue_id
       and public.is_account_owner(v.account_id)
  ) then
    raise exception 'Заведение не найдено или недоступно';
  end if;
  return query
    select x.table_name, max(x.row_count)::bigint
      from (
        select * from private.delete_blockers('public.venues'::regclass, p_venue_id,
                                              private.venue_settings_tables())
        union all
        select * from private.venue_history(p_venue_id)
      ) x
     group by x.table_name
     order by x.table_name;
end $$;

create or replace function public.role_delete_blockers(p_role_id uuid)
returns table(table_name text, row_count bigint)
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
begin
  if not exists (
    select 1 from public.roles r
     where r.id = p_role_id
       and r.venue_id is not null
       and public.is_account_owner(public.venue_account_id(r.venue_id))
  ) then
    raise exception 'Должность не найдена или недоступна';
  end if;
  return query
    select * from private.delete_blockers('public.roles'::regclass, p_role_id)
    union all
    -- Статья ФОТ должности в настройках зарплаты: триггер не отпустит её.
    select 'public.payroll_settings', count(*)
      from public.payroll_settings s
      join public.finance_categories c
        on c.id = s.salary_category_id or c.id = s.tip_category_id
     where c.payroll_role_id = p_role_id
    having count(*) > 0
    order by 1;
end $$;

-- ── 6. Журнал: одно событие на команду ───────────────────────

CREATE OR REPLACE FUNCTION public.roles_audit_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_payload jsonb;
  v_is_user_role boolean;
begin
  if public.get_active_account_id() is null then
    if TG_OP = 'DELETE' then return OLD; else return NEW; end if;
  end if;

  if TG_OP = 'DELETE' then
    v_is_user_role := OLD.venue_id is not null;
  else
    v_is_user_role := NEW.venue_id is not null;
  end if;
  if not v_is_user_role then
    if TG_OP = 'DELETE' then return OLD; else return NEW; end if;
  end if;

  if TG_OP = 'INSERT' then
    v_payload := jsonb_build_object('name', NEW.name, 'code', NEW.code);
    perform public.log_audit('role.created', 'role', NEW.id, v_payload);
    return NEW;
  end if;

  if TG_OP = 'UPDATE' then
    -- archive / restore через archived_at переходы
    if OLD.archived_at is null and NEW.archived_at is not null then
      perform public.log_audit(
        'role.archived', 'role', NEW.id,
        jsonb_build_object('name', NEW.name, 'code', NEW.code, 'archived_by', NEW.archived_by)
      );
      return NEW;
    end if;
    if OLD.archived_at is not null and NEW.archived_at is null then
      perform public.log_audit(
        'role.restored', 'role', NEW.id,
        jsonb_build_object('name', NEW.name, 'code', NEW.code)
      );
      return NEW;
    end if;
    if OLD.name is distinct from NEW.name then
      v_payload := jsonb_build_object(
        'old_name', OLD.name, 'new_name', NEW.name, 'code', NEW.code
      );
      perform public.log_audit('role.renamed', 'role', NEW.id, v_payload);
    end if;
    return NEW;
  end if;

  if TG_OP = 'DELETE' then
    -- Должности удаляемого заведения уходят каскадом: в журнале одно
    -- событие venue.deleted на команду, без строки на каждую должность (435).
    if current_setting('app.venue_deleting', true) = OLD.venue_id::text then
      return OLD;
    end if;
    v_payload := jsonb_build_object('name', OLD.name, 'code', OLD.code);
    perform public.log_audit('role.deleted', 'role', OLD.id, v_payload);
    return OLD;
  end if;

  return NEW;
end;
$function$;

CREATE OR REPLACE FUNCTION public.finance_categories_audit_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_payload jsonb;
  v_changes jsonb := '[]'::jsonb;
begin
  -- Статью ФОТ удалённой должности удаляет или архивирует триггер
  -- payroll_role_category_release (435): в журнал пишется одно событие
  -- на команду — удаление должности или заведения, без строки на статью.
  if current_setting('app.payroll_category_release', true) = '1' then
    if TG_OP = 'DELETE' then return OLD; else return NEW; end if;
  end if;

  if public.get_active_account_id() is null then
    if TG_OP = 'DELETE' then return OLD; else return NEW; end if;
  end if;

  if TG_OP = 'INSERT' then
    if NEW.is_system then return NEW; end if;
    v_payload := jsonb_build_object('name', NEW.name, 'type', NEW.type);
    perform public.log_audit('finance.category.created', 'finance_category', NEW.id, v_payload);
    return NEW;
  end if;

  if TG_OP = 'DELETE' then
    v_payload := jsonb_build_object('name', OLD.name, 'type', OLD.type);
    begin
      perform public.log_audit('finance.category.deleted', 'finance_category', OLD.id, v_payload);
    exception
      when foreign_key_violation then
        null;
    end;
    return OLD;
  end if;

  if TG_OP = 'UPDATE' then
    -- archive / restore через archived_at переходы (вместо is_active)
    if OLD.archived_at is null and NEW.archived_at is not null then
      perform public.log_audit(
        'finance.category.archived', 'finance_category', NEW.id,
        jsonb_build_object('name', NEW.name, 'type', NEW.type, 'archived_by', NEW.archived_by)
      );
      return NEW;
    end if;
    if OLD.archived_at is not null and NEW.archived_at is null then
      perform public.log_audit(
        'finance.category.restored', 'finance_category', NEW.id,
        jsonb_build_object('name', NEW.name, 'type', NEW.type)
      );
      return NEW;
    end if;

    if OLD.name is distinct from NEW.name then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'name', 'old', OLD.name, 'new', NEW.name
      ));
    end if;
    if OLD.type is distinct from NEW.type then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'type', 'old', OLD.type, 'new', NEW.type
      ));
    end if;
    if OLD.group_id is distinct from NEW.group_id then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'group_id', 'old', OLD.group_id, 'new', NEW.group_id
      ));
    end if;
    if OLD.color is distinct from NEW.color then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'color', 'old', OLD.color, 'new', NEW.color
      ));
    end if;
    if OLD.icon is distinct from NEW.icon then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'icon', 'old', OLD.icon, 'new', NEW.icon
      ));
    end if;
    if OLD.description is distinct from NEW.description then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'field', 'description', 'old', OLD.description, 'new', NEW.description
      ));
    end if;

    if jsonb_array_length(v_changes) > 0 then
      v_payload := jsonb_build_object('name', NEW.name, 'changes', v_changes);
      perform public.log_audit('finance.category.updated', 'finance_category', NEW.id, v_payload);
    end if;
    return NEW;
  end if;

  return NEW;
end;
$function$;

-- ── Право «Удалять заведения» ────────────────────────────────
-- Право с миграции 034 ни одна проверка не читает: удаляет заведения
-- только владелец аккаунта (политика venues_delete, действие deleteVenue).
-- Подпись говорит об этом, чтобы выдача права роли не обещала лишнего.
update public.permissions
   set description = 'Удалять заведения (только владелец аккаунта)'
 where code = 'org.delete_venue';

-- ── права ────────────────────────────────────────────────────

revoke all on function private.fk_join_condition(oid, text, text) from public, anon, authenticated;
revoke all on function private.row_is_referenced(regclass, uuid) from public, anon, authenticated;
revoke all on function private.payroll_role_category_release() from public, anon, authenticated;
revoke all on function private.venue_settings_tables() from public, anon, authenticated;
revoke all on function private.venue_history(uuid) from public, anon, authenticated;
revoke all on function private.delete_blockers(regclass, uuid, regclass[]) from public, anon, authenticated;
revoke all on function private.venues_delete_guard() from public, anon, authenticated;
revoke all on function public.venue_delete_blockers(uuid) from public, anon;
revoke all on function public.role_delete_blockers(uuid) from public, anon;
grant execute on function public.venue_delete_blockers(uuid) to authenticated;
grant execute on function public.role_delete_blockers(uuid) to authenticated;

-- ── проверка результата ──────────────────────────────────────
do $$
begin
  if (select confdeltype from pg_constraint
       where conname = 'finance_categories_payroll_role_id_fkey'
         and conrelid = 'public.finance_categories'::regclass) <> 'n' then
    raise exception 'Статья ФОТ по-прежнему держит должность';
  end if;
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.venues'::regclass and tgname = 'venues_purge_settings') then
    raise exception 'Нет проверки истории при удалении заведения';
  end if;
  if position('app.venue_deleting' in pg_get_functiondef('public.roles_audit_trigger'::regproc)) = 0
     or position('app.payroll_category_release' in pg_get_functiondef('public.finance_categories_audit_trigger'::regproc)) = 0 then
    raise exception 'Функции журнала не обновлены — катить от владельца функций';
  end if;
  if has_function_privilege('anon', 'public.venue_delete_blockers(uuid)', 'execute')
     or has_function_privilege('anon', 'public.role_delete_blockers(uuid)', 'execute') then
    raise exception 'Проверка удаления доступна анониму';
  end if;
  if not has_function_privilege('authenticated', 'public.venue_delete_blockers(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.role_delete_blockers(uuid)', 'execute') then
    raise exception 'Проверка удаления недоступна пользователю';
  end if;
  if has_function_privilege('authenticated', 'private.delete_blockers(regclass, uuid, regclass[])', 'execute')
     or has_function_privilege('authenticated', 'private.venue_history(uuid)', 'execute')
     or has_function_privilege('authenticated', 'private.row_is_referenced(regclass, uuid)', 'execute') then
    raise exception 'Служебная проверка удаления доступна пользователю';
  end if;
end $$;
