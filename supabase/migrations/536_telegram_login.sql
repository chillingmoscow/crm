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
--
-- telegram_login_connect — запись подтверждённого ID сервером: проверка
-- «свободен» и запись одной транзакцией под блокировкой этого ID.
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

-- Записывает человеку подтверждённый Telegram ID. Ответ: 'saved'; 'taken' — ID
-- записан у другого человека этих организаций; 'changed' — в профиле уже не то
-- значение, которое прочитал сервер (p_stored).
-- Кто занимает ID — те же правила, что telegramHolders (src/lib/telegram-login/taken.ts):
-- действующие сотрудники и владельцы, действующие подменные и подменные с
-- незавершённым увольнением. Ключ блокировки общий с
-- private.payroll_casual_telegram_taken (412): подменному тот же ID в эту же
-- секунду тоже не запишут.
create or replace function public.telegram_login_connect(
  p_user_id uuid, p_account_ids uuid[], p_telegram_id text, p_stored text
) returns text
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  account uuid;
begin
  if p_telegram_id is null or p_telegram_id !~ '^[1-9][0-9]{0,14}$' then
    raise exception 'Telegram ID — только цифры, до 15 знаков';
  end if;
  if coalesce(cardinality(p_account_ids), 0) = 0 then
    raise exception 'Не указана организация';
  end if;

  -- По порядку, чтобы два подключения не ждали друг друга по кругу.
  for account in select distinct a from unnest(p_account_ids) a order by a loop
    perform pg_advisory_xact_lock(hashtextextended('casual_telegram:' || account::text || ':' || p_telegram_id, 0));
  end loop;

  if exists (
    select 1
    from public.profiles p
    where p.id <> p_user_id
      and regexp_replace(coalesce(p.telegram_id, ''), '[^0-9]', '', 'g') = p_telegram_id
      and (
        exists (select 1 from public.accounts a
                where a.owner_id = p.id and a.id = any(p_account_ids))
        or exists (select 1
                   from public.user_venue_roles uvr
                   join public.venues v on v.id = uvr.venue_id
                   where uvr.user_id = p.id
                     and uvr.status = 'active'
                     and v.archived_at is null
                     and v.account_id = any(p_account_ids))
      )
  ) or exists (
    select 1
    from public.payroll_casual_contacts c
    join public.payroll_employees e on e.id = c.employee_id
    where c.account_id = any(p_account_ids)
      and c.telegram_id = p_telegram_id
      and e.casual
      and (e.active or exists (select 1 from public.payroll_casual_dismissals d
                               where d.employee_id = e.id and d.state <> 'complete'))
  ) then
    return 'taken';
  end if;

  update public.profiles set telegram_id = p_telegram_id
  where id = p_user_id and telegram_id is not distinct from p_stored;
  return case when found then 'saved' else 'changed' end;
end $$;

revoke all on function public.telegram_login_connect(uuid, uuid[], text, text) from public, anon, authenticated;
grant execute on function public.telegram_login_connect(uuid, uuid[], text, text) to service_role;

do $$
begin
  if has_function_privilege('anon', 'private.profiles_telegram_id_guard()', 'EXECUTE')
    or has_function_privilege('authenticated', 'private.profiles_telegram_id_guard()', 'EXECUTE')
  then
    raise exception 'Права на profiles_telegram_id_guard не отозваны: применяйте миграцию от владельца функции (supabase_admin)';
  end if;
  if has_function_privilege('anon', 'public.telegram_login_connect(uuid, uuid[], text, text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.telegram_login_connect(uuid, uuid[], text, text)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.telegram_login_connect(uuid, uuid[], text, text)', 'EXECUTE')
  then
    raise exception 'Права на telegram_login_connect выставлены неверно: применяйте миграцию от владельца функции (supabase_admin)';
  end if;
end $$;
