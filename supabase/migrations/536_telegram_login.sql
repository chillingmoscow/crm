-- ============================================================
-- Вход через Telegram («Log In With Telegram»).
--
-- login_client_id — Client ID бота из @BotFather: задан, значит вход настроен.
-- require_telegram — переключатель «Требовать подключение Telegram».
--
-- Где вход настроен, свой telegram_id пишет только сервер после проверки
-- подписи Telegram (service role, auth.uid() = null). Триггер отклоняет смену
-- СВОЕГО значения из пользовательской сессии; чужие карточки (управляющий с
-- people.edit_staff) и service role не затрагиваются.
-- ============================================================

alter table public.organization_telegram_settings
  add column login_client_id text,
  add column require_telegram boolean not null default false;

create or replace function private.profiles_telegram_id_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  -- Пустая строка и NULL — одно и то же «не указан».
  if nullif(btrim(new.telegram_id), '') is not distinct from nullif(btrim(old.telegram_id), '')
    or auth.uid() is distinct from new.id
  then
    return new;
  end if;

  -- Организации человека: своя (владелец) и те, где он действующий сотрудник.
  if exists (
    select 1
    from public.organization_telegram_settings s
    where nullif(btrim(s.login_client_id), '') is not null
      and (
        exists (select 1 from public.accounts a
                where a.id = s.account_id and a.owner_id = new.id)
        or exists (select 1
                   from public.user_venue_roles uvr
                   join public.venues v on v.id = uvr.venue_id
                   where uvr.user_id = new.id
                     and uvr.status = 'active'
                     and v.archived_at is null
                     and v.account_id = s.account_id)
      )
  ) then
    raise exception 'Telegram подключается кнопкой «Подключить Telegram»';
  end if;

  return new;
end $$;

revoke all on function private.profiles_telegram_id_guard() from public, anon, authenticated;

create trigger profiles_telegram_id_guard
  before update of telegram_id on public.profiles
  for each row execute function private.profiles_telegram_id_guard();

do $$
begin
  if has_function_privilege('anon', 'private.profiles_telegram_id_guard()', 'EXECUTE')
    or has_function_privilege('authenticated', 'private.profiles_telegram_id_guard()', 'EXECUTE')
  then
    raise exception 'Права на profiles_telegram_id_guard не отозваны: применяйте миграцию от владельца функции (supabase_admin)';
  end if;
end $$;
