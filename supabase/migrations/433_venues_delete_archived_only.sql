-- ============================================================
-- 433_venues_delete_archived_only.sql
-- Удалить навсегда можно только заведение из архива.
--
-- Жизненный цикл заведения — архив → восстановление → удаление
-- (docs/CONVENTIONS.md §2, эталон — миграция 198). Политика удаления
-- из 008 проверяла только владельца аккаунта, и живое заведение
-- удалялось одним действием. С миграции 432 вместе с заведением
-- безвозвратно стираются и все его брони (триггер
-- venues_purge_reservations), поэтому живое заведение удалять нельзя.
--
-- Каскадное удаление аккаунта идёт по внешнему ключу и под RLS не
-- попадает — оно этой политикой не ограничено.
-- ============================================================

drop policy if exists "venues_delete" on public.venues;
create policy "venues_delete" on public.venues
  for delete
  to authenticated
  using (
    archived_at is not null
    and public.is_account_owner(account_id)
  );

-- ── проверка результата ───────────────────────────────────────
do $$
declare
  q text;
begin
  select qual into q
    from pg_policies
   where schemaname = 'public'
     and tablename = 'venues'
     and policyname = 'venues_delete'
     and cmd = 'DELETE';
  if q is null then
    raise exception 'Политика venues_delete не создана';
  end if;
  if q not ilike '%archived_at IS NOT NULL%' then
    raise exception 'Политика venues_delete не требует архива: %', q;
  end if;
end $$;
