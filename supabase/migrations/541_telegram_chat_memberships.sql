-- ============================================================
-- Кто в каких рабочих чатах: результат фоновой проверки.
--
-- person_id — учётная запись сотрудника либо запись подменного в зарплате (тот
-- же идентификатор, что в staff_telegram_actions). Читает и пишет только
-- сервер (service_role). Строки относятся к Telegram-аккаунту, которым человек
-- пользовался при проверке, поэтому при смене ID они удаляются: иначе прежнее
-- «состоит» осталось бы за новым аккаунтом (неудачная проверка его не снимает).
-- ============================================================
create table public.telegram_chat_memberships (
  account_id uuid not null references public.accounts(id) on delete cascade,
  person_id uuid not null,
  chat_id text not null,
  status text not null check (status in ('member', 'absent', 'unknown')),
  checked_at timestamptz not null,
  primary key (account_id, person_id, chat_id)
);
create index telegram_chat_memberships_person on public.telegram_chat_memberships (person_id);

alter table public.telegram_chat_memberships enable row level security;
revoke all on public.telegram_chat_memberships from public, anon, authenticated;
grant all on public.telegram_chat_memberships to service_role;

-- TG_ARGV[0] — колонка строки с идентификатором человека.
create or replace function private.telegram_chat_memberships_reset()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if nullif(btrim(new.telegram_id), '') is distinct from nullif(btrim(old.telegram_id), '') then
    delete from public.telegram_chat_memberships
    where person_id = (to_jsonb(new) ->> tg_argv[0])::uuid;
  end if;
  return null;
end $$;
revoke all on function private.telegram_chat_memberships_reset() from public, anon, authenticated;

create trigger profiles_telegram_chat_memberships_reset
  after update of telegram_id on public.profiles
  for each row execute function private.telegram_chat_memberships_reset('id');
create trigger payroll_casual_contacts_chat_memberships_reset
  after update of telegram_id on public.payroll_casual_contacts
  for each row execute function private.telegram_chat_memberships_reset('employee_id');

do $$
declare
  role_name text;
  privilege text;
begin
  foreach privilege in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] loop
    foreach role_name in array array['anon', 'authenticated'] loop
      if has_table_privilege(role_name, 'public.telegram_chat_memberships', privilege) then
        raise exception 'Права на telegram_chat_memberships не отозваны у %: %', role_name, privilege;
      end if;
    end loop;
    if not has_table_privilege('service_role', 'public.telegram_chat_memberships', privilege) then
      raise exception 'У service_role нет права % на telegram_chat_memberships', privilege;
    end if;
  end loop;
  if has_function_privilege('anon', 'private.telegram_chat_memberships_reset()', 'EXECUTE')
    or has_function_privilege('authenticated', 'private.telegram_chat_memberships_reset()', 'EXECUTE')
  then
    raise exception 'Права на telegram_chat_memberships_reset не отозваны';
  end if;
end $$;
