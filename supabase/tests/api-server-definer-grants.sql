-- Серверные SECURITY DEFINER-функции не вызываются через API (миграция 433).
-- Только чтение каталога, всё откатывается.
--
--   pnpm db:reset
--   docker exec -i supabase_db_crm psql -U postgres -d postgres -f - \
--     < supabase/tests/api-server-definer-grants.sql
--
-- Запрещённые функции тест не вызывает. На локальном образе
-- supabase/postgres:17.6.1.106 (supautils 3.2.0) «permission denied for
-- function» под anon/authenticated/service_role из psql-сессии postgres
-- роняет весь Postgres (segfault). Поэтому права проверяются через
-- has_function_privilege.
\set ON_ERROR_STOP on
begin;

-- ── 1. Четыре функции из 433: только service_role ──
do $$
declare f regprocedure;
begin
  foreach f in array array[
    'public.apply_transaction_balance_delta(uuid, numeric)'::regprocedure,
    'public.kb_upsert_page_version_session(uuid, uuid, text, text, text, jsonb, text, jsonb, uuid, text[], boolean)'::regprocedure,
    'public.enqueue_medical_book_expiry_notifications()'::regprocedure,
    'public.auto_archive_old_notifications()'::regprocedure
  ] loop
    if has_function_privilege('anon', f, 'EXECUTE') then
      raise exception 'anon может вызвать %', f;
    end if;
    if has_function_privilege('authenticated', f, 'EXECUTE') then
      raise exception 'authenticated может вызвать %', f;
    end if;
    if not has_function_privilege('service_role', f, 'EXECUTE') then
      raise exception 'service_role не может вызвать % (cron сломается)', f;
    end if;
  end loop;
end $$;

-- ── 2. Вызывающие остались SECURITY DEFINER того же владельца ──
do $$
declare r record;
begin
  for r in
    select c.oid::regprocedure as caller, c.prosecdef, c.proowner = t.proowner as same_owner
    from pg_proc c
    join pg_proc t on t.oid = case
      when c.proname = 'transaction_balance_recalc'
        then 'public.apply_transaction_balance_delta(uuid, numeric)'::regprocedure
      else 'public.kb_upsert_page_version_session(uuid, uuid, text, text, text, jsonb, text, jsonb, uuid, text[], boolean)'::regprocedure
    end
    where c.pronamespace = 'public'::regnamespace
      and c.proname in ('transaction_balance_recalc', 'kb_save_page', 'kb_save_page_properties', 'kb_restore_page_version')
  loop
    if not (r.prosecdef and r.same_owner) then
      raise exception '% не SECURITY DEFINER владельца вызываемой функции', r.caller;
    end if;
  end loop;
end $$;

-- ── 3. Страж на будущее: SECURITY DEFINER без проверки вызывающего ──
-- Функция из public, которую может вызвать anon, должна сама смотреть на
-- auth.uid()/права или быть триггерной (её нельзя вызвать через rpc).
-- Новую функцию для cron — revoke у anon, authenticated (CLAUDE.md).
do $$
declare leaked text;
begin
  select string_agg(p.oid::regprocedure::text, ', ' order by p.proname)
  into leaked
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.prosecdef
    and p.prorettype <> 'trigger'::regtype
    and has_function_privilege('anon', p.oid, 'EXECUTE')
    and p.prosrc !~* '(auth\.uid|auth\.jwt|request\.jwt|has_permission|is_account_owner|get_active_account_id)'
    -- Нужна политикам user_venue_roles (361), отдаёт только account_id.
    and p.proname not in ('venue_account_id');
  if leaked is not null then
    raise exception 'SECURITY DEFINER без проверки вызывающего доступны anon: %', leaked;
  end if;
end $$;

\echo 'api-server-definer-grants: OK'
rollback;
