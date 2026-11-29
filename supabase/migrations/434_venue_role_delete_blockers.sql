-- ============================================================
-- 427_venue_role_delete_blockers.sql
-- Удалить навсегда можно заведение и должность без истории. Окно
-- удаления заранее показывает, что мешает.
--
-- 1. Статья ФОТ должности больше не держит должность. Раньше
--    finance_categories.payroll_role_id → roles стоял ON DELETE RESTRICT
--    (миграция 246). Каждая должность заведения сразу получает статью ФОТ,
--    поэтому не удалялась ни одна должность, ни одно заведение, даже
--    новое. Теперь перед удалением должности её статья ФОТ без операций
--    удаляется, а статья, на которую что-то ссылается (операции, правила
--    разнесения, регулярные платежи, настройки зарплаты), уходит в архив
--    отвязанной: история остаётся при своей статье.
--
-- 2. private.delete_blockers(таблица, id) по каталогу находит строки,
--    которые не дадут удалить запись (внешние ключи NO ACTION / RESTRICT):
--    прямые ссылки и ссылки на её каскадных детей (смены, должности,
--    назначения сотрудников). Таблицы, которые сами удаляются каскадом,
--    не считаются. Каталог читается при каждом вызове, поэтому новые
--    таблицы с историей попадают в проверку без правки функции.
--    Ссылки глубже одного каскадного шага функция не видит; их ловит
--    ответ действия на код 23503.
--
-- 3. public.venue_delete_blockers / public.role_delete_blockers — то же
--    для окна удаления, только владельцу аккаунта (как и сами действия).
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

create or replace function private.payroll_role_category_release()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  cat uuid;
begin
  for cat in
    select id from public.finance_categories where payroll_role_id = old.id
  loop
    if private.row_is_referenced('public.finance_categories'::regclass, cat) then
      update public.finance_categories
         set payroll_role_id = null,
             archived_at = coalesce(archived_at, now()),
             archived_by = coalesce(archived_by, (select auth.uid()))
       where id = cat;
    else
      delete from public.finance_categories where id = cat;
    end if;
  end loop;
  return old;
end $$;

drop trigger if exists payroll_role_category_release on public.roles;
create trigger payroll_role_category_release
  before delete on public.roles
  for each row execute function private.payroll_role_category_release();

-- ── 2. Что мешает удалить запись ─────────────────────────────

create or replace function private.delete_blockers(p_table regclass, p_id uuid)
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
    with recursive closure(rel) as (
      select p_table
      union
      select c.conrelid::regclass
        from pg_catalog.pg_constraint c
        join closure on c.confrelid = closure.rel
       where c.contype = 'f' and c.confdeltype = 'c'
    )
    -- прямые ссылки на запись
    select b.conrelid::regclass::text as child,
           format('select count(*) from %s c where exists (select 1 from %s p where %s and p.id = $1)',
                  b.conrelid::regclass, p_table,
                  private.fk_join_condition(b.oid, 'c', 'p')) as sql
      from pg_catalog.pg_constraint b
     where b.contype = 'f'
       and b.confrelid = p_table
       and b.confdeltype in ('a', 'r')
       and b.conrelid::regclass not in (select rel from closure)
    union all
    -- ссылки на каскадных детей записи
    select b.conrelid::regclass::text,
           format('select count(*) from %s c where exists (select 1 from %s m join %s p on %s where %s and p.id = $1)',
                  b.conrelid::regclass, k.conrelid::regclass, p_table,
                  private.fk_join_condition(k.oid, 'm', 'p'),
                  private.fk_join_condition(b.oid, 'c', 'm'))
      from pg_catalog.pg_constraint k
      join pg_catalog.pg_constraint b
        on b.contype = 'f'
       and b.confrelid = k.conrelid
       and b.confdeltype in ('a', 'r')
     where k.contype = 'f'
       and k.confrelid = p_table
       and k.confdeltype = 'c'
       and k.conrelid <> p_table
       and b.conrelid::regclass not in (select rel from closure)
  loop
    execute q.sql into n using p_id;
    if n > 0 then
      names := names || q.child;
      counts := counts || n;
    end if;
  end loop;

  -- Одна таблица может ссылаться несколькими ключами (на заведение и на
  -- его должность) — это обычно те же строки, берём наибольший счёт.
  return query
    select d.t, max(d.n)
      from unnest(names, counts) as d(t, n)
     group by d.t
     order by d.t;
end $$;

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
  return query select * from private.delete_blockers('public.venues'::regclass, p_venue_id);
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
  return query select * from private.delete_blockers('public.roles'::regclass, p_role_id);
end $$;

-- ── права ────────────────────────────────────────────────────

revoke all on function private.fk_join_condition(oid, text, text) from public, anon, authenticated;
revoke all on function private.row_is_referenced(regclass, uuid) from public, anon, authenticated;
revoke all on function private.payroll_role_category_release() from public, anon, authenticated;
revoke all on function private.delete_blockers(regclass, uuid) from public, anon, authenticated;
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
  if has_function_privilege('anon', 'public.venue_delete_blockers(uuid)', 'execute')
     or has_function_privilege('anon', 'public.role_delete_blockers(uuid)', 'execute') then
    raise exception 'Проверка удаления доступна анониму';
  end if;
  if not has_function_privilege('authenticated', 'public.venue_delete_blockers(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.role_delete_blockers(uuid)', 'execute') then
    raise exception 'Проверка удаления недоступна пользователю';
  end if;
  if has_function_privilege('authenticated', 'private.delete_blockers(regclass, uuid)', 'execute')
     or has_function_privilege('authenticated', 'private.row_is_referenced(regclass, uuid)', 'execute') then
    raise exception 'Служебная проверка удаления доступна пользователю';
  end if;
end $$;
