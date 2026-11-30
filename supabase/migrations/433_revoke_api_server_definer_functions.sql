-- Серверные SECURITY DEFINER-функции, которые на проде вызывал anon.
--
-- Найдено 29.11.2026 при разборе падения локального Postgres из ревью
-- PR #813. Само падение — баг supautils 3.2.0 в локальном образе
-- supabase/postgres:17.6.1.106, а не схемы: на проде (15.8.1.085,
-- supautils 2.9.1) тот же запрос даёт обычный «permission denied». Но при
-- переборе функций, доступных anon на проде, нашлись четыре без проверки
-- вызывающего. Каждую можно было вызвать через /rest/v1/rpc с публичным
-- ключом:
--
-- 1. apply_transaction_balance_delta(bank_account_id, delta) — прибавляет
--    delta к остатку любого счёта по его id. Право PUBLIC осталось с
--    миграции 040 (там нет revoke). Вызывают её только триггер
--    transaction_balance_recalc (SECURITY DEFINER, тот же владелец) и
--    скрипты истории зарплаты от supabase_admin.
-- 2. kb_upsert_page_version_session(...) — пишет версию любой страницы базы
--    знаний с любым содержимым и автором. Вызывают её только SECURITY
--    DEFINER-функции kb_save_page / kb_save_page_properties /
--    kb_restore_page_version того же владельца.
-- 3. enqueue_medical_book_expiry_notifications() и
-- 4. auto_archive_old_notifications() — работа cron, ходит сервисным
--    ключом (миграции 135, 137). Миграции 099 и 135 снимали право только с
--    public; явные права anon/authenticated, которые Supabase выдаёт по
--    умолчанию, оставались.
--
-- Остальные SECURITY DEFINER-функции, доступные anon, сами проверяют
-- auth.uid() или возвращают триггер. Их не трогаем.
--
-- Применять от supabase_admin (на проде функции принадлежат ему), без
-- `psql -1` (свои begin/commit).

begin;

revoke execute on function public.apply_transaction_balance_delta(uuid, numeric)
  from public, anon, authenticated;
revoke execute on function public.kb_upsert_page_version_session(
  uuid, uuid, text, text, text, jsonb, text, jsonb, uuid, text[], boolean
) from public, anon, authenticated;
revoke execute on function public.enqueue_medical_book_expiry_notifications()
  from public, anon, authenticated;
revoke execute on function public.auto_archive_old_notifications()
  from public, anon, authenticated;

grant execute on function public.apply_transaction_balance_delta(uuid, numeric) to service_role;
grant execute on function public.kb_upsert_page_version_session(
  uuid, uuid, text, text, text, jsonb, text, jsonb, uuid, text[], boolean
) to service_role;
grant execute on function public.enqueue_medical_book_expiry_notifications() to service_role;
grant execute on function public.auto_archive_old_notifications() to service_role;

-- Проверяем результат: от роли-не-владельца REVOKE выдаёт только WARNING.
-- И проверяем, что вызывающие триггер и функции базы знаний остались
-- SECURITY DEFINER того же владельца. Иначе после отзыва они упадут на
-- правах пользователя.
do $$
declare
  f regprocedure;
  caller regprocedure;
  bad text[] := '{}';
begin
  foreach f in array array[
    'public.apply_transaction_balance_delta(uuid, numeric)'::regprocedure,
    'public.kb_upsert_page_version_session(uuid, uuid, text, text, text, jsonb, text, jsonb, uuid, text[], boolean)'::regprocedure,
    'public.enqueue_medical_book_expiry_notifications()'::regprocedure,
    'public.auto_archive_old_notifications()'::regprocedure
  ] loop
    if has_function_privilege('anon', f, 'EXECUTE')
      or has_function_privilege('authenticated', f, 'EXECUTE')
    then
      bad := bad || f::text;
    end if;
    if not has_function_privilege('service_role', f, 'EXECUTE') then
      raise exception 'Миграция 433: у service_role нет права на %', f;
    end if;
  end loop;
  if cardinality(bad) > 0 then
    raise exception 'Миграция 433: функции всё ещё доступны anon/authenticated: % — применяйте от supabase_admin', bad;
  end if;

  foreach caller in array array[
    'public.transaction_balance_recalc()'::regprocedure,
    'public.kb_save_page(uuid, text, text, text, jsonb, text, uuid[], boolean)'::regprocedure,
    'public.kb_save_page_properties(uuid, jsonb, boolean)'::regprocedure,
    'public.kb_restore_page_version(uuid, integer, text, uuid[])'::regprocedure
  ] loop
    if not exists (
      select 1 from pg_proc c, pg_proc t
      where c.oid = caller
        and t.oid = case when caller::text like 'public.transaction_balance_recalc%'
          then 'public.apply_transaction_balance_delta(uuid, numeric)'::regprocedure
          else 'public.kb_upsert_page_version_session(uuid, uuid, text, text, text, jsonb, text, jsonb, uuid, text[], boolean)'::regprocedure
        end
        and c.prosecdef and c.proowner = t.proowner
    ) then
      raise exception 'Миграция 433: % не SECURITY DEFINER того же владельца — отзыв сломает её', caller;
    end if;
  end loop;
end $$;

commit;
